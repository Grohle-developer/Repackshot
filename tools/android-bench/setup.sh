#!/bin/bash
# The Android test bench's tools, in WSL or on Linux (tools/android-bench/README.md): an Android SDK with its emulator
# and an Android 15 x86_64 system image (the APK's x86_64 engine runs there natively, through KVM), Gradle for the
# APK, and the Rust targets of the APK's engines. Everything goes under ~/.repackshot-ci/android-bench; nothing is
# installed system-wide but the emulator's libraries (apt, run as root by `root.sh`). Run it again to update.
set -euo pipefail

BENCH="${REPACKSHOT_ANDROID_BENCH:-$HOME/.repackshot-ci/android-bench}"
SDK="$BENCH/sdk"
GRADLE_VERSION=8.11.1
# Google's command-line tools (the SDK manager); a newer build works the same.
TOOLS_ZIP=commandlinetools-linux-13114758_latest.zip
API=35
IMAGE="system-images;android-$API;google_apis;x86_64"

mkdir -p "$BENCH" "$SDK"
cd "$BENCH"

# A JDK for the SDK manager and Gradle (Temurin 21, from Adoptium's API).
if [ ! -x "$BENCH/jdk/bin/java" ]; then
  echo "== JDK 21"
  curl -fsSL -o jdk.tar.gz "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse"
  mkdir -p jdk && tar xzf jdk.tar.gz -C jdk --strip-components=1 && rm jdk.tar.gz
fi
export JAVA_HOME="$BENCH/jdk"
export PATH="$JAVA_HOME/bin:$PATH"

if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "== Android command-line tools"
  curl -fsSL -o tools.zip "https://dl.google.com/android/repository/$TOOLS_ZIP"
  rm -rf "$SDK/cmdline-tools" && mkdir -p "$SDK/cmdline-tools"
  python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" tools.zip "$SDK/cmdline-tools"
  mv "$SDK/cmdline-tools/cmdline-tools" "$SDK/cmdline-tools/latest" && rm tools.zip
  chmod +x "$SDK/cmdline-tools/latest/bin/"*
fi
SDKM="$SDK/cmdline-tools/latest/bin/sdkmanager"

echo "== SDK packages"
# (yes ends on a broken pipe when the manager stops reading: not a failure.)
(yes || true) | "$SDKM" --sdk_root="$SDK" --licenses >/dev/null || true
"$SDKM" --sdk_root="$SDK" --install "platform-tools" "emulator" "platforms;android-$API" "build-tools;35.0.0" "$IMAGE" | grep -v '^\[' || true
chmod +x "$SDK/emulator/emulator" "$SDK/platform-tools/adb" 2>/dev/null || true

if [ ! -x "$BENCH/gradle/bin/gradle" ]; then
  echo "== Gradle $GRADLE_VERSION"
  curl -fsSL -o gradle.zip "https://services.gradle.org/distributions/gradle-$GRADLE_VERSION-bin.zip"
  python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" gradle.zip "$BENCH"
  rm -rf "$BENCH/gradle" && mv "$BENCH/gradle-$GRADLE_VERSION" "$BENCH/gradle" && rm gradle.zip
  chmod +x "$BENCH/gradle/bin/gradle"
fi

echo "== Rust targets of the APK's engines"
RUSTUP="${CARGO_HOME:-$HOME/.repackshot-ci/cargo}/bin/rustup"
[ -x "$RUSTUP" ] || RUSTUP=rustup
RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.repackshot-ci/rustup}" "$RUSTUP" target add --toolchain 1.97.0 aarch64-unknown-linux-musl x86_64-unknown-linux-musl x86_64-unknown-linux-gnu >/dev/null

echo "== Chromium (the release draws its icon with it)"
if [ -z "$(ls -d "$BENCH/browsers"/chromium-* 2>/dev/null)" ]; then
  PATH="$HOME/.repackshot-ci/node/bin:$PATH" PLAYWRIGHT_BROWSERS_PATH="$BENCH/browsers" npx --yes playwright@1 install chromium >/dev/null
fi

echo "== The emulator's virtual device"
AVD_HOME="$BENCH/avd"
mkdir -p "$AVD_HOME"
if [ ! -d "$AVD_HOME/repackshot-bench.avd" ]; then
  echo no | ANDROID_AVD_HOME="$AVD_HOME" ANDROID_SDK_ROOT="$SDK" "$SDK/cmdline-tools/latest/bin/avdmanager" create avd -n repackshot-bench -k "$IMAGE" -d pixel_tablet --force >/dev/null
fi

echo "== Ready: $BENCH"
ls -l /dev/kvm
id -nG | grep -qw kvm || echo "NOTE: $USER is not in the kvm group: run tools/android-bench/root.sh as root (wsl -u root)."
