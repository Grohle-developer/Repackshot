# Repackshot for Android tablets

The Android app (phase P9) is the same interface as the browser and desktop versions, in a full-screen WebView:
the APK carries the built interface (`dist/`, the engine's wasm included) and serves it to the WebView under its own
https origin, so it works with no network. `MainActivity.java` adds what a WebView lacks: the system's file picker for
imports and projects, saving to `Downloads/Repackshot` (the page's `downloadBlob` calls `RepackshotAndroid`), links
that open in the browser, restarting the page if Android stops it, and updating the app from inside it
(`Updater.java`, below).

Requirements on the tablet: Android 10 or later and an up-to-date Android System WebView (Chromium 105 or later:
WebGL 2 and wasm SIMD). It asks for nothing when installed; the first update from inside the app asks once to let
Repackshot install apps.

## The native engine

From phase P11 the APK also carries the desktop launcher, built static for the tablet's processor, as
`lib/<abi>/librepackshot.so` (`arm64-v8a` and `x86_64`). It is a program, not a JNI library: Android installs it in
the app's native library folder, the one place an app may run a program from. `Engine.java` starts it when the
activity starts (`--serve-only --host android`, its data in the app's `files/engine/`), and the page renders with it
in place of its own wasm engine. The page stays at its own origin and reaches the engine at `http://127.0.0.1:<port>`
with a token the app hands only to its page (`RepackshotAndroid.engine()`); that launcher grants CORS to the app's
origin alone, and the network security configuration allows plain HTTP to `127.0.0.1` alone. The launcher stops when
the app does (its standard input closes). If it is missing or does not start, the page renders with its own engine,
as before; `adb logcat -s Repackshot` shows its `engine:` lines, and its own log is in `files/engine/logs/`.

The app's way to its engine is tested on an emulator by the Android test bench (`tools/android-bench/README.md`): a
debug build of the APK, inspected from inside its page. A debug build lets its WebView be inspected and can take the
address of an engine the bench started (`files/engine/bench-engine.json`); the published APK does neither.

## Updating from inside the app

*Settings ▸ Updates* (and the notice at startup) works as on the desktop: the page asks GitHub for the latest release
and, for a newer one, offers *Install and restart*. `Updater.java` then downloads the release's
`Repackshot-<version>-android-tablet.apk` and `SHA256SUMS.txt` (only from the releases of the repository in
`src/data/update-feed.ts`), checks the SHA-256, checks that the package is `app.repackshot` and newer than the one
running, and hands it to Android's installer (`PackageInstaller`), which asks the person, closes the app and puts
the new version in place. From Android 12, an app that installed its own last version is updated without the
question. The manifest asks for `INTERNET` (the release feed and the download; a model by API if one is set up),
`REQUEST_INSTALL_PACKAGES` and `UPDATE_PACKAGES_WITHOUT_USER_ACTION`.

**The signing key decides whether an update installs.** Android replaces an app only with a package signed by the
same key. Versions up to 0.1.31 were each signed with the debug key of the machine that built them, so none of them
could update another; from 0.1.32 the release is signed with the repository's key (below). Moving from 0.1.31 or
earlier to a later version therefore needs the app uninstalled once (the files in `Downloads/Repackshot` stay);
after that, updates install from inside the app.

## Building

`npm run release` builds `out/release/Repackshot-<version>-android-tablet.apk` when an Android SDK is at hand
(`ANDROID_HOME`, with platform 35 and build tools 35) and `gradle` 8.11 or later is on the `PATH`, with Java 17 or
later. By hand, from the repository's root:

```bash
npm run engine:build && npm run build
mkdir -p packaging/android/build-assets && cp -r dist packaging/android/build-assets/app
# The native engine (optional: without it the app renders with the page's engine).
rustup target add aarch64-unknown-linux-musl x86_64-unknown-linux-musl
CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld \
CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_RUSTFLAGS="-C link-self-contained=yes -C target-feature=+crt-static" \
  cargo build --manifest-path engine/Cargo.toml --release -p rt-app --target aarch64-unknown-linux-musl
cargo build --manifest-path engine/Cargo.toml --release -p rt-app --target x86_64-unknown-linux-musl
mkdir -p packaging/android/build-jni/arm64-v8a packaging/android/build-jni/x86_64
cp engine/target/aarch64-unknown-linux-musl/release/repackshot packaging/android/build-jni/arm64-v8a/librepackshot.so
cp engine/target/x86_64-unknown-linux-musl/release/repackshot packaging/android/build-jni/x86_64/librepackshot.so
gradle -p packaging/android assembleRelease -PrepackshotVersion=$(node -p "require('./package.json').version")
```

The ARM64 build needs no NDK and no cross compiler: Rust links it with its own `rust-lld` and musl's start files.

The APK is `packaging/android/app/build/outputs/apk/release/app-release.apk`.

## Signing

With `REPACKSHOT_ANDROID_KEYSTORE` (a keystore file), `REPACKSHOT_ANDROID_KEYSTORE_PASSWORD`,
`REPACKSHOT_ANDROID_KEY_ALIAS` and `REPACKSHOT_ANDROID_KEY_PASSWORD` set, the APK is signed with that key; in CI
they come from the repository's secrets (the keystore as `REPACKSHOT_ANDROID_KEYSTORE_BASE64`). Without them it is
signed with Android's debug key: it installs, but Android only updates an app with one signed by the same key, so
moving between a debug-signed and a release-signed APK needs the app removed first (its projects are in Downloads).

## Installing

Copy the APK to the tablet and open it; Android asks once to allow installing apps from that source.
