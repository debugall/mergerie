'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fraisDeLivraison } = require('../src/livraison');

test('livraison offerte dès 50 €', () => {
  assert.equal(fraisDeLivraison(50), 0);
  assert.equal(fraisDeLivraison(120), 0);
});

test('livraison payante sous 50 €', () => {
  assert.equal(fraisDeLivraison(49.99), 5);
});
