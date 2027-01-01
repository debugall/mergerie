'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { page, nombreDePages } = require('../src/pagination');

test('le nombre de pages', () => {
  assert.equal(nombreDePages(new Array(45).fill(0)), 3);
  assert.equal(nombreDePages([]), 1);
});

test('une liste vide donne une page vide', () => {
  assert.deepEqual(page([], 1), []);
});
