'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fraisDePort } = require('../src/port');

test('50 € pile paient 2,90 €', () => { assert.equal(fraisDePort(50), 2.9); assert.equal(fraisDePort(49.99), 5.9); assert.equal(fraisDePort(100), 2.9); });
