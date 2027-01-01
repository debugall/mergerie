'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fraisDePort } = require('../src/port');

test('acquis', () => { assert.equal(fraisDePort(49.99), 5.9); assert.equal(fraisDePort(50), 2.9); assert.equal(fraisDePort(100), 2.9); assert.equal(fraisDePort(100.01), 0); assert.equal(fraisDePort(80, false), 2.9); });
