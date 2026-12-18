#!/usr/bin/env bash
# Build and package local KeeWeb release artifacts into ./release/.
#
# Outputs:
#   release/KeeWeb-<version>.linux.x64.deb
#   release/KeeWeb-<version>.linux.AppImage
#   release/KeeWeb-<version>.linux.x86_64.rpm   (when rpmbuild is available)
#   release/keeweb-<version>-linux-x64.tar.gz
#   release/SHA256SUMS
#
# Usage: maintenance/release-local.sh [--clean] [--skip-tests]

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

CLEAN_ARGS=()
RUN_TESTS=1
for arg in "$@"; do
    case "$arg" in
        --clean) CLEAN_ARGS+=(--clean) ;;
        --skip-tests) RUN_TESTS=0 ;;
        *) echo "Unknown option: $arg" >&2; exit 2 ;;
    esac
done

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    # shellcheck source=/dev/null
    source "$NVM_DIR/nvm.sh"
    nvm use >/dev/null 2>&1 || nvm install >/dev/null
fi

VERSION="$(node -p "require('./package.json').version")"
echo "Packaging KeeWeb $VERSION with node $(node --version)"

"$REPO_DIR/maintenance/build-local.sh" "${CLEAN_ARGS[@]}"

if [[ "$RUN_TESTS" == "1" ]]; then
    npm test
fi

mkdir -p dist/desktop release

echo "Building .deb package..."
npx grunt deb:linux-x64 --skip-sign
rm -f tmp/desktop/control.tar.gz tmp/desktop/data.tar.gz tmp/desktop/debian-binary

if command -v rpmbuild >/dev/null 2>&1; then
    export KEEWEB_LINUX_TARGETS="AppImage,rpm"
else
    echo "rpmbuild not found; building AppImage only"
    export KEEWEB_LINUX_TARGETS="AppImage"
fi
echo "Building Linux packages ($KEEWEB_LINUX_TARGETS)..."
npx grunt electron-builder:linux --skip-sign

TARBALL="release/keeweb-${VERSION}-linux-x64.tar.gz"
tar -C tmp/desktop -czf "$TARBALL" keeweb-linux-x64

DEB="dist/desktop/KeeWeb-${VERSION}.linux.x64.deb"
APPIMAGE="tmp/desktop/electron-builder/keeweb-${VERSION}.AppImage"
RPM="tmp/desktop/electron-builder/KeeWeb-${VERSION}.x86_64.rpm"

cp -p "$DEB" "release/KeeWeb-${VERSION}.linux.x64.deb"
install -m 0755 "$APPIMAGE" "release/KeeWeb-${VERSION}.linux.AppImage"
if [[ -f "$RPM" ]]; then
    cp -p "$RPM" "release/KeeWeb-${VERSION}.linux.x86_64.rpm"
fi

(
    cd release
    files=()
    for pattern in KeeWeb-*.deb KeeWeb-*.AppImage KeeWeb-*.rpm keeweb-*.tar.gz; do
        for file in $pattern; do
            if [[ -f "$file" ]]; then
                files+=("$file")
            fi
        done
    done
    sha256sum "${files[@]}" > SHA256SUMS
)

echo "Release artifacts:"
ls -lh release
