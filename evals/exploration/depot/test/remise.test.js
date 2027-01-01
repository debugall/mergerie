'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('150 € donnent 15 €', () => { assert.equal(remise(150), 15); });
