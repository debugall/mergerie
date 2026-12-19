'use strict';
/* CE QUI M'ATTEND — une liste (`jobs/attentes.js`), quatre affichages.
 *
 * Une session arrêtée sur une question et une exploration dont le plan attend : elles apparaissent, avec le MÊME
 * compte, dans la pastille orange de Dev IA, la colonne « À toi » de Supervision, le brief (« Ce qui t'attend ») et
 * le Live (« T'attend ») ; une session en erreur ancienne n'y est nulle part, une question ancienne partout.
 * Répondre à la question la retire des quatre — et ce qui reste est compté pareil partout. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Ce qui m’attend : une liste, quatre écrans', () => {
  let app; let repoId; let code; let cible; let explo; let vieille;

  /* Les quatre lectures, par l'API : la pastille (`/api/status`), Supervision (`/api/cockpit`, colonne « à toi » sans
     les lancements de pipeline, ajoutés par l'écran — il n'y en a pas ici), le brief et le Live. */
  const comptes = async () => {
    const [s, c, b, l] = await Promise.all(['/api/status', '/api/cockpit', '/api/brief', '/api/live'].map((u) => app.api('GET', u)));
    return { pastille: s.body.tasksAToi, supervision: c.body.a_toi.length, brief: b.body.attentes_total, live: l.body.attentes.total, c: c.body, b: b.body, l: l.body };
  };
  const ilYa = (jours) => new Date(Date.now() - jours * 86400000).toISOString();

  before(async () => {
    app = await startApp();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'att-')));
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/attentes' })).body.id;
    // Une session de codage arrêtée sur une question, il y a dix jours : une question attend quel que soit son âge.
    code = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Taux de TVA', label: 'TVA réduite', targets: [{ repo_id: repoId, branch: 'ai/tva' }] })).body;
    cible = code.targets[0].id;
    app.db.prepare("UPDATE task SET status = 'needs_input', updated_at = ? WHERE id = ?").run(ilYa(10), code.id);
    app.db.prepare("UPDATE task_target SET status = 'needs_input', questions_json = ? WHERE id = ?")
      .run(JSON.stringify([{ id: 'q1', question: 'Quel taux pour la restauration ?' }]), cible);
    // Une exploration dont le plan attend l'approbation.
    explo = (await app.api('POST', '/api/tasks', { kind: 'explore', prompt: 'Où vit la TVA ?', label: 'Carte TVA', targets: [{ repo_id: repoId }] })).body;
    app.db.prepare("UPDATE task SET status = 'planned', updated_at = ? WHERE id = ?").run(ilYa(0), explo.id);
    // Une session en erreur d'il y a dix jours : de l'histoire, elle n'attend plus personne.
    vieille = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Vieux', label: 'Vieille erreur', targets: [{ repo_id: repoId, branch: 'ai/vieux' }] })).body;
    app.db.prepare("UPDATE task SET status = 'error', last_error = 'boum', updated_at = ? WHERE id = ?").run(ilYa(10), vieille.id);
  });
  after(async () => { if (app) await app.stop(); });

  test('les quatre lectures comptent la même chose, la plus urgente en tête du brief', async () => {
    const k = await comptes();
    assert.deepEqual([k.pastille, k.supervision, k.brief, k.live], [2, 2, 2, 2]);
    assert.deepEqual(k.c.a_toi.map((l) => `${l.kind || 'code'}:${l.task_id}:${l.quoi}`).sort(),
      [`code:${code.id}:question`, `explore:${explo.id}:plan`].sort());
    assert.ok(!k.c.a_toi.some((l) => l.task_id === vieille.id), 'une erreur de dix jours n’attend plus');
    assert.deepEqual(k.b.sessions.map((s) => `${s.kind}:${s.task_id}:${s.genre}`), [`code:${code.id}:question`, `explore:${explo.id}:plan`],
      'même urgence : la plus ancienne d’abord');
    assert.equal(k.b.sessions[0].lien, `#/sessions/code/${code.id}`);
    assert.deepEqual(k.l.attentes.items.map((x) => Object.keys(x).sort().join(',')), ['depuis,genre,id,source', 'depuis,genre,id,source'],
      'le Live ne reçoit ni titre ni détail');
  });

  test('répondre à la question la retire des quatre ; ce qui reste est compté pareil partout', async () => {
    const r = await app.api('POST', `/api/tasks/${code.id}/targets/${cible}/answer`, { answers: { q1: '10 %' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const question = (k) => k.c.a_toi.some((l) => l.task_id === code.id && l.quoi === 'question')
      || k.b.sessions.some((s) => s.task_id === code.id && s.genre === 'question');
    let k;
    await attendreServeur(async () => {
      k = await comptes();
      return !question(k) && new Set([k.pastille, k.supervision, k.brief, k.live]).size === 1;
    }, 'la question partie, les quatre comptes égaux', 90000);
    assert.ok(k.c.a_toi.some((l) => l.task_id === explo.id && l.quoi === 'plan'), 'le plan attend toujours');
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur; let page; const erreurs = [];
    before(async () => {
      // Une nouvelle question, pour voir les quatre écrans la montrer — une fois la reprise d'avant terminée, qui
      // réécrirait sinon l'état de la session derrière nous.
      await waitForJobs(app.api);
      app.db.prepare("UPDATE task SET status = 'needs_input', updated_at = ? WHERE id = ?").run(ilYa(1), code.id);
      app.db.prepare("UPDATE task_target SET status = 'needs_input', questions_json = ? WHERE id = ?")
        .run(JSON.stringify([{ id: 'q2', question: 'Et pour la livraison ?' }]), cible);
      await attendreServeur(async () => (await comptes()).c.a_toi.some((l) => l.task_id === code.id && l.quoi === 'question'), 'la question de retour');
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test('la pastille, Supervision, le brief et le Live montrent les mêmes deux attentes', async () => {
      await page.waitForFunction(() => document.querySelector('#navATOiTask').textContent.trim() === '2' && !document.querySelector('#navATOiTask').hidden);

      await page.locator('nav button[data-tab="task"]').click();
      await page.locator('#tab-task .subnav [data-vue="cockpit"]').click();
      const aToi = page.locator('#cockpitBox [data-cockpit-sec="a_toi"]');
      await aToi.locator(`[data-cockpit-task="${code.id}"].is-question`).waitFor();
      await aToi.locator(`[data-cockpit-explore="${explo.id}"].is-plan`).waitFor();
      assert.equal((await aToi.locator('h3 .seg-count').textContent()).trim(), '2');

      await page.locator('nav button[data-tab="notes"]').click();
      await page.waitForSelector('#tab-notes.active');
      await page.locator('#tab-notes .subnav button[data-nsub="today"]').click();
      await page.waitForFunction((id) => !!document.querySelector(`#briefBox [data-brief-session="${id}"][data-brief-kind="code"]`), code.id);
      assert.ok(await page.locator(`#briefBox [data-brief-session="${explo.id}"][data-brief-kind="explore"]`).count(), 'l’exploration aussi');

      await page.goto(`${app.base}/#/live`);
      await page.waitForSelector(`#liveAttentes [data-attente="code:${code.id}"]`);
      assert.match(await page.locator('#liveAttentes .live-at-total').textContent(), /2/);
      assert.equal(await page.locator(`#liveAttentes [data-attente="explore:${explo.id}"]`).count(), 1);
      assert.doesNotMatch(await page.locator('#liveAttentes').textContent(), /TVA/, 'aucun libellé de session sur le Live');
      assert.deepEqual(erreurs, []);
    });
  });
});
