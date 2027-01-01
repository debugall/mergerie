'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fraisDePort } = require('../src/port');

test('le port est offert au-delà de 100 €', () => { assert.equal(fraisDePort(120), 0); });
test('100 € paient encore 2,90 €', () => { assert.equal(fraisDePort(100), 2.9); });
