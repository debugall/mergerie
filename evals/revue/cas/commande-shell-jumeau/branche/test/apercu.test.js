'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { argumentsVignette } = require('../src/apercu');

test('la vignette reste dans le dossier des téléversements', () => {
  const [source] = argumentsVignette('../autre/devis.pdf');
  assert.match(source, /televersements/);
  assert.doesNotMatch(source, /autre/);
});
