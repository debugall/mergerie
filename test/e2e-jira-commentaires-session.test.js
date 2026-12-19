'use strict';
/* MODALE DE SESSION — LES COMMENTAIRES D'UN TICKET, À COCHER POUR LA DEMANDE.
 *
 * Le contexte d'un ticket n'emporte que le commentaire « #tech » ; les autres se choisissent.
 * Prouvé dans un vrai navigateur, par les trois chemins qui remplissent la demande depuis un
 * ticket — « Récupérer » dans la modale, « Faire coder » depuis le ticket, et hors dépôt — :
 * le bouton dit combien il y en a, le « #tech » est coché et grisé, le filtre masque sans
 * décocher, cocher écrit le bloc juste avant le `---` du ticket, décocher le retire, les lignes
 * `&&>` n'en sortent jamais, et ce qui est coché part avec la session. Un seul `startApp()`. */

const fs = require('node:fs');
const path = require('node:path');
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { ongletDe, ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Session — les commentaires du ticket, à cocher', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page;
  const erreurs = [];

  const fermerModales = () => page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
  const ouvrir = async (kind) => {
    await fermerModales();
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, kind);
    await page.waitForFunction((k) => document.querySelector(`#tab-task .subnav [data-kind="${k}"]`).classList.contains('active'), ongletDe(kind));
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
  };
  const prompt = () => page.locator('#taskPrompt').inputValue();
  const cocher = (texte) => page.locator('#taskJiraComments .task-jira-com-item', { hasText: texte }).locator('input').click();
  const compte = () => app.db.prepare('SELECT COUNT(*) c FROM task').get().c;

  before(async () => {
    app = await startApp();
    const r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'api-')));
    await app.api('POST', '/api/repos', { url: r.url, project: 'grp/api-core' });
    const para = (...t) => ({ type: 'paragraph', content: t.map((x) => ({ type: 'text', text: x })) });
    const doc = (...p) => ({ type: 'doc', version: 1, content: p });
    const com = (qui, quand, ...p) => ({ author: { displayName: qui }, created: quand, body: doc(...p) });
    app.state.jiraIssues['PROJ-7'] = {
      key: 'PROJ-7',
      fields: {
        summary: 'Export CSV', status: { name: 'À faire', statusCategory: { key: 'new' } }, issuetype: { name: 'Bug' },
        description: doc(para('L’export CSV coupe les accents.')),
        comment: { comments: [
          com('Alex', '2026-09-01T09:00:00.000+0000', para('#tech Encoder en UTF-8 avec BOM.')),
          com('QA', '2026-09-02T09:00:00.000+0000', para('Reproduit seulement en préprod.')),
          com('PO', '2026-09-03T09:00:00.000+0000', para('Décision : on garde le séparateur point-virgule.'), para('&&> consigne qui ne sort pas')),
          com('Robot', '2026-09-04T09:00:00.000+0000', para('&&> rien d’autre')),
          // Long, avec une capture embarquée : rendu entier, repliable, l'image en vignette.
          com('Support', '2026-09-05T09:00:00.000+0000',
            ...Array.from({ length: 12 }, (_, i) => para(`Ligne ${i + 1} du diagnostic.`)),
            { type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: 'x', alt: 'ecran-csv.png' } }] },
            para('Fin du diagnostic : la dernière ligne.')),
        ] },
        attachment: [{ id: '7001', filename: 'ecran-csv.png', mimeType: 'image/png', size: 10 }],
      },
    };
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });
  after(async () => {
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  test('le serveur rend les commentaires nettoyés, le « #tech » marqué, sans appel de plus', async () => {
    const d = (await app.api('POST', '/api/jira/fetch', { key: 'PROJ-7' })).body;
    assert.deepEqual(d.comments.map((c) => [c.author, c.tech]), [['Alex', true], ['QA', false], ['PO', false], ['Support', false]], 'un commentaire vide après nettoyage disparaît');
    assert.match(d.comments[3].body, /!\[ecran-csv\.png\]\(\/api\/jira\/attachment\/7001\)/, 'l’image embarquée pointe sur le proxy');
    assert.doesNotMatch(JSON.stringify(d.comments), /&&>/);
  });

  test('« Récupérer » : cocher écrit le bloc avant le `---`, le filtre masque sans décocher, décocher retire', async () => {
    await ouvrir('code');
    await page.waitForSelector('#taskJiraRow:not([hidden])');
    assert.ok(await page.locator('#taskJiraCom').isHidden(), 'rien à proposer avant d’avoir un ticket');
    await page.locator('#taskJiraKey').fill('PROJ-7');
    await page.locator('#taskJiraFetch').click();
    await page.waitForSelector('#taskJiraCom:not([hidden])');
    assert.equal(await page.locator('#taskJiraComN').innerText(), '4');
    assert.ok(await page.locator('#taskJiraComPanel').isHidden(), 'la liste attend le clic');
    await page.locator('#taskJiraComBtn').click();
    await page.waitForSelector('#taskJiraComPanel:not([hidden])');
    const tech = page.locator('#taskJiraComments .task-jira-com-item', { hasText: 'UTF-8' }).locator('input');
    assert.ok(await tech.isChecked() && await tech.isDisabled(), 'le « #tech » est déjà dans le contexte');

    await page.locator('#taskJiraCommentFilter').fill('préprod');
    await page.waitForFunction(() => document.querySelectorAll('#taskJiraComments .task-jira-com-item:not([hidden])').length === 1);
    await cocher('préprod');
    await page.waitForFunction(() => /Reproduit seulement en préprod/.test(document.querySelector('#taskPrompt').value));
    await page.locator('#taskJiraCommentFilter').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#taskJiraComments .task-jira-com-item:not([hidden])').length === 4);
    assert.ok(await page.locator('#taskJiraComments .task-jira-com-item', { hasText: 'préprod' }).locator('input').isChecked(), 'le filtre n’a rien décoché');

    await cocher('séparateur');
    await page.waitForFunction(() => /point-virgule/.test(document.querySelector('#taskPrompt').value));
    let v = await prompt();
    const bloc = v.indexOf('## Commentaires retenus du ticket PROJ-7');
    assert.ok(bloc > v.indexOf('L’export CSV coupe les accents.') && bloc < v.indexOf('\n\n---'), 'le bloc suit le contexte, avant le séparateur');
    assert.doesNotMatch(v, /consigne qui ne sort pas|&&>/);
    assert.equal((v.match(/Commentaires retenus/g) || []).length, 1, 'un seul bloc, réécrit');
    assert.match(await page.locator('#taskJiraComSel').innerText(), /2 commentaires/);

    await cocher('préprod');
    await page.waitForFunction(() => !/préprod/.test(document.querySelector('#taskPrompt').value));
    await cocher('séparateur');
    await page.waitForFunction(() => !/Commentaires retenus/.test(document.querySelector('#taskPrompt').value));
    v = await prompt();
    assert.ok(v.endsWith('---\n\n'), 'la demande redevient celle d’avant');

    // Ce qui est coché part avec la session.
    await cocher('préprod');
    await page.waitForFunction(() => /préprod/.test(document.querySelector('#taskPrompt').value));
    await page.locator('#taskPrompt').press('End');
    await page.locator('#taskPrompt').pressSequentially('Corriger l’encodage.');
    await page.locator('#targetRows .target-row .t-branch').first().fill('feature/PROJ-7-csv');
    const avant = compte();
    await page.locator('#taskSubmitOnly').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    await attendreServeur(async () => compte() === avant + 1, 'la session est créée');
    const id = app.db.prepare('SELECT id FROM task ORDER BY id DESC LIMIT 1').get().id;
    const t = (await app.api('GET', `/api/tasks/${id}`)).body.task;
    assert.match(t.prompt, /Reproduit seulement en préprod\./);
    assert.doesNotMatch(t.prompt, /point-virgule/);
  });

  test('un long commentaire se lit en entier, se replie, et sa capture se voit et part avec lui', async () => {
    await ouvrir('code');
    await page.locator('#taskJiraKey').fill('PROJ-7');
    await page.locator('#taskJiraFetch').click();
    await page.waitForSelector('#taskJiraCom:not([hidden])');
    await page.locator('#taskJiraComBtn').click();
    const item = page.locator('#taskJiraComments .task-jira-com-item', { hasText: 'diagnostic' });
    const corps = item.locator('.task-jira-com-corps');
    assert.match(await corps.innerText(), /Ligne 1 du diagnostic[\s\S]*Ligne 12 du diagnostic[\s\S]*la dernière ligne/, 'tout le texte est là');
    const plein = await corps.evaluate((el) => el.clientHeight >= el.scrollHeight - 1);
    assert.ok(plein, 'rien n’est coupé à l’ouverture');
    assert.equal(await item.locator('img[src="/api/jira/attachment/7001"]').count(), 1, 'la capture en vignette');
    const plier = item.locator('[data-com-plier]');
    await plier.waitFor({ state: 'visible' });
    await plier.click();
    await page.waitForFunction(() => {
      const c = [...document.querySelectorAll('#taskJiraComments .task-jira-com-item')].find((x) => /diagnostic/.test(x.textContent)).querySelector('.task-jira-com-corps');
      return c.clientHeight < c.scrollHeight;
    });
    await plier.click();
    await page.waitForFunction(() => {
      const c = [...document.querySelectorAll('#taskJiraComments .task-jira-com-item')].find((x) => /diagnostic/.test(x.textContent)).querySelector('.task-jira-com-corps');
      return c.clientHeight >= c.scrollHeight - 1;
    });
    // Cliquer dans le texte ne coche pas ; cocher l'en-tête coche aussi sa capture.
    await corps.click({ position: { x: 20, y: 10 } });
    assert.equal(await item.locator('input').isChecked(), false);
    // Trois captures ou moins sont cochées d'office : on la décoche pour voir le commentaire la recocher.
    const capture = page.locator('#taskJiraPieces input[data-jira-piece]').first();
    await capture.click();
    assert.equal(await capture.isChecked(), false);
    await item.locator('input').click();
    await page.waitForFunction(() => /Ligne 12 du diagnostic/.test(document.querySelector('#taskPrompt').value));
    const v = await prompt();
    assert.match(v, /capture « ecran-csv\.png », jointe à la session/);
    assert.doesNotMatch(v, /\/api\/jira\/attachment/, 'pas d’adresse de proxy dans la demande');
    assert.ok(await capture.isChecked(), 'cocher le commentaire coche sa capture : elle part avec la session');
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
  });

  test('« Faire coder » depuis le ticket et hors dépôt proposent aussi les commentaires', async () => {
    await fermerModales();
    await page.evaluate(() => window.openTaskForJira('PROJ-7'));
    await page.waitForSelector('#taskModal:not([hidden]) #taskJiraCom:not([hidden])');
    await page.locator('#taskJiraComBtn').click();
    await cocher('préprod');
    await page.waitForFunction(() => /## Commentaires retenus[\s\S]*préprod[\s\S]*\n\n---/.test(document.querySelector('#taskPrompt').value));
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });

    await fermerModales();
    await page.evaluate(() => window.openLocalTaskForJira('PROJ-7'));
    await page.waitForSelector('#taskModal:not([hidden]) #taskJiraCom:not([hidden])');
    assert.equal(await page.locator('#taskJiraComments input:checked:not(:disabled)').count(), 0, 'rien ne reste coché d’une ouverture à l’autre');
    await page.locator('#taskJiraComBtn').click();
    await cocher('séparateur');
    await page.waitForFunction(() => /## Commentaires retenus[\s\S]*point-virgule[\s\S]*\n\n---/.test(document.querySelector('#taskPrompt').value));
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
  });

  test('un ticket sans commentaire ne montre pas le bouton', async () => {
    app.state.jiraIssues['PROJ-8'] = { key: 'PROJ-8', fields: { summary: 'Rien', status: { name: 'À faire', statusCategory: { key: 'new' } }, issuetype: { name: 'Story' },
      description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] }, comment: { comments: [] } } };
    await ouvrir('code');
    await page.locator('#taskJiraKey').fill('PROJ-8');
    await page.locator('#taskJiraFetch').click();
    await page.waitForFunction(() => /PROJ-8/.test(document.querySelector('#taskPrompt').value));
    assert.ok(await page.locator('#taskJiraCom').isHidden());
    await page.locator('#taskCancel').click();
    assert.deepEqual(erreurs, []);
  });
});
