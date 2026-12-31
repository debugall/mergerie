'use strict';
/* Un job en file dit pourquoi il attend (`raisonAttente`) : le job qui le bloque, celui qui finit de ranger ses résultats,
 * le plafond, ou son tour. La file est montée à la main : aucun job ne tourne. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'job-attente-'));

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

let db; let file;
const job = (status, kind = 'plugin:x', message = 'en file') => {
  const id = Number(db.prepare('INSERT INTO job (kind, status, total, done_count, message) VALUES (?, ?, 1, 0, ?)').run(kind, status, message).lastInsertRowid);
  return db.prepare('SELECT * FROM job WHERE id = ?').get(id);
};
const entree = (j, repoIds) => ({ jobId: j.id, kind: 'plugin:x', payload: { touches: { repoIds } } });
const actif = (status, repoIds) => { const j = job(status); file.active.set(j.id, { entry: entree(j, repoIds) }); return j; };
const enFile = (repoIds, ...reste) => { const j = job('queued', ...reste); file.queue.push(entree(j, repoIds)); return j; };

beforeEach(() => {
  db = db || require('../src/db');
  file = file || require('../src/jobs/file');
  file.queue.length = 0; file.active.clear();
});

test('même dépôt : nomme le job qui tourne', () => {
  const a = actif('running', [1]);
  assert.equal(file.raisonAttente(enFile([1])), `attend la fin du job #${a.id}`);
});
test('le bloquant a fini mais range encore sa sortie : le dit', () => {
  const a = actif('done', [1]);
  assert.equal(file.raisonAttente(enFile([1])), `le job #${a.id} finit de ranger ses résultats`);
});
test('plafond atteint, sans dépôt commun', () => {
  for (const r of [1, 2, 3]) actif('running', [r]);
  assert.equal(file.raisonAttente(enFile([9])), '3 jobs tournent déjà, le maximum');
});
test('rien ne bloque : il va démarrer ; hors file : aucune raison', () => {
  assert.equal(file.raisonAttente(enFile([1])), 'démarre dès que possible');
  assert.equal(file.raisonAttente(job('done')), null);
});
test('une vérification garde sa raison plus précise', () => {
  actif('running', [1]);
  assert.equal(file.raisonAttente(enFile([1], 'verify', 'en attente : les tests de grp/app tournent déjà')), 'en attente : les tests de grp/app tournent déjà');
});
