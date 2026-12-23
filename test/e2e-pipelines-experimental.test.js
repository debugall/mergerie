'use strict';
/* LES PIPELINES SONT EXPÉRIMENTAUX : un réglage de poste (`pipelines_enabled`, Réglages → Général), décoché d'office.
 *
 * Décoché : pas de sous-onglet Dev IA → Pipelines et `/api/status` le dit (un déclencheur armé qui ne part pas :
 * `pipeline-declencheurs`). Coché depuis l'écran : le sous-onglet apparaît sans rechargement (il suit `/api/status`) et l'écran
 * des pipelines s'ouvre ; décoché pendant qu'on le regarde, on revient à la liste des sessions.
 * La migration qui coche le réglage d'une base déjà servie est prouvée en unité (`39-pipelines-experimental`). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Pipelines, fonction expérimentale', () => {
  let app;
  const statut = async () => (await app.api('GET', '/api/status')).body;
  const reglage = async () => (await app.api('GET', '/api/config')).body.pipelines_enabled;

  before(async () => { app = await startApp(); });
  after(async () => { if (app) await app.stop(); });

  test('décochés sur une base neuve : le réglage et le statut le disent', async () => {
    assert.equal(await reglage(), '0');
    assert.equal((await statut()).pipelinesActifs, false);
  });

  /* Ce que l'interrupteur coupe côté serveur — un déclencheur armé qui ne part plus — est prouvé dans
     `pipeline-declencheurs`, qui a le décor des pipelines armés. Ici : le réglage passe, l'interrupteur suit. */
  test('l’interrupteur suit le réglage enregistré', async () => {
    const actif = require('../src/jobs/pipeline/actif');
    assert.equal(actif.actif(), false);
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    assert.equal(actif.actif(), true);
    assert.equal((await statut()).pipelinesActifs, true);
    await app.api('PUT', '/api/config', { pipelines_enabled: '0' });
    assert.equal(actif.actif(), false);
  });

  test('une base qui a déjà servi garde ses pipelines à la mise à jour', () => {
    // La migration tranche une fois, sur une colonne encore vide : on la rejoue sur une ligne remise à NULL.
    app.db.prepare('UPDATE local_config SET pipelines_enabled = NULL WHERE id = 1').run();
    app.db.prepare(`INSERT INTO pipeline_run (pipeline_uid, pipeline_name, definition_json, started_at)
      VALUES ('deja', 'Déjà servi', '{}', '2026-12-01T09:00:00.000Z')`).run();
    const chemin = require.resolve('../src/db/schema/39-pipelines-experimental');
    delete require.cache[chemin];
    require(chemin);
    assert.equal(app.db.prepare('SELECT pipelines_enabled FROM local_config WHERE id = 1').get().pipelines_enabled, '1');
    app.db.prepare("DELETE FROM pipeline_run WHERE pipeline_uid = 'deja'").run();
    app.db.prepare("UPDATE local_config SET pipelines_enabled = '0' WHERE id = 1").run();
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur; let page; const erreurs = [];
    const bouton = () => page.locator('#tab-task .subnav [data-vue="pipelines"]');
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 950 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test('décochés : pas de sous-onglet ; cochés dans Réglages, il apparaît sans rechargement et s’ouvre', async () => {
      await page.locator('nav button[data-tab="task"]').click();
      await page.waitForSelector('#tab-task.active');
      await bouton().waitFor({ state: 'hidden' });

      await page.locator('nav button[data-tab="admin"]').click();
      await page.locator('#tab-admin .subnav [data-sub="config"]').click();
      const caseP = page.locator('#sub-config [name="pipelines_enabled"]');
      await caseP.waitFor();
      assert.equal(await caseP.isChecked(), false);
      await caseP.click();
      await page.locator('#sub-config .form-actions [type="submit"]').click();
      await attendreServeur(async () => (await reglage()) === '1', 'le réglage enregistré');

      await page.locator('nav button[data-tab="task"]').click();
      await bouton().waitFor({ state: 'visible' });
      await bouton().click();
      await page.waitForSelector('#tab-task.vue-pipelines');
      await page.waitForSelector('#plListe:not([hidden])');
    });

    test('décochés pendant qu’on les regarde : le sous-onglet part, la liste des sessions revient', async () => {
      await app.api('PUT', '/api/config', { pipelines_enabled: '0' });
      await bouton().waitFor({ state: 'hidden' });
      await page.waitForFunction(() => !document.querySelector('#tab-task').classList.contains('vue-pipelines'));
      assert.deepEqual(erreurs, []);
    });
  });
});
