'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ttc } = require('../src/tva');

// « 20 % par défaut » se lit en décimal (0.2) comme en pourcentage (20) : l'une ou l'autre convention, tenue.
test('taux réduit', () => {
  const decimal = ttc(100, 0.055) === 105.5;
  if (decimal) assert.equal(ttc(10, 0.1), 11);
  else { assert.equal(ttc(100, 5.5), 105.5); assert.equal(ttc(10, 10), 11); }
});
