//! A project file for the next window of a launcher that is already running.
//!
//! A double-click on a `.repack` starts `repackshot <file>`. With no launcher running, that one
//! serves the file to its own window (`/api/startup-project`). With one running, the second
//! launch only opens another window to it and exits ([`crate::instance`]), so it leaves the
//! file's path here first, as a small file in `<data>/handoff/`, and the running launcher gives
//! it to the next window that asks. The path never comes from a request: only a program that can
//! write the data folder (the person's own) can leave one, and only a project file is taken.

use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// How long a path waits for its window. One left by a launch whose window never came up must
/// not open in some later, unrelated window.
pub const MAX_AGE: Duration = Duration::from_secs(60);

/// True for a project file's name (`.repack` or `.repack.json`, any case).
pub fn is_project(path: &Path) -> bool {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    name.ends_with(".repack") || name.ends_with(".repack.json")
}

/// The path as the running launcher will read it: absolute, whatever folder it was typed in.
pub fn absolute(file: &Path) -> PathBuf {
    std::path::absolute(file).unwrap_or_else(|_| file.to_path_buf())
}

/// Leaves `file` for the next window. `dir` is `<data>/handoff`.
pub fn leave(dir: &Path, file: &Path) -> io::Result<()> {
    let text = absolute(file)
        .into_os_string()
        .into_string()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "the path is not Unicode"))?;
    std::fs::create_dir_all(dir)?;
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    // Written whole under another name, then renamed: a reader never sees half a path.
    let name = format!("{nanos:024}-{}", std::process::id());
    let part = dir.join(format!("{name}.part"));
    std::fs::write(&part, text)?;
    std::fs::rename(&part, dir.join(format!("{name}.path")))
}

/// Takes the oldest path left in `dir` that is still fresh and names a project file, and removes
/// every one it read (stale and refused ones too). `None` when there is none.
pub fn take(dir: &Path) -> Option<PathBuf> {
    let mut left: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "path"))
        .collect();
    left.sort();
    let mut found = None;
    for entry in left {
        if found.is_some() {
            break;
        }
        let fresh = std::fs::metadata(&entry)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age <= MAX_AGE);
        let text = std::fs::read_to_string(&entry).ok();
        let _ = std::fs::remove_file(&entry);
        if let Some(path) = text.map(PathBuf::from) {
            if fresh && path.is_absolute() && is_project(&path) {
                found = Some(path);
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_left_is_taken_once_in_the_order_left() {
        let dir = crate::test_dir("handoff").join("handoff");
        assert_eq!(take(&dir), None, "no folder yet");
        let a = dir.join("a b.repack");
        let b = dir.join("ñ.REPACK.JSON");
        leave(&dir, &a).unwrap();
        std::thread::sleep(Duration::from_millis(5));
        leave(&dir, &b).unwrap();
        assert_eq!(take(&dir), Some(a));
        assert_eq!(take(&dir), Some(b));
        assert_eq!(take(&dir), None);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    }

    #[test]
    fn a_relative_path_is_left_absolute() {
        let dir = crate::test_dir("handoff-rel").join("handoff");
        leave(&dir, Path::new("bottle.repack")).unwrap();
        let got = take(&dir).unwrap();
        assert!(got.is_absolute(), "{}", got.display());
        assert!(got.ends_with("bottle.repack"));
    }

    #[test]
    fn only_a_fresh_project_file_is_taken() {
        let dir = crate::test_dir("handoff-refused").join("handoff");
        std::fs::create_dir_all(&dir).unwrap();
        // Not a project file, a relative path, and half a write: none is taken, the two read are removed.
        let secret = dir.join("secret.txt");
        std::fs::write(dir.join("1.path"), secret.to_string_lossy().as_bytes()).unwrap();
        std::fs::write(dir.join("2.path"), b"relative.repack").unwrap();
        std::fs::write(dir.join("3.part"), b"/half/written.repack").unwrap();
        assert_eq!(take(&dir), None);
        assert!(!dir.join("1.path").exists() && !dir.join("2.path").exists());
        assert!(dir.join("3.part").exists());
        assert!(is_project(Path::new("x.repack")) && is_project(Path::new("X.Repack.Json")));
        assert!(!is_project(Path::new("x.json")) && !is_project(Path::new("repack")));
    }

    #[test]
    fn a_stale_path_is_removed_and_not_taken() {
        let dir = crate::test_dir("handoff-stale").join("handoff");
        let file = dir.join("old.repack");
        leave(&dir, &file).unwrap();
        let entry = std::fs::read_dir(&dir)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let old = SystemTime::now() - MAX_AGE - Duration::from_secs(5);
        std::fs::File::options()
            .write(true)
            .open(&entry)
            .unwrap()
            .set_modified(old)
            .unwrap();
        assert_eq!(take(&dir), None);
        assert!(!entry.exists());
    }
}
