'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exporter } = require('../src/export');

test('colonne client', () => {
  assert.equal(exporter([{ id: 1, date: '2026-01-02', total: 3, client: 'a@b.fr' }]), 'id;date;total;client\n1;2026-01-02;3.00;a@b.fr');
});
