'use strict';
/* LA MÊME BRANCHE SUR TOUS LES PROJETS D'UNE SESSION, tapée une fois (core/branche-commune.js) : posée là où elle
   existe, le reste inchangé et nommé — en codage (départ ou travail) et en exploration (branche à lire). La question
   passe par la vraie route et le faux GitLab. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Session : une branche pour tous les projets', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; const ids = {}; const erreurs = [];
  const PROJETS = ['grp/un', 'grp/deux', 'grp/trois'];
  const bloc = () => page.locator('#taskBrancheCommune');
  const valeurs = (cls) => page.$$eval(`#targetRows .target-row ${cls}`, (l) => l.map((x) => x.value));

  before(async () => {
    app = await startApp(); await app.configure();
    for (const p of PROJETS) ids[p] = (await app.api('POST', '/api/repos', { url: `https://gitlab.test/${p}`, project: p })).body.id;
    const br = (name) => ({ name, default: name === 'main', commit: { id: 'a'.repeat(40), committed_date: '2026-01-01T00:00:00Z', author_name: 'X' } });
    app.state.branches['grp/un'] = [br('main'), br('release/9')];
    app.state.branches['grp/deux'] = [br('main'), br('release/9')];
    app.state.branches['grp/trois'] = [br('main')];
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1300, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab="task"]').click();
  });
  after(async () => { if (navigateur) await navigateur.close(); if (app) await app.stop(); });

  async function ouvrir(kind) {
    await ongletSessions(page, kind);
    await page.locator('#btnNewTask').click();
    await page.locator('#taskModal').waitFor();
    await bloc().waitFor({ state: 'hidden' });   // un seul projet : rien à généraliser
    await page.evaluate((l) => renderTargetRows(l.map((id) => ({ repo_id: id }))), PROJETS.map((p) => ids[p]));
    await bloc().waitFor();
  }
  const appliquer = async (nom) => {
    await bloc().locator('.bc-nom').fill(nom);
    await bloc().locator('.bc-nom').press('Enter');
    await bloc().locator('.bc-bilan').waitFor();
  };

  test('en codage : la branche de départ là où elle existe, la branche de travail partout', async () => {
    await ouvrir('code');
    await appliquer('release/9');
    assert.equal(await page.locator('#taskModal').isVisible(), true, 'Entrée n’envoie pas le formulaire');
    assert.deepEqual(await valeurs('.t-base'), ['release/9', 'release/9', '']);
    assert.match(await bloc().locator('.bc-bilan').innerText(), /2 dépôts sur 3.*N'existe pas dans : grp\/trois/s);

    await bloc().locator('.bc-role').selectOption('travail');
    await bloc().locator('.bc-nom').fill('feature/commune');
    await bloc().locator('.bc-poser').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#targetRows .target-row .t-branch')].every((c) => c.value === 'feature/commune'));
    // Un choix, pas une proposition : le libellé ne le réécrit pas.
    await page.locator('#taskForm [name="label"]').fill('Autre titre');
    assert.deepEqual(await valeurs('.t-branch'), Array(3).fill('feature/commune'));
    assert.deepEqual(await valeurs('.t-base'), ['release/9', 'release/9', ''], 'le départ n’a pas bougé');

    await page.locator('#taskPrompt').fill('Migre tout');
    await page.locator('#taskSubmitOnly').click();
    await page.waitForSelector('#taskModal', { state: 'hidden' });
    const cibles = app.db.prepare('SELECT repo_id, branch, base_branch FROM task_target ORDER BY repo_id').all();
    assert.deepEqual(cibles.map((c) => [c.branch, c.base_branch || '']),
      [['feature/commune', 'release/9'], ['feature/commune', 'release/9'], ['feature/commune', '']]);
  });

  test('en exploration : la branche à lire, sans choix du rôle', async () => {
    await ouvrir('explore');
    assert.equal(await bloc().locator('.bc-role').isVisible(), false);
    assert.equal(await bloc().locator('.bc-nom').inputValue(), '', 'le nom de la session d’avant ne reste pas');
    await appliquer('release/9');
    assert.deepEqual(await valeurs('.t-branch'), ['release/9', 'release/9', '']);
    await page.locator('#taskCancel').click();
  });

  test('aucune erreur JavaScript', () => assert.deepEqual(erreurs, []));
});
