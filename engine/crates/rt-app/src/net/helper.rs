//! The helper's side (phase Y13): a listener on the local network, open only while the person
//! has turned *Help other computers render* on, that answers `/net/*` and nothing else.
//!
//! What it answers:
//!
//! * `GET /net/hello`: that this is a Repackshot helper (no name, no number, no state).
//! * `POST /net/pair`: the pairing handshake (`auth.rs`), while a code is open.
//! * Signed by a paired computer: `GET /net/status`, `PUT /net/scene` (a scene to render, kept by
//!   its SHA-256) and `POST /net/tiles` (render these tiles of it, give back their pixels).
//!
//! It never reads a file of this computer, never serves the interface and never answers a request
//! that carries a browser's `Origin`, `Referer` or `Sec-Fetch-*` headers (a web page cannot send
//! work, with or without a key). Only a signed request gets its body read, and the body is
//! checked against the digest the signature covers. A scene is at most [`MAX_SCENE`] bytes; at
//! most [`MAX_CONNECTIONS`] connections are served at once; a connection serves one request.

use super::auth::{self, Signed};
use super::link::refusal_text;
use super::{tiles, Loaded, Net};
use crate::http::{read_request, write_response, ReadError, Request, Response};
use crate::json::{self, Value};
use crate::sha256::{hex, unhex, Sha256};
use rt_core::integrator::Prepared;
use rt_core::passes::PASS_ALL;
use rt_core::scene::Scene;
use rt_core::simd::Isa;
use std::io::{BufReader, BufWriter, Read};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Largest scene a helper takes.
pub const MAX_SCENE: u64 = 512 << 20;
/// Connections served at once.
pub const MAX_CONNECTIONS: usize = 16;
/// Scenes a helper keeps for renders in progress.
pub const KEEP_SCENES: usize = 2;
/// Most tiles of one request.
pub const MAX_TILES: usize = 256;
/// Most samples of one request.
pub const MAX_SAMPLES: u32 = 1 << 16;

/// The helper's open port.
pub struct Listener {
    /// The port it listens on.
    pub port: u16,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Listener {
    /// Listens on every interface of this computer at `port` (0: any free port).
    pub fn start(net: Arc<Net>, port: u16) -> std::io::Result<Listener> {
        let listener = TcpListener::bind(("0.0.0.0", port))?;
        let port = listener.local_addr()?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let (flag, active) = (Arc::clone(&stop), Arc::new(AtomicUsize::new(0)));
        let thread = std::thread::spawn(move || {
            for stream in listener.incoming() {
                if flag.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                if active.fetch_add(1, Ordering::AcqRel) >= MAX_CONNECTIONS {
                    active.fetch_sub(1, Ordering::AcqRel);
                    let _ = stream.shutdown(Shutdown::Both);
                    continue;
                }
                let (net, active) = (Arc::clone(&net), Arc::clone(&active));
                let spawned = std::thread::Builder::new()
                    .name("net".into())
                    .spawn(move || {
                        serve(&net, stream);
                        active.fetch_sub(1, Ordering::AcqRel);
                    });
                if spawned.is_err() {
                    // `active` is only a cap: a failed spawn gives its slot back at the next accept.
                }
            }
        });
        Ok(Listener {
            port,
            stop,
            thread: Some(thread),
        })
    }

    /// Closes the port.
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        // Wake the accept loop.
        let _ = TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], self.port)),
            Duration::from_secs(1),
        );
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        if self.thread.is_some() {
            self.stop();
        }
    }
}

fn serve(net: &Net, stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(20)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(120)));
    let Ok(read_half) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::with_capacity(64 * 1024, read_half);
    let mut writer = BufWriter::with_capacity(64 * 1024, stream);
    let req = match read_request(&mut reader) {
        Ok(r) => r,
        Err(ReadError::Closed | ReadError::Io(_)) => return,
        Err(_) => {
            let _ = write_response(
                &mut writer,
                Response::text(400, "bad request"),
                false,
                false,
            );
            return;
        }
    };
    let mut body = (&mut reader).take(req.content_length);
    let response = handle(net, &req, &mut body, &mut || {
        // A scene may take a while to arrive.
        let _ = writer
            .get_ref()
            .set_read_timeout(Some(Duration::from_secs(120)));
    });
    let _ = write_response(&mut writer, response, req.method == "HEAD", false);
    let _ = writer.get_ref().shutdown(Shutdown::Both);
}

fn answer_error(status: u16, code: &str, message: &str) -> Response {
    Response::error(status, code, message)
}

