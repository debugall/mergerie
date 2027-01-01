'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { remise } = require('../src/remise');

test('300 € ont droit à la remise', () => { assert.equal(remise(300), 10); });
test('100 € tout rond y ont droit', () => { assert.equal(remise(100), 10); });
test('99 € n’y ont pas droit', () => { assert.equal(remise(99), 0); });
