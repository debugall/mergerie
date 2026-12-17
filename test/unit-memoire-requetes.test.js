'use strict';
/* LES REQUÊTES PRÉPARÉES GARDÉES (`src/db/memoire-requetes.js`) : un même SQL rend la même requête compilée, sans
   qu'un appelant hérite du mode d'un autre ni ne reçoive une requête en pleine lecture. */
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let memoriserRequetes; let PLAFOND; let Database;
before(() => {
  ({ memoriserRequetes, PLAFOND } = require('../src/db/memoire-requetes'));
  Database = require('better-sqlite3');
});

const base = () => {
  const db = memoriserRequetes(new Database(':memory:'));
  db.exec('CREATE TABLE t (a, b)');
  db.prepare('INSERT INTO t VALUES (?, ?)').run(1, 'x');
  db.prepare('INSERT INTO t VALUES (?, ?)').run(2, 'y');
  return db;
};

test('un même SQL rend la même requête compilée', () => {
  const db = base();
  assert.equal(db.prepare('SELECT * FROM t'), db.prepare('SELECT * FROM t'));
  assert.notEqual(db.prepare('SELECT * FROM t'), db.prepare('SELECT a FROM t'));
});

test('les modes d’un appelant ne passent pas au suivant', () => {
  const db = base();
  assert.equal(db.prepare('SELECT a FROM t ORDER BY a').pluck().get(), 1);
  assert.deepEqual(db.prepare('SELECT a FROM t ORDER BY a').get(), { a: 1 });
  assert.deepEqual(db.prepare('SELECT a, b FROM t ORDER BY a').raw().get(), [1, 'x']);
  assert.deepEqual(db.prepare('SELECT a, b FROM t ORDER BY a').get(), { a: 1, b: 'x' });
});

test('une requête en pleine lecture n’est pas resservie', () => {
  const db = base();
  const lus = [];
  for (const l of db.prepare('SELECT a FROM t ORDER BY a').iterate()) {
    lus.push(l.a, db.prepare('SELECT a FROM t ORDER BY a').all().length);   // lèverait « statement is busy » si resservie
  }
  assert.deepEqual(lus, [1, 2, 2, 2]);
});

test('un changement de schéma est vu par la requête gardée', () => {
  const db = base();
  assert.deepEqual(db.prepare('SELECT * FROM t ORDER BY a').get(), { a: 1, b: 'x' });
  db.exec('ALTER TABLE t ADD COLUMN c DEFAULT 3');
  assert.deepEqual(db.prepare('SELECT * FROM t ORDER BY a').get(), { a: 1, b: 'x', c: 3 });
});

test('la mémoire est bornée : les plus anciennes sortent', () => {
  const db = base();
  const premiere = db.prepare('SELECT 0');
  for (let i = 1; i <= PLAFOND; i++) db.prepare(`SELECT ${i}`);
  assert.notEqual(db.prepare('SELECT 0'), premiere, 'la plus ancienne a été recompilée');
  assert.equal(db.prepare(`SELECT ${PLAFOND}`), db.prepare(`SELECT ${PLAFOND}`));
});
