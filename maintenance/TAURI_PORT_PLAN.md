# KeeWeb → Tauri v2 port plan

Status: Phase 1 core host verified on `tauri-port`; shell parity (Phase 2) is
next. The current `local-maintenance` branch remains the stable Electron
implementation while the port is developed.

## 1. Goal and scope

Replace the Electron shell with a **Tauri v2** Rust host while keeping the
existing KeeWeb web UI, KDBX/KeePass compatibility, local-first behavior, and
existing vault/config data intact.

In scope:

- Tauri shell for Linux x64, Windows x64, and macOS (Linux + Windows first).
- Existing `dist/` web bundle packaged as the Tauri frontend.
- Parity with current local features: local `.kdbx` open/save/watch, encrypted
  app config, keychain integration, file dialogs, clipboard + auto-clear,
  window/tray/minimize behavior, single instance, `.kdbx` file association,
  auto-save/backups, offline cache, plugins, OAuth/cloud commands (disabled by
  default), browser-extension socket, settings/shortcuts.
- Rust replacements for the N-API native modules, phased by platform.

Out of scope / deferred:

- Rewriting the UI or KDBX encryption in Rust. Keep `kdbxweb` JS for vault
  crypto initially; only move expensive Argon2 to Rust behind the existing
  hook.
- Re-enabling upstream auto-update. Updates remain manual (repo pull/rebuild or
  release artifacts); optional Tauri updater later with our own signing keys.
- Re-adding upstream deploy workflows or cloud integrations by default.
- Signing/notarization can follow once builds are reproducible (Windows
  SmartScreen/macOS Gatekeeper will warn on unsigned builds until then).

Why this is a good fork candidate now:

- The renderer is already hardened (`contextIsolation`, `sandbox`, no
  `nodeIntegration`, no `@electron/remote`) and all shell access goes through
  `window.keewebDesktop`.
- The renderer has zero direct Node `process`/`require`/`Buffer` usage.
- The N-API binaries are loaded only through the Electron shell/main IPC, not
  by the web UI directly.
- Webpack already produces the complete web app in `dist/` (`index.html`, icons,
  assets).

## 2. Fork/branch strategy

- Keep `local-maintenance` as the **Electron stable branch** (fallback and
  rollback).
- Create `tauri-port` from `local-maintenance` for the port.
- Keep `app/`, `test/`, and vault formats identical; isolate shell work in
  `src-tauri/` plus a small renderer bridge adapter.
- Develop behind a separate build/release path so Electron releases remain
  publishable until Tauri parity is confirmed.
- Merge Tauri into the main maintained branch only after the parity checklist
  passes; tag releases `local-vX.Y.Z-local.N` as today (Linux + Windows assets,
  later macOS).
- Never mutate user vault files during development; use `Demo.kdbx` and copies
  of `newdatabase2.kdbx` for round-trip tests.

## 3. Target architecture

```
┌──────────────────────────────────────────────────────────────┐
│ Tauri WebView (www/ dist/)                                   │
│  KeeWeb web app (unchanged bundle)                           │
│  window.keewebDesktop  ◄── injected bridge script            │
└───────────────▲──────────────────────────────┬───────────────┘
                │ invoke(command, args)         │ events (listen)
                │                               │
┌───────────────┴───────────────────────────────▼───────────────┐
│ Rust host (src-tauri/)                                       │
│  commands/: fs, config, keyring, clipboard, dialog, window   │
│             http, oauth, extension socket, native features   │
│  state: paths, config key, window/tray state, watchers        │
│  crates: tauri v2, tokio, serde, keyring, aes/cbc, argon2,    │
│          notify, reqwest, rusb, enigo, etc.                  │
└──────────────────────────────────────────────────────────────┘
```

The key contract is **preserve `window.keewebDesktop`**. The renderer largely
stays untouched if the Tauri bridge implements the same methods/signatures
as `desktop/preload.js` + `desktop/scripts/ipc-handlers/desktop-api.js`.

### Bridge surface to reproduce

Current `window.keewebDesktop` members:

- Static: `isDesktop`, `platform`, `arch`, `version`,
  `globalShortcutsSupported`.
- `call(method, ...args)` — async commands:
  clipboard read/write, openExternal, openDevTools, showSaveDialog,
  loadConfig/saveConfig, readFile/writeFile/fileExists/deleteFile/statFile/mkdir,
  httpRequest/resolveProxy/httpGet, setGlobalShortcuts, minimizeApp,
  minimizeThenHideIfInTray, hideApp, showAndFocusMainWindow, quitApp,
  setAboutPanelOptions, minimize/maximize/restoreMainWindow, oauthListen/stop.
