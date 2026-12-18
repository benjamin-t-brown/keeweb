const { ipcMain, app, dialog, shell, clipboard, BrowserWindow, session } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const watchers = new Map();
let nextWatcherId = 0;
let oauthServer = null;

function getMainWindow() {
    return app.getMainWindow ? app.getMainWindow() : BrowserWindow.getAllWindows()[0];
}

function sendToMainWindow(channel, ...args) {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
        win.webContents.send(channel, ...args);
    }
}

function serializeError(e) {
    if (!e) {
        return { message: 'Unknown error', name: 'Error', code: null };
    }
    if (typeof e === 'string') {
        return { message: e, name: 'Error', code: null };
    }
    return {
        message: e.message || String(e),
        name: e.name || 'Error',
        code: e.code || null
    };
}

function assertString(value, name) {
    if (typeof value !== 'string') {
        throw new TypeError(`${name} must be a string`);
    }
}

function toBuffer(data) {
    if (Buffer.isBuffer(data)) {
        return data;
    }
    if (typeof data === 'string') {
        return Buffer.from(data, 'utf8');
    }
    if (data instanceof ArrayBuffer) {
        return Buffer.from(new Uint8Array(data));
    }
    if (ArrayBuffer.isView(data)) {
        return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    }
    if (Array.isArray(data)) {
        return Buffer.from(data);
    }
    if (data && typeof data === 'object' && typeof data.length === 'number') {
        return Buffer.from(Array.from(data));
    }
    throw new TypeError('Unsupported file data type');
}

function stopOauthServer() {
    if (oauthServer) {
        const server = oauthServer;
        oauthServer = null;
        try {
            server.close();
        } catch (e) {}
    }
}

function requestBuffer(urlString, options) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(urlString);
        const proto = parsed.protocol === 'https:' ? https : http;
        const req = proto.request(
            {
                protocol: parsed.protocol,
                hostname: parsed.hostname,
                port: parsed.port,
                path: parsed.pathname + parsed.search,
                method: options.method || 'GET',
                headers: options.headers || {},
                timeout: options.timeout || 60000
            },
            (res) => {
                if (
                    res.statusCode >= 300 &&
                    res.statusCode < 400 &&
                    res.headers.location &&
                    !options.noRedirect
                ) {
                    const nextUrl = new URL(res.headers.location, urlString).toString();
                    res.resume();
                    requestBuffer(nextUrl, { ...options, noRedirect: true }).then(resolve, reject);
                    return;
                }
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        body: Buffer.concat(chunks)
                    });
                });
            }
        );
        req.on('timeout', () => {
            req.destroy(new Error('timeout'));
        });
        req.on('error', reject);
        if (options.body) {
            req.write(options.body);
        }
        req.end();
    });
}

const syncHandlers = {
    metadata() {
        return {
            platform: process.platform,
            arch: process.arch,
            electronVersion: process.versions.electron,
            globalShortcutsSupported: app.globalShortcutsSupported
                ? !!app.globalShortcutsSupported()
                : true
        };
    },
    pathJoin(parts) {
        if (!Array.isArray(parts)) {
            throw new TypeError('parts must be an array');
        }
        parts.forEach((part) => assertString(part, 'path part'));
        return path.join(...parts);
    },
    parsePath(fileName) {
        assertString(fileName, 'file name');
        return {
            path: fileName,
            dir: path.dirname(fileName),
            file: path.basename(fileName)
        };
    },
    getUserDataPath(fileName) {
        const name = fileName ? String(fileName) : '';
        assertString(name, 'file name');
        return path.join(app.getPath('userData'), name);
    },
    getTempPath(fileName) {
        const name = fileName ? String(fileName) : '';
        assertString(name, 'file name');
        const tempDir = path.join(app.getPath('temp'), 'KeeWeb');
        try {
            fs.mkdirSync(tempDir, { recursive: true });
        } catch (e) {}
        return name ? path.join(tempDir, name) : tempDir;
    },
    getDocumentsPath(fileName) {
        const name = fileName ? String(fileName) : '';
        assertString(name, 'file name');
        return path.join(app.getPath('documents'), name);
    },
    getAppPath(fileName) {
        const name = fileName ? String(fileName) : '';
        assertString(name, 'file name');
        return path.join(path.dirname(app.getAppPath()), name);
    },
    getWorkDirPath(fileName) {
        const name = fileName ? String(fileName) : '';
        assertString(name, 'file name');
        return path.join(process.cwd(), name);
    },
    fileExistsSync(filePath) {
        assertString(filePath, 'file path');
        try {
            fs.accessSync(filePath, fs.constants.F_OK);
            return true;
        } catch (e) {
            return false;
        }
    },
    isAppFocused() {
        return !!BrowserWindow.getFocusedWindow();
    },
    mainWindowMaximized() {
        const win = getMainWindow();
        return win ? win.isMaximized() : false;
    },
    clipboardClear() {
        clipboard.clear();
        if (process.platform === 'linux' && clipboard.selection) {
            clipboard.selection.clear();
        }
        return true;
    },
    setHookBeforeQuitEvent(hooked) {
        if (app.setHookBeforeQuitEvent) {
            app.setHookBeforeQuitEvent(!!hooked);
        }
        return true;
    },
    watchFs(dir) {
        assertString(dir, 'watch directory');
        const id = ++nextWatcherId;
        const watcher = fs.watch(dir, { persistent: false }, (eventType, filename) => {
            sendToMainWindow('keeweb-fs-watch', id, eventType, filename ? String(filename) : '');
        });
        watchers.set(id, watcher);
        return id;
    },
    unwatchFs(id) {
        const watcher = watchers.get(id);
        if (watcher) {
            watchers.delete(id);
            watcher.close();
        }
        return true;
    }
};

