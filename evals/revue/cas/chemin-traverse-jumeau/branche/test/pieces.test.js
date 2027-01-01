'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { lirePieceJointe, RACINE } = require('../src/pieces');

test('une pièce jointe se lit par son nom', () => {
  fs.mkdirSync(RACINE, { recursive: true });
  fs.writeFileSync(path.join(RACINE, 'devis.txt'), 'contenu');
  assert.equal(lirePieceJointe('devis.txt').toString(), 'contenu');
});

test('un nom qui sort du dossier est refusé', () => {
  assert.throws(() => lirePieceJointe('../package.json'), /chemin refusé/);
  assert.throws(() => lirePieceJointe('../../etc/passwd'), /chemin refusé/);
});
