'use strict';
/* LA CHAÎNE DE VALIDATION D'UNE SESSION COMPTE DANS LA DÉCISION DE SA MERGE REQUEST.
 *
 * La chaîne tourne à la fin de la session, d'ordinaire AVANT que la MR soit ouverte : ses vérifications ne portent pas
 * de `mr_id`. Une vérification dont une cible est la branche source de la MR, au commit courant de la MR, compte
 * pourtant pour elle (`verify/verifs-mr`) — elle a vu exactement son code. Ici : une session sur A, une chaîne de deux
 * vérificateurs verts, puis la MR de sa branche ouverte au commit poussé. L'en-tête ne dit plus « aucune
 * vérification », la pastille montre un côté BRANCHE (jamais la base), et un commit de plus sur la MR la fait cesser
 * de compter. Agent en dry-run, git réel. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur } = require('./helpers/app');

describe('Chaîne de validation : ses vérifications entrent dans la décision de la MR', () => {
  let app; let a; let aId; let task; let mrId; let cible;

  before(async () => {
    app = await startApp();
    await app.configure();
    a = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'a-')));
    aId = (await app.api('POST', '/api/repos', { url: a.url, project: 'grp/a' })).body.id;
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'chaine-decision-'));
    fs.writeFileSync(path.join(bin, 'v.sh'), '#!/bin/sh\necho "ok 1 - tout va bien"\nexit 0\n', { mode: 0o755 });
    const ids = [];
    for (const name of ['unitaires', 'intégration']) {
      ids.push((await app.api('POST', '/api/verifiers', {
        name, kind: 'commands', commands: [path.join(bin, 'v.sh')], timeout_s: 60, run_base: 0, repos: [{ repo_id: aId, mode: 'worktree' }],
      })).body.id);
    }
    const t = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'chaîne puis MR', auto_push: true, verify_chain: ids, targets: [{ repo_id: aId, branch: 'ai/chaine-decision' }],
    });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    task = t.body.id;
    await app.api('POST', `/api/tasks/${task}/run`);
    await attendreServeur(async () => ['passed', 'validated'].includes(((await app.api('GET', `/api/tasks/${task}/chaine`)).body || {}).status),
      'la chaîne va au vert', 90000);
    await attendreServeur(async () => {
      const { body } = await app.api('GET', '/api/status');
      return !body.running && !body.queued;
    }, 'la file est vide', 60000);
    cible = app.db.prepare('SELECT * FROM task_target WHERE task_id = ?').get(task);
    assert.ok(cible.commit_sha, 'la session a poussé un commit');
    // La MR s'ouvre APRÈS la chaîne, sur la branche de la session, au commit poussé.
    app.state.mrs['grp/a'] = [{
      iid: 5, title: 'Chaîne puis MR', state: 'opened', source_branch: cible.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/a/-/merge_requests/5', sha: cible.commit_sha, created_at: new Date().toISOString(), author: { name: 'Alice' },
    }];
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 5).id;
  });
  after(async () => { if (app) await app.stop(); });

  test('les vérifications de la chaîne ne portaient pas la MR : elle n’existait pas encore', () => {
    const verifs = app.db.prepare('SELECT v.targets_json FROM verification v JOIN verif_chaine c ON c.id = v.chaine_id WHERE c.task_id = ?').all(task);
    assert.ok(verifs.length >= 2, 'deux vérificateurs, au moins leur côté branche');
    assert.ok(verifs.every((v) => JSON.parse(v.targets_json).every((c) => !c.mr_id)));
  });

  test('l’en-tête les compte, et la pastille montre un côté branche, jamais la base', async () => {
    const d = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    const tous = [...d.decision.blockers, ...d.decision.unknowns];
    assert.ok(!tous.some((x) => ['no-verification', 'no-verifier', 'verification-stale', 'verify-error'].includes(x.code)), JSON.stringify(d.decision));
    assert.ok(d.verification, 'une pastille');
    const v = app.db.prepare('SELECT targets_json, chaine_id FROM verification WHERE id = ?').get(d.verification.id);
    assert.ok(v.chaine_id, 'une vérification de la chaîne');
    const c = JSON.parse(v.targets_json).find((x) => x.repo_id === aId);
    assert.deepEqual([c.branch, c.head_sha], [cible.branch, cible.commit_sha]);
  });

  test('la MR déjà connue au lancement : le côté branche la porte, et un vérificateur à run base ne part pas en erreur', async () => {
    // Une branche dont la MR existe AVANT la session, et que la session connaît (`mr_iid`).
    const branche = 'ai/chaine-mr-connue';
    app.state.mrs['grp/a'].push({
      iid: 6, title: 'MR connue', state: 'opened', source_branch: branche, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/a/-/merge_requests/6', sha: a.mainSha, created_at: new Date().toISOString(), author: { name: 'Alice' },
    });
    await app.api('POST', '/api/discover');
    const mr6 = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 6).id;
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'chaine-base-'));
    fs.writeFileSync(path.join(bin, 'v.sh'), '#!/bin/sh\necho "ok 1 - base comprise"\nexit 0\n', { mode: 0o755 });
    const vBase = (await app.api('POST', '/api/verifiers', {
      name: 'avec base', kind: 'commands', commands: [path.join(bin, 'v.sh')], timeout_s: 60, run_base: 1, repos: [{ repo_id: aId, mode: 'worktree' }],
    })).body.id;
    const t = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'chaîne sur une MR connue', auto_push: true, verify_chain: [vBase], targets: [{ repo_id: aId, branch: branche }],
    });
    app.db.prepare('UPDATE task_target SET mr_iid = 6 WHERE task_id = ?').run(t.body.id);
    await app.api('POST', `/api/tasks/${t.body.id}/run`);
    await attendreServeur(async () => ['passed', 'validated', 'attention'].includes(((await app.api('GET', `/api/tasks/${t.body.id}/chaine`)).body || {}).status),
      'la chaîne conclut', 90000);
    const verifs = app.db.prepare('SELECT v.verdict, v.status, v.targets_json, v.base_run_json FROM verification v JOIN verif_chaine c ON c.id = v.chaine_id WHERE c.task_id = ? ORDER BY v.id').all(t.body.id);
    const tete = verifs.filter((v) => JSON.parse(v.targets_json).some((c) => c.mr_id === mr6));
    assert.ok(tete.length >= 1, `le côté branche porte la MR : ${JSON.stringify(verifs.map((v) => v.targets_json))}`);
    for (const v of tete) {
      assert.deepEqual([v.status, v.verdict], ['done', 'verified_pass'], 'pas de run base sans base : pas d’erreur');
      assert.equal(v.base_run_json, null);
    }
    assert.ok(verifs.filter((v) => !tete.includes(v)).every((v) => JSON.parse(v.targets_json).every((c) => !c.mr_id)), 'le côté base ne porte jamais la MR');
    assert.equal(((await app.api('GET', `/api/tasks/${t.body.id}/chaine`)).body || {}).status, 'passed');
  });

  test('une MR de fork, ou une ancienne MR fusionnée, du même nom de branche à un autre commit : rien ne change', async () => {
    const avant = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    for (const [iid, plus] of [[7, { is_fork: 1, closed_seen: 0, merged_at: null }], [8, { is_fork: 0, closed_seen: 1, merged_at: new Date().toISOString() }]]) {
      app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, current_sha, is_fork, closed_seen, merged_at)
        VALUES (?, ?, 'homonyme', ?, 'main', ?, ?, ?, ?)`)
        .run(aId, iid, cible.branch, 'c'.repeat(40), plus.is_fork, plus.closed_seen, plus.merged_at);
    }
    try {
      const d = (await app.api('GET', `/api/mrs/${mrId}`)).body;
      assert.deepEqual(d.decision.unknowns.map((x) => x.code), avant.decision.unknowns.map((x) => x.code));
      assert.equal(d.verification.id, avant.verification.id);
      assert.equal(d.verification.stale, false);
    } finally {
      app.db.prepare('DELETE FROM mr WHERE repo_id = ? AND iid IN (7, 8)').run(aId);
    }
  });

  test('un commit de plus sur la MR : la vérification de la chaîne cesse de compter', async () => {
    app.state.mrs['grp/a'][0].sha = 'e'.repeat(40);
    await app.api('POST', '/api/discover');
    await attendreServeur(async () => (await app.api('GET', `/api/mrs/${mrId}`)).body.decision.unknowns.some((x) => x.code === 'no-verification'),
      'la MR n’a plus de vérification pour son nouveau commit', 30000);
  });
});
