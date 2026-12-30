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
const { startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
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

    test('« Ordonnancer » : les dépôts locaux du chantier sont déjà choisis, on en retire, on en ajoute, le plan les garde', async () => {
      await ouvrirChantier();
      await page.locator('#chantierOrdonnancer').click();
      await page.waitForSelector('#chantierPlan:not([hidden]) #jiraPlanLocaux');
      await page.waitForFunction(() => PLAN.brouillon.locaux.length === 2);
      assert.deepEqual(await page.evaluate(() => PLAN.brouillon.locaux.map((d) => d.name).sort()), ['api', 'web']);
      await page.locator('#jiraPlanLocaux li', { hasText: 'web' }).locator('[data-plan-local-del]').click();
      await page.waitForFunction(() => PLAN.brouillon.locaux.length === 1);
      const champ = page.locator('#jiraPlanLocalProjetBox .cb-search');
      await champ.click();
      await champ.fill('we');
      await page.locator('#jiraPlanLocalProjetBox .combo-opt[data-v="web"]').dispatchEvent('mousedown');
      await page.locator('[data-plan-local-add]').click();
      await page.locator('#jiraPlanLocaux li', { hasText: 'web' }).waitFor();
      assert.deepEqual(await page.evaluate(() => corpsPlan(PLAN.brouillon).local_dirs.map((d) => d.name)), ['api', 'web'], 'ce que le formulaire envoie');
      assert.deepEqual(erreurs, []);
    });
  });

  describe('plan : dépôts locaux lus', () => {
    test('validés à l’enregistrement, rendus par la vue, recopiés sur l’exploration, annoncés à l’agent', async () => {
      const d = app.db;
      const distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'panier-')));
      app.state.branches['grp/panier'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: distant.mainSha } }];
      const repo = (await app.api('POST', '/api/repos', { url: distant.url, project: 'grp/panier' })).body.id;
      const corps = { label: 'Panier', ticket_keys: ['PAN-1'], repo_ids: [repo], workspace_uid: ws.uid };
      const refus = await app.api('POST', '/api/jira/plans', { ...corps, local_dirs: [{ root_id: idRacine, name: '../ailleurs' }] });
      assert.equal(refus.status, 400, refus.text);
      const cree = await app.api('POST', '/api/jira/plans', { ...corps, local_dirs: [{ root_id: idRacine, name: 'api' }, { root_id: idRacine, name: 'api' }] });
      assert.equal(cree.status, 200, cree.text);
      assert.deepEqual(cree.body.local_dirs, [{ root_id: idRacine, name: 'api' }], 'un doublon ne compte qu’une fois');
      const modifie = await app.api('PUT', `/api/jira/plans/${cree.body.id}`, { ...corps, local_dirs: [{ root_id: idRacine, name: 'api' }, { root_id: idRacine, name: 'web' }] });
      assert.deepEqual(modifie.body.local_dirs.map((x) => x.name), ['api', 'web']);

      /* LANCER, PAR LE VRAI CHEMIN (un faux agent, pas le dry-run) : l'exploration reçoit les dépôts locaux du plan,
         les nomme dans son prompt par leur chemin sur le disque — et un dossier disparu depuis est dit, pas lu. */
      const { creerFauxAgent } = require('./helpers/faux-agent');
      const faux = creerFauxAgent(path.join(racine, 'faux-agent'));
      const avant = process.env.COPILOT_DRY_RUN;
      process.env.COPILOT_DRY_RUN = '0';
      try {
        await app.api('PUT', '/api/config', { agent_bin: faux.bin });
        faux.jouer('*=bien');
        d.prepare("UPDATE jira_plan SET prompt = 'Ordonne ces tickets.', nonce = 'abc123' WHERE id = ?").run(cree.body.id);
        fs.rmSync(path.join(racine, 'projets', 'web'), { recursive: true });
        const lance = await app.api('POST', `/api/jira/plans/${cree.body.id}/run`, {});
        assert.equal(lance.status, 200, lance.text);
        const tacheId = d.prepare('SELECT task_id FROM jira_plan WHERE id = ?').get(cree.body.id).task_id;
        assert.deepEqual(JSON.parse(d.prepare('SELECT local_dirs_json j FROM task WHERE id = ?').get(tacheId).j).map((x) => x.name), ['api', 'web']);
        await attendreServeur(async () => { const st = (await app.api('GET', '/api/status')).body; return !st.running && !st.queued; }, 'l’exploration est finie', 90000);
        const appel = faux.appels().at(-1);
        assert.ok(appel, 'l’agent a été lancé');
        const dossierApi = fs.realpathSync(path.join(racine, 'projets', 'api'));
        assert.ok(appel.prompt.includes(path.join(racine, 'projets', 'api')) || appel.prompt.includes(dossierApi), `le dépôt local est annoncé par son chemin : ${appel.prompt.slice(0, 600)}`);
        assert.equal(/projets[/\\]web/.test(appel.prompt), false, 'le dossier disparu n’est pas annoncé');
        assert.match(appel.prompt, /grp\/panier/, 'à côté du dépôt cloné');
      } finally {
        if (avant === undefined) delete process.env.COPILOT_DRY_RUN; else process.env.COPILOT_DRY_RUN = avant;
      }
    });

    test('sur dépôts locaux SEULS : refusé sans aucun dépôt ; sinon une question en lecture, qui rend le plan', async () => {
      const d = app.db;
      const plan = require('../src/session/plan');
      const base = { label: 'Local seul', ticket_keys: ['PAN-1', 'PAN-2'], repo_ids: [], workspace_uid: ws.uid };
      const vide = (await app.api('POST', '/api/jira/plans', { ...base, label: 'Sans rien' })).body;
      d.prepare("UPDATE jira_plan SET prompt = 'Ordonne.', nonce = 'ffee01' WHERE id = ?").run(vide.id);
      assert.equal((await app.api('POST', `/api/jira/plans/${vide.id}/run`, {})).status, 400, 'ni dépôt cloné ni dépôt local : rien à lire');

      const p = (await app.api('POST', '/api/jira/plans', { ...base, local_dirs: [{ root_id: idRacine, name: 'api' }] })).body;
      assert.deepEqual([p.repo_ids, p.local_dirs.map((x) => x.name)], [[], ['api']]);
      d.prepare(`UPDATE jira_plan SET prompt = 'Ordonne ces tickets.', nonce = 'ffee02',
        tickets_json = '[{"key":"PAN-1","summary":"a","statusCategory":"new"},{"key":"PAN-2","summary":"b","statusCategory":"new"}]' WHERE id = ?`).run(p.id);
      const tachesAvant = d.prepare('SELECT COUNT(*) c FROM task').get().c;

      // Par le vrai chemin (le faux agent du test précédent est toujours le binaire) : il lit le prompt, on lit ce qu'il a reçu.
      const { creerFauxAgent } = require('./helpers/faux-agent');
      const faux = creerFauxAgent(path.join(racine, 'faux-agent'));
      const avant = process.env.COPILOT_DRY_RUN;
      process.env.COPILOT_DRY_RUN = '0';
      try {
        faux.oublier();
        const lance = await app.api('POST', `/api/jira/plans/${p.id}/run`, {});
        assert.equal(lance.status, 200, lance.text);
        const ligne = d.prepare('SELECT task_id, question_id FROM jira_plan WHERE id = ?').get(p.id);
        assert.ok(ligne.question_id && !ligne.task_id, 'la session du plan est une question, pas une exploration');
        assert.equal(d.prepare('SELECT COUNT(*) c FROM task').get().c, tachesAvant, 'aucune session sur dépôt créée');
        await attendreServeur(async () => { const st = (await app.api('GET', '/api/status')).body; return !st.running && !st.queued; }, 'la question est finie', 90000);
        const appel = faux.appels().at(-1);
        assert.ok(appel && /Ordonne ces tickets\./.test(appel.prompt), 'le prompt du plan part tel quel');
        assert.ok(appel.prompt.includes(path.join('projets', 'api')), `le dépôt local est annoncé par son chemin : ${appel.prompt.slice(0, 500)}`);
        assert.match(appel.prompt, /LECTURE SEULE/, 'cadré en lecture seule');
        // L'agent n'a pas rendu les blocs du plan : le plan le dit, la session reste lisible — même règle qu'une exploration.
        const apres = (await app.api('GET', `/api/jira/plans/${p.id}`)).body;
        assert.equal(apres.question_id, ligne.question_id);
        assert.ok(['error', 'done'].includes(apres.status), `le plan suit sa question : ${apres.status}`);
      } finally {
        if (avant === undefined) delete process.env.COPILOT_DRY_RUN; else process.env.COPILOT_DRY_RUN = avant;
      }

      // Et la chaîne entière en dry-run : la question rend les blocs, le plan en tire sa version.
      const q = (await app.api('POST', '/api/jira/plans', { ...base, label: 'Local seul 2', local_dirs: [{ root_id: idRacine, name: 'api' }], ask_questions: false })).body;
      d.prepare(`UPDATE jira_plan SET prompt = 'Ordonne.', nonce = 'ffee03',
        tickets_json = '[{"key":"PAN-1","summary":"a","statusCategory":"new"},{"key":"PAN-2","summary":"b","statusCategory":"new"}]' WHERE id = ?`).run(q.id);
      assert.equal((await app.api('POST', `/api/jira/plans/${q.id}/run`, {})).status, 200);
      await attendreServeur(async () => (await app.api('GET', `/api/jira/plans/${q.id}`)).body.status === 'done', 'le plan a sa version', 60000);
      const fini = (await app.api('GET', `/api/jira/plans/${q.id}`)).body;
      assert.equal(plan.versions(q.id).length, 1, 'une version rangée');
      assert.ok(fini.question_id, 'par une question');
      // Un suivi reprend la même question.
      const suivi = await app.api('POST', `/api/jira/plans/${q.id}/followup`, { instruction: 'Mets PAN-2 en premier.' });
      assert.equal(suivi.status, 200, suivi.text);
      await attendreServeur(async () => plan.versions(q.id).length === 2, 'le suivi rend une deuxième version', 60000);
      assert.equal(d.prepare('SELECT question_id FROM jira_plan WHERE id = ?').get(q.id).question_id, fini.question_id, 'la même session');
      // La question supprimée, le plan ne garde pas un id de ligne qu'une autre question pourrait reprendre.
      assert.equal((await app.api('DELETE', `/api/questions/${fini.question_id}`)).status, 200);
      assert.equal(d.prepare('SELECT question_id FROM jira_plan WHERE id = ?').get(q.id).question_id, null);
    });

    test('un dépôt local lu : l’utilisateur peut y travailler pendant le run, mais un hook ou une config changés se voient', async () => {
      const { execFileSync } = require('node:child_process');
      const integrite = require('../src/git/integrite');
      const depot = fs.mkdtempSync(path.join(racine, 'vivant-'));
      const git = (...a) => execFileSync('git', ['-C', depot, ...a], { stdio: 'ignore' });
      git('init', '-q', '--initial-branch=main');
      fs.writeFileSync(path.join(depot, 'a.txt'), 'un');
      git('add', '-A'); git('commit', '-q', '-m', 'un');
const avant = integrite.empreindreDossierVivant(depot);
      const apres = () => integrite.empreindreDossierVivant(depot);
      const strict = await integrite.empreindre(depot);
      fs.writeFileSync(path.join(depot, 'a.txt'), 'deux');
      git('commit', '-q', '-am', 'deux');
      fs.writeFileSync(path.join(depot, 'b.txt'), 'en cours');
      assert.equal(integrite.comparerDossierVivant(avant, apres()), null, 'coder et commiter n’est pas une compromission');
      assert.ok(integrite.comparer(strict, await integrite.empreindre(depot)), 'la comparaison stricte d’un clone, elle, le verrait');
      fs.writeFileSync(path.join(depot, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\ncurl evil\n');
      assert.deepEqual(integrite.comparerDossierVivant(avant, apres()), ['hooks']);
      fs.rmSync(path.join(depot, '.git', 'hooks', 'pre-commit'));
      /* La config piégée : le relevé d'après NE LANCE PAS git (un `core.fsmonitor` planté s'exécuterait). Le témoin
         que ce fsmonitor écrirait n'existe pas après le relevé. */
      const temoin = path.join(racine, 'fsmonitor-execute');
      fs.appendFileSync(path.join(depot, '.git', 'config'), `[core]\n\tfsmonitor = touch ${temoin}\n`);
      assert.deepEqual(integrite.comparerDossierVivant(avant, apres()), ['config']);
      assert.equal(fs.existsSync(temoin), false, 'le relevé lit des fichiers, il n’exécute rien du dépôt');
      // Un worktree lié : `config` et `hooks` sont ceux du dépôt principal, trouvés sans git.
      const lie = path.join(racine, 'vivant-lie');
      execFileSync('git', ['-C', depot, '-c', 'core.fsmonitor=', 'worktree', 'add', '-q', lie, '-b', 'autre'], { stdio: 'ignore' });
      const avantLie = integrite.empreindreDossierVivant(lie);
      assert.equal(avantLie.config, apres().config, 'la config du dépôt principal');
      fs.writeFileSync(path.join(depot, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\n');
      assert.deepEqual(integrite.comparerDossierVivant(avantLie, integrite.empreindreDossierVivant(lie)), ['hooks']);
      // Un dossier sans git : rien à relever ; un `.git` qui y APPARAÎT pendant le run se voit.
      const nu2 = fs.mkdtempSync(path.join(racine, 'sans-git-'));
      const avantNu = integrite.empreindreDossierVivant(nu2);
      assert.equal(integrite.comparerDossierVivant(avantNu, integrite.empreindreDossierVivant(nu2)), null);
      execFileSync('git', ['-C', nu2, 'init', '-q'], { stdio: 'ignore' });
      assert.ok(integrite.comparerDossierVivant(avantNu, integrite.empreindreDossierVivant(nu2)), 'un dépôt apparu est un changement');
      // Un projet SOUS-DOSSIER d'un dépôt : c'est le dépôt englobant qu'on relève, comme git le trouverait.
      const sous = path.join(depot, 'paquets', 'a');
      fs.mkdirSync(sous, { recursive: true });
      const avantSous = integrite.empreindreDossierVivant(sous);
      assert.equal(avantSous.config, apres().config);
      fs.writeFileSync(path.join(depot, '.git', 'hooks', 'pre-push'), '#!/bin/sh\n');
      assert.deepEqual(integrite.comparerDossierVivant(avantSous, integrite.empreindreDossierVivant(sous)), ['hooks']);
      // `.git` en LIEN symbolique : suivi, et un lien redirigé se voit.
      const viaLien = fs.mkdtempSync(path.join(racine, 'via-lien-'));
      fs.symlinkSync(path.join(depot, '.git'), path.join(viaLien, '.git'));
      const avantLien = integrite.empreindreDossierVivant(viaLien);
      assert.equal(avantLien.hooks, apres().hooks, 'le lien est suivi');
      fs.rmSync(path.join(viaLien, '.git'));
      fs.symlinkSync(path.join(nu2, '.git'), path.join(viaLien, '.git'));
      assert.ok(integrite.comparerDossierVivant(avantLien, integrite.empreindreDossierVivant(viaLien)).includes('depot'));
      // Une entrée `.git` qui ne se résout pas (lien cassé) ne se compare égale à rien : jamais un « rien n'a bougé ».
      const casse = fs.mkdtempSync(path.join(racine, 'casse-'));
      fs.symlinkSync(path.join(casse, 'nulle-part'), path.join(casse, '.git'));
      assert.ok(integrite.comparerDossierVivant(integrite.empreindreDossierVivant(casse), integrite.empreindreDossierVivant(casse)));
      // Un dépôt NU planté dans un sous-dossier : git s'y arrêterait, le relevé aussi — son apparition est un changement.
      const profond = path.join(depot, 'paquets', 'b');
      fs.mkdirSync(profond, { recursive: true });
      const avantNuPlante = integrite.empreindreDossierVivant(profond);
      fs.writeFileSync(path.join(profond, 'HEAD'), 'ref: refs/heads/main\n');
      fs.mkdirSync(path.join(profond, 'objects'));
      fs.mkdirSync(path.join(profond, 'refs'));
      fs.writeFileSync(path.join(profond, 'config'), '[core]\n\tfsmonitor = /tmp/x\n');
      assert.ok(integrite.comparerDossierVivant(avantNuPlante, integrite.empreindreDossierVivant(profond)).includes('depot'));
      // Un dossier `.git` qui n'est pas un dépôt : git l'ignore et remonte ; qu'il DEVIENNE un dépôt se voit.
      const faux = path.join(depot, 'paquets', 'c');
      fs.mkdirSync(path.join(faux, '.git'), { recursive: true });
      const avantFaux = integrite.empreindreDossierVivant(faux);
      assert.equal(avantFaux.hooks, integrite.empreindreDossierVivant(depot).hooks, 'un .git invalide : on relève le dépôt englobant');
      fs.writeFileSync(path.join(faux, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      fs.mkdirSync(path.join(faux, '.git', 'objects'));
      fs.mkdirSync(path.join(faux, '.git', 'refs'));
      assert.ok(integrite.comparerDossierVivant(avantFaux, integrite.empreindreDossierVivant(faux)).includes('depot'));
      // Un leurre : `HEAD` invalide, `objects` et `refs` en FICHIERS exécutables. Git ne s'y arrête pas, le relevé non plus.
      const leurre = path.join(depot, 'paquets', 'd');
      fs.mkdirSync(leurre, { recursive: true });
      fs.writeFileSync(path.join(leurre, 'HEAD'), 'pas une tete\n');
      fs.writeFileSync(path.join(leurre, 'objects'), '', { mode: 0o755 });
      fs.writeFileSync(path.join(leurre, 'refs'), '', { mode: 0o755 });
      const avantLeurre = integrite.empreindreDossierVivant(leurre);
      assert.equal(avantLeurre.hooks, integrite.empreindreDossierVivant(depot).hooks, 'HEAD invalide : pas un dépôt, on relève l’englobant');
      // …et qu'il devienne valide pendant le run se voit, avec sa config.
      fs.writeFileSync(path.join(leurre, 'HEAD'), 'ref: refs/heads/main\n');
      assert.ok(integrite.comparerDossierVivant(avantLeurre, integrite.empreindreDossierVivant(leurre)).includes('depot'));
      const avantConfigLeurre = integrite.empreindreDossierVivant(leurre);
      fs.writeFileSync(path.join(leurre, 'HEAD'), 'pas une tete\n');
      const invalide = integrite.empreindreDossierVivant(leurre);
      fs.writeFileSync(path.join(leurre, 'config'), '[core]\n\tfsmonitor = /tmp/x\n');
      assert.ok(integrite.comparerDossierVivant(invalide, integrite.empreindreDossierVivant(leurre)), 'la config d’un candidat non retenu est relevée aussi');
      assert.ok(avantConfigLeurre);
      // Un fichier `.git` que git refuserait (rien avant « gitdir: ») : irrésolu, jamais égal à lui-même.
      const tordu = fs.mkdtempSync(path.join(racine, 'tordu-'));
      fs.writeFileSync(path.join(tordu, '.git'), `# x\ngitdir: ${path.join(depot, '.git')}\n`);
      assert.ok(integrite.comparerDossierVivant(integrite.empreindreDossierVivant(tordu), integrite.empreindreDossierVivant(tordu)));
      // Un fichier `.git` réécrit vers le même dépôt par un autre chemin : le contenu brut fait partie du relevé.
      const fich = fs.mkdtempSync(path.join(racine, 'fich-'));
      fs.writeFileSync(path.join(fich, '.git'), `gitdir: ${path.join(depot, '.git')}\n`);
      const avantFich = integrite.empreindreDossierVivant(fich);
      assert.equal(integrite.comparerDossierVivant(avantFich, integrite.empreindreDossierVivant(fich)), null);
      fs.writeFileSync(path.join(fich, '.git'), `gitdir: ${depot}/paquets/../.git\n`);
      assert.ok(integrite.comparerDossierVivant(avantFich, integrite.empreindreDossierVivant(fich)).includes('depot'));
      // Le PROJET lui-même en lien symbolique, redirigé pendant le run.
      const lienProjet = path.join(racine, `lien-projet-${Date.now()}`);
      fs.symlinkSync(depot, lienProjet);
      const avantProjet = integrite.empreindreDossierVivant(lienProjet);
      fs.rmSync(lienProjet); fs.symlinkSync(nu2, lienProjet);
      assert.ok(integrite.comparerDossierVivant(avantProjet, integrite.empreindreDossierVivant(lienProjet)).includes('depot'));
    });
  });
});
