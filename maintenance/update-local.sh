#!/usr/bin/env bash
# Update the locally installed KeeWeb app from this checkout.
#
# - Fetches origin and fast-forwards the current branch when clean and possible
#   (skip with --no-pull).
# - Rebuilds and reinstalls into ~/.local/opt/keeweb, preserving user config,
#   vaults, and the root-owned sandbox helper.
#
# Usage: maintenance/update-local.sh [--no-pull] [--clean] [--no-build]

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

PULL=1
INSTALL_ARGS=()
for arg in "$@"; do
    case "$arg" in
        --no-pull) PULL=0 ;;
        --clean) INSTALL_ARGS+=(--clean) ;;
        --no-build) INSTALL_ARGS+=(--no-build) ;;
        *) echo "Unknown option: $arg" >&2; exit 2 ;;
    esac
done

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    # shellcheck source=/dev/null
    source "$NVM_DIR/nvm.sh"
    nvm use >/dev/null 2>&1 || nvm install >/dev/null
fi

if [[ "$PULL" == "1" ]]; then
    git fetch origin >/dev/null 2>&1 || true
    upstream="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
    if [[ -n "$upstream" && -z "$(git status --porcelain)" ]]; then
        if [[ "$(git rev-parse HEAD)" != "$(git rev-parse "$upstream")" ]]; then
            if git merge-base --is-ancestor HEAD "$upstream"; then
                echo "Fast-forwarding $(git rev-parse --abbrev-ref HEAD) to $upstream..."
                git merge --ff-only "$upstream"
            else
                echo "Local branch has diverged from $upstream; building current checkout."
            fi
        fi
    fi
fi

"$REPO_DIR/maintenance/install-local.sh" "${INSTALL_ARGS[@]}"

echo "Installed KeeWeb v$(node -p "require('./package.json').version") at $(git rev-parse --short HEAD)"
