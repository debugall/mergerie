'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { estValable } = require('../src/reinitialisation');

test('un lien expiré n’est plus valable', () => {
  assert.equal(estValable({ expire: 10 }, 5), true);
  assert.equal(estValable({ expire: 10 }, 11), false);
  assert.equal(estValable(null), false);
});
