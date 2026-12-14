//! `rt-app`: the Repackshot desktop launcher (`repackshot`).
//!
//! A program written with `std` only: it serves the interface (Vite's `dist/`, shipped as
//! `app/`) on `127.0.0.1`, opens it in its own window (WebView2 on Windows, [`platform`]) or in
//! an app window of Edge or Chromium, renders with `rt-core` natively on every thread
//! (`/api/render`), stores AI models in the data folder (`/api/models`, checked with its own
//! SHA-256), detects the hardware for the model recommendation (`/api/hardware`, `repackshot
//! --hardware`), keeps the page's state in the data folder (`/api/store`, `/api/storage`: the
//! page is only the interface) and quits when the window closes.
//! The API contract is in this crate's `README.md`.
//!
//! No `unsafe` outside `platform` (CLAUDE.md rule 8b): the native window has to call Win32 and
//! WebView2's COM interface through FFI, and every block there says why it is sound.

#![deny(unsafe_code)]
#![deny(missing_docs)]

pub mod ai;
pub mod appdata;
pub mod automation;
pub mod browser;
pub mod cli;
pub mod client;
pub mod dialogs;
pub mod files;
pub mod handoff;
pub mod hardware;
pub mod http;
pub mod install_mark;
pub mod instance;
pub mod json;
pub mod kept;
pub mod launcher;
pub mod link;
pub mod log;
pub mod models;
pub mod net;
pub mod paths;
#[allow(unsafe_code)]
pub mod platform;
pub mod port;
pub mod process;
pub mod recommend;
pub mod render;
pub mod server;
pub mod sha256;
pub mod static_files;
pub mod token;
pub mod update;

/// A fresh, empty folder for a test.
#[cfg(test)]
pub(crate) fn test_dir(name: &str) -> std::path::PathBuf {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "rt-app-{name}-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("test folder");
    dir
}
