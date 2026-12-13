//! The computer that sends work (phase Y13): pairing with a helper, and signed requests to it.
//!
//! Every request to one helper goes through its [`HelperLink`], one at a time, so the counters
//! the helper checks arrive in order. A request can be given up on (a cancelled render): the
//! socket is polled every 250 ms for the caller's `cancel`.

use super::auth::{self, Peer, Refusal};
use crate::json::{self, Value};
use crate::sha256::{hex, unhex, Sha256};
use std::io::{self, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Largest answer taken from a helper.
pub const MAX_ANSWER: usize = 1 << 29;
/// How long a connection may take to open.
pub const CONNECT: Duration = Duration::from_secs(3);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The address of a computer on the local network: `host:port` resolved, and refused unless it
/// is on this computer or its local network (private, link-local, loopback).
pub fn resolve(addr: &str) -> Result<SocketAddr, String> {
    let addr = addr.trim();
    if addr.is_empty() || addr.len() > 255 || addr.chars().any(char::is_control) {
        return Err("type the helper's address as host:port".into());
    }
    let all: Vec<SocketAddr> = addr
        .to_socket_addrs()
        .map_err(|_| "that address cannot be found: type host:port".to_string())?
        .collect();
    all.into_iter()
        .find(|a| a.port() != 0 && auth::is_local_network(a.ip()))
        .ok_or_else(|| "that address is not on your local network".to_string())
}

/// What a helper answered.
#[derive(Debug)]
pub struct Answer {
    /// The status.
    pub status: u16,
    /// The body (checked against its digest and signature when the answer is signed).
    pub body: Vec<u8>,
}

impl Answer {
    /// The `message` of an error answer, or its status.
    pub fn problem(&self) -> String {
        json::parse(&String::from_utf8_lossy(&self.body))
            .ok()
            .and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("the helper answered {}", self.status))
    }

    /// The `error` code of an error answer.
    pub fn code(&self) -> Option<String> {
        json::parse(&String::from_utf8_lossy(&self.body))
            .ok()
            .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
    }
}

/// A paired helper, as seen by the computer that sends work to it.
pub struct HelperLink {
    /// The pair.
    pub peer: Peer,
    last: Mutex<u64>,
}

impl HelperLink {
    /// A link to the helper of `peer`.
    pub fn new(peer: Peer) -> HelperLink {
        HelperLink {
            peer,
            last: Mutex::new(0),
        }
    }

    /// One signed request. `cancel` is asked about every 250 ms while waiting; `limit` bounds the
    /// wait for the answer. An answer that is not signed by the helper's key, or whose body is not
    /// the one it signed, is an error.
    pub fn call(
        &self,
        method: &str,
        target: &str,
        body: &[u8],
        cancel: &dyn Fn() -> bool,
        limit: Duration,
    ) -> Result<Answer, String> {
        let addr = resolve(&self.peer.addr)?;
        let mut last = lock(&self.last);
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let counter = (*last + 1).max(ms);
        *last = counter;
        let digest = hex(&Sha256::digest(body));
        let mac = auth::sign_request(&self.peer.key, method, target, counter, &digest);
        let mut stream = TcpStream::connect_timeout(&addr, CONNECT)
            .map_err(|e| format!("cannot reach {}: {e}", self.peer.addr))?;
        let _ = stream.set_nodelay(true);
        let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));
        let head = format!(
            "{method} {target} HTTP/1.1\r\nHost: {addr}\r\nX-RS-Peer: {}\r\nX-RS-Counter: {counter}\r\nX-RS-Digest: {digest}\r\nX-RS-Mac: {mac}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            self.peer.id,
            body.len()
        );
        stream
            .write_all(head.as_bytes())
            .and_then(|()| stream.write_all(body))
            .and_then(|()| stream.flush())
            .map_err(|e| format!("cannot send to {}: {e}", self.peer.addr))?;
        let reply = read_reply(&mut stream, cancel, Instant::now() + limit)?;
        let header = |n: &str| {
            reply
                .headers
                .iter()
                .find(|(k, _)| k == n)
                .map(|(_, v)| v.as_str())
        };
        match (header("x-rs-digest"), header("x-rs-mac")) {
            (Some(digest_back), Some(mac_back)) => {
                let ours = hex(&Sha256::digest(&reply.body));
                let expected =
                    auth::sign_response(&self.peer.key, counter, reply.status, digest_back);
                if !auth::mac_ok(mac_back, &expected) || !auth::mac_ok(digest_back, &ours) {
                    return Err("the answer is not signed by the helper".into());
                }
            }
            // A refusal the helper could not sign (it does not know this pair any more): the
            // text is only shown, nothing is taken from it.
            _ if reply.status >= 400 => {}
            _ => return Err("the answer is not signed by the helper".into()),
        }
        Ok(Answer {
            status: reply.status,
            body: reply.body,
        })
    }
}

