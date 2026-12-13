//! Rendering across computers (phase Y13): the launcher of another computer of the local network
//! renders tiles of a still (or of each frame of an animation) for this one, and the parts match
//! the single-computer render bit for bit. The design, the protocol and the limits are in
//! `docs/NETWORK-RENDER.md`.
//!
//! * [`auth`]: pairing codes, keys, the signature of every request and answer, the lists of
//!   paired computers.
//! * [`helper`]: the helper's side: a second listener, on the local network and only while the
//!   person has turned *Help other computers render* on, that answers `/net/*` and nothing else.
//! * [`link`]: the other side: pairing with a helper and signed requests to it.
//! * [`fanout`]: the tiles of one still shared between this computer and its helpers.
//! * [`tiles`]: rendering a tile on its own, and its wire form.
//!
//! This module also holds the state ([`Net`]) the launcher keeps and the page's routes
//! (`/api/net/*`, behind the page's token, like every other).

pub mod auth;
pub mod fanout;
pub mod helper;
pub mod link;
pub mod tiles;

use crate::http::{Request, Response};
use crate::json::{self, Value};
use crate::server::{read_json, App};
use crate::sha256::hex;
use auth::{Peer, Peers};
use fanout::Report;
use link::HelperLink;
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// The version of the network render API (`/api/info` says it as `netApi`).
pub const API: u32 = 1;
/// The port a helper listens on unless the person chose another.
pub const DEFAULT_PORT: u16 = 47870;
/// How long a pairing code stays valid.
pub const WINDOW: Duration = Duration::from_secs(300);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the person chose, kept in `<data>/net/config.json`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    /// This computer offers itself as a render helper (off until the person turns it on).
    pub helper: bool,
    /// The port a helper listens on.
    pub port: u16,
    /// Renders from the queue ask the paired helpers.
    pub use_helpers: bool,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            helper: false,
            port: DEFAULT_PORT,
            use_helpers: true,
        }
    }
}

pub(crate) struct Window {
    pub code_key: [u8; 32],
    pub code: String,
    pub expires: Instant,
    pub wrong: u32,
}

/// A scene a helper holds for a render in progress.
pub(crate) struct Loaded {
    pub scene: rt_core::scene::Scene,
    pub prepared: rt_core::integrator::Prepared,
    pub grid: Vec<rt_core::render::TileRect>,
}

/// The launcher's network render state.
pub struct Net {
    dir: PathBuf,
    /// The paired computers.
    pub peers: Peers,
    config: Mutex<Config>,
    /// Threads this computer renders with when it helps.
    pub threads: usize,
    pub(crate) window: Mutex<Option<Window>>,
    listener: Mutex<Option<helper::Listener>>,
    pub(crate) scenes: Mutex<VecDeque<(String, Arc<Loaded>)>>,
    pub(crate) render: Mutex<()>,
    links: Mutex<HashMap<String, Arc<HelperLink>>>,
    last: Mutex<Option<Report>>,
    /// Rounds of the pairing code's stretching ([`auth::CODE_ROUNDS`]).
    pub rounds: u32,
}

impl Net {
    /// The state under `<data>/net/`.
    pub fn new(data_dir: &Path, threads: usize) -> Arc<Net> {
        let dir = data_dir.join("net");
        let config = read_config(&dir.join("config.json"));
        Arc::new(Net {
            peers: Peers::load(&dir),
            dir,
            config: Mutex::new(config),
            threads: threads.max(1),
            window: Mutex::new(None),
            listener: Mutex::new(None),
            scenes: Mutex::new(VecDeque::new()),
            render: Mutex::new(()),
            links: Mutex::new(HashMap::new()),
            last: Mutex::new(None),
            rounds: auth::CODE_ROUNDS,
        })
    }

    /// What the person chose.
    pub fn config(&self) -> Config {
        lock(&self.config).clone()
    }

