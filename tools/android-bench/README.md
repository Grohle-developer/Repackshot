# The Android test bench

The Android app on an emulator, checked from inside its page. It exists because the native engine and the graphics card
failed on a real tablet in ways no desktop test saw: a WebView refuses requests that Chrome on a computer allows. The
bench runs in WSL (or on Linux) with KVM. The image is Android 15 x86_64, and the APK carries an x86_64 build of the
engine, so the path from the page to the engine is the same one an ARM tablet takes. The ARM build of the engine itself
is checked under qemu (`packaging` tests).

## Setting it up (once)

```bash
# In WSL, as root: the emulator's libraries, and your user in the kvm group.
wsl -d Ubuntu -u root -- bash tools/android-bench/root.sh <user>
# As your user: JDK 21, the Android SDK, the emulator, the Android 15 image, Gradle 8.11, and the Rust targets.
bash tools/android-bench/setup.sh
```

Everything goes under `~/.repackshot-ci/android-bench` (about 8 GB).

## Testing a commit

```bash
git -c core.autocrlf=false archive -o out/bench.tar <commit>          # on Windows
bash tools/android-bench/build.sh out/bench.tar out/android-bench      # in WSL: the debuggable APK
node tools/android-bench/run.mjs out/android-bench/<name>-debug.apk    # in WSL: boot, install, check
```

`run.mjs` boots the emulator with no window, installs the APK, starts the app, and connects to its page over adb with
the Chrome DevTools Protocol. A debug build's WebView can be inspected; the published APK's cannot. From the page it
records:

- what `RepackshotAndroid.engine()` answered, and whether the page's own request to `/api/info` got through, with the
  error if it did not;
- the bridge's `engineState()` and the WebView console lines (`console('')`);
- whether the WebView has WebGPU, and its adapter.

It leaves `report.json`, a screenshot of the page, logcat's `Repackshot` and `chromium` lines and the engine's log in
`out/android-bench`. It exits non-zero when the page cannot reach the engine. `--keep` leaves the emulator running for
`adb` or `chrome://inspect`.

The emulator's graphics are software (SwiftShader). A WebGPU result there says nothing about an Adreno or a Mali, so
the card's own faults still need a real tablet. What the bench proves is the app's wiring: the bridge, the engine
process, the WebView's network rules and the fallbacks.
