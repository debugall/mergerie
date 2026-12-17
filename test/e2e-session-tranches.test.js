'use strict';
/* LA LISTE DES SESSIONS PAR TRANCHES, dans un vrai navigateur.
 *
 * Deux cents cartes faisaient 7 Mo de HTML et 400 ms d'écran figé à chaque rendu, et la liste se redessine toutes les 3 s
 * tant qu'une session tourne. L'écran en montre donc quarante, puis « Afficher plus ». Ce qui ne doit pas se perdre :
 * la recherche porte sur TOUTES les sessions, et une session qu'on vient chercher (lien, palette, reprise) s'affiche
 * même au-delà de la tranche. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startApp } = require('./helpers/app');

let chromium = null;
let dispo = false;
try {
  ({ chromium } = require('playwright'));
  dispo = fs.existsSync(chromium.executablePath());
} catch { /* playwright absent */ }

const TOTAL = 95;

describe('Sessions : la liste par tranches', { skip: dispo ? false : 'chromium absent — npx playwright install chromium' }, () => {
  let app; let navigateur; let page;
  const cartes = () => page.locator('#taskList .task-row').count();
  const attendreCartes = (n) => page.waitForFunction((x) => document.querySelectorAll('#taskList .task-row').length === x, n);

  before(async () => {
    app = await startApp();
    await app.configure();
    const repo = (await app.api('POST', '/api/repos', { project: 'grp/app', url: 'https://gitlab.test/grp/app' })).body;
    for (let i = 0; i < TOTAL; i++) {
      const n = String(i).padStart(3, '0');
      await app.api('POST', '/api/tasks', { kind: 'code', prompt: `Sonde ${n}`, label: `sonde-${n}`, targets: [{ repo_id: repo.id, branch: `feat/s-${n}` }] });
    }
    await app.api('POST', '/api/tasks', { kind: 'explore', prompt: 'Où est la config ?', targets: [{ repo_id: repo.id, branch: 'main' }] });
    navigateur = await chromium.launch();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await page.locator('#tab-task .subnav [data-kind="code"]').click();
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('quarante cartes, puis « Afficher plus » par quarante jusqu’au bout', async () => {
    await attendreCartes(40);
    const plus = page.locator('#taskList [data-task-plus]');
    assert.match(await plus.textContent(), /40.*55/, 'combien de plus, combien en tout restent');
    await plus.click();
    await attendreCartes(80);
    assert.match(await plus.textContent(), /15.*15/);
    await plus.click();
    await attendreCartes(TOTAL);
    assert.equal(await plus.count(), 0, 'plus rien à afficher : plus de bouton');
  });

  test('changer de sous-onglet repart d’une tranche', async () => {
    await page.locator('#tab-task .subnav [data-kind="explore"]').click();
    await attendreCartes(1);
    await page.locator('#tab-task .subnav [data-kind="code"]').click();
    await attendreCartes(40);
  });

  test('la recherche porte sur toutes les sessions, pas sur la tranche affichée', async () => {
    const affichees = await page.locator('#taskList .task-row').evaluateAll((els) => els.map((e) => e.textContent));
    const absente = Array.from({ length: TOTAL }, (_, i) => `sonde-${String(i).padStart(3, '0')}`).find((l) => !affichees.some((t) => t.includes(l)));
    assert.ok(absente, 'une session hors de la première tranche');
    await page.fill('#taskSearch', absente);
    await page.waitForFunction((l) => {
      const r = document.querySelectorAll('#taskList .task-row');
      return r.length === 1 && r[0].textContent.includes(l);
    }, absente);
    await page.fill('#taskSearch', '');
    await attendreCartes(40);
  });

  test('une session qu’on vient chercher s’affiche même au-delà de la tranche', async () => {
    const montrees = new Set(await page.locator('#taskList .task-row').evaluateAll((els) => els.map((e) => Number(e.dataset.task))));
    const toutes = (await app.api('GET', '/api/tasks')).body.filter((t) => t.kind !== 'explore').map((t) => t.id);
    const loin = toutes.find((id) => !montrees.has(id));
    assert.ok(loin, 'une session hors tranche');
    await page.evaluate((id) => ouvrirSession(id, 'code'), loin);
    await page.waitForSelector(`#taskList .task-row[data-task="${loin}"]`);
    assert.ok(await cartes() > 40, 'la tranche s’est étendue jusqu’à elle');
  });
});
