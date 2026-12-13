//! Who may send work to whom (phase Y13): the pairing code, the shared key, the signature of every
//! request and answer, and the lists of paired computers kept in the data folder.
//!
//! **Pairing.** The helper shows a short code ([`new_code`], 8 characters, 40 bits). The code never
//! travels. Both computers stretch it ([`code_key`], PBKDF2-HMAC-SHA-256) and prove to each other
//! that they know it with an HMAC over two fresh random nonces; the shared key of the pair is an
//! HMAC of the nonces under the stretched code ([`session_key`]). Five wrong guesses close the
//! window, a right one closes it too: a code opens one pairing.
//!
//! **After pairing** every request carries `X-RS-Peer` (the pair's id), `X-RS-Counter` (strictly
//! greater than the last the helper accepted for that pair: a copy of a request is refused), the
//! SHA-256 of its body (`X-RS-Digest`) and `X-RS-Mac`, the HMAC of method, target, counter and
//! digest under the pair's key ([`sign_request`]). The answer carries the same for itself
//! ([`sign_response`]), bound to the request's counter, so neither direction can be altered or
//! replayed. Nothing is encrypted (there is no TLS in `std`): see `docs/NETWORK-RENDER.md`.

use crate::json::{self, Value};
use crate::sha256::{self, hex, hmac_parts, unhex};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Rounds of the code's stretching.
pub const CODE_ROUNDS: u32 = 200_000;
/// Wrong codes before a pairing window closes.
pub const MAX_WRONG: u32 = 5;
/// The letters and digits of a code (no `0 O 1 I`).
pub const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/// Characters of a code.
pub const CODE_LEN: usize = 8;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// `n` random bytes (the launcher's token generator, 16 bytes at a time).
pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(n + 16);
    while out.len() < n {
        out.extend(unhex(&crate::token::generate()).unwrap_or_default());
    }
    out.truncate(n);
    out
}

/// A new pairing code, [`CODE_LEN`] characters of [`ALPHABET`].
pub fn new_code() -> String {
    random_bytes(CODE_LEN)
        .iter()
        .map(|b| ALPHABET[usize::from(b & 31)] as char)
        .collect()
}

/// A code as typed: upper case, without spaces or dashes. `None` unless it is [`CODE_LEN`]
/// characters of [`ALPHABET`].
pub fn normalise_code(text: &str) -> Option<String> {
    let code: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    (code.len() == CODE_LEN && code.bytes().all(|b| ALPHABET.contains(&b))).then_some(code)
}

/// A code for the eyes: `ABCD-EFGH`.
pub fn show_code(code: &str) -> String {
    if code.len() == CODE_LEN {
        format!("{}-{}", &code[..4], &code[4..])
    } else {
        code.to_string()
    }
}

/// The key a code stretches to ([`CODE_ROUNDS`] in the application; the tests use fewer).
pub fn code_key(code: &str, rounds: u32) -> [u8; 32] {
    sha256::pbkdf2(code.as_bytes(), b"repackshot-net-pair-v1", rounds)
}

/// The proof the main computer gives that it knows the code.
pub fn proof_main(code_key: &[u8; 32], nonce_main: &[u8], name: &str) -> [u8; 32] {
    hmac_parts(code_key, &[b"M", nonce_main, name.as_bytes()])
}

/// The proof the helper gives that it knows the code (and which pair it made).
pub fn proof_helper(
    code_key: &[u8; 32],
    nonce_main: &[u8],
    nonce_helper: &[u8],
    id: &str,
) -> [u8; 32] {
    hmac_parts(code_key, &[b"H", nonce_main, nonce_helper, id.as_bytes()])
}

/// The key the pair shares.
pub fn session_key(code_key: &[u8; 32], nonce_main: &[u8], nonce_helper: &[u8]) -> [u8; 32] {
    hmac_parts(code_key, &[b"K", nonce_main, nonce_helper])
}

/// The signature of a request: its method, target (path and query), counter and body digest.
pub fn sign_request(
    key: &[u8; 32],
    method: &str,
    target: &str,
    counter: u64,
    digest: &str,
) -> String {
    hex(&hmac_parts(
        key,
        &[
            b"RS-NET1 request\n",
            method.as_bytes(),
            b"\n",
            target.as_bytes(),
            b"\n",
            counter.to_string().as_bytes(),
            b"\n",
            digest.as_bytes(),
        ],
    ))
}

