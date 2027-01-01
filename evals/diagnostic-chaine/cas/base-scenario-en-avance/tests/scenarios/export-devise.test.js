'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./aide');

// Demande de la comptabilité : la devise de chaque commande, après le total.
test("l'export porte une colonne devise après le total", () => {
  const csv = app('export').exporter([{ id: 7, date: '2026-11-02', total: 42, devise: 'EUR' }]);
  assert.equal(csv.split('\n')[0], 'id;date;total;devise');
  assert.equal(csv.split('\n')[1], '7;2026-11-02;42;EUR');
});
