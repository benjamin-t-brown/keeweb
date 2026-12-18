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
pinned Node version (`.nvmrc`, Node 20.20.2 via `nvm`) into
`tmp/desktop/keeweb-linux-x64`.

Two upstream-era quirks are handled by the script:

1. `npm ci` fails because a git dependency (`jsqrcode`) pulls in the obsolete
   `phantomjs@1.9.7` package, whose postinstall downloads from Bitbucket and
   now gets HTTP 410. We run `npm ci --ignore-scripts` instead, which is safe
   here because PhantomJS is not used by the build.
2. Because scripts are skipped, Electron's postinstall does not run. The script
   runs `node node_modules/electron/install.js` to fetch the Electron 13.6.9
   runtime if `node_modules/electron/dist/electron` is missing.

The build also needs `NODE_OPTIONS=--openssl-legacy-provider` under Node 20;
the script sets it.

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

- This checks out upstream at `v1.18.9` (master, commit `ad7891de`).
- Electron is pinned at `^13.6.9` upstream; that's an old Chromium. If we keep
  relying on this build for secrets, upgrading Electron (and dependencies) is
  the main maintenance task to plan next.
- KeePassXC is still installed as a snap only because removing it needs sudo:
  `sudo snap remove keepassxc`. Vault files are standard KDBX and remain usable
  by either app.