/// Status, headers, where the body starts, and its length.
type Head = (u16, Vec<(String, String)>, usize, usize);

struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

fn read_reply(
    stream: &mut TcpStream,
    cancel: &dyn Fn() -> bool,
    deadline: Instant,
) -> Result<Reply, String> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let mut buf: Vec<u8> = Vec::new();
    let mut head: Option<Head> = None;
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        if let Some((status, headers, start, len)) = &head {
            if buf.len() >= start + len {
                return Ok(Reply {
                    status: *status,
                    headers: headers.clone(),
                    body: buf[*start..start + len].to_vec(),
                });
            }
        } else if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let text = String::from_utf8_lossy(&buf[..end]).into_owned();
            let mut lines = text.split("\r\n");
            let status = lines
                .next()
                .and_then(|l| l.split(' ').nth(1))
                .and_then(|s| s.parse::<u16>().ok())
                .ok_or("the helper's answer is not HTTP")?;
            let headers: Vec<(String, String)> = lines
                .filter_map(|l| l.split_once(':'))
                .map(|(n, v)| (n.trim().to_ascii_lowercase(), v.trim().to_string()))
                .collect();
            let len = headers
                .iter()
                .find(|(n, _)| n == "content-length")
                .and_then(|(_, v)| v.parse::<usize>().ok())
                .ok_or("the helper's answer has no length")?;
            if len > MAX_ANSWER {
                return Err("the helper's answer is too large".into());
            }
            head = Some((status, headers, end + 4, len));
            continue;
        }
        if cancel() {
            return Err("cancelled".into());
        }
        if Instant::now() >= deadline {
            return Err("the helper took too long".into());
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Err("the helper closed the connection".into()),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) => {}
            Err(e) => return Err(format!("the connection to the helper failed: {e}")),
        }
    }
}

/// Pairs with the helper at `addr` using the code shown there. On success the helper's side keeps
/// this computer as a client and the returned [`Peer`] (to be kept as a helper) holds the key.
pub fn pair(addr: &str, code: &str, my_name: &str, rounds: u32) -> Result<Peer, String> {
    let code =
        auth::normalise_code(code).ok_or("the code is 8 letters and digits, like ABCD-EFGH")?;
    let target = resolve(addr)?;
    let ck = auth::code_key(&code, rounds);
    let nonce = auth::random_bytes(16);
    let proof = auth::proof_main(&ck, &nonce, my_name);
    let body = json::Object::new()
        .num("v", 1.0)
        .str("name", my_name)
        .str("nonce", &hex(&nonce))
        .str("proof", &hex(&proof))
        .build();
    let mut stream = TcpStream::connect_timeout(&target, CONNECT)
        .map_err(|e| format!("cannot reach {addr}: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));
    let head = format!(
        "POST /net/pair HTTP/1.1\r\nHost: {target}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(head.as_bytes())
        .and_then(|()| stream.write_all(body.as_bytes()))
        .and_then(|()| stream.flush())
        .map_err(|e| format!("cannot send to {addr}: {e}"))?;
    let reply = crate::client::read_reply(&mut BufReader::new(stream), false)
        .map_err(|e| format!("the helper did not answer: {e}"))?;
    let v =
        json::parse(&reply.text()).map_err(|_| "the helper's answer is not JSON".to_string())?;
    if reply.status != 200 {
        return Err(v
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("the helper refused")
            .to_string());
    }
    let field = |k: &str| v.get(k).and_then(Value::as_str);
    let (id, name, nonce_h, confirm) = (
        field("id").ok_or("bad answer")?,
        field("name").unwrap_or("helper"),
        unhex(field("nonce").ok_or("bad answer")?).ok_or("bad answer")?,
        field("confirm").ok_or("bad answer")?,
    );
    // The helper proves it knew the code too: something else on that address does not.
    let expected = hex(&auth::proof_helper(&ck, &nonce, &nonce_h, id));
    if !auth::mac_ok(confirm, &expected) {
        return Err("that computer did not know the code: it is not the helper you meant".into());
    }
    Ok(Peer {
        id: id.to_string(),
        name: name.to_string(),
        addr: addr.trim().to_string(),
        key: auth::session_key(&ck, &nonce, &nonce_h),
        counter: 0,
    })
}

/// A refusal as the text a helper answers it with.
pub fn refusal_text(r: &Refusal) -> (u16, &'static str, &'static str) {
    match r {
        Refusal::Unknown => (
            401,
            "unknown-peer",
            "this computer is not paired with the helper (pair again)",
        ),
        Refusal::Signature => (
            401,
            "signature",
            "the request is not signed with the pair's key",
        ),
        Refusal::Replay => (401, "replay", "this request was already used"),
    }
}
