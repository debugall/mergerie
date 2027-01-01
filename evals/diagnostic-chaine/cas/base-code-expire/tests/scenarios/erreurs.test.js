'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./aide');

test('le message du panier vide est celui validé par le service client', () => {
  assert.equal(app('erreurs').MESSAGES.panierVide, 'Le panier est vide');
});