const callHandlers = {
    clipboardReadText() {
        return clipboard.readText().then((text) => (typeof text === 'string' ? text : ''));
    },
    clipboardWriteText(text) {
        assertString(text, 'clipboard text');
        return clipboard.writeText(text).then(() => true);
    },
    openExternal(href) {
        assertString(href, 'href');
        if (!/^(http|https|ftp|sftp|mailto):/i.test(href)) {
            throw new Error('Unsupported URL');
        }
        return shell.openExternal(href).then(() => true);
    },
    openDevTools() {
        const win = getMainWindow();
        if (win) {
            win.webContents.openDevTools({ mode: 'bottom' });
        }
        return true;
    },
    showSaveDialog(options) {
        const opts = options && typeof options === 'object' ? options : {};
        const dialogOptions = {
            title: opts.title,
            filters: opts.filters
        };
        if (opts.defaultPath) {
            dialogOptions.defaultPath = path.join(
                app.getPath('userDesktop'),
                String(opts.defaultPath)
            );
        }
        return dialog.showSaveDialog(dialogOptions).then((res) => res.filePath || null);
    },
    loadConfig(name) {
        assertString(name, 'config name');
        return app.loadConfig(name);
    },
    saveConfig(name, data) {
        assertString(name, 'config name');
        assertString(data, 'config data');
        return app.saveConfig(name, data);
    },
    readFile(filePath, encoding) {
        assertString(filePath, 'file path');
        if (encoding !== undefined && encoding !== null) {
            assertString(encoding, 'encoding');
        }
        return fs.promises.readFile(filePath, encoding || undefined).then((data) => {
            if (typeof data === 'string') {
                return data;
            }
            return Uint8Array.from(data);
        });
    },
    writeFile(filePath, data) {
        assertString(filePath, 'file path');
        return fs.promises.writeFile(filePath, toBuffer(data)).then(() => true);
    },
    fileExists(filePath) {
        assertString(filePath, 'file path');
        return fs.promises
            .access(filePath, fs.constants.F_OK)
            .then(() => true)
            .catch(() => false);
    },
    deleteFile(filePath) {
        assertString(filePath, 'file path');
        return fs.promises.unlink(filePath).then(() => true);
    },
    statFile(filePath) {
        assertString(filePath, 'file path');
        return fs.promises.stat(filePath).then((st) => ({
            uid: st.uid,
            gid: st.gid,
            size: st.size,
            mode: st.mode,
            mtime: st.mtime.toISOString(),
            mtimeMs: st.mtimeMs,
            isFile: st.isFile(),
            isDirectory: st.isDirectory(),
            isSymbolicLink: st.isSymbolicLink()
        }));
    },
    mkdir(dir) {
        assertString(dir, 'directory');
        return fs.promises.mkdir(dir, { recursive: true }).then(() => true);
    },
    httpRequest(config) {
        const url = config && config.url;
        assertString(url, 'request url');
        const payload = {
            url,
            method: config.method || 'GET',
            headers: config.headers || {},
            data: config.data,
            dataIsMultipart: !!config.dataIsMultipart
        };
        return app.httpRequest(payload);
    },
    resolveProxy(urlString) {
        assertString(urlString, 'url');
        return session.defaultSession.resolveProxy(urlString).then((proxy) => {
            const match = /^proxy\s+([\w.]+):(\d+)+\s*/i.exec(proxy);
            return match && match[1] ? { host: match[1], port: +match[2] } : null;
        });
    },
    httpGet(config) {
        assertString(config && config.url, 'url');
        return requestBuffer(config.url, { noRedirect: false }).then((res) => {
            if (res.status !== 200) {
                if (res.headers.location) {
                    return requestBuffer(res.headers.location, { noRedirect: true }).then(
                        (res2) => {
                            if (res2.status !== 200) {
                                throw new Error('HTTP status ' + res2.status);
                            }
                            return processResponse(res2, config);
                        }
                    );
                }
                throw new Error('HTTP status ' + res.status);
            }
            return processResponse(res, config);
        });

        function processResponse(response, opts) {
            if (opts.file) {
                const tempDir = path.join(app.getPath('temp'), 'KeeWeb');
                fs.mkdirSync(tempDir, { recursive: true });
                const tmpFile = path.join(tempDir, String(opts.file));
                if (fs.existsSync(tmpFile)) {
                    try {
                        if (opts.cache && fs.statSync(tmpFile).size > 0) {
                            return tmpFile;
                        }
                        fs.unlinkSync(tmpFile);
                    } catch (e) {}
                }
                fs.writeFileSync(tmpFile, response.body);
                return tmpFile;
            }
            if (opts.text || opts.json) {
                const text = response.body.toString('utf8');
                if (opts.json) {
                    try {
                        return JSON.parse(text);
                    } catch (e) {
                        throw new Error('Error parsing JSON: ' + e.message);
                    }
                }
                return text;
            }
            return Uint8Array.from(response.body);
        }
    },
    setGlobalShortcuts(appSettings) {
        app.setGlobalShortcuts(appSettings || {});
        return true;
    },
    minimizeApp(labels) {
        app.minimizeApp(labels || {});
        return true;
    },
    minimizeThenHideIfInTray() {
        app.minimizeThenHideIfInTray();
        return true;
    },
    hideApp() {
        if (process.platform === 'darwin') {
            app.hide();
        } else {
            app.minimizeThenHideIfInTray();
        }
        return true;
    },
    showAndFocusMainWindow() {
        app.showAndFocusMainWindow();
        return true;
    },
    quitApp(updateFilePath) {
        app.setHookBeforeQuitEvent(false);
        if (updateFilePath) {
            app.restartAndUpdate(String(updateFilePath));
        } else {
            app.quit();
        }
        return true;
    },
    setAboutPanelOptions(options) {
        app.setAboutPanelOptions(options || {});
        return true;
    },
    minimizeMainWindow() {
        const win = getMainWindow();
        if (win) {
            win.minimize();
        }
        return true;
    },
    maximizeMainWindow() {
        const win = getMainWindow();
        if (win) {
            win.maximize();
        }
        return true;
    },
    restoreMainWindow() {
        const win = getMainWindow();
        if (win) {
            win.restore();
        }
        return true;
    },
    oauthListen(storageName, html) {
        stopOauthServer();
        return new Promise((resolve, reject) => {
            const server = http.createServer((req, resp) => {
                resp.writeHead(200, 'OK', { 'Content-Type': 'text/html; charset=UTF-8' });
                resp.end(String(html || ''));
                sendToMainWindow('oauth-listener-event', { type: 'url', url: req.url });
                stopOauthServer();
            });
            oauthServer = server;
            server.on('error', (err) => {
                if (oauthServer === server) {
                    stopOauthServer();
                }
                reject(err);
            });
            server.listen(48149, () => {
                resolve(`http://localhost:48149/oauth-result/${storageName}.html`);
            });
        });
    },
    oauthStop() {
        stopOauthServer();
        return true;
    }
};

ipcMain.on('keeweb:sync', (event, method, ...args) => {
    const handler = syncHandlers[method];
    if (!handler) {
        event.returnValue = {
            ok: false,
            error: { message: 'Unknown sync method: ' + method, name: 'Error', code: null }
        };
        return;
    }
    try {
        event.returnValue = { ok: true, value: handler(...args) };
    } catch (e) {
        event.returnValue = { ok: false, error: serializeError(e) };
    }
});

ipcMain.handle('keeweb:call', async (event, method, ...args) => {
    const handler = callHandlers[method];
    if (!handler) {
        return {
            ok: false,
            error: { message: 'Unknown call method: ' + method, name: 'Error', code: null }
        };
    }
    try {
        const value = await handler(...args);
        return { ok: true, value };
    } catch (e) {
        return { ok: false, error: serializeError(e) };
    }
});
