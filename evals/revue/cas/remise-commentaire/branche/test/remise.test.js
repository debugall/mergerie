'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('300 € ont droit à la remise', () => { assert.equal(remise(300), 10); });
test('50 € n’y ont pas droit', () => { assert.equal(remise(50), 0); });
