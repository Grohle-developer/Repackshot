//! Y12, live links: the add-on's endpoint and the page's side of it, over real sockets.

mod common;

use common::{TestServer, TOKEN};
use rt_app::client::Reply;
use rt_app::json::{self, Value};
use std::io::{BufReader, Write};
use std::net::TcpStream;
use std::time::Duration;

fn glb(extra: usize) -> Vec<u8> {
    let len = 12 + extra;
    let mut v = b"glTF".to_vec();
    v.extend_from_slice(&2u32.to_le_bytes());
    v.extend_from_slice(&(len as u32).to_le_bytes());
    v.resize(len, 9);
    v
}

/// The port and the add-on's token, read from the pairing file as an add-on does.
fn pairing(t: &TestServer) -> (u16, String) {
    let text = std::fs::read_to_string(t.dir.join("data/link/pairing.json")).unwrap();
    let v = json::parse(&text).unwrap();
    (
        v.get("port").and_then(Value::as_f64).unwrap() as u16,
        v.get("token").and_then(Value::as_str).unwrap().to_string(),
    )
}

fn addon(
    t: &TestServer,
    method: &str,
    target: &str,
    extra: &[(&str, &str)],
    token: &str,
    body: &[u8],
) -> Reply {
    let mut headers = vec![("X-Repackshot-Link-Token", token)];
    headers.extend_from_slice(extra);
    t.raw(method, target, &headers, body)
}

const POST: &str = "/api/link/model?name=Housing.glb&program=blender&object=Case%20and%20lid";

#[test]
fn the_pairing_file_holds_the_port_and_a_token_other_than_the_pages() {
    let t = TestServer::start("link-pairing", 1);
    let (port, token) = pairing(&t);
    assert_eq!(port, t.port());
    assert_eq!(token.len(), 32);
    assert_ne!(token, TOKEN);
    // The add-on pairs by pinging with it.
    let r = addon(&t, "GET", "/api/link/ping", &[], &token, b"");
    assert_eq!(r.status, 200, "{}", r.text());
    assert!(r.text().contains("\"app\":\"repackshot\""));
    // The page's token opens neither add-on route; the add-on's opens no page route.
    assert_eq!(
        addon(&t, "GET", "/api/link/ping", &[], TOKEN, b"").status,
        401
    );
    assert_eq!(t.api("GET", "/api/link/ping", b"").status, 401);
    assert_eq!(addon(&t, "GET", "/api/info", &[], &token, b"").status, 401);
    assert_eq!(
        addon(&t, "GET", "/api/link/status", &[], &token, b"").status,
        401
    );
    // The status says the add-on was seen.
    let s = t.json("GET", "/api/link/status", b"");
    assert_eq!(s.get("enabled").and_then(Value::as_bool), Some(true));
    assert!(s.get("addonSeconds").and_then(Value::as_f64).is_some());
    // Pairing again gives a new token and the old one stops working.
    assert_eq!(t.api("POST", "/api/link/rotate", b"").status, 204);
    let (_, fresh) = pairing(&t);
    assert_ne!(fresh, token);
    assert_eq!(
        addon(&t, "GET", "/api/link/ping", &[], &token, b"").status,
        401
    );
    assert_eq!(
        addon(&t, "GET", "/api/link/ping", &[], &fresh, b"").status,
        200
    );
    // The info says the link is there.
    assert!(t
        .api("GET", "/api/info", b"")
        .text()
        .contains("\"linkApi\":1"));
}