- `sync(method, ...args)` — currently synchronous:
  metadata, pathJoin, parsePath, getUserDataPath/getTempPath/getDocumentsPath/
  getAppPath/getWorkDirPath, fileExistsSync, isAppFocused, mainWindowMaximized,
  clipboardClear, setHookBeforeQuitEvent, watchFs/unwatchFs.
- `invoke(channel, ...args)` — existing whitelisted IPC channels:
  browserExtensionConnector*, hardwareCrypto*, spawnProcess, setLocale.
- `send(channel, ...args)` — `nativeModuleCall`.
- `on(channel, listener)` — events: browserExtensionSocket*,
  nativeModule* + `log`, remote-app-event, keeweb-fs-watch,
  oauth-listener-event.

### Handling Tauri's async-only invoke

Tauri commands are async (no equivalent of `ipcRenderer.sendSync`). Plan:

1. **Inject static metadata/paths synchronously** with Tauri's
   `initialization_script` at window creation (paths computed in Rust first):
   platform, arch, version, userData/temp/documents/app/workDir paths,
   `globalShortcutsSupported`.
2. **Keep pure path helpers** (`pathJoin`, `parsePath`, path accessors) in the
   injected JS bridge or simple synchronous wrappers over injected paths.
3. **Refactor the few true sync runtime calls** to async or cached state:
   - `isAppFocused` → cached focus state pushed by window events + async query;
   - `mainWindowMaximized` → injected initial state + window resize events;
   - `fileExistsSync` (only a macOS ykman path check) → async check;
   - `watchFs`/`unwatchFs` → async start command returning watcher id, events
     forwarded to JS EventEmitter;
   - `clipboardClear` → async command (callers fire-and-forget).
4. Implement `window.keewebDesktop` in an injected `keeweb-tauri-bridge.js`
   that wraps Tauri `invoke()` and event listeners; map command names 1:1 to
   `desktop-api.js` handlers so existing app code stays stable.
5. Update `Features.isDesktop` / `Launcher` detection only if the bridge
   injection timing requires it; keep the same `window.keewebDesktop.isDesktop`
   flag.

## 4. Electron → Tauri feature mapping

| Electron today | Tauri v2 target |
| --- | --- |
| `BrowserWindow` in `desktop/main.js` | `WebviewWindowBuilder` in `src-tauri`; load `dist/` via custom protocol |
| `preload.js` + `contextBridge` | Injected bridge script using `invoke`/`listen`; no Node in webview |
| `desktop-api.js` IPC handlers | Rust `#[tauri::command]` handlers + `emit` events |
| `dialog.showSaveDialog` | `tauri-plugin-dialog` or Rust `rfd` |
| `clipboard` (async API) | `tauri-plugin-clipboard-manager` or Rust command (clear selection on Linux) |
| `shell.openExternal` | `tauri-plugin-opener`/shell with URL scheme allowlist |
| `http.request` / `net.request` | Rust `reqwest` command (system proxy support; preserve callback semantics) |
| `fs.watch` | `notify` crate watcher registry + emitted events |
| `globalShortcut` | Tauri global-shortcut plugin; **keep Wayland disabled** to avoid GNOME portal dialog |
| Tray/menu/minimize-to-tray | Tauri `TrayIcon`, `Menu`, window APIs; preserve restore/quit labels |
| Power events / lock-screen | platform event hooks (Linux logind/DBus, Windows session notifications, macOS notifications); phase in |
| Single instance + file args + `.kdbx` association | `tauri-plugin-single-instance` + CLI args + bundle file associations |
| Window position persistence | Rust read/write `window-position.json` in userData |
| OAuth localhost listener | Rust tokio HTTP listener on port 48149; emit event to webview |
| Browser-extension socket server | Rust Unix socket / Windows named pipe + process info lookup; ship existing native messaging host binary |
| Plugin/offline storage in userData | Rust fs commands; preserve paths and plugin `eval` support under CSP |
| `setLocale`, menus | Rust locale state + Tauri menu rebuild |

## 5. Config, userData, and existing-user compatibility

This is critical: existing installs have config encrypted with Electron's
scheme.

- Use the **same userData directory** as Electron:
  - Linux: `~/.config/KeeWeb`
  - Windows: `%APPDATA%/KeeWeb` (verify exact Electron path on Windows)
  - macOS: `~/Library/Application Support/KeeWeb`
  - Support `keeweb-portable.json` portable mode.
