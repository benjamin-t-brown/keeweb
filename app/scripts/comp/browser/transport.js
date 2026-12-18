import { Launcher } from 'comp/launcher';
import { Logger } from 'util/logger';

const logger = new Logger('transport');

const Transport = {
    cacheFilePath(fileName) {
        return Launcher.getTempPath(fileName);
    },

    httpGet(config) {
        logger.info('GET ' + config.url);
        Launcher.httpGet(config);
    }
};

export { Transport };
