'use strict';
/* TRANSVERSE — LES ADRESSES DES OBJETS (`#/reviews/…`, `#/sessions/…`, `#/notes/…`).
 *
 * Déjà éprouvés ailleurs : chaque saveur de `#/sessions/<saveur>/<id>` chargée depuis l'URL
 * (e2e-menu-devia-liste), `#/notes/<id>` au chargement (e2e-qol-4e-passe), et l'adresse ÉCRITE
 * quand on ouvre un rapport, une session ou une page depuis un écran (menus Reviews, Notes,
 * Statistiques, Agents).
 *
 * Ici, le routage lui-même, au navigateur :
 *   - `#/reviews/<id>` AU CHARGEMENT, pour une MR reviewée puis pour une MR traitée (le bon stade) ;
 *   - l'ancienne forme `#/sessions/<id>` (sans saveur) ;
 *   - ce qui ne mène nulle part — objet disparu, route inconnue, `#/jira/…` qui n'existe pas —
 *     ne casse rien et n'emmène nulle part ;
 *   - un lien collé dans l'application ouverte (`hashchange`) ;
 *   - Précédent / Suivant du navigateur entre deux rapports et une page ;
 *   - changer d'onglet oublie l'adresse, et le rechargement suivant ne ramène pas à l'objet ;
 *   - un clic pendant un routage encore en vol gagne ;
 *   - le lien l'emporte sur la restauration du dernier onglet, et sur le brief du matin.
 *
 * Chaque scénario de chargement ouvre un CONTEXTE neuf (stockage vierge, ou préparé avant le
 * premier script) : c'est la situation de quelqu'un qui clique un lien reçu.
 *
 * Un seul `startApp()`, un seul navigateur. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const seed = require('./helpers/stats-seed');

const { dispo } = navigateurDispo();

describe('Transverse — les adresses des objets et l’historique du navigateur', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let donnees; let pageNote;
  const contextes = [];
  const erreurs = [];

  before(async () => {
    app = await startApp();
    await app.configure();
    donnees = await seed.semerTout(app);
    pageNote = (await app.api('POST', '/api/notes', { title: 'Page adressée', content: '# ici' })).body;
    navigateur = await lancerNavigateur();
  });

  after(async () => {
    for (const c of contextes) await c.close().catch(() => {});
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  /* Une page dans un contexte NEUF. `stockage` est posé avant le premier script de la page —
     une seule fois : un rechargement garde ce que l'application a écrit depuis. */
  async function nouvellePage({ onglet = null, briefVu = true } = {}) {
    const contexte = await navigateur.newContext({ viewport: { width: 1500, height: 1000 } });
    contextes.push(contexte);
    await contexte.addInitScript(({ o, vu }) => {
      try {
        if (sessionStorage.getItem('__pose')) return;
        sessionStorage.setItem('__pose', '1');
        if (o) localStorage.setItem('aidevtools_tab', o);
        if (vu) localStorage.setItem('mergerie_brief_seen', new Date().toDateString());
      } catch { /* stockage refusé */ }
    }, { o: onglet, vu: briefVu });
    const page = await contexte.newPage();
    page.on('pageerror', (e) => erreurs.push(e.message));
    return page;
  }
  const hash = (page) => page.evaluate(() => window.location.hash);
  const actif = async (page, onglet) => page.locator(`#tab-${onglet}`).evaluate((el) => el.classList.contains('active'));
  // Le rapport de cette MR est à l'écran (son titre est dans le détail, et l'adresse le désigne).
  /* En cas d'échec, l'ÉTAT RÉEL plutôt qu'un « Timeout » : une course de routage ne se reproduit que sur
     le runner chargé, et le message est alors tout ce qu'on en voit. */
  async function rapportOuvert(page, mrId, titre) {
    try {
      await page.waitForFunction((h) => window.location.hash === h, `#/reviews/${mrId}`);
      await page.waitForFunction((t) => (document.querySelector('#reportDetail') || {}).textContent?.includes(t), titre);
    } catch (e) {
      const etat = await page.evaluate(() => ({
        hash: window.location.hash, selectedMr, historique: history.length, enRoutage, seqRoutage,
        detail: ((document.querySelector('#reportDetail h2, #reportDetail h3') || {}).textContent || (document.querySelector('#reportDetail') || {}).textContent || '').trim().slice(0, 80),
        onglet: (document.querySelector('.tab.active') || {}).id, segment: currentSeg,
      })).catch(() => ({}));
      throw new Error(`rapport ${mrId} (« ${titre} ») attendu ; état : ${JSON.stringify(etat)} — ${e.message.split('\n')[0]}`);
    }
  }

  /* ------------------------------------------------------ au chargement ---- */

  test('#/reviews/<id> d’une MR reviewée ouvre Reviews → Reviewées sur son rapport', async () => {
    const page = await nouvellePage();
    await page.goto(`${app.base}/#/reviews/${donnees.mr.a2}`);
    await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
    await page.waitForSelector('#tab-review.active .segmented [data-seg="reviewed"].active');
    await page.waitForSelector(`#reportList .card.active[data-id="${donnees.mr.a2}"]`);
  });

  test('#/reviews/<id> d’une MR traitée ouvre le stade « Traitées »', async () => {
    const page = await nouvellePage();
    await page.goto(`${app.base}/#/reviews/${donnees.mr.a3}`);
    await rapportOuvert(page, donnees.mr.a3, 'Alpha traitée');
    await page.waitForSelector('#tab-review.active .segmented [data-seg="done"].active');
  });

  test('l’ancienne forme #/sessions/<id> (sans saveur) ouvre la session de codage', async () => {
    const page = await nouvellePage();
    await page.goto(`${app.base}/#/sessions/${donnees.t.code}`);
    await page.waitForSelector('#tab-task.active .subnav [data-kind="code"].active');
    await page.waitForSelector(`#tab-task.active #taskList .task-row[data-task="${donnees.t.code}"]`);
    // L'adresse est réécrite sous sa forme complète : c'est elle qu'on copiera ensuite.
    await page.waitForFunction((h) => window.location.hash === h, `#/sessions/code/${donnees.t.code}`);
  });

  test('un objet disparu (#/reviews/999999) ne mène nulle part et ne casse rien', async () => {
    const page = await nouvellePage();
    const avant = erreurs.length;
    await page.goto(`${app.base}/#/reviews/999999`);
    await page.waitForSelector('#tab-review.active');
    // La liste des reviewées est arrivée : le routage a eu sa réponse, et s'est arrêté là.
    await page.waitForSelector('#reportList .card[data-id]');
    assert.equal(await page.locator('#reportList .card.active').count(), 0, 'aucun rapport n’est ouvert');
    assert.equal(erreurs.length, avant, 'aucune erreur JavaScript');
  });

  for (const route of ['#/inconnu/12', '#/jira/PROJ-1', '#/reviews/', '#/sessions/code/abc']) {
    test(`une adresse sans objet (${route}) laisse l’application ouvrir son écran habituel`, async () => {
      const page = await nouvellePage({ onglet: 'dashboard' });
      const avant = erreurs.length;
      await page.goto(`${app.base}/${route}`);
      await page.waitForSelector('#tab-dashboard.active');
      await page.waitForSelector('#dashKpi, #dashboard .errbox', { state: 'attached' });
      assert.equal(erreurs.length, avant, 'aucune erreur JavaScript');
    });
  }

  /* --------------------------------------------------- application ouverte ---- */

  test('un lien collé dans l’application ouverte (hashchange) ouvre l’objet', async () => {
    const page = await nouvellePage({ onglet: 'dashboard' });
    await page.goto(app.base);
    await page.waitForSelector('#tab-dashboard.active');
    await page.evaluate((id) => { window.location.hash = `#/notes/${id}`; }, pageNote.id);
    await page.waitForSelector('#tab-notes.active #notesSubPages:not([hidden])');
    await page.waitForFunction((t) => (document.querySelector('#pageTitle') || {}).value === t, 'Page adressée');
  });

  test('Précédent et Suivant parcourent les rapports et la page ouverts', async () => {
    const page = await nouvellePage();
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('.segmented [data-seg="reviewed"]').click();
    await page.locator(`#reportList .card[data-id="${donnees.mr.a2}"] .title`).click();
    await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
    await page.locator(`#reportList .card[data-id="${donnees.mr.b1}"] .title`).click();
    await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
    await page.evaluate((id) => { window.location.hash = `#/notes/${id}`; }, pageNote.id);
    await page.waitForFunction((t) => (document.querySelector('#pageTitle') || {}).value === t, 'Page adressée');

    await page.goBack();
    await page.waitForSelector('#tab-review.active');
    await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
    await page.goBack();
    await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
    await page.goForward();
    await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
    await page.goForward();
    await page.waitForSelector('#tab-notes.active');
    await page.waitForFunction((h) => window.location.hash === h, `#/notes/${pageNote.id}`);
  });

  /* UN RECHARGEMENT DE FOND NE RÉÉCRIT PAS L'ADRESSE. La découverte lancée à l'ouverture de Reviews relit le
     rapport ouvert (`openReport(…, { keep: true })`) ; arrivée APRÈS qu'on est passé aux Notes — l'ordre d'un
     runner chargé —, elle reposait `#/reviews/<id>` par-dessus, et Précédent ramenait aux Notes. */
  test('la relecture de fond du rapport ouvert ne touche ni l’adresse ni l’historique', async () => {
    const page = await nouvellePage();
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('.segmented [data-seg="reviewed"]').click();
    await page.locator(`#reportList .card[data-id="${donnees.mr.b1}"] .title`).click();
    await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
    await page.evaluate((id) => { window.location.hash = `#/notes/${id}`; }, pageNote.id);
    await page.waitForFunction((t) => (document.querySelector('#pageTitle') || {}).value === t, 'Page adressée');
    const avant = await page.evaluate(() => history.length);
    await page.evaluate(() => rafraichirApresDecouverte());     // la découverte de fond, arrivée en retard
    assert.equal(await page.evaluate(() => window.location.hash), `#/notes/${pageNote.id}`);
    assert.equal(await page.evaluate(() => history.length), avant, 'aucune entrée d’historique ajoutée');
    await page.goBack();
    await page.waitForSelector('#tab-review.active');
    await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
  });

  test('deux ouvertures de rapport en vol : le dernier rapport demandé reste à l’écran, et son adresse', async () => {
    const page = await nouvellePage();
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('.segmented [data-seg="reviewed"]').click();
    await page.waitForSelector(`#reportList .card[data-id="${donnees.mr.b1}"]`);
    // La réponse du premier rapport arrive APRÈS celle du second : l'ordre que la lenteur d'un runner produit.
    let liberer; const retenue = new Promise((r) => { liberer = r; });
    let demandee; const partie = new Promise((r) => { demandee = r; });
    await page.route(`**/api/mrs/${donnees.mr.b1}`, async (route) => { demandee(); await retenue; await route.continue(); });
    await page.locator(`#reportList .card[data-id="${donnees.mr.b1}"] .title`).click();
    await partie;                                   // la requête du premier est en vol
    await page.locator(`#reportList .card[data-id="${donnees.mr.a2}"] .title`).click();
    await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
    const arrivee = page.waitForResponse((r) => r.url().endsWith(`/api/mrs/${donnees.mr.b1}`));
    liberer();
    await arrivee;
    // Deux frames : le temps que la réponse en retard soit traitée par l'écran.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.match(await page.locator('#reportDetail').innerText(), /Alpha mal notée/, 'le rapport en retard ne remplace pas le dernier demandé');
    assert.equal(await hash(page), `#/reviews/${donnees.mr.a2}`, 'et ne repose pas son adresse');
  });

  /* PRÉCÉDENT DEUX FOIS DE SUITE. Le premier retour rouvre b1 ; avant que sa lecture ne revienne, le second est déjà
     sur a2. La réponse de b1 arrivée ensuite reposait #/reviews/b1 par-dessus a2 : l’écran sautait au rapport quitté
     et l’historique prenait une entrée — le flaky de « Précédent et Suivant » sur un runner chargé. */
  test('Précédent pendant la réouverture du rapport précédent : l’adresse reste celle du dernier retour', async () => {
    const page = await nouvellePage();
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('.segmented [data-seg="reviewed"]').click();
    await page.locator(`#reportList .card[data-id="${donnees.mr.a2}"] .title`).click();
    await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
    await page.locator(`#reportList .card[data-id="${donnees.mr.b1}"] .title`).click();
    await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
    await page.evaluate((id) => { window.location.hash = `#/notes/${id}`; }, pageNote.id);
    await page.waitForFunction((t) => (document.querySelector('#pageTitle') || {}).value === t, 'Page adressée');
    let liberer; const retenue = new Promise((r) => { liberer = r; });
    let demandee; const partie = new Promise((r) => { demandee = r; });
    await page.route(`**/api/mrs/${donnees.mr.b1}`, async (route) => { demandee(); await retenue; await route.continue(); });
    // La liste que relit le retour vers a2 est retenue aussi : a2 n’est pas encore rouvert quand b1 répond.
    let libererListe; const retenueListe = new Promise((r) => { libererListe = r; });
    let listeDemandee; const listePartie = new Promise((r) => { listeDemandee = r; });
    try {
      await page.goBack();
      await partie;                                 // la réouverture de b1 est en vol
      await page.route('**/api/mrs?status=*', async (route) => { listeDemandee(); await retenueListe; await route.continue(); });
      const avant = await page.evaluate(() => history.length);
      await page.goBack();
      await page.waitForFunction((h) => window.location.hash === h, `#/reviews/${donnees.mr.a2}`);
      await listePartie;                            // le retour vers a2 attend sa liste
      const arrivee = page.waitForResponse((r) => r.url().endsWith(`/api/mrs/${donnees.mr.b1}`));
      liberer();
      await arrivee;
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal(await hash(page), `#/reviews/${donnees.mr.a2}`, 'la réponse en retard ne repose pas son adresse');
      assert.equal(await page.evaluate(() => history.length), avant, 'aucune entrée d’historique ajoutée');
      libererListe();
      await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
      await page.goForward();
      await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
    } finally {
      liberer(); libererListe();
      await page.unroute(`**/api/mrs/${donnees.mr.b1}`); await page.unroute('**/api/mrs?status=*');
    }
  });

  /* UNE OUVERTURE DE NOTE EN RETARD NE REPOSE PAS SON ADRESSE. Poser `#/notes/<id>` déclenche DEUX routages
     (popstate puis hashchange) : le premier, périmé, lit la page lui aussi. Sur le runner chargé, sa lecture
     finissait après un Précédent — et poussait `#/notes/<id>` par-dessus le rapport où l'on revenait :
     le Précédent suivant ramenait aux Notes (vu dans « Précédent et Suivant… », 1 fois sur 12 en CI). */
  test('Précédent pendant une ouverture de note en retard : l’adresse reste celle du retour', async () => {
    const page = await nouvellePage();
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('.segmented [data-seg="reviewed"]').click();
    await page.locator(`#reportList .card[data-id="${donnees.mr.b1}"] .title`).click();
    await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
    let liberer; const retenue = new Promise((r) => { liberer = r; });
    let premiere = true;
    await page.route(`**/api/notes/${pageNote.id}`, async (route) => {
      if (premiere) { premiere = false; await retenue; }   // la lecture du routage périmé
      await route.continue();
    });
    try {
      await page.evaluate((id) => { window.location.hash = `#/notes/${id}`; }, pageNote.id);
      await page.waitForFunction((t) => (document.querySelector('#pageTitle') || {}).value === t, 'Page adressée');
      await page.goBack();
      await rapportOuvert(page, donnees.mr.b1, 'Beta bien notée');
      const avant = await page.evaluate(() => history.length);
      const arrivee = page.waitForResponse((r) => r.url().endsWith(`/api/notes/${pageNote.id}`));
      liberer();
      await arrivee;
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal(await hash(page), `#/reviews/${donnees.mr.b1}`, 'la lecture en retard ne repose pas son adresse');
      assert.equal(await page.evaluate(() => history.length), avant, 'aucune entrée d’historique ajoutée');
      assert.equal(await actif(page, 'review'), true);
    } finally {
      liberer();
      await page.unroute(`**/api/notes/${pageNote.id}`);
    }
  });

  test('changer d’onglet oublie l’adresse ; le rechargement rouvre l’onglet, pas l’objet', async () => {
    const page = await nouvellePage();
    await page.goto(`${app.base}/#/reviews/${donnees.mr.a2}`);
    await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
    await page.locator('nav button[data-tab="dashboard"]').click();
    await page.waitForSelector('#tab-dashboard.active');
    assert.equal(await hash(page), '', 'l’adresse de l’objet est quittée avec lui');
    await page.reload();
    await page.waitForSelector('#tab-dashboard.active');
    assert.equal(await hash(page), '');
    assert.equal(await actif(page, 'review'), false);
  });

  test('un clic pendant un routage encore en vol gagne sur le routage', async () => {
    const page = await nouvellePage();
    // On RETIENT la liste des reviewées : le routage attend dessus tant qu'on ne la libère pas.
    let liberer;
    const retenue = new Promise((r) => { liberer = r; });
    let vue = false;
    await page.route(/\/api\/mrs\?status=reviewed/, async (route) => { vue = true; await retenue; await route.continue(); });
    const rapports = [];
    page.on('request', (r) => { if (new URL(r.url()).pathname === `/api/mrs/${donnees.mr.a2}`) rapports.push(r.url()); });

    await page.goto(`${app.base}/#/reviews/${donnees.mr.a2}`);
    await page.waitForSelector('#tab-review.active');
    await attendreServeur(async () => vue, 'le routage attend la liste');
    await page.locator('nav button[data-tab="notes"]').click();       // l'utilisateur reprend la main
    await page.waitForSelector('#tab-notes.active');
    liberer();
    // La liste arrive et se dessine : le routage a eu sa réponse, et doit s'être abstenu.
    await page.waitForSelector('#reportList .card[data-id]', { state: 'attached' });
    await page.evaluate(() => fetch('/api/status').then((r) => r.text()));
    assert.equal(await actif(page, 'notes'), true, 'on reste là où l’on a cliqué');
    assert.equal(await hash(page), '', 'aucune adresse posée après coup');
    assert.deepEqual(rapports, [], 'le rapport n’a même pas été demandé');
    await page.unroute(/\/api\/mrs\?status=reviewed/);
  });

  /* ------------------------------------------------ le lien contre l'accueil ---- */

  /* BUG : `restoreTab()` (public/app.js, « Init ») met en file l'ouverture du DERNIER onglet
     (`queueMicrotask(atterrir)`) ; `ouvrirDepuisAdresse()` part avant, pose `enRoutage`, et le
     clic de restauration — qui ne s'annonce pas comme un geste de l'utilisateur — passe donc
     sans annuler le routage mais en CHANGEANT d'onglet. Le rapport s'ouvre dans l'onglet
     Reviews… masqué derrière celui de la dernière visite. Le commentaire promet l'inverse :
     « une adresse collée l'emporte sur le dernier onglet ». */
  test('le lien l’emporte sur la restauration du dernier onglet', async () => {
    const page = await nouvellePage({ onglet: 'dashboard' });
    await page.goto(`${app.base}/#/reviews/${donnees.mr.a2}`);
    await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
    assert.equal(await actif(page, 'review'), true, 'on voit le rapport du lien, pas les statistiques de la veille');
  });

  /* Même course, par l'autre chemin : à la première ouverture du jour, le brief est posé APRÈS la
     réponse de /api/config, donc après le départ du routage — et il gagne. */
  test('le lien l’emporte sur le brief du matin à la première ouverture du jour', async () => {
    await app.api('PUT', '/api/config', { brief_on_open: '1' });
    try {
      const page = await nouvellePage({ briefVu: false });
      await page.goto(`${app.base}/#/reviews/${donnees.mr.a2}`);
      await rapportOuvert(page, donnees.mr.a2, 'Alpha mal notée');
      // Le brief a été décidé (il est marqué vu) : l'écran ne bougera plus.
      await page.waitForFunction(() => localStorage.getItem('mergerie_brief_seen') === new Date().toDateString());
      await page.evaluate(() => fetch('/api/status').then((r) => r.text()));
      assert.equal(await actif(page, 'review'), true, 'on voit le rapport du lien, pas le brief');
    } finally {
      await app.api('PUT', '/api/config', { brief_on_open: '0' });
    }
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
