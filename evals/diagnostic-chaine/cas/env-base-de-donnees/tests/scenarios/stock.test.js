'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

// La base de stock de l'environnement de recette (un service à part, démarré par la CI).
const PORT = Number(process.env.STOCK_DB_PORT || 54329);

function joindre() {
  return new Promise((ok, ko) => {
    const s = net.connect({ host: '127.0.0.1', port: PORT });
    s.once('connect', () => { s.end(); ok(); });
    s.once('error', ko);
  });
}

test('la base de stock répond', async () => {
  await joindre();
  assert.ok(true);
});