- Reuse config encryption exactly: AES-256-CBC, 48-byte key from OS keychain
  service `KeeWeb`, account `settings-key`; 32-byte key + 16-byte IV; `.dat`
  files, plaintext `.json` fallback when no key. Use Rust `keyring` crate
  (`service = "KeeWeb"`, `username = "settings-key"`) and `aes`/`cbc` crates.
- Test against a copy of the existing config directory (including
  `app-settings.dat`, `file-info.dat`, `window-position.json`) before touching
  the live directory.
- Preserve keychain service/account names; if keychain is unavailable in a
  dev environment, never overwrite existing encrypted config silently.
- WebView storage origin changes (`file://` → Tauri custom protocol): confirm
  whether any user-visible state lives in `localStorage`; most app settings use
  `SettingsStore`/config files, but migrate or reset-safe the rest.

## 6. Native module replacements (phased)

Current N-API modules in `@keeweb/keeweb-native-modules`:

| Module | Used for | Tauri/Rust path |
| --- | --- | --- |
| `keytar` | config encryption key in OS keychain | `keyring` crate; verify exact service/account compatibility |
| `argon2` | fast KDF for kdbxweb | Rust `argon2` command + `kdbxweb.setArgon2Impl` hook; keep JS WASM fallback |
| `keyboard-auto-type` | global auto-type keystrokes/window detection | Phase 3: platform crates (X11/Windows/macOS); on Wayland document/disable; refactor auto-type emitter to async commands |
| `usb-detection` | YubiKey attach/detach watcher | `rusb` crate + event stream |
| `yubikey-chalresp` | YubiKey challenge-response | `yubikey`/PCSC crates; optional feature initially; error gracefully if unavailable |
| `secure-enclave` (macOS) | Touch ID hardware encryption | Phase 3: Rust Security/Secure Enclave integration; keep dev emulation flag |
| `windows-native-registry` (Windows) | Windows registry helpers | `winreg` crate |
| native messaging host binary | Browser extension connector | Reuse shipped per-platform binary initially; invoke/install manifests as today |

Do **not** attempt to load `.node` modules from Tauri. Decide whether to keep a
Node sidecar only if a single hard feature (most likely auto-type/YubiKey)
blocks parity; prefer Rust crates and keep the sidecar as a last resort.

## 7. Platform/WebView risks

Tauri uses OS webviews, not bundled Chromium:

- **Linux:** WebKitGTK 4.1 (Ubuntu 26.04). Verify early:
  - `kdbxweb` WebCrypto AES + Argon2 WASM + `Demo.kdbx` open/edit/save/reopen.
  - `localStorage`, IndexedDB, `Blob`, `FileReader`, `TextEncoder/Decoder`,
    `DOMPurify`, `marked`, clipboard, drag/drop/file inputs, `execCommand`.
  - CSS/layout/jQuery/Handlebars rendering, HiDPI, custom titlebar on
    Windows/macOS.
- **Windows:** WebView2 runtime (present on Win 11; bundle bootstrapper or
  document requirement for older Windows). WebView2 supports modern CSS/JS
  well but test the same smoke suite.
- **macOS:** WKWebView; Touch ID/Secure Enclave and notarization later.
- **CSP:** current CSP allows `script-src 'unsafe-eval'` (needed for plugins/
  WASM) and `connect-src 'self' ws: https:`. Tauri injects its IPC layer and
  serves assets via custom protocol; verify whether `tauri.conf.json` CSP or
  meta CSP needs `ipc:`/custom scheme additions and that plugin `eval` still
  works. Keep `object-src 'none'`, navigation blocking, and no remote content.
- **Sandbox:** WebKitGTK uses its own process sandbox; verify Linux sandbox
  on Ubuntu 26.04 (AppArmor/userns restrictions differ from Electron SUID
  helper). Ensure no `--no-sandbox` workaround is needed.
- **Bundle size/startup:** measure Tauri vs Electron; confirm large 1700+ node
  dependencies are build-only and only `dist/` + native resources ship.

## 8. Phased implementation plan

### Phase 0 — Spike and scaffold (decision gate)