/// Answers one request of the helper's port.
pub(crate) fn handle(
    net: &Net,
    req: &Request,
    body: &mut dyn Read,
    slow_body: &mut dyn FnMut(),
) -> Response {
    // A web page cannot send work, with or without a key.
    if req.header("origin").is_some()
        || req.header("referer").is_some()
        || req.headers.iter().any(|(n, _)| n.starts_with("sec-fetch-"))
    {
        return answer_error(403, "origin", "a web page may not use a render helper");
    }
    let method = req.method.as_str();
    match (method, req.path.as_str()) {
        ("GET", "/net/hello") => {
            return Response::json(
                200,
                json::Object::new()
                    .str("app", "repackshot")
                    .num("net", f64::from(super::API))
                    .build(),
            )
        }
        ("POST", "/net/pair") => return pair(net, req, body),
        (_, "/net/status" | "/net/scene" | "/net/tiles") => {}
        _ => return answer_error(404, "not-found", "no such endpoint"),
    }
    // Everything else is signed by a paired computer.
    let header = |n: &str| req.header(n).unwrap_or("");
    let Some(counter) = header("x-rs-counter").parse::<u64>().ok() else {
        return answer_error(401, "signature", "the request is not signed");
    };
    let signed = Signed {
        peer: header("x-rs-peer"),
        counter,
        digest: header("x-rs-digest"),
        mac: header("x-rs-mac"),
    };
    let peer = match auth::verify(&net.peers, method, &req.target, &signed) {
        Ok(p) => p,
        Err(r) => {
            let (status, code, message) = refusal_text(&r);
            return answer_error(status, code, message);
        }
    };
    let response = match (method, req.path.as_str()) {
        ("GET", "/net/status") => Response::json(
            200,
            json::Object::new()
                .num("net", f64::from(super::API))
                .num("threads", net.threads as f64)
                .str("version", &crate::server::app_version())
                .build(),
        ),
        ("PUT", "/net/scene") => put_scene(net, req, &signed, body, slow_body),
        ("POST", "/net/tiles") => post_tiles(net, req, &signed),
        _ => answer_error(405, "method", "method not allowed"),
    };
    sign(response, &peer.key, counter)
}

/// Adds the digest and signature of an answer to a signed request.
fn sign(response: Response, key: &[u8; 32], counter: u64) -> Response {
    let digest = match &response.body {
        crate::http::Body::Bytes(b) => hex(&Sha256::digest(b)),
        _ => hex(&Sha256::digest(b"")),
    };
    let mac = auth::sign_response(key, counter, response.status, &digest);
    response.with("X-RS-Digest", &digest).with("X-RS-Mac", &mac)
}

fn pair(net: &Net, req: &Request, body: &mut dyn Read) -> Response {
    if req.content_length == 0 || req.content_length > 4096 {
        return answer_error(400, "bad-body", "expected a small JSON body");
    }
    let mut text = String::new();
    if body.read_to_string(&mut text).is_err() {
        return answer_error(400, "bad-body", "the body is not text");
    }
    let Ok(v) = json::parse(&text) else {
        return answer_error(400, "bad-json", "the body is not JSON");
    };
    let name: String = v
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
        .take(40)
        .collect();
    let nonce = v.get("nonce").and_then(Value::as_str).and_then(unhex);
    let proof = v.get("proof").and_then(Value::as_str).and_then(unhex);
    let (Some(nonce), Some(proof)) = (nonce, proof) else {
        return answer_error(400, "bad-body", "nonce and proof are required");
    };
    if nonce.len() != 16 || name.is_empty() {
        return answer_error(400, "bad-body", "nonce and name are required");
    }
    let mut window = net.window.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(w) = window.as_mut().filter(|w| w.expires > Instant::now()) else {
        *window = None;
        return answer_error(
            403,
            "no-code",
            "this computer is not waiting to be paired: show a new code on it",
        );
    };
    let expected = auth::proof_main(&w.code_key, &nonce, &name);
    if !crate::sha256::equal(&expected, &proof) {
        w.wrong += 1;
        if w.wrong >= auth::MAX_WRONG {
            *window = None;
            return answer_error(
                403,
                "code-closed",
                "too many wrong codes: show a new code on the helper",
            );
        }
        return answer_error(
            403,
            "wrong-code",
            "that is not the code shown on the helper",
        );
    }
    let code_key = w.code_key;
    // A code opens one pairing.
    *window = None;
    drop(window);
    let id = super::new_id();
    let nonce_helper = auth::random_bytes(16);
    let key = auth::session_key(&code_key, &nonce, &nonce_helper);
    let confirm = auth::proof_helper(&code_key, &nonce, &nonce_helper, &id);
    if net
        .peers
        .add_client(auth::Peer {
            id: id.clone(),
            name,
            addr: String::new(),
            key,
            counter: 0,
        })
        .is_err()
    {
        return answer_error(500, "io", "the pairing could not be saved");
    }
    Response::json(
        200,
        json::Object::new()
            .str("id", &id)
            .str("name", &net.name())
            .str("nonce", &hex(&nonce_helper))
            .str("confirm", &hex(&confirm))
            .build(),
    )
}

