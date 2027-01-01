'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fraisDePort } = require('../src/port');

test('30 € : 5,90 €', () => { assert.equal(fraisDePort(30), 5.9); });
