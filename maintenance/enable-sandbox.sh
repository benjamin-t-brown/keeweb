#!/usr/bin/env bash
# Enable Chromium's SUID sandbox for the locally installed KeeWeb build.
# Requires sudo because chrome-sandbox must be owned by root with mode 4755.
# The ~/.local/bin/keeweb launcher detects this and stops passing --no-sandbox.

set -euo pipefail

SANDBOX="$HOME/.local/opt/keeweb/chrome-sandbox"
if [[ ! -f "$SANDBOX" ]]; then
    echo "Not found: $SANDBOX" >&2
    echo "Run maintenance/install-local.sh first." >&2
    exit 1
fi

sudo chown root:root "$SANDBOX"
sudo chmod 4755 "$SANDBOX"

echo "Sandbox enabled:"
ls -l "$SANDBOX"
