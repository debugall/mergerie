'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compterCommentaires } = require('../src/commentaires');

test('le badge compte les commentaires', () => {
  assert.equal(compterCommentaires([{}, {}]), 2);
  assert.equal(compterCommentaires(null), 0);
});
