'use strict';
/* LES CARTES DE SESSION, UNE FOIS RENDUES (public/js/ecrans/sessions/cartes.js), dans un vrai navigateur.
 *
 * Trois règles valent pour les cinq familles de cartes, et aucune ne se prouve par l'API :
 *   — un seul bouton principal par carte, et c'est le geste attendu : « Relancer » en bleu au-dessus de « Confirmer »
 *     envoyait l'œil sur le mauvais bouton ;
 *   — les actions secondaires restent des icônes dans la colonne, chacune NOMMÉE pour un lecteur d'écran : pas de
 *     menu « ⋯ » ;
 *   — les cartes restent entières, quel que soit leur nombre : aucun repli, aucun bouton pour replier. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');
const { cliquerAction } = require('./helpers/cartes');

const { dispo } = navigateurDispo();

describe('Cartes de session : bouton principal, icônes nommées, cartes entières', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repo;
  const ids = [];
  const erreurs = [];
  const carte = (id) => `#taskList .task-row[data-task="${id}"]`;
  const creer = async (n) => {
    const r = await app.api('POST', '/api/tasks', { kind: 'code', prompt: `Sonde ${n}\nligne 2\nligne 3\nligne 4`, label: `sonde-${n}`, targets: [{ repo_id: repo.id, branch: `feat/s-${n}` }] });
    ids.push(r.body.id);
  };
  const ouvrir = async () => {
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    await page.waitForFunction((n) => document.querySelectorAll('#taskList .task-row').length === n, ids.length);
  };

  before(async () => {
    app = await startApp();
    await app.configure();
    repo = (await app.api('POST', '/api/repos', { project: 'grp/app', url: 'https://gitlab.test/grp/app' })).body;
    for (let i = 0; i < 3; i++) await creer(i);
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
    page.on('pageerror', (e) => erreurs.push(String(e)));
    await page.goto(app.base);
    await ouvrir();
  });
  after(async () => { if (navigateur) await navigateur.close(); if (app) await app.stop(); });

  test('chaque carte n’a qu’un bouton principal', async () => {
    const forts = await page.$$eval('#taskList .task-row', (cs) => cs.map((c) => [...c.querySelectorAll('.btn-primary')].filter((b) => !b.closest('[hidden]')).length));
    assert.deepEqual(forts, [1, 1, 1]);
    assert.match(await page.locator(`${carte(ids[0])} .ta-work .btn-primary`).textContent(), /Lancer/);
  });

  test('les actions secondaires sont des icônes dans la colonne, nommées, et le geste part : pas de menu « ⋯ »', async () => {
    const c = carte(ids[0]);
    assert.equal(await page.locator('#tab-task [data-sess-plus], #tab-task .sess-plus').count(), 0);
    const icones = page.locator(`${c} .task-actions .ta-meta button`);
    assert.ok(await icones.count() >= 4, 'modifier, dupliquer, masquer, supprimer… restent en vue');
    assert.equal(await page.locator(`${c} [data-tedit]`).isVisible(), true);
    assert.equal(await page.locator(`${c} [data-tdel]`).isVisible(), true);
    const noms = await icones.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') || b.textContent.trim()));
    assert.ok(noms.every((n) => n.length > 3), `aucune icône sans nom : ${noms.join(' | ')}`);
    await cliquerAction(page.locator(`${c} [data-tedit]`));
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal', { state: 'hidden' });
  });

  test('aucun bouton visible de l’écran n’est sans nom pour un lecteur d’écran', async () => {
    const muets = await page.$$eval('#tab-task button', (bs) => bs
      .filter((b) => b.offsetParent && !b.textContent.trim() && !b.getAttribute('aria-label'))
      .map((b) => b.outerHTML.slice(0, 120)));
    assert.deepEqual(muets, []);
  });

  test('au-delà de huit sessions, les cartes restent entières : ni repli, ni bouton pour replier', async () => {
    const avant = await page.locator(carte(ids[1])).evaluate((el) => el.getBoundingClientRect().height);
    for (let i = 3; i < 10; i++) await creer(i);
    await page.reload();
    await ouvrir();
    assert.equal(await page.locator('#cartesMode, #taskList [data-sess-repli], #taskList .task-row.is-repliee').count(), 0);
    assert.equal(await page.locator(carte(ids[1])).evaluate((el) => el.getBoundingClientRect().height), avant);
    // Toutes les actions de la colonne restent en vue, pas seulement le bouton principal.
    assert.ok(await page.locator(`${carte(ids[1])} .ta-work .btn:visible`).count() >= 1);
  });

  /* LA RÈGLE DU BOUTON PRINCIPAL, sur une carte qui attend quelqu'un. La frise pose « Continuer » dans le corps de
     la carte ; la colonne garde « Relancer ». On pose cette carte telle que les rendus la produisent — la règle lit
     le DOM rendu, pas l'état de la session — et on vérifie qui garde le bleu. */
  test('une carte qui attend quelqu’un : son geste garde seul le bleu, « Relancer » passe en secondaire', async () => {
    await page.evaluate(() => {
      document.querySelector('#taskList').insertAdjacentHTML('afterbegin', `<div class="card task-row" data-task="99999">
        <div><div class="title">sonde</div><button type="button" class="btn btn-sm btn-primary frise-continuer" id="sondeContinuer">Continuer</button></div>
        <div class="task-actions"><div class="ta-work"><button class="btn btn-primary" id="sondeRelancer">Relancer</button></div></div>
      </div>`);
    });
    await page.waitForFunction(() => !document.querySelector('#sondeRelancer').classList.contains('btn-primary'));
    assert.equal(await page.locator('#sondeContinuer').evaluate((b) => b.classList.contains('btn-primary')), true);
    await page.evaluate(() => document.querySelector('#taskList .task-row[data-task="99999"]').remove());
  });

  test('aucune erreur JavaScript pendant le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
