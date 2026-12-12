'use strict';
/* REPARTIR APRÈS UN ARRÊT DU SERVEUR — la sortie de l'impasse.
 *
 * Au chargement de la base, tout job resté « running » devient `interrupted` : le processus
 * est mort avec le serveur, il ne reviendra pas. Mais le job n'était que le PORTEUR. La
 * session de codage, la tâche hors dépôt ou la vérification qu'il faisait tourner restaient,
 * elles, « running » — pour toujours. Et l'écran n'offre « Relancer » que sur `new`, `error`,
 * `committed` ou `pushed` : la carte n'avait plus aucun bouton, ni pour repartir, ni pour
 * s'arrêter, puisque le job à arrêter n'existait plus. L'outil se bloquait tout seul en
 * s'arrêtant au mauvais moment, et rien à l'écran ne disait comment en sortir.
 *
 * Deux choses se prouvent ici :
 *   1. ce qui a été coupé revient dans un état d'où l'on peut repartir, avec la RAISON — et
 *      sans effacer le travail qui, lui, avait abouti (commité, poussé) ;
 *   2. le job coupé est rejouable, alors que `canRetry` ne connaissait que `stopped` et
 *      `error` — le seul job qu'on n'avait pas choisi d'arrêter était le seul irrécupérable.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');

describe('Reprise après un arrêt du serveur', () => {
  let app; let repoId;

  before(async () => {
    app = await startApp();
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: 'https://gitlab.test/grp/app.git' })).body.id;
  });
  after(async () => { await app.stop(); });

  /** Une session de codage figée « en cours », comme un arrêt brutal la laisse. */
  function sessionCoupee(statutsCibles) {
    const now = new Date().toISOString();
    const t = app.db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, status, created_at, updated_at)
      VALUES (?, 'code', 'refonte', 'feat/x', 'running', ?, ?)`).run(repoId, now, now);
    for (const st of statutsCibles) {
      app.db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, status, updated_at)
        VALUES (?,?,?,?,?)`).run(t.lastInsertRowid, repoId, 'feat/x', st, now);
    }
    return Number(t.lastInsertRowid);
  }
  const task = (id) => app.db.prepare('SELECT * FROM task WHERE id = ?').get(id);
  const cibles = (id) => app.db.prepare('SELECT status, last_error FROM task_target WHERE task_id = ? ORDER BY id').all(id);

  test('une session figée « en cours » redevient relançable, avec la raison', () => {
    const id = sessionCoupee(['running']);
    const repris = app.db.reconcilierTravauxCoupes('serveur arrêté');
    assert.ok(repris.sessions >= 1, 'la reprise doit compter ce qu’elle a repris');

    const t = task(id);
    assert.equal(t.status, 'error', '« error » est l’état d’où l’écran propose « Relancer »');
    assert.equal(t.last_error, 'serveur arrêté',
      'sans raison, on croit que l’IA a échoué alors que c’est le serveur qui s’est arrêté');
    assert.deepEqual(cibles(id).map((c) => c.status), ['error']);
  });

  test('une question libre et le dossier d’une tâche hors dépôt figés « en cours » redeviennent relançables', () => {
    const now = new Date().toISOString();
    const q = app.db.prepare("INSERT INTO question (prompt, status, created_at, updated_at) VALUES ('connais-tu ?', 'running', ?, ?)").run(now, now).lastInsertRowid;
    const lt = app.db.prepare("INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES ('ranger', 'running', ?, ?)").run(now, now).lastInsertRowid;
    const dirs = ['running', 'done'].map((st) => app.db.prepare('INSERT INTO local_task_dir (task_id, path, status) VALUES (?, ?, ?)').run(lt, `/tmp/${st}`, st).lastInsertRowid);
    const repris = app.db.reconcilierTravauxCoupes('serveur arrêté');
    assert.ok(repris.questions >= 1, 'la reprise compte la question');
    assert.deepEqual({ ...app.db.prepare('SELECT status, last_error FROM question WHERE id = ?').get(q) }, { status: 'error', last_error: 'serveur arrêté' });
    assert.deepEqual(dirs.map((id) => app.db.prepare('SELECT status FROM local_task_dir WHERE id = ?').get(id).status), ['error', 'done'],
      'le dossier qui tournait repart, celui qui avait fini garde son travail');
  });

  test('le travail DÉJÀ abouti n’est pas effacé au passage', () => {
    // Un projet poussé avant la coupure reste poussé : sa merge request existe, elle.
    const id = sessionCoupee(['running', 'pushed', 'committed']);
    app.db.reconcilierTravauxCoupes('serveur arrêté');
    assert.deepEqual(cibles(id).map((c) => c.status), ['error', 'pushed', 'committed']);
  });

  test('rien à reprendre : la reprise ne touche à rien et ne compte rien', () => {
    const id = sessionCoupee(['pushed']);
    app.db.prepare("UPDATE task SET status = 'pushed' WHERE id = ?").run(id);
    const repris = app.db.reconcilierTravauxCoupes('serveur arrêté');
    assert.equal(repris.sessions, 0);
    assert.equal(task(id).status, 'pushed');
    assert.equal(task(id).last_error, null, 'une session aboutie ne doit pas hériter d’un message d’erreur');
  });

  test('une boucle de convergence coupée s’arrête, en gardant l’étape où elle en était', () => {
    const now = new Date().toISOString();
    const mr = app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, updated_at)
      VALUES (?, 9101, 'coupée', 'feat/conv', 'main', 'to_review', ?)`).run(repoId, now).lastInsertRowid;
    const run = app.db.prepare(`INSERT INTO convergence_run (mr_id, status, threshold, max_passes, passes_done, phase, notes_json, started_at)
      VALUES (?, 'running', 8, 3, 1, 'review', '[5]', ?)`).run(mr, now).lastInsertRowid;
    app.db.reconcilierTravauxCoupes('serveur arrêté');
    const ligne = app.db.prepare('SELECT * FROM convergence_run WHERE id = ?').get(run);
    assert.equal(ligne.status, 'stopped', 'plus « en cours » : rien ne la fait tourner');
    assert.equal(ligne.phase, 'review', 'la frise dit où elle s’est arrêtée');
    assert.equal(ligne.message, 'serveur arrêté');
    assert.ok(ligne.finished_at);
  });

  test('une vérification coupée repart avec un verdict, pas dans le vide', () => {
    const now = new Date().toISOString();
    const v = app.db.prepare(`INSERT INTO verification (verifier_name, status, targets_json, created_at, started_at)
      VALUES ('integ', 'running', '[]', ?, ?)`).run(now, now);
    app.db.reconcilierTravauxCoupes('serveur arrêté');
    const ligne = app.db.prepare('SELECT * FROM verification WHERE id = ?').get(v.lastInsertRowid);
    assert.equal(ligne.status, 'error');
    assert.equal(ligne.verdict, 'verify_error', 'c’est ce verdict qui rend la relance possible');
  });

  /* ------------------------------------------------------- le job, lui aussi ---- */

  test('un job coupé par l’arrêt est REJOUABLE', async () => {
    const now = new Date().toISOString();
    const j = app.db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, retry)
      VALUES ('review', 'interrupted', 1, 0, '', ?, ?)`)
      .run(now, JSON.stringify({ fn: 'kind', kind: 'review', mrIds: [], opts: {} }));
    const { body } = await app.api('GET', `/api/jobs/${j.lastInsertRowid}/log`);
    assert.equal(body.can_retry, true,
      'le seul job qu’on n’a PAS choisi d’arrêter ne peut pas être le seul irrécupérable');
  });

  /* UN SUIVI COUPÉ : envoyer un suivi vide le brouillon, le texte part avec le job. Coupé par l'arrêt, il n'était plus
     nulle part — et « Relancer » sur la carte reposait la question de départ. Il revient dans son brouillon (question
     libre, exploration, dossier visé d'une session hors dépôt), et le job se rejoue depuis le journal. */
  test('un suivi coupé par l’arrêt revient dans son brouillon, et se rejoue depuis le journal', async () => {
    const db = app.db;
    const now = new Date().toISOString();
    const job = (fn, taskId, opts, quand = db.DEMARRAGE, kind = fn) => Number(db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, retry)
      VALUES (?, 'interrupted', 1, 0, '', ?, ?, ?)`).run(kind, now, quand, JSON.stringify({ fn, taskId, ...(fn === 'task' ? { action: 'followup' } : {}), opts })).lastInsertRowid);
    const question = (brouillon = null) => Number(db.prepare(`INSERT INTO question (prompt, status, followup_draft, created_at, updated_at)
      VALUES ('connais-tu mergerie ?', 'running', ?, ?, ?)`).run(brouillon, now, now).lastInsertRowid);
    const q = question(); const jq = job('ask', q, { instruction: 'pourquoi le site n’est pas référencé ?' });
    const deja = question('mon nouveau texte'); job('ask', deja, { instruction: 'l’ancien suivi' });
    const vieille = question(); job('ask', vieille, { instruction: 'coupé hier' }, '2026-01-01T00:00:00.000Z');
    const explo = Number(db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, status, created_at, updated_at)
      VALUES (?, 'explore', 'où est le cache ?', '', 'running', ?, ?)`).run(repoId, now, now).lastInsertRowid);
    job('task', explo, { instruction: 'et son invalidation ?' });
    const lt = Number(db.prepare("INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES ('ranger', 'running', ?, ?)").run(now, now).lastInsertRowid);
    const [d1, d2] = ['/tmp/a', '/tmp/b'].map((d) => Number(db.prepare("INSERT INTO local_task_dir (task_id, path, status) VALUES (?, ?, 'running')").run(lt, d).lastInsertRowid));
    job('local', lt, { instruction: 'renomme aussi les tests', dirIds: [d2] });

    db.reconcilierTravauxCoupes('serveur arrêté');
    const brouillon = (table, id) => db.prepare(`SELECT followup_draft FROM ${table} WHERE id = ?`).get(id).followup_draft;
    assert.equal(brouillon('question', q), 'pourquoi le site n’est pas référencé ?', 'le suivi coupé est prêt à renvoyer');
    assert.equal(brouillon('question', deja), 'mon nouveau texte', 'un brouillon écrit depuis n’est pas écrasé');
    assert.equal(brouillon('question', vieille), null, 'un suivi coupé par un AUTRE démarrage ne ressuscite pas');
    assert.equal(brouillon('task', explo), 'et son invalidation ?', 'l’exploration aussi');
    assert.equal(task(explo).status, 'error');
    assert.deepEqual([brouillon('local_task_dir', d1), brouillon('local_task_dir', d2), brouillon('local_task', lt)], [null, 'renomme aussi les tests', null],
      'un suivi qui visait un dossier revient sur CE dossier');

    // Le job de la question libre se rejoue depuis le journal ; le rejouer solde le brouillon (pas d'envoi en double).
    assert.equal((await app.api('GET', `/api/jobs/${jq}/log`)).body.can_retry, true);
    const r = await app.api('POST', `/api/jobs/${jq}/retry`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(brouillon('question', q), null);
    const rejoue = r.body.job.id;
    assert.equal(JSON.parse(db.prepare('SELECT retry FROM job WHERE id = ?').get(rejoue).retry).opts.instruction, 'pourquoi le site n’est pas référencé ?',
      'c’est le SUIVI qui repart, pas la question de départ');
    for (let i = 0; i < 200 && db.prepare('SELECT status FROM job WHERE id = ?').get(rejoue).status.match(/^(queued|running)$/); i++) {
      await new Promise((ok) => setTimeout(ok, 50));
    }
  });

  test('un job coupé sans intention connue reste non rejouable — on n’invente pas', async () => {
    const now = new Date().toISOString();
    const j = app.db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at)
      VALUES ('review', 'interrupted', 1, 0, '', ?)`).run(now);
    const { body } = await app.api('GET', `/api/jobs/${j.lastInsertRowid}/log`);
    assert.equal(body.can_retry, false, 'sans `retry`, on ne sait pas quoi relancer');
  });

  test('le statut « interrompu » est traduit dans les deux langues', () => {
    const I18N = require('../public/i18n/index.js');
    for (const langue of ['fr', 'en']) {
      assert.ok(I18N[langue]['job.status.interrupted'],
        `job.status.interrupted manque en ${langue} — le panneau afficherait le mot brut`);
    }
  });
  /* L'ÉTAPE TESTS DE LA CHAÎNE COUPÉE EN ROUTE : sa passe tournait, son job est perdu. Au redémarrage, « À toi », la
     cause dite ; les worktrees restent, « Relancer » repart de là. Une étape sans passe en cours n'est pas touchée. */
  test('l’étape tests coupée pendant sa passe : « À toi », cause redémarrage ; une étape au repos n’est pas touchée', () => {
    // eslint-disable-next-line global-require
    const chaineVerif = require('../src/jobs/chaine-verif');
    const now = new Date().toISOString();
    const etape = (scenario) => {
      const t = app.db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, status, verify_chain_scenario, created_at, updated_at)
        VALUES (?, 'code', 'tests', 'ai/coupee', 'pushed', '{"actif":true}', ?, ?)`).run(repoId, now, now).lastInsertRowid;
      app.db.prepare('INSERT INTO verif_chaine (task_id, steps_json, scenario_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(t, '[]', JSON.stringify(scenario), 'running', now, now);
      return t;
    };
    const coupee = etape({ prepare: true, ecrit: true, depots: [], en_cours: { quoi: 'ecrire', at: now, avant: {}, sorties: {} } });
    const repos = etape({ prepare: true, ecrit: true, depots: [], a_rejouer: true });
    chaineVerif.reprendreApresRedemarrage();
    const c = app.db.prepare('SELECT status, scenario_json FROM verif_chaine WHERE task_id = ?').get(coupee);
    assert.equal(c.status, 'attention');
    assert.deepEqual([JSON.parse(c.scenario_json).cause, JSON.parse(c.scenario_json).en_cours], ['redemarrage', null]);
    assert.equal(app.db.prepare('SELECT status FROM verif_chaine WHERE task_id = ?').get(repos).status, 'running');
  });
});
