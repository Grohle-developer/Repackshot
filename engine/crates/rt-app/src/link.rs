//! Live links (phase Y12): a modelling program on this computer sends a model to the open
//! project, and the page replaces the project's model with it through Y2's matching.
//!
//! **Two kinds of caller, two tokens.**
//!
//! * The *add-on* (Blender's, or any program's script) is not a page. It authenticates with the
//!   **link token**, a second random 128-bit token, in `X-Repackshot-Link-Token`. The launcher
//!   writes it, with the port, to `<data>/link/pairing.json` (readable by its owner only on Unix;
//!   on Windows the data folder is in the user's own profile), and the add-on reads that file:
//!   whoever can read the person's data folder is the person. The link token opens only
//!   `GET /api/link/ping` and `POST /api/link/model`; the page's token opens neither, and the link
//!   token opens nothing else.
//! * The *page* keeps using the launch token (`X-Repackshot-Token`) to follow what arrived
//!   (`GET /api/link/events`, a long poll as the render's), fetch it, drop it, switch the link
//!   off and pair again (a new link token).
//!
//! The add-on routes refuse any request that carries an `Origin` or a `Sec-Fetch-*` header, which
//! every browser adds and no script does: no web page can post a model, with or without the
//! token. (They also go through the Host check of every request, so DNS rebinding fails first.)
//!
//! Nothing leaves the machine: the bytes go from the program to a file in the data folder and
//! from there to the page of this same launcher.

use crate::http::{Request, Response};
use crate::json::{self, Value};
use crate::server::{read_json, App, LONG_POLL};
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The version of the link API (`/api/info` says it as `linkApi`).
pub const API: u32 = 1;
/// Largest model a program may send.
pub const MAX_MODEL: u64 = 256 << 20;
/// Models kept waiting for the page; an older one is dropped (and its file deleted).
pub const KEEP: usize = 8;
/// The header the add-on's token travels in.
pub const TOKEN_HEADER: &str = "x-repackshot-link-token";

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One model that arrived.
#[derive(Clone, Debug)]
pub struct Event {
    /// Its number, growing by one with each model (the page asks for what is after the last it saw).
    pub seq: u64,
    /// The file name the program gave (`Housing.glb`).
    pub name: String,
    /// The program (`blender`).
    pub program: String,
    /// The object or collection that was sent.
    pub object: String,
    /// `glb` or `gltf`.
    pub format: String,
    /// Its size.
    pub bytes: u64,
    /// Seconds since the epoch.
    pub at: u64,
}

struct State {
    token: String,
    seq: u64,
    events: VecDeque<Event>,
    port: u16,
}

/// The link's state: the token, the models waiting and the folder they wait in.
pub struct Link {
    dir: PathBuf,
    state: Mutex<State>,
    news: Condvar,
    off: PathBuf,
    last_addon: Mutex<Option<Instant>>,
    tmp: AtomicU64,
}

impl Link {
    /// A link under `<data>/link/`: the models of an earlier run are deleted, the token is new.
    pub fn new(data_dir: &Path) -> Link {
        let dir = data_dir.join("link");
        let _ = std::fs::remove_dir_all(dir.join("incoming"));
        let _ = std::fs::create_dir_all(dir.join("incoming"));
        Link {
            off: dir.join("off"),
            dir,
            state: Mutex::new(State {
                token: crate::token::generate(),
                seq: 0,
                events: VecDeque::new(),
                port: 0,
            }),
            news: Condvar::new(),
            last_addon: Mutex::new(None),
            tmp: AtomicU64::new(0),
        }
    }

    /// The file the add-on reads.
    pub fn pairing_path(&self) -> PathBuf {
        self.dir.join("pairing.json")
    }

    fn incoming(&self) -> PathBuf {
        self.dir.join("incoming")
    }

    /// Whether the person has switched the link off (a marker file, so it outlives the launch).
    pub fn enabled(&self) -> bool {
        !self.off.exists()
    }

