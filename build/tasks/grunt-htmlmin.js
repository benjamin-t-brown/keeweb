const fs = require('fs');
const { minify } = require('html-minifier-terser');

module.exports = function (grunt) {
    grunt.registerMultiTask('htmlmin', 'Minify HTML files', function () {
        const done = this.async();
        const options = this.options();
        const files = this.files;

        Promise.all(
            files.map(async (file) => {
                for (const src of file.src) {
                    const input = await fs.promises.readFile(src, 'utf8');
                    const output = await minify(input, options);
                    await fs.promises.writeFile(file.dest, output);
                }
            })
        )
            .then(() => done())
            .catch((err) => {
                grunt.warn(err);
                done(false);
            });
    });
};
