'use strict';
/* LE PREMIER PAS, dans un vrai navigateur : une base vierge, aucun jeton, aucun dépôt — et un seul champ.
 *
 * On y colle l'adresse d'un ticket, d'une merge request ou d'un dépôt ; l'outil reconnaît l'adresse, demande ce
 * qui manque (un jeton, vérifié AVANT d'être enregistré), suit le dépôt, et lance le premier résultat : une
 * session qui rend son plan, une review, une exploration. Chaque chemin est joué jusqu'à ce que le serveur porte
 * l'objet attendu ; les refus aussi (adresse inconnue, jeton refusé — rien n'est alors écrit dans les réglages).
 *
 * Les faux GitLab et Jira du harnais partagent un hôte local : une adresse `http://127.0.0.1:…` y est admise,
 * là où une forge hébergée doit être en https.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { attendreServeur, startApp, makeRemoteRepo, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();
const ATTENTE = 30000;

describe('Premier pas — une adresse collée, un premier résultat', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page;
  const erreurs = [];
  const depots = {};

  const PP = '#toReviewList .pp';
  const champ = (nom) => page.locator(`${PP} [data-pp="${nom}"]`);
  const go = () => page.locator(`${PP} [data-pp-go]`);
  const etat = () => page.locator(`${PP} [data-pp-etat]`);
  /* Le formulaire a fini son tour : ni occupé, ni en train de lire. */
  const repos = () => page.waitForFunction(() => { const f = document.querySelector('#toReviewList .pp'); return f && !f.classList.contains('pp-occupe'); }, null, { timeout: ATTENTE });
  async function versReviews() {
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector(`${PP} [data-pp="adresse"]`, { timeout: ATTENTE });
  }
  const reconnaitre = async (adresse) => (await app.api('POST', '/api/premier-pas/reconnaitre', { adresse })).body;

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { brief_on_open: '0' });   // PAS de `configure()` : rien n'est branché
    for (const nom of ['ticket', 'mr', 'question', 'autre']) depots[nom] = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `pp-${nom}-`)));
    app.state.jiraIssues['PROJ-77'] = { key: 'PROJ-77', fields: { summary: 'Calculer la remise', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Une remise de dix pour cent au-delà de cent euros.' }] }] } }, comments: [] };
    app.state.jiraIssues['PROJ-78'] = { key: 'PROJ-78', fields: { summary: 'Arrondir le total', description: null }, comments: [] };
    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Ajoute b', state: 'opened', source_branch: depots.mr.branch, target_branch: 'main',
      web_url: `${app.gitlabUrl}/grp/app/-/merge_requests/7`, sha: depots.mr.branchSha, created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: depots.mr.mainSha, start_sha: depots.mr.mainSha, head_sha: depots.mr.branchSha },
    }];
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/app', name_with_namespace: 'Grp / App', http_url_to_repo: `${app.gitlabUrl}/grp/app.git`, ssh_url_to_repo: 'git@gitlab.test:grp/app.git' }];
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
    page.on('pageerror', (e) => erreurs.push(String(e)));
    await page.goto(app.base);
    await page.waitForSelector(`${PP} [data-pp="adresse"]`, { timeout: ATTENTE });
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('le serveur reconnaît ce qu’on colle : merge request, pull request, ticket, dépôt — et rien d’autre', async () => {
    const mr = await reconnaitre('https://gitlab.exemple/groupe/sous/projet/-/merge_requests/214/diffs');
    assert.deepEqual([mr.genre, mr.forge, mr.hote, mr.projet, mr.iid, mr.url_depot], ['mr', 'gitlab', 'https://gitlab.exemple', 'groupe/sous/projet', 214, 'https://gitlab.exemple/groupe/sous/projet.git']);
    assert.equal(mr.manque.forge, 'gitlab');
    assert.match(mr.lien_jeton, /^https:\/\/gitlab\.exemple\/-\/user_settings\/personal_access_tokens/);
    const ancienne = await reconnaitre('https://gitlab.exemple/groupe/projet/merge_requests/3');
    assert.deepEqual([ancienne.genre, ancienne.projet, ancienne.iid], ['mr', 'groupe/projet', 3], 'sans « /-/ », les vieilles instances');
    const pr = await reconnaitre('https://github.com/owner/repo/pull/12/files');
    assert.deepEqual([pr.genre, pr.forge, pr.projet, pr.iid, pr.manque.forge], ['mr', 'github', 'owner/repo', 12, 'github']);
    assert.match(pr.lien_jeton, /^https:\/\/github\.com\/settings\/tokens\/new/);

    const ticket = await reconnaitre('https://equipe.atlassian.net/browse/proj-12');
    assert.deepEqual([ticket.genre, ticket.cle, ticket.jira_url], ['ticket', 'PROJ-12', 'https://equipe.atlassian.net']);
    assert.deepEqual(ticket.manque, { jira: true, jira_url: false, depot: true });
    const tableau = await reconnaitre('https://equipe.atlassian.net/jira/software/projects/PROJ/boards/3?selectedIssue=PROJ-9');
    assert.deepEqual([tableau.genre, tableau.cle], ['ticket', 'PROJ-9']);
    const nue = await reconnaitre('proj-5');
    assert.deepEqual([nue.genre, nue.cle, nue.manque.jira_url], ['ticket', 'PROJ-5', true], 'une clé nue ne dit pas où est Jira');
    const contexte = await reconnaitre('https://outils.exemple/jira/browse/ABC-1');
    assert.equal(contexte.jira_url, 'https://outils.exemple/jira', 'un Jira servi sous un chemin');

    const web = await reconnaitre('https://gitlab.exemple/groupe/projet');
    assert.deepEqual([web.genre, web.forge, web.projet, web.url_depot], ['depot', 'gitlab', 'groupe/projet', 'https://gitlab.exemple/groupe/projet.git']);
    const ssh = await reconnaitre('git@github.com:owner/repo.git');
    assert.deepEqual([ssh.genre, ssh.forge, ssh.projet, ssh.url_depot], ['depot', 'github', 'owner/repo', 'git@github.com:owner/repo.git']);
    const local = await reconnaitre(depots.question.url);
    assert.deepEqual([local.genre, local.local, local.manque.forge], ['depot', true, null], 'un dépôt de ce poste ne demande aucun jeton');

    for (const rien of ['', 'bonjour', 'https://gitlab.exemple/', 'https://gitlab.exemple/seul', 'https://gitlab.exemple/g/p/-/issues/3', 'ftp://x/y/z']) {
      assert.equal((await reconnaitre(rien)).genre, null, `« ${rien} » n’est rien de connu`);
    }
    assert.equal((await reconnaitre('http://gitlab.exemple/groupe/projet')).refus, 'http', 'pas de jeton vers une forge en clair');
    assert.equal((await reconnaitre('http://jira.exemple/browse/PROJ-1')).refus, 'http', 'ni d’identifiants vers un Jira en clair');
  });

  test('l’assistant s’ouvre sur le champ, au-dessus des étapes ; une adresse inconnue est refusée avec des exemples', async () => {
    assert.equal(await page.locator('#toReviewList .step:not(.step-conseil)').count(), 5, 'les cinq étapes restent');
    const ordre = await page.evaluate(() => {
      const f = document.querySelector('#toReviewList .pp'); const s = document.querySelector('#toReviewList .steps');
      return Boolean(f.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    assert.equal(ordre, true, 'le champ est avant les étapes');
    await champ('adresse').fill('bonjour');
    await go().click();
    await page.waitForFunction(() => document.querySelector('#toReviewList .pp [data-pp-etat]').classList.contains('err'), null, { timeout: ATTENTE });
    assert.match(await etat().innerText(), /merge_requests\/12/);
    assert.equal(await page.locator(`${PP} [data-besoin]`).count(), 0);
  });

  test('ce qu’on tape survit à une relecture de l’assistant, curseur compris', async () => {
    await champ('adresse').fill('https://gitlab.exemple/groupe/pro');
    await champ('adresse').focus();
    await page.evaluate(() => rafraichirDemarrage());
    assert.equal(await champ('adresse').inputValue(), 'https://gitlab.exemple/groupe/pro');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.pp), 'adresse');
    await page.keyboard.type('jet');
    assert.equal(await champ('adresse').inputValue(), 'https://gitlab.exemple/groupe/projet');
  });

  test('un ticket : Jira et le dépôt sont demandés sous l’adresse ; la session naît avec « planifier d’abord », sur la branche du ticket', async () => {
    await champ('adresse').fill(`${app.gitlabUrl}/browse/PROJ-77`);
    await go().click();
    await page.waitForSelector(`${PP} [data-besoin="jira"]`, { timeout: ATTENTE });
    await page.waitForSelector(`${PP} [data-besoin="depot"]`);
    await repos();
    assert.match(await page.locator(`${PP} [data-pp-vu]`).innerText(), /PROJ-77/);
    assert.equal(await champ('jira_url').count(), 0, 'l’adresse de Jira vient de celle du ticket');
    assert.match(await go().innerText(), /plan/i);
    // Incomplet : rien ne part, le curseur va au premier champ vide.
    await go().click();
    await repos();
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.pp), 'jira_email');
    assert.equal((await app.api('GET', '/api/tasks')).body.length, 0);

    await champ('jira_email').fill('moi@exemple.test');
    await champ('jira_token').fill('jeton-jira');
    await champ('depot_url').fill(depots.ticket.url);
    await go().click();
    let session;
    await attendreServeur(async () => { session = ((await app.api('GET', '/api/tasks')).body || []).find((x) => x.jira_key === 'PROJ-77'); return !!session; }, 'la session du ticket existe', ATTENTE);
    assert.equal(session.kind, 'code');
    assert.equal(Boolean(session.plan_first), true, '« planifier d’abord » : le plan vient avant le code');
    assert.match(session.prompt, /Une remise de dix pour cent/);
    assert.match(session.prompt, /<<<DONNEE [0-9a-f]{16} ticket PROJ-77>>>[\s\S]*Une remise de dix pour cent[\s\S]*<<<FIN DONNEE [0-9a-f]{16}>>>/, 'le texte de Jira part comme une donnée, pas comme une consigne');
    const cibles = (await app.api('GET', `/api/tasks/${session.id}`)).body.task.targets;
    assert.equal(cibles.length, 1);
    assert.equal(cibles[0].branch, 'feature/PROJ-77-calculer-la-remise');
    const cfg = (await app.api('GET', '/api/config')).body;
    assert.equal(cfg.jira_url, app.gitlabUrl);
    assert.equal(cfg.jira_email, 'moi@exemple.test');
    const suivis = (await app.api('GET', '/api/repos')).body;
    assert.equal(suivis.length, 1, 'le dépôt donné est suivi');
    assert.equal(suivis[0].url, depots.ticket.url);
    // …et l'écran est passé sur la session.
    await page.waitForSelector('#tab-task.active', { timeout: ATTENTE });
    await attendreServeur(async () => (await app.api('GET', '/api/jobs/current')).body.status !== 'running', 'le job de la session est fini', 60000);
  });

  test('un dépôt de ce poste : aucun jeton, la question est proposée et se corrige ; le dépôt est suivi et l’exploration part', async () => {
    await versReviews();
    await champ('adresse').fill(depots.question.url);
    await go().click();
    await page.waitForSelector(`${PP} [data-besoin="question"]`, { timeout: ATTENTE });
    await repos();
    assert.equal(await page.locator(`${PP} [data-besoin="jeton"]`).count(), 0);
    assert.match(await champ('question').inputValue(), /architecture/i);
    assert.equal((await app.api('GET', '/api/repos')).body.some((r) => r.url === depots.question.url), false, 'rien n’est suivi avant d’avoir confirmé');
    await champ('question').fill('Où est calculé le total ?');
    await go().click();
    let session;
    await attendreServeur(async () => { session = ((await app.api('GET', '/api/tasks')).body || []).find((x) => x.kind === 'explore'); return !!session; }, 'l’exploration existe', ATTENTE);
    assert.equal(session.prompt, 'Où est calculé le total ?');
    const suivi = (await app.api('GET', '/api/repos')).body.find((r) => r.url === depots.question.url);
    assert.ok(suivi, 'le dépôt collé est suivi');
    await page.waitForSelector('#tab-task.active', { timeout: ATTENTE });
    await attendreServeur(async () => (await app.api('GET', '/api/jobs/current')).body.status !== 'running', 'le job de l’exploration est fini', 60000);
  });

  test('un second ticket, plusieurs dépôts suivis : Jira est déjà connecté, le dépôt se choisit dans une liste à recherche', async () => {
    const v = await reconnaitre(`${app.gitlabUrl}/browse/PROJ-78`);
    assert.deepEqual(v.manque, { jira: false, jira_url: false, depot: false });
    assert.equal(v.depots_suivis, 2);
    const voulu = (await app.api('GET', '/api/repos')).body.find((r) => r.url === depots.question.url);
    await versReviews();
    // Ce que les collages précédents ont réglé se lit dans l'assistant : le dépôt est coché, sans rechargement.
    await page.waitForSelector('#toReviewList .step[data-step="2"].done', { timeout: ATTENTE });
    await champ('adresse').fill(`${app.gitlabUrl}/browse/PROJ-78`);
    await go().click();
    await page.waitForSelector(`${PP} [data-besoin="choix-depot"]`, { timeout: ATTENTE });
    await repos();
    assert.equal(await page.locator(`${PP} [data-besoin="jira"]`).count(), 0);
    await page.locator(`${PP} [data-combo="pp-depot"]`).click();
    await page.locator(`${PP} [data-combo="pp-depot"]`).fill('pp-question');
    /* L'option VOULUE, pas « la première » : le filtre s'applique après la frappe, et sur une machine lente la
       première option affichée est encore celle de la liste non filtrée — l'autre dépôt. */
    await page.waitForFunction(() => [...document.querySelectorAll('.combo-options:not([hidden]) .combo-opt[data-v]')].filter((o) => !o.hidden).length === 1, null, { timeout: ATTENTE });
    await page.locator(`.combo-options:not([hidden]) .combo-opt[data-v="${voulu.id}"]`).click();
    await go().click();
    let session;
    await attendreServeur(async () => { session = ((await app.api('GET', '/api/tasks')).body || []).find((x) => x.jira_key === 'PROJ-78'); return !!session; }, 'la session du second ticket existe', ATTENTE);
    const cibles = (await app.api('GET', `/api/tasks/${session.id}`)).body.task.targets;
    assert.equal(cibles[0].repo_id, voulu.id, 'le dépôt choisi dans la liste');
    assert.match(session.prompt, /Propose un plan|implementation plan/, 'un ticket sans demande écrite : on demande son plan');
    await attendreServeur(async () => (await app.api('GET', '/api/jobs/current')).body.status !== 'running', 'le job est fini', 60000);
  });

  test('une merge request : le jeton est demandé avec le lien pour le créer ; refusé, rien n’est enregistré ; accepté, la review part et son rapport s’ouvre', async () => {
    // Le dépôt de la merge request, déjà suivi sous son nom de projet (un vrai dépôt, pour que la review ait un diff).
    assert.equal((await app.api('POST', '/api/repos', { url: depots.mr.url, project: 'grp/app' })).status, 200);
    await versReviews();
    await champ('adresse').fill(`${app.gitlabUrl}/grp/app/-/merge_requests/7`);
    await go().click();
    await page.waitForSelector(`${PP} [data-besoin="jeton"]`, { timeout: ATTENTE });
    await repos();
    assert.match(await page.locator(`${PP} [data-pp-vu]`).innerText(), /!7.*grp\/app/);
    assert.match(await go().innerText(), /review/i);
    const lien = page.locator(`${PP} [data-besoin="jeton"] a`);
    assert.match(await lien.getAttribute('href'), /\/-\/user_settings\/personal_access_tokens/);
    assert.equal(await lien.getAttribute('rel'), 'noopener noreferrer');

    await champ('jeton').fill('mauvais-jeton');
    await go().click();
    await page.waitForFunction(() => document.querySelector('#toReviewList .pp [data-pp-etat]').classList.contains('err'), null, { timeout: ATTENTE });
    await repos();
    const avant = (await app.api('GET', '/api/config')).body;
    assert.equal(avant.gitlab_url || '', '', 'un jeton refusé ne pose rien dans les réglages');
    assert.equal(await champ('jeton').inputValue(), 'mauvais-jeton', 'la saisie reste, à corriger');
    assert.equal((await app.api('GET', '/api/mrs')).body.length, 0);

    await champ('jeton').fill(app.state.token);
    await go().click();
    let mr;
    await attendreServeur(async () => { mr = ((await app.api('GET', '/api/mrs')).body || []).find((m) => m.iid === 7); return !!mr; }, 'la merge request est entrée', ATTENTE);
    assert.equal((await app.api('GET', '/api/config')).body.gitlab_url, app.gitlabUrl);
    assert.equal((await app.api('GET', '/api/repos')).body.filter((r) => r.project === 'grp/app').length, 1, 'le dépôt déjà suivi n’est pas ajouté deux fois');
    await attendreServeur(async () => ((await app.api('GET', '/api/mrs?status=reviewed')).body || []).some((m) => m.id === mr.id), 'la review a rendu son rapport', 90000);
    // Le premier résultat vient à lui : le rapport s'ouvre sans qu'il le cherche.
    await page.waitForFunction((id) => window.location.hash === `#/reviews/${id}`, mr.id, { timeout: ATTENTE });
    assert.equal(await champ('jeton').count(), 0, 'le jeton saisi ne reste pas dans la page');
    // Une forge, un Jira : une adresse sur un AUTRE hôte ne remplace pas la connexion en place.
    assert.equal((await reconnaitre('https://gitlab.ailleurs/groupe/projet/-/merge_requests/1')).refus, 'autre-forge');
    assert.equal((await reconnaitre('https://ailleurs.atlassian.net/browse/PROJ-1')).refus, 'autre-jira');
    assert.equal((await reconnaitre(`${app.gitlabUrl}/grp/app/-/merge_requests/7`)).depot.project, 'grp/app', 'le dépôt suivi est reconnu');
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => { assert.deepEqual(erreurs, []); });
});