    /// Switches the link on or off. Off: what waits is dropped.
    pub fn set_enabled(&self, on: bool) -> io::Result<()> {
        if on {
            match std::fs::remove_file(&self.off) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        } else {
            std::fs::create_dir_all(&self.dir)?;
            std::fs::write(&self.off, b"")?;
            let mut s = lock(&self.state);
            for e in s.events.drain(..) {
                let _ = std::fs::remove_file(self.file_of(&e));
            }
            drop(s);
            self.news.notify_all();
        }
        Ok(())
    }

    /// Whether `token` is the add-on's token.
    pub fn token_ok(&self, token: &str) -> bool {
        crate::token::equals(token, &lock(&self.state).token)
    }

    /// Writes `pairing.json` for the port the server is on.
    pub fn publish(&self, port: u16) -> io::Result<()> {
        let token = {
            let mut s = lock(&self.state);
            s.port = port;
            s.token.clone()
        };
        std::fs::create_dir_all(&self.dir)?;
        let body = json::Object::new()
            .str("app", "repackshot")
            .num("link", f64::from(API))
            .num("port", f64::from(port))
            .str("token", &token)
            .num("pid", f64::from(std::process::id()))
            .build();
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options
            .open(self.pairing_path())?
            .write_all(body.as_bytes())
    }

    /// A new add-on token: what was paired before stops working. Writes the file again.
    pub fn rotate(&self) -> io::Result<()> {
        let port = {
            let mut s = lock(&self.state);
            s.token = crate::token::generate();
            s.port
        };
        *lock(&self.last_addon) = None;
        self.publish(port)
    }

    /// Removes `pairing.json` and what waits (the launcher is closing).
    pub fn close(&self) {
        let pid = std::process::id();
        let ours = std::fs::read_to_string(self.pairing_path())
            .ok()
            .and_then(|t| json::parse(&t).ok())
            .and_then(|v| v.get("pid").and_then(Value::as_f64))
            .is_some_and(|p| p as u32 == pid);
        if ours {
            let _ = std::fs::remove_file(self.pairing_path());
        }
        let _ = std::fs::remove_dir_all(self.incoming());
    }

    fn file_of(&self, e: &Event) -> PathBuf {
        self.incoming().join(format!("{}.{}", e.seq, e.format))
    }