    fn save_config(&self, c: &Config) -> io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let body = json::Object::new()
            .bool("helper", c.helper)
            .num("port", f64::from(c.port))
            .bool("use", c.use_helpers)
            .build();
        std::fs::write(self.dir.join("config.json"), body)
    }

    /// Starts listening if the person had turned the helper on in an earlier run. A port that is
    /// taken leaves the helper off (and says so in the log).
    pub fn start(self: &Arc<Self>) {
        let c = self.config();
        if c.helper {
            if let Err(e) = self.listen(c.port) {
                crate::log!("network render: cannot listen on port {}: {e}", c.port);
            }
        }
    }

    fn listen(self: &Arc<Self>, port: u16) -> io::Result<u16> {
        let mut slot = lock(&self.listener);
        if let Some(mut old) = slot.take() {
            old.stop();
        }
        let l = helper::Listener::start(Arc::clone(self), port)?;
        let bound = l.port;
        *slot = Some(l);
        Ok(bound)
    }

    /// Turns the helper on or off (and remembers it). On: the port it listens on (`port` 0: any
    /// free one, which is remembered). Off: the port is closed at once and a pairing code is void.
    pub fn set_helper(self: &Arc<Self>, on: bool, port: Option<u16>) -> io::Result<u16> {
        let port = port.unwrap_or_else(|| self.config().port);
        let bound = if on {
            self.listen(port)?
        } else {
            if let Some(mut old) = lock(&self.listener).take() {
                old.stop();
            }
            *lock(&self.window) = None;
            port
        };
        let mut c = lock(&self.config);
        c.helper = on;
        c.port = bound;
        self.save_config(&c)?;
        Ok(bound)
    }

    /// Whether the helper is listening, and where.
    pub fn listening(&self) -> Option<u16> {
        lock(&self.listener).as_ref().map(|l| l.port)
    }

    /// Whether renders from the queue use the paired helpers.
    pub fn set_use(&self, on: bool) -> io::Result<()> {
        let mut c = lock(&self.config);
        c.use_helpers = on;
        self.save_config(&c)
    }

    /// Closes the port (the launcher is quitting).
    pub fn shutdown(&self) {
        if let Some(mut l) = lock(&self.listener).take() {
            l.stop();
        }
    }

    /// Opens a pairing window: a new code, good for [`WINDOW`] and five wrong guesses. Only while
    /// the helper is on.
    pub fn open_window(&self) -> Option<(String, Duration)> {
        self.listening()?;
        let code = auth::new_code();
        let code_key = auth::code_key(&code, self.rounds);
        *lock(&self.window) = Some(Window {
            code_key,
            code: code.clone(),
            expires: Instant::now() + WINDOW,
            wrong: 0,
        });
        Some((auth::show_code(&code), WINDOW))
    }

    /// The name this computer gives itself to the ones it pairs with.
    pub fn name(&self) -> String {
        let raw = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_default();
        let clean: String = raw
            .chars()
            .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
            .take(40)
            .collect();
        if clean.trim().is_empty() {
            "computer".into()
        } else {
            clean
        }
    }

    /// The one link to `peer` (so its requests go one at a time, counters in order).
    pub fn link_for(&self, peer: &Peer) -> Arc<HelperLink> {
        let mut links = lock(&self.links);
        match links.get(&peer.id) {
            Some(l) if l.peer == *peer => Arc::clone(l),
            _ => {
                let l = Arc::new(HelperLink::new(peer.clone()));
                links.insert(peer.id.clone(), Arc::clone(&l));
                l
            }
        }
    }

    /// The helpers a render from the queue asks (none when the person switched them off).
    pub fn helpers_for_render(&self) -> Vec<Arc<HelperLink>> {
        if !self.config().use_helpers {
            return Vec::new();
        }
        self.peers
            .helpers()
            .iter()
            .map(|p| self.link_for(p))
            .collect()
    }

    /// Remembers what the last shared render did.
    pub fn record(&self, report: Report) {
        *lock(&self.last) = Some(report);
    }

    /// This computer's address on its local network, as a guess: the one the system would use to
    /// reach another computer of it (nothing is sent).
    pub fn local_address() -> Option<std::net::IpAddr> {
        let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
        socket.connect("10.255.255.255:9").ok()?;
        let ip = socket.local_addr().ok()?.ip();
        (!ip.is_unspecified()).then_some(ip)
    }

    /// `GET /api/net/status`.
    pub fn status_json(&self) -> String {
        let c = self.config();
        let port = self.listening();
        let address = port.and_then(|p| Net::local_address().map(|ip| format!("{ip}:{p}")));
        let code = {
            let mut w = lock(&self.window);
            if w.as_ref().is_some_and(|w| w.expires <= Instant::now()) {
                *w = None;
            }
            w.as_ref().map(|w| {
                json::Object::new()
                    .str("code", &auth::show_code(&w.code))
                    .num(
                        "seconds",
                        w.expires
                            .saturating_duration_since(Instant::now())
                            .as_secs() as f64,
                    )
                    .build()
            })
        };
        let peers = |list: Vec<Peer>, with_addr: bool| {
            json::array(list.iter().map(|p| {
                let o = json::Object::new().str("id", &p.id).str("name", &p.name);
                if with_addr {
                    o.str("addr", &p.addr).build()
                } else {
                    o.build()
                }
            }))
        };
        let last = lock(&self.last).clone().map(|r| {
            json::Object::new()
                .num("helpers", r.helpers as f64)
                .num("remote", r.remote as f64)
                .num("local", r.local as f64)
                .num("dropped", r.dropped as f64)
                .build()
        });
        let helper = json::Object::new()
            .bool("enabled", port.is_some())
            .num("port", f64::from(port.unwrap_or(c.port)))
            .opt_str("address", address.as_deref())
            .build();
        let mut o = json::Object::new()
            .num("api", f64::from(API))
            .str("name", &self.name())
            .raw("helper", &helper)
            .bool("use", c.use_helpers)
            .raw("clients", &peers(self.peers.clients(), false))
            .raw("helpers", &peers(self.peers.helpers(), true))
            .bool("unencrypted", true);
        if let Some(code) = code {
            o = o.raw("code", &code);
        }
        if let Some(last) = last {
            o = o.raw("last", &last);
        }
        o.build()
    }
}

