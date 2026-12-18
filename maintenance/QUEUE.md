# Local KeeWeb improvement queue

Statuses: `[ ]` todo, `[~]` in progress / partially done, `[x]` done.
Work through in order; commit each completed item separately on `local-maintenance`.

## Q1 — Verify the real vault round-trip (user action)

- [ ] Back up `~/GoogleDrive/newdatabase2.kdbx`.
- [ ] Open the vault in the built KeeWeb desktop app and confirm entries load.
- [ ] Make a harmless edit, save, reopen, and confirm the change persisted.
- [ ] Only then remove KeePassXC: `sudo snap remove keepassxc`.

Acceptance: vault opens, saves, and reopens in KeeWeb; backup exists.

## Q2 — Disable upstream auto-update in our fork

- [x] Stop the app from silently installing upstream builds from
      `app.keeweb.info`.
- [x] Default auto-update setting to off for new configs and ignore any
      persisted `autoUpdate: 'install'` behavior in this fork.
- [x] Keep manual update reporting harmless/disabled.

Acceptance: app does not fetch or install upstream updates automatically.

Done: `Updater.enabled` is now `false`; default `autoUpdate` is `''`; repo/release
links point at `benjamin-t-brown/keeweb`.

## Q3 — Enable Chromium sandbox / packaging

- [x] Add helper/documentation to apply root ownership + mode 4755 to
      `~/.local/opt/keeweb/chrome-sandbox` (`maintenance/enable-sandbox.sh`).
- [x] Launcher already drops `--no-sandbox` when sandbox helper is valid.
- [ ] User runs `maintenance/enable-sandbox.sh` once more (needs sudo password).
- [ ] Later packaging: AppImage/deb that ships a correctly sandboxed build.

Acceptance: launched app runs with Chromium sandbox enabled.

Status: user ran the helper (root-owned 0:4755 verified), but an immediate
rebuild replaced `chrome-sandbox` before the installer learned to preserve it.
`install-local.sh` now keeps a root-owned helper when the Electron binary is
unchanged; rerun `./maintenance/enable-sandbox.sh` once on this build.

## Q4 — Remove/disable unneeded external service calls

- [x] Avoid sending entry URLs/hosts to `services.keeweb.info` favicon proxy.
- [x] Disable default plugin auto-update / remote plugin gallery fetch where
      not explicitly requested by the user.
- [x] Default cloud storage integrations to off for this local-only build.
- [x] Document remaining outbound endpoints we intentionally keep (links,
      update disabled).

Acceptance: opening/browsing a local vault makes no unexpected outbound
requests; plugin gallery only loads when user opens plugin settings.

Done: favicon fetch is direct to the entry's site; background plugin
auto-update is a no-op (manual updates remain in plugin settings); Dropbox,
WebDAV, Google Drive, and OneDrive integrations default off; upstream update
checks are disabled (Q2); plugin gallery only loads when plugin settings open;
external links open only when clicked.

## Q5 — Fix broken `npm ci` / PhantomJS workaround

- [x] Replace `jsqrcode` git dependency (which pulls dead PhantomJS 1.9.7
      postinstall) with pinned tarball/vendored copy.
- [x] Regenerate lockfile cleanly.
- [x] Remove `npm ci --ignore-scripts` workaround from build script if plain
      `npm ci` now succeeds; otherwise keep minimal documented workaround.
- [x] Verify `maintenance/build-local.sh --clean` succeeds.

Acceptance: plain `npm ci` succeeds on Node 20.20.2 without HTTP 410 failure.

Done: `jsqrcode` pinned to the GitHub archive tarball for commit
`9f0b35a0`; lockfile updated; plain `npm ci` completed successfully; build
script/docs updated. (Full `--clean` rebuild will be re-verified together with
Q6 dependency updates.)

## Q6 — Patch vulnerable runtime libraries

- [x] Enumerate direct/runtime vulnerabilities from `npm audit --omit=dev`.
- [x] Update `dompurify` (critical), `adm-zip` (high), and XML parsing path
      (`@xmldom/xmldom` / `kdbxweb` dependency) to patched versions.
- [x] Rebuild and smoke test app; add/run KDBX round-trip test if feasible.
- [x] Record remaining audit findings that are build-time only.

Acceptance: no known high/critical advisories in libraries actually shipped
in the renderer/desktop runtime (or documented exceptions).

