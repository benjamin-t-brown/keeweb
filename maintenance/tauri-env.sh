#!/usr/bin/env bash
# Source this before running cargo/tauri commands in this checkout.
# Usage: source maintenance/tauri-env.sh
#
# On a normal machine install the Tauri Linux prerequisites with apt:
#   sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev \
#     libayatana-appindicator3-dev librsvg2-dev libsoup-3.0-dev \
#     libssl-dev libudev-dev build-essential
#
# On this workstation the dev packages are staged in ~/.local/tauri-sysroot
# (because sudo is interactive); this script points pkg-config and the runtime
# loader at that sysroot when present.

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    # shellcheck source=/dev/null
    source "$NVM_DIR/nvm.sh"
    nvm use >/dev/null 2>&1 || nvm install >/dev/null
fi

if [[ -s "$HOME/.cargo/env" ]]; then
    # shellcheck source=/dev/null
    source "$HOME/.cargo/env"
fi

SYSROOT="${KEEWEB_TAURI_SYSROOT:-$HOME/.local/tauri-sysroot}"
if [[ -d "$SYSROOT/usr" ]]; then
    export PKG_CONFIG_PATH="$SYSROOT/usr/lib/x86_64-linux-gnu/pkgconfig:$SYSROOT/usr/share/pkgconfig:$SYSROOT/usr/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
    export LD_LIBRARY_PATH="$SYSROOT/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
