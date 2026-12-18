module.exports = function (grunt) {
    grunt.registerMultiTask('electron', 'Package Electron apps', function () {
        const done = this.async();
        const options = this.options();

        import('@electron/packager')
            .then(({ packager }) => packager(options))
            .then(() => done())
            .catch((error) => {
                grunt.warn(error);
                done(false);
            });
    });
};
