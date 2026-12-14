#!/bin/bash
# The Android test bench's one root step (tools/android-bench/README.md): the emulator's system libraries, and the
# user in the kvm group so the emulator can use /dev/kvm. In WSL: `wsl -d Ubuntu -u root -- bash tools/android-bench/root.sh <user>`.
set -euo pipefail
user="${1:?the user who runs the bench}"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libpulse0 libnss3 libxcomposite1 libxcursor1 libxi6 libxtst6 libasound2t64 libgl1 libxkbfile1 libbsd0 libxdamage1 >/dev/null
# Chromium's libraries (the release draws its icon with it).
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libxkbcommon0 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libatspi2.0-0t64 >/dev/null
usermod -aG kvm "$user"
echo "kvm group: $(id -nG "$user")"
