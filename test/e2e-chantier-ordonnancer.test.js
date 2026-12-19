'use strict';
/* CHANTIER → « ORDONNANCER » — le plan Jira devient une action du chantier.
 *
 * Depuis la page d'un chantier, « Ordonnancer » ouvre un plan neuf déjà rempli de ce que le chantier sait (epics, tickets
 * de sa photo, pages Confluence, dépôts de son périmètre), rattaché à lui ; les décisions du chantier entrent dans le
 * prompt du plan. Un plan créé sans chantier en reçoit un, léger, nommé d'après lui ; un plan d'avant la règle aussi, au
 * démarrage — et le rattrapage se rejoue sans rien créer de plus. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const etat = (nom, cat) => ({ name: nom, statusCategory: { key: cat } });

describe('Chantier → Ordonnancer : un plan Jira prérempli, rattaché, avec les décisions', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let idRepo; let ws;
  const erreurs = [];
  const chantiersDb = () => app.db.prepare('SELECT uid, name, criteria_json FROM workspace ORDER BY created_at').all();

  before(async () => {
    app = await startApp();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'ordo-')));
    app.state.branches['grp/app'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: repo.mainSha } }];
    const commun = { project: { key: 'PROJ', name: 'Boutique' }, updated: '2026-09-10T10:00:00.000+0000', issuetype: { name: 'Story' } };
    const epic = { key: 'PROJ-200', fields: { summary: 'Facturation 2026', issuetype: { name: 'Epic', hierarchyLevel: 1 } } };
    app.state.jiraIssues['PROJ-200'] = { key: 'PROJ-200', fields: { ...commun, status: etat('À faire', 'new'), summary: 'Facturation 2026', issuetype: { name: 'Epic', hierarchyLevel: 1 } } };
    app.state.jiraIssues['PROJ-20'] = { key: 'PROJ-20', fields: { ...commun, status: etat('En cours', 'indeterminate'), summary: 'Paiement en trois fois', parent: epic }, comments: [] };
    app.state.jiraIssues['PROJ-21'] = { key: 'PROJ-21', fields: { ...commun, status: etat('À faire', 'new'), summary: 'Avoir sur facture', parent: epic }, comments: [] };
    app.state.jiraIssues['PROJ-30'] = { key: 'PROJ-30', fields: { ...commun, status: etat('À faire', 'new'), summary: 'Relance client' }, comments: [] };
    app.state.confluencePages['4242'] = { title: 'Règles TVA', storage: '<p>Le taux réduit.</p>' };
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    idRepo = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;
    const forge = app.db.prepare('SELECT forge FROM repo WHERE id = ?').get(idRepo).forge || 'gitlab';

    ws = (await app.api('POST', '/api/workspaces', { name: 'Facturation', goal: 'Les avoirs', criteria: { epics: ['PROJ-200'], repos: [`${forge}/grp/app`] } })).body;
    await app.api('POST', `/api/workspaces/${ws.uid}/pages`, { url: `${app.gitlabUrl}/wiki/spaces/DEV/pages/4242/Regles-TVA` });
    await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Montants en centimes', body: 'jamais de flottants' });
    const r = await app.api('POST', `/api/workspaces/${ws.uid}/refresh-tickets`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('« Ordonnancer » ouvre un plan prérempli et rattaché ; les décisions du chantier sont dans son prompt', async () => {
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.locator(`#chantierListe [data-chantier="${ws.uid}"]`).click();
    await page.locator('#chantierOrdonnancer').click();
    await page.waitForSelector('#chantierPlan:not([hidden]) #jiraPlanForm');
    await page.waitForFunction(() => document.querySelector('#jiraPlanLabel') && document.querySelector('#jiraPlanLabel').value === 'Facturation');
    assert.equal(await page.locator('#jiraPlanEpic').inputValue(), 'PROJ-200', 'les epics du chantier');
    const coches = await page.locator('[data-plan-ticket]:checked').evaluateAll((els) => els.map((e) => e.dataset.planTicket).sort());
    assert.deepEqual(coches, ['PROJ-20', 'PROJ-21'], 'les tickets de sa photo, sans relire Jira');
    assert.equal(await page.locator('#jiraPlanForm .jira-spec-url').count(), 1, 'sa page Confluence');
    assert.equal(await page.locator(`[data-plan-repo="${idRepo}"]`).isChecked(), true, 'le dépôt de son périmètre');

    await page.locator('#jiraPlanPrepare').click();
    await page.waitForSelector('#jiraPlanPrompt');
    const prompt = await page.locator('#jiraPlanPrompt').inputValue();
    assert.match(prompt, /Montants en centimes/, 'la décision du chantier est transmise');
    assert.match(prompt, /Règles TVA/, 'la page aussi');

    const p = app.db.prepare('SELECT * FROM jira_plan ORDER BY id DESC LIMIT 1').get();
    const vue = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(vue.contenu.plans.some((x) => x.id === p.id), 'le plan est sur la page du chantier');
    assert.equal(chantiersDb().length, 1, 'aucun chantier créé à côté');
    assert.deepEqual(erreurs, []);
  });

  test('un plan ne se crée que dans un chantier : sans, refusé et rien d’écrit ; avec, rattaché à la main', async () => {
    const plans = () => app.db.prepare('SELECT COUNT(*) c FROM jira_plan').get().c;
    const avant = plans();
    for (const workspace_uid of [undefined, '', 'inconnu']) {
      const r = await app.api('POST', '/api/jira/plans', { label: 'Hors chantier', ticket_keys: ['PROJ-30'], repo_ids: [idRepo], workspace_uid });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.match(r.body.error, /chantier/i);
    }
    assert.equal(plans(), avant, 'rien d’écrit');
    const autre = (await app.api('POST', '/api/workspaces', { name: 'Relances' })).body;
    const p = (await app.api('POST', '/api/jira/plans', { label: 'Relances', ticket_keys: ['PROJ-30'], repo_ids: [idRepo], workspace_uid: autre.uid })).body;
    assert.deepEqual(p.chantiers.map((c) => c.uid), [autre.uid], 'rattaché sans clé commune : par un lien');
  });

  test('au démarrage, un plan d’avant la règle reçoit son chantier ; le rattrapage se rejoue sans rien créer', async () => {
    const d = new Date().toISOString();
    const { lastInsertRowid: id } = app.db.prepare(`INSERT INTO jira_plan (uid, label, epic_key, epic_keys_json, ticket_keys_json, confluence_json, repo_ids_json, branches_json,
        complement, include_comments, ask_questions, status, inputs_at, created_at, updated_at)
      VALUES ('ancien-plan', 'Relances', 'PROJ-900', '["PROJ-900"]', '[]', '[]', '[]', '{}', '', 0, 1, 'draft', ?, ?, ?)`).run(d, d, d);
    const chantiers = require('../src/notes/chantiers');
    assert.equal(chantiers.rattacherPlansOrphelins(), 1);
    const w = chantiersDb().find((x) => JSON.parse(x.criteria_json).epics.includes('PROJ-900'));
    assert.equal(w.name, 'Relances (2)', 'le nom est pris : un suffixe, pas une erreur');
    assert.deepEqual(chantiers.chantiersDuPlan(id).map((x) => x.uid), [w.uid]);
    assert.equal(chantiers.rattacherPlansOrphelins(), 0, 'rejouable');

    /* Deux orphelins sur la même epic : le chantier créé pour le premier capte le second par ses critères — le
       rattrapage résout chaque chantier une fois et tient compte de ceux qu'il crée, il n'en fait pas deux. */
    const orphelin = (uid) => app.db.prepare(`INSERT INTO jira_plan (uid, label, epic_key, epic_keys_json, ticket_keys_json, confluence_json, repo_ids_json, branches_json,
        complement, include_comments, ask_questions, status, inputs_at, created_at, updated_at)
      VALUES (?, 'Facturation', 'PROJ-950', '["PROJ-950"]', '[]', '[]', '[]', '{}', '', 0, 1, 'draft', ?, ?, ?)`).run(uid, d, d, d).lastInsertRowid;
    const a = orphelin('orphelin-a'); const b = orphelin('orphelin-b');
    assert.equal(chantiers.rattacherPlansOrphelins(), 1, 'un seul chantier pour les deux');
    const [wa] = chantiers.chantiersDuPlan(a);
    assert.deepEqual(chantiers.chantiersDuPlan(b).map((x) => x.uid), [wa.uid]);
    await attendreServeur(async () => (await app.api('GET', `/api/jira/plans/${id}`)).body.chantiers.length === 1, 'le plan s’ouvre avec son chantier');
  });
});