/// The signature of an answer: the counter of the request it answers, its status and body digest.
pub fn sign_response(key: &[u8; 32], counter: u64, status: u16, digest: &str) -> String {
    hex(&hmac_parts(
        key,
        &[
            b"RS-NET1 response\n",
            counter.to_string().as_bytes(),
            b"\n",
            status.to_string().as_bytes(),
            b"\n",
            digest.as_bytes(),
        ],
    ))
}

/// Whether `mac` (hexadecimal) is `expected`, compared in constant time.
pub fn mac_ok(mac: &str, expected: &str) -> bool {
    match (unhex(mac), unhex(expected)) {
        (Some(a), Some(b)) => sha256::equal(&a, &b),
        _ => false,
    }
}

/// A key read back from hexadecimal.
pub fn key_of(text: &str) -> Option<[u8; 32]> {
    unhex(text)?.try_into().ok()
}

/// A computer this one is paired with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Peer {
    /// The pair's id (16 hexadecimal digits, made by the helper).
    pub id: String,
    /// What the other computer calls itself.
    pub name: String,
    /// The helper's address (`host:port`, as typed); empty on the helper's list of clients.
    pub addr: String,
    /// The shared key.
    pub key: [u8; 32],
    /// The last counter accepted from this client (helper side).
    pub counter: u64,
}

type Lists = (Vec<Peer>, Vec<Peer>);

/// The computers this one sends work to (`helpers`) and may receive work from (`clients`),
/// kept in `<data>/net/peers.json` (readable by its owner only on Unix).
pub struct Peers {
    file: PathBuf,
    state: Mutex<Lists>,
}

impl Peers {
    /// Reads the file in `dir` (none, or one that does not parse: no pairs).
    pub fn load(dir: &Path) -> Peers {
        let file = dir.join("peers.json");
        let mut lists: Lists = (Vec::new(), Vec::new());
        if let Some(v) = std::fs::read_to_string(&file)
            .ok()
            .and_then(|t| json::parse(&t).ok())
        {
            let read = |key: &str| -> Vec<Peer> {
                v.get(key)
                    .and_then(Value::as_array)
                    .unwrap_or(&[])
                    .iter()
                    .filter_map(|p| {
                        Some(Peer {
                            id: p.get("id")?.as_str()?.to_string(),
                            name: p.get("name")?.as_str()?.to_string(),
                            addr: p
                                .get("addr")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            key: key_of(p.get("key")?.as_str()?)?,
                            counter: p.get("counter").and_then(Value::as_f64).unwrap_or(0.0) as u64,
                        })
                    })
                    .collect()
            };
            lists = (read("helpers"), read("clients"));
        }
        Peers {
            file,
            state: Mutex::new(lists),
        }
    }

    fn save(&self, s: &Lists) -> io::Result<()> {
        let list = |peers: &[Peer]| {
            json::array(peers.iter().map(|p| {
                json::Object::new()
                    .str("id", &p.id)
                    .str("name", &p.name)
                    .str("addr", &p.addr)
                    .str("key", &hex(&p.key))
                    .num("counter", p.counter as f64)
                    .build()
            }))
        };
        let body = json::Object::new()
            .raw("helpers", &list(&s.0))
            .raw("clients", &list(&s.1))
            .build();
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.open(&self.file)?.write_all(body.as_bytes())
    }

    /// The helpers this computer sends work to.
    pub fn helpers(&self) -> Vec<Peer> {
        lock(&self.state).0.clone()
    }

    /// The computers that may send work here.
    pub fn clients(&self) -> Vec<Peer> {
        lock(&self.state).1.clone()
    }

    /// Adds (or replaces, by id) a helper.
    pub fn add_helper(&self, peer: Peer) -> io::Result<()> {
        let mut s = lock(&self.state);
        s.0.retain(|p| p.id != peer.id);
        s.0.push(peer);
        self.save(&s)
    }

    /// Adds a client.
    pub fn add_client(&self, peer: Peer) -> io::Result<()> {
        let mut s = lock(&self.state);
        s.1.retain(|p| p.id != peer.id);
        s.1.push(peer);
        self.save(&s)
    }

