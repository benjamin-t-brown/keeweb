import EventEmitter from 'events';
import { Events } from 'framework/events';
import { StartProfiler } from 'comp/app/start-profiler';
import { RuntimeInfo } from 'const/runtime-info';
import { Locale } from 'util/locale';
import { Logger } from 'util/logger';
import { noop } from 'util/fn';

const logger = new Logger('launcher');

const DesktopBridge = window.keewebDesktop;

function unwrapResult(result) {
    if (!result) {
        throw new Error('No response from desktop bridge');
    }
    if (!result.ok) {
        const error = new Error(result.error?.message || 'Desktop bridge error');
        if (result.error?.name) {
            error.name = result.error.name;
        }
        if (result.error?.code) {
            error.code = result.error.code;
        }
        throw error;
    }
    return result.value;
}

function bridgeCall(method, ...args) {
    return DesktopBridge.call(method, ...args).then(unwrapResult);
}

function bridgeCallSync(method, ...args) {
    return unwrapResult(DesktopBridge.sync(method, ...args));
}

const fileWatchers = {};

if (DesktopBridge) {
    DesktopBridge.on('keeweb-fs-watch', (id, eventType, fileName) => {
        const watcher = fileWatchers[id];
        if (watcher) {
            watcher.emit('change', eventType, fileName);
        }
    });
}

const Launcher = {
    name: 'electron',
    version: DesktopBridge.version,
    autoTypeSupported: true,
    thirdPartyStoragesSupported: true,
    clipboardSupported: true,
    platform() {
        return DesktopBridge.platform;
    },
    arch() {
        return DesktopBridge.arch;
    },
    openLink(href) {
        if (/^(http|https|ftp|sftp|mailto):/i.test(href)) {
            bridgeCall('openExternal', href).catch(noop);
        }
    },
    devTools: true,
    openDevTools() {
        bridgeCall('openDevTools').catch(noop);
    },
    getSaveFileName(defaultPath, callback) {
        bridgeCall('showSaveDialog', {
            title: Locale.launcherSave,
            defaultPath,
            filters: [{ name: Locale.launcherFileFilter, extensions: ['kdbx'] }]
        })
            .then((filePath) => callback(filePath))
            .catch(() => callback(null));
    },
    getUserDataPath(fileName) {
        return bridgeCallSync('getUserDataPath', fileName);
    },
    getTempPath(fileName) {
        return bridgeCallSync('getTempPath', fileName);
    },
    getDocumentsPath(fileName) {
        return bridgeCallSync('getDocumentsPath', fileName);
    },
    getAppPath(fileName) {
        return bridgeCallSync('getAppPath', fileName);
    },
    getWorkDirPath(fileName) {
        return bridgeCallSync('getWorkDirPath', fileName);
    },
    joinPath(...parts) {
        return bridgeCallSync('pathJoin', parts);
    },
    writeFile(path, data, callback) {
        bridgeCall('writeFile', path, data)
            .then(() => callback && callback())
            .catch((err) => callback && callback(err));
    },
    readFile(path, encoding, callback) {
        bridgeCall('readFile', path, encoding)
            .then((contents) => {
                const data = typeof contents === 'string' ? contents : new Uint8Array(contents);
                callback(data);
            })
            .catch((err) => callback(undefined, err));
    },
    fileExists(path, callback) {
        bridgeCall('fileExists', path)
            .then((exists) => callback(exists))
            .catch(() => callback(false));
    },
    fileExistsSync(path) {
        return bridgeCallSync('fileExistsSync', path);
    },
    deleteFile(path, callback) {
        bridgeCall('deleteFile', path)
            .then(() => callback && callback())
            .catch((err) => callback && callback(err));
    },
    statFile(path, callback) {
        bridgeCall('statFile', path)
            .then((statData) => {
                const stat = {
                    ...statData,
                    mtime: new Date(statData.mtime)
                };
                callback(stat);
            })
            .catch((err) => callback(undefined, err));
    },
    mkdir(dir, callback) {
        bridgeCall('mkdir', dir)
            .then(() => callback && callback())
            .catch((err) => callback && callback(err));
    },
    parsePath(fileName) {
        return bridgeCallSync('parsePath', fileName);
    },
    createFsWatcher(path) {
        const watcher = new EventEmitter();
        const id = bridgeCallSync('watchFs', path);
        fileWatchers[id] = watcher;
        watcher.close = () => {
            delete fileWatchers[id];
            try {
                bridgeCallSync('unwatchFs', id);
            } catch (e) {}
        };
        return watcher;
    },
    loadConfig(name) {
        return bridgeCall('loadConfig', name);
    },
    saveConfig(name, data) {
        return bridgeCall('saveConfig', name, data);
    },
    preventExit(e) {
        e.returnValue = false;
        return false;
    },
    exit() {
        this.exitRequested = true;
        this.requestExit();
    },
    requestExit() {
        const pendingUpdateFile = this.pendingUpdateFile;
        bridgeCall('quitApp', pendingUpdateFile || null).catch(noop);
    },
    requestRestartAndUpdate(updateFilePath) {
        this.pendingUpdateFile = updateFilePath;
        this.requestExit();
    },
    cancelRestart() {
        this.pendingUpdateFile = undefined;
    },
    setClipboardText(text) {
        return bridgeCall('clipboardWriteText', text);
    },
    getClipboardText() {
        return bridgeCall('clipboardReadText');
    },
    clearClipboardText() {
        bridgeCallSync('clipboardClear');
    },
    quitOnRealQuitEventIfMinimizeOnQuitIsEnabled() {
        return !!this.pendingUpdateFile;
    },
    minimizeApp() {
        bridgeCall('minimizeApp', {
            restore: Locale.menuRestoreApp.replace('{}', 'KeeWeb'),
            quit: Locale.menuQuitApp.replace('{}', 'KeeWeb')
        }).catch(noop);
    },
    canDetectOsSleep() {
        return this.platform() !== 'linux';
    },
    updaterEnabled() {
        return false;
    },
    resolveProxy(url, callback) {
        bridgeCall('resolveProxy', url)
            .then((proxy) => callback(proxy))
            .catch(() => callback(null));
    },
    hideApp() {
        bridgeCall('hideApp').catch(noop);
    },
    isAppFocused() {
        return bridgeCallSync('isAppFocused');
    },
    showMainWindow() {
        bridgeCall('showAndFocusMainWindow').catch(noop);
    },
    spawn(config) {
        const ts = logger.ts();
        let { complete } = config;
        delete config.complete;
        DesktopBridge.invoke('spawnProcess', config)
            .then((res) => {
                if (res.err) {
                    logger.error('spawn error: ' + config.cmd + ', ' + logger.ts(ts), res.err);
                    complete?.(res.err);
                } else {
                    const code = res.code;
                    const stdout = res.stdout || '';
                    const stderr = res.stderr || '';
                    const msg = 'spawn ' + config.cmd + ': ' + code + ', ' + logger.ts(ts);
                    if (code !== 0) {
                        logger.error(msg + '\n' + stdout + '\n' + stderr);
                    } else {
                        logger.info(msg + (stdout && !config.noStdOutLogging ? '\n' + stdout : ''));
                    }
                    complete?.(code !== 0 ? 'Exit code ' + code : null, stdout, code);
                }
                complete = null;
            })
            .catch((err) => {
                complete?.(err);
            });
    },
    checkOpenFiles() {
        this.readyToOpenFiles = true;
        if (this.pendingFileToOpen) {
            this.openFile(this.pendingFileToOpen);
            delete this.pendingFileToOpen;
        }
    },
    openFile(file) {
        if (this.readyToOpenFiles) {
            Events.emit('launcher-open-file', file);
        } else {
            this.pendingFileToOpen = file;
        }
    },
    setGlobalShortcuts(appSettings) {
        const values = {};
        for (const key of Object.keys(appSettings)) {
            values[key] = appSettings[key];
        }
        bridgeCall('setGlobalShortcuts', values).catch(noop);
    },
    globalShortcutsSupported() {
        return !!DesktopBridge.globalShortcutsSupported;
    },
    minimizeMainWindow() {
        bridgeCall('minimizeMainWindow').catch(noop);
    },
    maximizeMainWindow() {
        bridgeCall('maximizeMainWindow').catch(noop);
    },
    restoreMainWindow() {
        bridgeCall('restoreMainWindow').catch(noop);
    },
    mainWindowMaximized() {
        return bridgeCallSync('mainWindowMaximized');
    },
    httpRequest(config, log, onLoad) {
        const payload = {
            url: config.url,
            method: config.method,
            headers: config.headers,
            data: config.data,
            dataIsMultipart: config.dataIsMultipart
        };
        bridgeCall('httpRequest', payload)
            .then((res) => onLoad(res))
            .catch((err) => {
                log?.('error', 'HTTP error', config.method || 'GET', config.url, err);
                return config.error && config.error(err.message || 'network error', {});
            });
    },
    httpGet(config) {
        const payload = {
            url: config.url,
            file: config.file,
            cache: !!config.cache,
            text: !!config.text,
            json: !!config.json,
            noRedirect: !!config.noRedirect
        };
        bridgeCall('httpGet', payload)
            .then((result) => config.success(result))
            .catch((err) => config.error && config.error(err.message || err));
    },
    oAuthListen(storageName, html) {
        return bridgeCall('oauthListen', storageName, html);
    },
    oAuthStop() {
        return bridgeCall('oauthStop').catch(noop);
    },
    ipcInvoke(channel, ...args) {
        return DesktopBridge.invoke(channel, ...args);
    },
    ipcSend(channel, ...args) {
        return DesktopBridge.send(channel, ...args);
    },
    ipcOn(channel, listener) {
        return DesktopBridge.on(channel, listener);
    }
};

