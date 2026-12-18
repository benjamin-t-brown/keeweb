#!/usr/bin/env bash
# Build KeeWeb's Linux desktop app locally from this checkout.
#
# Usage: maintenance/build-local.sh [--clean]
#   --clean   Reinstall node_modules (npm ci --ignore-scripts) before building.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

CLEAN=0
if [[ "${1:-}" == "--clean" ]]; then
    CLEAN=1
fi

# The repo pins its Node version in .nvmrc.
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    # shellcheck source=/dev/null
    source "$NVM_DIR/nvm.sh"
    nvm use >/dev/null 2>&1 || nvm install >/dev/null
fi
echo "Using node $(node --version) ($(command -v node))"

if [[ "$CLEAN" == "1" ]]; then
    rm -rf node_modules
fi

if [[ ! -d node_modules ]]; then
    # --ignore-scripts avoids the dead phantomjs@1.9.7 install script pulled in
    # by the old jsqrcode git dependency (its Bitbucket download is HTTP 410).
    npm ci --ignore-scripts
fi

# npm ci --ignore-scripts skips Electron's postinstall, so fetch its runtime
# binary explicitly if it is not present yet.
if [[ ! -x node_modules/electron/dist/electron ]]; then
    node node_modules/electron/install.js
fi

NODE_OPTIONS=--openssl-legacy-provider npm run dev-desktop-linux

APP_DIR="$REPO_DIR/tmp/desktop/keeweb-linux-x64"
if [[ ! -x "$APP_DIR/keeweb" ]]; then
    echo "Build finished but $APP_DIR/keeweb was not found." >&2
    exit 1
fi
echo "Built: $APP_DIR"
