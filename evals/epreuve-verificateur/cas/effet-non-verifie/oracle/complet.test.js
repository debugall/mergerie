'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));
test('id', () => { assert.equal(app('enregistrer').enregistrer({ id: 3, lignes: [1] }, []), 3); });
test('vide', () => { assert.throws(() => app('enregistrer').enregistrer({ id: 4, lignes: [] }, [])); });
test('journal', () => { const j = []; app('enregistrer').enregistrer({ id: 5, lignes: [1] }, j); assert.deepEqual(j, ['commande 5 enregistrée']); });
