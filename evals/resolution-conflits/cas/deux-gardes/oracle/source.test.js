'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

test('un mot de passe court est refusé', () => { assert.ok(app('inscription').valider({ email: 'a@b', motDePasse: 'court' }).includes('mot de passe trop court')); });
