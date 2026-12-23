'use strict';
/* LE TICKET JIRA D'UNE SESSION DE CODAGE, EN LIEN SUR SA CARTE.
   Le ticket est connu par la création (`jira_key`) ou par la branche ; sans URL Jira configurée, aucun lien. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Sessions de codage : le lien vers le ticket Jira', () => {
  let app; let repoId; let navigateur; let page;
  const erreurs = [];
  const ligne = async (id) => (await app.api('GET', '/api/tasks')).body.find((x) => x.id === id);

  before(async () => {
    app = await startApp();
    repoId = (await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/app', project: 'grp/app' })).body.id;
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  test('la route donne la clé et l’URL : par la création, par la branche, et rien sans Jira configuré', async () => {
    const parCle = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Corrige', jira_key: 'proj-42', targets: [{ repo_id: repoId, branch: 'ai/correctif' }],
    })).body;
    const parBranche = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute', targets: [{ repo_id: repoId, branch: 'feature/ABC-7-ajout' }],
    })).body;
    const sans = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Rien', targets: [{ repo_id: repoId, branch: 'ai/sans-ticket' }],
    })).body;
    assert.equal((await ligne(parCle.id)).ticket_key, 'PROJ-42');
    assert.equal((await ligne(parCle.id)).ticket_url, null, 'pas d’URL Jira : pas de lien');
    await app.configure({ jira_url: 'https://jira.test', jira_email: 'moi@test', jira_token: 'x' });
    assert.equal((await ligne(parCle.id)).ticket_url, 'https://jira.test/browse/PROJ-42');
    assert.equal((await ligne(parBranche.id)).ticket_url, 'https://jira.test/browse/ABC-7', 'la clé lue dans la branche');
    assert.equal((await ligne(sans.id)).ticket_url, null);
  });

  test('la carte porte le lien, qui s’ouvre ailleurs', { skip: dispo ? false : MSG_NAVIGATEUR }, async () => {
    const id = (await app.api('GET', '/api/tasks')).body.find((x) => x.ticket_key === 'PROJ-42').id;
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    const lien = page.locator(`#taskList .task-row[data-task="${id}"] a.task-jira`);
    await lien.waitFor();
    assert.equal(await lien.getAttribute('href'), 'https://jira.test/browse/PROJ-42');
    assert.equal(await lien.getAttribute('target'), '_blank');
    assert.match(await lien.textContent(), /PROJ-42/);
    assert.deepEqual(erreurs, []);
  });
});