    /// Forgets a helper. False when there was none.
    pub fn remove_helper(&self, id: &str) -> io::Result<bool> {
        let mut s = lock(&self.state);
        let before = s.0.len();
        s.0.retain(|p| p.id != id);
        let gone = s.0.len() != before;
        self.save(&s)?;
        Ok(gone)
    }

    /// Forgets a client: it can no longer send work here.
    pub fn remove_client(&self, id: &str) -> io::Result<bool> {
        let mut s = lock(&self.state);
        let before = s.1.len();
        s.1.retain(|p| p.id != id);
        let gone = s.1.len() != before;
        self.save(&s)?;
        Ok(gone)
    }

    /// The client `id`, with its key, for checking a request.
    pub fn client(&self, id: &str) -> Option<Peer> {
        lock(&self.state).1.iter().find(|p| p.id == id).cloned()
    }

    /// Takes `counter` as the client's last when it is greater than the last taken (and saves it):
    /// false for a counter that was used, or is older.
    pub fn take_counter(&self, id: &str, counter: u64) -> bool {
        let mut s = lock(&self.state);
        let Some(p) = s.1.iter_mut().find(|p| p.id == id) else {
            return false;
        };
        if counter <= p.counter {
            return false;
        }
        p.counter = counter;
        // A file that cannot be written still refuses the copy in this run.
        let _ = self.save(&s);
        true
    }
}

/// Whether `ip` is on this computer or its local network: loopback, private (RFC 1918), link-local
/// or unique-local. Nothing else is ever connected to.
pub fn is_local_network(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(a) => a.is_loopback() || a.is_private() || a.is_link_local(),
        std::net::IpAddr::V6(a) => {
            let s = a.segments();
            a.is_loopback() || s[0] & 0xfe00 == 0xfc00 || s[0] & 0xffc0 == 0xfe80
        }
    }
}

/// The signature headers of a request.
pub struct Signed<'a> {
    /// `X-RS-Peer`.
    pub peer: &'a str,
    /// `X-RS-Counter`.
    pub counter: u64,
    /// `X-RS-Digest`.
    pub digest: &'a str,
    /// `X-RS-Mac`.
    pub mac: &'a str,
}

/// Why a request is refused.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// Not a computer paired with this one (or forgotten).
    Unknown,
    /// The signature does not match: altered, or signed with another key.
    Signature,
    /// The counter was used already, or is older than the last: a copy.
    Replay,
}

