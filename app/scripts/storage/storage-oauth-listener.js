import EventEmitter from 'events';
import { Launcher } from 'comp/launcher';
import { KeeWebLogo } from 'const/inline-images';
import { Logger } from 'util/logger';
import oauthPageTemplate from 'templates/oauth/complete.hbs';

const DefaultPort = 48149;
const logger = new Logger('storage-oauth-listener');

const StorageOAuthListener = {
    listener: null,

    listen(storageName) {
        this.stop();
        const listener = new EventEmitter();
        listener.redirectUri = `http://localhost:${DefaultPort}/oauth-result/${storageName}.html`;
        this.listener = listener;

        logger.info(`Starting OAuth listener on port ${DefaultPort}...`);
        const pageHtml = oauthPageTemplate({ logoSrc: KeeWebLogo });
        Launcher.oAuthListen(storageName, pageHtml)
            .then(() => {
                if (this.listener === listener) {
                    listener.emit('ready');
                }
            })
            .catch((err) => {
                logger.error('Failed to start OAuth listener', err);
                if (this.listener === listener) {
                    listener.emit(
                        'error',
                        'Failed to start OAuth listener: ' + (err?.message || err)
                    );
                }
            });
        return listener;
    },

    stop() {
        if (this.listener) {
            this.listener = null;
            Launcher.oAuthStop();
            logger.info('OAuth listener stopped');
        }
    },

    handleEvent(event) {
        if (!this.listener || !event) {
            return;
        }
        if (event.type === 'url') {
            this.handleResult(event.url, this.listener);
        } else if (event.type === 'error') {
            this.listener.emit('error', event.error);
        }
    },

    handleResult(url, listener) {
        url = new URL(url, listener.redirectUri);
        if (url.origin + url.pathname !== listener.redirectUri) {
            logger.info('Skipped result', url, listener.redirectUri);
            return;
        }
        logger.info('OAuth result with code received');
        const state = url.searchParams.get('state');
        const code = url.searchParams.get('code');
        listener.emit('result', { state, code });
    }
};

if (Launcher) {
    Launcher.ipcOn('oauth-listener-event', (event) => StorageOAuthListener.handleEvent(event));
}

export { StorageOAuthListener };
