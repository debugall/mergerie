'use strict';
/* FORCER LA FIN D'UN JOB FIGÉ (`src/jobs/forcer.js`). L'exécutant est remplacé par une promesse qui ne se résout pas :
 * aucun processus à tuer, donc « Stop » seul ne libère rien — le cas vécu. On prouve que la place est rendue, que le
 * suivant part, que ce que le job portait est remis debout, et que l'écran propose le geste. */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Forcer la fin d’un job', () => {
  let app; let file; let ordo; let vrai; const reveils = []; const partis = [];
  const statut = (id) => app.db.prepare('SELECT * FROM job WHERE id = ?').get(id);
  const session = () => Number(app.db.prepare("INSERT INTO task (repo_id, prompt, branch, status, kind, created_at, updated_at) VALUES (?, 'x', 'b', 'running', 'explore', ?, ?)").run(app.repo, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);

  before(async () => {
    app = await startApp();
    await app.configure();
    file = require('../src/jobs/file'); ordo = require('../src/jobs/ordonnanceur');
    vrai = file.RUNNERS.task;
    app.repo = (await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/a', project: 'grp/a' })).body.id;
    file.RUNNERS.task = (jobId, taskId, action) => {
      partis.push(jobId);
      const fini = action === 'push';
      file.setJob(jobId, { status: fini ? 'done' : 'running', started_at: new Date().toISOString(), ...(fini ? { finished_at: new Date(Date.now() - 60000).toISOString() } : {}) });
      return new Promise((r) => { reveils.push(r); });
    };
    app.lier = (id) => app.db.prepare("INSERT INTO task_target (task_id, repo_id, status, base_branch) VALUES (?, ?, 'running', 'main')").run(id, app.repo);
  });
  after(async () => { file.RUNNERS.task = vrai; reveils.forEach((r) => r()); if (app) await app.stop(); });

  test('un job en cours figé : arrêté, sa session n’est plus « en cours », le suivant part ; son réveil ne dérange rien', async () => {
    const [a, b] = [session(), session()]; app.lier(a); app.lier(b);
    const ja = ordo.startTaskJob(a, 'run'); const jb = ordo.startTaskJob(b, 'run');
    await attendreServeur(async () => partis.includes(ja.id), 'le premier tourne');
    assert.equal(statut(jb.id).status, 'queued');
    assert.equal((await app.api('POST', `/api/jobs/${ja.id}/stop`)).status, 200);
    assert.ok(file.active.has(ja.id), 'Stop seul ne le sort pas');
    const r = await app.api('POST', `/api/jobs/${ja.id}/force-stop`);
    assert.deepEqual([r.status, r.body.force], [200, true]);
    assert.equal(statut(ja.id).status, 'stopped');
    assert.equal(app.db.prepare('SELECT status FROM task WHERE id = ?').get(a).status, 'error');
    await attendreServeur(async () => partis.includes(jb.id), 'le suivant part');
    reveils[0]();
    await new Promise((ok) => { setImmediate(ok); });
    assert.ok(file.active.has(jb.id), 'le réveil du premier ne libère pas la place du second');
    assert.equal((await app.api('POST', `/api/jobs/${jb.id}/force-stop`)).status, 200);
    assert.equal((await app.api('POST', `/api/jobs/${jb.id}/force-stop`)).status, 409, 'plus rien à forcer');
  });

  test('un job terminé qui range sans fin : le panneau propose « Forcer la fin », la file repart, il reste « terminé »', { skip: !dispo }, async () => {
    const [a, b] = [session(), session()]; app.lier(a); app.lier(b);
    const ja = ordo.startTaskJob(a, 'push'); const jb = ordo.startTaskJob(b, 'run');
    await attendreServeur(async () => partis.includes(ja.id), 'le premier tourne');
    const nav = await lancerNavigateur();
    try {
      const page = await nav.newPage({ viewport: { width: 1400, height: 900 } });
      const erreurs = []; page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      const bouton = page.locator('#logForce');
      await bouton.waitFor({ state: 'visible', timeout: 30000 });
      assert.match(await bouton.innerText(), new RegExp(`#${ja.id}\\b`));
      await bouton.click();
      await page.locator('#confirmOk').click();
      await attendreServeur(async () => partis.includes(jb.id), 'le suivant part');
      await bouton.waitFor({ state: 'hidden', timeout: 30000 });
      assert.equal(statut(ja.id).status, 'done');
      assert.deepEqual(erreurs, []);
    } finally { await nav.close(); }
    assert.equal((await app.api('POST', `/api/jobs/${jb.id}/force-stop`)).status, 200);
  });
});
