//! The pointer to the current install (phase Y17): `<user data>/install.json`, written each time the
//! desktop launcher starts, says which Repackshot is the one in use (its version, its folder, its
//! command line). A stale copy of `repackshot-cli` (an old portable folder, a path an assistant
//! registered long ago) reads it and says "a newer one is installed at X"
//! (`src/cli/update-notice.ts`). An update starts the new launcher, which rewrites it: so the pointer
//! follows every update, installed or portable, with nothing extra to do.
//!
//! The file lives in the user's own data folder (`%LOCALAPPDATA%\Repackshot`,
//! `~/.local/share/repackshot`), also for a portable copy, because a stale copy has to know where to
//! look. It holds paths and a version, nothing else. A copy never takes the pointer from a *newer*
//! one that is still installed (an old portable that is opened by chance must not point backwards),
//! and a launcher started with `--data-dir` leaves it alone.

use crate::json::{self, Object, Value};
use crate::paths::{self, Env, Paths};
use std::io;
use std::path::{Path, PathBuf};

/// The file's name, in the user's data folder.
pub const FILE: &str = "install.json";

/// What the pointer says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mark {
    /// The app version (`0.2.12`).
    pub version: String,
    /// The program's folder.
    pub dir: PathBuf,
    /// `cli/repackshot-cli.mjs`, what an MCP client starts with `node`.
    pub script: PathBuf,
    /// The command to type, when the package has one (`repackshot-cli.cmd`, `/usr/bin/repackshot-cli`).
    pub command: Option<PathBuf>,
    /// Running from a portable folder.
    pub portable: bool,
}

impl Mark {
    /// The pointer of the copy in `paths` at `version`; `None` when this copy has no command line
    /// (the Android app, a folder without `cli/`): it has nothing to point at.
    pub fn of(version: &str, paths: &Paths, os: &str, usr_bin: &Path) -> Option<Mark> {
        let found = crate::automation::locate(&paths.exe_dir, os, usr_bin);
        Some(Mark {
            version: version.to_string(),
            dir: paths.exe_dir.clone(),
            script: found.script?,
            command: found.cli,
            portable: paths.portable,
        })
    }

    /// The file's text.
    pub fn to_json(&self) -> String {
        let path = |p: &Path| p.to_string_lossy().into_owned();
        Object::new()
            .str("version", &self.version)
            .str("dir", &path(&self.dir))
            .str("script", &path(&self.script))
            .opt_str("command", self.command.as_deref().map(path).as_deref())
            .bool("portable", self.portable)
            .build()
    }
}

/// `1.2.3` or `1.2.3-pre` as a sortable key (a release sorts after its own pre-releases); `None` when
/// it is not a version.
fn version_key(text: &str) -> Option<(u64, u64, u64, bool)> {
    let text = text.trim().trim_start_matches(['v', 'V']);
    let (core, release) = match text.split_once('-') {
        Some((c, _)) => (c, false), // a pre-release
        None => (text, true),       // a release
    };
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    let key = (parts.next()??, parts.next()??, parts.next()??, release);
    parts.next().is_none().then_some(key)
}

/// Whether `mark` should replace the pointer `existing` (its text, when there is one): when there is
/// none or it is unreadable, when it names this same folder (the copy was updated, or replaced by an
/// older one on purpose), when what it points at is gone, or when this version is the same or newer.
pub fn replaces(existing: Option<&str>, mark: &Mark, exists: &dyn Fn(&Path) -> bool) -> bool {
    let Some(old) = existing.and_then(|t| json::parse(t).ok()) else {
        return true;
    };
    let text = |key: &str| old.get(key).and_then(Value::as_str).map(str::to_string);
    let (Some(version), Some(dir), Some(script)) = (text("version"), text("dir"), text("script"))
    else {
        return true;
    };
    if Path::new(&dir) == mark.dir || !exists(Path::new(&script)) {
        return true;
    }
    match (version_key(&mark.version), version_key(&version)) {
        (Some(new), Some(old)) => new >= old,
        // A version that cannot be read is no reason to keep or to lose the pointer: the newest launch wins.
        _ => true,
    }
}

/// Writes the pointer into `user_dir` when it should change. Returns whether it wrote.
pub fn write(user_dir: &Path, mark: &Mark) -> io::Result<bool> {
    let path = user_dir.join(FILE);
    let existing = std::fs::read_to_string(&path).ok();
    if !replaces(existing.as_deref(), mark, &|p| p.is_file()) {
        return Ok(false);
    }
    let body = mark.to_json();
    if existing.as_deref() == Some(body.as_str()) {
        return Ok(false);
    }
    std::fs::create_dir_all(user_dir)?;
    crate::appdata::write_atomic(&path, body.as_bytes())?;
    Ok(true)
}

