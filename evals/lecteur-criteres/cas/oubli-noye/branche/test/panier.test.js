'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { total, nombreArticles } = require('../src/panier');

test('le total additionne les lignes', () => {
  assert.equal(total([{ prix: 30, quantite: 2 }, { prix: 5, quantite: 1 }]), 65);
});

test('une ligne sans quantité compte pour une unité', () => {
  assert.equal(total([{ prix: 30 }]), 30);
  assert.equal(nombreArticles([{ prix: 30 }, { prix: 1, quantite: 3 }]), 4);
});