/// Checks a request against the clients of `peers`; on success the counter is taken.
pub fn verify(peers: &Peers, method: &str, target: &str, s: &Signed<'_>) -> Result<Peer, Refusal> {
    let peer = peers.client(s.peer).ok_or(Refusal::Unknown)?;
    let expected = sign_request(&peer.key, method, target, s.counter, s.digest);
    if !mac_ok(s.mac, &expected) {
        return Err(Refusal::Signature);
    }
    if !peers.take_counter(&peer.id, s.counter) {
        return Err(Refusal::Replay);
    }
    Ok(peer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_eight_letters_and_read_back_as_typed() {
        let c = new_code();
        assert_eq!(c.len(), CODE_LEN);
        assert!(c.bytes().all(|b| ALPHABET.contains(&b)));
        assert_ne!(c, new_code());
        let shown = show_code(&c);
        assert_eq!(normalise_code(&shown), Some(c.clone()));
        assert_eq!(normalise_code(&shown.to_lowercase()), Some(c));
        assert_eq!(normalise_code("ABCD-EFG"), None);
        assert_eq!(
            normalise_code("ABCD-EFG0"),
            None,
            "0 is not in the alphabet"
        );
        assert_eq!(normalise_code("abcd efgh"), Some("ABCDEFGH".into()));
    }

    #[test]
    fn both_sides_derive_the_same_key_and_a_wrong_code_a_different_one() {
        let k = code_key("ABCDEFGH", 10);
        let (nm, nh) = (random_bytes(16), random_bytes(16));
        assert_eq!(session_key(&k, &nm, &nh), session_key(&k, &nm, &nh));
        assert_ne!(
            session_key(&k, &nm, &nh),
            session_key(&code_key("ABCDEFGJ", 10), &nm, &nh)
        );
        assert_ne!(proof_main(&k, &nm, "a"), proof_main(&k, &nm, "b"));
        assert_ne!(
            proof_helper(&k, &nm, &nh, "1"),
            proof_helper(&k, &nm, &nh, "2")
        );
    }

    #[test]
    fn signatures_cover_everything_that_could_be_altered() {
        let key = [7u8; 32];
        let base = sign_request(&key, "POST", "/net/tiles?a=1", 5, "ab");
        for other in [
            sign_request(&key, "PUT", "/net/tiles?a=1", 5, "ab"),
            sign_request(&key, "POST", "/net/tiles?a=2", 5, "ab"),
            sign_request(&key, "POST", "/net/tiles?a=1", 6, "ab"),
            sign_request(&key, "POST", "/net/tiles?a=1", 5, "ac"),
            sign_request(&[8u8; 32], "POST", "/net/tiles?a=1", 5, "ab"),
        ] {
            assert_ne!(other, base);
        }
        assert!(mac_ok(&base, &base) && !mac_ok(&base, "zz") && !mac_ok("", &base));
        assert_ne!(
            sign_response(&key, 5, 200, "ab"),
            sign_response(&key, 6, 200, "ab")
        );
    }

    #[test]
    fn verify_refuses_unknown_altered_and_repeated_requests() {
        let dir = crate::test_dir("net-auth");
        let peers = Peers::load(&dir);
        let key = [3u8; 32];
        peers
            .add_client(Peer {
                id: "p1".into(),
                name: "main".into(),
                addr: String::new(),
                key,
                counter: 0,
            })
            .unwrap();
        let send = |id: &str, counter: u64, key: &[u8; 32], target: &str| {
            let mac = sign_request(key, "POST", "/net/tiles", counter, "d");
            verify(
                &peers,
                "POST",
                target,
                &Signed {
                    peer: id,
                    counter,
                    digest: "d",
                    mac: &mac,
                },
            )
            .map(|_| ())
        };
        assert_eq!(send("p1", 1, &key, "/net/tiles"), Ok(()));
        assert_eq!(send("p1", 1, &key, "/net/tiles"), Err(Refusal::Replay));
        assert_eq!(send("p1", 0, &key, "/net/tiles"), Err(Refusal::Replay));
        assert_eq!(send("p1", 2, &key, "/net/other"), Err(Refusal::Signature));
        assert_eq!(
            send("p1", 2, &[4u8; 32], "/net/tiles"),
            Err(Refusal::Signature)
        );
        assert_eq!(send("nobody", 2, &key, "/net/tiles"), Err(Refusal::Unknown));
        assert_eq!(send("p1", 3, &key, "/net/tiles"), Ok(()));
        // The last counter survives a restart: an old request stays refused.
        let again = Peers::load(&dir);
        assert!(!again.take_counter("p1", 3) && again.take_counter("p1", 4));
    }

    #[test]
    fn the_lists_are_kept_and_forgotten() {
        let dir = crate::test_dir("net-auth-lists");
        let peers = Peers::load(&dir);
        let p = |id: &str| Peer {
            id: id.into(),
            name: format!("n-{id}"),
            addr: "192.168.1.5:47870".into(),
            key: [1; 32],
            counter: 0,
        };
        peers.add_helper(p("h1")).unwrap();
        peers.add_client(p("c1")).unwrap();
        let again = Peers::load(&dir);
        assert_eq!(again.helpers(), vec![p("h1")]);
        assert_eq!(again.clients(), vec![p("c1")]);
        assert!(again.remove_client("c1").unwrap() && !again.remove_client("c1").unwrap());
        assert!(Peers::load(&dir).clients().is_empty());
        assert!(again.remove_helper("h1").unwrap());
    }

    #[test]
    fn only_the_local_network_is_reachable() {
        let ip = |s: &str| s.parse::<std::net::IpAddr>().unwrap();
        for ok in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.9",
            "192.168.1.20",
            "169.254.3.4",
            "::1",
            "fe80::1",
            "fd12::1",
        ] {
            assert!(is_local_network(ip(ok)), "{ok}");
        }
        for no in ["8.8.8.8", "172.32.0.1", "1.1.1.1", "2001:db8::1"] {
            assert!(!is_local_network(ip(no)), "{no}");
        }
    }
}
