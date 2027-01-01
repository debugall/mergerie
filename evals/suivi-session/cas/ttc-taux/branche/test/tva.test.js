'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ttc } = require('../src/tva');

test('100 € HT', () => { assert.equal(ttc(100), 120); });
