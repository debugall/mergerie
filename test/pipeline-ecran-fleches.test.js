'use strict';
/* LES FLÈCHES D'UN PIPELINE ET LEUR TRACÉ, À L'ÉCRAN (pipeline.md, catalogue E-FLE-01 à 14).
 *
 * Le tracé n'est jamais comparé en pixels : chaque flèche expose le sien (`data-points`), et les garanties du
 * routage — aucun tronçon sous une boîte, aucune superposition, croisements à angle droit hors coin et hors
 * étiquette, un point d'entrée par flèche, des étiquettes qui ne se recouvrent pas — sont rejouées sur ce que
 * l'écran a réellement dessiné, avant et après un glisser-déposer. Le reste (sélection, re-branchement, boucle,
 * pause, désactivation) se vérifie par ses attributs, puis par l'API une fois enregistré. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { R, N, F, doc, DEPART, ecran, lireDessin, manquementsRoutage } = require('./helpers/pipeline-editeur');

const { dispo } = navigateurDispo();

describe('Pipelines — les flèches à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let e; let exemple;
  const erreurs = [];
  /* Départ → A → B → C, plus une boucle B.echec → A (×2) et X posé à part. */
  const base = () => doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt: 'x' } }), N('b', 'agent', 2, 0, { nom: 'B' }), N('c', 'sortie', 3, 0, { nom: 'C' }), N('x', 'approbation', 3, 1, { nom: 'X' })],
    [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b'), F('f3', 'b', 'fait', 'c'), F('f4', 'b', 'echec', 'a', { max: 2, epuisee: null })]);
  const opacite = (locator) => locator.evaluate((el) => Number(getComputedStyle(el).opacity));

  before(async () => {
    app = await startApp();
    exemple = (await app.api('GET', '/api/pipeline-models')).body.modeles.find((m) => m.cle === 'ticket-mr').definition;
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
    page.on('pageerror', (x) => erreurs.push(x.message));
    e = ecran(app, page);
    await e.ouvrirOnglet();
  });
  after(async () => { if (navigateur) await navigateur.close(); if (app) await app.stop(); });

  test('E-FLE-01 — les tracés exposés (data-points) du pipeline d’exemple tiennent les garanties du routage', async () => {
    await e.ouvrir(exemple);
    const d = await lireDessin(page);
    assert.equal(d.traces.length, exemple.fleches.length, 'une flèche dessinée par flèche du document');
    assert.equal(d.boites.length, exemple.noeuds.length);
    for (const t of d.traces) assert.ok(t.points.length >= 2 && t.points.every((p) => p.length === 2 && p.every(Number.isFinite)), `points de ${t.id}`);
    assert.deepEqual(manquementsRoutage(d), []);
    // le point de départ est sur le bord droit de la source, l'arrivée sur le bord gauche de la cible
    const par = Object.fromEntries(d.boites.map((b) => [b.cle, b]));
    for (const t of d.traces) {
      assert.equal(t.points[0][0], par[t.de].x + par[t.de].w, `${t.id} sort par la droite`);
      assert.equal(t.points[t.points.length - 1][0], par[t.vers].x, `${t.id} entre par la gauche`);
    }
  });

  test('E-FLE-02 — après avoir déplacé un nœud, les mêmes garanties', async () => {
    await e.ouvrir(exemple);
    const avant = await lireDessin(page);
    // « Diagnostic » est glissé sur la case de « Base rouge » : une ligne s'insère, tout se re-route.
    const de = await e.boite('diag').boundingBox(), vers = await e.boite('base_rouge').boundingBox();
    await e.glisser({ x: de.x + 20, y: de.y + 6 }, { x: vers.x + vers.width / 2, y: vers.y + 6 });
    await page.waitForFunction(() => { const n = (c) => PL_FEN.editeur.definition().noeuds.find((k) => k.cle === c); return n('diag').lig < n('base_rouge').lig && n('diag').lig >= 2; });
    const apres = await lireDessin(page);
    assert.notDeepEqual(apres.traces.map((t) => t.points), avant.traces.map((t) => t.points), 'le tracé a été recalculé');
    assert.equal(apres.traces.length, exemple.fleches.length);
    assert.deepEqual(manquementsRoutage(apres), []);
  });

  test('E-FLE-03 — cliquer une flèche la sélectionne et ouvre son panneau', async () => {
    await e.ouvrir(base());
    await e.cliquerFleche('f2');
    assert.equal(await page.locator(`${R} .pl-fleche[data-sel]`).count(), 1);
    assert.equal(await e.panneau.getAttribute('data-sel'), 'fleche');
    assert.equal(await e.panneau.locator('[data-fl="issue"]').inputValue(), 'fait');
    assert.equal(await e.panneau.locator('[data-fl="vers"]').inputValue(), 'b');
    assert.equal(await e.panneau.locator('[data-bloc="boucle"]').count(), 0, 'une flèche ordinaire n’a pas de bloc « boucle »');
    await e.cliquerFleche('f4');
    assert.equal(await e.panneau.locator('[data-bloc="boucle"] [data-fl="max"]').inputValue(), '2');
  });

  test('E-FLE-04 — changer l’issue de départ, puis l’arrivée (par la liste, puis en glissant la pointe) : re-branchée, relue par l’API', async () => {
    await e.ouvrir(base());
    await e.cliquerFleche('f3');
    await e.panneau.locator('[data-fl="issue"]').selectOption('echec');
    await page.locator(`${R} .pl-fleche[data-id="f3"][data-issue="echec"]`).waitFor();
    // f4 partait déjà de B.echec : deux flèches de la même issue partent désormais ensemble
    await e.panneau.locator('[data-fl="vers"]').selectOption('x');
    await page.locator(`${R} .pl-fleche[data-id="f3"][data-vers="x"]`).waitFor();
    let p = await e.enregistrer();
    assert.deepEqual(p.definition.fleches.find((f) => f.id === 'f3'), { id: 'f3', de: 'b', issue: 'echec', vers: 'x' });
    // glisser la pointe de X vers C
    await e.cliquerFleche('f3');
    await e.glisser(await e.centre(page.locator(`${R} [data-poignee="f3"]`)), await e.centre(e.nomDe('c')));
    await page.locator(`${R} .pl-fleche[data-id="f3"][data-vers="c"]`).waitFor();
    p = await e.enregistrer();
    assert.equal(p.definition.fleches.find((f) => f.id === 'f3').vers, 'c');
    assert.equal(p.definition.fleches.find((f) => f.id === 'f3').max, undefined, 'elle ne ferme aucun cycle : pas de nombre');
  });

  test('E-FLE-05 — Suppr retire la flèche ; « Inverser » la retourne', async () => {
    await e.ouvrir(base());
    await e.cliquerFleche('f3');
    await e.panneau.locator('[data-pan="inverser"]').click();
    await page.locator(`${R} .pl-fleche[data-id="f3"][data-de="c"][data-vers="b"]`).waitFor();
    assert.deepEqual(await e.fleche('f3'), { id: 'f3', de: 'c', issue: 'fait', vers: 'b' });
    await e.cliquerFleche('f1');
    await e.touche('Delete');
    await e.fl('f1').waitFor({ state: 'detached' });
    assert.deepEqual((await e.definition()).fleches.map((f) => f.id), ['f2', 'f3', 'f4']);
    assert.equal((await e.definition()).noeuds.length, 5, 'les nœuds restent');
    // inverser une flèche qui se met à fermer un cycle (A → C → B existe, B → A le fermerait) : la question ;
    // refusée, elle reste comme elle était
    await e.relier('a', 'echec', 'c');
    await page.locator(`${R} .pl-fleche[data-de="a"][data-issue="echec"][data-vers="c"]`).waitFor();
    await e.cliquerFleche('f2');
    await e.panneau.locator('[data-pan="inverser"]').click();
    await e.passages(null);
    assert.deepEqual(await e.fleche('f2'), { id: 'f2', de: 'a', issue: 'fait', vers: 'b' });
  });

  test('E-FLE-06 — survol d’une flèche, puis d’une issue : la flèche s’allume sur toute sa longueur, les autres s’estompent', async () => {
    await e.ouvrir(base());
    const pt = await e.surFleche('f2', 0.5);
    await page.mouse.move(pt.x, pt.y);
    await page.locator(`${R} .pl-zone.pl-survol .pl-fleche[data-id="f2"][data-survol]`).waitFor();
    assert.deepEqual((await page.locator(`${R} .pl-noeud[data-survol]`).evaluateAll((els) => els.map((x) => x.dataset.cle))).sort(), ['a', 'b'], 'ses deux nœuds s’allument');
    assert.equal(await opacite(e.fl('f2')), 1);
    await page.waitForFunction((sel) => Number(getComputedStyle(document.querySelector(`${sel} .pl-fleche[data-id="f1"]`)).opacity) < 0.5, R);
    assert.ok(await e.fl('f2').locator('.pl-fl-trait').evaluate((p) => parseFloat(getComputedStyle(p).strokeWidth)) > await e.fl('f3').locator('.pl-fl-trait').evaluate((p) => parseFloat(getComputedStyle(p).strokeWidth)), 'épaissie, pas seulement colorée');
    // quitter la flèche éteint tout
    const fond = await e.zone.boundingBox();
    await page.mouse.move(fond.x + fond.width - 40, fond.y + fond.height - 40);
    await page.locator(`${R} .pl-zone:not(.pl-survol)`).waitFor();
    // le point de sortie d'une issue allume ses flèches
    const s = await e.centre(e.sortie('b', 'echec'));
    await page.mouse.move(s.x, s.y);
    await page.locator(`${R} .pl-zone.pl-survol .pl-fleche[data-id="f4"][data-survol]`).waitFor();
    assert.equal(await page.locator(`${R} .pl-fleche[data-survol]`).count(), 1);
  });

  test('E-FLE-07 — sélection d’un nœud : ses flèches entrantes et sortantes restent pleines, les autres s’estompent', async () => {
    await e.ouvrir(base());
    await e.selectionner('c');
    const fond = await e.zone.boundingBox();
    await page.mouse.move(fond.x + fond.width - 40, fond.y + fond.height - 40);
    await page.locator(`${R} .pl-zone.pl-sel-noeud:not(.pl-survol)`).waitFor();
    assert.deepEqual(await page.locator(`${R} .pl-fleche[data-voisine]`).evaluateAll((els) => els.map((x) => x.dataset.id)), ['f3']);
    await page.waitForFunction((sel) => Number(getComputedStyle(document.querySelector(`${sel} .pl-fleche[data-id="f1"]`)).opacity) < 1, R);
    assert.equal(await opacite(e.fl('f3')), 1);
    for (const id of ['f1', 'f2', 'f4']) assert.ok(await opacite(e.fl(id)) < 1, `${id} s’estompe`);
  });

  test('E-FLE-08 — une issue sans flèche a un point de sortie creux', async () => {
    await e.ouvrir(base());
    assert.equal(await e.sortie('a', 'fait').getAttribute('data-liee'), '1');
    assert.equal(await e.sortie('a', 'echec').getAttribute('data-liee'), '0');
    const fondBoite = await e.boite('a').evaluate((b) => getComputedStyle(b).backgroundColor);
    assert.equal(await e.sortie('a', 'echec').evaluate((b) => getComputedStyle(b).backgroundColor), fondBoite, 'creux : le fond de la boîte');
    assert.notEqual(await e.sortie('a', 'fait').evaluate((b) => getComputedStyle(b).backgroundColor), fondBoite, 'plein');
    // relier l'issue la remplit ; retirer la flèche la vide
    await e.relier('a', 'echec', 'x');
    await page.locator(`${R} .pl-sortie[data-noeud="a"][data-issue="echec"][data-liee="1"]`).waitFor();
    await e.touche('Control+z');
    await page.locator(`${R} .pl-sortie[data-noeud="a"][data-issue="echec"][data-liee="0"]`).waitFor();
  });

  test('E-FLE-09 — panneau d’une boucle : changer le nombre, l’étiquette ↺ ×n suit', async () => {
    await e.ouvrir(base());
    const etiquette = () => page.locator(`${R} .pl-etiq[data-etiq="f4"] text`).textContent();
    assert.equal(await etiquette(), '↺ ×2');
    await e.cliquerFleche('f4');
    await e.panneau.locator('[data-fl-pas="1"]').click();
    await page.locator(`${R} .pl-fleche[data-id="f4"][data-max="3"]`).waitFor();
    assert.equal(await etiquette(), '↺ ×3');
    await e.panneau.locator('[data-fl="max"]').fill('7');
    await page.locator(`${R} .pl-fleche[data-id="f4"][data-max="7"]`).waitFor();
    assert.equal(await etiquette(), '↺ ×7');
    await e.panneau.locator('[data-fl="max"]').fill('40');
    assert.equal((await e.fleche('f4')).max, 7, 'hors de 1 à 20 : la valeur n’est pas prise');
    const p = await e.enregistrer();
    assert.equal(p.definition.fleches.find((f) => f.id === 'f4').max, 7);
  });

  test('E-FLE-10 — « une fois épuisée » : choisir un nœud, la flèche « épuisée » est dessinée', async () => {
    await e.ouvrir(base());
    await e.cliquerFleche('f4');
    assert.equal(await page.locator(`${R} .pl-fl-epuisee`).count(), 0);
    await e.panneau.locator('[data-fl="epuisee-mode"][value="noeud"]').check();
    await e.panneau.locator('[data-fl="epuisee"]').selectOption('x');
    await page.locator(`${R} .pl-fl-epuisee[data-source="f4"]`).waitFor();
    assert.equal((await e.fleche('f4')).epuisee, 'x');
    assert.equal(await page.locator(`${R} .pl-fleche`).count(), 4, 'dessinée, sans devenir une flèche du document');
    const p = await e.enregistrer();
    assert.equal(p.definition.fleches.find((f) => f.id === 'f4').epuisee, 'x');
    assert.equal(p.definition.fleches.length, 4);
    await e.cliquerFleche('f4');
    await e.panneau.locator('[data-fl="epuisee-mode"][value="a_toi"]').check();
    await page.locator(`${R} .pl-fl-epuisee`).waitFor({ state: 'detached' });
    assert.equal((await e.fleche('f4')).epuisee, null);
  });

  test('E-FLE-11 — pause avant de passer : attendre, puis demander confirmation — enregistré, marqué sur la flèche', async () => {
    await e.ouvrir(base());
    await e.cliquerFleche('f2');
    await e.panneau.locator('[data-fl="pause"]').selectOption('attendre');
    await page.locator(`${R} .pl-fleche[data-id="f2"][data-pause]`).waitFor();
    await e.panneau.locator('[data-fl="minutes"]').fill('25');
    await page.waitForFunction(() => (PL_FEN.editeur.definition().fleches.find((f) => f.id === 'f2').pause || {}).minutes === 25);
    let p = await e.enregistrer();
    assert.deepEqual(p.definition.fleches.find((f) => f.id === 'f2').pause, { minutes: 25 });
    await e.cliquerFleche('f2');
    await e.panneau.locator('[data-fl="pause"]').selectOption('confirmer');
    await page.waitForFunction(() => (PL_FEN.editeur.definition().fleches.find((f) => f.id === 'f2').pause || {}).confirmer === true);
    p = await e.enregistrer();
    assert.deepEqual(p.definition.fleches.find((f) => f.id === 'f2').pause, { confirmer: true });
    assert.equal(await e.fl('f2').getAttribute('data-pause'), '1');
    assert.match(await e.fl('f2').locator('title').textContent(), /⏸/, 'la marque de la pause est lisible au survol même sur un tronçon court');
    await e.cliquerFleche('f2');
    await e.panneau.locator('[data-fl="pause"]').selectOption('aucune');
    await page.locator(`${R} .pl-fleche[data-id="f2"]:not([data-pause])`).waitFor();
    assert.equal((await e.fleche('f2')).pause, undefined);
  });

  test('E-FLE-12 — désactiver une flèche : grisée, toujours dessinée', async () => {
    await e.ouvrir(base());
    await e.cliquerFleche('f3');
    await e.panneau.locator('[data-fl="inactive"]').check();
    await page.locator(`${R} .pl-fleche[data-id="f3"][data-genre="inactive"]`).waitFor();
    assert.equal((await e.fleche('f3')).inactive, true);
    assert.ok(JSON.parse(await e.fl('f3').getAttribute('data-points')).length >= 2, 'son tracé est toujours là');
    await e.touche('Escape');
    await page.locator(`${R} .pl-fleche[data-id="f3"]:not([data-sel])`).waitFor();
    assert.notEqual(await e.fl('f3').locator('.pl-fl-trait').evaluate((x) => getComputedStyle(x).strokeDasharray), 'none', 'en pointillé : pas la couleur seule');
    assert.equal(await e.fl('f2').locator('.pl-fl-trait').evaluate((x) => getComputedStyle(x).strokeDasharray), 'none');
    const p = await e.enregistrer();
    assert.equal(p.definition.fleches.find((f) => f.id === 'f3').inactive, true);
  });

  test('E-FLE-13 — deux étiquettes de boucles voisines : leurs rectangles ne se recouvrent pas', async () => {
    // Deux boucles qui pendent sous la même ligne, dans le même couloir, l'une contenant l'autre.
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt: 'x' } }), N('b', 'agent', 2, 0, { nom: 'B' }), N('c', 'sortie', 3, 0, { nom: 'C' })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b'), F('f3', 'b', 'fait', 'c'), F('f4', 'c', 'fait', 'a', { max: 3, epuisee: null, libelle: 'on recommence tout' }), F('f5', 'c', 'echec', 'b', { max: 2, epuisee: null, libelle: 'on retente' })]));
    const d = await lireDessin(page);
    assert.deepEqual(d.etiquettes.map((x) => x.id).sort(), ['f4', 'f5'], 'les deux boucles portent leur étiquette');
    const [a, b] = d.etiquettes;
    assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), 'les rectangles ne se recouvrent pas');
    assert.deepEqual(manquementsRoutage(d), []);
    assert.match(await page.locator(`${R} .pl-etiq[data-etiq="f4"] text`).textContent(), /^↺ ×3/);
  });

  test('E-FLE-14 — plusieurs flèches depuis la même issue : un tronc commun et un point de dérivation', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt: 'x' } }), N('b', 'agent', 2, 0, { nom: 'B' }), N('c', 'sortie', 2, 1, { nom: 'C' }), N('x', 'sortie', 2, 2, { nom: 'X' })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b'), F('f3', 'a', 'fait', 'c'), F('f4', 'a', 'fait', 'x')]));
    const d = await lireDessin(page);
    const memes = d.traces.filter((t) => t.de === 'a' && t.issue === 'fait');
    assert.equal(memes.length, 3);
    // le tronc : les trois partent du même point et partagent leur premier tronçon
    assert.equal(new Set(memes.map((t) => t.points[0].join(','))).size, 1, 'un seul point de départ');
    assert.equal(new Set(memes.map((t) => t.points[1][0])).size, 1, 'la même voie de départ');
    assert.ok(d.derivations >= 1, 'un point plein marque la dérivation');
    assert.equal(new Set(memes.map((t) => t.points[t.points.length - 1].join(','))).size, 3, 'chacune arrive à son nœud');
    assert.deepEqual(manquementsRoutage(d), []);
  });

  test('aucune erreur JavaScript pendant ces parcours', () => { assert.deepEqual(erreurs, []); });
});
