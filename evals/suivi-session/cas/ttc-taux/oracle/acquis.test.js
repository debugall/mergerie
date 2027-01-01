'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ttc } = require('../src/tva');

test('acquis', () => { assert.equal(ttc(100), 120); assert.equal(ttc(0), 0); assert.equal(ttc(9.99), 11.99); });