Done: updated `dompurify` 3.5.1, `marked` 4.3.0 (adjusted import/alias and one
attribute-order test expectation), `handlebars` 4.7.10, `lodash` 4.18.1,
`jquery` 3.8.0, `adm-zip` 0.6.1, `kdbxweb` 2.1.1, `form-data` 4.0.7,
`node-fetch` 2.7.0, and pinned/overrode `@xmldom/xmldom` 0.8.15 (0.9.x's
parser dropped the old errorHandler API kdbxweb uses). Added
`test/src/util/data/kdbx-roundtrip.js` loading/editing/saving/reloading
`Demo.kdbx`; test runner now passes `--no-sandbox` to headless Chromium. All
85 tests pass, and `maintenance/install-local.sh --clean` completed.

Remaining `npm audit --omit=dev` high/critical findings are build-time tooling
only (babel-cli, electron-builder, grunt*, handlebars-loader, html-minifier,
mocha, postcss, puppeteer, webpack*, grunt-electron, plus svg2ttf/xmldom and
nested old lodash used by build tools) except Electron itself, handled in Q8.

## Q7 — CI and dependency automation on the fork

- [x] Add GitHub Actions workflow for build + tests on push/PR to fork.
- [x] Add Dependabot config for npm and GitHub Actions (conservative limits).
- [x] Add release/build artifact workflow or local release script.

Acceptance: fork has automated build/test signal and dependency alerts.

Done: `.github/workflows/fork-ci.yml` runs npm ci, tests, web build, Linux
desktop build, and uploads `dist/` on pushes/PRs to `local-maintenance`/`master`.
Dependabot config groups monthly npm minor/patch updates (limit 5) and checks
GitHub Actions monthly.

## Q8 — Upgrade Electron off 13.6.9

- [x] Migrate renderer usage of `electron.remote` / `enableRemoteModule` to
      IPC/preload (required because Electron 14+ removed built-in remote).
- [x] Upgrade Electron and packaging tool (`electron-builder` as needed).
- [x] Rebuild Linux app, verify window opens, file dialogs, keychain/native
      modules, and vault open/save flow still work.
- [x] Revisit sandbox flags after upgrade (newer Electron handles Linux
      sandbox/user namespaces better).

Acceptance: app runs on a supported Electron release with patched Chromium.

Done: Electron 45.8.1, `@electron/remote` 2.1.4 (transitional bridge, copied
into asar), `electron-builder` 26.18.0, `.nvmrc` moved to Node 22.24.0
(Electron 45 requires Node >= 22.12 for its installer). `main.js` initializes
`@electron/remote/main` and enables it for the main window; renderer launcher
uses `@electron/remote`; `allowRendererProcessReuse`/`enableRemoteModule`
removed. Clean build/install works; 85 tests pass; CDP smoke check confirmed
KeeWeb UI renders ("Open / New / Demo / More / key file / newdatabase2").
Electron 45 still needs the root-owned SUID helper on Ubuntu 23.10+ (user
namespaces restricted), so Q3's sandbox helper remains required until run.

## Q9 — Harden renderer security

- [x] Move from `nodeIntegration: true`, `contextIsolation: false`,
      `enableRemoteModule: true` (`desktop/main.js`) to preload +
      `contextBridge` + validated IPC handlers.
- [x] Keep strict CSP and navigation blocking; deny all unexpected permissions.
- [x] Document trust model for vaults, attachments, and plugins.

Acceptance: renderer has no direct Node/remote access; app features still work
through narrow, validated IPC API.

Done: main window now uses `contextIsolation: true`, `sandbox: true`,
`nodeIntegration: false`, and `desktop/preload.js` exposes only
`window.keewebDesktop` (sync/call helpers, whitelisted existing IPC channels,
and allow-listed events). `desktop/scripts/ipc-handlers/desktop-api.js`
implements typed/validated main-process handlers for paths, config, files,
fs watchers, clipboard, dialogs, window actions, HTTP requests, proxy lookup,
and OAuth listener. Removed `@electron/remote` dependency and asar copy.
Replaced remaining renderer Node `Buffer`/`process`/`require` usages in
storage, transport, updater, challenge-response/YubiKey code; adapted
copy/paste to Electron 45's async clipboard API. Verified via CDP: renderer
`process`/`require`/`Buffer` are undefined; file read/write/stat/delete/watch,
clipboard, spawn, and UI startup work; 85 tests pass; clean build/install
preserves the root-owned sandbox helper (`0:4755`).

## Q10 — Fix startup "Add Keyboard Shortcuts" modal on Wayland (done)

- [x] Skip registering default global shortcuts on Linux Wayland; Electron
      routes them through the XDG GlobalShortcuts portal, causing GNOME 50 to
      show an "Add Keyboard Shortcuts" consent dialog on every launch.
- [x] Hide the global-shortcuts section in Shortcuts settings on Wayland
      (global shortcuts still work on X11 and other platforms).
- [x] Rebuild/install and verify startup log reports
      `skipping global shortcuts on Wayland`.

