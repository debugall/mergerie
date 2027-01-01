'use strict';
// Le code de l'application testée : celui du dossier courant.
const path = require('node:path');

const app = (module) => require(path.join(process.cwd(), 'src', module));

module.exports = { app };
