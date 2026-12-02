'use strict';
/* MODIFIER UNE SESSION À PLUSIEURS CIBLES SANS PERDRE CE QUI EST FAIT. Changer le prompt seul a toujours gardé
 * l'état ; changer la composition — ajouter ou retirer un dépôt ou un dossier — recréait TOUTES les cibles :
 * celles déjà traitées repartaient « à exécuter », sans commit, MR ni session d'agent. Seules les cibles
 * ajoutées ou retirées changent désormais, et la composition ne se change pas pendant qu'un job tourne (il
 * écrirait sur des lignes disparues) — le prompt, si.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

describe('Modifier la composition d’une session : ce qui est fait reste fait', () => {
  let app; let a; let b; let c;

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'compo-'));
    [a, b, c] = ['a', 'b', 'c'].map((n) => { const d = path.join(racine, n); fs.mkdirSync(d); return d; });
    await app.api('POST', '/api/local-roots', { path: racine });
  });
  after(async () => { if (app) await app.stop(); });

  test('hors dépôt : ajouter un dossier garde les autres ; en retirer un ne touche pas aux restants', async () => {
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Range', dirs: [a, b] })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const lire = async () => (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    const avant = (await lire()).dirs;
    assert.deepEqual(avant.map((d) => d.status), ['done', 'done']);

    let r = await app.api('PUT', `/api/local-tasks/${lt.id}`, { prompt: 'Range mieux' });
    assert.equal(r.status, 200);
    assert.deepEqual((await lire()).dirs.map((d) => [d.id, d.status]), avant.map((d) => [d.id, 'done']), 'le prompt seul : rien ne bouge');

    r = await app.api('PUT', `/api/local-tasks/${lt.id}`, { dirs: [a, b, c] });
    assert.equal(r.status, 200, r.text);
    let apres = (await lire()).dirs;
    assert.deepEqual(apres.map((d) => d.status), ['done', 'done', 'new'], 'seul le dossier ajouté est à faire');
    assert.deepEqual(apres.slice(0, 2).map((d) => d.id), avant.map((d) => d.id), 'mêmes lignes, pas recréées');
    assert.ok(apres[0].output_path, 'le retour de l’agent est gardé');

    r = await app.api('PUT', `/api/local-tasks/${lt.id}`, { dirs: [a, c] });
    assert.equal(r.status, 200, r.text);
    apres = (await lire()).dirs;
    assert.deepEqual(apres.map((d) => [d.id, d.status]), [[avant[0].id, 'done'], [apres[1].id, 'new']]);

    // Un dossier en cours : la composition est refusée, le prompt passe.
    app.db.prepare("UPDATE local_task_dir SET status = 'running' WHERE id = ?").run(avant[0].id);
    r = await app.api('PUT', `/api/local-tasks/${lt.id}`, { dirs: [a] });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /tourne/);
    assert.equal((await lire()).dirs.length, 2, 'rien n’a été retiré');
    assert.equal((await app.api('PUT', `/api/local-tasks/${lt.id}`, { prompt: 'Encore mieux' })).status, 200);
    app.db.prepare("UPDATE local_task_dir SET status = 'done' WHERE id = ?").run(avant[0].id);
  });

  test('sur dépôt : ajouter un projet garde celui qui est codé, son commit compris ; pendant un job, refusé', async () => {
    const r1 = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
    const r2 = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'web-')));
    app.state.branches['grp/app'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: r1.mainSha } }];
    app.state.branches['grp/web'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: r2.mainSha } }];
    const appId = (await app.api('POST', '/api/repos', { url: r1.url, project: 'grp/app' })).body.id;
    const webId = (await app.api('POST', '/api/repos', { url: r2.url, project: 'grp/web' })).body.id;
    const id = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Code', targets: [{ repo_id: appId, branch: 'feat/compo' }] })).body.id;
    await app.api('POST', `/api/tasks/${id}/run`);
    await waitForJobs(app.api);
    const lire = async () => (await app.api('GET', `/api/tasks/${id}`)).body.task.targets;
    const [fait] = await lire();
    assert.ok(fait.commit_sha, 'le projet est codé');

    const r = await app.api('PUT', `/api/tasks/${id}`, { targets: [{ repo_id: appId, branch: 'feat/compo' }, { repo_id: webId, branch: 'feat/compo' }] });
    assert.equal(r.status, 200, r.text);
    const [garde, ajoute] = await lire();
    assert.equal(garde.id, fait.id, 'même ligne');
    assert.equal(garde.commit_sha, fait.commit_sha, 'son commit est gardé');
    assert.equal(garde.status, fait.status);
    assert.equal(ajoute.status, 'new');

    app.db.prepare("UPDATE task_target SET status = 'running' WHERE id = ?").run(fait.id);
    const refus = await app.api('PUT', `/api/tasks/${id}`, { targets: [{ repo_id: webId, branch: 'feat/compo' }] });
    assert.equal(refus.status, 409);
    assert.equal((await lire()).length, 2, 'rien n’a été retiré');
    app.db.prepare('UPDATE task_target SET status = ? WHERE id = ?').run(fait.status, fait.id);
  });
});
