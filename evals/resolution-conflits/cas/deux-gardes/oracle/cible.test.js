'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

test('un email sans arobase est refusé', () => { assert.ok(app('inscription').valider({ email: 'x', motDePasse: 'a'.repeat(12) }).includes('email invalide')); });
