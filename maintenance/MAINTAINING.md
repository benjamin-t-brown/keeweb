# Local KeeWeb maintenance

This checkout is forked to <https://github.com/benjamin-t-brown/keeweb> with a
`local-maintenance` branch that adds user-local build/install tooling.

Remotes:

- `origin` — our fork (`benjamin-t-brown/keeweb`)
- `upstream` — original project (`keeweb/keeweb`)

Pull from `upstream` when we want upstream fixes and push our work to `origin`.

## Layout

- Source clone: `/home/bbrown/keeweb`
- Installed app: `~/.local/opt/keeweb`
- Launcher: `~/.local/bin/keeweb`
- Desktop entry: `~/.local/share/applications/keeweb.desktop`
- Local config/data: `~/.config/KeeWeb`
- Vault files on this machine (never modified by the build scripts):
  - `~/GoogleDrive/newdatabase2.kdbx` (active-looking vault)
  - `~/Downloads/newdatabase2.kdbx` (older copy)

## Build

`maintenance/build-local.sh` builds the Linux desktop app with the repo's
pinned Node version (`.nvmrc`, Node 22.24.0 via `nvm`) into
`tmp/desktop/keeweb-linux-x64`.

Upstream's `npm ci` used to fail because the `jsqrcode` git dependency pulled
in the obsolete `phantomjs@1.9.7` package, whose postinstall downloads from
Bitbucket and now gets HTTP 410. Our lockfile pins `jsqrcode` to a GitHub
archive tarball instead, so plain `npm ci` works. The build script still keeps
a fallback that runs `node node_modules/electron/install.js` if Electron's
runtime binary is missing.

The build also needs `NODE_OPTIONS=--openssl-legacy-provider`; the npm scripts
and build script set it.

## Install / rebuild

```bash
cd /home/bbrown/keeweb
maintenance/install-local.sh          # build + install to ~/.local
maintenance/install-local.sh --clean  # clean node_modules, build, install
maintenance/install-local.sh --no-build
```

The installer replaces `~/.local/opt/keeweb`, installs the launcher, icon, and
desktop entry, and registers KeeWeb as the default handler for
`application/x-keepass2`.

## Running and sandbox note

The launcher starts the app with `--no-sandbox` unless
`~/.local/opt/keeweb/chrome-sandbox` is owned by root with mode 4755. Electron
13's SUID sandbox refuses to start otherwise, and setting root ownership
requires sudo. If you want the Chromium sandbox enabled:

```bash
sudo chown root:root ~/.local/opt/keeweb/chrome-sandbox
sudo chmod 4755 ~/.local/opt/keeweb/chrome-sandbox
```

The launcher detects that automatically on the next start. There is a helper
for this that will prompt for sudo: `maintenance/enable-sandbox.sh`.
`install-local.sh` preserves the root-owned helper across reinstalls when the
Electron binary is unchanged; after an Electron upgrade, rerun the helper.

On Wayland, KeeWeb skips registering its default global shortcuts because
Electron routes them through the XDG GlobalShortcuts portal and GNOME shows an
"Add Keyboard Shortcuts" consent dialog on every launch. Global shortcuts
remain enabled on X11 and other platforms.

## Releases

Build local release artifacts (`.deb`, AppImage, tarball, `SHA256SUMS` in
`release/`; rpm too when `rpmbuild` is installed):

```bash
cd /home/bbrown/keeweb
maintenance/release-local.sh
```

CI runs the same packaging steps on every push and uploads the artifacts. Push
a tag matching `local-v*` to create a GitHub release with those files:

```bash
git tag local-v1.18.9-local.1
git push origin local-v1.18.9-local.1
```

## Updating the installed app

After pulling or making changes, update the installed copy in one command:

```bash
cd /home/bbrown/keeweb
maintenance/update-local.sh
```

It fast-forwards the current branch from `origin` when clean, rebuilds, and
reinstalls into `~/.local/opt/keeweb` while preserving your config, vaults,
launcher, and root-owned sandbox helper. Options: `--no-pull`, `--clean`
(reinstall `node_modules`), `--no-build` (reinstall existing build).

Published releases also include a Windows x64 portable zip built by CI:
`KeeWeb-<version>.win.x64.zip` (unzip and run `KeeWeb.exe`).

## Upstream updates

```bash
cd /home/bbrown/keeweb
git fetch upstream
git switch master && git merge --ff-only upstream/master
git push origin master
git switch local-maintenance && git rebase master
git push --force-with-lease origin local-maintenance
maintenance/install-local.sh
```

Keep local tooling in `maintenance/` so upstream rebases stay trivial.

## Notes

- This checks out upstream at `v1.18.9` (master, commit `ad7891de`) plus local
  maintenance changes.
- Electron was upgraded to 45.8.1 (patched Chromium). The renderer is hardened:
  `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, with a
  minimal `desktop/preload.js` bridge (`window.keewebDesktop`) and validated
  IPC handlers in `desktop/scripts/ipc-handlers/desktop-api.js`. The legacy
  `@electron/remote` dependency has been removed.
- KeePassXC is still installed as a snap only because removing it needs sudo:
  `sudo snap remove keepassxc`. Vault files are standard KDBX and remain usable
  by either app.
