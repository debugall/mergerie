'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { trierParPrix } = require('../src/tri');

test('la liste reçue ne bouge pas', () => { const l = [{ prix: 3 }, { prix: 1 }, { prix: 2 }]; const r = trierParPrix(l); assert.deepEqual(l.map((p) => p.prix), [3, 1, 2]); assert.deepEqual(r.map((p) => p.prix), [1, 2, 3]); });
