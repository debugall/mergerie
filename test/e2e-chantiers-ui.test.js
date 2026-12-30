'use strict';
/* L'ÉCRAN DES CHANTIERS : la liste, la page (contenu avec sa raison, journal), les gestes du journal
 * (ajouter, épingler, « Toujours valable »), la pastille d'une carte de MR qui y mène, et « Nouvelle
 * session dans ce chantier » qui pose le champ Chantier de la modale.
 *
 * Chaque assertion lit l'EFFET — le serveur, ou un élément que seul le nouvel état produit — jamais un
 * état que l'écran peut quitter. Un seul `startApp()` pour le fichier.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Chantiers · écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let ws; let mrId;
  const erreurs = [];
  /* La page d'un chantier range ses listes en onglets : on ouvre celui qu'on va lire. Le choix tient d'un rendu à
     l'autre, l'attente porte donc sur le panneau visible, pas sur le clic. */
  const onglet = async (k) => {
    await page.click(`#chantierPage [data-chonglet="${k}"]`);
    // L'onglet « Plan » n'a pas de panneau dans la page : le plan vit dans son bloc, dessous.
    await page.waitForSelector(k === 'plan' ? '#chantierPlan:not([hidden])' : `#chantierPage [data-chpanneau="${k}"]:not([hidden])`);
  };

  before(async () => {
    app = await startApp();
    await app.configure();
    const d = app.db;
    const repo = d.prepare("INSERT INTO repo (project, forge, url, created_at) VALUES ('grp/pay', 'gitlab', 'http://p', datetime('now'))").run().lastInsertRowid;
    mrId = d.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, updated_at)
      VALUES (?, 77, 'SEPA : virement', 'feat/sepa-virement', 'main', 'to_review', datetime('now'))`).run(repo).lastInsertRowid;
    ws = (await app.api('POST', '/api/workspaces', { name: 'Paiement SEPA', goal: 'Virements SEPA en prod', criteria: { branches: ['feat/sepa'] } })).body;
    await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Montants en centimes', body: 'jamais de flottants' });
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });
  after(async () => {
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  test('la page : la MR avec sa raison, le journal, et les gestes de décision', async () => {
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.waitForSelector(`#chantierListe [data-chantier="${ws.uid}"]`);
    await page.waitForSelector('#chantierPage .chantier-entete h2');
    await onglet('mrs');
    const ligne = page.locator('#chantierPage .chantier-ligne', { hasText: '!77' });
    await ligne.waitFor();
    assert.match(await ligne.textContent(), /feat\/sepa\*/, 'la raison : le préfixe de branche');
    // La liste dit l'avancement en pourcentage : sans ticket, les MR mergées parmi les MR (ici une, ouverte).
    assert.equal((await page.locator(`#chantierListe [data-chantier="${ws.uid}"] .chantier-carte-pc`).textContent()).trim(), '0 %');

    // Ajouter une décision limitée à un dépôt du chantier (le filtre masque sans décocher).
    await onglet('decisions');
    await page.fill('#chantierDecisionForm [data-chdepots-filtre]', 'zzz');
    await page.locator('#chantierDecisionForm [data-chdepot="grp/pay"]').waitFor({ state: 'hidden' });
    await page.fill('#chantierDecisionForm [data-chdepots-filtre]', '');
    await page.click('#chantierDecisionForm [name="scope_repos"][value="gitlab/grp/pay"]');
    await page.fill('#chantierDecisionForm [name="title"]', 'Idempotence côté pay');
    await page.click('#chantierDecisionForm [type=submit]');
    await page.locator('#chantierDecisions .chantier-decision', { hasText: 'Idempotence côté pay' }).waitFor();
    const lues = await app.api('GET', `/api/workspaces/${ws.uid}`).then((r) => r.body.decisions);
    assert.deepEqual(lues.find((x) => x.title === 'Idempotence côté pay').scope_repos, ['gitlab/grp/pay']);

    // Ajouter une décision.
    await page.fill('#chantierDecisionForm [name="title"]', 'Pas de retry côté front');
    await page.click('#chantierDecisionForm [type=submit]');
    await page.locator('#chantierDecisions .chantier-decision', { hasText: 'Pas de retry côté front' }).waitFor();
    const decs = () => app.api('GET', `/api/workspaces/${ws.uid}`).then((r) => r.body.decisions);
    assert.ok((await decs()).some((x) => x.title === 'Pas de retry côté front'));

    // Épingler « Montants en centimes » : effet lu sur le serveur.
    const montants = (await decs()).find((x) => x.title === 'Montants en centimes');
    await page.click(`#chantierDecisions [data-chdec="pin"][data-uid="${montants.uid}"]`);
    await attendreServeur(async () => (await decs()).find((x) => x.uid === montants.uid).pinned === 1);

    // « Toujours valable » : la date de dernière confirmation avance.
    app.db.prepare("UPDATE workspace_decision SET confirmed_at = '2021-01-01T00:00:00.000Z' WHERE uid = ?").run(montants.uid);
    await page.click(`#chantierDecisions [data-chdec="confirm"][data-uid="${montants.uid}"]`);
    await attendreServeur(async () => (await decs()).find((x) => x.uid === montants.uid).confirmed_at > '2026');
  });

  test('créer et modifier dans une popup : Échap la ferme, Enregistrer crée et ouvre le chantier', async () => {
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click('#chantierNouveau');
    await page.waitForSelector('#chantierModal:not([hidden]) #chantierForm [name="name"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#chantierModal', { state: 'hidden' });

    await page.click('#chantierNouveau');
    await page.fill('#chantierForm [name="name"]', 'Popup créée');
    await page.fill('#chantierForm [name="branches"]', 'feat/popup');
    await page.click('#chantierForm [type=submit]');
    await page.waitForSelector('#chantierModal', { state: 'hidden' });
    const cree = async () => (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Popup créée');
    await attendreServeur(cree);
    assert.deepEqual((await cree()).criteria.branches, ['feat/popup']);
    await page.waitForSelector(`#chantierListe [data-chantier="${(await cree()).uid}"].active`);

    // « Modifier » rouvre la popup, pré-remplie.
    await page.click('#chantierModifier');
    await page.waitForFunction(() => !document.querySelector('#chantierModal').hidden
      && document.querySelector('#chantierForm [name="name"]').value === 'Popup créée');
    await page.click('#chantierAnnuler');
    await page.waitForSelector('#chantierModal', { state: 'hidden' });
  });

  test('plusieurs epics : Entrée et collage posent des étiquettes, × en retire, une clé mal formée bloque', async () => {
    await page.click('#chantierNouveau');
    await page.waitForSelector('#chantierModal:not([hidden]) #chantierForm [name="name"]');
    await page.fill('#chantierForm [name="name"]', 'Plusieurs epics');
    const epics = '#chantierForm [data-cles="epics"]';
    await page.fill(`${epics} input`, 'pay-1');
    await page.press(`${epics} input`, 'Enter');
    await page.fill(`${epics} input`, 'PAY-2, PAY-3 PAY-4');   // un collage
    await page.waitForFunction((z) => document.querySelectorAll(`${z} .chantier-cle`).length === 4, epics);
    await page.click(`${epics} .chantier-cle[data-cle="PAY-3"] [data-cle-retirer]`);
    await page.waitForFunction((z) => !document.querySelector(`${z} .chantier-cle[data-cle="PAY-3"]`), epics);

    // Une clé mal formée reste dans le champ et empêche d'enregistrer.
    await page.fill(`${epics} input`, 'PAY');
    await page.press(`${epics} input`, 'Enter');
    await page.waitForSelector(`${epics} input.is-invalid`);
    await page.click('#chantierForm [type=submit]');
    assert.equal(await page.locator('#chantierModal').isHidden(), false, 'la popup reste ouverte');
    assert.equal((await app.api('GET', '/api/workspaces')).body.some((w) => w.name === 'Plusieurs epics'), false);

    await page.fill(`${epics} input`, '');
    await page.click('#chantierForm [type=submit]');
    await page.waitForSelector('#chantierModal', { state: 'hidden' });
    const cree = async () => (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Plusieurs epics');
    await attendreServeur(cree);
    assert.deepEqual((await cree()).criteria.epics, ['PAY-1', 'PAY-2', 'PAY-4']);

    // « Modifier » rouvre avec les trois étiquettes.
    await page.waitForSelector(`#chantierListe [data-chantier="${(await cree()).uid}"].active`);
    await page.click('#chantierModifier');
    await page.waitForFunction((z) => document.querySelectorAll(`${z} .chantier-cle`).length === 3, epics);
    await page.click('#chantierAnnuler');
    await page.waitForSelector('#chantierModal', { state: 'hidden' });
  });

  test('« Partager avec l’équipe » : le chantier part, le bouton devient « Ne plus partager »', async () => {
    const lu = () => app.api('GET', `/api/workspaces/${ws.uid}`).then((r) => r.body.shared);
    assert.equal(await lu(), false);
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await page.waitForFunction((nom) => (document.querySelector('#chantierPage .chantier-entete h2') || {}).textContent?.includes(nom), ws.name);
    await page.click('#chantierPartager[data-shared="0"]');
    await attendreServeur(lu);
    await page.waitForSelector('#chantierPartager[data-shared="1"]');
    await page.waitForSelector('#chantierPage .chantier-partage');
  });

  test('MR et tickets : lien forge, note, lien Jira et statut du ticket', async () => {
    app.db.prepare("UPDATE mr SET web_url = 'https://gitlab.test/grp/pay/-/merge_requests/77' WHERE id = ?").run(mrId);
    app.db.prepare("INSERT OR REPLACE INTO review (mr_id, note_value, created_at, updated_at) VALUES (?, 0.55, datetime('now'), datetime('now'))").run(mrId);
    app.db.prepare(`INSERT OR REPLACE INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, fetched_at)
      VALUES (?, 'PAY-7', 'Virement instantané', 'En revue', 'indeterminate', datetime('now'))`).run(ws.uid);
    await app.api('PUT', '/api/config', { jira_url: 'https://jira.test' });
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await onglet('mrs');
    const mr = page.locator('#chantierPage .chantier-ligne', { hasText: '!77' }).filter({ has: page.locator('[data-chexclure]') });
    await mr.locator('a[target=_blank]').waitFor();
    assert.equal(await mr.locator('a[target=_blank]').getAttribute('href'), 'https://gitlab.test/grp/pay/-/merge_requests/77');
    assert.match(await mr.locator('.chantier-note').textContent(), /5[,.]5\/10/);
    await onglet('tickets');
    const tk = page.locator('#chantierPage .chantier-ligne', { hasText: 'PAY-7' });
    await tk.waitFor();
    assert.equal(await tk.locator('a').getAttribute('href'), 'https://jira.test/browse/PAY-7');
    assert.equal(await tk.locator('a').getAttribute('target'), '_blank');
    assert.equal((await tk.locator('.chantier-ticket-statut').textContent()).trim(), 'En revue');
    assert.ok(await tk.locator('.chantier-ticket-indeterminate').count());
  });

  test('« Ce qui bloque » : « Accepter » range le blocage sous « acceptés », « Rétablir » le ramène', async () => {
    // Le test précédent a posé 5,5/10 sur la MR !77 : sous le seuil, elle bloque.
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await onglet('apercu');
    // Le menu le dit sans ouvrir l'écran : la pastille orange compte ce qui bloque dans les chantiers actifs.
    const attendus = (await app.api('GET', '/api/workspaces')).body.filter((w) => w.status === 'actif').reduce((n, w) => n + (w.blocages || 0), 0);
    assert.ok(attendus >= 1);
    await page.waitForFunction((n) => { const el = document.querySelector('#navChantiersBloque'); return !el.hidden && Number(el.textContent) === n; }, attendus);
    assert.match(await page.locator('#navChantiersBloque').getAttribute('aria-label'), /blocage/);
    const bloc = page.locator('#chantierBlocages');
    // Ce que c'est se lit sans cliquer : une étiquette « MR » devant le titre.
    const ligneMr = bloc.locator('.chantier-ligne', { has: page.locator('[data-chaccept^="note|mr|"]') });
    assert.equal((await ligneMr.locator('.chantier-nature-mr').textContent()).trim(), 'MR');
    await bloc.locator('[data-chaccept^="note|mr|"]').click();
    await bloc.locator('.chantier-acceptes summary', { hasText: '1 blocage accepté' }).waitFor();
    const lirePage = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.equal((await lirePage()).blocages.some((b) => b.type === 'note'), false);
    await bloc.locator('.chantier-acceptes summary').click();
    await bloc.locator('[data-chrestore]').click();
    await bloc.locator('[data-chaccept^="note|mr|"]').waitFor();
    assert.equal((await lirePage()).blocages_acceptes.length, 0);
  });

  /* Ce qui change AILLEURS (un collègue, un autre onglet, la forge) : ↻ le relit à la demande, et l'aperçu se relit
     tout seul au retour sur la fenêtre (comme toutes les 30 s) — sans redessiner quand rien n'a bougé. */
  test('« Ce qui bloque » se relit : ↻ à la demande, tout seul au retour sur la fenêtre, sans rendu pour rien', async () => {
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await onglet('apercu');
    const bloc = page.locator('#chantierBlocages');
    const mrId77 = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.blocages.find((b) => b.type === 'note').id;
    await bloc.locator('[data-chaccept^="note|mr|"]').waitFor();

    // Accepté hors de cet écran : ↻ le range sous « acceptés ».
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/blocages/accept`, { type: 'note', kind: 'mr', id: mrId77 })).status, 200);
    await bloc.locator('[data-chrelire]').click();
    await bloc.locator('.chantier-acceptes summary', { hasText: '1 blocage accepté' }).waitFor();

    // Rétabli hors de cet écran : le retour sur la fenêtre suffit.
    const cle = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.blocages_acceptes[0].cle;
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/blocages/restore`, { cle })).status, 200);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.locator('#chantierBlocages [data-chaccept^="note|mr|"]').waitFor();

    // Rien n'a changé : relu, mais pas redessiné (le marqueur posé sur le bloc survit).
    await page.evaluate(() => { document.querySelector('#chantierBlocages').dataset.marque = '1'; });
    const relu = Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/workspaces/${ws.uid}`) && r.request().method() === 'GET'),
      page.waitForResponse((r) => r.url().endsWith('/api/workspaces') && r.request().method() === 'GET'),
    ]);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await relu;
    // Laisser la page traiter les deux réponses (comparaison, rendu éventuel) avant de juger.
    await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => setTimeout(r, 0)); }));
    assert.equal(await page.locator('#chantierBlocages[data-marque="1"]').count(), 1, 'pas de rendu quand rien ne change');
  });

  test('la pastille d’une carte de MR ouvre le chantier', async () => {
    await page.locator('nav button[data-tab="review"]').click();
    const pastille = page.locator(`#toReviewList [data-chantier-ouvrir="${ws.uid}"]`).first();
    await pastille.waitFor();
    await pastille.click();
    await page.waitForSelector('#tab-chantiers.active');
    await page.waitForSelector(`#chantierListe [data-chantier="${ws.uid}"].active`);
  });

  test('« Nouvelle session dans ce chantier » : l’infobulle résume ce qui partira, la fenêtre en montre le texte', async () => {
    // Le compte attendu, lu du serveur : les décisions actives du chantier (une épinglée par le premier test).
    const decs = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.decisions.filter((d) => d.status === 'active');
    const titre = await page.locator('#chantierNouvelleSession').getAttribute('title');
    assert.match(titre, new RegExp(`La session recevra ${decs.length} décisions de ce chantier, dont 1 épinglée`));
    await page.click('#chantierNouvelleSession');
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction((uid) => {
      const h = document.querySelector('#taskChantierCombo .task-chantier-uid');
      return h && h.value === uid && !document.querySelector('#taskChantierRow').hidden;
    }, ws.uid);
    assert.equal(await page.inputValue('#taskChantierCombo .cb-search'), 'Paiement SEPA');
    // L'aperçu : replié, son titre compte les décisions ; ouvert, le texte exact, décisions comprises.
    const ap = page.locator('#taskChantierApercu');
    await ap.locator('summary', { hasText: `${decs.length} décisions` }).waitFor();
    await ap.locator('summary').click();
    const texte = await ap.locator('.task-chantier-apercu-texte').textContent();
    assert.match(texte, /Paiement SEPA/);
    for (const d of decs) assert.ok(texte.includes(d.title), `la décision « ${d.title} » est dans l’aperçu`);
    // « Aucun » chantier : l'aperçu disparaît.
    await page.locator('#taskChantierCombo .cb-search').click();
    await page.locator('.combo-options:not([hidden]) .combo-opt[data-v=""]').click();
    await ap.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
  });

  test('« Codage sur dépôt local » : la modale hors dépôt, le chantier posé, la session rattachée', async () => {
    // Un répertoire local avec un projet : sans racine, la modale n'a rien à proposer.
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'chl-'));
    fs.mkdirSync(path.join(racine, 'compta'));
    assert.equal((await app.api('POST', '/api/local-roots', { path: racine })).status, 200);
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.waitForSelector(`#chantierListe [data-chantier="${ws.uid}"]`);
    await page.locator(`#chantierListe [data-chantier="${ws.uid}"]`).click();
    await page.locator('#chantierNouvelleLocale').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForSelector('#taskLocalDirRows .cb-search');   // la saveur hors dépôt, et elle seule
    await page.waitForFunction((uid) => {
      const h = document.querySelector('#taskChantierCombo .task-chantier-uid');
      return h && h.value === uid && !document.querySelector('#taskChantierRow').hidden;
    }, ws.uid);
    await page.locator('#taskLocalDirRows .cb-search').first().click();
    await page.locator('.combo-options:not([hidden]) .combo-opt[data-v="compta"]').click();
    await page.fill('#taskForm [name="prompt"]', 'Arrondir les montants SEPA');
    await page.click('#taskSubmit');
    // L'effet, lu du serveur : la session hors dépôt existe, sur ce dossier, et le chantier la compte.
    let lt = null;
    await attendreServeur(async () => {
      lt = (await app.api('GET', '/api/local-tasks')).body.find((x) => x.prompt === 'Arrondir les montants SEPA');
      return !!lt;
    });
    assert.deepEqual(lt.dirs.map((d) => d.path), [path.join(racine, 'compta')]);
    await attendreServeur(async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.contenu.local_sessions.some((x) => x.id === lt.id));
    // Derrière la modale, la liste est celle du dépôt local : la session y apparaît.
    await page.waitForSelector('#tab-task .subnav [data-kind="code"].active');
    assert.deepEqual(erreurs, []);
  });

  test('plan Jira : « Ordonnancer » le crée dans le chantier, plusieurs epics, sa ligne le rouvre, on peut l’exclure', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    const etat = (nom, cat) => ({ name: nom, statusCategory: { key: cat } });
    const commun = { project: { key: 'PLN', name: 'Plan' }, updated: '2026-09-10T10:00:00.000+0000', issuetype: { name: 'Story' } };
    for (const [epic, enfant, titre] of [['PLN-100', 'PLN-101', 'Saisie'], ['PLN-200', 'PLN-201', 'Export']]) {
      const parent = { key: epic, fields: { summary: `Epic ${epic}`, issuetype: { name: 'Epic', hierarchyLevel: 1 } } };
      app.state.jiraIssues[epic] = { key: epic, fields: { ...commun, status: etat('À faire', 'new'), summary: `Epic ${epic}`, issuetype: { name: 'Epic', hierarchyLevel: 1 } } };
      app.state.jiraIssues[enfant] = { key: enfant, fields: { ...commun, status: etat('À faire', 'new'), summary: titre, parent }, comments: [] };
    }
    await page.goto(app.base);
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    // Le chantier n'a qu'un préfixe de branche : « Ordonnancer » est là quand même, le plan prend son nom.
    await page.locator('#chantierOrdonnancer').click();
    await page.waitForSelector('#chantierPlan:not([hidden]) #jiraPlanForm');
    // Le plan vit dans l'onglet « Plan » de la page : les onglets restent, l'onglet est choisi.
    assert.equal(await page.locator('#chantierPage [data-chonglet="plan"]').getAttribute('aria-selected'), 'true');
    assert.ok(await page.locator('#chantierPage').isVisible());
    assert.equal(await page.locator('#jiraPlanLabel').inputValue(), 'Paiement SEPA');
    await page.locator('#jiraPlanLabel').fill('');
    // Deux epics dans le même champ : les enfants de chacune arrivent.
    await page.locator('#jiraPlanEpic').fill('pln-100, PLN-200');
    await page.locator('[data-plan-epic-load]').click();
    await page.waitForSelector('[data-plan-ticket="PLN-101"]');
    await page.waitForSelector('[data-plan-ticket="PLN-201"]');
    assert.equal(await page.locator('#jiraPlanLabel').inputValue(), 'PLN-100, PLN-200', 'sans nom, le plan prend ses epics');
    // La branche d'un dépôt : un combo avec recherche, dont le menu passe au-dessus du journal flottant (près du bas de
    // l'écran, son en-tête prenait le clic sur l'option).
    await page.locator('#jiraPlanRepos [data-plan-repo]').first().click();
    await page.locator('#jiraPlanRepos .combo .cb-search').first().click();
    const z = await page.evaluate(() => [document.querySelector('#jiraPlanRepos .combo-options'), document.querySelector('#logPanel')]
      .map((el) => Number(getComputedStyle(el).zIndex)));
    assert.ok(z[0] > z[1], `combo ${z[0]} au-dessus du journal ${z[1]}`);
    await page.keyboard.press('Escape');
    await page.locator('[data-plan-save]').click();
    const lirePlan = () => app.db.prepare("SELECT * FROM jira_plan WHERE label = 'PLN-100, PLN-200'").get();
    await attendreServeur(async () => Boolean(lirePlan()), 'le plan enregistré');
    const planUi = lirePlan();
    assert.deepEqual(JSON.parse(planUi.epic_keys_json), ['PLN-100', 'PLN-200']);
    assert.equal(planUi.epic_key, 'PLN-100');
    const pageWs = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    await attendreServeur(async () => (await pageWs()).contenu.plans.some((x) => x.id === planUi.id), 'le plan rattaché au chantier');
    assert.equal((await pageWs()).contenu.plans.find((x) => x.id === planUi.id).raison.critere, 'lien');
    assert.deepEqual((await app.api('GET', `/api/jira/plans/${planUi.id}`)).body.chantiers.map((w) => w.uid), [ws.uid], 'le plan dit son chantier');

    // Par les critères : un chantier qui n'a QUE la seconde epic retient le plan.
    const parEpic = (await app.api('POST', '/api/workspaces', { name: 'Export PLN', criteria: { epics: ['PLN-200'] } })).body;
    const r = (await app.api('GET', `/api/workspaces/${parEpic.uid}`)).body.contenu.plans.find((x) => x.id === planUi.id);
    assert.deepEqual(r && r.raison, { critere: 'epic', valeur: 'PLN-200' });
    await app.api('DELETE', `/api/workspaces/${parEpic.uid}`);

    // Un autre onglet cache le plan ; l'onglet « Plan » le rouvre directement, avec son adresse et son compte.
    await onglet('apercu');
    await page.locator('#chantierPlan').waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).hash, '', 'hors de l’onglet, l’adresse du plan est oubliée');
    assert.equal(await page.locator('#chantierPage [data-chpanneau="autres"] .chantier-ligne', { hasText: 'PLN-100, PLN-200' }).count(), 0, 'plus de ligne de plan dans « Autres »');
    await onglet('plan');
    assert.match(await page.locator('#chantierPage [data-chonglet="plan"]').textContent(), /1/);
    await page.waitForSelector('#chantierPlan:not([hidden]) #jiraPlanForm');
    await page.waitForFunction(() => document.querySelector('#jiraPlanLabel').value === 'PLN-100, PLN-200');
    assert.equal(await page.locator('#jiraPlanEpic').inputValue(), 'PLN-100, PLN-200');
    assert.equal(new URL(page.url()).hash, `#/chantiers/${ws.uid}/plans/${planUi.id}`);
    // L'adresse rouvre le plan après un rechargement ; Jira n'a plus de sous-onglet Plans.
    await page.reload();
    await page.waitForSelector('#chantierPlan:not([hidden]) #jiraPlanForm');
    await page.waitForFunction(() => document.querySelector('#jiraPlanLabel').value === 'PLN-100, PLN-200');
    assert.equal(await page.locator('#tab-jira [data-jsub="plan"]').count(), 0);

    // Exclure : le plan sort du chantier, l'onglet propose d'en ordonnancer un.
    await page.locator('#chantierPlanBarre [data-plan-exclure]').click();
    await attendreServeur(async () => !(await pageWs()).contenu.plans.some((x) => x.id === planUi.id), 'le plan exclu');
    await page.locator('#chantierPlan .chantier-plan-vide [data-plan-nouveau]').waitFor();
  });

  test('pages Confluence et « Demander à l’IA » : la sélection part dans une question rattachée, l’IA demande, on répond', async () => {
    app.state.confluencePages['4242'] = { title: 'Séquence', storage: '<p>Client → Banque : virement</p>' };
    // Confluence partage l'origine de Jira : sans Jira configuré, l'adresse serait refusée (rejouable seul).
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    /* Le chantier est déjà ouvert par le test d'avant : son formulaire est là AVANT que le clic ne recharge la page.
       Rempli trop tôt, il partait avec le rendu suivant. On marque l'ancien, on attend un formulaire neuf. */
    await page.evaluate(() => document.querySelectorAll('#chantierPageForm').forEach((f) => { f.dataset.ancien = '1'; }));
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await page.waitForSelector('#chantierPageForm:not([data-ancien])', { state: 'attached' });
    await onglet('pages');
    await page.fill('#chantierPageForm [name="url"]', `${app.gitlabUrl}/wiki/spaces/DEV/pages/4242/Sequence`);
    await page.fill('#chantierPageForm [name="title"]', 'Séquence virement');
    await page.click('#chantierPageForm [type=submit]');
    const lignePage = page.locator('#chantierPages .chantier-ligne', { hasText: 'Séquence virement' });
    await lignePage.waitFor();

    // Cocher la MR et la page : la barre suit la sélection, d'un onglet à l'autre.
    await onglet('mrs');
    await page.locator('#chantierPage .chantier-ligne', { hasText: '!77' }).locator('[data-chpioche]').click();
    await onglet('pages');
    await page.locator('#chantierPages .chantier-ligne', { hasText: 'Séquence virement' }).locator('[data-chpioche]').click();
    await page.locator('#chantierDemander', { hasText: '2' }).waitFor();
    await page.click('#chantierDemander');

    // La fenêtre de question : chantier posé, éléments annoncés avec leur coût, case des questions visible.
    await page.locator('#taskChantierSelection:not([hidden])').waitFor();
    const annonce = await page.locator('#taskChantierSelection').textContent();
    assert.match(annonce, /1 MR/);
    assert.match(annonce, /1 page/);
    assert.match(annonce, /1 appel|1 call/, 'une page = un appel ; la MR est déjà en base');
    assert.ok(await page.locator('#taskAskQuestionsRow').isVisible(), 'une question libre peut aussi laisser l’IA demander');
    assert.equal(await page.locator('#taskChantierCombo .task-chantier-uid').inputValue(), ws.uid);
    await page.locator('#taskAskQuestionsRow input').setChecked(true);
    await page.fill('#taskForm [name="prompt"]', 'La séquence est-elle couverte par la MR ?');
    await page.click('#taskSubmit');

    const lireQ = () => app.db.prepare("SELECT * FROM question WHERE prompt = 'La séquence est-elle couverte par la MR ?'").get();
    await attendreServeur(async () => { const q = lireQ(); return q && q.status === 'needs_input'; }, 'la question attend une précision');
    const q = lireQ();
    assert.deepEqual(JSON.parse(q.chantier_selection_json), { workspace_uid: ws.uid, mrs: [mrId], tickets: [], pages: [`${app.gitlabUrl}/wiki/spaces/DEV/pages/4242/Sequence`], plans: [] });
    assert.ok((await app.api('GET', `/api/workspaces/${ws.uid}`)).body.contenu.questions.some((x) => x.id === q.id), 'rattachée au chantier');

    // La carte de la question montre le formulaire de réponse ; on répond.
    await page.goto(`${app.base}/#/sessions/ask/${q.id}`);
    const carte = page.locator(`#askList .card[data-ask="${q.id}"]`);
    await carte.locator('.questions-box').waitFor();
    assert.match(await carte.textContent(), /1 MR · 1 page/);
    /* La carte se redessine toutes les 1,5 s : un rendu entre le choix et l'envoi peut effacer le choix. On
       recommence tant que le SERVEUR n'a pas quitté l'attente — l'effet, pas l'écran. */
    for (let essai = 0; essai < 5 && lireQ().status === 'needs_input'; essai += 1) {
      try {
        await carte.locator('.q-item').first().locator('input[type=radio]').first().click({ timeout: 3000 });
        await carte.locator('.q-free').fill('Non', { timeout: 3000 });
        await carte.locator('[data-qsubmit]').click({ timeout: 3000 });
        await attendreServeur(async () => lireQ().status !== 'needs_input', 'réponses reçues', 3000);
      } catch { /* re-rendu pendant la saisie : on recommence */ }
    }
    await attendreServeur(async () => lireQ().status === 'done', 'la réponse arrive après les précisions');
  });

  /* Deux chargements de la page se croisent (l'onglet, puis le clic sur le chantier) : le second rendu effaçait ce
     qu'on était en train de taper. La saisie survit à un rendu du même chantier ; envoyée, elle ne revient pas. */
  test('une saisie en cours survit à un nouveau rendu de la page ; une décision envoyée vide le formulaire', async () => {
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await onglet('decisions');
    await page.waitForSelector('#chantierDecisionForm');
    await page.fill('#chantierDecisionForm [name="title"]', 'Idempotence des webhooks');
    await page.fill('#chantierDecisionForm [name="body"]', 'Un même événement arrive deux fois');
    // Un rendu neuf, comme celui d'un chargement qui arrive en retard : on marque l'ancien formulaire pour le voir partir.
    await page.evaluate(() => { document.querySelector('#chantierDecisionForm').dataset.ancien = '1'; renderChantierPage(); });
    await page.waitForSelector('#chantierDecisionForm:not([data-ancien])');
    assert.equal(await page.inputValue('#chantierDecisionForm [name="title"]'), 'Idempotence des webhooks');
    assert.equal(await page.inputValue('#chantierDecisionForm [name="body"]'), 'Un même événement arrive deux fois');

    await page.click('#chantierDecisionForm [type=submit]');
    await attendreServeur(async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.decisions.some((x) => x.title === 'Idempotence des webhooks'), 'la décision enregistrée');
    await page.locator('#chantierDecisions .chantier-decision', { hasText: 'Idempotence des webhooks' }).waitFor();
    await page.waitForFunction(() => document.querySelector('#chantierDecisionForm [name="title"]').value === '');
  });

  test('tickets : « Sortir » range le ticket sous « sortis », « Remettre » le ramène', async () => {
    // L'epic en critère, PUIS la photo (changer les epics relit Jira et remplace la photo).
    const avant = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.criteria;
    await app.api('PUT', `/api/workspaces/${ws.uid}`, { criteria: { ...avant, epics: ['SEPA-1'] } });
    const tk = app.db.prepare(`INSERT OR REPLACE INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, epic_key, fetched_at)
      VALUES (?, ?, ?, 'À faire', 'new', 'SEPA-1', datetime('now'))`);
    tk.run(ws.uid, 'SEPA-1', 'L’epic');
    tk.run(ws.uid, 'SEPA-9', 'Pas pour nous');
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await onglet('tickets');
    // L'epic définit le chantier : elle n'est ni listée ni comptée parmi ses tickets.
    await page.locator('#chantierTickets .chantier-ligne', { hasText: 'SEPA-9' }).waitFor();
    assert.equal((await page.locator('#chantierTickets h3 .muted').textContent()).trim(), '1');
    assert.equal(await page.locator('#chantierTickets .chantier-ligne', { hasText: 'SEPA-1 —' }).count(), 0);
    await page.locator('#chantierTickets [data-chticket-sortir="SEPA-9"]').click();
    const sortis = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.tickets_sortis.map((x) => x.ticket_key);
    await attendreServeur(async () => (await sortis()).includes('SEPA-9'), 'le ticket sorti');
    await page.locator('#chantierTicketsSortis summary').click();
    await page.locator('#chantierTicketsSortis [data-chticket-remettre="SEPA-9"]').click();
    await attendreServeur(async () => !(await sortis()).includes('SEPA-9'), 'le ticket remis');
    await page.locator('#chantierTickets [data-chticket-sortir="SEPA-9"]').waitFor();
  });

  test('tickets : l’epic n’est dans aucune vue de la liste, « Tous » compris', async () => {
    const tk = app.db.prepare(`INSERT OR REPLACE INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, epic_key, fetched_at)
      VALUES (?, ?, ?, ?, ?, 'SEPA-1', datetime('now'))`);
    for (const [cle, statut, cat] of [['SEPA-10', 'À faire', 'new'], ['SEPA-11', 'À faire', 'new'], ['SEPA-12', 'En cours', 'indeterminate'],
      ['SEPA-13', 'Terminé', 'done'], ['SEPA-14', 'Terminé', 'done']]) tk.run(ws.uid, cle, `Ticket ${cle}`, statut, cat);
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await onglet('tickets');
    // SEPA-1 (l'epic, « à faire » dans Jira) + SEPA-9, 10, 11 à faire, 12 en cours, 13 et 14 terminés.
    const compte = async (etat) => (await page.locator(`#chantierPage [data-chetat="tickets|${etat}"] .seg-count`).textContent()).trim();
    await page.locator('#chantierPage [data-chetat="tickets|new"]').waitFor();
    assert.deepEqual([await compte('new'), await compte('indeterminate'), await compte('done')], ['3', '1', '2']);
    assert.equal((await page.locator('#chantierTickets h3 .muted').textContent()).trim(), '6');
    const visibles = () => page.locator('#chantierPage [data-chliste="tickets"] > .chantier-ligne:not([hidden])');
    await page.click('#chantierPage [data-chetat="tickets|new"]');
    await page.waitForFunction(() => document.querySelectorAll('#chantierPage [data-chliste="tickets"] > .chantier-ligne:not([hidden])').length === 3);
    assert.equal(await visibles().filter({ hasText: 'SEPA-1 —' }).count(), 0, 'l’epic n’est pas « à faire »');
    // « Tous » : les six tickets, sans l'epic, et le compteur du bouton dit le même nombre que le titre.
    await page.click('#chantierPage [data-chetat="tickets|"]');
    await page.waitForFunction(() => document.querySelectorAll('#chantierPage [data-chliste="tickets"] > .chantier-ligne:not([hidden])').length === 6);
    assert.equal(await visibles().filter({ hasText: 'SEPA-1 —' }).count(), 0);
    assert.equal(await compte(''), '6');
  });

  test('agent de domaine : choisi dans « Modifier », montré sur la page, proposé sans être imposé', async () => {
    const d = app.db;
    const md = path.join(app.dataDir, 'carte-paiement.md');
    fs.writeFileSync(md, '# Paiement\n\n## Périmètre\n\nLes virements et leurs rejets.\n');
    const agentId = d.prepare(`INSERT INTO agent (name, kind, scope_kind, knowledge_prompt, created_at, updated_at)
      VALUES ('Domaine paiement', 'explore', 'all_repos', 'les paiements', datetime('now'), datetime('now'))`).run().lastInsertRowid;
    d.prepare(`INSERT INTO agent_knowledge (agent_id, version, status, md_path, repos_json, created_at, activated_at)
      VALUES (?, 1, 'active', ?, ?, datetime('now'), datetime('now'))`).run(agentId, md, JSON.stringify([{ project: 'grp/pay', role: 'le cœur', paths: ['src/virement/'] }]));
    const uid = d.prepare('SELECT uid FROM agent WHERE id = ?').get(agentId).uid;
    // Un agent sans sujet n'est pas un agent de domaine : le serveur le refuse, le combo ne le propose pas.
    d.prepare(`INSERT INTO agent (name, kind, scope_kind, created_at, updated_at) VALUES ('Agent simple', 'explore', 'all_repos', datetime('now'), datetime('now'))`).run();
    const simple = d.prepare("SELECT uid FROM agent WHERE name = 'Agent simple'").get().uid;
    assert.equal((await app.api('PUT', `/api/workspaces/${ws.uid}`, { agent_uid: simple })).status, 400);

    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await page.click('#chantierModifier');
    await page.waitForSelector('#chantierModal:not([hidden]) #chantierAgentBox .cb-search');
    await page.locator('#chantierAgentBox .cb-search').click();
    const options = page.locator('.combo-options:not([hidden]) .combo-opt');
    await options.filter({ hasText: 'Domaine paiement' }).waitFor();
    assert.equal(await options.filter({ hasText: 'Agent simple' }).count(), 0);
    await options.filter({ hasText: 'Domaine paiement' }).click();
    await page.click('#chantierForm [type=submit]');
    const lire = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    await attendreServeur(async () => (await lire()).agent_uid === uid, 'l’agent enregistré');
    assert.equal((await lire()).agent.name, 'Domaine paiement');

    // Sur la page : son nom, qui ouvre sa connaissance.
    const lien = page.locator('#chantierPage .chantier-agent [data-chagent]');
    await lien.waitFor();
    assert.equal((await lien.textContent()).trim(), 'Domaine paiement');
    await lien.click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    await page.waitForFunction(() => /Les virements/.test(document.querySelector('#knowledgeBody').textContent));
    await page.click('#knowledgeClose');
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });

    // « Modifier » rouvre avec l'agent posé.
    await page.click('#chantierModifier');
    await page.waitForFunction(() => document.querySelector('#chantierAgentBox .cb-search').value === 'Domaine paiement');
    await page.click('#chantierAnnuler');

    /* La carte ne part PAS d'office : le chantier la propose dans la fenêtre de session (`e2e-session-connaissance`).
       La liste légère le dit ; le bloc des décisions n'en porte rien, même sans décision. */
    const actif = (await app.api('GET', '/api/workspaces/actifs')).body.find((w) => w.uid === ws.uid);
    assert.equal(actif.agent.name, 'Domaine paiement');
    const ap = (await app.api('GET', `/api/workspaces/${ws.uid}/apercu-session`)).body;
    assert.equal(ap.cartes, undefined);
    assert.doesNotMatch(ap.texte, /carte du domaine/i);
    const seul = (await app.api('POST', '/api/workspaces', { name: 'Carte seule', agent_uid: uid })).body;
    assert.equal((await app.api('GET', `/api/workspaces/${seul.uid}/apercu-session`)).body.texte, '');
    await app.api('DELETE', `/api/workspaces/${seul.uid}`);

    // « Aucun » le retire.
    await app.api('PUT', `/api/workspaces/${ws.uid}`, { agent_uid: '' });
    assert.equal((await lire()).agent_uid, null);
    assert.equal((await app.api('GET', '/api/workspaces/actifs')).body.find((w) => w.uid === ws.uid).agent, null);
  });

  test('une longue liste de MR se filtre par texte et par état ; une MR cochée le reste, masquée', async () => {
    const repo = app.db.prepare("SELECT id FROM repo WHERE project = 'grp/pay'").get().id;
    const ins = app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, updated_at, merged_at)
      VALUES (?, ?, ?, ?, 'main', 'to_review', datetime('now'), ?)`);
    const merges = ['2026-11-03T10:00:00.000Z', '2026-11-20T10:00:00.000Z', '2026-12-22T10:00:00.000Z'];
    for (let i = 0; i < 6; i += 1) ins.run(repo, 300 + i, `Lot ${i}`, `feat/sepa-lot-${i}`, merges[i] || null);
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
    await onglet('mrs');
    await page.waitForSelector('#chantierPage [data-chliste="mrs"] .chantier-ligne[data-cherche*="lot 5"]');
    assert.equal((await page.locator('#chantierPage [data-chonglet="mrs"] .chantier-onglet-n').textContent()).trim(), '7');
    if (await page.locator('#chantierPiocheVider').count()) await page.click('#chantierPiocheVider');
    // Une MR mergée dit où et quand ; le titre de la section dit la durée, du premier au dernier merge.
    assert.match(await page.locator('#chantierPage .chantier-ligne', { hasText: 'Lot 0' }).textContent(), /mergée dans main le 03\/11\/2026/);
    assert.equal((await page.locator('#chantierPage [data-chpanneau="mrs"] .chantier-periode').textContent()).trim(),
      'premier merge le 03/11/2026 · dernier le 22/12/2026 · 49 jours');
    const visibles = () => page.locator('#chantierPage [data-chliste="mrs"] > .chantier-ligne:not([hidden])');

    await page.locator('#chantierPage .chantier-ligne', { hasText: '!77' }).locator('[data-chpioche]').click();
    await page.locator('#chantierDemander', { hasText: '1' }).waitFor();
    // « Mergées » : trois lignes, !77 (ouverte) masquée mais toujours cochée.
    await page.click('#chantierPage [data-chetat="mrs|mergee"]');
    await page.waitForFunction(() => document.querySelectorAll('#chantierPage [data-chliste="mrs"] > .chantier-ligne:not([hidden])').length === 3);
    assert.equal((await page.locator('#chantierPage [data-chcompte="mrs"]').textContent()).trim(), '3 sur 7');
    assert.ok(await page.locator('#chantierPage .chantier-ligne', { hasText: '!77' }).locator('[data-chpioche]').isChecked());
    await page.locator('#chantierDemander', { hasText: '1' }).waitFor();
    // Texte ET état : « lot 4 » n'est pas mergée — rien, et la liste le dit.
    await page.fill('#chantierPage [data-chfiltre="mrs"]', 'lot 4');
    await page.waitForSelector('#chantierPage [data-chliste="mrs"] [data-chaucun]:not([hidden])');
    await page.click('#chantierPage [data-chetat="mrs|"]');
    await page.waitForFunction(() => document.querySelectorAll('#chantierPage [data-chliste="mrs"] > .chantier-ligne:not([hidden])').length === 1);
    assert.match(await visibles().first().textContent(), /Lot 4/);
    // Le filtre survit à un nouveau rendu de la page.
    await page.evaluate(() => renderChantierPage());
    await page.waitForFunction(() => document.querySelectorAll('#chantierPage [data-chliste="mrs"] > .chantier-ligne:not([hidden])').length === 1);
    assert.equal(await page.inputValue('#chantierPage [data-chfiltre="mrs"]'), 'lot 4');
    await page.click('#chantierPiocheVider');
  });

  test('le plan choisit ses pages parmi celles du chantier : cochée elle est lue, décochée elle sort, le filtre masque sans décocher', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    const w = (await app.api('POST', '/api/workspaces', { name: 'Pages du plan', goal: 'x', criteria: { tickets: ['PGP-1'] } })).body;
    const url = (n) => `${app.gitlabUrl}/wiki/spaces/DEV/pages/${9000 + n}/Page-${n}`;
    for (let n = 1; n <= 8; n += 1) {
      const r = await app.api('POST', `/api/workspaces/${w.uid}/pages`, { url: url(n), title: `Règle ${n}` });
      assert.equal(r.status, 200, r.text);
    }
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${w.uid}"]`);
    await page.waitForSelector(`#chantierPage[data-uid="${w.uid}"]`);
    await page.locator('#chantierOrdonnancer').click();
    await page.waitForSelector('#chantierPlan:not([hidden]) #jiraPlanChantierPages');
    const caseP = (n) => page.locator(`#jiraPlanChantierPages [data-plan-chpage="${url(n)}"]`);
    // Huit pages au chantier, un plan en lit cinq : « Ordonnancer » coche les cinq premières, listées par leur titre.
    assert.equal(await page.locator('#jiraPlanChantierPages [data-plan-chpage]').count(), 8);
    assert.equal(await page.locator('#jiraPlanChantierPages [data-plan-chpage]:checked').count(), 5);
    assert.match(await page.locator('#jiraPlanPagesListe').textContent(), /Règle 3/);
    // Une sixième est refusée, et la case ne reste pas cochée : ce qui est coché est ce qui sera lu.
    await caseP(7).click();
    await page.locator('.toast', { hasText: /5 pages au plus/ }).first().waitFor();
    assert.equal(await caseP(7).isChecked(), false);
    assert.equal(await page.evaluate(() => PLAN.brouillon.pages.length), 5);
    // Décochée, la page sort ; une autre prend sa place.
    await caseP(3).click();
    await page.waitForFunction((u) => !PLAN.brouillon.pages.includes(u), url(3));
    assert.doesNotMatch(await page.locator('#jiraPlanPagesListe').textContent(), /Règle 3/);
    await caseP(7).click();
    await page.waitForFunction((u) => PLAN.brouillon.pages.includes(u), url(7));
    assert.match(await page.locator('#jiraPlanPagesListe').textContent(), /Règle 7/);
    // Le filtre masque sans décocher.
    await page.fill('#jiraPlanChantierPages [data-plan-filtre-pages]', 'règle 8');
    assert.equal(await page.locator('#jiraPlanChantierPages label:visible').count(), 1);
    assert.equal(await page.evaluate(() => PLAN.brouillon.pages.length), 5, 'rien de décoché par le filtre');
    await page.fill('#jiraPlanChantierPages [data-plan-filtre-pages]', '');
    // Retirée de la liste par sa croix, sa case se décoche.
    await page.locator('#jiraPlanPagesListe li', { hasText: 'Règle 1' }).first().locator('button').click();
    await page.waitForFunction(() => PLAN.brouillon.pages.length === 4);
    assert.equal(await caseP(1).isChecked(), false, 'la case suit la liste');
    // Ce que le formulaire enregistre.
    await page.locator('[data-plan-save]').click();
    const lu = () => app.db.prepare("SELECT confluence_json FROM jira_plan WHERE label = 'Pages du plan'").get();
    await attendreServeur(async () => Boolean(lu()), 'le plan enregistré');
    const pages = JSON.parse(lu().confluence_json).map((x) => (typeof x === 'string' ? x : x.url));
    assert.deepEqual(pages.slice().sort(), [url(2), url(4), url(5), url(7)].sort());
    // Plan existant : les cases reflètent ses pages, celle qu'il n'a pas se coche.
    await page.waitForFunction(() => PLAN.courant && PLAN.courant.id);
    assert.equal(await caseP(1).isChecked(), false);
    await caseP(1).click();
    await page.waitForFunction(() => PLAN.brouillon.pages.length === 5);
  });

  test('l’onglet Plan se met en plein écran : le bouton l’étend à la fenêtre, Échap ou quitter l’onglet en sort', async () => {
    // Le plan du test d'avant est ouvert dans son onglet.
    await page.waitForSelector('#chantierPlan:not([hidden]) #chantierPlanPlein');
    const plein = () => page.evaluate(() => {
      const r = document.querySelector('#chantierPlan').getBoundingClientRect();
      return { classe: document.querySelector('#chantierPlan').classList.contains('chantier-plan-plein'), couvre: r.left === 0 && r.top === 0 && r.width >= window.innerWidth - 20 && r.height === window.innerHeight };
    });
    assert.deepEqual(await plein(), { classe: false, couvre: false });
    await page.locator('#chantierPlanPlein').click();
    await page.waitForSelector('#chantierPlan.chantier-plan-plein #chantierPlanPlein[aria-pressed="true"]');
    assert.deepEqual(await plein(), { classe: true, couvre: true });
    assert.equal(await page.locator('#chantierPlan [data-plan-step]').first().isVisible(), true, 'le contenu du plan y est');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#chantierPlan:not(.chantier-plan-plein) #chantierPlanPlein[aria-pressed="false"]');
    // Redessinée, la barre garde l'état ; quitter l'onglet quitte le plein écran.
    await page.locator('#chantierPlanPlein').click();
    await page.waitForSelector('#chantierPlan.chantier-plan-plein');
    await page.evaluate(() => { planBarre(chantierPage); chantierAllerOnglet('pages'); });
    await page.waitForSelector('#chantierPlan:not(.chantier-plan-plein)', { state: 'attached' });
    await onglet('plan');
    assert.equal(await page.locator('#chantierPlanPlein').getAttribute('aria-pressed'), 'false');
  });

  test('un plan se coche dans son onglet « Plan » : la barre le compte, la question l’emporte', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    const w = (await app.api('POST', '/api/workspaces', { name: 'Plan coché', goal: 'x', criteria: { tickets: ['PLQ-1'] } })).body;
    const planId = app.db.prepare(`INSERT INTO jira_plan (uid, label, ticket_keys_json, status, created_at, updated_at)
      VALUES ('plan-coche', 'Ordre PLQ', '["PLQ-1"]', 'done', datetime('now'), datetime('now'))`).run().lastInsertRowid;
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.click(`#chantierListe [data-chantier="${w.uid}"]`);
    await page.waitForSelector(`#chantierPage[data-uid="${w.uid}"]`);
    await onglet('plan');
    assert.ok(await page.locator('#chantierPiocheBarre').isVisible(), 'la barre est là où l’on coche');
    await page.locator(`#chantierPlanBarre [data-chpioche="plan|${planId}"]`).click();
    await page.locator('#chantierDemander', { hasText: '1' }).waitFor();
    await page.click('#chantierDemander');
    await page.locator('#taskChantierSelection:not([hidden])').waitFor();
    assert.match(await page.locator('#taskChantierSelection').textContent(), /1 plan/);
    await page.fill('#taskForm [name="prompt"]', 'Le plan coché est-il encore bon ?');
    await page.click('#taskSubmit');
    const lireQ = () => app.db.prepare("SELECT * FROM question WHERE prompt = 'Le plan coché est-il encore bon ?'").get();
    await attendreServeur(async () => Boolean(lireQ()), 'la question enregistrée');
    assert.deepEqual(JSON.parse(lireQ().chantier_selection_json), { workspace_uid: w.uid, mrs: [], tickets: [], pages: [], plans: [Number(planId)] });
  });

  test('aucune erreur de page', () => {
    assert.deepEqual(erreurs, []);
    assert.ok(mrId > 0);
  });
});
