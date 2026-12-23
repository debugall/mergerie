'use strict';
/* UNE SESSION DE CODAGE SUR UNE BRANCHE QUI EXISTE DÉJÀ. La branche est reprise, jamais recréée — c'était déjà vrai —
 * et l'agent apprend désormais ce qu'elle porte : ses commits d'avance sur la base et les fichiers touchés, avec la
 * consigne de lire ce travail avant tout. En mode plan, le plan s'ouvre sur l'état de la branche ; à l'approbation,
 * le codage continue sans refaire. Et un commit d'avant la session n'est jamais renommé au message de la session.
 *
 * Par le faux agent (`test/helpers/faux-agent.js`) : le vrai chemin, et le prompt exact de chaque appel. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs, git } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

describe('Session sur une branche existante', () => {
  let app; let faux; let repo; let repoId;
  const clone = () => path.join(app.dataDir, 'clones', 'grp__exist');
  const dernierPrompt = () => { const a = faux.appels(); return a.length ? a[a.length - 1].prompt : ''; };
  const tache = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task;

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'exist-')));
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/exist' })).body.id;
    process.env.COPILOT_DRY_RUN = '0';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
  });
  after(async () => { if (app) await app.stop(); });

  test('mode plan : la branche poussée est reprise, le plan part de son état, le codage continue par-dessus', async () => {
    faux.jouer('bien');
    const id = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Termine la colonne c', plan_first: true, targets: [{ repo_id: repoId, branch: repo.branch }],
    })).body.id;
    await app.api('POST', `/api/tasks/${id}/run`);
    await waitForJobs(app.api);
    let t = await tache(id);
    assert.equal(t.status, 'planned', t.last_error || '');

    const plan = dernierPrompt();
    assert.match(plan, /NE MODIFIE AUCUN FICHIER/, 'c’est bien la passe de plan');
    assert.match(plan, /TRAVAIL DÉJÀ PRÉSENT/);
    assert.match(plan, new RegExp(`\`${repo.branch}\` existait avant cette session : elle porte 1 commit`));
    assert.match(plan, /feat: ajoute b/, 'les commits de la branche');
    assert.match(plan, /db\/migration\.sql/, 'les fichiers touchés');
    assert.match(plan, /« État de la branche »/, 'le plan commence par l’état de la branche');
    // Reprise, pas recréée : la branche du clone part du commit poussé.
    git(clone(), ['merge-base', '--is-ancestor', repo.branchSha, repo.branch]);

    assert.equal((await app.api('POST', `/api/tasks/${id}/approve-plan`, {})).status, 200);
    await waitForJobs(app.api);
    t = await tache(id);
    assert.equal(t.status, 'committed', t.last_error || '');
    const code = dernierPrompt();
    assert.match(code, /approuvé/);
    assert.match(code, /TRAVAIL DÉJÀ PRÉSENT/, 'une session neuve (backend sans reprise) le reçoit aussi');
    assert.match(code, /Ne refais pas ce qui est déjà fait/);
    assert.doesNotMatch(code, /État de la branche/, 'en codage, pas de consigne de plan');
    // Le travail s'ajoute par-dessus : le commit d'avant est toujours dans la branche, le distant n'a pas bougé.
    const tg = t.targets[0];
    git(clone(), ['merge-base', '--is-ancestor', repo.branchSha, tg.commit_sha]);
    assert.notEqual(tg.commit_sha, repo.branchSha, 'un commit de la session s’ajoute');
    assert.equal(git(repo.bare, ['rev-parse', repo.branch]).trim(), repo.branchSha);
    assert.match(fs.readFileSync(tg.diff_path, 'utf8'), /db\/migration\.sql/, 'le diff de la branche porte le travail d’avant');
  });

  test('une branche neuve ne reçoit pas le bloc ; reprise ensuite par une autre session, son dernier commit garde son message', async () => {
    faux.jouer('bien');
    const a = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute d', targets: [{ repo_id: repoId, branch: 'ai/locale' }],
    })).body.id;
    await app.api('POST', `/api/tasks/${a}/run`);
    await waitForJobs(app.api);
    assert.equal((await tache(a)).status, 'committed');
    assert.doesNotMatch(dernierPrompt(), /TRAVAIL DÉJÀ PRÉSENT/, 'branche créée par la session : rien d’existant');
    const sujet = git(clone(), ['log', '-1', '--format=%s', 'ai/locale']).trim();
    const tete = git(clone(), ['rev-parse', 'ai/locale']).trim();

    // Branche locale non poussée, reprise par une autre session dont l'agent ne change rien.
    faux.jouer('sans-commit');
    const b = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Vérifie d', commit_message: 'PROJ-1 autre message', targets: [{ repo_id: repoId, branch: 'ai/locale' }],
    })).body.id;
    await app.api('POST', `/api/tasks/${b}/run`);
    await waitForJobs(app.api);
    const t = await tache(b);
    assert.equal(t.status, 'committed', t.last_error || '');
    assert.match(dernierPrompt(), /`ai\/locale` existait avant cette session/);
    assert.equal(git(clone(), ['rev-parse', 'ai/locale']).trim(), tete, 'le commit d’avant la session n’est pas réécrit');
    assert.equal(git(clone(), ['log', '-1', '--format=%s', 'ai/locale']).trim(), sujet);
  });
});
