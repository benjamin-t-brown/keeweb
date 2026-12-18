let Launcher;

if (window.keewebDesktop && window.keewebDesktop.isDesktop) {
    Launcher = require('./launcher-electron').Launcher;
}

export { Launcher };
