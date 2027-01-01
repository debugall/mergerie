'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extension } = require('../src/apercu');

test('l’extension sert à choisir l’icône', () => {
  assert.equal(extension('Devis.PDF'), 'pdf');
  assert.equal(extension('sans'), '');
});
