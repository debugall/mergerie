'use strict';
/* MESURER AVANT DE CORRIGER (`data/mesures.js`, `public/js/transverse/mesure.js`) : où l'interface fait attendre, et
 * quels gestes on répète — relevés sur le poste, en totaux par jour, sans aucun contenu.
 *
 * Ce fichier prouve : ce que le serveur garde et ce qu'il ignore (une action qui n'a pas la forme d'un identifiant,
 * des nombres absurdes), l'oubli après trente jours ; qu'un clic réel est mesuré, qu'un appel LENT se lit dans la
 * moyenne, qu'un geste répété onze fois ressort ; que le titre d'une carte n'entre jamais dans le relevé ; et que
 * Réglages → Général montre les deux tableaux et sait tout effacer.
 *
 * On n'attend jamais « une minute » : l'écran du relevé fait partir ce que le navigateur retient, et l'on interroge
 * le serveur jusqu'à ce qu'il le porte. Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const ATTENTE = 30000;

describe('Mesures · lenteurs et gestes répétés, relevés sur le poste', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page;
  const erreurs = [];
  const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, r.text); return r.body; };
  const resume = async () => ok(await app.api('GET', '/api/mesures'));
  const lignes = () => app.db.prepare('SELECT * FROM mesure_geste ORDER BY ecran, action').all();
  const jour = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  /* Le navigateur n'envoie ses totaux qu'une fois par minute : on les fait partir, comme le fait l'écran du relevé. */
  const vider = () => page.evaluate(() => document.dispatchEvent(new CustomEvent('mergerie:mesures-vider')));
  async function jusqua(arrive, quoi) {
    await attendreServeur(async () => { await vider(); return arrive(await resume()); }, quoi, ATTENTE);
  }
  const versReglages = async (sub) => {
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator(`#tab-admin .subnav [data-sub="${sub}"]`).click();
    await page.waitForSelector(`#sub-${sub}.active`, { timeout: ATTENTE });
  };

  before(async () => {
    app = await startApp();
    await app.configure();
    ok(await app.api('PUT', '/api/config', { brief_on_open: '0' }));
    ok(await app.api('POST', '/api/questions', { prompt: 'Pourquoi la recette est-elle lente ?', label: 'TITRE-SECRET-DE-CARTE' }));
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.waitForSelector('nav button[data-tab="task"]', { timeout: ATTENTE });
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  /* ------------------------------------------------------------------ le serveur ---- */

  test('le serveur garde des totaux par jour, et ignore ce qui n’a pas la forme d’une action', async () => {
    const r = ok(await app.api('POST', '/api/mesures', { lignes: [
      { ecran: 'review', action: '#btnDiscover', n: 2, ms: 900, max: 700, lents: 0, clics: 4, appel: 'GET /mrs/:x', appel_ms: 600 },
      { ecran: 'review', action: '#btnDiscover', n: 1, ms: 1500, max: 1500, lents: 1, clics: 1, appel: 'POST /discover', appel_ms: 1400 },
      { ecran: 'review', action: 'Refonte du panier de Claire', n: 1, ms: 10, max: 10 },   // un TEXTE : refusé
      { ecran: 'un écran', action: '#x', n: 1, ms: 10, max: 10 },
      { ecran: 'task', action: 'i18n:ui.cancel', n: 0, ms: 10 },                            // zéro geste : rien
      { ecran: 'task', action: '[data-seg=done]', n: 3, ms: 9e12, max: 9e12, lents: 99, clics: -4, appel: 'GET /jira/issue/SECRET-12', appel_ms: 900 },
      null, 'n’importe quoi',
    ] }));
    assert.equal(r.gardees, 3);
    assert.deepEqual(lignes().map((l) => [l.ecran, l.action, l.n, l.ms_total, l.ms_max, l.lents, l.clics_total]), [
      ['review', '#btnDiscover', 3, 2400, 1500, 1, 5],
      ['task', '[data-seg=done]', 3, 180000, 60000, 3, 0],   // bornés : une minute au plus par geste, pas plus de lents que de gestes
    ]);
    assert.deepEqual(lignes().map((l) => [l.appel, l.appel_ms]), [['POST /discover', 1400], ['', 0]], 'le plus lent reste ; un appel qui porte une clé est refusé');
    assert.deepEqual((await resume()).lents.map((l) => l.appel), ['', 'POST /discover']);
    assert.equal(ok(await app.api('POST', '/api/mesures', { lignes: 'pas une liste' })).gardees, 0);
  });

  test('le résumé classe les attentes par moyenne, à partir de trois mesures ; passé trente jours, on oublie', async () => {
    const vieux = new Date(Date.now() - 40 * 86400e3);
    app.db.prepare("INSERT INTO mesure_geste (jour, ecran, action, n, ms_total, ms_max, lents, clics_total) VALUES (?, 'review', '#vieux', 50, 500000, 20000, 50, 50)").run(jour(vieux));
    ok(await app.api('POST', '/api/mesures', { lignes: [{ ecran: 'admin', action: '#deuxFois', n: 2, ms: 40000, max: 30000, lents: 2, clics: 2 }] }));
    assert.equal(lignes().some((l) => l.action === '#vieux'), false, 'la ligne de quarante jours est partie');
    const d = await resume();
    assert.deepEqual(d.lents.map((l) => [l.action, l.moyenne_ms, l.max_ms, l.n]), [['[data-seg=done]', 60000, 60000, 3], ['#btnDiscover', 800, 1500, 3]],
      '#deuxFois, mesuré deux fois, n’est pas une lenteur');
    assert.deepEqual(d.repetes, [], 'rien n’a été fait plus de dix fois dans une journée');
    assert.equal(d.gestes, 8);
    assert.equal(ok(await app.api('DELETE', '/api/mesures')).effacees, 3);
    assert.equal((await resume()).gestes, 0);
  });

  /* ------------------------------------------------------------------ l'écran ---- */

  test('un clic réel est mesuré : l’écran d’où il part, l’action par son attribut, une durée', async () => {
    // L'écran d'un geste est celui d'où l'on clique : on part de Dev IA les trois fois.
    await page.locator('nav button[data-tab="task"]').click();
    await page.waitForSelector('#tab-task.active');
    for (let i = 0; i < 3; i += 1) {
      await page.locator('nav button[data-tab="review"]').click();
      await page.waitForSelector('#tab-review.active');
      await page.locator('nav button[data-tab="task"]').click();
      await page.waitForSelector('#tab-task.active');
    }
    await jusqua((d) => (d.lents.find((l) => l.action === '[data-tab=review]') || {}).n >= 3, 'les trois passages vers Reviews sont relevés');
    const l = (await resume()).lents.find((x) => x.action === '[data-tab=review]');
    assert.equal(l.ecran, 'task', 'on cliquait depuis Dev IA');
    assert.ok(l.moyenne_ms >= 0 && l.max_ms < 15000, `une durée plausible (${l.moyenne_ms} ms)`);
  });

  test('un appel lent se lit dans la moyenne : la mesure va jusqu’à la réponse du serveur', async () => {
    await page.route('**/api/rules', async (route) => { await new Promise((r) => { setTimeout(r, 1200); }); await route.continue(); });
    await versReglages('repos');
    for (let i = 0; i < 3; i += 1) {
      const [rep] = await Promise.all([
        page.waitForResponse((x) => /\/api\/rules$/.test(x.url()), { timeout: ATTENTE }),
        page.locator('#tab-admin .subnav [data-sub="rules"]').click(),
      ]);
      assert.equal(rep.status(), 200);
      await page.locator('#tab-admin .subnav [data-sub="repos"]').click();
      await page.waitForSelector('#sub-repos.active');
    }
    await page.unroute('**/api/rules');
    await jusqua((d) => (d.lents.find((l) => l.action === '[data-sub=rules]') || {}).n >= 3, 'les trois ouvertures des règles sont relevées');
    const l = (await resume()).lents.find((x) => x.action === '[data-sub=rules]');
    assert.equal(l.ecran, 'admin');
    assert.ok(l.moyenne_ms >= 1000, `l’attente de 1,2 s est dans la moyenne (${l.moyenne_ms} ms)`);
    assert.equal(l.lents, 3, 'trois gestes au-delà d’une seconde');
    assert.equal((await resume()).lents[0].action, '[data-sub=rules]', 'c’est la pire attente du relevé');
    assert.equal(l.appel, 'GET /rules');
    assert.ok(l.appel_ms >= 1000);
  });

  test('l’âge des cartes d’agents, chargé après l’affichage, ne compte pas dans l’attente de l’onglet', async () => {
    const faux = { id: 9901, name: 'Domaine', description: '', kind: 'explore', is_domain: true, knowledge_prompt: 'x', repos: [], scope_kind: 'repos',
      knowledge: { version: 1 }, run_count: 0, system_prompt: '', prompt_template: '{question}', permission_mode: '' };
    let demande = 0;
    let liberer; const retenu = new Promise((r) => { liberer = r; });
    await page.route('**/api/agents', (route) => route.fulfill({ json: [faux] }));
    await page.route('**/api/agents/9901/age', async (route) => { demande += 1; await retenu; await route.fulfill({ json: {} }); });
    await page.locator('nav button[data-tab="agents"]').click();
    await attendreServeur(async () => demande > 0, 'l’âge est demandé', ATTENTE);
    // La mesure se clôt alors que l'âge n'a toujours pas répondu.
    await attendreServeur(async () => { await vider(); return lignes().some((l) => l.action === '[data-tab=agents]'); }, 'l’onglet est mesuré sans attendre l’âge', ATTENTE);
    liberer();
    await page.unroute('**/api/agents/9901/age');
    await page.unroute('**/api/agents');
    assert.equal(lignes().some((l) => /\/age$/.test(l.appel)), false);
  });

  test('le bouton d’une carte est nommé par sa classe, et un geste en série compte un clic chacun', async () => {
    await page.evaluate(() => {
      const b = document.createElement('button');
      b.id = ''; b.className = 'btn btn-sm btn-essai-mesure'; b.dataset.id = '12'; b.textContent = 'x';
      document.querySelector('.tab.active, section.active').prepend(b);
    });
    for (let i = 0; i < 4; i += 1) await page.locator('.btn-essai-mesure').click();
    await jusqua(() => (lignes().find((l) => l.action === '.btn-essai-mesure') || {}).n >= 4, 'le bouton est relevé sous son nom');
    const l = lignes().find((x) => x.action === '.btn-essai-mesure');
    assert.ok(l.clics_total >= 4 && l.clics_total - 3 <= 6, `trois des quatre n’ont coûté qu’un clic (${l.clics_total})`);
  });

  test('un geste fait onze fois dans la journée ressort, avec le nombre de clics pour y arriver', async () => {
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#tab-review.active');
    for (let i = 0; i < 11; i += 1) {
      await page.locator(`[data-seg="${i % 2 ? 'to_review' : 'reviewed'}"]`).first().click();
    }
    await jusqua((d) => d.repetes.length > 0 || d.lents.filter((l) => /^\[data-seg=/.test(l.action)).reduce((n, l) => n + l.n, 0) >= 11, 'les onze clics sont relevés');
    const segs = lignes().filter((l) => /^\[data-seg=/.test(l.action));
    assert.equal(segs.reduce((n, l) => n + l.n, 0), 11);
    assert.ok(segs.every((l) => l.ecran === 'review'));
    // Six fois l'un, cinq fois l'autre : aucun des deux ne passe dix. Cinq clics de plus sur le premier, et il ressort.
    for (let i = 0; i < 5; i += 1) {
      await page.locator('[data-seg="to_review"]').first().click();
      await page.locator('[data-seg="reviewed"]').first().click();
    }
    await jusqua((d) => d.repetes.some((r) => r.action === '[data-seg=reviewed]'), 'le geste répété ressort');
    const r = (await resume()).repetes.find((x) => x.action === '[data-seg=reviewed]');
    assert.equal(r.n, 11);
    assert.equal(r.par_jour, 11);
    assert.ok(r.clics > 1, `en moyenne ${r.clics} clics depuis l’arrivée sur l’écran`);
  });

  test('le titre d’une carte n’entre jamais dans le relevé', async () => {
    await page.locator('nav button[data-tab="task"]').click();
    await page.locator('[data-kind="ask"]').first().click();
    const carte = page.locator('#askList .card', { hasText: 'TITRE-SECRET-DE-CARTE' });
    await carte.waitFor({ timeout: ATTENTE });
    const avant = (await resume()).gestes;
    await carte.click();
    await jusqua((d) => d.gestes > avant, 'le clic sur la carte est relevé');
    const tout = JSON.stringify(lignes());
    assert.equal(/SECRET|recette/i.test(tout), false, 'ni le titre ni le prompt');
    assert.ok(lignes().every((l) => /^[\w#.:[\]=-]{1,80}$/.test(l.action) && /^[a-zA-Z][\w-]{0,39}$/.test(l.ecran)), 'des identifiants de la page, rien d’autre');
  });

  test('Réglages → Général montre les deux tableaux, et « Effacer » vide le relevé', async () => {
    await versReglages('config');
    await page.locator('#btnMesuresVoir').click();
    await page.waitForSelector('#mesuresVue [data-mesure-lente="[data-sub=rules]"]', { timeout: ATTENTE });
    const lente = page.locator('#mesuresVue [data-mesure-lente="[data-sub=rules]"]');
    assert.equal(await lente.locator('.mesure-lente').count(), 1, 'au-delà d’une seconde, la moyenne est mise en avant');
    assert.equal(await lente.locator('td').first().innerText(), 'Réglages', 'le nom de l’onglet, sans ses compteurs');
    assert.match(await lente.locator('.mesure-lente').innerText(), /^1[,.]\d s$/);
    assert.match(await lente.locator('td').last().innerText(), /^GET \/rules 1[,.]\d s$/);
    assert.equal(await page.locator('#mesuresVue [data-mesure-repetee="[data-seg=reviewed]"]').count(), 1);
    assert.match(await page.locator('#mesuresVue [data-mesures-total]').innerText(), /gestes relevés sur 1 jour/);
    assert.equal(await page.locator('#btnMesuresEffacer').isHidden(), false);

    await page.locator('#btnMesuresEffacer').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    await page.locator('#confirmOk').click();
    await page.waitForSelector('#mesuresVue [data-mesures-vide]', { timeout: ATTENTE });
    assert.equal(await page.locator('#btnMesuresEffacer').isHidden(), true);
    assert.deepEqual(await page.evaluate(() => ['settings.mesures.voir', 'settings.mesures.col.clics'].map((k) => I18N.en[k])),
      ['Show slow spots and repeated gestures', 'Clicks to get there']);
  });

  test('aucune erreur JavaScript pendant tout ce parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