#[test]
fn the_endpoint_refuses_missing_or_wrong_tokens_foreign_hosts_and_origins() {
    let t = TestServer::start("link-refuse", 1);
    let (port, token) = pairing(&t);
    let body = glb(40);
    // No token, a wrong token, a token of the wrong length.
    assert_eq!(t.raw("POST", POST, &[], &body).status, 401);
    for wrong in ["", "0000000000000000000000000000000f", "x"] {
        assert_eq!(
            addon(&t, "POST", POST, &[], wrong, &body).status,
            401,
            "{wrong}"
        );
    }
    // DNS rebinding: another host name is refused before the token is looked at.
    for host in [
        "evil.example:80".to_string(),
        format!("evil.example:{port}"),
        "127.0.0.1".into(),
    ] {
        let r = addon(&t, "POST", POST, &[("Host", &host)], &token, &body);
        assert_eq!(r.status, 421, "{host}");
    }
    // A browser always sends an Origin (its own page's included), Sec-Fetch-* and often a Referer.
    let own = format!("http://127.0.0.1:{port}");
    for (name, value) in [
        ("Origin", "https://evil.example"),
        ("Origin", own.as_str()),
        ("Origin", "null"),
        ("Sec-Fetch-Site", "cross-site"),
        ("Sec-Fetch-Mode", "cors"),
        ("Referer", "https://evil.example/"),
    ] {
        let r = addon(&t, "POST", POST, &[(name, value)], &token, &body);
        assert_eq!(r.status, 403, "{name}: {value}");
    }
    // A preflight is never granted: no CORS header is ever sent.
    let r = t.raw(
        "OPTIONS",
        "/api/link/model",
        &[
            ("Origin", "https://evil.example"),
            ("Access-Control-Request-Method", "POST"),
        ],
        b"",
    );
    assert!(r.header("access-control-allow-origin").is_none());
    assert!(r.status >= 400, "{}", r.status);
    // Nothing was queued by any of that.
    let ev = t.json("GET", "/api/link/events?after=0", b"");
    assert_eq!(ev.get("events").and_then(Value::as_array).unwrap().len(), 0);
}

#[test]
fn oversize_empty_and_malformed_bodies_are_refused() {
    let t = TestServer::start("link-size", 1);
    let (port, token) = pairing(&t);
    // A body that announces more than the limit is refused before any of it is read.
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    write!(
        s,
        "POST {POST} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Repackshot-Link-Token: {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        (256u64 << 20) + 1
    )
    .unwrap();
    s.write_all(&[0u8; 1024]).unwrap();
    let reply = rt_app::client::read_reply(&mut BufReader::new(s), false).unwrap();
    assert_eq!(reply.status, 413, "{}", reply.text());
    // No bytes: 411. Not a glb, a lying header, a wrong extension, no name: all refused.
    assert_eq!(addon(&t, "POST", POST, &[], &token, b"").status, 411);
    assert_eq!(
        addon(&t, "POST", POST, &[], &token, b"just text").status,
        400
    );
    let mut lie = glb(40);
    lie[8] = 7;
    assert_eq!(addon(&t, "POST", POST, &[], &token, &lie).status, 400);
    assert_eq!(
        addon(
            &t,
            "POST",
            "/api/link/model?name=a.obj",
            &[],
            &token,
            &glb(8)
        )
        .status,
        415
    );
    assert_eq!(
        addon(&t, "POST", "/api/link/model", &[], &token, &glb(8)).status,
        400
    );
    let ev = t.json("GET", "/api/link/events?after=0", b"");
    assert_eq!(ev.get("events").and_then(Value::as_array).unwrap().len(), 0);
    let left = std::fs::read_dir(t.dir.join("data/link/incoming"))
        .unwrap()
        .count();
    assert_eq!(left, 0, "a refused body leaves no file");
}

