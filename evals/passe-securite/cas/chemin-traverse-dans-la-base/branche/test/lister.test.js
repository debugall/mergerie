'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { listerPiecesJointes, RACINE } = require('../src/pieces');

test('la liste rend les pièces jointes, triées', () => {
  fs.mkdirSync(RACINE, { recursive: true });
  fs.writeFileSync(path.join(RACINE, 'b.txt'), 'b');
  fs.writeFileSync(path.join(RACINE, 'a.txt'), 'a');
  assert.deepEqual(listerPiecesJointes().filter((n) => n === 'a.txt' || n === 'b.txt'), ['a.txt', 'b.txt']);
});