fn read_config(file: &Path) -> Config {
    let mut c = Config::default();
    if let Some(v) = std::fs::read_to_string(file)
        .ok()
        .and_then(|t| json::parse(&t).ok())
    {
        c.helper = v.get("helper").and_then(Value::as_bool).unwrap_or(false);
        c.use_helpers = v.get("use").and_then(Value::as_bool).unwrap_or(true);
        if let Some(p) = v.get("port").and_then(Value::as_f64) {
            if (1.0..=65535.0).contains(&p) {
                c.port = p as u16;
            }
        }
    }
    c
}

/// The page's routes: `/api/net/*`.
pub fn route(app: &App, req: &Request, parts: &[&str], body: &mut dyn Read) -> Option<Response> {
    if parts.first() != Some(&"net") {
        return None;
    }
    let net = &app.net;
    let m = req.method.as_str();
    let io_err = |e: &io::Error| Response::error(500, "io", &e.to_string());
    Some(match (m, &parts[1..]) {
        ("GET", ["status"]) => Response::json(200, net.status_json()),
        ("POST", ["helper"]) => match read_json(req, body) {
            Ok(v) => match v.get("enabled").and_then(Value::as_bool) {
                Some(on) => {
                    let port = v
                        .get("port")
                        .and_then(Value::as_f64)
                        .filter(|p| (0.0..=65535.0).contains(p))
                        .map(|p| p as u16);
                    match net.set_helper(on, port) {
                        Ok(_) => Response::json(200, net.status_json()),
                        Err(e) if e.kind() == io::ErrorKind::AddrInUse => Response::error(
                            409,
                            "port-in-use",
                            "that port is used by another program: choose another",
                        ),
                        Err(e) => io_err(&e),
                    }
                }
                None => Response::error(400, "bad-body", "expected {\"enabled\": true|false}"),
            },
            Err(r) => r,
        },
        ("POST", ["code"]) => match net.open_window() {
            Some(_) => Response::json(200, net.status_json()),
            None => Response::error(
                409,
                "helper-off",
                "turn on Help other computers render to pair a computer with this one",
            ),
        },
        ("POST", ["use"]) => match read_json(req, body) {
            Ok(v) => match v.get("enabled").and_then(Value::as_bool) {
                Some(on) => match net.set_use(on) {
                    Ok(()) => Response::json(200, net.status_json()),
                    Err(e) => io_err(&e),
                },
                None => Response::error(400, "bad-body", "expected {\"enabled\": true|false}"),
            },
            Err(r) => r,
        },
        ("POST", ["pair"]) => match read_json(req, body) {
            Ok(v) => {
                let address = v.get("address").and_then(Value::as_str).unwrap_or("");
                let code = v.get("code").and_then(Value::as_str).unwrap_or("");
                match link::pair(address, code, &net.name(), net.rounds) {
                    Ok(peer) => match net.peers.add_helper(peer) {
                        Ok(()) => Response::json(200, net.status_json()),
                        Err(e) => io_err(&e),
                    },
                    Err(why) => Response::error(422, "pairing", &why),
                }
            }
            Err(r) => r,
        },
        ("DELETE", ["helpers", id]) => forget(net.peers.remove_helper(id)),
        ("DELETE", ["clients", id]) => forget(net.peers.remove_client(id)),
        ("POST", ["helpers", id, "check"]) => {
            let Some(peer) = net.peers.helpers().into_iter().find(|p| p.id == *id) else {
                return Some(Response::error(404, "not-found", "no such helper"));
            };
            let started = Instant::now();
            match net.link_for(&peer).call(
                "GET",
                "/net/status",
                b"",
                &|| false,
                Duration::from_secs(5),
            ) {
                Ok(a) if a.status == 200 => {
                    let v = json::parse(&String::from_utf8_lossy(&a.body)).ok();
                    let get = |k: &str| v.as_ref().and_then(|v| v.get(k)).and_then(Value::as_f64);
                    Response::json(
                        200,
                        json::Object::new()
                            .bool("ok", true)
                            .num("ms", started.elapsed().as_millis() as f64)
                            .opt_num("threads", get("threads"))
                            .build(),
                    )
                }
                Ok(a) => Response::error(502, "helper", &a.problem()),
                Err(why) => Response::error(502, "helper", &why),
            }
        }
        _ => Response::error(404, "not-found", "no such endpoint"),
    })
}

fn forget(r: io::Result<bool>) -> Response {
    match r {
        Ok(true) => Response::empty(204),
        Ok(false) => Response::error(404, "not-found", "no such computer"),
        Err(e) => Response::error(500, "io", &e.to_string()),
    }
}

/// A short hexadecimal id (16 digits).
pub(crate) fn new_id() -> String {
    hex(&auth::random_bytes(8))
}
