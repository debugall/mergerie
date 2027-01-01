'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./aide');

test('le délai de livraison répond vite', async () => {
  const debut = Date.now();
  const r = await app('livraison').delaiLivraison('75011');
  assert.equal(r.jours, 1);
  assert.ok(Date.now() - debut < 60, `réponse en ${Date.now() - debut} ms`);
});