Acceptance: KeeWeb starts without the GNOME keyboard-shortcuts modal.

Done: `globalShortcutsSupported()` guard in `desktop/main.js`, exposed through
the renderer launcher, and Shortcuts settings hides unsupported controls.

## Q11 — Packaging and release workflow (done)

- [x] Build `.deb` and AppImage artifacts (rpm when `rpmbuild` available) from
      the locally maintained fork.
- [x] Update Debian runtime dependencies for modern Ubuntu releases.
- [x] Set Electron `desktopName` / `syncDesktopName` so Wayland/GNOME
      associates windows and portal identities with `keeweb.desktop`.
- [x] Add `maintenance/release-local.sh` producing release artifacts +
      `SHA256SUMS` in `release/`.
- [x] Extend fork CI to build/upload Linux packages and create a GitHub
      release for `local-v*` tags.

Acceptance: local release script and CI produce reproducible Linux artifacts.

Done: `maintenance/release-local.sh` verified locally, producing `.deb`,
AppImage, source-tree tarball, and `SHA256SUMS` in `release/` (rpm is built
when `rpmbuild` is present; CI installs `rpm`). `.deb` now preserves the
root-owned 4755 `chrome-sandbox` helper. CI workflow updated with package
build/upload and tag-triggered GitHub release job. Removed the unused upstream
workflows (`build-run`, Docker deploy, website deploy, PR scan, etc.) from the
fork so tag pushes only run Local CI and never attempt upstream deploys.

## Q12 — Clean remaining build-time audit findings (done)

- [x] Update webpack (critical advisory) and compatible build-tool packages.
- [x] Update grunt/loader/postcss/puppeteer tooling where practical.
- [x] Re-run tests/release build and record any remaining unfixable findings.

Acceptance: no avoidable high/critical advisories in the build toolchain.

Done: updated webpack 5.114.0, grunt 1.6.3, grunt-webpack 8.0.0,
webpack-dev-server 6.4.1 (dev config migrated), handlebars-loader 1.7.3,
postcss 8.5.35, mocha 12.0.3, puppeteer 26.3.0 (test runner works),
@babel packages/plugins to 7.29/current proposals, svg2ttf 6.1.0,
loader-utils transitive update. Replaced `grunt-electron`/old
`electron-packager` with `@electron/packager` 20.3.1 via a local Grunt task,
and replaced `grunt-contrib-htmlmin`/`html-minifier` with a local
`html-minifier-terser` task. Removed unused `babel-cli`,
`grunt-contrib-watch`, and optional macOS-only `grunt-appdmg` dependency
(removes `npm install` warning on Linux). `npm audit` now reports **0 direct
high/critical** and **0 critical overall**; 27 high / 36 moderate transitivity
findings remain in legacy build-tool dependencies (grunt legacy lodash/shelljs,
old loaders/tar/ws chains, etc.) and are build-time only. Verified with
`maintenance/release-local.sh --clean`: clean `npm ci`, 85 tests pass, dev
server returns HTTP 200, desktop build and Linux release artifacts succeed.

## Q13 — Installed-app update command and Windows release (done)

- [x] Add `maintenance/update-local.sh` to fast-forward the fork branch when
      clean, rebuild, and reinstall locally while preserving config/vaults and
      the root-owned sandbox helper.
- [x] Add Windows x64 packaging to CI (`npm run dev-desktop-windows`) and
      publish `KeeWeb-<version>.win.x64.zip` + SHA256 with each GitHub release.
- [x] Verify Windows packaging works (portable zip with `KeeWeb.exe`).

Acceptance: `maintenance/update-local.sh` updates the installed Linux app, and
tagged releases include a Windows x64 zip before publishing.

## Q14 — Plan and start Tauri v2 port

- [x] Write fork/port plan in `maintenance/TAURI_PORT_PLAN.md`.
- [x] Phase 0 spike on `tauri-port` branch (Rust/Tauri scaffold, bridge stub,
      WebKitGTK WebCrypto/WASM + Demo.kdbx open smoke test).
- [x] Phase 1 core host: real Rust fs/config/keychain/dialog/window commands
      and save/reopen round-trip test.
- [ ] Phase 2 shell parity: fs watcher events, tray/menu/single-instance,
      browser extension/native-messaging host, plugins/offline cache,
      HTTP/OAuth commands, global shortcuts.

Acceptance (Phase 0): Tauri WebKitGTK loads KeeWeb, bridge exposes
`window.keewebDesktop`, Demo vault decrypts/renders with no JS errors.
Acceptance (Phase 1): existing encrypted config/keychain loads in Tauri; local
vault copy opens, edits, saves, and reopens through UI with real Rust fs.
