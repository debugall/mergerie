'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exporter } = require('../src/export');

test('une commande', () => { assert.equal(exporter([{ id: 1, date: '2026-01-02', total: 12.5 }]), 'id;date;total\n1;2026-01-02;12.50'); });
