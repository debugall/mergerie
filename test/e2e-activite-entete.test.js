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
  startApp, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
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
      await page.locator(`#localList [data-local="${tourne}"]`).waitFor();
      assert.equal(await page.locator('#tab-task .subnav [data-kind="local"].active').count(), 1);
    });

    test('« Ouvrir la Supervision », Échap et un clic ailleurs ferment le panneau', async () => {
      await page.locator('#activiteBtn').click();
      await page.locator('#activitePanel').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#activitePanel').waitFor({ state: 'hidden' });
      await page.locator('#activiteBtn').click();
      await page.locator('#activitePanel').waitFor();
      await page.locator('main').first().click({ position: { x: 5, y: 5 } });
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
