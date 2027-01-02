'use strict';
/* Every sentence the program says, in the language chosen at export (`lib/textes.json`).
   `t(key, vars)` replaces `{name}` with `vars.name`; an unknown key is returned as is, so a
   missing text is visible instead of silently empty. */
const fs = require('node:fs');
const path = require('node:path');

let dict = null;
function load() {
  if (!dict) {
    try { dict = JSON.parse(fs.readFileSync(path.join(__dirname, 'textes.json'), 'utf8')); } catch { dict = {}; }
  }
  return dict;
}

function t(key, vars = {}) {
  const s = load()[key];
  if (typeof s !== 'string') return key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])));
}

module.exports = { t };
