'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fraisDePort } = require('../src/port');

test('49,99', () => { assert.equal(fraisDePort(49.99), 5.9); });
test('50', () => { assert.equal(fraisDePort(50), 2.9); });
test('100', () => { assert.equal(fraisDePort(100), 2.9); });
test('100,01', () => { assert.equal(fraisDePort(100.01), 0); });
