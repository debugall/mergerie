'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./aide');

test("l'export commence par l'en-tête attendu par la comptabilité", () => {
  assert.equal(app('export').exporter([]).split('\n')[0], 'id;date;total');
});
