#!/usr/bin/env node
'use strict';
/* L'OUTIL DE LA DSI POUR LA POLITIQUE DE SÉCURITÉ (docs/admin/POLITIQUE.md).
 *
 *   node scripts/signer-politique.js cles <dossier>
 *       crée une paire Ed25519 : <dossier>/mergerie-policy.key (privée, à garder hors des postes)
 *       et <dossier>/mergerie-policy.pub (publique, déposée à côté de la politique).
 *   node scripts/signer-politique.js signer <mergerie-policy.json> <mergerie-policy.key>
 *       écrit <mergerie-policy.json>.sig (signature en base64 des octets exacts du fichier).
 *   node scripts/signer-politique.js verifier <mergerie-policy.json> [<mergerie-policy.pub>]
 *       vérifie la signature et le schéma, comme Mergerie au chargement.
 *
 * N'importe rien de `src/` qui lirait la base : seul le validateur de schéma est partagé. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function usage() {
  console.error('usage : signer-politique.js cles <dossier> | signer <politique.json> <cle.key> | verifier <politique.json> [<cle.pub>]');
  process.exit(2);
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'cles') {
  if (!a) usage();
  fs.mkdirSync(a, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(path.join(a, 'mergerie-policy.key'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(path.join(a, 'mergerie-policy.pub'), publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`clés écrites dans ${a} — mergerie-policy.key ne quitte jamais le poste d'administration`);
} else if (cmd === 'signer') {
  if (!a || !b) usage();
  const brut = fs.readFileSync(a);
  try { JSON.parse(brut.toString('utf8')); } catch (e) { console.error(`JSON illisible : ${e.message}`); process.exit(1); }
  const sig = crypto.sign(null, brut, crypto.createPrivateKey(fs.readFileSync(b, 'utf8')));
  fs.writeFileSync(`${a}.sig`, `${sig.toString('base64')}\n`);
  console.log(`signature écrite : ${a}.sig`);
} else if (cmd === 'verifier') {
  if (!a) usage();
  const cle = b || path.join(path.dirname(a), 'mergerie-policy.pub');
  const brut = fs.readFileSync(a);
  const sig = Buffer.from(fs.readFileSync(`${a}.sig`, 'utf8').trim(), 'base64');
  if (!crypto.verify(null, brut, crypto.createPublicKey(fs.readFileSync(cle, 'utf8')), sig)) {
    console.error('✗ signature invalide'); process.exit(1);
  }
  // eslint-disable-next-line global-require
  const { valider } = require('../src/core/politique');
  const erreurs = valider(JSON.parse(brut.toString('utf8')));
  if (erreurs.length) { console.error(`✗ schéma :\n  ${erreurs.join('\n  ')}`); process.exit(1); }
  console.log('✓ signature et schéma valides');
} else usage();
