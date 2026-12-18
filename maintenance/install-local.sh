#!/usr/bin/env bash
# Build (unless --no-build) and install KeeWeb into the user's local prefix,
# with a launcher, app icon, desktop entry, and .kdbx default handler.
#
# Usage: maintenance/install-local.sh [--no-build] [--clean]
#   --no-build  Reuse the existing tmp/desktop/keeweb-linux-x64 build.
#   --clean     Passed to build-local.sh to reinstall node_modules.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD=1
BUILD_ARGS=()
for arg in "$@"; do
    case "$arg" in
        --no-build) BUILD=0 ;;
        --clean) BUILD_ARGS+=(--clean) ;;
        *) echo "Unknown option: $arg" >&2; exit 2 ;;
    esac
done

if [[ "$BUILD" == "1" ]]; then
    "$REPO_DIR/maintenance/build-local.sh" "${BUILD_ARGS[@]}"
fi

SRC="$REPO_DIR/tmp/desktop/keeweb-linux-x64"
if [[ ! -x "$SRC/keeweb" ]]; then
    echo "No build found at $SRC. Run maintenance/build-local.sh first." >&2
    exit 1
fi

OPT_DIR="$HOME/.local/opt/keeweb"
BIN_DIR="$HOME/.local/bin"
APPS_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons/hicolor/128x128/apps"

mkdir -p "$OPT_DIR" "$BIN_DIR" "$APPS_DIR" "$ICON_DIR"

# Replace the installed app tree cleanly so removed files do not linger.
rm -rf "$OPT_DIR"
mkdir -p "$OPT_DIR"
cp -a "$SRC/." "$OPT_DIR/"

install -m 0755 "$REPO_DIR/maintenance/keeweb-launcher" "$BIN_DIR/keeweb"
install -m 0644 "$REPO_DIR/graphics/128x128.png" "$ICON_DIR/keeweb.png"
sed "s|@HOME@|$HOME|g" "$REPO_DIR/maintenance/keeweb.desktop.in" > "$APPS_DIR/keeweb.desktop"
chmod 0644 "$APPS_DIR/keeweb.desktop"

if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi
if command -v xdg-mime >/dev/null 2>&1; then
    xdg-mime default keeweb.desktop application/x-keepass2 || true
fi

echo "Installed KeeWeb to $OPT_DIR"
echo "Launcher: $BIN_DIR/keeweb"
echo "Desktop entry: $APPS_DIR/keeweb.desktop"