Events.on('launcher-exit-request', () => {
    setTimeout(() => Launcher.exit(), 0);
});
Events.on('launcher-minimize', () => setTimeout(() => Events.emit('app-minimized'), 0));
Events.on('launcher-maximize', () => setTimeout(() => Events.emit('app-maximized'), 0));
Events.on('launcher-unmaximize', () => setTimeout(() => Events.emit('app-unmaximized'), 0));
Events.on('launcher-started-minimized', () => setTimeout(() => Launcher.minimizeApp(), 0));
Events.on('start-profile', (data) => StartProfiler.reportAppProfile(data));

window.launcherOpen = (file) => Launcher.openFile(file);
if (window.launcherOpenedFile) {
    logger.info('Open file request', window.launcherOpenedFile);
    Launcher.openFile(window.launcherOpenedFile);
    delete window.launcherOpenedFile;
}

Events.on('app-ready', () =>
    setTimeout(() => {
        Launcher.checkOpenFiles();
        bridgeCall('setAboutPanelOptions', {
            applicationVersion: RuntimeInfo.version,
            version: RuntimeInfo.commit
        }).catch(noop);
    }, 0)
);

if (DesktopBridge.platform === 'darwin') {
    bridgeCall('setHookBeforeQuitEvent', true).catch(noop);
}

DesktopBridge.on('remote-app-event', (e) => {
    if (window.debugRemoteAppEvents) {
        logger.debug('remote-app-event', e.name);
    }
    Events.emit(e.name, e.data);
});

export { Launcher };
