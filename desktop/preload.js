const { contextBridge, ipcRenderer } = require('electron');

const metadataResult = ipcRenderer.sendSync('keeweb:sync', 'metadata');
const metadata = metadataResult?.ok ? metadataResult.value : {};

const invokeChannels = new Set([
    'browserExtensionConnectorStart',
    'browserExtensionConnectorStop',
    'browserExtensionConnectorEnable',
    'browserExtensionConnectorSocketResult',
    'browserExtensionConnectorSocketEvent',
    'browserExtensionConnectorCloseSocket',
    'hardwareCryptoDeleteKey',
    'hardwareEncrypt',
    'hardwareDecrypt',
    'spawnProcess',
    'setLocale'
]);

const sendChannels = new Set(['nativeModuleCall']);

const eventChannels = new Set([
    'browserExtensionSocketConnected',
    'browserExtensionSocketClosed',
    'browserExtensionSocketRequest',
    'nativeModuleCallback',
    'nativeModuleHostError',
    'nativeModuleHostExit',
    'nativeModuleHostDisconnect',
    'log',
    'remote-app-event',
    'keeweb-fs-watch',
    'oauth-listener-event'
]);

contextBridge.exposeInMainWorld('keewebDesktop', {
    isDesktop: true,
    platform: metadata.platform,
    arch: metadata.arch,
    version: metadata.electronVersion,
    globalShortcutsSupported: !!metadata.globalShortcutsSupported,
    sync: (method, ...args) => {
        if (typeof method !== 'string') {
            throw new Error('Invalid sync method');
        }
        return ipcRenderer.sendSync('keeweb:sync', method, ...args);
    },
    call: (method, ...args) => {
        if (typeof method !== 'string') {
            return Promise.reject(new Error('Invalid call method'));
        }
        return ipcRenderer.invoke('keeweb:call', method, ...args);
    },
    invoke: (channel, ...args) => {
        if (!invokeChannels.has(channel)) {
            return Promise.reject(new Error('Blocked IPC channel: ' + channel));
        }
        return ipcRenderer.invoke(channel, ...args);
    },
    send: (channel, ...args) => {
        if (!sendChannels.has(channel)) {
            throw new Error('Blocked IPC channel: ' + channel);
        }
        ipcRenderer.send(channel, ...args);
    },
    on: (channel, listener) => {
        if (!eventChannels.has(channel)) {
            throw new Error('Blocked IPC channel: ' + channel);
        }
        const wrapped = (_event, ...args) => listener(...args);
        ipcRenderer.on(channel, wrapped);
        return () => ipcRenderer.removeListener(channel, wrapped);
    }
});
