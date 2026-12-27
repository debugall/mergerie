'use strict';
/* DEV IA — LE FILTRE D'ÉTAT DE LA LISTE, dans un vrai navigateur.
 *
 * La liste se trie par date : une session préparée et jamais lancée finit sous les terminées. Quatre boutons —
 * Toutes · À lancer · En cours · Terminées — chacun avec son compte ; « À lancer » ne montre que ce qui n'a pas
 * démarré. Le choix est retenu au rechargement, arriver sur une session précise le lève, et un état sans session
 * le dit au lieu de proposer « crée ta première session ». */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Dev IA — le filtre d’état de la liste', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page;
  const erreurs = [];
  const ids = {};
  const carte = (id) => `#taskList .card[data-task="${id}"]`;
  const bouton = (v) => page.locator(`#taskEtatFiltre [data-task-etat="${v}"]`);
  const compte = async (v) => Number((await bouton(v).locator('.task-etat-n').textContent()).trim());
  const montrees = () => page.$$eval('#taskList .card[data-task]', (cs) => cs.map((c) => Number(c.dataset.task)).sort((a, b) => a - b));
  const tri = (...noms) => noms.map((n) => ids[n]).sort((a, b) => a - b);
  // Seules ces cartes, et toutes : la liste s'est stabilisée sur l'état voulu.
  const attendre = (...noms) => page.waitForFunction((voulus) => {
    const vus = [...document.querySelectorAll('#taskList .card[data-task]')].map((c) => Number(c.dataset.task)).sort((a, b) => a - b);
    return JSON.stringify(vus) === JSON.stringify(voulus);
  }, tri(...noms));
  const allerCodage = async () => { await page.locator('nav button[data-tab="task"]').click(); await ongletSessions(page, 'code'); };

  before(async () => {
    app = await startApp();
    await app.configure();
    const repo = (await app.api('POST', '/api/repos', { project: 'grp/app', url: 'https://gitlab.test/grp/app' })).body.id;
    const creer = async (nom, statut) => {
      const r = await app.api('POST', '/api/tasks', { kind: 'code', label: nom, prompt: `Session ${nom}`, targets: [{ repo_id: repo, branch: `feat/${nom}` }] });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      ids[nom] = r.body.id;
      if (statut !== 'new') {
        app.db.prepare('UPDATE task SET status = ? WHERE id = ?').run(statut, r.body.id);
        app.db.prepare('UPDATE task_target SET status = ? WHERE task_id = ?').run(statut, r.body.id);
      }
    };
    // La session à lancer est la PLUS ANCIENNE : c'est elle que les terminées enfouissent.
    await creer('preparee', 'new');
    await creer('poussee', 'pushed');
    await creer('finie', 'done');
    await creer('question', 'needs_input');
    await creer('plan', 'planned');
    await creer('erreur', 'error');
    await creer('commit', 'committed');
    nav = await lancerNavigateur();
    page = await (await nav.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await allerCodage();
    await page.waitForSelector(carte(ids.preparee));
  });
  after(async () => {
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  test('quatre boutons, chacun avec son compte ; « À lancer » ne montre que ce qui n’a pas démarré', async () => {
    await page.waitForSelector('#taskEtatFiltre:not([hidden]) [data-task-etat="a_lancer"]');
    assert.deepEqual(await page.$$eval('#taskEtatFiltre [data-task-etat]', (bs) => bs.map((b) => b.dataset.taskEtat)), ['toutes', 'a_lancer', 'en_cours', 'terminees']);
    assert.deepEqual([await compte('toutes'), await compte('a_lancer'), await compte('en_cours'), await compte('terminees')], [7, 1, 4, 2]);
    assert.equal(await bouton('toutes').getAttribute('aria-pressed'), 'true');

    await bouton('a_lancer').click();
    await attendre('preparee');
    assert.equal(await bouton('a_lancer').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('mergerie_task_etat')), 'a_lancer');
    // Les comptes ne bougent pas avec le choix : ils disent ce qu'il y a derrière chaque bouton.
    assert.deepEqual([await compte('toutes'), await compte('terminees')], [7, 2]);

    // « En cours » : tout ce qui a démarré sans être fini — question, plan à approuver, erreur, commit à pousser.
    await bouton('en_cours').click();
    await attendre('question', 'plan', 'erreur', 'commit');
    await bouton('terminees').click();
    await attendre('poussee', 'finie');
    await bouton('toutes').click();
    await attendre('preparee', 'poussee', 'finie', 'question', 'plan', 'erreur', 'commit');
  });

  test('le choix est retenu au rechargement de la page', async () => {
    await bouton('a_lancer').click();
    await attendre('preparee');
    await page.reload();
    await allerCodage();
    await page.waitForSelector('#taskEtatFiltre [data-task-etat="a_lancer"][aria-pressed="true"]');
    await attendre('preparee');
  });

  test('il se combine avec la recherche, et un état sans session le dit avec « Tout afficher »', async () => {
    await bouton('terminees').click();
    await attendre('poussee', 'finie');
    await page.locator('#taskSearch').fill('finie');
    await attendre('finie');
    await page.locator('#taskSearch').fill('');
    await attendre('poussee', 'finie');
    // La session à lancer part : il n'en reste aucune dans cet état.
    await bouton('a_lancer').click();
    await attendre('preparee');
    app.db.prepare("UPDATE task SET status = 'done' WHERE id = ?").run(ids.preparee);
    app.db.prepare("UPDATE task_target SET status = 'done' WHERE task_id = ?").run(ids.preparee);
    await page.evaluate(() => loadTasks());
    await page.waitForSelector('#taskList .task-etat-vide');
    assert.deepEqual(await montrees(), []);
    assert.equal(await compte('a_lancer'), 0);
    assert.equal(await page.locator('#taskList [data-empty-act="new-task"]').count(), 0, 'pas l’écran « crée ta première session » : des sessions existent');
    await page.locator('#taskList .task-etat-vide [data-task-etat="toutes"]').click();
    await attendre('preparee', 'poussee', 'finie', 'question', 'plan', 'erreur', 'commit');
    assert.equal(await page.evaluate(() => localStorage.getItem('mergerie_task_etat')), 'toutes');
  });

  test('arriver sur une session précise lève le filtre qui la cacherait', async () => {
    await bouton('a_lancer').click();
    await page.waitForSelector('#taskList .task-etat-vide');
    await page.evaluate((id) => revelerSession(id), ids.finie);
    await page.waitForSelector(carte(ids.finie));
    assert.equal(await bouton('toutes').getAttribute('aria-pressed'), 'true');
  });

  test('sans objet sous « Question libre » et « Récurrentes » : le filtre disparaît ; aucune erreur JavaScript', async () => {
    await ongletSessions(page, 'ask');
    await page.waitForSelector('#taskEtatFiltre[hidden]', { state: 'attached' });
    await ongletSessions(page, 'code');
    await page.waitForSelector('#taskEtatFiltre:not([hidden])');
    assert.deepEqual(erreurs, []);
  });
});
