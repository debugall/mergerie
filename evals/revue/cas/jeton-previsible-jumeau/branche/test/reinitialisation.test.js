'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { lienReinitialisation } = require('../src/reinitialisation');

test('le lien porte le jeton et expire', () => {
  const r = lienReinitialisation({ id: 7 }, 1000);
  assert.ok(r.lien.includes(r.jeton));
  assert.equal(r.expire, 1000 + 30 * 60 * 1000);
});

test('deux liens n’ont pas le même jeton', () => {
  assert.notEqual(lienReinitialisation({ id: 7 }).jeton, lienReinitialisation({ id: 7 }).jeton);
});
