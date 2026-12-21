'use strict';
/* RÉGLAGES → DONNÉES PARTAGÉES SOUS LA POLITIQUE (secu_action_plan.md, P5) — ce que l'écran dit.
 *
 * Une note partagée qui contient un jeton ne part pas : l'écran le dit (quoi, où, pourquoi), sans jamais montrer le
 * secret, et nomme les catégories que la politique ouvre. Les règles elles-mêmes sont prouvées par
 * `e2e-partage-politique` (deux postes, un vrai dépôt) ; ici, l'écran. Un seul `startApp()`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const {
  startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const JETON = `glpat-${'Zx9Yw8Vu7T'.repeat(3)}`;

describe('Réglages → Données partagées : sous la politique', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let nu;
  const pol = preparerPolitique();
  pol.poser({ partage: { categories: ['notes', 'inconnue'], secrets: 'bloquer' } });

  before(async () => {
    app = await startApp();
    nu = path.join(fs.mkdtempSync(path.join(app.dataDir, 'partage-')), 'donnees.git');
    execFileSync('git', ['init', '--bare', '--initial-branch=main', nu], { stdio: 'ignore' });
    await app.configure({ data_repo_url: nu, data_repo_branch: 'main', data_sync_seconds: '600' });
    const r = await app.api('POST', '/api/data-sync/attach', { url: nu });
    assert.equal(r.status, 200, r.text);
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    await page.context().addCookies([app.cookieLocal()]);   // sous politique, pas de cookie sans amorce (B1)
    await page.goto(app.base);
    await page.waitForSelector('nav button[data-tab="admin"]');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
    pol.retirer();
  });

  test('la note au jeton ne part pas, et l’écran dit pourquoi sans montrer le secret', async () => {
    const { body: note } = await app.api('POST', '/api/notes', { title: 'Avec jeton', content: `clé ${JETON}` });
    await app.api('PUT', `/api/notes/${note.id}`, { shared: 1 });
    await app.api('POST', '/api/data-sync/now', {});
    await attendreServeur(async () => ((await app.api('GET', '/api/data-sync')).body.politique.bloques || []).length > 0, 'l’élément retenu');
    const fichiers = execFileSync('git', ['-C', nu, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' });
    assert.doesNotMatch(fichiers, /avec-jeton/);

    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator('#tab-admin .subnav [data-sub="datasync"]').click();
    await page.waitForSelector('#sub-datasync.active');
    await page.waitForFunction(() => /avec-jeton/.test(document.querySelector('#dataSyncPolitique').textContent));
    const texte = await page.locator('#dataSyncPolitique').textContent();
    assert.match(texte, /notes\/avec-jeton\.md/);
    assert.match(texte, /non envoyé — gitlab/);
    assert.match(texte, /Catégories partagées par la politique de l’organisation : notes/);
    assert.match(texte, /Catégorie inconnue dans la politique, ignorée : « inconnue »/);
    assert.ok(!texte.includes(JETON), 'jamais le secret');
  });
});
