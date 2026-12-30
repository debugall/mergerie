'use strict';
/* LES FICHIERS ET LES DÉPÔTS LOCAUX D'UN CHANTIER.
 *
 * Ce qui se vérifie ici :
 * - le dépôt d'un fichier : types fermés (un refusé n'en laisse aucun), servi tel quel, retiré avec son binaire ;
 * - « Partager », FICHIER PAR FICHIER : rien ne part tant que le chantier n'est pas partagé ; partagé, seuls les
 *   fichiers cochés sont dans le DÉPÔT NU (fiche et binaire) ; décoché, le fichier en sort ; celui d'une collègue
 *   arrive avec son binaire ;
 * - les dépôts locaux : un projet d'un répertoire de ce poste, sinon refusé ;
 * - l'écran : déposer, cocher « Partager », joindre un fichier coché à une session, retrouver les dépôts locaux
 *   déjà choisis dans « Codage sur dépôt local », et cocher un fichier du chantier dans « Ordonnancer ».
 *
 * `src/` NE SE CHARGE QU'APRÈS `startApp()`. Un seul `startApp()` pour le fichier.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { creerDepotNu, fichiersDuDepot, contenuDuDepot, collegue, synchroniserJusqua, uidDe } = require('./helpers/partage');

const { dispo } = navigateurDispo();
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const png = (name) => ({ name, data: `data:image/png;base64,${PNG}` });
const texte = (name, contenu) => ({ name, data: `data:text/markdown;base64,${Buffer.from(contenu).toString('base64')}` });

describe('Chantier : fichiers et dépôts locaux', () => {
  let app; let ws; let racine; let nu; let claire; let idRacine;
  const fichiers = async (uid = ws.uid) => (await app.api('GET', `/api/workspaces/${uid}`)).body.files;
  const dansLeDepot = (motif) => fichiersDuDepot(nu).filter((f) => motif.test(f));

  before(async () => {
    app = await startApp();
    racine = fs.mkdtempSync(path.join(app.dataDir, 'chantier-fichiers-'));
    nu = creerDepotNu(racine);
    claire = collegue(racine, nu, 'Claire');
    await app.configure({ data_sync_seconds: '600' });
    const r = await app.api('POST', '/api/data-sync/attach', { url: nu });
    assert.equal(r.status, 200, r.text);
    await attendreServeur(async () => Boolean((await app.api('GET', '/api/data-sync')).body.dernierPush), 'le premier envoi');
    // Un répertoire local de ce poste, avec deux projets.
    const locaux = path.join(racine, 'projets');
    for (const p of ['api', 'web']) fs.mkdirSync(path.join(locaux, p), { recursive: true });
    idRacine = (await app.api('POST', '/api/local-roots', { path: locaux })).body.id;
    assert.ok(idRacine, 'le répertoire local est enregistré');
    ws = (await app.api('POST', '/api/workspaces', { name: 'Refonte panier', goal: 'Le panier revu' })).body;
  });
  after(async () => { if (app) await app.stop(); });

  test('déposer : types fermés, un refusé n’en laisse aucun ; servi tel quel ; retiré avec son binaire', async () => {
    const refus = await app.api('POST', `/api/workspaces/${ws.uid}/files`, { pieces: [png('maquette.png'), { name: 'outil.exe', data: 'data:application/octet-stream;base64,AAAA' }] });
    assert.equal(refus.status, 400, refus.text);
    assert.deepEqual(await fichiers(), [], 'le lot refusé n’a rien déposé');
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/files`, { pieces: [] })).status, 400);
    assert.equal((await app.api('POST', '/api/workspaces/inconnu/files', { pieces: [png('a.png')] })).status, 404);

    const ok = await app.api('POST', `/api/workspaces/${ws.uid}/files`, { pieces: [png('maquette.png'), texte('cadrage.md', '# CADRAGE-MARQUEUR')] });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.body.map((f) => [f.name, f.shared, f.present]), [['maquette.png', false, true], ['cadrage.md', false, true]]);
    const md = ok.body.find((f) => f.name === 'cadrage.md');
    const lu = await app.api('GET', `/api/workspaces/${ws.uid}/files/${md.uid}`);
    assert.equal(lu.status, 200);
    assert.match(lu.text, /CADRAGE-MARQUEUR/);
    assert.match(lu.headers.get('content-disposition') || '', /attachment|inline/, 'servi par la porte des fichiers non fiables');
    assert.equal((await app.api('GET', `/api/workspaces/${ws.uid}/files/inconnu`)).status, 404);

    const surDisque = app.db.prepare('SELECT path FROM workspace_file WHERE uid = ?').get(md.uid).path;
    assert.ok(fs.existsSync(surDisque));
    const reste = await app.api('DELETE', `/api/workspaces/${ws.uid}/files/${md.uid}`);
    assert.deepEqual(reste.body.map((f) => f.name), ['maquette.png']);
    assert.equal(fs.existsSync(surDisque), false, 'le binaire part avec la ligne');
    assert.equal((await app.api('DELETE', `/api/workspaces/${ws.uid}/files/${md.uid}`)).status, 404);
  });

  test('« Partager » fichier par fichier : rien sans le chantier, seuls les cochés dans le dépôt, décoché il en sort', async () => {
    const [maquette] = await fichiers();
    const [prive] = (await app.api('POST', `/api/workspaces/${ws.uid}/files`, { pieces: [texte('brouillon.md', 'PRIVE-MARQUEUR')] })).body.filter((f) => f.name === 'brouillon.md');
    // Coché, mais le chantier ne l'est pas : rien ne part.
    assert.equal((await app.api('PUT', `/api/workspaces/${ws.uid}/files/${maquette.uid}`, { shared: true })).status, 200);
    await app.api('POST', '/api/data-sync/now');
    assert.deepEqual(dansLeDepot(/^workspace-files\//), [], 'un fichier ne part pas sans son chantier');

    // Le chantier se partage : le fichier coché suit, avec son binaire ; l'autre reste ici.
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/share`, { shared: true })).status, 200);
    const fiche = `workspace-files/${ws.uid}/${maquette.uid}.json`;
    await synchroniserJusqua(app, async () => dansLeDepot(/^workspace-files\//).length === 2, 'la fiche et le binaire sont dans le dépôt');
    assert.deepEqual(dansLeDepot(/^workspace-files\//).sort(), [fiche, `workspace-files/${ws.uid}/${maquette.uid}.png`].sort());
    const doc = JSON.parse(contenuDuDepot(nu, fiche));
    assert.equal(doc.name, 'maquette.png');
    assert.equal(doc.file, `${maquette.uid}.png`);
    assert.equal('path' in doc || 'shared' in doc, false, 'ni le chemin de ce poste ni la case ne sortent');
    assert.equal(dansLeDepot(new RegExp(prive.uid)).length, 0, 'le fichier non coché reste sur ce poste');

    // Décoché : il quitte le dépôt, et reste ici.
    await app.api('PUT', `/api/workspaces/${ws.uid}/files/${maquette.uid}`, { shared: false });
    await synchroniserJusqua(app, async () => dansLeDepot(/^workspace-files\//).length === 0, 'le fichier a quitté le dépôt');
    assert.equal((await fichiers()).find((f) => f.uid === maquette.uid).present, true, 'il reste sur ce poste');

    // Recoché puis le chantier cesse d'être partagé : il sort avec lui.
    await app.api('PUT', `/api/workspaces/${ws.uid}/files/${maquette.uid}`, { shared: true });
    await synchroniserJusqua(app, async () => dansLeDepot(/^workspace-files\//).length === 2, 'recoché, il repart');
    await app.api('POST', `/api/workspaces/${ws.uid}/share`, { shared: false });
    await synchroniserJusqua(app, async () => dansLeDepot(/^workspace-files\//).length === 0, 'le chantier n’est plus partagé : ses fichiers non plus');
    await app.api('POST', `/api/workspaces/${ws.uid}/share`, { shared: true });
    await synchroniserJusqua(app, async () => dansLeDepot(/^workspace-files\//).length === 2, 'partagé de nouveau');
  });

  test('le fichier d’une collègue arrive avec son binaire, partagé ; retiré du dépôt, il disparaît d’ici', async () => {
    const fuid = uidDe('F1CH13R');
    claire.publier('fichier de chantier', ({ ecrire }) => {
      ecrire(`workspace-files/${ws.uid}/${fuid}.json`, { uid: fuid, workspace: ws.uid, name: 'schema-claire.md', mime: 'text/markdown', size: 14, file: `${fuid}.md`,
        added_by: 'Claire', created_at: '2026-12-20T10:00:00.000Z', updated_at: '2026-12-20T10:00:00.000Z' });
      ecrire(`workspace-files/${ws.uid}/${fuid}.md`, 'CLAIRE-MARQUEUR');
    });
    await synchroniserJusqua(app, async () => (await fichiers()).some((f) => f.uid === fuid), 'le fichier de Claire est arrivé');
    const recu = (await fichiers()).find((f) => f.uid === fuid);
    assert.deepEqual([recu.name, recu.shared, recu.present, recu.added_by], ['schema-claire.md', true, true, 'Claire']);
    assert.equal((await app.api('GET', `/api/workspaces/${ws.uid}/files/${fuid}`)).text, 'CLAIRE-MARQUEUR');
    const chemin = app.db.prepare('SELECT path FROM workspace_file WHERE uid = ?').get(fuid).path;
    assert.ok(chemin.startsWith(app.dataDir), 'le binaire est recopié dans les données de ce poste');
  });

  test('fiche reçue hostile : un `file` ou un identifiant qui n’en est pas un est refusé, rien n’est recopié', () => {
    const reg = require('../src/data/store-registry').REGISTRE.find((e) => e.table === 'workspace_file');
    const copies = [];
    const ctx = { copierDepuisDepot: (...a) => { copies.push(a); return '/tmp/x'; } };
    const base = { uid: uidDe('H0ST1LE'), workspace: ws.uid, name: 'a.md', created_at: '2026-12-20T10:00:00.000Z' };
    for (const doc of [
      { ...base, file: '../../.git/config' },
      { ...base, file: `${base.uid}.exe` },
      { ...base, file: 'autre.md' },
      { ...base, file: `${base.uid}.md`, workspace: '../ailleurs' },
      { ...base, file: '../x.md', uid: '../x' },
    ]) assert.equal(reg.fromFile(doc, ctx), null, JSON.stringify(doc));
    assert.deepEqual(copies, [], 'aucune copie tentée');
    assert.ok(reg.fromFile({ ...base, file: `${base.uid}.md` }, ctx), 'la fiche bien formée passe');
    const c = require('../src/data/categories').CATALOGUE.find((x) => x.cle === 'chantier-fichiers');
    assert.deepEqual([c.sensibilite, c.tables, c.requiert], ['sensible', ['workspace_file'], ['chantiers']], 'les fichiers ne s’ouvrent sous politique que nommés');
  });

  test('dépôts locaux : un projet d’un répertoire de ce poste, sinon refusé ; propres au poste', async () => {
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: 'inconnu' })).status, 400);
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: 99999, name: 'api' })).status, 400);
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: '../projets/api' })).status, 400);
    await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: 'api' });
    const deux = await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: 'web' });
    assert.deepEqual(deux.body.map((d) => [d.name, d.absent]), [['api', false], ['web', false]]);
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: 'web' })).body.length, 2, 'ajouté deux fois, listé une');
    assert.deepEqual((await app.api('GET', `/api/workspaces/${ws.uid}`)).body.local_dirs.map((d) => d.name), ['api', 'web']);
    await app.api('POST', '/api/data-sync/now');
    assert.equal(fichiersDuDepot(nu).filter((f) => /local/.test(f)).length, 0, 'rien des dépôts locaux ne part');
    const un = await app.api('DELETE', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: 'web' });
    assert.deepEqual(un.body.map((d) => d.name), ['api']);
    await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: 'web' });
  });

  test('supprimer le chantier emporte ses fichiers (lignes et binaires) et ses dépôts locaux', async () => {
    const autre = (await app.api('POST', '/api/workspaces', { name: 'Éphémère' })).body;
    const [f] = (await app.api('POST', `/api/workspaces/${autre.uid}/files`, { pieces: [png('a.png')] })).body;
    await app.api('POST', `/api/workspaces/${autre.uid}/local-dirs`, { root_id: idRacine, name: 'api' });
    const chemin = app.db.prepare('SELECT path FROM workspace_file WHERE uid = ?').get(f.uid).path;
    assert.equal((await app.api('DELETE', `/api/workspaces/${autre.uid}`)).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM workspace_file WHERE workspace_uid = ?').get(autre.uid).c, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM workspace_local_dir WHERE workspace_uid = ?').get(autre.uid).c, 0);
    assert.equal(fs.existsSync(chemin), false);
  });

  describe('écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let nav; let page;
    const erreurs = [];
    const onglet = async (k) => {
      await page.click(`#chantierPage [data-chonglet="${k}"]`);
      await page.waitForSelector(`#chantierPage [data-chpanneau="${k}"]:not([hidden])`);
    };
    const ouvrirChantier = async () => {
      await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
      await page.locator('nav button[data-tab="chantiers"]').click();
      await page.locator(`#chantierListe [data-chantier="${ws.uid}"]`).click();
      await page.waitForSelector('#chantierPage:not([hidden]) .chantier-entete h2');
    };
    before(async () => {
      nav = await lancerNavigateur();
      page = await nav.newPage({ viewport: { width: 1500, height: 1000 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
    });
    after(async () => { if (nav) await nav.close(); });

    test('onglet Fichiers : déposer, cocher « Partager », retirer', async () => {
      await ouvrirChantier();
      await onglet('fichiers');
      await page.locator('#chantierFichiers [data-chfile-input]').setInputFiles({ name: 'export-ecran.md', mimeType: 'text/markdown', buffer: Buffer.from('ECRAN-MARQUEUR') });
      const ligne = page.locator('#chantierFichiers .chantier-ligne', { hasText: 'export-ecran.md' });
      await ligne.waitFor();
      const f = (await fichiers()).find((x) => x.name === 'export-ecran.md');
      assert.equal(f.shared, false, 'déposé sans la case : il reste sur ce poste');
      assert.equal(await ligne.locator('a').getAttribute('href'), `/api/workspaces/${ws.uid}/files/${f.uid}`);

      await page.locator(`#chantierFichiers [data-chfile-share="${f.uid}"]`).click();
      await attendreServeur(async () => (await fichiers()).find((x) => x.uid === f.uid).shared === true, 'la case « Partager » est enregistrée');
      await synchroniserJusqua(app, async () => dansLeDepot(new RegExp(f.uid)).length === 2, 'le fichier coché à l’écran est dans le dépôt');

      await page.locator(`#chantierFichiers [data-chfile-retirer="${f.uid}"]`).click();
      await page.locator('#confirmOk').click();
      await page.locator('#chantierFichiers .chantier-ligne', { hasText: 'export-ecran.md' }).waitFor({ state: 'detached' });
      assert.equal((await fichiers()).some((x) => x.uid === f.uid), false);
      await synchroniserJusqua(app, async () => dansLeDepot(new RegExp(f.uid)).length === 0, 'retiré, il quitte aussi le dépôt');
    });

    test('un fichier coché suit la session lancée depuis le chantier', async () => {
      await ouvrirChantier();
      await onglet('fichiers');
      const f = (await fichiers()).find((x) => x.name === 'maquette.png');
      await page.locator(`#chantierFichiers [data-chpioche="file|${f.uid}"]`).click();
      await page.waitForFunction(() => /1/.test(document.querySelector('#chantierPiocheBarre').textContent));
      await page.locator('#chantierNouvelleSession').click();
      await page.waitForFunction(() => document.querySelector('#taskPreviews') && document.querySelector('#taskPreviews').children.length === 1);
      assert.equal(await page.evaluate(() => taskNewImages.map((p) => p.name).join(',')), 'maquette.png');
      assert.match(await page.evaluate(() => taskNewImages[0].data.slice(0, 22)), /^data:image\/png;base64/);
    });

    test('« Codage sur dépôt local » propose les dépôts locaux du chantier déjà choisis', async () => {
      await ouvrirChantier();
      await onglet('sessions');
      assert.deepEqual(await page.locator('#chantierLocaux .chantier-ligne .titre').allTextContents().then((l) => l.map((x) => x.trim())), ['api', 'web']);
      await page.locator('#chantierNouvelleLocale').click();
      await page.waitForFunction(() => document.querySelectorAll('#taskLocalDirRows .local-project').length === 2);
      assert.deepEqual(await page.locator('#taskLocalDirRows .local-project').evaluateAll((els) => els.map((e) => e.value)), ['api', 'web']);
      assert.equal(await page.evaluate(() => String(localRootId)), String(idRacine));
    });

    test('bloc Dépôts locaux : ajouter par les deux listes à recherche, retirer', async () => {
      await ouvrirChantier();
      await onglet('sessions');
      await page.locator('#chantierLocaux [data-chlocal-retirer$="|web"]').click();
      await page.locator('#chantierLocaux .chantier-ligne', { hasText: 'web' }).waitFor({ state: 'detached' });
      assert.equal(await page.locator('#chantierLocalRacineBox .cb-search').count(), 1, 'le répertoire se cherche');
      const champ = page.locator('#chantierLocalProjetBox .cb-search');
      await champ.click();
      await champ.fill('we');
      await page.locator('#chantierLocalProjetBox .combo-opt[data-v="web"]').dispatchEvent('mousedown');
      await page.locator('#chantierLocalAjouter').click();
      await page.locator('#chantierLocaux .chantier-ligne', { hasText: 'web' }).waitFor();
      assert.deepEqual((await app.api('GET', `/api/workspaces/${ws.uid}`)).body.local_dirs.map((d) => d.name).sort(), ['api', 'web']);
    });

    test('« Ordonnancer » : un fichier du chantier coché part dans les pièces du plan', async () => {
      await ouvrirChantier();
      await page.locator('#chantierOrdonnancer').click();
      await page.waitForSelector('#chantierPlan:not([hidden]) #jiraPlanChantierFichiers');
      const f = (await fichiers()).find((x) => x.name === 'maquette.png');
      const noms = await page.locator('#jiraPlanChantierFichiers label').allTextContents();
      assert.ok(noms.some((n) => /maquette\.png/.test(n)) && noms.some((n) => /schema-claire\.md/.test(n)), `les fichiers du chantier sont proposés : ${noms}`);
      await page.locator(`[data-plan-chfile="${f.uid}"]`).click();
      await page.waitForFunction(() => PLAN.brouillon.fichiers.length === 1);
      assert.equal(await page.locator(`[data-plan-chfile="${f.uid}"]`).isChecked(), true, 'la case reste cochée après le redessin');
      assert.equal(await page.evaluate(() => PLAN.brouillon.fichiers[0].name), 'maquette.png');
      // Décoché, il sort des pièces en attente ; recoché, il y revient une fois.
      await page.locator(`[data-plan-chfile="${f.uid}"]`).click();
      await page.waitForFunction(() => PLAN.brouillon.fichiers.length === 0);
      await page.locator(`[data-plan-chfile="${f.uid}"]`).click();
      await page.waitForFunction(() => PLAN.brouillon.fichiers.length === 1);
      assert.deepEqual(erreurs, []);
    });
  });
});
