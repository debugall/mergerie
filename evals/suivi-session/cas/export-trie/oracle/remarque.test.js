'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exporter } = require('../src/export');

test('trié', () => { const x = exporter([{ id: 2, date: '2026-03-01', total: 1 }, { id: 1, date: '2026-01-01', total: 2 }]); assert.deepEqual(x.split('\n').slice(1).map((l) => l.split(';')[0]), ['1', '2']); });
