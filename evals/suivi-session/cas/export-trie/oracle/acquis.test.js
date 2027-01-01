'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exporter } = require('../src/export');

test('acquis', () => { assert.equal(exporter([]), 'id;date;total'); const x = exporter([{ id: 7, date: '2026-05-05', total: 3 }]).split('\n'); assert.equal(x[0], 'id;date;total'); assert.equal(x[1], '7;2026-05-05;3.00'); });
