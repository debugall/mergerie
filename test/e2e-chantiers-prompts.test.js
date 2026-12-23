'use strict';
/* LES DÉCISIONS DE CHANTIER ARRIVENT DANS CHAQUE PROMPT (`workspace.md` § 13) — un test par chemin, de bout en
   bout sur un vrai dépôt git, agent en dry-run : ce qui est vérifié est ce que le job a ENVOYÉ — la ligne
   « N décisions transmises » posée là où le bloc entre dans le prompt (le journal tronque un prompt long, et
   le bloc en est la fin), la passe enregistrée pour le hors-dépôt —, pas le retour d'une fonction isolée. Le chemin de codage est couvert par
   `e2e-chantiers.test.js`. La convergence a longtemps manqué : son correcteur repartait sans les décisions dès
   qu'il ne reprenait pas la session de dev. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

describe('Chantiers — le bloc des décisions, chemin par chemin', () => {
  let app;
  let mrId;
  let ws;
  const DECISION = 'Les montants restent en centimes entiers';
  const journal = async () => ((await app.api('GET', '/api/jobs/current/log')).body.lines || []).map((l) => l.text).join('\n');

  before(async () => {
    app = await startApp();
    // Seuil inatteignable : la convergence fait au moins une passe de correction.
    await app.configure({ review_explain: '0', converge_threshold: '10', converge_max_passes: '1' });
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')), { branch: 'feat/PAY-9-centimes' });
    app.state.mrs['grp/pay'] = [{
      iid: 9, title: 'Montants du panier', state: 'opened',
      source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/pay/-/merge_requests/9',
      sha: repo.branchSha, created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }];
    app.state.changes['grp/pay!9'] = [{ new_path: 'src/app.js' }, { new_path: 'src/total.js' }];
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/pay' });
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === 'grp/pay').id;
    ws = (await app.api('POST', '/api/workspaces', { name: 'Paiement en centimes', criteria: { branches: ['feat/PAY-9'] } })).body;
    await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: DECISION });
  });

  after(async () => { await app.stop(); });

  test('review : le prompt envoyé porte les décisions du chantier de la MR', async () => {
    const r = await app.api('POST', `/api/mrs/${mrId}/review`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitForJobs(app.api);
    assert.match(await journal(), /1 décision de chantier transmise à l’agent \(Paiement en centimes\)/);
  });

  test('convergence : le correcteur reçoit les décisions, même sans session de dev à reprendre', async () => {
    const r = await app.api('POST', `/api/mrs/${mrId}/converge`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitForJobs(app.api, { timeout: 120000 });
    const lignes = (await journal()).split('\n');
    // Après la ligne « correction IA » : ce n'est pas la review de la boucle qui a transmis, c'est le correcteur.
    const i = lignes.findIndex((l) => /^correction IA/.test(l));
    assert.ok(i > 0, 'une passe de correction a tourné');
    assert.ok(lignes.slice(Math.max(0, i - 3), i).some((l) => /décision de chantier transmise/.test(l)),
      `le correcteur a reçu le bloc :\n${lignes.slice(Math.max(0, i - 5), i + 2).join('\n')}`);
    // Le constructeur partagé par les deux chemins de correction (session commune ou non).
    const converge = require('../src/review/converge');
    const mr = app.db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
    assert.match(converge.promptCorrection({}, mr, 'rapport'), new RegExp(DECISION));
  });

  test('hors dépôt : la passe enregistrée porte les décisions du chantier choisi dans la modale', async () => {
    const dossier = fs.mkdtempSync(path.join(app.dataDir, 'dossier-'));
    const { body: lt } = await app.api('POST', '/api/local-tasks', { prompt: 'Rédige la note de version', dirs: [dossier], workspace_uid: ws.uid });
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const passes = app.db.prepare("SELECT prompt FROM agent_pass WHERE scope = 'local' AND task_id = ?").all(lt.id);
    assert.ok(passes.length, 'au moins une passe enregistrée');
    assert.ok(passes.every((p) => p.prompt.includes(DECISION)), 'chaque passe a reçu la décision');
  });
});
