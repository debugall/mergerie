'use strict';
/* PLUSIEURS VÉRIFICATEURS SUR UNE MÊME MERGE REQUEST — un rouge frais bloque, quel que soit l'ordre des runs.
 *
 * L'en-tête de décision ne lisait que la dernière vérification terminée de la MR, tous vérificateurs confondus :
 * A rouge, puis B vert sur le même commit, et la MR se disait « prête ». Ici, deux MR sur le même SHA de tête, les
 * deux ordres (A puis B, B puis A) : « bloquée » au nom de A, et la pastille montre le rouge de A, pas le vert de B.
 * Puis ce qui ne doit rien changer : 400 vérifications plus récentes d'autres MR (plus de fenêtre des 300 dernières),
 * et A supprimé après son rouge (son nom archivé l'identifie encore). La liste, son filtre, le brief, le résumé au
 * survol et le détail disent la même chose. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

const IIDS = [31, 32, 33];

describe('Plusieurs vérificateurs sur une merge request', () => {
  let app; let repoId; let A; let B; let repo;
  const id = {};
  const ids = {};

  const detail = async (iid) => (await app.api('GET', `/api/mrs/${id[iid]}`)).body;
  const verif = (iid, verifier, verdict) => app.db.prepare(`INSERT INTO verification
    (verifier_id, verifier_name, status, verdict, targets_json, imputable_json, finished_at, created_at) VALUES (?, ?, 'done', ?, ?, ?, ?, ?)`)
    .run(verifier.id, verifier.name, verdict, JSON.stringify([{ mr_id: id[iid], repo_id: repoId, head_sha: repo.branchSha }]),
      verdict === 'verified_fail' ? JSON.stringify([{ test: 'panier › total' }]) : null, new Date().toISOString(), new Date().toISOString()).lastInsertRowid;

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    app.state.mrs['grp/app'] = IIDS.map((iid) => ({
      iid, title: `Changement ${iid}`, state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: `https://gitlab.test/grp/app/-/merge_requests/${iid}`,
      sha: repo.branchSha, created_at: `2026-02-${iid - 10}T10:00:00.000Z`, author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }));
    for (const iid of IIDS) app.state.changes[`grp/app!${iid}`] = [{ new_path: 'src/app.js' }];
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;
    A = (await app.api('POST', '/api/verifiers', { name: 'A lent', kind: 'commands', commands: ['true'], repos: [{ repo_id: repoId, mode: 'worktree' }] })).body;
    B = (await app.api('POST', '/api/verifiers', { name: 'B rapide', kind: 'commands', commands: ['true'], repos: [{ repo_id: repoId, mode: 'worktree' }] })).body;
    await app.api('POST', '/api/discover');
    for (const m of (await app.api('GET', '/api/mrs')).body) id[m.iid] = m.id;
    await app.api('POST', '/api/jobs/review');
    await waitForJobs(app.api);
    // Notées 9/10, constats ramenés à « mineur » : seule la vérification décide.
    for (const iid of IIDS) {
      fs.writeFileSync(app.db.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(id[iid]).md_path,
        `# Revue de !${iid}\n\nDu texte.\n\n## Note globale\n\n**9/10**\n`, 'utf8');
      app.db.prepare("UPDATE finding SET severity = 'minor' WHERE mr_id = ?").run(id[iid]);
    }
    // !31 : A rouge PUIS B vert. !32 : B vert PUIS A rouge. !33 : A vert, B vert.
    ids.a31 = verif(31, A, 'verified_fail'); ids.b31 = verif(31, B, 'verified_pass');
    ids.b32 = verif(32, B, 'verified_pass'); ids.a32 = verif(32, A, 'verified_fail');
    verif(33, A, 'verified_pass'); verif(33, B, 'verified_pass');
  });

  after(async () => { if (app) await app.stop(); });

  async function bloqueeParA(iid, idA) {
    const d = await detail(iid);
    assert.equal(d.decision.verdict, 'blocked', JSON.stringify(d.decision));
    assert.deepEqual(d.decision.blockers.map((x) => [x.code, x.verifier, x.verification]), [['verifier-red', 'A lent', idA]]);
    // La pastille du détail : le rouge de A (le plus grave), pas le vert de B (le plus récent pour !31).
    assert.equal(d.verification.id, idA);
    assert.equal((await app.api('GET', `/api/mrs/${id[iid]}/resume`)).body.verdict, 'verified_fail');
  }

  test('A rouge puis B vert, et B vert puis A rouge, sur le même commit : bloquée au nom de A', async () => {
    await bloqueeParA(31, ids.a31);
    await bloqueeParA(32, ids.a32);
    assert.equal((await detail(33)).decision.verdict, 'ready');
  });

  test('la liste, sa pastille, son filtre et le brief disent la même chose que l’en-tête', async () => {
    const liste = (await app.api('GET', '/api/mrs')).body;
    const parIid = Object.fromEntries(liste.map((m) => [m.iid, m]));
    assert.deepEqual(IIDS.map((i) => parIid[i].decision.verdict), ['blocked', 'blocked', 'ready']);
    assert.equal(parIid[31].verification.id, ids.a31);
    assert.equal(parIid[31].verification.verdict, 'verified_fail');
    const pretes = liste.filter((m) => m.decision && m.decision.verdict === 'ready').length;
    assert.equal(pretes, 1);
    assert.equal((await app.api('GET', '/api/brief')).body.ready_to_merge, pretes);
  });

  test('400 vérifications plus récentes d’autres MR ne changent pas le verdict', async () => {
    const ins = app.db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, created_at)
      VALUES (?, ?, 'done', 'verified_pass', ?, ?)`);
    const autre = JSON.stringify([{ repo_id: repoId, mr_id: id[33] + 1000, head_sha: 'f'.repeat(40) }]);
    for (let i = 0; i < 400; i += 1) ins.run(B.id, B.name, autre, new Date().toISOString());
    await bloqueeParA(31, ids.a31);
    assert.equal((await detail(33)).decision.verdict, 'ready');
    assert.equal((await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 31).decision.verdict, 'blocked');
  });

  test('A supprimé après son rouge : son rouge frais bloque encore, sous son nom', async () => {
    assert.equal((await app.api('DELETE', `/api/verifiers/${A.id}`)).status, 200);
    assert.equal(app.db.prepare('SELECT verifier_id FROM verification WHERE id = ?').get(ids.a31).verifier_id, null);
    await bloqueeParA(31, ids.a31);
    await bloqueeParA(32, ids.a32);
  });
});
