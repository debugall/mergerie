'use strict';
/* Lire une archive ZIP écrite par src/core/zip.js (deflate, sans zip64) : { nom → { data, mode } }, `mode` étant
   les droits Unix portés par le répertoire central (0 quand l'entrée n'en a pas). `extraire` l'écrit sur disque,
   droits compris — comme le ferait unzip. */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function lireZip(buf) {
  let fin = buf.length - 22;
  while (fin >= 0 && buf.readUInt32LE(fin) !== 0x06054b50) fin -= 1;
  const n = buf.readUInt16LE(fin + 10);
  let o = buf.readUInt32LE(fin + 16);
  const out = {};
  for (let i = 0; i < n; i += 1) {
    const taille = buf.readUInt32LE(o + 20);
    const lNom = buf.readUInt16LE(o + 28);
    const lExtra = buf.readUInt16LE(o + 30);
    const lCom = buf.readUInt16LE(o + 32);
    const nom = buf.toString('utf8', o + 46, o + 46 + lNom);
    const local = buf.readUInt32LE(o + 42);
    const debut = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out[nom] = { data: zlib.inflateRawSync(buf.subarray(debut, debut + taille)), mode: buf.readUInt32LE(o + 38) >>> 16 };
    o += 46 + lNom + lExtra + lCom;
  }
  return out;
}

function extraire(buf, dossier) {
  for (const [nom, { data, mode }] of Object.entries(lireZip(buf))) {
    const cible = path.join(dossier, nom);
    if (!cible.startsWith(path.resolve(dossier) + path.sep)) throw new Error(`entrée hors du dossier : ${nom}`);
    fs.mkdirSync(path.dirname(cible), { recursive: true });
    fs.writeFileSync(cible, data);
    if (mode) fs.chmodSync(cible, mode & 0o777);
  }
}

module.exports = { lireZip, extraire };