- Install Rust toolchain (`rustup`, stable) and Tauri CLI; install Linux dev
  packages (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`,
  `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`,
  `libudev-dev`, `build-essential`). Cargo is not currently installed on the
  machine.
- Create `tauri-port` branch.
- Add `src-tauri/` minimal app; configure `frontendDist: "../dist"` and
  `beforeBuildCommand` to run the existing grunt build; load the current
  `dist/`.
- Inject a minimal `window.keewebDesktop` stub; verify KeeWeb UI renders and
  `Features.isDesktop` is true.
- Open `Demo.kdbx` in WebKitGTK and run a save/reopen round-trip; check Console
  for CSP/JS/WebCrypto failures.
- Exit criteria: app window renders the existing UI and decrypts/saves Demo
  vault; if WebKitGTK has a fatal blocker, document and re-evaluate before
  investing in feature ports.

### Phase 1 — Core host + vault workflow (MVP)

- Implement injected `keeweb-tauri-bridge.js` with full static metadata/paths
  and async command/event mapping.
- Port `desktop-api.js` core to Rust commands:
  - paths/metadata, fs read/write/stat/delete/mkdir, fs watchers, config
    load/save + keyring/AES-CBC compatibility, save dialog, clipboard,
    openExternal, window actions, quit/restart hooks, about panel.
- Port window lifecycle: create/show/restore/minimize/hide, position
  persistence, single-instance lock, open `.kdbx` from argv/file association.
- Test with a copy of `~/GoogleDrive/newdatabase2.kdbx` + `Demo.kdbx`:
  open, edit, save, reopen, file watcher reload, recent-file config survives.
- Exit criteria: installed Tauri build on Linux can replace Electron for core
  vault usage.

### Phase 2 — Shell/feature parity

- Tray/minimize-to-tray, menus, context menus, global shortcuts (skip Wayland),
  power/suspend/lock events.
- HTTP commands (`httpRequest`, `httpGet`, proxy resolution), OAuth listener,
  cloud storage smoke tests (webdav/local file cache; cloud defaults stay off).
- Browser-extension socket server + native messaging host packaging +
  installer/uninstaller paths.
- Plugin install/load/update/manage/offline cache, settings/locale, dev tools
  toggle, app-rights checks.
- Optional: Tauri updater later only if we choose to publish self-updates;
  otherwise keep manual update/release artifacts.

### Phase 3 — Native feature parity

- Argon2 Rust implementation behind kdbxweb hook (performance test).
- Auto-type Rust implementation per platform (X11/Linux, Windows, macOS) and
  window focus/active-window APIs; explicitly document Wayland limitation.
- YubiKey USB detection/challenge-response; Touch ID/Secure Enclave on macOS;
  Windows registry helpers.
- Validate hardware/keychain flows with mocked/real devices where available.

### Phase 4 — Packaging, CI, and release

- Tauri bundle config for Linux `.deb`, AppImage, rpm; Windows portable zip
  first, then NSIS/MSI; macOS dmg later.
- Ship required resources: `dist/`, icons, `keeweb-native-messaging-host`
  binaries, licenses, plugin/public keys.
- Add CI matrix jobs:
  - Linux build + tests + bundle + smoke launch;
  - Windows build + bundle + smoke launch;
  - optional macOS build.
- Extend release workflow assets with Tauri artifacts alongside Electron
  artifacts during transition; switch default only after sign-off.
- Preserve Linux `.desktop`/MIME identity (`keeweb.desktop`,
  `application/x-keepass2`) and Windows `.kdbx` association.

### Phase 5 — Hardening and handoff

- Tauri capabilities: least-privilege allowlist; prefer custom commands over
  broad fs/shell/http plugin permissions; validate all IPC args.
- CSP/navigation/permission tests; plugin trust model doc.
- Automated smoke tests (Rust unit tests for commands/config crypto; web tests;
  tauri-driver or xvfb launch check if practical).
- Document rollback: uninstall Tauri build, reinstall Electron build from
  `local-maintenance`; vault files are untouched and share the same config
  migration path.

## 9. Immediate task breakdown (first sprint)

1. Install Rust + Tauri prerequisites; verify `cargo`, WebKitGTK, system libs.
2. Branch `tauri-port`; scaffold `src-tauri` with Tauri v2.
3. Build frontend via existing grunt and load `dist/` in Tauri dev; capture
   screenshot/body text and console errors.
4. Add injected bridge with metadata/paths + stubbed `call`/`sync`/`on`.
5. Implement `Demo.kdbx` open/save round-trip and config load in Tauri;
   verify WebCrypto with a real vault copy.
6. Commit a spike report with WebKitGTK findings and decided crate list.

## Phase 0 spike results (completed)

Implemented on branch `tauri-port`:

- Installed Rust 1.100.1 via rustup and `@tauri-apps/cli` 2.13.1.
- Created `src-tauri/` (Tauri 2.13.1, `tauri-build` 2.8.1) with a Rust
  `bridge_call`/`bridge_invoke`/`bridge_send` stub and an injected
  `src-tauri/src/bridge.js` implementing `window.keewebDesktop`
  (`isDesktop`, paths, sync/call/invoke/send/on) so the existing renderer
  boots unchanged in desktop mode.
- Tauri window loads `index.html` from `dist/`; both dev server URL
  (`http://localhost:8085/`) and embedded production protocol
  (`tauri://localhost/`) verified.
- Added `maintenance/tauri-env.sh` to load Rust/nvm and point at the local
  dev-package sysroot (`~/.local/tauri-sysroot`) used on this workstation
  (normal machines should install the apt dev packages listed in Phase 0).
- `KEEWEB_TAURI_SPIKE=1` smoke report (WebKitGTK 2.52.6 on Ubuntu 26.04):
  - `hasBridge: true`, `desktopFlag: true`
  - WebCrypto AES-256-CBC encrypt/decrypt: `ok`
  - WebAssembly validation: `ok`
  - Clicking **Demo** decrypted and rendered `Demo.kdbx` entries/fields
    (e.g. My MacBook, Router Password, Apple ID), 0 captured JS errors.
- Remaining for Phase 1: replace stubs with real fs/config/keychain/dialog
  commands and verify save/reopen round-trip through the UI and existing
  encrypted config.

## Phase 1 results (core host verified)

Implemented in `src-tauri/src/lib.rs` and `src-tauri/src/bridge.js`:

- Rust commands for real paths, fs (`readFile`/`writeFile` with base64 IPC,
  `statFile`, `fileExists`, `deleteFile`, `mkdir`), config load/save,
  clipboard (arboard), save dialog (rfd), openExternal, and basic window
  actions.
- Keychain compatibility: Linux lookup/write now talks to Secret Service
  directly using keytar's attributes (`service=KeeWeb`, `account=settings-key`,
  label `KeeWeb/settings-key`) rather than keyring crate's default `username`
  attribute. macOS/Windows use keyring crate.
