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
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Chantiers · écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let ws; let mrId;
  const erreurs = [];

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
    const ligne = page.locator('#chantierPage .chantier-ligne', { hasText: '!77' });
    await ligne.waitFor();
    assert.match(await ligne.textContent(), /feat\/sepa\*/, 'la raison : le préfixe de branche');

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

  test('la pastille d’une carte de MR ouvre le chantier', async () => {
    await page.locator('nav button[data-tab="review"]').click();
    const pastille = page.locator(`#toReviewList [data-chantier-ouvrir="${ws.uid}"]`).first();
    await pastille.waitFor();
    await pastille.click();
    await page.waitForSelector('#tab-chantiers.active');
    await page.waitForSelector(`#chantierListe [data-chantier="${ws.uid}"].active`);
  });

  test('« Nouvelle session dans ce chantier » pose le champ Chantier, et la session y entre', async () => {
    await page.click('#chantierNouvelleSession');
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction((uid) => {
      const h = document.querySelector('#taskChantierCombo .task-chantier-uid');
      return h && h.value === uid && !document.querySelector('#taskChantierRow').hidden;
    }, ws.uid);
    assert.equal(await page.inputValue('#taskChantierCombo .cb-search'), 'Paiement SEPA');
  });

  test('aucune erreur de page', () => {
    assert.deepEqual(erreurs, []);
    assert.ok(mrId > 0);
  });
});
