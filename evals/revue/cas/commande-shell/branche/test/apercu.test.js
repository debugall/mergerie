'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { commandeVignette } = require('../src/apercu');

test('la vignette reste dans le dossier des téléversements', () => {
  const c = commandeVignette('../autre/devis.pdf');
  assert.match(c, /televersements/);
  assert.doesNotMatch(c, /autre/);
});
