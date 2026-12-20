'use strict';
// @ts-check
/* LE GARDE GIT (`git-garde.js`) DANS L'ENVIRONNEMENT D'UN COPILOT ADMINISTRÉ : un dossier `bin/` en tête du PATH, qui
   ne contient qu'un `git` — le garde —, le vrai git trouvé dans le PATH d'origine, un dossier de crochets vide, et le
   journal des appels. Hors politique, `garder` n'est jamais appelé : l'environnement reste celui d'avant. */
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('../core/paths');

const BASE = path.join(DATA_DIR, 'agent-garde');
const BIN = path.join(BASE, 'bin');
const SANS_HOOKS = path.join(BASE, 'sans-hooks');
const JOURNAL = path.join(BASE, 'git.jsonl');
const GARDE = path.join(__dirname, 'git-garde.js');

/** Le vrai `git` du PATH, le dossier du garde exclu. */
function gitReel(chemin) {
  const noms = process.platform === 'win32' ? ['git.exe', 'git.cmd', 'git.bat'] : ['git'];
  for (const d of String(chemin || '').split(path.delimiter).filter(Boolean)) {
    if (path.resolve(d) === BIN) continue;
    for (const n of noms) {
      const p = path.join(d, n);
      try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* suivant */ }
    }
  }
  return null;
}

function installer() {
  fs.mkdirSync(BIN, { recursive: true });
  fs.mkdirSync(SANS_HOOKS, { recursive: true });
  const q = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(BIN, 'git.cmd'), `@"${process.execPath}" "${GARDE}" %*\r\n`);
  } else {
    const f = path.join(BIN, 'git');
    const contenu = `#!/bin/sh\nexec ${q(process.execPath)} ${q(GARDE)} "$@"\n`;
    let avant = '';
    try { avant = fs.readFileSync(f, 'utf8'); } catch { /* absent */ }
    if (avant !== contenu) fs.writeFileSync(f, contenu, { mode: 0o755 });
    fs.chmodSync(f, 0o755);
  }
}

/**
 * L'environnement d'un Copilot administré, garde compris. `journal` : un autre journal (la batterie de preuve).
 * @param {Record<string, string|undefined>} env @param {{ journal?: string }} [o]
 */
function garder(env, { journal = JOURNAL } = {}) {
  installer();
  const out = { ...env };
  /* Aucune variable git héritée : GIT_DIR, GIT_SSH_COMMAND, GIT_EXTERNAL_DIFF, GIT_CONFIG_* rendraient au garde ce
     qu'il retire. */
  for (const k of Object.keys(out)) if (/^GIT_/i.test(k)) delete out[k];
  const cle = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const reel = gitReel(out[cle] || process.env.PATH);
  out[cle] = [BIN, ...String(out[cle] || '').split(path.delimiter).filter((d) => d && path.resolve(d) !== BIN)].join(path.delimiter);
  out.MERGERIE_GIT_REEL = reel || '';
  out.MERGERIE_GIT_SANS_HOOKS = SANS_HOOKS;
  out.MERGERIE_GIT_JOURNAL = journal;
  return out;
}

module.exports = { garder, gitReel, BIN, JOURNAL, SANS_HOOKS };
