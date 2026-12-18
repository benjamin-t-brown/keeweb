(function (config) {
    'use strict';

    const isWindows = config.platform === 'win32';
    const sep = isWindows ? '\\' : '/';

    function joinPath(...parts) {
        const nonEmpty = parts.filter((p) => p !== undefined && p !== null && p !== '').map(String);
        if (!nonEmpty.length) {
            return '';
        }
        let result = nonEmpty[0];
        for (let i = 1; i < nonEmpty.length; i++) {
            const part = nonEmpty[i];
            if (result.endsWith('/') || result.endsWith('\\')) {
                result = result.replace(/[\\/]+$/, '') + sep + part.replace(/^[\\/]+/, '');
            } else {
                result = result + sep + part.replace(/^[\\/]+/, '');
            }
        }
        return result;
    }

    function parsePath(fileName) {
        const value = String(fileName);
        const ix = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
        return {
            path: value,
            dir: ix >= 0 ? value.slice(0, ix) || sep : '.',
            file: ix >= 0 ? value.slice(ix + 1) : value
        };
    }

    let watcherId = 0;

    const syncMethods = {
        metadata: () => config,
        pathJoin: (parts) => joinPath(...parts),
        parsePath,
        getUserDataPath: (fileName) => joinPath(config.paths.userData, fileName || ''),
        getTempPath: (fileName) => joinPath(config.paths.temp, fileName || ''),
        getDocumentsPath: (fileName) => joinPath(config.paths.documents, fileName || ''),
        getAppPath: (fileName) => joinPath(config.paths.appDir, fileName || ''),
        getWorkDirPath: (fileName) => joinPath(config.paths.workDir, fileName || ''),
        fileExistsSync: () => false,
        isAppFocused: () => true,
        mainWindowMaximized: () => false,
        clipboardClear: () => true,
        setHookBeforeQuitEvent: () => true,
        watchFs: () => ++watcherId,
        unwatchFs: () => true
    };

    function sync(method, ...args) {
        if (!Object.prototype.hasOwnProperty.call(syncMethods, method)) {
            return {
                ok: false,
                error: { message: 'Unknown sync method: ' + method, name: 'Error', code: null }
            };
        }
        try {
            return { ok: true, value: syncMethods[method](...args) };
        } catch (e) {
            return {
                ok: false,
                error: { message: e && e.message ? e.message : String(e), name: 'Error', code: null }
            };
        }
    }

    function tauriInvoke(cmd, args) {
        const internals = window.__TAURI_INTERNALS__;
        if (internals && typeof internals.invoke === 'function') {
            return internals.invoke(cmd, args);
        }
        const tauri = window.__TAURI__;
        if (!tauri || !tauri.core || typeof tauri.core.invoke !== 'function') {
            return Promise.reject(new Error('Tauri API is not available'));
        }
        return tauri.core.invoke(cmd, args);
    }

    async function call(method, ...args) {
        try {
            const value = await tauriInvoke('bridge_call', { method, args });
            return { ok: true, value };
        } catch (e) {
            const message =
                typeof e === 'string'
                    ? e
                    : e && e.message
                    ? e.message
                    : e
                    ? String(e)
                    : 'Bridge call failed';
            return {
                ok: false,
                error: { message, name: 'Error', code: e && e.code ? e.code : null }
            };
        }
    }

    async function invoke(channel, ...args) {
        return tauriInvoke('bridge_invoke', { channel, args });
    }

    function send(channel, ...args) {
        tauriInvoke('bridge_send', { channel, args }).catch(() => {});
    }

    function on(_channel, _listener) {
        return () => {};
    }

    window.keewebDesktop = {
        isDesktop: true,
        platform: config.platform,
        arch: config.arch,
        version: config.version,
        globalShortcutsSupported: false,
        sync,
        call,
        invoke,
        send,
        on
    };

    if (config.spike) {
        const errors = [];
        window.addEventListener('error', (e) => {
            errors.push('error: ' + (e.message || e.error || 'unknown'));
        });
        window.addEventListener('unhandledrejection', (e) => {
            const reason = e.reason;
            errors.push(
                'rejection: ' + (reason && (reason.stack || reason.message) ? reason.stack || reason.message : String(reason))
            );
        });

        function findClickable(text) {
            const els = Array.from(document.querySelectorAll('button, a, [role="button"], div, span'));
            return els.find((el) => el.textContent && el.textContent.trim() === text);
        }

        async function cryptoSmoke() {
            try {
                const key = await crypto.subtle.generateKey(
                    { name: 'AES-CBC', length: 256 },
                    true,
                    ['encrypt', 'decrypt']
                );
                const iv = crypto.getRandomValues(new Uint8Array(16));
                const plain = new TextEncoder().encode('keeweb-tauri-smoke');
                const cipher = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, plain);
                const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, cipher);
                return new TextDecoder().decode(decrypted) === 'keeweb-tauri-smoke' ? 'ok' : 'mismatch';
            } catch (e) {
                return 'error: ' + (e && e.message ? e.message : String(e));
            }
        }

        function wasmSmoke() {
            try {
                const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
                return WebAssembly.validate(bytes) ? 'ok' : 'invalid';
            } catch (e) {
                return 'error: ' + (e && e.message ? e.message : String(e));
            }
        }

        async function report(demoClicked, extra) {
            const result = {
                title: document.title,
                url: location.href,
                hasBridge: !!window.keewebDesktop,
                desktopFlag: !!(window.keewebDesktop && window.keewebDesktop.isDesktop),
                userAgent: navigator.userAgent,
                crypto: await cryptoSmoke(),
                wasm: wasmSmoke(),
                demoClicked,
                bodyLength: document.body ? document.body.innerText.length : 0,
                bodyText: document.body ? document.body.innerText.slice(0, 2500) : '',
                errors: errors.slice(0, 50),
                extra
            };
            tauriInvoke('spike_report', { report: JSON.stringify(result, null, 2) }).catch(() => {});
        }

        window.addEventListener('DOMContentLoaded', () => {
            let demoClicked = false;
            const started = Date.now();
            const timer = setInterval(async () => {
                if (!demoClicked) {
                    const el = findClickable('Demo');
                    if (el) {
                        demoClicked = true;
                        el.click();
                        clearInterval(timer);
                        setTimeout(async () => {
                            const cryptoResult = await cryptoSmoke();
                            await report(true, { cryptoAfter: cryptoResult });
                        }, 6000);
                        return;
                    }
                }
                if (Date.now() - started > 15000) {
                    clearInterval(timer);
                    await report(demoClicked, { timeout: true });
                }
            }, 500);
        });
    }
})(__KEEWEB_CONFIG__);