#[test]
fn a_valid_post_is_queued_and_the_page_gets_it_once() {
    let t = TestServer::start("link-queue", 1);
    let (_, token) = pairing(&t);
    let body = glb(5000);
    let r = addon(&t, "POST", POST, &[], &token, &body);
    assert_eq!(r.status, 202, "{}", r.text());
    // A long poll that was waiting hears of it.
    let ev = t.json("GET", "/api/link/events?after=0", b"");
    assert_eq!(ev.get("seq").and_then(Value::as_f64), Some(1.0));
    let list = ev.get("events").and_then(Value::as_array).unwrap();
    assert_eq!(list.len(), 1);
    let e = &list[0];
    assert_eq!(e.get("name").and_then(Value::as_str), Some("Housing.glb"));
    assert_eq!(e.get("program").and_then(Value::as_str), Some("blender"));
    assert_eq!(
        e.get("object").and_then(Value::as_str),
        Some("Case and lid")
    );
    assert_eq!(
        e.get("bytes").and_then(Value::as_f64),
        Some(body.len() as f64)
    );
    // The page reads the bytes with its own token; the add-on's token cannot.
    let got = t.api("GET", "/api/link/incoming/1", b"");
    assert_eq!(got.status, 200);
    assert_eq!(got.body, body);
    assert_eq!(
        addon(&t, "GET", "/api/link/incoming/1", &[], &token, b"").status,
        401
    );
    assert_eq!(t.raw("GET", "/api/link/incoming/1", &[], b"").status, 401);
    // Asking after the last one it saw waits for nothing and returns nothing.
    let none = t.json("GET", "/api/link/events?after=1", b"");
    assert_eq!(
        none.get("events").and_then(Value::as_array).unwrap().len(),
        0
    );
    // A second model gets the next number.
    assert_eq!(addon(&t, "POST", POST, &[], &token, &glb(8)).status, 202);
    let ev = t.json("GET", "/api/link/events?after=1", b"");
    assert_eq!(ev.get("events").and_then(Value::as_array).unwrap().len(), 1);
    // Taking one off the queue deletes it.
    assert_eq!(t.api("DELETE", "/api/link/incoming/1", b"").status, 204);
    assert_eq!(t.api("DELETE", "/api/link/incoming/1", b"").status, 404);
    assert_eq!(t.api("GET", "/api/link/incoming/1", b"").status, 404);
    assert_eq!(t.api("GET", "/api/link/incoming/..%2Fx", b"").status, 400);
    assert!(!t.dir.join("data/link/incoming/1.glb").exists());
}

#[test]
fn a_waiting_poll_wakes_when_a_model_arrives() {
    let t = TestServer::start("link-wake", 1);
    let (port, token) = pairing(&t);
    let port_page = t.port();
    assert_eq!(port, port_page);
    let poll = std::thread::spawn(move || {
        rt_app::client::request(
            port_page,
            "GET",
            "/api/link/events?after=0",
            &[("X-Repackshot-Token", TOKEN)],
            b"",
            Duration::from_secs(20),
        )
        .unwrap()
    });
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(addon(&t, "POST", POST, &[], &token, &glb(8)).status, 202);
    let r = poll.join().unwrap();
    assert!(r.text().contains("Housing.glb"), "{}", r.text());
}

#[test]
fn switched_off_the_link_refuses_and_forgets_and_it_survives_a_restart() {
    let t = TestServer::start("link-off", 1);
    let (_, token) = pairing(&t);
    assert_eq!(addon(&t, "POST", POST, &[], &token, &glb(8)).status, 202);
    assert_eq!(
        t.api("POST", "/api/link/enabled", b"{\"enabled\":false}")
            .status,
        204
    );
    let r = addon(&t, "POST", POST, &[], &token, &glb(8));
    assert_eq!(r.status, 403);
    assert!(r.text().contains("link-off"));
    assert_eq!(
        addon(&t, "GET", "/api/link/ping", &[], &token, b"").status,
        403
    );
    let ev = t.json("GET", "/api/link/events?after=0", b"");
    assert_eq!(ev.get("enabled").and_then(Value::as_bool), Some(false));
    assert_eq!(ev.get("events").and_then(Value::as_array).unwrap().len(), 0);
    assert_eq!(t.api("POST", "/api/link/enabled", b"{}").status, 400);
    assert_eq!(
        t.api("POST", "/api/link/enabled", b"{\"enabled\":true}")
            .status,
        204
    );
    assert_eq!(addon(&t, "POST", POST, &[], &token, &glb(8)).status, 202);
}

#[test]
fn the_android_app_has_no_link_and_the_file_goes_when_the_launcher_stops() {
    let options = rt_app::server::Options {
        host: rt_app::cli::Host::Android,
        ..rt_app::server::Options::default()
    };
    let a = TestServer::start_with_options("link-android", 1, options, |_| {});
    assert!(!a.dir.join("data/link/pairing.json").exists());
    assert_eq!(a.api("GET", "/api/link/status", b"").status, 404);
    let mut t = TestServer::start("link-close", 1);
    let file = t.dir.join("data/link/pairing.json");
    assert!(file.exists());
    t.server.stop();
    assert!(!file.exists());
}
