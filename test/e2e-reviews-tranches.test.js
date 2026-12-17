'use strict';
/* LES LISTES DE REVIEWS PAR TRANCHES, dans un vrai navigateur.
 *
 * Mille merge requests à traiter faisaient 5 Mo de HTML et 600 ms d'écran figé à chaque rendu. L'écran en montre cinquante,
 * puis « Afficher plus ». Ce qui ne doit pas se perdre : la recherche porte sur toute la file, « Reviewer » vise toute la
 * liste filtrée et pas seulement les cartes affichées, et une merge request qu'on vient ouvrir se montre même au-delà. */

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

const A_TRAITER = 120;
const REVIEWEES = 70;

describe('Reviews : les listes par tranches', { skip: dispo ? false : 'chromium absent — npx playwright install chromium' }, () => {
  let app; let navigateur; let page;
  const attendre = (sel, n) => page.waitForFunction(([s, x]) => document.querySelectorAll(s).length === x, [sel, n]);

  before(async () => {
    app = await startApp();
    await app.configure();
    const repo = (await app.api('POST', '/api/repos', { project: 'grp/app', url: 'https://gitlab.test/grp/app' })).body;
    const ins = app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, updated_at)
      VALUES (?, ?, ?, ?, 'main', ?, ?)`);
    const maintenant = Date.now();
    for (let i = 0; i < A_TRAITER; i++) {
      ins.run(repo.id, 1000 + i, `Tranche ${String(i).padStart(3, '0')}`, `feat/t-${i}`, 'to_review', new Date(maintenant - i * 60000).toISOString());
    }
    for (let i = 0; i < REVIEWEES; i++) {
      ins.run(repo.id, 2000 + i, `Revue ${String(i).padStart(3, '0')}`, `feat/r-${i}`, 'reviewed', new Date(maintenant - i * 60000).toISOString());
    }
    navigateur = await chromium.launch();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
    await page.addInitScript(() => { try { localStorage.setItem('aidevtools_seg', 'to_review'); } catch { /* ignore */ } });
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('cinquante cartes à traiter, « Reviewer » compte toute la file, « Afficher plus » jusqu’au bout', async () => {
    await attendre('#toReviewList .card[data-id]', 50);
    const plus = page.locator('#toReviewList [data-mr-plus]');
    assert.match(await plus.textContent(), /50.*70/);
    await page.waitForFunction((n) => (document.querySelector('#btnReviewLabel').textContent || '').includes(String(n)), A_TRAITER);
    await plus.click();
    await attendre('#toReviewList .card[data-id]', 100);
    await plus.click();
    await attendre('#toReviewList .card[data-id]', A_TRAITER);
    assert.equal(await plus.count(), 0);
  });

  test('la recherche porte sur toute la file', async () => {
    await page.fill('#searchReview', 'Tranche 117');
    await page.waitForFunction(() => {
      const c = document.querySelectorAll('#toReviewList .card[data-id]');
      return c.length === 1 && c[0].textContent.includes('Tranche 117');
    });
    await page.fill('#searchReview', '');
    await attendre('#toReviewList .card[data-id]', 50);
  });

  test('les reviewées par tranche, et un rapport ouvert au-delà s’y montre', async () => {
    await page.locator('.segmented [data-seg="reviewed"]').click();
    await attendre('#reportList .card[data-id]', 50);
    const montrees = new Set(await page.locator('#reportList .card[data-id]').evaluateAll((els) => els.map((e) => Number(e.dataset.id))));
    const toutes = (await app.api('GET', '/api/mrs?status=reviewed')).body.map((m) => m.id);
    const loin = toutes.find((id) => !montrees.has(id));
    assert.ok(loin, 'une merge request hors tranche');
    await page.evaluate((id) => navMrReport(id), loin);
    await page.waitForSelector(`#reportList .card.active[data-id="${loin}"]`);
  });
});
