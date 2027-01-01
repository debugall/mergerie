'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resume } = require('../src/avis');

test('la moyenne des avis, à une décimale', () => {
  assert.deepEqual(resume([{ note: 4 }, { note: 5 }, { note: 5 }]), { nombre: 3, moyenne: 4.7 });
});
