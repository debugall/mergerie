'use strict';
/* LES PIPELINES SONT LÀ POUR TOUS : plus de case « fonction expérimentale » dans Réglages → Général.
 *
 * Base neuve : `/api/status` les dit actifs, et Dev IA → Pipelines est le DERNIER sous-onglet. Un poste qui avait
 * laissé l'ancienne case décochée les retrouve à la mise à jour (`46-pipelines-disponibles`), et ne peut plus les
 * couper lui-même. Seule la politique de l'organisation les coupe (`e2e-politique-*`) ; ce que la coupure arrête
 * côté serveur — un déclencheur armé qui ne part plus — est prouvé dans `pipeline-declencheurs`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Pipelines, disponibles pour tous', () => {
  let app;
  const statut = async () => (await app.api('GET', '/api/status')).body;
  const reglage = async () => (await app.api('GET', '/api/config')).body.pipelines_enabled;

  before(async () => { app = await startApp(); });
  after(async () => { if (app) await app.stop(); });

  test('actifs sur une base neuve, sans rien cocher', async () => {
    assert.equal(await reglage(), '1');
    assert.equal((await statut()).pipelinesActifs, true);
    assert.equal(require('../src/jobs/pipeline/actif').actif(), true);
  });

  test('le poste ne les coupe plus : « 0 » envoyé aux réglages reste sans effet', async () => {
    assert.equal((await app.api('PUT', '/api/config', { pipelines_enabled: '0' })).status, 200);
    assert.equal(await reglage(), '1');
    assert.equal((await statut()).pipelinesActifs, true);
  });

  test('un poste qui les avait laissés décochés les retrouve à la mise à jour — déclencheurs désarmés', () => {
    // La base d'avant : la case expérimentale décochée, avec un pipeline resté armé et un lancement en attente.
    const maintenant = new Date().toISOString();
    app.db.prepare(`INSERT INTO pipeline (uid, name, definition_json, enabled, trigger_json, created_at, updated_at)
      VALUES ('arme-avant', 'Armé avant', '{}', 1, ?, ?, ?)`).run(JSON.stringify({ vu: 3, en_attente: { par: 'horaire' } }), maintenant, maintenant);
    app.db.prepare("UPDATE local_config SET pipelines_enabled = '0' WHERE id = 1").run();
    assert.equal(require('../src/jobs/pipeline/actif').actif(), false, 'c’est bien cette colonne qui coupait');
    const chemin = require.resolve('../src/db/schema/46-pipelines-disponibles');
    delete require.cache[chemin];
    require(chemin);
    assert.equal(app.db.prepare('SELECT pipelines_enabled FROM local_config WHERE id = 1').get().pipelines_enabled, '1');
    assert.equal(require('../src/jobs/pipeline/actif').actif(), true);
    // Rien ne repart tout seul : désarmé, le lancement en attente oublié, le reste de son état gardé.
    const lire = () => app.db.prepare("SELECT enabled, trigger_json FROM pipeline WHERE uid = 'arme-avant'").get();
    assert.equal(lire().enabled, 0);
    assert.deepEqual(JSON.parse(lire().trigger_json), { vu: 3, en_attente: null });
    // Une seule fois : réarmé à la main, un redémarrage ne le désarme plus.
    app.db.prepare("UPDATE pipeline SET enabled = 1 WHERE uid = 'arme-avant'").run();
    delete require.cache[chemin];
    require(chemin);
    assert.equal(lire().enabled, 1);
    app.db.prepare("DELETE FROM pipeline WHERE uid = 'arme-avant'").run();
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur; let page; const erreurs = [];
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 950 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test('Dev IA → Pipelines : le dernier sous-onglet, visible d’office, et il s’ouvre', async () => {
      await page.locator('nav button[data-tab="task"]').click();
      await page.waitForSelector('#tab-task.active');
      const bouton = page.locator('#tab-task .subnav [data-vue="pipelines"]');
      await bouton.waitFor({ state: 'visible' });
      const dernier = await page.$eval('#tab-task .subnav', (n) => [...n.querySelectorAll('button')].filter((b) => !b.hidden).pop().dataset.vue);
      assert.equal(dernier, 'pipelines', 'en dernière position');
      await bouton.click();
      await page.waitForSelector('#tab-task.vue-pipelines');
      await page.waitForSelector('#plListe:not([hidden])');
    });

    test('Réglages → Général : plus de case ni de section « Fonctions expérimentales »', async () => {
      await page.locator('nav button[data-tab="admin"]').click();
      await page.locator('#tab-admin .subnav [data-sub="config"]').click();
      await page.waitForSelector('#sub-config .form-actions [type="submit"]');
      assert.equal(await page.locator('[name="pipelines_enabled"]').count(), 0);
      assert.doesNotMatch(await page.locator('#sub-config').innerText(), /expérimentale/i);
      assert.deepEqual(erreurs, []);
    });
  });
});
