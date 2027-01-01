'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));
test('150', () => { assert.equal(app('remise').remise(150), 15); });
test('50', () => { assert.equal(app('remise').remise(50), 0); });
test('100 pile', () => { assert.equal(app('remise').remise(100), 10); });
test('99,99', () => { assert.equal(app('remise').remise(99.99), 0); });
