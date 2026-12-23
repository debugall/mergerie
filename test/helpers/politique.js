'use strict';
/* Fabriquer une politique de sécurité signée, comme le ferait la DSI, dans un dossier jetable désigné
   par `MERGERIE_POLICY_FILE`. La clé est celle du test : la vérification (signature, schéma,
   expiration) est la vraie ; seul le contrôle du propriétaire root est dispensé hors du dossier
   système. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const JOUR = 24 * 3600 * 1000;

/** Prépare un dossier de politique et pose la variable. À appeler AVANT tout `require` de `src/`. */
function preparerPolitique() {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'politique-'));
  const fichier = path.join(dossier, 'mergerie-policy.json');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(path.join(dossier, 'mergerie-policy.pub'), publicKey.export({ type: 'spki', format: 'pem' }));
  process.env.MERGERIE_POLICY_FILE = fichier;

  /** Écrit et signe une politique ; `{ falsifier: true }` change un octet APRÈS la signature. */
  function poser(contenu, { falsifier = false } = {}) {
    const doc = { version: 'test-1', expire_le: new Date(Date.now() + 90 * JOUR).toISOString(), ...contenu };
    const brut = Buffer.from(JSON.stringify(doc, null, 2));
    fs.writeFileSync(`${fichier}.sig`, crypto.sign(null, brut, privateKey).toString('base64'));
    if (falsifier) brut[brut.length - 2] = brut[brut.length - 2] === 0x20 ? 0x0a : 0x20;
    fs.writeFileSync(fichier, brut);
    return doc;
  }
  function retirer() {
    for (const f of [fichier, `${fichier}.sig`]) { try { fs.unlinkSync(f); } catch { /* déjà absent */ } }
  }
  return { dossier, fichier, poser, retirer, JOUR };
}

module.exports = { preparerPolitique };
