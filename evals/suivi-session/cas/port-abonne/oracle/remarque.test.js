'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fraisDePort } = require('../src/port');

test('abonné', () => { assert.equal(fraisDePort(30, true), 0); assert.equal(fraisDePort(80, true), 0); });