/// The launcher's start-up step: points the user's data folder at this copy. Never fails the start.
pub fn record(version: &str, paths: &Paths) {
    let env = Env::current();
    let Some(user_dir) = paths::default_data_dir(&env, cfg!(windows)) else {
        return;
    };
    let Some(mark) = Mark::of(version, paths, std::env::consts::OS, Path::new("/usr/bin")) else {
        return;
    };
    match write(&user_dir, &mark) {
        Ok(true) => crate::log!("install pointer: {} points at {}", FILE, mark.dir.display()),
        Ok(false) => {}
        Err(e) => crate::log!(
            "install pointer: cannot write {}: {e}",
            user_dir.join(FILE).display()
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mark(version: &str, dir: &str) -> Mark {
        Mark {
            version: version.into(),
            dir: PathBuf::from(dir),
            script: PathBuf::from(dir).join("cli").join("repackshot-cli.mjs"),
            command: Some(PathBuf::from(dir).join("repackshot-cli.cmd")),
            portable: false,
        }
    }

    fn installed(dir: &Path) {
        std::fs::create_dir_all(dir.join("cli")).unwrap();
        std::fs::write(dir.join("cli").join("repackshot-cli.mjs"), "cli").unwrap();
    }

    #[test]
    fn versions_sort_numerically_and_a_release_follows_its_pre_releases() {
        let k = |t| version_key(t).unwrap();
        assert!(k("0.2.12") > k("0.2.11"));
        assert!(k("0.10.0") > k("0.9.9"));
        assert!(k("1.0.0") > k("1.0.0-beta.2"));
        assert_eq!(k("v0.2.0"), k("0.2.0"));
        assert!(version_key("0.2").is_none());
        assert!(version_key("soon").is_none());
        assert!(version_key("1.2.3.4").is_none());
    }

    #[test]
    fn the_json_is_what_the_command_line_reads() {
        let text = mark("0.2.12", "/opt/repackshot").to_json();
        let v = json::parse(&text).unwrap();
        assert_eq!(v.get("version").and_then(Value::as_str), Some("0.2.12"));
        assert_eq!(
            v.get("dir").and_then(Value::as_str),
            Some("/opt/repackshot")
        );
        assert!(v
            .get("script")
            .and_then(Value::as_str)
            .unwrap()
            .ends_with("repackshot-cli.mjs"));
        assert_eq!(v.get("portable").and_then(Value::as_bool), Some(false));
    }

    #[test]
    fn a_first_start_writes_and_a_second_with_nothing_new_does_not() {
        let user = crate::test_dir("mark-first");
        let app = crate::test_dir("mark-first-app");
        installed(&app);
        let m = mark("0.2.12", app.to_str().unwrap());
        assert!(write(&user, &m).unwrap());
        assert!(!write(&user, &m).unwrap());
        assert!(std::fs::read_to_string(user.join(FILE))
            .unwrap()
            .contains("0.2.12"));
    }

    #[test]
    fn an_update_of_the_same_folder_rewrites_it_even_to_an_older_version() {
        let user = crate::test_dir("mark-same");
        let app = crate::test_dir("mark-same-app");
        installed(&app);
        let dir = app.to_str().unwrap();
        assert!(write(&user, &mark("0.2.12", dir)).unwrap());
        assert!(write(&user, &mark("0.2.13", dir)).unwrap());
        assert!(write(&user, &mark("0.2.11", dir)).unwrap());
        assert!(std::fs::read_to_string(user.join(FILE))
            .unwrap()
            .contains("0.2.11"));
    }

    #[test]
    fn an_older_copy_opened_by_chance_does_not_point_backwards() {
        let user = crate::test_dir("mark-older");
        let new = crate::test_dir("mark-older-new");
        let old = crate::test_dir("mark-older-old");
        installed(&new);
        installed(&old);
        assert!(write(&user, &mark("0.2.12", new.to_str().unwrap())).unwrap());
        assert!(!write(&user, &mark("0.2.0", old.to_str().unwrap())).unwrap());
        let text = std::fs::read_to_string(user.join(FILE)).unwrap();
        assert!(text.contains("0.2.12"), "{text}");
        // A newer copy elsewhere does take it.
        assert!(write(&user, &mark("0.2.13", old.to_str().unwrap())).unwrap());
    }

    #[test]
    fn a_pointer_to_something_removed_or_unreadable_is_replaced() {
        let user = crate::test_dir("mark-gone");
        let gone = crate::test_dir("mark-gone-old"); // no cli/ inside: what it pointed at is gone
        let app = crate::test_dir("mark-gone-app");
        installed(&app);
        std::fs::write(
            user.join(FILE),
            mark("9.0.0", gone.to_str().unwrap()).to_json(),
        )
        .unwrap();
        assert!(write(&user, &mark("0.2.12", app.to_str().unwrap())).unwrap());
        std::fs::write(user.join(FILE), "not json").unwrap();
        assert!(write(&user, &mark("0.2.13", app.to_str().unwrap())).unwrap());
    }

    #[test]
    fn a_copy_without_a_command_line_has_no_pointer() {
        let dir = crate::test_dir("mark-none");
        let paths = Paths {
            exe_dir: dir.clone(),
            app_dir: dir.join("app"),
            data_dir: dir.join("data"),
            portable: false,
        };
        assert!(Mark::of("0.2.12", &paths, "linux", &dir).is_none());
        installed(&dir);
        let m = Mark::of("0.2.12", &paths, "linux", &dir).unwrap();
        assert_eq!(m.script, dir.join("cli").join("repackshot-cli.mjs"));
    }
}
