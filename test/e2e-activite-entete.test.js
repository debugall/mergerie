'use strict';
/* CE QUI TOURNE, EN HAUT À DROITE. Le chrono de session de travail (un minuteur personnel) a laissé sa place à
 * un indicateur d'activité : l'icône tourne et compte les sessions « en cours » de la Supervision, son panneau
 * les liste avec leur étape et ouvre leur carte, depuis n'importe quel écran. On prouve que le compte de
 * `/api/status` suit la règle du cockpit (une session qui attend l'utilisateur n'y est pas), puis, à l'écran,
 * le repos, le compte, le panneau, l'ouverture d'une carte et de la Supervision, la fermeture par Échap.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('L’indicateur d’activité de l’en-tête', () => {
  let app; let cockpit; let tourne; let attend;
  const statut = async () => (await app.api('GET', '/api/status')).body;
  const poser = (id, status) => app.db.prepare('UPDATE local_task SET status = ?, updated_at = ? WHERE id = ?').run(status, new Date().toISOString(), id);

  before(async () => {
    app = await startApp();
    await app.configure();
    // eslint-disable-next-line global-require
    cockpit = require('../src/jobs/cockpit');
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'activite-'));
    const d = path.join(racine, 'front'); fs.mkdirSync(d);
    await app.api('POST', '/api/local-roots', { path: racine });
    tourne = (await app.api('POST', '/api/local-tasks', { prompt: 'Migration', label: 'Migration du cache', dirs: [d] })).body.id;
    attend = (await app.api('POST', '/api/local-tasks', { prompt: 'Plan', label: 'Plan à valider', dirs: [d] })).body.id;
  });
  after(async () => { if (app) await app.stop(); });

  test('le compte suit la section « en cours » de la Supervision', async () => {
    await waitForJobs(app.api);
    assert.equal((await statut()).tasksEnCours, 0, 'au repos');
    poser(tourne, 'running');
    poser(attend, 'planned');
    assert.equal((await statut()).tasksEnCours, 1, 'le plan qui attend est « à toi », pas « en cours »');
    assert.equal(cockpit.compterEnCours(), cockpit.construire().en_cours.length);
    assert.deepEqual(cockpit.construire().en_cours.map((l) => l.local_id), [tourne]);
  });

  /* Les sessions SUR DÉPÔT suivent la même règle : une qui code, une dont la chaîne de validation tourne, sont en
     cours ; une en erreur ou qui pose une question attend l'utilisateur — pas comptée. Le compte rapide de
     `/api/status` et la section du cockpit disent toujours le même nombre. */
  test('sur dépôt aussi : codage et chaîne qui tournent comptent, une erreur ou une question non', async () => {
    const maintenant = new Date().toISOString();
    const depot = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'activite-depot-')));
    const repoId = (await app.api('POST', '/api/repos', { project: 'grp/activite', url: depot.bare })).body.id;
    const tache = async (status, chaine = false) => {
      const id = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'x', label: `dépôt ${status}`, targets: [{ repo_id: repoId, branch: `ai/${status}` }] })).body.id;
      app.db.prepare('UPDATE task SET status = ?, verify_chain = ?, updated_at = ? WHERE id = ?').run(status, chaine ? '[1]' : null, maintenant, id);
      return id;
    };
    const ids = [await tache('running'), await tache('pushed', true), await tache('error'), await tache('needs_input')];
    app.db.prepare(`INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?, '[]', 'running', ?, ?)`)
      .run(ids[1], maintenant, maintenant);
    const s = await statut();
    const enCours = cockpit.construire().en_cours.filter((l) => !l.kind).map((l) => l.task_id).sort();
    assert.deepEqual(enCours, [ids[0], ids[1]].sort(), 'le codage et la chaîne qui tournent');
    assert.equal(s.tasksEnCours, cockpit.construire().en_cours.length, 'le compte rapide dit la même chose que le cockpit');
    for (const id of ids) app.db.prepare('DELETE FROM task WHERE id = ?').run(id);
    assert.equal(cockpit.compterEnCours(), cockpit.construire().en_cours.length);
  });

  /* Une EXPLORATION qui tourne — l'analyse d'un plan de tickets en est une — fait tourner l'indicateur aussi : une IA
     travaille. Celle qui pose une question attend l'utilisateur, elle n'y est pas. */
  test('une exploration qui tourne compte et a sa ligne, celle qui attend une réponse non', async () => {
    const maintenant = new Date().toISOString();
    const repoId = app.db.prepare("SELECT id FROM repo WHERE project = 'grp/activite'").get().id;
    const exploration = async (status) => {
      const id = (await app.api('POST', '/api/tasks', { kind: 'explore', prompt: 'x', label: `analyse ${status}`, targets: [{ repo_id: repoId }] })).body.id;
      app.db.prepare('UPDATE task SET status = ?, updated_at = ? WHERE id = ?').run(status, maintenant, id);
      return id;
    };
    const avant = cockpit.compterEnCours();
    const ids = [await exploration('running'), await exploration('needs_input')];
    const lignes = cockpit.construire().en_cours.filter((l) => l.kind === 'explore');
    assert.deepEqual(lignes.map((l) => [l.task_id, l.label]), [[ids[0], 'analyse running']]);
    assert.equal(cockpit.compterEnCours(), avant + 1);
    assert.equal((await statut()).tasksEnCours, cockpit.construire().en_cours.length);
    for (const id of ids) app.db.prepare('DELETE FROM task WHERE id = ?').run(id);
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let nav; let page; const erreurs = [];
    before(async () => {
      nav = await lancerNavigateur();
      page = await nav.newPage({ viewport: { width: 1400, height: 900 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.locator('nav button[data-tab="review"]').click();
    });
    after(async () => { if (nav) await nav.close(); });

    test('plus de chrono ; l’icône compte ce qui tourne, son panneau ouvre la carte', async () => {
      assert.equal(await page.locator('#chrono').count(), 0, 'le chrono est retiré');
      await page.waitForFunction(() => document.querySelector('#activiteBtn.running') && document.querySelector('#activiteN').textContent === '1');
      await page.locator('#activiteBtn').click();
      const ligne = page.locator(`#activitePanel [data-activite-open="${tourne}"]`);
      await ligne.waitFor();
      assert.match(await ligne.textContent(), /Migration du cache/);
      assert.match(await ligne.textContent(), /front/);
      assert.equal(await page.locator('#activitePanel [data-activite-open]').count(), 1, 'le plan à valider n’y est pas');
      assert.match(await page.locator('#activitePanel').textContent(), /1 session t’attend/);
      await ligne.click();
      await page.locator('#activitePanel').waitFor({ state: 'hidden' });
      await page.locator(`#taskList [data-local="${tourne}"]`).waitFor();
      assert.equal(await page.locator('#tab-task .subnav [data-kind="code"].active').count(), 1);
    });

    test('« Ouvrir la Supervision », Échap et un clic ailleurs ferment le panneau', async () => {
      await page.locator('#activiteBtn').click();
      await page.locator('#activitePanel').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#activitePanel').waitFor({ state: 'hidden' });
      await page.locator('#activiteBtn').click();
      await page.locator('#activitePanel').waitFor();
      /* Un clic dans la page, SOUS l'en-tête : le coin haut de `<main>` passe sous l'en-tête collant dès que la page a
         défilé, et c'est alors l'en-tête qui reçoit le clic (Playwright réessaie 30 s puis échoue). */
      const point = await page.evaluate(() => {
        const m = document.querySelector('main').getBoundingClientRect();
        const bas = Math.max(0, ...[...document.querySelectorAll('header')].map((h) => h.getBoundingClientRect().bottom));
        return { x: Math.round(m.left) + 5, y: Math.round(Math.max(m.top, bas)) + 10 };
      });
      await page.mouse.click(point.x, point.y);
      await page.locator('#activitePanel').waitFor({ state: 'hidden' });
      await page.locator('#activiteBtn').click();
      await page.locator('#activitePanel [data-activite-sup]').last().click();
      await page.locator('#tab-task.vue-cockpit #cockpitBox').waitFor();
      assert.equal(await page.locator('#activiteBtn').getAttribute('aria-expanded'), 'false');
    });

    test('la session finie : l’icône revient au repos', async () => {
      poser(tourne, 'done');
      await page.evaluate(() => refreshStatus());
      await page.waitForFunction(() => !document.querySelector('#activiteBtn.running') && document.querySelector('#activiteN').hidden);
      assert.deepEqual(erreurs, []);
    });
  });
});
