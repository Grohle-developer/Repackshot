//! Y13, rendering across computers: pairing, the signature of every request, the closed port, and
//! two launchers on loopback (a main and a helper, on different ports) that render a still in tiles
//! and an animation frame by frame, bit for bit as one launcher does.

mod common;

use common::TestServer;
use rt_app::client;
use rt_app::json::{self, Value};
use rt_app::net::auth::{self, Peer};
use rt_app::net::link::HelperLink;
use rt_app::render::{FLAG_DATA, FLAG_DONE, FRAME_HEADER};
use rt_app::sha256::{hex, Sha256};
use std::net::TcpStream;
use std::time::{Duration, Instant};

fn status(t: &TestServer) -> Value {
    t.json("GET", "/api/net/status", b"")
}

fn helper_port(t: &TestServer) -> u16 {
    status(t)
        .get("helper")
        .and_then(|h| h.get("port"))
        .and_then(Value::as_f64)
        .unwrap() as u16
}

/// A launcher that helps: its setting on, on a free port.
fn helper(name: &str, threads: usize) -> (TestServer, u16) {
    let t = TestServer::start(name, threads);
    let r = t.api("POST", "/api/net/helper", br#"{"enabled":true,"port":0}"#);
    assert_eq!(r.status, 200, "{}", r.text());
    let port = helper_port(&t);
    assert_ne!(port, 0);
    (t, port)
}

fn code_of(t: &TestServer) -> String {
    let r = t.api("POST", "/api/net/code", b"");
    assert_eq!(r.status, 200, "{}", r.text());
    status(t)
        .get("code")
        .and_then(|c| c.get("code"))
        .and_then(Value::as_str)
        .unwrap()
        .to_string()
}

fn pair_request(main: &TestServer, port: u16, code: &str) -> client::Reply {
    let body = json::Object::new()
        .str("address", &format!("127.0.0.1:{port}"))
        .str("code", code)
        .build();
    main.api("POST", "/api/net/pair", body.as_bytes())
}

/// Pairs `main` with the helper on `port`.
fn pair(main: &TestServer, helper: &TestServer, port: u16) {
    let code = code_of(helper);
    let r = pair_request(main, port, &code);
    assert_eq!(r.status, 200, "{}", r.text());
}

/// The one client a helper keeps (its id and key), read from its data folder as the helper does.
fn client_of(helper: &TestServer) -> (String, [u8; 32]) {
    let text = std::fs::read_to_string(helper.dir.join("data/net/peers.json")).unwrap();
    let v = json::parse(&text).unwrap();
    let c = &v.get("clients").and_then(Value::as_array).unwrap()[0];
    (
        c.get("id").and_then(Value::as_str).unwrap().to_string(),
        auth::key_of(c.get("key").and_then(Value::as_str).unwrap()).unwrap(),
    )
}

#[allow(clippy::too_many_arguments)]
fn signed(
    port: u16,
    method: &str,
    target: &str,
    id: &str,
    key: &[u8; 32],
    counter: u64,
    body: &[u8],
    extra: &[(&str, &str)],
) -> client::Reply {
    let digest = hex(&Sha256::digest(body));
    let mac = auth::sign_request(key, method, target, counter, &digest);
    let counter = counter.to_string();
    let mut headers = vec![
        ("X-RS-Peer", id),
        ("X-RS-Counter", counter.as_str()),
        ("X-RS-Digest", digest.as_str()),
        ("X-RS-Mac", mac.as_str()),
    ];
    headers.extend_from_slice(extra);
    client::request(
        port,
        method,
        target,
        &headers,
        body,
        Duration::from_secs(60),
    )
    .unwrap()
}

fn closed(port: u16) -> bool {
    TcpStream::connect_timeout(
        &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_millis(500),
    )
    .is_err()
}

#[test]
fn the_port_is_closed_until_the_setting_is_on_and_again_when_it_is_off() {
    let t = TestServer::start("net-closed", 1);
    let s = status(&t);
    let h = s.get("helper").unwrap();
    assert_eq!(h.get("enabled").and_then(Value::as_bool), Some(false));
    assert_eq!(s.get("unencrypted").and_then(Value::as_bool), Some(true));
    // No pairing code can be asked for while it is off.
    assert_eq!(t.api("POST", "/api/net/code", b"").status, 409);
    // The default port is not listened on.
    assert!(closed(rt_app::net::DEFAULT_PORT) || t.server.app.net.listening().is_none());
    let r = t.api("POST", "/api/net/helper", br#"{"enabled":true,"port":0}"#);
    assert_eq!(r.status, 200);
    let port = helper_port(&t);
    assert!(!closed(port), "on: the port answers");
    assert_eq!(
        t.server.app.net.listening(),
        Some(port),
        "and it is the listener's"
    );
    let r = t.api("POST", "/api/net/helper", br#"{"enabled":false}"#);
    assert_eq!(r.status, 200);
    assert!(closed(port), "off: the port is closed again");
    assert_eq!(t.api("POST", "/api/net/code", b"").status, 409);
    // The choice is remembered across launches, and so is its being off.
    let config = std::fs::read_to_string(t.dir.join("data/net/config.json")).unwrap();
    assert!(config.contains("\"helper\":false"), "{config}");
}

#[test]
fn the_page_port_never_serves_the_helper_routes_and_the_api_needs_its_token() {
    let t = TestServer::start("net-page", 1);
    // The loopback server has no /net/*; the helper's routes exist only on the helper's port.
    assert_eq!(t.raw("GET", "/net/hello", &[], b"").status, 404);
    assert_eq!(t.raw("GET", "/api/net/status", &[], b"").status, 401);
    let foreign = t.raw(
        "GET",
        "/api/net/status",
        &[
            ("X-Repackshot-Token", common::TOKEN),
            ("Origin", "http://evil.example"),
        ],
        b"",
    );
    assert_eq!(foreign.status, 403);
}

#[test]
fn pairing_needs_the_code_and_a_code_opens_one_pairing() {
    let (h, port) = helper("net-pair-h", 1);
    let main = TestServer::start("net-pair-m", 1);
    // Nothing is waiting: refused before any guess.
    let r = pair_request(&main, port, "ABCD-EFGH");
    assert_eq!(r.status, 422);
    assert!(
        r.text().contains("not waiting to be paired"),
        "{}",
        r.text()
    );
    let code = code_of(&h);
    // A wrong code is refused, and the right one still works after it.
    let wrong = if code.starts_with('A') { "B" } else { "A" };
    let bad = format!("{wrong}{}", &code[1..]);
    let r = pair_request(&main, port, &bad);
    assert_eq!(r.status, 422);
    assert!(r.text().contains("not the code"), "{}", r.text());
    assert!(main.server.app.net.peers.helpers().is_empty());
    // Not an address of this network.
    let r = pair_request(&main, 47870, &code);
    assert_eq!(r.status, 422);
    let public = main.api(
        "POST",
        "/api/net/pair",
        format!("{{\"address\":\"8.8.8.8:{port}\",\"code\":\"{code}\"}}").as_bytes(),
    );
    assert_eq!(public.status, 422);
    assert!(
        public.text().contains("not on your local network"),
        "{}",
        public.text()
    );
    // A code that is not a code.
    assert_eq!(pair_request(&main, port, "123").status, 422);
    let r = pair_request(&main, port, &code);
    assert_eq!(r.status, 200, "{}", r.text());
    let s = status(&main);
    let helpers = s.get("helpers").and_then(Value::as_array).unwrap();
    assert_eq!(helpers.len(), 1);
    assert!(helpers[0].get("addr").and_then(Value::as_str).is_some());
    let clients = status(&h);
    assert_eq!(
        clients
            .get("clients")
            .and_then(Value::as_array)
            .unwrap()
            .len(),
        1
    );
    // The code was used: the same one opens nothing more.
    let again = pair_request(&TestServer::start("net-pair-m2", 1), port, &code);
    assert_eq!(again.status, 422);
    assert_eq!(
        status(&h)
            .get("clients")
            .and_then(Value::as_array)
            .unwrap()
            .len(),
        1
    );
    // The code is not on the page after it was used.
    assert!(status(&h).get("code").is_none());
}

#[test]
fn five_wrong_codes_close_the_window_even_for_the_right_one() {
    let (h, port) = helper("net-brute-h", 1);
    let main = TestServer::start("net-brute-m", 1);
    let code = code_of(&h);
    let wrong = if code.starts_with('A') { "B" } else { "A" };
    let bad = format!("{wrong}{}", &code[1..]);
    for _ in 0..auth::MAX_WRONG {
        assert_eq!(pair_request(&main, port, &bad).status, 422);
    }
    let r = pair_request(&main, port, &code);
    assert_eq!(r.status, 422, "{}", r.text());
    assert!(main.server.app.net.peers.helpers().is_empty());
    // A new code starts again.
    pair(&main, &h, port);
    assert_eq!(main.server.app.net.peers.helpers().len(), 1);
}

#[test]
fn a_computer_that_does_not_know_the_code_cannot_pass_for_the_helper() {
    // Something that answers the pairing with a proof made without the code.
    let fake = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = fake.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        use std::io::{Read, Write};
        let (mut s, _) = fake.accept().unwrap();
        // The whole request is read first: closing with bytes unread resets the connection.
        let mut seen = Vec::new();
        let mut buf = [0u8; 4096];
        while !(seen.windows(4).any(|w| w == [13u8, 10, 13, 10]) && seen.ends_with(b"}")) {
            match s.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => seen.extend_from_slice(&buf[..n]),
            }
        }
        let body = json::Object::new()
            .str("id", "0011223344556677")
            .str("name", "fake")
            .str("nonce", &hex(&[1u8; 16]))
            .str("confirm", &hex(&[2u8; 32]))
            .build();
        let _ = write!(
            s,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    });
    let main = TestServer::start("net-fake-m", 1);
    let r = pair_request(&main, port, "ABCD-EFGH");
    handle.join().unwrap();
    assert_eq!(r.status, 422);
    assert!(r.text().contains("did not know the code"), "{}", r.text());
    assert!(main.server.app.net.peers.helpers().is_empty());
}

#[test]
fn the_helper_refuses_what_is_not_signed_by_a_paired_computer() {
    let (h, port) = helper("net-hmac-h", 1);
    let main = TestServer::start("net-hmac-m", 1);
    pair(&main, &h, port);
    let (id, key) = client_of(&h);
    // Anyone may ask that it is a helper, and learns nothing else.
    let hello =
        client::request(port, "GET", "/net/hello", &[], b"", Duration::from_secs(10)).unwrap();
    assert_eq!(hello.status, 200);
    assert!(!hello.text().contains("name"), "{}", hello.text());
    // Unsigned.
    for (method, target) in [
        ("GET", "/net/status"),
        ("PUT", "/net/scene?scene=00"),
        ("POST", "/net/tiles?scene=00&mask=0&samples=1&tiles=0"),
    ] {
        let r = client::request(port, method, target, &[], b"", Duration::from_secs(10)).unwrap();
        assert_eq!(r.status, 401, "{method} {target}");
    }
    // Nothing else is served: no files, no interface.
    for target in [
        "/",
        "/index.html",
        "/api/info",
        "/net/../outside.txt",
        "/outside.txt",
    ] {
        let r = client::request(port, "GET", target, &[], b"", Duration::from_secs(10)).unwrap();
        assert_eq!(r.status, 404, "{target}");
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    // Signed with the pair's key: accepted.
    let ok = signed(port, "GET", "/net/status", &id, &key, now, b"", &[]);
    assert_eq!(ok.status, 200, "{}", ok.text());
    // The same request again (a copy captured on the network): refused, and so is an older one.
    let replay = signed(port, "GET", "/net/status", &id, &key, now, b"", &[]);
    assert_eq!(replay.status, 401);
    assert!(replay.text().contains("already used"), "{}", replay.text());
    let older = signed(port, "GET", "/net/status", &id, &key, now - 1, b"", &[]);
    assert_eq!(older.status, 401);
    // A wrong key, an unknown pair, an altered target.
    let wrong = signed(
        port,
        "GET",
        "/net/status",
        &id,
        &[9u8; 32],
        now + 1,
        b"",
        &[],
    );
    assert_eq!(wrong.status, 401);
    assert!(wrong.text().contains("not signed with the pair's key"));
    let nobody = signed(
        port,
        "GET",
        "/net/status",
        "ffffffffffffffff",
        &key,
        now + 2,
        b"",
        &[],
    );
    assert_eq!(nobody.status, 401);
    let digest = hex(&Sha256::digest(b""));
    let mac = auth::sign_request(&key, "GET", "/net/status", now + 3, &digest);
    let c = (now + 3).to_string();
    let moved = client::request(
        port,
        "GET",
        "/net/status?x=1",
        &[
            ("X-RS-Peer", id.as_str()),
            ("X-RS-Counter", c.as_str()),
            ("X-RS-Digest", digest.as_str()),
            ("X-RS-Mac", mac.as_str()),
        ],
        b"",
        Duration::from_secs(10),
    )
    .unwrap();
    assert_eq!(moved.status, 401, "a signature is for one target only");
    // A web page, even with the right headers, may not use it.
    let page = signed(
        port,
        "GET",
        "/net/status",
        &id,
        &key,
        now + 10,
        b"",
        &[("Origin", "http://evil.example")],
    );
    assert_eq!(page.status, 403);
    // A body that is not the one that was signed.
    let scene = b"not a scene";
    let target = format!("/net/scene?scene={}", hex(&Sha256::digest(scene)));
    let digest = hex(&Sha256::digest(b"another body"));
    let mac = auth::sign_request(&key, "PUT", &target, now + 11, &digest);
    let c = (now + 11).to_string();
    let tampered = client::request(
        port,
        "PUT",
        &target,
        &[
            ("X-RS-Peer", id.as_str()),
            ("X-RS-Counter", c.as_str()),
            ("X-RS-Digest", digest.as_str()),
            ("X-RS-Mac", mac.as_str()),
        ],
        scene,
        Duration::from_secs(10),
    )
    .unwrap();
    assert_eq!(tampered.status, 400);
    assert!(tampered.text().contains("not the one that was signed"));
    // A signed scene that is not a scene is refused, and tile requests are checked.
    let junk = signed(port, "PUT", &target, &id, &key, now + 12, scene, &[]);
    assert_eq!(junk.status, 400, "{}", junk.text());
    let none = signed(
        port,
        "POST",
        "/net/tiles?scene=00&mask=0&samples=1&tiles=0",
        &id,
        &key,
        now + 13,
        b"",
        &[],
    );
    assert_eq!(none.status, 404);
    assert!(none.text().contains("no-scene"));
    // A pair that was forgotten stops working at once.
    assert_eq!(
        h.api("DELETE", &format!("/api/net/clients/{id}"), b"")
            .status,
        204
    );
    let gone = signed(port, "GET", "/net/status", &id, &key, now + 14, b"", &[]);
    assert_eq!(gone.status, 401);
}

#[test]
fn what_the_helper_answers_is_checked_by_the_main_computer() {
    let (h, port) = helper("net-resp-h", 1);
    let main = TestServer::start("net-resp-m", 1);
    pair(&main, &h, port);
    let peer = main.server.app.net.peers.helpers().remove(0);
    let id = peer.id.clone();
    let ok = main.api("POST", &format!("/api/net/helpers/{id}/check"), b"");
    assert_eq!(ok.status, 200, "{}", ok.text());
    // A man in the middle that answers 200 without the key is not taken for the helper.
    let fake = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let fake_port = fake.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        use std::io::{Read, Write};
        for _ in 0..2 {
            let (mut s, _) = fake.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            let _ =
                s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
        }
    });
    let mitm = HelperLink::new(Peer {
        addr: format!("127.0.0.1:{fake_port}"),
        ..peer.clone()
    });
    let never = || false;
    let a = mitm.call("GET", "/net/status", b"", &never, Duration::from_secs(10));
    assert!(a.unwrap_err().contains("not signed by the helper"));
    // Signed with another key.
    let forged = HelperLink::new(Peer {
        addr: format!("127.0.0.1:{port}"),
        key: [5u8; 32],
        ..peer.clone()
    });
    let a = forged
        .call("GET", "/net/status", b"", &never, Duration::from_secs(10))
        .unwrap();
    assert_eq!(a.status, 401, "the helper refuses a key it never made");
    let _ = TcpStream::connect(("127.0.0.1", fake_port));
    handle.join().unwrap();
    // A helper that is not there is a failed check, not a hang.
    assert_eq!(
        main.api("POST", "/api/net/helpers/nope/check", b"").status,
        404
    );
    assert_eq!(
        main.api("DELETE", &format!("/api/net/helpers/{id}"), b"")
            .status,
        204
    );
    assert!(main.server.app.net.peers.helpers().is_empty());
}

fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

struct Done {
    sums: Vec<f32>,
    samples: u32,
    flags: u32,
}

/// Posts a final job with `query` and waits for its last frame, as the page does.
fn render(t: &TestServer, rsb: &[u8], query: &str) -> Done {
    let r = t.api("POST", &format!("/api/render?kind=final{query}"), rsb);
    assert_eq!(r.status, 200, "{}", r.text());
    let id = json::parse(&r.text())
        .unwrap()
        .get("id")
        .and_then(Value::as_f64)
        .unwrap() as u32;
    let deadline = Instant::now() + Duration::from_secs(600);
    let mut pass = 0;
    loop {
        let r = t.api("GET", &format!("/api/render/{id}?after={pass}&data=0"), b"");
        assert_eq!(r.status, 200);
        assert_eq!(&r.body[..4], b"RPX1");
        pass = u32_at(&r.body, 8);
        if u32_at(&r.body, 28) & FLAG_DONE != 0 {
            break;
        }
        assert!(Instant::now() < deadline, "the render never ended");
    }
    let r = t.api("GET", &format!("/api/render/{id}"), b"");
    let flags = u32_at(&r.body, 28);
    assert!(flags & FLAG_DATA != 0);
    Done {
        sums: r.body[FRAME_HEADER..]
            .chunks_exact(4)
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect(),
        samples: u32_at(&r.body, 12),
        flags,
    }
}

