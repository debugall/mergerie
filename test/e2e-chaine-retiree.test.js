'use strict';
/* UNE VÉRIFICATION NE RESTE PAS « EN COURS » QUAND PLUS RIEN NE LA PORTE.
 *   — retirer la chaîne d'une session pendant qu'une de ses vérifications tourne l'arrête : la ligne est conclue,
 *     son job aussi, et le Live ne la montre plus tourner ; la chaîne ne relance rien ;
 *   — une vérification annulée alors qu'elle attendait en file est conclue, pas laissée « en file » ;
 *   — une ligne restée « en file » derrière un job fini (base d'avant le correctif) n'apparaît pas en cours sur le Live.
 * Agent en dry-run, git réel, un script de vérification qui attend qu'on le libère. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs, attendreServeur } = require('./helpers/app');

describe('Chaîne retirée, vérification annulée : plus rien « en cours » pour rien', () => {
  let app; let repoId; let vLent; let bin; let taskId;
  const enCoursLive = async () => (await app.api('GET', '/api/live')).body.verifs
    .filter((v) => ['queued', 'running'].includes(v.statut)).map((v) => v.id);
  const verifsDe = (id) => app.db.prepare(`SELECT v.id, v.status FROM verification v JOIN verif_chaine c ON c.id = v.chaine_id
    WHERE c.task_id = ? ORDER BY v.id`).all(id);

  before(async () => {
    app = await startApp();
    await app.configure();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'retiree-')));
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/retiree' })).body.id;
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'chaine-retiree-'));
    // Attend le fichier `go` (60 s au plus) : la vérification reste en cours tant que le test le veut.
    const script = path.join(bin, 'lent.sh');
    fs.writeFileSync(script, `#!/bin/sh\ni=0\nwhile [ ! -f '${bin}/go' ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done\nexit 0\n`, { mode: 0o755 });
    vLent = (await app.api('POST', '/api/verifiers', {
      name: 'lent', kind: 'commands', commands: [script], timeout_s: 120, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }],
    })).body.id;
  });
  after(async () => {
    fs.writeFileSync(path.join(bin, 'go'), '');
    if (app) await app.stop();
  });

  test('retirer la chaîne pendant qu’une vérification tourne l’arrête, et le Live ne la montre plus', async () => {
    const t = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'chaîne retirée', auto_push: true, verify_chain: [vLent], targets: [{ repo_id: repoId, branch: 'ai/retiree' }],
    });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    taskId = t.body.id;
    await app.api('POST', `/api/tasks/${taskId}/run`);
    await attendreServeur(() => verifsDe(taskId).some((v) => v.status === 'running'), 'la vérification de la chaîne tourne', 60000);
    const [enCours] = verifsDe(taskId).filter((v) => v.status === 'running');
    assert.deepEqual(await enCoursLive(), [enCours.id], 'le Live la montre tourner');

    /* Une seconde vérification du même vérificateur attend derrière elle (clé `verifier:`) : annulée en file, elle
       est conclue. */
    const { creerVerification } = require('../src/jobs/verifications');
    const verifier = app.db.prepare('SELECT * FROM verifier WHERE id = ?').get(vLent);
    const cibles = JSON.parse(app.db.prepare('SELECT targets_json FROM verification WHERE id = ?').get(enCours.id).targets_json);
    const enFile = creerVerification({ verifier, cibles, enFile: true }).verification;
    assert.equal(app.db.prepare('SELECT status FROM verification WHERE id = ?').get(enFile.id).status, 'queued');
    const jobFile = app.db.prepare("SELECT id FROM job WHERE target_kind = 'verification' AND target_id = ?").get(enFile.id);
    assert.equal((await app.api('POST', `/api/jobs/${jobFile.id}/stop`)).status, 200);
    assert.equal(app.db.prepare('SELECT status FROM verification WHERE id = ?').get(enFile.id).status, 'error', 'annulée en file : conclue');
    assert.deepEqual(await enCoursLive(), [enCours.id]);

    // La session éditée sans chaîne : la vérification de la chaîne s'arrête.
    const r = await app.api('PUT', `/api/tasks/${taskId}`, { verify_chain: [] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.verify_chain, null);
    await waitForJobs(app.api);
    assert.notEqual(app.db.prepare('SELECT status FROM verification WHERE id = ?').get(enCours.id).status, 'running');
    assert.deepEqual(await enCoursLive(), [], 'le Live ne montre plus rien tourner');
    // Rien n'a été relancé derrière : la chaîne n'a plus d'étape.
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM verification WHERE status IN ('queued', 'running')").get().n, 0);
    assert.deepEqual(JSON.parse(app.db.prepare('SELECT steps_json FROM verif_chaine WHERE task_id = ?').get(taskId).steps_json), []);
  });

  test('une ligne restée « en file » alors que son job est fini ne passe pas pour en cours sur le Live', async () => {
    const id = Number(app.db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, targets_json, created_at)
      VALUES (?, 'lent', 'queued', '[]', ?)`).run(vLent, new Date().toISOString()).lastInsertRowid);
    app.db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, target_kind, target_id)
      VALUES ('verify', 'stopped', 1, 0, '', ?, ?, 'verification', ?)`).run(new Date().toISOString(), new Date().toISOString(), id);
    assert.ok(!(await enCoursLive()).includes(id));
  });
});
