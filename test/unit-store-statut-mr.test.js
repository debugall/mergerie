'use strict';
/* LA DÉCISION LA PLUS RÉCENTE GAGNE, PAS LE FICHIER LE PLUS RÉCEMMENT ÉCRIT.
 *
 * Le poste d'un collègue réécrit le fichier d'une merge request pour des raisons sans décision
 * (titre, auteur relus chez la forge) avec SON statut, encore « à traiter ». Quand les deux
 * postes avaient touché le fichier, la version distante gagnait en bloc et une MR reviewée ici
 * retournait dans « À traiter ». Le statut voyage désormais avec l'instant de sa décision
 * (`status_at`) : un statut moins récent, ou jamais décidé, n'écrase pas le nôtre ; une décision
 * plus récente venue d'ailleurs passe, comme avant.
 *
 * « TRAITÉE » EST PERSONNEL : la marquer ne la fait pas disparaître de la file des autres. Le fichier ne porte jamais
 * `done` (il porte « reviewée » ou « à traiter »), un `done` qui arrive d'un poste d'avant ce choix ne la fait pas
 * passer en traitée ici, et une merge request traitée ici le reste quoi qu'il arrive d'ailleurs.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'statut-mr-'));

const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');

describe('Synchro : le statut d’une merge request reviewée survit au fichier d’un collègue', () => {
  let db; let store; let SHARED_DIR; let repoId; let mrId;
  const REL = 'mrs/gitlab/eq/api/218.json';
  const lire = () => JSON.parse(fs.readFileSync(path.join(SHARED_DIR, REL), 'utf8'));
  const ecrire = (obj) => fs.writeFileSync(path.join(SHARED_DIR, REL), `${JSON.stringify(obj, null, 2)}\n`);
  const statut = () => db.prepare('SELECT status, status_at, reviewed_sha FROM mr WHERE id = ?').get(mrId);

  before(() => {
    db = require('../src/db');
    store = require('../src/data/store');
    ({ SHARED_DIR } = require('../src/core/paths'));
    fs.mkdirSync(SHARED_DIR, { recursive: true });
    repoId = db.prepare("INSERT INTO repo (forge, project, url) VALUES ('gitlab', 'eq/api', 'https://gitlab.test/eq/api.git')").run().lastInsertRowid;
    mrId = db.prepare(`INSERT INTO mr (repo_id, iid, title, status, status_at, reviewed_sha, updated_at)
      VALUES (?, 218, 'Paiement 3×', 'reviewed', '2026-09-30T10:00:00.000Z', 'abc123', '2026-09-30T10:00:00.000Z')`).run(repoId).lastInsertRowid;
    store.rafraichir('mr', mrId);
  });

  test('la décision part datée dans le fichier', () => {
    const doc = lire();
    assert.equal(doc.status, 'reviewed');
    assert.equal(doc.status_at, '2026-09-30T10:00:00.000Z');
  });

  test('un fichier « à traiter » sans date de décision ne rétrograde pas la review', () => {
    ecrire({ ...lire(), status: 'to_review', status_at: null, reviewed_sha: null, title: 'Paiement 3× (titre relu)' });
    store.hydraterFichiers([REL]);
    const s = statut();
    assert.equal(s.status, 'reviewed');
    assert.equal(s.reviewed_sha, 'abc123', 'le SHA reviewé reste avec le statut');
    assert.equal(s.status_at, '2026-09-30T10:00:00.000Z');
    assert.equal(db.prepare('SELECT title FROM mr WHERE id = ?').get(mrId).title, 'Paiement 3× (titre relu)',
      'le reste du fichier passe : seule la décision est arbitrée');
  });

  test('une décision plus ancienne venue d’ailleurs ne l’emporte pas non plus', () => {
    ecrire({ ...lire(), status: 'to_review', status_at: '2026-09-29T08:00:00.000Z', reviewed_sha: null });
    store.hydraterFichiers([REL]);
    assert.equal(statut().status, 'reviewed');
  });

  test('…et la ligne locale repart avec sa décision : l’autre poste s’alignera', () => {
    store.ecouler();
    const doc = lire();
    assert.equal(doc.status, 'reviewed');
    assert.equal(doc.status_at, '2026-09-30T10:00:00.000Z');
  });

  test('une décision plus récente venue d’ailleurs passe, comme avant', () => {
    // « À relire » : un collègue a supprimé la review, plus tard.
    ecrire({ ...lire(), status: 'to_review', status_at: '2026-09-30T12:00:00.000Z', reviewed_sha: null });
    store.hydraterFichiers([REL]);
    const s = statut();
    assert.equal(s.status, 'to_review');
    assert.equal(s.status_at, '2026-09-30T12:00:00.000Z');
    // Remise en l'état pour la suite : reviewée.
    db.prepare("UPDATE mr SET status = 'reviewed', reviewed_sha = 'abc123', status_at = '2026-09-30T12:30:00.000Z' WHERE id = ?").run(mrId);
    store.rafraichir('mr', mrId);
  });

  test('« traitée » ne part pas : le fichier porte l’état d’équipe qu’elle recouvre', () => {
    db.prepare("UPDATE mr SET status = 'done' WHERE id = ?").run(mrId);
    store.rafraichir('mr', mrId);
    assert.equal(lire().status, 'reviewed', 'traitée ici, reviewée pour l’équipe');
    const sans = db.prepare(`INSERT INTO mr (repo_id, iid, title, status, updated_at) VALUES (?, 220, 'Sans review', 'done', ?)`)
      .run(repoId, new Date().toISOString()).lastInsertRowid;
    store.rafraichir('mr', sans);
    assert.equal(JSON.parse(fs.readFileSync(path.join(SHARED_DIR, 'mrs/gitlab/eq/api/220.json'), 'utf8')).status, 'to_review',
      'traitée sans review : à traiter pour l’équipe');
  });

  test('traitée ici, elle le reste quoi qu’il arrive d’ailleurs — le reste du fichier passe', () => {
    ecrire({ ...lire(), status: 'to_review', status_at: '2026-10-01T09:00:00.000Z', reviewed_sha: 'neuf789', title: 'Paiement 3× v2' });
    store.hydraterFichiers([REL]);
    const s = statut();
    assert.equal(s.status, 'done', 'une décision d’équipe plus récente ne la sort pas de mes traitées');
    assert.equal(s.reviewed_sha, 'neuf789');
    assert.equal(db.prepare('SELECT title FROM mr WHERE id = ?').get(mrId).title, 'Paiement 3× v2');
  });

  test('un « traitée » venu d’un poste d’avant ce choix ne la rend pas traitée ici', () => {
    const autre = db.prepare(`INSERT INTO mr (repo_id, iid, title, status, updated_at) VALUES (?, 221, 'Chez un collègue', 'to_review', ?)`)
      .run(repoId, new Date().toISOString()).lastInsertRowid;
    store.rafraichir('mr', autre);
    const rel = 'mrs/gitlab/eq/api/221.json';
    const doc = JSON.parse(fs.readFileSync(path.join(SHARED_DIR, rel), 'utf8'));
    fs.writeFileSync(path.join(SHARED_DIR, rel), `${JSON.stringify({ ...doc, status: 'done', status_at: '2026-10-02T09:00:00.000Z', reviewed_sha: 'aaa111' })}\n`);
    store.hydraterFichiers([rel]);
    assert.equal(db.prepare('SELECT status FROM mr WHERE id = ?').get(autre).status, 'reviewed', 'sa review arrive, pas sa décision');
  });

  test('un poste qui n’a jamais décidé prend la décision qui arrive', () => {
    const autre = db.prepare(`INSERT INTO mr (repo_id, iid, title, status, updated_at) VALUES (?, 219, 'Autre', 'to_review', ?)`)
      .run(repoId, new Date().toISOString()).lastInsertRowid;
    store.rafraichir('mr', autre);
    const rel = 'mrs/gitlab/eq/api/219.json';
    const doc = JSON.parse(fs.readFileSync(path.join(SHARED_DIR, rel), 'utf8'));
    fs.writeFileSync(path.join(SHARED_DIR, rel), `${JSON.stringify({ ...doc, status: 'reviewed', status_at: '2026-09-30T09:00:00.000Z', reviewed_sha: 'def456' })}\n`);
    store.hydraterFichiers([rel]);
    const s = db.prepare('SELECT status, reviewed_sha FROM mr WHERE id = ?').get(autre);
    assert.equal(s.status, 'reviewed');
    assert.equal(s.reviewed_sha, 'def456');
  });
});
