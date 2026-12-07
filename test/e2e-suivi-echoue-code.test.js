'use strict';
/* UN SUIVI QUI ÉCHOUE SUR UN PROJET SE REJOUE, LUI — pas la demande initiale. « Continuer » (la frise) relançait le
   codage du projet en échec : l'agent repartait de la consigne de la session, et la remarque du suivi était
   perdue. Le suivi qui échoue garde sa consigne sur sa ligne (`task_target.followup_failed`) ; « Continuer » et
   « Rejouer le suivi » la relancent sur ce projet seul. On le prouve par l'API, par le déroulé, et par l'écran. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Session de codage — un suivi en échec se rejoue', () => {
  let app; let navigateur; let page; let wf;
  const remotes = {};
  let n = 0;
  const depot = async (nom) => {
    const r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `${nom.replace('/', '-')}-`)));
    remotes[nom] = r;
    return (await app.api('POST', '/api/repos', { url: r.url, project: nom })).body.id;
  };
  const cibles = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task.targets;
  const passes = (taskId, tgId) => app.db
    .prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'task' AND task_id = ? AND unit_id = ? ORDER BY n").all(taskId, tgId);

  /* Deux projets codés ; un suivi part sur le second, dont le dépôt distant a disparu le temps du suivi. */
  async function suiviEchoue(instruction) {
    n += 1;
    const front = `grp/front${n}`;
    const r1 = await depot(`grp/api${n}`); const r2 = await depot(front);
    const { body: t } = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Demande initiale', targets: [{ repo_id: r1, branch: 'ai/x' }, { repo_id: r2, branch: 'ai/x' }] });
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const [tg1, tg2] = await cibles(t.id);
    const ailleurs = `${remotes[front].url}-parti`;
    fs.renameSync(remotes[front].url, ailleurs);
    await app.api('POST', `/api/tasks/${t.id}/followup`, { instruction, targets: [tg2.id] });
    await waitForJobs(app.api, { timeout: 120000 });
    fs.renameSync(ailleurs, remotes[front].url);
    return { t, tg1, tg2 };
  }

  before(async () => {
    app = await startApp(); await app.configure();
    // eslint-disable-next-line global-require
    wf = require('../src/jobs/workflow');
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  test('le suivi en échec garde sa consigne ; « Continuer » le rejoue sur ce projet seul', async () => {
    const { t, tg1, tg2 } = await suiviEchoue('Renomme instalments en installments');
    let [c1, c2] = await cibles(t.id);
    assert.equal(c2.status, 'error', 'le suivi a échoué sur le second projet');
    assert.equal(c2.followup_failed, 'Renomme instalments en installments');
    assert.equal(c1.followup_failed, null, 'l’autre projet n’a rien à rejouer');

    const tache = app.db.prepare('SELECT * FROM task WHERE id = ?').get(t.id);
    assert.deepEqual(wf.frise(tache).continuer, { action: 'suivi', targets: [tg2.id] }, '« Continuer » rejoue le suivi, pas la demande');

    const avant = passes(t.id, tg2.id).length;
    const r = await app.api('POST', `/api/tasks/${t.id}/followup/replay`, { targets: [tg2.id] });
    assert.equal(r.status, 200);
    await waitForJobs(app.api, { timeout: 120000 });
    const p = passes(t.id, tg2.id).slice(avant);
    assert.equal(p.length, 1);
    assert.equal(p[0].kind, 'followup');
    assert.match(p[0].prompt, /Renomme instalments en installments/);
    assert.doesNotMatch(p[0].prompt, /Demande initiale/);
    assert.equal(passes(t.id, tg1.id).filter((x) => x.kind === 'followup').length, 0, 'le premier projet n’a pas retravaillé');
    [c1, c2] = await cibles(t.id);
    assert.equal(c2.followup_failed, null, 'rejoué avec succès : plus rien à rejouer');
    assert.notEqual(c2.status, 'error');

    const rien = await app.api('POST', `/api/tasks/${t.id}/followup/replay`, { targets: [tg2.id] });
    assert.equal(rien.status, 400, 'rien à rejouer : refusé, pas une passe à vide');
  });

  test('hors dépôt : « Continuer » rejoue aussi le suivi du dossier, pas la demande', async () => {
    const mk = () => fs.mkdtempSync(path.join(app.dataDir, 'lrejeu-'));
    const { body: lt } = await app.api('POST', '/api/local-tasks', { prompt: 'Range les imports', dirs: [mk(), mk()] });
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const dirs = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs;
    app.db.prepare("UPDATE local_task_dir SET status = 'error', last_error = 'boom', followup_failed = 'Trie aussi les exports' WHERE id = ?").run(dirs[1].id);
    app.db.prepare("UPDATE local_task SET status = 'error' WHERE id = ?").run(lt.id);
    assert.deepEqual(wf.friseLocale(app.db.prepare('SELECT * FROM local_task WHERE id = ?').get(lt.id)).continuer, { action: 'suivi', targets: [dirs[1].id] });
    const r = await app.api('POST', `/api/local-tasks/${lt.id}/followup/replay`, { dirs: [dirs[1].id] });
    assert.equal(r.status, 200);
    await waitForJobs(app.api);
    const p = app.db.prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'local' AND task_id = ? AND unit_id = ? ORDER BY n").all(lt.id, dirs[1].id);
    assert.equal(p.at(-1).kind, 'followup');
    assert.match(p.at(-1).prompt, /Trie aussi les exports/);
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage();
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
    });

    test('la ligne du projet propose « Rejouer le suivi », et « Continuer » de la frise rejoue le suivi', async () => {
      const { t, tg2 } = await suiviEchoue('Ajoute un log sur l’échec');
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      const carte = `#taskList .task-row[data-task="${t.id}"]`;
      await page.waitForSelector(carte);
      const pli = page.locator(`${carte} [data-tfold][aria-expanded="false"]`);
      if (await pli.count()) await pli.click();
      const rejouer = page.locator(`${carte} [data-tgreplay="${tg2.id}"]`);
      await rejouer.waitFor();
      assert.match(await rejouer.getAttribute('title'), /Ajoute un log sur l’échec/);

      const continuer = page.locator(`${carte} [data-frise-continuer][data-action="suivi"]`).first();
      await continuer.waitFor();
      const [req] = await Promise.all([
        page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/tasks/${t.id}/followup/replay`),
        continuer.click(),
      ]);
      assert.deepEqual(JSON.parse(req.postData()), { targets: [tg2.id] });
      await waitForJobs(app.api, { timeout: 120000 });
      await attendreServeur(async () => (await cibles(t.id))[1].followup_failed === null, 'le suivi rejoué a réussi');
    });
  });
});
