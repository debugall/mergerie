'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

test('arrondi au centime supérieur, virgule décimale', () => { assert.match(app('format').montant(1.231), /^1,24 /); });
