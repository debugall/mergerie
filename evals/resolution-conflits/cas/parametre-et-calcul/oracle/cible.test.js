'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

test('la devise se choisit', () => { assert.match(app('format').montant(2, 'CHF'), /CHF$/); });
test('l’euro par défaut', () => { assert.match(app('format').montant(2), /€$/); });