    /// What arrived after `after`, waiting up to `wait` for something.
    pub fn events_after(&self, after: u64, wait: Duration) -> (u64, Vec<Event>) {
        let deadline = Instant::now() + wait;
        let mut s = lock(&self.state);
        loop {
            let news: Vec<Event> = s.events.iter().filter(|e| e.seq > after).cloned().collect();
            let now = Instant::now();
            if !news.is_empty() || now >= deadline {
                return (s.seq, news);
            }
            s = self
                .news
                .wait_timeout(s, deadline - now)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    fn find(&self, seq: u64) -> Option<Event> {
        lock(&self.state)
            .events
            .iter()
            .find(|e| e.seq == seq)
            .cloned()
    }

    fn remove(&self, seq: u64) -> bool {
        let mut s = lock(&self.state);
        let Some(i) = s.events.iter().position(|e| e.seq == seq) else {
            return false;
        };
        if let Some(e) = s.events.remove(i) {
            let _ = std::fs::remove_file(self.file_of(&e));
        }
        true
    }

    /// Takes a model from `body` (exactly `len` bytes) and queues it for the page.
    fn accept(
        &self,
        program: &str,
        object: &str,
        name: &str,
        len: u64,
        body: &mut dyn Read,
    ) -> Result<Event, Response> {
        let format = name
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .filter(|e| e == "glb" || e == "gltf")
            .ok_or_else(|| {
                Response::error(415, "format", "only .glb and .gltf models are accepted")
            })?;
        let io_err = |e: &io::Error| Response::error(500, "io", &e.to_string());
        let part = self
            .incoming()
            .join(format!("{}.part", self.tmp.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(self.incoming()).map_err(|e| io_err(&e))?;
        let written = {
            let mut file = std::fs::File::create(&part).map_err(|e| io_err(&e))?;
            let n = io::copy(&mut body.take(len), &mut file);
            let _ = file.flush();
            n
        };
        let verdict = match written {
            Ok(n) if n == len => check_magic(&part, &format, len),
            Ok(_) => Err(Response::error(
                400,
                "short-body",
                "the body is shorter than announced",
            )),
            Err(e) => Err(Response::error(400, "bad-body", &e.to_string())),
        };
        if let Err(r) = verdict {
            let _ = std::fs::remove_file(&part);
            return Err(r);
        }
        let mut s = lock(&self.state);
        s.seq += 1;
        let event = Event {
            seq: s.seq,
            name: name.to_string(),
            program: program.to_string(),
            object: object.to_string(),
            format,
            bytes: len,
            at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_secs()),
        };
        if let Err(e) = std::fs::rename(&part, self.file_of(&event)) {
            s.seq -= 1;
            let _ = std::fs::remove_file(&part);
            return Err(io_err(&e));
        }
        s.events.push_back(event.clone());
        while s.events.len() > KEEP {
            if let Some(old) = s.events.pop_front() {
                let _ = std::fs::remove_file(self.file_of(&old));
            }
        }
        drop(s);
        self.news.notify_all();
        Ok(event)
    }

    /// The add-on's last authenticated call, in seconds, when there was one.
    fn addon_age(&self) -> Option<u64> {
        lock(&self.last_addon).map(|t| t.elapsed().as_secs())
    }

    fn seen(&self) {
        *lock(&self.last_addon) = Some(Instant::now());
    }
}

/// A glb starts with `glTF`, version 2 and its own length; a gltf with `{`.
fn check_magic(path: &Path, format: &str, len: u64) -> Result<(), Response> {
    let mut head = [0u8; 12];
    let mut file =
        std::fs::File::open(path).map_err(|e| Response::error(500, "io", &e.to_string()))?;
    let n = file.read(&mut head).unwrap_or(0);
    let ok = if format == "glb" {
        n == 12
            && &head[..4] == b"glTF"
            && u32::from_le_bytes([head[4], head[5], head[6], head[7]]) == 2
            && u64::from(u32::from_le_bytes([head[8], head[9], head[10], head[11]])) == len
    } else {
        head[..n].iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{')
    };
    if ok {
        Ok(())
    } else {
        Err(Response::error(
            400,
            "not-a-model",
            "the body is not a valid glTF binary (or glTF) file",
        ))
    }
}

/// A file name from whatever the program sent: its last path segment, without control
/// characters, at most 120 bytes.
pub fn clean_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    clip(
        &base.chars().filter(|c| !c.is_control()).collect::<String>(),
        120,
    )
}

/// The program's name: letters, digits, space, dot, dash and underscore; `other` when empty.
pub fn clean_program(raw: &str) -> String {
    let p: String = raw
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_'))
        .collect();
    let p = clip(p.trim(), 40).to_lowercase();
    if p.is_empty() {
        "other".into()
    } else {
        p
    }
}

/// An object or collection name without control characters, at most 200 bytes.
pub fn clean_object(raw: &str) -> String {
    clip(
        raw.chars()
            .filter(|c| !c.is_control())
            .collect::<String>()
            .trim(),
        200,
    )
}

fn clip(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

fn event_json(e: &Event) -> String {
    json::Object::new()
        .num("seq", e.seq as f64)
        .str("name", &e.name)
        .str("program", &e.program)
        .str("object", &e.object)
        .str("format", &e.format)
        .num("bytes", e.bytes as f64)
        .num("at", e.at as f64)
        .build()
}

/// True for the two routes only the add-on calls.
pub fn is_addon_route(req: &Request) -> bool {
    matches!(
        (req.method.as_str(), req.path.as_str()),
        ("POST", "/api/link/model") | ("GET", "/api/link/ping")
    )
}

/// The checks of the add-on routes, after the Host check: no browser headers, the link token, and
/// the link switched on. Every other route goes through the page's checks.
pub fn check_addon(app: &App, req: &Request) -> Result<(), Response> {
    if req.header("origin").is_some()
        || req
            .headers
            .iter()
            .any(|(n, _)| n.starts_with("sec-fetch-") || n == "referer")
    {
        return Err(Response::error(
            403,
            "origin",
            "a web page may not use the link: it is for programs on this computer",
        ));
    }
    let token = req.header(TOKEN_HEADER).unwrap_or("");
    if !app.link.token_ok(token) {
        return Err(Response::error(
            401,
            "token",
            "missing or wrong link token: pair again",
        ));
    }
    app.link.seen();
    if !app.link.enabled() {
        return Err(Response::error(
            403,
            "link-off",
            "the link is switched off in Repackshot",
        ));
    }
    Ok(())
}

/// The routes under `/api/link/`.
pub fn route(app: &App, req: &Request, parts: &[&str], body: &mut dyn Read) -> Option<Response> {
    if parts.first() != Some(&"link") {
        return None;
    }
    let link = &app.link;
    let m = req.method.as_str();
    Some(match (m, &parts[1..]) {
        ("GET", ["ping"]) => Response::json(
            200,
            json::Object::new()
                .str("app", "repackshot")
                .num("link", f64::from(API))
                .str("version", &crate::server::app_version())
                .build(),
        ),
        ("POST", ["model"]) => post_model(link, req, body),
        ("GET", ["status"]) => Response::json(
            200,
            json::Object::new()
                .num("link", f64::from(API))
                .bool("enabled", link.enabled())
                .str("pairingFile", &link.pairing_path().to_string_lossy())
                .opt_num("addonSeconds", link.addon_age().map(|s| s as f64))
                .build(),
        ),
        ("GET", ["events"]) => {
            let after = req
                .query("after")
                .and_then(|a| a.parse::<u64>().ok())
                .unwrap_or(0);
            let (seq, events) = link.events_after(after, LONG_POLL);
            Response::json(
                200,
                json::Object::new()
                    .bool("enabled", link.enabled())
                    .num("seq", seq as f64)
                    .raw("events", &json::array(events.iter().map(event_json)))
                    .build(),
            )
        }
        ("GET", ["incoming", id]) => match id.parse::<u64>().ok().and_then(|s| link.find(s)) {
            Some(e) => crate::static_files::file_response(
                &link.file_of(&e),
                req,
                "application/octet-stream",
                "no-store",
            ),
            None => Response::error(404, "not-found", "no such model waiting"),
        },
        ("DELETE", ["incoming", id]) => {
            if id.parse::<u64>().is_ok_and(|s| link.remove(s)) {
                Response::empty(204)
            } else {
                Response::error(404, "not-found", "no such model waiting")
            }
        }
        ("POST", ["enabled"]) => match read_json(req, body) {
            Ok(v) => match v.get("enabled").and_then(Value::as_bool) {
                Some(on) => match link.set_enabled(on) {
                    Ok(()) => Response::empty(204),
                    Err(e) => Response::error(500, "io", &e.to_string()),
                },
                None => Response::error(400, "bad-body", "expected {\"enabled\": true|false}"),
            },
            Err(r) => r,
        },
        ("POST", ["rotate"]) => match link.rotate() {
            Ok(()) => Response::empty(204),
            Err(e) => Response::error(500, "io", &e.to_string()),
        },
        _ => Response::error(405, "method", "method not allowed"),
    })
}

fn post_model(link: &Link, req: &Request, body: &mut dyn Read) -> Response {
    if req.content_length == 0 {
        return Response::error(
            411,
            "length",
            "a Content-Length with the model's bytes is required",
        );
    }
    if req.content_length > MAX_MODEL {
        return Response::error(413, "too-large", "the model is larger than 256 MiB");
    }
    let Some(name) = req.query("name").map(clean_name).filter(|n| !n.is_empty()) else {
        return Response::error(400, "bad-query", "name=<file name>.glb is required");
    };
    let program = clean_program(req.query("program").unwrap_or(""));
    let object = clean_object(req.query("object").unwrap_or(""));
    match link.accept(&program, &object, &name, req.content_length, body) {
        Ok(e) => Response::json(
            202,
            json::Object::new()
                .num("seq", e.seq as f64)
                .str("name", &e.name)
                .num("bytes", e.bytes as f64)
                .build(),
        ),
        Err(r) => r,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn glb(extra: usize) -> Vec<u8> {
        let len = 12 + extra;
        let mut v = b"glTF".to_vec();
        v.extend_from_slice(&2u32.to_le_bytes());
        v.extend_from_slice(&(len as u32).to_le_bytes());
        v.resize(len, 7);
        v
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("C:\\tmp\\a\\Housing.glb"), "Housing.glb");
        assert_eq!(clean_name("../../x.glb"), "x.glb");
        assert_eq!(clean_name("a\u{7}b.glb"), "ab.glb");
        assert_eq!(clean_program("Blender 4.2"), "blender 4.2");
        assert_eq!(clean_program("<script>"), "script");
        assert_eq!(clean_program("///"), "other");
        assert_eq!(clean_object("  Case\n"), "Case");
        assert_eq!(clip("ééé", 3), "é");
    }

    #[test]
    fn a_model_is_queued_numbered_and_dropped_when_old() {
        let dir = crate::test_dir("link-queue");
        let link = Link::new(&dir);
        let bytes = glb(20);
        let e = link
            .accept(
                "blender",
                "Case",
                "A.glb",
                bytes.len() as u64,
                &mut &bytes[..],
            )
            .ok()
            .unwrap();
        assert_eq!((e.seq, e.bytes), (1, 32));
        assert_eq!(std::fs::read(link.file_of(&e)).unwrap(), bytes);
        let (seq, events) = link.events_after(0, Duration::from_millis(1));
        assert_eq!((seq, events.len()), (1, 1));
        assert!(link.events_after(1, Duration::from_millis(1)).1.is_empty());
        for _ in 0..KEEP + 2 {
            assert!(link
                .accept("blender", "", "A.glb", bytes.len() as u64, &mut &bytes[..])
                .is_ok());
        }
        assert!(!link.file_of(&e).exists(), "the oldest is deleted");
        assert_eq!(link.events_after(0, Duration::ZERO).1.len(), KEEP);
        assert!(link.remove(5) && !link.remove(5));
    }

    #[test]
    fn what_is_not_a_model_is_refused_and_leaves_nothing() {
        let dir = crate::test_dir("link-refuse");
        let link = Link::new(&dir);
        let mut bad = glb(8);
        bad[0] = b'X';
        let mut wrong_len = glb(8);
        wrong_len[8] = 99;
        for (name, bytes) in [
            ("a.glb", bad),
            ("a.glb", wrong_len),
            ("a.glb", b"hello".to_vec()),
            ("a.gltf", b"glTF....".to_vec()),
            ("a.obj", glb(4)),
            ("noext", glb(4)),
        ] {
            let r = link.accept("x", "", name, bytes.len() as u64, &mut &bytes[..]);
            assert!(r.is_err(), "{name}");
        }
        // Shorter than announced.
        let bytes = glb(8);
        assert!(link.accept("x", "", "a.glb", 99, &mut &bytes[..]).is_err());
        let left: Vec<_> = std::fs::read_dir(link.incoming()).unwrap().collect();
        assert!(left.is_empty(), "{left:?}");
        assert!(link.accept("x", "", "a.gltf", 2, &mut &b"{}"[..]).is_ok());
    }

    #[test]
    fn pairing_file_rotation_and_switch() {
        let dir = crate::test_dir("link-pair");
        let link = Link::new(&dir);
        link.publish(4321).unwrap();
        let v = json::parse(&std::fs::read_to_string(link.pairing_path()).unwrap()).unwrap();
        assert_eq!(v.get("port").and_then(Value::as_f64), Some(4321.0));
        let token = v.get("token").and_then(Value::as_str).unwrap().to_string();
        assert!(crate::token::is_well_formed(&token) && link.token_ok(&token));
        link.rotate().unwrap();
        assert!(!link.token_ok(&token));
        let v = json::parse(&std::fs::read_to_string(link.pairing_path()).unwrap()).unwrap();
        assert_eq!(v.get("port").and_then(Value::as_f64), Some(4321.0));
        assert!(link.token_ok(v.get("token").and_then(Value::as_str).unwrap()));
        assert!(link.enabled());
        link.set_enabled(false).unwrap();
        assert!(!link.enabled());
        link.set_enabled(true).unwrap();
        assert!(link.enabled());
        link.close();
        assert!(!link.pairing_path().exists());
    }
}