fn small_scene(seed: u32, denoise: u32) -> Vec<u8> {
    let mut scene = rt_core::example::scene();
    scene.render.width = 96;
    scene.render.height = 64;
    scene.render.max_samples = 6;
    scene.render.seed = seed;
    scene.render.denoise = denoise;
    scene.to_rsb()
}

fn bits(v: &[f32]) -> Vec<u32> {
    v.iter().map(|x| x.to_bits()).collect()
}

fn last(t: &TestServer) -> Value {
    status(t).get("last").cloned().expect("a shared render")
}

#[test]
fn a_still_split_in_tiles_between_two_launchers_is_the_single_launcher_picture() {
    let (h, port) = helper("net-still-h", 2);
    let main = TestServer::start("net-still-m", 2);
    let alone = TestServer::start("net-still-a", 2);
    pair(&main, &h, port);
    for (name, denoise) in [("plain", 0), ("denoised", 1)] {
        let rsb = small_scene(7, denoise);
        let reference = render(&alone, &rsb, "");
        let shared = render(&main, &rsb, "&network=1");
        assert_eq!(shared.samples, reference.samples, "{name}");
        assert_eq!(shared.flags & FLAG_DONE, FLAG_DONE);
        assert_eq!(
            bits(&shared.sums),
            bits(&reference.sums),
            "{name}: same bits"
        );
        let l = last(&main);
        let n = |k: &str| l.get(k).and_then(Value::as_f64).unwrap() as usize;
        assert_eq!(n("helpers"), 1);
        assert_eq!(n("remote") + n("local"), 6, "six tiles in all");
        assert!(n("remote") > 0, "{name}: the helper rendered some: {l:?}");
        assert_eq!(n("dropped"), 0);
    }
}

