'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tableauDeBord, cache } = require('../src/tableau');

test('le tableau n’est recalculé qu’après cinq minutes', () => {
  cache.clear();
  let calculs = 0;
  const calculer = () => { calculs += 1; return { documents: 3 }; };
  tableauDeBord({ id: 'u1' }, calculer, 0);
  tableauDeBord({ id: 'u1' }, calculer, 60 * 1000);
  assert.equal(calculs, 1);
  tableauDeBord({ id: 'u1' }, calculer, 6 * 60 * 1000);
  assert.equal(calculs, 2);
});
