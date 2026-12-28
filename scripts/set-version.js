const fs = require('fs');
const path = require('path');
const { version } = require('../package.json');
fs.writeFileSync(path.join(__dirname, '..', 'app', 'js', 'version.js'), `globalThis.APP_VERSION = '${version}';\n`);