#[test]
fn an_animation_shared_frame_by_frame_is_the_single_launcher_animation() {
    let (h, port) = helper("net-anim-h", 2);
    let main = TestServer::start("net-anim-m", 2);
    let alone = TestServer::start("net-anim-a", 2);
    pair(&main, &h, port);
    let mut remote = 0;
    for frame in 0..3u32 {
        let rsb = small_scene(100 + frame, 0);
        let reference = render(&alone, &rsb, "");
        let shared = render(&main, &rsb, "&network=1");
        assert_eq!(bits(&shared.sums), bits(&reference.sums), "frame {frame}");
        remote += last(&main).get("remote").and_then(Value::as_f64).unwrap() as usize;
    }
    assert!(remote > 0, "the helper took part");
}

#[test]
fn a_helper_that_goes_away_costs_time_not_pixels() {
    let (h, port) = helper("net-away-h", 1);
    let main = TestServer::start("net-away-m", 2);
    let alone = TestServer::start("net-away-a", 2);
    pair(&main, &h, port);
    // Switched off after pairing: the helper is not reachable when the render asks.
    assert_eq!(
        h.api("POST", "/api/net/helper", br#"{"enabled":false}"#)
            .status,
        200
    );
    let rsb = small_scene(3, 0);
    let reference = render(&alone, &rsb, "");
    let shared = render(&main, &rsb, "&network=1");
    assert_eq!(bits(&shared.sums), bits(&reference.sums));
    let l = last(&main);
    assert_eq!(l.get("remote").and_then(Value::as_f64), Some(0.0));
    assert_eq!(l.get("local").and_then(Value::as_f64), Some(6.0));
    assert_eq!(l.get("dropped").and_then(Value::as_f64), Some(1.0));
    // Told not to use helpers, a render does not even ask.
    assert_eq!(
        main.api("POST", "/api/net/use", br#"{"enabled":false}"#)
            .status,
        200
    );
    let again = render(&main, &rsb, "&network=1");
    assert_eq!(bits(&again.sums), bits(&reference.sums));
    assert_eq!(
        last(&main).get("dropped").and_then(Value::as_f64),
        Some(1.0),
        "no new report: nobody was asked"
    );
}

#[test]
fn a_scene_the_helpers_cannot_share_renders_here() {
    let (h, port) = helper("net-caustics-h", 1);
    let main = TestServer::start("net-caustics-m", 2);
    pair(&main, &h, port);
    let mut scene = rt_core::example::scene();
    scene.render.width = 64;
    scene.render.height = 64;
    scene.render.max_samples = 2;
    scene.render.max_seconds = 0.5;
    // A time limit is not a number of samples: not shared.
    let rsb = scene.to_rsb();
    let timed = render(&main, &rsb, "&network=1&finish=time");
    assert!(timed.samples >= 1);
    assert!(status(&main).get("last").is_none(), "nothing was shared");
}

/// The tiles of a picture rendered by two different launchers, each asked for a part, put
/// together are the whole picture one process renders: a tile does not depend on who renders it.
#[test]
fn tile_a_from_one_launcher_and_tile_b_from_another_make_the_whole_picture() {
    let (h1, p1) = helper("net-tiles-h1", 1);
    let (h2, p2) = helper("net-tiles-h2", 3);
    let main = TestServer::start("net-tiles-m", 1);
    pair(&main, &h1, p1);
    pair(&main, &h2, p2);
    let peers = main.server.app.net.peers.helpers();
    let link_at = |port: u16| {
        let p = peers
            .iter()
            .find(|p| p.addr.ends_with(&format!(":{port}")))
            .unwrap();
        HelperLink::new(p.clone())
    };
    let (a, b) = (link_at(p1), link_at(p2));
    let mut scene = rt_core::example::scene();
    scene.render.width = 70;
    scene.render.height = 40;
    let samples = 5;
    let rsb = scene.to_rsb();
    let digest = hex(&Sha256::digest(&rsb));
    let never = || false;
    let limit = Duration::from_secs(120);
    let grid = rt_app::net::tiles::grid(70, 40);
    assert_eq!(grid.len(), 6);
    let ask = |link: &HelperLink, tiles: &[usize]| {
        let up = link
            .call(
                "PUT",
                &format!("/net/scene?scene={digest}"),
                &rsb,
                &never,
                limit,
            )
            .unwrap();
        assert_eq!(up.status, 200, "{}", up.problem());
        let list: Vec<String> = tiles.iter().map(usize::to_string).collect();
        let r = link
            .call(
                "POST",
                &format!(
                    "/net/tiles?scene={digest}&mask=0&samples={samples}&tiles={}",
                    list.join(",")
                ),
                b"",
                &never,
                limit,
            )
            .unwrap();
        assert_eq!(r.status, 200, "{}", r.problem());
        let wanted: Vec<_> = tiles.iter().map(|&i| (i, grid[i])).collect();
        rt_app::net::tiles::decode(&r.body, &wanted, 0).unwrap()
    };
    let mut parts = ask(&a, &[0, 2, 4]);
    parts.extend(ask(&b, &[1, 3, 5]));
    let whole = rt_cli::render(&scene, samples, 2).film;
    let mut seen = 0;
    for (i, tile) in &parts {
        let r = grid[*i];
        for y in 0..r.h {
            for x in 0..r.w {
                let (lx, gx) = ((y * r.w + x) as usize, ((r.y + y) * 70 + r.x + x) as usize);
                for c in 0..3 {
                    assert_eq!(
                        tile.film.rgb[lx * 3 + c].to_bits(),
                        whole.rgb[gx * 3 + c].to_bits(),
                        "tile {i} pixel {x},{y}"
                    );
                }
                assert_eq!(tile.film.alpha[lx].to_bits(), whole.alpha[gx].to_bits());
                assert_eq!(tile.film.lum2[lx].to_bits(), whole.lum2[gx].to_bits());
                assert_eq!(tile.film.weight[lx].to_bits(), whole.weight[gx].to_bits());
                seen += 1;
            }
        }
    }
    assert_eq!(seen, 70 * 40, "every pixel came from one of the two");
}
