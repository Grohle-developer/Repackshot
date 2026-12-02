#!/bin/sh
# Adds Repackshot to this user's applications menu: the icon and a copy of
# repackshot.desktop that points at the repackshot next to this script. It also
# registers the project file type (.repack), so a double-click opens it here
# and the file manager shows the project icon.
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
icons="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/256x256/apps"
mime="${XDG_DATA_HOME:-$HOME/.local/share}/mime"
mimeicons="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/256x256/mimetypes"
mkdir -p "$apps" "$icons" "$mime/packages" "$mimeicons"
cp "$dir/icon.png" "$icons/repackshot.png"
cp "$dir/project-icon.png" "$mimeicons/application-x-repackshot-project.png"
cp "$dir/repackshot-mime.xml" "$mime/packages/repackshot.xml"
escaped=$(printf '%s' "$dir/repackshot" | sed 's/[\\"`$]/\\\\&/g')
sed "s|^Exec=.*|Exec=\"$escaped\" %f|" "$dir/repackshot.desktop" > "$apps/repackshot.desktop"
# The caches the desktop reads; without these tools the desktop finds the files at its next login.
command -v update-mime-database >/dev/null 2>&1 && update-mime-database "$mime" >/dev/null 2>&1 || true
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$apps" >/dev/null 2>&1 || true
echo "Added $apps/repackshot.desktop"
