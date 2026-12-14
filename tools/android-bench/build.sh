#!/bin/bash
# The Android test bench's APK (tools/android-bench/README.md): a commit's debuggable APK, built in WSL or on Linux
# as the release builds it (packaging/release.mjs --linux-only --android-debug), in its own Linux copy of the commit.
#   bash tools/android-bench/build.sh <commit.tar> <out-dir>
# The tar is `git -c core.autocrlf=false archive -o <commit.tar> <commit>` (made on Windows, read here).
set -euo pipefail
tar="${1:?a git archive of the commit}"
out="${2:?where the APK goes}"
CI="$HOME/.repackshot-ci"
BENCH="${REPACKSHOT_ANDROID_BENCH:-$CI/android-bench}"
export JAVA_HOME="$BENCH/jdk"
export ANDROID_HOME="$BENCH/sdk" ANDROID_SDK_ROOT="$BENCH/sdk"
export CARGO_HOME="$CI/cargo" RUSTUP_HOME="$CI/rustup"
export PATH="$CI/node/bin:$CARGO_HOME/bin:$BENCH/gradle/bin:$JAVA_HOME/bin:$PATH"
export RUSTUP_TOOLCHAIN=1.97.0
# The release draws its icon with Chromium (setup.sh installs Playwright's).
chrome="$(ls -d "$BENCH/browsers"/chromium-*/chrome-linux*/chrome 2>/dev/null | head -1)"
[ -n "$chrome" ] && export REPACKSHOT_CHROMIUM="$chrome"
work="$BENCH/work"
rm -rf "$work" && mkdir -p "$work" "$out"
tar xmf "$tar" -C "$work"
cd "$work"
npm ci --no-audit --no-fund --loglevel=error
npm run engine:build
npm run build
npm run cli:build
node packaging/release.mjs --skip-build --linux-only --android-debug
cp out/release/*-android-tablet-debug.apk "$out/"
ls -l "$out"/*.apk
