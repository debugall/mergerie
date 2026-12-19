'use strict';
/* PARTAGER UN PIPELINE PAR LE DÉPÔT DE DONNÉES, et la fenêtre de l'éditeur à la taille d'un prompt.
 *
 * Le partage : la case « Partager avec l'équipe » pose le dessin dans le dépôt (`pipelines/<uid>.json`) et l'en
 * retire ; seul le dessin voyage — ni l'armement du déclencheur, ni son état ; reçu, un pipeline arrive DÉSARMÉ,
 * renommé si ce poste a déjà ce nom, et son historique de versions le connaît.
 * La fenêtre : plein écran (bouton, Échap, retenu), panneau d'un nœud plus large et réglable à la poignée. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { R, N, F, doc, DEPART, ecran } = require('./helpers/pipeline-editeur');

const { dispo } = navigateurDispo();

describe('Pipelines — partage par le dépôt de données', () => {
  let app; let store;
  const dessin = (prompt = 'fais') => doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt } })], [F('f1', 'depart', 'fait', 'a')]);
  const fichier = (uid) => { store.ecouler(); const t = store.lireFichier(`pipelines/${uid}.json`); return t ? JSON.parse(t) : null; };

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    // Après `startApp()` : ce module charge `src/`.
    // eslint-disable-next-line global-require
    store = require('../src/data/store');
  });
  after(async () => { if (app) await app.stop(); });

  test('non partagé par défaut : aucun fichier', async () => {
    const p = (await app.api('POST', '/api/pipelines', { name: 'Perso', definition: dessin() })).body;
    assert.equal(p.shared, false);
    assert.equal(fichier(p.uid), null);
  });

  test('partagé : le dessin part, sans armement ni état du déclencheur ; décoché, il sort du dépôt', async () => {
    const p = (await app.api('POST', '/api/pipelines', { name: 'Équipe A', definition: dessin('relis') })).body;
    const r = await app.api('POST', `/api/pipelines/${p.uid}/share`, { shared: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.shared, true);
    const f = fichier(p.uid);
    assert.ok(f, 'le fichier est dans le dépôt');
    assert.equal(f.name, 'Équipe A');
    assert.equal(f.definition.noeuds.find((n) => n.cle === 'a').params.prompt, 'relis');
    for (const local of ['enabled', 'trigger_json', 'shared', 'definition_json']) assert.ok(!(local in f), `${local} ne voyage pas`);

    // Une modification enregistrée suit.
    await app.api('PUT', `/api/pipelines/${p.uid}`, { name: 'Équipe A', definition: dessin('relis tout'), version: r.body.version });
    assert.equal(fichier(p.uid).definition.noeuds.find((n) => n.cle === 'a').params.prompt, 'relis tout');

    await app.api('POST', `/api/pipelines/${p.uid}/share`, { shared: false });
    await attendreServeur(async () => fichier(p.uid) === null, 'le fichier retiré du dépôt');
  });

  test('reçu d’un collègue : désarmé, partagé, renommé si le nom est pris ici, et dans l’historique', async () => {
    await app.api('POST', '/api/pipelines', { name: 'Revue du matin', definition: dessin() });
    const uid = 'pl-collegue-0001';
    const recu = { uid, name: 'Revue du matin', definition: dessin('du collègue'), version: 4, draft: 0, created_at: '2026-12-01T08:00:00.000Z', updated_at: '2026-12-02T08:00:00.000Z' };
    store.ecrireFichier(`pipelines/${uid}.json`, store.serialize(recu));
    store.hydraterFichiers([`pipelines/${uid}.json`]);
    const p = (await app.api('GET', `/api/pipelines/${uid}`)).body;
    assert.equal(p.name, 'Revue du matin (équipe)');
    assert.equal(p.shared, true);
    assert.equal(p.enabled, false, 'un déclencheur partagé arrive désarmé');
    assert.equal(p.version, 4);
    assert.equal(p.definition.noeuds.find((n) => n.cle === 'a').params.prompt, 'du collègue');
    const versions = (await app.api('GET', `/api/pipelines/${uid}/versions`)).body.versions;
    assert.equal(versions[0].n, 4, 'le dessin reçu entre dans l’historique de ce poste');
  });

  test('un pipeline livré ne se partage pas', async () => {
    const livre = app.db.prepare('SELECT uid FROM pipeline WHERE builtin = 1 LIMIT 1').get();
    if (!livre) return;
    const r = await app.api('POST', `/api/pipelines/${livre.uid}/share`, { shared: true });
    assert.equal(r.status, 409);
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur; let page; let e;
    const erreurs = [];
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
      page.on('pageerror', (x) => erreurs.push(x.message));
      e = ecran(app, page);
      await e.ouvrirOnglet();
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test('la case « Partager avec l’équipe » : cochée, le serveur partage ; absente d’un dessin neuf', async () => {
      await e.nouveau();
      assert.ok(await page.locator('#plEditeurPartageLigne').isHidden(), 'un dessin jamais enregistré n’a rien à partager');
      const uid = await e.ouvrir(dessin(), `Partage écran ${Date.now()}`);
      const caseP = page.locator('#plEditeurPartage');
      await page.locator('#plEditeurPartageLigne').waitFor();
      assert.equal(await caseP.isChecked(), false);
      await caseP.click();
      await attendreServeur(async () => (await app.api('GET', `/api/pipelines/${uid}`)).body.shared === true, 'pipeline partagé');
      assert.ok(fichier(uid), 'le fichier est dans le dépôt');
      await caseP.click();
      await attendreServeur(async () => (await app.api('GET', `/api/pipelines/${uid}`)).body.shared === false, 'pipeline plus partagé');
    });

    test('plein écran : le bouton l’ouvre, Échap en sort sans fermer la fenêtre, le choix est retenu', async () => {
      await e.ouvrir(dessin(), `Plein ${Date.now()}`);
      const boite = page.locator('#plEditeurModal > .modal-box');
      await page.locator('#plEditeurModal [data-action="pl-fen-plein"]').click();
      await page.waitForFunction(() => document.querySelector('#plEditeurModal > .modal-box').classList.contains('pl-plein-ecran'));
      const taille = await boite.boundingBox();
      // Tout le voile : la marge de la barre de défilement (`scrollbar-gutter`) reste réservée, comme pour toute modale.
      const vue = await page.evaluate(() => { const r = document.querySelector('#plEditeurModal').getBoundingClientRect(); return { l: r.width, h: r.height }; });
      assert.ok(taille.width >= vue.l - 1 && taille.height >= vue.h - 1, `toute la fenêtre (${taille.width}×${taille.height} pour ${vue.l}×${vue.h})`);
      assert.equal(await page.evaluate(() => localStorage.getItem('mergerie_pl_plein_ecran')), '1');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#plEditeurModal > .modal-box').classList.contains('pl-plein-ecran'));
      assert.ok(await page.locator('#plEditeurModal').isVisible(), 'Échap sort du plein écran, pas de la fenêtre');
      assert.equal(await page.evaluate(() => localStorage.getItem('mergerie_pl_plein_ecran')), '0');
    });

    test('le panneau d’un nœud : 460 px par défaut, réglable à la poignée, largeur retenue', async () => {
      await page.evaluate(() => localStorage.removeItem('mergerie_pl_panneau_largeur'));
      await e.ouvrir(dessin(), `Panneau ${Date.now()}`);
      await e.selectionner('a');
      const pan = page.locator(`${R} .pl-panneau`);
      assert.equal(Math.round((await pan.boundingBox()).width), 460);
      assert.ok(await e.panneau.locator('[data-champ="prompt"] [data-plein]').count(), 'le prompt s’agrandit');
      const poignee = await page.locator(`${R} .pl-panneau-poignee`).boundingBox();
      const x = poignee.x + poignee.width / 2, y = poignee.y + poignee.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 140, y, { steps: 5 });
      await page.mouse.up();
      await page.waitForFunction(() => Number(localStorage.getItem('mergerie_pl_panneau_largeur')) >= 590);
      assert.ok((await pan.boundingBox()).width >= 590, 'le panneau s’est élargi');
    });

    test('aucune erreur JavaScript pendant ces parcours', () => { assert.deepEqual(erreurs, []); });
  });
});
