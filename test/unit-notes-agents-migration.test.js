'use strict';
/* LES PAGES D'AGENTS D'AVANT L'ONGLET « Pages des agents » : la migration les reconnaît sur une base qui n'a pas encore
   la colonne, une seule fois, et laisse les autres où elles sont. Des processus à part : la base se charge une fois. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RACINE = path.join(__dirname, '..');

test('les pages déjà écrites par des agents sont reconnues, les autres restent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-agents-'));
  const jouer = (code) => execFileSync(process.execPath, ['-e', code], { cwd: RACINE, env: { ...process.env, MERGERIE_DATA_DIR: dir }, encoding: 'utf8' });
  const lire = () => JSON.parse(jouer("const db=require('./src/db');console.log('@@'+JSON.stringify(db.prepare('SELECT id FROM note_page WHERE by_agent = 1 ORDER BY id').all().map((r)=>r.id)))").split('@@')[1]);
  try {
    jouer(`const db = require('./src/db'); const n = '2026-01-01';
      db.exec('ALTER TABLE note_page DROP COLUMN by_agent');
      const p = db.prepare('INSERT INTO note_page (id, title, content, parent_id, agent_key, slug, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)');
      const page = (id, titre, texte = '', parent = null, cle = null) => p.run(id, titre, texte, parent, cle, 'p' + id, n, n);
      page(1, 'Racine d’un agent disparu'); page(2, 'Sous-page', '', 1, 'souspage');
      page(3, 'Renommée', "> Écrit par l'agent « Parti », le 1/1/2026. Cette page est réécrite à chaque run.");
      page(4, 'Renamed', '> Written by agent “Gone” on 1/1/2026. This page is rewritten on every run.');
      page(5, 'Sortie'); page(6, 'Dom — connaissance');
      page(7, 'À moi', "On cite : > Écrit par l'agent « X »"); page(8, 'Détail à moi', '', 7);
      db.prepare("INSERT INTO agent (name, output_kind, output_ref, slug, created_at, updated_at) VALUES ('Dom', 'note_page', '5', 'dom', ?, ?)").run(n, n);`);
    assert.deepEqual(lire(), [1, 2, 3, 4, 5, 6]);
    // Une seule fois : une origine retirée ensuite n'est pas reposée au démarrage suivant.
    jouer("require('./src/db').exec('UPDATE note_page SET by_agent = 0 WHERE id = 3')");
    assert.deepEqual(lire(), [1, 2, 4, 5, 6]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
