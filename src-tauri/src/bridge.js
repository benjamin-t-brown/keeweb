(function (config) {
    'use strict';

    const isWindows = config.platform === 'win32';
    const sep = isWindows ? '\\' : '/';

    function toBytes(data) {
        if (data instanceof Uint8Array) {
            return data;
        }
        if (data instanceof ArrayBuffer) {
            return new Uint8Array(data);
        }
        if (ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }
        if (typeof data === 'string') {
            return new TextEncoder().encode(data);
        }
        if (Array.isArray(data)) {
            return Uint8Array.from(data);
        }
        if (data && typeof data === 'object' && typeof data.length === 'number') {
            return Uint8Array.from(data);
        }
        return new Uint8Array(0);
    }

    function bytesToBase64(data) {
        const bytes = toBytes(data);
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    }

    function base64ToBytes(base64) {
        const binary = atob(base64 || '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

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
        clipboardClear: () => {
            tauriInvoke('bridge_call', { method: 'clipboardClear', args: [] }).catch(() => {});
            return true;
        },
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
            let callArgs = args;
            if (method === 'writeFile') {
                callArgs = [args[0], bytesToBase64(args[1])];
            } else if (method === 'readFile') {
                callArgs = [args[0], args[1] === undefined ? null : args[1]];
            }
            const value = await tauriInvoke('bridge_call', { method, args: callArgs });
            if (method === 'readFile' && typeof value === 'string') {
                const encoding = args[1];
                if (encoding !== undefined && encoding !== null && encoding !== '') {
                    return { ok: true, value };
                }
                return { ok: true, value: base64ToBytes(value) };
            }
            return { ok: true, value };
        } catch (e) {
            let err = e;
            if (typeof err === 'string') {
                try {
                    const parsed = JSON.parse(err);
                    if (parsed && typeof parsed === 'object' && parsed.message) {
                        err = parsed;
                    }
                } catch (_) {}
            }
            const message =
                typeof err === 'string'
                    ? err
                    : err && err.message
                    ? err.message
                    : err
                    ? String(err)
                    : 'Bridge call failed';
            return {
                ok: false,
                error: {
                    message,
                    name: (err && err.name) || 'Error',
                    code: (err && err.code) || null
                }
            };
        }
    }

    const eventListeners = {};

    function on(channel, listener) {
        if (typeof listener !== 'function') {
            return () => {};
        }
        if (!eventListeners[channel]) {
            eventListeners[channel] = new Set();
        }
        eventListeners[channel].add(listener);
        return () => {
            const set = eventListeners[channel];
            if (set) {
                set.delete(listener);
            }
        };
    }

    function emitEvent(channel, ...args) {
        const set = eventListeners[channel];
        if (!set) {
            return;
        }
        for (const listener of Array.from(set)) {
            try {
                listener(...args);
            } catch (e) {}
        }
    }

    function xorRead(value) {
        const data = toBytes(value && value.data);
        const salt = toBytes(value && value.salt);
        for (let i = 0; i < data.length; i++) {
            data[i] ^= salt[i] || 0;
        }
        return data;
    }

    function xorMake(bytes) {
        const data = toBytes(bytes);
        const salt = new Uint8Array(data.length);
        if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
            crypto.getRandomValues(salt);
        }
        for (let i = 0; i < data.length; i++) {
            data[i] ^= salt[i];
        }
        return { data: Array.from(data), salt: Array.from(salt) };
    }

    async function handleNativeModuleCall(msg) {
        const { cmd, args, callId } = msg || {};
        const reply = (result) =>
            emitEvent('nativeModuleCallback', {
                cmd: 'result',
                args: [{ callId, result }]
            });
        const replyError = (error) =>
            emitEvent('nativeModuleCallback', {
                cmd: 'result',
                args: [{ callId, error }]
            });
        try {
            if (cmd === 'start' || cmd === 'startUsbListener' || cmd === 'stopUsbListener') {
                reply(null);
                return;
            }
            if (cmd === 'argon2') {
                const [password, salt, options] = args;
                const passwordBytes = xorRead(password);
                const saltBytes = xorRead(salt);
                const hash = await tauriInvoke('argon2_hash', {
                    password: Array.from(passwordBytes),
                    salt: Array.from(saltBytes),
                    options
                });
                passwordBytes.fill(0);
                saltBytes.fill(0);
                reply(xorMake(hash));
                return;
            }
            replyError({
                name: 'Error',
                message: 'Native module command is not implemented in Tauri host: ' + cmd,
                code: null
            });
        } catch (e) {
            replyError({
                name: (e && e.name) || 'Error',
                message: e && e.message ? e.message : String(e),
                code: (e && e.code) || null
            });
        }
    }

    async function invoke(channel, ...args) {
        return tauriInvoke('bridge_invoke', { channel, args });
    }

    function send(channel, ...args) {
        if (channel === 'nativeModuleCall') {
            handleNativeModuleCall(args[0]);
            return;
        }
        tauriInvoke('bridge_send', { channel, args }).catch(() => {});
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

    if (config.openFile) {
        window.launcherOpenedFile = {
            data: config.openFile,
            key: config.openKeyfile || undefined
        };
    }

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

        async function fsSmoke() {
            const results = {};
            const dir = config.paths.temp + sep + 'spike-fs';
            results.mkdir = await call('mkdir', dir);
            const bytes = new Uint8Array([1, 2, 3, 4, 5, 250]);
            results.writeBinary = await call('writeFile', joinPath(dir, 'test.bin'), bytes.buffer);
            const readBinary = await call('readFile', joinPath(dir, 'test.bin'), undefined);
            results.readBinary = readBinary.ok
                ? {
                      type: readBinary.value && readBinary.value.constructor
                          ? readBinary.value.constructor.name
                          : typeof readBinary.value,
                      bytes: Array.from(readBinary.value || [])
                  }
                : readBinary;
            results.writeText = await call('writeFile', joinPath(dir, 'test.txt'), 'hello-tauri');
            results.readText = await call('readFile', joinPath(dir, 'test.txt'), 'utf8');
            const stat = await call('statFile', joinPath(dir, 'test.txt'));
            results.stat = stat.ok
                ? {
                      size: stat.value.size,
                      isFile: stat.value.isFile,
                      mtimeType: typeof stat.value.mtime
                  }
                : stat;
            const missing = await call('statFile', joinPath(dir, 'missing.txt'));
            results.missing = missing.ok ? 'unexpected-ok' : missing.error;
            results.delete = await call('deleteFile', joinPath(dir, 'test.bin'));
            results.existsAfterDelete = await call('fileExists', joinPath(dir, 'test.bin'));
            await call('deleteFile', joinPath(dir, 'test.txt'));
            const clipWrite = await call('clipboardWriteText', 'tauri-clipboard-test');
            await new Promise((r) => setTimeout(r, 150));
            const clipRead = await call('clipboardReadText');
            const clipClear = await call('clipboardClear');
            results.clipboard = {
                write: clipWrite,
                read: clipRead,
                clear: clipClear
            };
            const appSettings = await call('loadConfig', 'app-settings');
            results.loadConfig = appSettings.ok
                ? typeof appSettings.value === 'string'
                    ? { type: 'string', length: appSettings.value.length }
                    : appSettings
                : appSettings;
            const fileInfo = await call('loadConfig', 'file-info');
            results.fileInfoHasRecent = fileInfo.ok
                ? typeof fileInfo.value === 'string' && fileInfo.value.includes('newdatabase2')
                : false;
            return results;
        }

        async function argon2Smoke() {
            if (!window.NativeModules || typeof window.NativeModules.argon2 !== 'function') {
                return 'no NativeModules.argon2';
            }
            try {
                const enc = new TextEncoder().encode('password');
                const salt = new TextEncoder().encode('somesalt');
                const zeroSalt = (len) => new Array(len).fill(0);
                const start = Date.now();
                const result = await window.NativeModules.argon2(
                    { data: Array.from(enc), salt: zeroSalt(enc.length) },
                    { data: Array.from(salt), salt: zeroSalt(salt.length) },
                    {
                        type: 2,
                        version: 0x13,
                        hashLength: 32,
                        saltLength: salt.length,
                        timeCost: 2,
                        parallelism: 1,
                        memoryCost: 65536
                    }
                );
                const hex = result.data
                    .map((v, i) => ((v ^ result.salt[i]) & 0xff).toString(16).padStart(2, '0'))
                    .join('');
                return { ms: Date.now() - start, hex };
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
                argon2: await argon2Smoke(),
                fsSmoke: await fsSmoke(),
                demoClicked,
                bodyLength: document.body ? document.body.innerText.length : 0,
                bodyText: document.body ? document.body.innerText.slice(0, 2500) : '',
                errors: errors.slice(0, 50),
                extra
            };
            tauriInvoke('spike_report', { report: JSON.stringify(result, null, 2) }).catch(() => {});
        }

        function dispatchKey(target, key, code, opts) {
            const event = new KeyboardEvent('keydown', {
                key,
                code,
                bubbles: true,
                cancelable: true,
                ...opts
            });
            Object.defineProperty(event, 'keyCode', { get: () => code });
            Object.defineProperty(event, 'which', { get: () => code });
            target.dispatchEvent(event);
        }

        async function openCliFile() {
            const started = Date.now();
            while (Date.now() - started < 12000) {
                const input = document.querySelector('.open__pass-input');
                if (input && !input.hasAttribute('readonly') && !input.disabled) {
                    const setter = Object.getOwnPropertyDescriptor(
                        HTMLInputElement.prototype,
                        'value'
                    ).set;
                    setter.call(input, config.spikePassword || '');
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    await new Promise((r) => setTimeout(r, 200));
                    const enter = document.querySelector('.open__pass-enter-btn');
                    if (enter) {
                        enter.click();
                    } else {
                        input.focus();
                        dispatchKey(input, 'Enter', 13, {});
                    }
                    return true;
                }
                await new Promise((r) => setTimeout(r, 300));
            }
            return false;
        }

        async function runOpenFileSpike() {
            const openedInput = await openCliFile();
            await new Promise((r) => setTimeout(r, 2500));
            let edited = false;
            if (config.spikeEdit) {
                dispatchKey(document, 'n', 78, { altKey: true });
                await new Promise((r) => setTimeout(r, 800));
                edited = true;
                dispatchKey(document, 's', 83, { ctrlKey: true });
                await new Promise((r) => setTimeout(r, 1800));
            }
            const stat = await call('statFile', config.openFile);
            await report(false, {
                openFileMode: true,
                openFile: config.openFile,
                openedInput,
                edited,
                fileStat: stat.ok ? { size: stat.value.size, mtime: stat.value.mtime } : stat,
                bodyHasEntries: document.body.innerText.includes('My MacBook')
            });
        }

        window.addEventListener('DOMContentLoaded', () => {
            if (config.openFile) {
                runOpenFileSpike().catch(async (e) => {
                    await report(false, { openFileMode: true, error: String(e) });
                });
                return;
            }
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
