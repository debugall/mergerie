'use strict';
/* « REJETER » UN CONSTAT DE REVIEW, sur toute merge request (table `finding_rejection`, `src/review/rejets.js`).
 *
 * Un faux positif que le contrôle des constats n'a pas réfuté revenait à chaque passe, entrait dans « Corriger » et
 * faisait tourner Converger. Ce qu'on prouve ici, sur de vrais dépôts git et l'agent en dry-run :
 * - la raison est obligatoire (400, et le bouton reste grisé à l'écran) ;
 * - le constat rejeté sort de la passe suivante, sans être compté « résolu », et la version garde sa trace ;
 * - la re-review, « Corriger » et Converger reçoivent la liste avec sa raison ;
 * - la même empreinte dans un autre fichier n'est pas écartée ;
 * - « Annuler » le fait revenir ;
 * - la case « Aussi comme décision du chantier », décochée par défaut, crée la décision seulement cochée ;
 * - le rejet voyage dans le fichier partagé de la MR.
 * `src/` ne se charge qu'après `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs, attendreServeur } = require('./helpers/app');

let chromium = null;
let dispo = false;
try {
  ({ chromium } = require('playwright'));
  dispo = fs.existsSync(chromium.executablePath());
} catch { /* playwright absent */ }

describe('Rejeter un constat de review', () => {
  let app; let repo; let mrId; let rejets;
  const constats = async () => (await app.api('GET', `/api/mrs/${mrId}/findings`)).body;
  /* La review en dry-run, en capturant le prompt envoyé à l'agent de review. */
  const reviewer = async () => {
    const copilot = require('../src/agent/copilot');
    const ancien = copilot.runPrompt;
    let vu = null;
    copilot.runPrompt = async (prompt, cwd, meta, onLog) => {
      if (!vu && meta && meta.kind === 'review') vu = prompt;
      return ancien(prompt, cwd, meta, onLog);
    };
    try {
      await app.api('POST', `/api/mrs/${mrId}/review`);
      await waitForJobs(app.api);
    } finally { copilot.runPrompt = ancien; }
    return vu || '';
  };

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Ajout de b', state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/7', sha: repo.branchSha,
      created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }];
    app.state.changes['grp/app!7'] = [{ new_path: 'src/app.js' }, { new_path: 'db/migration.sql' }];
    await app.configure();
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' });
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body[0].id;
    rejets = require('../src/review/rejets');
    await reviewer();
  });
  after(async () => { if (app) await app.stop(); });

  test('sans raison : refusé', async () => {
    const f = (await constats()).findings[0];
    const r = await app.api('POST', `/api/mrs/${mrId}/findings/reject`, { fingerprint: f.fingerprint, file: f.file, title: f.title, reason: '   ' });
    assert.equal(r.status, 400);
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/findings/reject`, { reason: 'x' })).status, 400, 'sans constat');
    assert.equal((await constats()).rejets.length, 0);
  });

  test('rejeté : absent de la passe suivante, pas compté résolu, et la raison est dans le prompt', async () => {
    const avant = (await constats()).findings;
    assert.equal(avant.length, 2);
    const cible = avant.find((f) => f.file === 'db/migration.sql');
    const r = await app.api('POST', `/api/mrs/${mrId}/findings/reject`, {
      fingerprint: cible.fingerprint, file: cible.file, title: cible.title, reason: 'migration générée, jamais relue à la main',
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.decisions, [], 'hors chantier : aucune décision');
    assert.equal((await constats()).rejets.length, 1);

    const prompt = await reviewer();
    assert.match(prompt, /CONSTATS REJETÉS APRÈS RELECTURE HUMAINE/);
    assert.match(prompt, /migration générée, jamais relue à la main/);

    const apres = await constats();
    assert.ok(!apres.findings.some((f) => f.file === 'db/migration.sql'), 'le constat rejeté ne revient pas');
    assert.ok(apres.findings.some((f) => f.file === 'src/app.js'), 'l’autre reste');
    const v = (await app.api('GET', `/api/mrs/${mrId}/versions`)).body[0];
    assert.equal(v.resolution.resolved, 0, 'écarté n’est pas résolu');
    const ec = v.ecartes_chantier.filter((x) => x.source === 'rejet');
    assert.equal(ec.length, 1);
    assert.equal(ec[0].reason, 'migration générée, jamais relue à la main');
    assert.equal(ec[0].uid, r.body.rejet.uid, 'la trace mène au rejet, pour « Annuler »');
  });

  test('« Corriger » et Converger reçoivent la liste des constats ouverts et celle des rejets', async () => {
    const { body } = await app.api('POST', `/api/mrs/${mrId}/fix-review`);
    await waitForJobs(app.api);
    const task = (await app.api('GET', `/api/tasks/${body.task_id}`)).body.task;
    assert.match(task.prompt, /RAPPORT DE REVUE/);
    assert.match(task.prompt, /migration générée, jamais relue à la main/);
    /* La liste des constats ouverts accompagne le texte du rapport (mesuré par `evals/correction-constats` : un rapport
       à la prose maigre donnait une correction à l'aveugle) — sans le constat rejeté. */
    const ouvert = (await constats()).findings.find((f) => f.file === 'src/app.js');
    const blocOuverts = (p) => p.slice(p.indexOf('CONSTATS OUVERTS DE LA DERNIÈRE REVUE'), p.indexOf('CONSTATS REJETÉS'));
    assert.ok(task.prompt.indexOf('CONSTATS OUVERTS DE LA DERNIÈRE REVUE') !== -1, 'la liste des constats ouverts est dans la consigne');
    assert.ok(blocOuverts(task.prompt).includes(`src/app.js${ouvert.line ? `:${ouvert.line}` : ''} — ${ouvert.title}`), blocOuverts(task.prompt));
    assert.ok(!blocOuverts(task.prompt).includes('db/migration.sql'), 'le constat rejeté n’est pas dans la liste à corriger');
    const mr = app.db.prepare('SELECT m.*, r.project FROM mr m JOIN repo r ON r.id = m.repo_id WHERE m.id = ?').get(mrId);
    const converge = require('../src/review/converge');
    const p = converge.promptCorrection(require('../src/data/config').getConfig(), mr, '# Rapport');
    assert.match(p, /ne les traite pas/);
    assert.match(p, /migration générée, jamais relue à la main/);
    assert.ok(blocOuverts(p).includes(`src/app.js${ouvert.line ? `:${ouvert.line}` : ''} — ${ouvert.title}`), 'Converger aussi');
  });

  test('même empreinte, autre fichier : pas écarté', () => {
    const r = rejets.lister(mrId)[0];
    const ec = rejets.ecartes(mrId, [
      { fingerprint: r.fingerprint, file: r.file, title: 'a' },
      { fingerprint: r.fingerprint, file: 'src/autre.js', title: 'b' },
    ]);
    assert.deepEqual(ec.map((x) => x.file), [r.file]);
  });

  test('le rejet voyage dans le fichier partagé de la MR', () => {
    const registre = require('../src/data/store-registry');
    const e = registre.pour('mr');
    const ctx = require('../src/data/store').contexte();
    const doc = e.toFile(app.db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId), ctx);
    assert.equal(doc.finding_rejections.length, 1);
    assert.equal(doc.finding_rejections[0].reason, 'migration générée, jamais relue à la main');
    const liste = e.listes.find((l) => l.table === 'finding_rejection');
    const ligne = liste.fromItem(doc.finding_rejections[0], ctx, { id: mrId });
    assert.equal(ligne.mr_id, mrId);
    assert.equal(ligne.uid, doc.finding_rejections[0].uid);
    assert.equal(liste.fromItem({ uid: 'x', fingerprint: 'f' }, ctx, { id: mrId }), null, 'sans raison, pas de rejet');
  });

  test('« Annuler » : le constat revient à la passe suivante', async () => {
    const uid = rejets.lister(mrId)[0].uid;
    assert.equal((await app.api('DELETE', `/api/mrs/${mrId}/findings/reject/${uid}`)).status, 200);
    assert.equal((await app.api('DELETE', `/api/mrs/${mrId}/findings/reject/${uid}`)).status, 404);
    const prompt = await reviewer();
    assert.doesNotMatch(prompt, /CONSTATS REJETÉS/);
    assert.ok((await constats()).findings.some((f) => f.file === 'db/migration.sql' && f.status !== 'resolved'));
  });

  test('« Aussi comme décision du chantier » : seulement cochée', async () => {
    const ws = await app.api('POST', '/api/workspaces', { name: 'Rejets', criteria: { branches: [repo.branch] } });
    assert.equal(ws.status, 200, ws.text);
    const f = (await constats()).findings.find((x) => x.file === 'src/app.js');
    const sans = await app.api('POST', `/api/mrs/${mrId}/findings/reject`, { fingerprint: f.fingerprint, file: f.file, title: f.title, reason: 'local' });
    assert.deepEqual(sans.body.decisions, []);
    const avec = await app.api('POST', `/api/mrs/${mrId}/findings/reject`, { fingerprint: f.fingerprint, file: f.file, title: f.title, reason: 'vaut pour le chantier', chantier: true });
    assert.equal(avec.body.decisions.length, 1);
    assert.equal(avec.body.decisions[0].scope_fingerprint, f.fingerprint);
    assert.equal(avec.body.decisions[0].body, 'vaut pour le chantier');
    assert.equal(rejets.lister(mrId).length, 1, 'le même constat rejeté deux fois : un rejet, la dernière raison');
    assert.equal(rejets.lister(mrId)[0].reason, 'vaut pour le chantier');
    await app.api('DELETE', `/api/mrs/${mrId}/findings/reject/${rejets.lister(mrId)[0].uid}`);
  });

  describe('à l’écran', { skip: dispo ? false : 'chromium absent — npx playwright install chromium' }, () => {
    let navigateur; let page;
    before(async () => {
      /* Le chantier créé au test précédent : l'index des chantiers d'une liste est gardé 2 s. Sans cette attente, le
         rapport s'ouvre sur un index d'avant le chantier, et la case « Aussi comme décision du chantier » n'est pas là. */
      await attendreServeur(async () => ((await constats()).chantiers || []).length > 0, 'le chantier de la MR');
      navigateur = await chromium.launch();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
      await page.goto(app.base);
      await page.locator('nav button[data-tab="review"]').click();
      await page.evaluate((id) => navMrReport(id), mrId);
      await page.waitForSelector('#findingsList [data-f-rejet]');
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test('raison obligatoire, case chantier décochée, puis « Rejeté » et « Annuler »', async () => {
      const ligne = page.locator('#findingsList .finding', { hasText: 'src/app.js' }).first();
      await ligne.locator('[data-f-rejet]').click();
      const form = page.locator('.f-rejet-form');
      await form.waitFor();
      assert.equal(await form.locator('[data-f-rejet-envoi]').isDisabled(), true, 'grisé sans raison');
      assert.equal(await form.locator('.f-rejet-chantier').isChecked(), false, 'MR de chantier : case présente, décochée');
      await form.locator('textarea').fill('faux positif, le cache est borné');
      assert.equal(await form.locator('[data-f-rejet-envoi]').isDisabled(), false);
      await form.locator('[data-f-rejet-envoi]').click();
      await page.waitForFunction(() => [...document.querySelectorAll('#findingsList .f-rejete')].length === 1);
      const r = rejets.lister(mrId);
      assert.equal(r.length, 1);
      assert.equal(r[0].reason, 'faux positif, le cache est borné');
      // Pas de décision de chantier : la case était décochée.
      assert.equal(app.db.prepare("SELECT COUNT(*) n FROM workspace_decision WHERE body = 'faux positif, le cache est borné'").get().n, 0);
      await page.locator('#findingsList [data-f-rejet-annuler]').first().click();
      await page.waitForFunction(() => !document.querySelector('#findingsList .f-rejete'));
      assert.equal(rejets.lister(mrId).length, 0);
    });
  });
});