- Config encryption matches Electron (AES-256-CBC, 48-byte key from keychain,
  PKCS7, `.dat`/`.json` fallback) and migrates legacy JSON configs.
- Tauri bridge intercepts binary file payloads as base64; error codes (e.g.
  `ENOENT`) are preserved for the renderer.
- CLI `.kdbx` argument is passed to the existing `launcherOpen` flow.
- Rust unit tests cover config name validation and AES round-trip/wrong-key
  rejection (`cargo test --lib`: 3 passed).
- Integration verified via `KEEWEB_TAURI_SPIKE=1` on WebKitGTK:
  - Fresh copy of existing `~/.config/KeeWeb` data loads via real keychain key:
    `loadConfig` returns JSON string, `file-info` contains recent vault, no
    decrypt errors (keyring item count stayed 1; original key untouched).
  - fs smoke: binary/text write/read, stat, ENOENT code, delete, exists false.
  - clipboard write/read/clear round-trip.
  - Open `/tmp/tauri-demo.kdbx` copy through UI with password, create entry via
    Alt+N, save via Ctrl+S; file size/mtime updated, Node `kdbxweb` confirms
    22 entries/1 untitled; relaunching Tauri reopens the saved vault and shows
    the new entry; 0 JS errors.
- Dialog/other window actions are implemented; automated native-dialog
  click-testing and broader Phase 2 shell parity remain.

### Fix: Argon2id vault open hang

KDBX 4 vaults using Argon2id (including the real `newdatabase2.kdbx`) hung on
the opening spinner because the renderer's `NativeModules.argon2` call went to
the Tauri `nativeModuleCall` send channel, which previously had no responder.
Added:

- Rust `argon2_hash` Tauri command using the RustCrypto `argon2` crate
  (maps kdbxweb type/version/memory/iterations/parallelism), validated against
  the Argon2id reference vector in `cargo test --lib` (4 tests pass).
- JS bridge native-module channel handling for `start` and `argon2`, xored
  password/salt payloads matching Electron's `byte-utils`, and error replies
  for unimplemented native commands so futures reject instead of hanging.
- `NativeModules.argon2` smoke test in WebKitGTK returns the expected
  reference vector in ~1.3s with 0 JS errors.

## 10. Definition of done for switching default

- Existing config/keychain files load unchanged; no vault format changes.
- Local vault open/edit/save/reopen passes on Linux and Windows.
- Tray/minimize, single instance, file association, clipboard auto-clear,
  dialogs, settings, plugins, OAuth/cloud paths, and extension connector match
  current behavior (or documented platform limitations, explicitly accepted).
- Security review: sandboxed webview, narrow bridge, strict CSP, no Node/remote
  globals, no broad shell/fs capabilities, secrets cleared properly.
- CI publishes Linux + Windows artifacts; maintainers can update installed
  builds with a single documented script/tag; Electron branch remains rollback.
