//! Renders without a window, seen from the application (phase P8, the Settings section *CLI and
//! MCP*): where this copy keeps `repackshot-cli` (its Node script) and `rt`, and which Node.js the
//! command line would run with. `GET /api/automation` answers it; the page builds the commands
//! and the MCP configurations from the paths, so what the person copies runs on this computer.
//!
//! The packages put them beside the program: `cli/repackshot-cli.mjs` and `rt` (`rt.exe`) next
//! to `repackshot`; the Linux portable adds a `repackshot-cli` script, the Windows portable
//! `repackshot-cli.cmd`; the `.deb` (`package.txt` beside the program) puts `repackshot-cli` and
//! `repackshot-rt` in `/usr/bin`. (Y17: the Windows installer carries them too, in the install folder, whose path
//! never holds a version: what an MCP client registers keeps working across updates.)

use crate::json::Object;
use crate::process;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// What this copy has for renders without a window.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Automation {
    /// The command to type (`repackshot-cli`, its `.cmd`, or `/usr/bin/repackshot-cli`).
    pub cli: Option<PathBuf>,
    /// The Node script itself (`cli/repackshot-cli.mjs`): what an MCP client starts with `node`.
    pub script: Option<PathBuf>,
    /// The engine's command line renderer.
    pub rt: Option<PathBuf>,
}

/// Where the files are for a program in `exe_dir` on `os` (`windows`, `linux`...); `usr_bin` is
/// where a package manager's copy puts its commands (`/usr/bin`). Only files that exist count.
pub fn locate(exe_dir: &Path, os: &str, usr_bin: &Path) -> Automation {
    let some = |p: PathBuf| p.is_file().then_some(p);
    let windows = os == "windows";
    let packaged = exe_dir.join(crate::update::PACKAGE_MARK).is_file();
    let script = some(exe_dir.join("cli").join("repackshot-cli.mjs"));
    let (cli, rt) = if packaged {
        (
            some(usr_bin.join("repackshot-cli")),
            some(usr_bin.join("repackshot-rt")),
        )
    } else if windows {
        (
            some(exe_dir.join("repackshot-cli.cmd")),
            some(exe_dir.join("rt.exe")),
        )
    } else {
        (
            some(exe_dir.join("repackshot-cli")),
            some(exe_dir.join("rt")),
        )
    };
    Automation { cli, script, rt }
}

/// The version `node --version` prints (`v22.11.0` → `22.11.0`), or `None` when there is no
/// Node.js on the `PATH` or it does not answer within a few seconds. Asked once per launch.
pub fn node_version() -> Option<String> {
    static CACHE: Mutex<Option<Option<String>>> = Mutex::new(None);
    let mut cache = CACHE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(v) = cache.as_ref() {
        return v.clone();
    }
    let v = ask_node();
    *cache = Some(v.clone());
    v
}

fn ask_node() -> Option<String> {
    let node = if cfg!(windows) { "node.exe" } else { "node" };
    let mut cmd = process::command(node, &["--version"]);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < Duration::from_secs(5) => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut out = String::new();
    std::io::Read::read_to_string(child.stdout.as_mut()?, &mut out).ok()?;
    parse_node_version(&out)
}

/// `v22.11.0\n` → `22.11.0`; anything else → `None`.
pub fn parse_node_version(text: &str) -> Option<String> {
    let v = text.trim().strip_prefix('v')?;
    let ok = !v.is_empty()
        && v.split('.')
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    ok.then(|| v.to_string())
}

/// The answer of `GET /api/automation`.
pub fn to_json(a: &Automation, node: Option<&str>) -> String {
    let path = |p: &Option<PathBuf>| p.as_ref().map(|p| p.to_string_lossy().into_owned());
    Object::new()
        .opt_str("cli", path(&a.cli).as_deref())
        .opt_str("script", path(&a.script).as_deref())
        .opt_str("rt", path(&a.rt).as_deref())
        .opt_str("node", node)
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json;

    fn folder(name: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("rt-app-automation-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("cli")).unwrap();
        d
    }

    #[test]
    fn the_portables_keep_it_beside_the_program() {
        let d = folder("portable");
        let none = locate(&d, "linux", &d.join("usr-bin"));
        assert_eq!(none, Automation::default(), "the installer's copy has none");
        std::fs::write(d.join("cli").join("repackshot-cli.mjs"), "").unwrap();
        std::fs::write(d.join("repackshot-cli"), "").unwrap();
        std::fs::write(d.join("rt"), "").unwrap();
        std::fs::write(d.join("repackshot-cli.cmd"), "").unwrap();
        std::fs::write(d.join("rt.exe"), "").unwrap();
        let linux = locate(&d, "linux", &d.join("usr-bin"));
        assert_eq!(linux.cli, Some(d.join("repackshot-cli")));
        assert_eq!(linux.rt, Some(d.join("rt")));
        assert_eq!(linux.script, Some(d.join("cli").join("repackshot-cli.mjs")));
        let windows = locate(&d, "windows", &d.join("usr-bin"));
        assert_eq!(windows.cli, Some(d.join("repackshot-cli.cmd")));
        assert_eq!(windows.rt, Some(d.join("rt.exe")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_package_puts_its_commands_in_usr_bin() {
        let d = folder("deb");
        let bin = d.join("usr-bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(d.join(crate::update::PACKAGE_MARK), "deb\n").unwrap();
        std::fs::write(d.join("cli").join("repackshot-cli.mjs"), "").unwrap();
        std::fs::write(d.join("rt"), "").unwrap();
        std::fs::write(bin.join("repackshot-cli"), "").unwrap();
        std::fs::write(bin.join("repackshot-rt"), "").unwrap();
        let a = locate(&d, "linux", &bin);
        assert_eq!(a.cli, Some(bin.join("repackshot-cli")));
        assert_eq!(a.rt, Some(bin.join("repackshot-rt")));
        assert_eq!(a.script, Some(d.join("cli").join("repackshot-cli.mjs")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn node_versions_and_the_answer() {
        assert_eq!(parse_node_version("v22.11.0\n"), Some("22.11.0".into()));
        assert_eq!(parse_node_version("22.11.0"), None);
        assert_eq!(parse_node_version("v22.x"), None);
        assert_eq!(parse_node_version(""), None);
        let a = Automation {
            cli: Some(PathBuf::from("/opt/x/repackshot-cli")),
            script: None,
            rt: Some(PathBuf::from("/opt/x/rt")),
        };
        let v = json::parse(&to_json(&a, Some("22.11.0"))).unwrap();
        assert_eq!(
            v.get("cli").and_then(json::Value::as_str),
            Some("/opt/x/repackshot-cli")
        );
        assert!(v.get("script").is_some_and(json::Value::is_null));
        assert_eq!(v.get("node").and_then(json::Value::as_str), Some("22.11.0"));
    }
}