fn put_scene(
    net: &Net,
    req: &Request,
    signed: &Signed<'_>,
    body: &mut dyn Read,
    slow_body: &mut dyn FnMut(),
) -> Response {
    if req.content_length == 0 || req.content_length > MAX_SCENE {
        return answer_error(
            413,
            "too-large",
            "the scene is empty or larger than 512 MiB",
        );
    }
    slow_body();
    let mut rsb = Vec::with_capacity(req.content_length.min(64 << 20) as usize);
    if body.read_to_end(&mut rsb).is_err() || rsb.len() as u64 != req.content_length {
        return answer_error(400, "bad-body", "short body");
    }
    // The signature covers the digest the sender claims; the body must be that one.
    let digest = hex(&Sha256::digest(&rsb));
    if !auth::mac_ok(&digest, signed.digest) {
        return answer_error(400, "digest", "the body is not the one that was signed");
    }
    if req.query("scene") != Some(digest.as_str()) {
        return answer_error(400, "bad-query", "scene= is the scene's SHA-256");
    }
    let scene = match Scene::from_rsb(&rsb) {
        Ok(s) => s,
        Err(e) => return answer_error(400, "bad-scene", &e.to_string()),
    };
    drop(rsb);
    let prepared = Prepared::new(&scene);
    if prepared.has_caustics() {
        return answer_error(
            422,
            "unsupported",
            "a scene with caustics is rendered on one computer",
        );
    }
    let grid = tiles::grid(scene.render.width, scene.render.height);
    let loaded = Arc::new(Loaded {
        scene,
        prepared,
        grid,
    });
    let mut scenes = net.scenes.lock().unwrap_or_else(PoisonError::into_inner);
    scenes.retain(|(d, _)| *d != digest);
    scenes.push_back((digest, loaded));
    while scenes.len() > KEEP_SCENES {
        scenes.pop_front();
    }
    Response::json(200, json::Object::new().bool("stored", true).build())
}

fn post_tiles(net: &Net, req: &Request, signed: &Signed<'_>) -> Response {
    if req.content_length != 0 {
        return answer_error(400, "bad-body", "this request has no body");
    }
    let _ = signed;
    let scene = req.query("scene").unwrap_or("");
    let loaded = net
        .scenes
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .find(|(d, _)| d == scene)
        .map(|(_, l)| Arc::clone(l));
    let Some(loaded) = loaded else {
        return answer_error(404, "no-scene", "send the scene first");
    };
    let mask = req.query("mask").and_then(|m| m.parse::<u32>().ok());
    let samples = req.query("samples").and_then(|m| m.parse::<u32>().ok());
    let (Some(mask), Some(samples)) = (mask, samples) else {
        return answer_error(400, "bad-query", "mask=<passes>&samples=<n>");
    };
    if mask & !PASS_ALL != 0 || samples == 0 || samples > MAX_SAMPLES {
        return answer_error(400, "bad-query", "mask or samples out of range");
    }
    let mut wanted: Vec<usize> = Vec::new();
    for part in req.query("tiles").unwrap_or("").split(',') {
        match part.parse::<usize>() {
            Ok(i) if i < loaded.grid.len() && !wanted.contains(&i) => wanted.push(i),
            _ => return answer_error(400, "bad-query", "tiles=<index>,<index>…"),
        }
    }
    if wanted.is_empty() || wanted.len() > MAX_TILES {
        return answer_error(400, "bad-query", "between 1 and 256 tiles");
    }
    // One batch at a time: this computer's own work comes first in the person's eyes, and a
    // second renderer would only share the same threads.
    let _one = net.render.lock().unwrap_or_else(PoisonError::into_inner);
    let isa = Isa::detect();
    let results: Vec<Mutex<Option<tiles::Tile>>> =
        wanted.iter().map(|_| Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    let workers = net.threads.min(wanted.len()).max(1);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                let Some(&i) = wanted.get(k) else { break };
                let tile = tiles::render_tile(
                    &loaded.scene,
                    &loaded.prepared,
                    loaded.grid[i],
                    samples,
                    mask,
                    isa,
                );
                *results[k].lock().unwrap_or_else(PoisonError::into_inner) = Some(tile);
            });
        }
    });
    let done: Vec<(usize, tiles::Tile)> = wanted
        .iter()
        .zip(results)
        .filter_map(|(&i, r)| Some((i, r.into_inner().unwrap_or_else(PoisonError::into_inner)?)))
        .collect();
    if done.len() != wanted.len() {
        return answer_error(500, "render", "a tile could not be rendered");
    }
    let refs: Vec<(usize, &tiles::Tile)> = done.iter().map(|(i, t)| (*i, t)).collect();
    Response::bytes(200, "application/octet-stream", tiles::encode(&refs))
}
