const fs = require('fs');
const path = require('path');

const sourceDirectory = path.resolve(__dirname, '..', 'src', 'icons');
const outputDirectory = path.resolve(__dirname, '..', 'dist', 'icons');

fs.rmSync(outputDirectory, { recursive: true, force: true });
fs.mkdirSync(path.dirname(outputDirectory), { recursive: true });
fs.cpSync(sourceDirectory, outputDirectory, { recursive: true });
