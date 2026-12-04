'use strict';
/* LA BRANCHE DE DÉPART D'UN PROJET CHANGE APRÈS UN PREMIER RUN. Le run suivant reprenait la branche de travail
 * bâtie sur l'ancienne base — seules les comparaisons passaient à la nouvelle. Elle est désormais RECRÉÉE depuis
 * la nouvelle base, puis poussée en force : origin porte la nouvelle base, plus le commit fait sur l'ancienne.
 * Un projet qui n'a jamais tourné, lui, n'a rien à recréer : sa branche existante (celle d'un collègue) se reprend. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

describe('Branche de départ changée : la branche de travail est recréée depuis la nouvelle', () => {
  let app; let remote; let repoId;
  const cible = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task.targets[0];

  before(async () => {
    app = await startApp(); await app.configure();
    remote = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'depart-')));
    // Une seconde branche de départ, en avance sur main d'un commit à elle.
    git(remote.work, ['checkout', '-q', '-b', 'release', 'main']);
    fs.writeFileSync(path.join(remote.work, 'RELEASE.md'), 'release\n');
    git(remote.work, ['add', '-A']); git(remote.work, ['commit', '-q', '-m', 'release: note']);
    git(remote.work, ['push', '-q', '-u', 'origin', 'release']);
    git(remote.work, ['checkout', '-q', 'main']);
    repoId = (await app.api('POST', '/api/repos', { url: remote.url, project: 'grp/depart' })).body.id;
  });
  after(async () => { if (app) await app.stop(); });

  test('après un run sur main, passer la base à release recrée la branche depuis release et la pousse en force', async () => {
    const { body: t } = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Ajoute un en-tête', auto_push: true, targets: [{ repo_id: repoId, branch: 'ai/depart', base_branch: 'main' }] });
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api);
    const avant = await cible(t.id);
    assert.equal(avant.status, 'pushed', avant.last_error || '');
    const premier = git(remote.bare, ['rev-parse', 'ai/depart']);

    const r = await app.api('PUT', `/api/tasks/${t.id}`, { targets: [{ repo_id: repoId, branch: 'ai/depart', base_branch: 'release' }] });
    assert.equal(r.status, 200);
    const neuve = await cible(t.id);
    assert.equal(neuve.base_branch, 'release');
    assert.equal(neuve.recreate_branch, 1, 'le projet a tourné sur l’ancienne base : sa branche est à recréer');

    const lance = await app.api('POST', `/api/tasks/${t.id}/run`, { targets: [neuve.id] });
    assert.equal(lance.status, 200, JSON.stringify(lance.body));
    await waitForJobs(app.api);
    const apres = await cible(t.id);
    assert.equal(apres.status, 'pushed', apres.last_error || '');
    assert.equal(apres.recreate_branch, 0);
    assert.equal(apres.force_push, 0, 'poussée en force, le drapeau retombe');
    const release = git(remote.bare, ['rev-parse', 'release']);
    assert.equal(git(remote.bare, ['merge-base', 'ai/depart', 'release']), release, 'la branche part de release');
    assert.throws(() => git(remote.bare, ['merge-base', '--is-ancestor', premier, 'ai/depart']), 'le commit fait sur main n’y est plus');
    const journal = app.db.prepare("SELECT GROUP_CONCAT(text, ' | ') l FROM job_log WHERE job_id = (SELECT MAX(id) FROM job)").get().l || '';
    assert.match(journal, /recréée depuis release/);
  });

  /* SA MERGE REQUEST SUIT. Ouverte vers main, elle montrait après la recréation tout release comme diff : elle passe
     à release au push qui suit — ici le bouton Pousser, la session n'ayant pas l'auto-push. */
  test('la MR déjà ouverte vers l’ancienne base change de cible au push qui suit la recréation', async () => {
    const { body: t } = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Ajoute un pied', targets: [{ repo_id: repoId, branch: 'ai/mr-suit', base_branch: 'main' }] });
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api);
    const premiere = await cible(t.id);
    assert.equal((await app.api('POST', `/api/tasks/${t.id}/targets/${premiere.id}/push`)).status, 200);
    await waitForJobs(app.api);
    const ouverte = await app.api('POST', `/api/tasks/${t.id}/targets/${premiere.id}/mr`, {});
    assert.equal(ouverte.status, 200, JSON.stringify(ouverte.body));
    const mrForge = () => app.state.mrs['grp/depart'].find((m) => m.iid === ouverte.body.iid);
    assert.equal(mrForge().target_branch, 'main');

    await app.api('PUT', `/api/tasks/${t.id}`, { targets: [{ repo_id: repoId, branch: 'ai/mr-suit', base_branch: 'release' }] });
    const neuve = await cible(t.id);
    assert.equal(neuve.mr_iid, ouverte.body.iid, 'la MR reste attachée au projet recréé');
    assert.equal(neuve.retarget_mr, 1);
    await app.api('POST', `/api/tasks/${t.id}/run`, { targets: [neuve.id] });
    await waitForJobs(app.api);
    assert.equal(mrForge().target_branch, 'main', 'pas avant le push : la forge comparerait l’ancienne branche à la nouvelle base');

    assert.equal((await app.api('POST', `/api/tasks/${t.id}/targets/${neuve.id}/push`, { force: true })).status, 200);
    await waitForJobs(app.api);
    const apres = await cible(t.id);
    assert.equal(apres.status, 'pushed', apres.last_error || '');
    assert.equal(mrForge().target_branch, 'release', 'la MR vise la nouvelle base');
    assert.equal(apres.mr_target, 'release');
    assert.equal(apres.retarget_mr, 0);
    const journal = app.db.prepare("SELECT GROUP_CONCAT(text, ' | ') l FROM job_log WHERE job_id = (SELECT MAX(id) FROM job)").get().l || '';
    assert.match(journal, new RegExp(`MR !${ouverte.body.iid} : branche cible changée pour release`));
  });

  test('un projet qui n’a jamais tourné garde sa branche existante, même si on change sa base', async () => {
    const { body: t } = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'x', targets: [{ repo_id: repoId, branch: remote.branch, base_branch: 'main' }] });
    await app.api('PUT', `/api/tasks/${t.id}`, { targets: [{ repo_id: repoId, branch: remote.branch, base_branch: 'release' }] });
    assert.equal((await cible(t.id)).recreate_branch, 0);
  });
});
