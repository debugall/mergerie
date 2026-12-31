'use strict';
/* L'ÉPREUVE DU VÉRIFICATEUR, À L'ÉCRAN : le bouton du menu du rapport n'existe que quand l'épreuve est possible ; la
 * modale de lancement dit le vérificateur et la durée, et « Lancer » part vraiment (POST, puis le détail) ; l'en-tête
 * « Décision » porte « n cassures détectées sur m » comme une information, sans changer son verdict, et mène au détail ;
 * « Écarter » demande une raison et change le chiffre. Le déroulé lui-même est prouvé dans `e2e-epreuve.test.js`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Épreuve du vérificateur — l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repoId; let mrId; let verifierId; let sha;
  const erreurs = [];

  async function ouvrirRapport() {
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('[data-seg="reviewed"]').click();
    await page.locator(`#reportList .card[data-id="${mrId}"] .title`).click();
    await page.waitForFunction((i) => {
      const actif = document.querySelector('#reportList .card.active');
      return actif && Number(actif.dataset.id) === i && document.querySelector('#reportDecision');
    }, mrId);
  }

  before(async () => {
    app = await startApp();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    sha = repo.branchSha;
    app.state.mrs['grp/app'] = [{
      iid: 41, title: 'Remise sur quantité', state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/41', sha, created_at: '2026-03-01T10:00:00.000Z', author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: sha },
    }];
    app.state.changes['grp/app!41'] = [{ new_path: 'src/app.js' }];
    await app.configure({ probe_enabled: '1' });
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;
    verifierId = (await app.api('POST', '/api/verifiers', {
      name: 'tests unitaires', kind: 'commands', commands: ['true'], run_base: false, repos: [{ repo_id: repoId, mode: 'worktree' }],
    })).body.id;
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 41).id;
    await app.api('POST', '/api/jobs/review');
    await waitForJobs(app.api);
    // Une vérification verte qui nomme ses tests, sur le commit courant : l'épreuve devient possible.
    const now = new Date().toISOString();
    app.db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, head_run_json, finished_at, created_at)
      VALUES (?, 'tests unitaires', 'done', 'verified_pass', ?, ?, ?, ?)`).run(verifierId,
      JSON.stringify([{ mr_id: mrId, repo_id: repoId, head_sha: sha, mode: 'worktree' }]),
      JSON.stringify({ version: 1, status: 'pass', failed: [], duration_ms: 90000, detail_source: 'tap' }), now, now);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.probe.ok, true);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await ouvrirRapport();
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    try { await waitForJobs(app.api); } catch { /* on coupe quand même */ }
    if (app) await app.stop();
  });

  test('le bouton du menu ouvre la modale : vérificateur, durée estimée ; « Lancer » part et montre le détail', async () => {
    await page.locator('#aMore').click();
    await page.locator('#aProbe').click();
    await page.waitForSelector('#probeModal:not([hidden]) #probeEstimate');
    assert.match(await page.locator('#probeBody').innerText(), /tests unitaires/);
    // 90 s par run × (4 cassures + témoin) ≈ 8 min, plafond 10 min.
    assert.match(await page.locator('#probeEstimate').innerText(), /4 cassures — environ 8 min, au plus 10 min/);
    await page.locator('#probeGo').click();
    await page.waitForFunction(() => document.querySelector('#probeTitle').textContent.includes('Épreuve du vérificateur')
      && document.querySelector('#probeGo').hidden);
    await attendreServeur(() => {
      const p = app.db.prepare('SELECT status FROM verifier_probe WHERE mr_id = ? ORDER BY id DESC LIMIT 1').get(mrId);
      return p && !['queued', 'running'].includes(p.status);
    }, 'l’épreuve lancée depuis l’écran se termine', 90000);
    assert.equal(app.db.prepare('SELECT verifier_id FROM verifier_probe WHERE mr_id = ?').get(mrId).verifier_id, verifierId);
    await page.locator('#probeCancel').click();
    assert.equal(await page.locator('#probeModal').isHidden(), true);
  });

  test('la décision porte « 2 cassures détectées sur 3 » sans changer de verdict, et mène au détail ; « Écarter » change le chiffre', async () => {
    const verdictAvant = (await app.api('GET', `/api/mrs/${mrId}`)).body.decision.verdict;
    const d = app.db;
    const now = new Date().toISOString();
    const probeId = d.prepare(`INSERT INTO verifier_probe (mr_id, repo_id, verifier_id, verifier_name, head_sha, mode, status, detected, undetected, created_at, finished_at)
      VALUES (?, ?, ?, 'tests unitaires', ?, 'worktree', 'done', 2, 1, ?, ?)`).run(mrId, repoId, verifierId, sha, now, now).lastInsertRowid;
    const ins = d.prepare(`INSERT INTO verifier_probe_item (probe_id, position, file, line, before, after, rule, line_key, outcome, failed_tests_json)
      VALUES (?, ?, 'src/app.js', ?, ?, ?, 'règle', ?, ?, ?)`);
    ins.run(probeId, 1, 1, 'const a = 1;', 'const a = 0;', 'k1', 'detected', JSON.stringify(['a vaut 1']));
    ins.run(probeId, 2, 2, 'const b = 2;', 'const b = 3;', 'k2', 'detected', JSON.stringify(['b vaut 2']));
    ins.run(probeId, 3, 3, 'module.exports = { a, b };', 'module.exports = { a };', 'k3', 'undetected', '[]');

    await page.reload();
    await ouvrirRapport();
    const item = page.locator('#reportDecision [data-decision-code="probe"]');
    await item.waitFor();
    assert.equal(await item.innerText(), 'épreuve du vérificateur « tests unitaires » : 2 cassures détectées sur 3');
    assert.equal(await page.locator('#reportDecision').getAttribute('data-verdict'), verdictAvant);
    assert.equal(await page.locator('#reportDecision [data-decision-ligne="blockers"] [data-decision-code="probe"]').count(), 0);

    await item.click();
    await page.waitForSelector('#probeModal:not([hidden]) [data-probe-score]');
    assert.equal(await page.locator('[data-probe-score]').innerText(), '2 cassures détectées sur 3');
    assert.equal(await page.locator('#probeModal [data-probe-item]').count(), 3);
    assert.match(await page.locator('#probeModal .verify-probe-detected').first().innerText(), /a vaut 1/);

    // Écarter : une raison est demandée ; vide, rien ne part.
    await page.locator('#probeModal [data-probe-dismiss]').click();
    await page.locator('#probeModal [data-probe-dismiss-go]').click();
    await page.waitForSelector('.toast', { state: 'attached' });
    assert.equal(d.prepare('SELECT COUNT(*) c FROM verifier_probe_dismissal').get().c, 0);
    await page.locator('#probeModal .verify-probe-reason').fill('export réservé aux tests d’intégration');
    await page.locator('#probeModal [data-probe-dismiss-go]').click();
    await attendreServeur(() => d.prepare('SELECT COUNT(*) c FROM verifier_probe_dismissal').get().c === 1, 'l’écart est enregistré');
    await page.waitForFunction(() => (document.querySelector('[data-probe-score]') || {}).textContent === '2 cassures détectées sur 2');
    assert.match(await page.locator('#probeModal .verify-probe-ecarte').innerText(), /export réservé aux tests d’intégration/);

    // Annuler l'écart rétablit le chiffre.
    await page.locator('#probeModal [data-probe-undismiss]').click();
    await page.waitForFunction(() => (document.querySelector('[data-probe-score]') || {}).textContent === '2 cassures détectées sur 3');
    assert.equal(d.prepare('SELECT COUNT(*) c FROM verifier_probe_dismissal').get().c, 0);
    await page.locator('#probeCancel').click();
    assert.deepEqual(erreurs, []);
  });
});
