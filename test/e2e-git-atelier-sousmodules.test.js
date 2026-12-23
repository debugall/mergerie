'use strict';
/* GIT → « DÉPÔT LOCAL » → SOUS-MODULES : SUR QUOI POINTE CHAQUE SOUS-MODULE, ET LE METTRE À JOUR.
 *
 * Sur de vrais dépôts, dans un vrai navigateur ; la vérité se lit SUR LE DISQUE.
 *   - l'onglet n'existe que si le dépôt déclare des sous-modules ;
 *   - chaque sous-module dit son commit enregistré (et son tag), la branche suivie et son retard, le dernier tag ;
 *   - « Dernier tag » et « Mettre à jour vers… » placent le sous-module SANS rien commiter : le pointeur apparaît
 *     dans Modifications, le message de commit est pré-rempli, « Annuler » le ramène au commit enregistré ;
 *   - un recul demande confirmation ; un sous-module avec du travail en cours est refusé ;
 *   - « Actualiser » récupère un commit de plus ; « Initialiser » clone celui qui ne l'était pas ;
 *   - un chemin qui n'est pas un sous-module est refusé ;
 *   - sous une politique `reseau.connexions: refuser`, une adresse hors liste est refusée avant toute connexion,
 *     au fetch comme à l'initialisation (et l'init est défaite).
 *
 * Un seul `startApp()`, un seul navigateur ; les tests s'enchaînent dans l'ordre. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { preparerPolitique } = require('./helpers/politique');
const {
  startApp, git, poserIdentiteGit, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Git → Dépôt local → Sous-modules', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let pol; let politique; let sortie;
  let app; let navigateur; let page; let idRacine; let amont; let dir; let sub; let autre;
  const sha = {};
  const erreurs = [];
  const corps = (extra) => ({ root_id: idRacine, name: 'proj', ...extra });
  const tete = (d) => git(d, ['rev-parse', 'HEAD']).trim();
  const statut = () => git(dir, ['status', '--porcelain']).split('\n').filter(Boolean);
  const lister = async () => {
    const r = await app.api('GET', `/api/git/atelier/sousmodules?root_id=${idRacine}&name=proj`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.sous_modules;
  };
  const sm = (p) => page.locator(`#atlGrille .atl-sm[data-sm="${p}"]`);
  const surDisque = (cond, quoi) => attendreServeur(async () => { try { return await cond(); } catch { return false; } }, quoi, 15000);
  const toastContient = (re) => page.waitForFunction((src) => [...document.querySelectorAll('#toasts .toast')]
    .some((t) => new RegExp(src, 'i').test(t.textContent)), re.source);

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    await app.configure();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    sortie = require('../src/core/sortie');
    /* eslint-enable global-require */
    const racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    // Le dépôt du sous-module : v1.0.0, v1.1.0 (celui qu'enregistre le parent), v1.2.0, puis un commit sans tag.
    amont = path.join(app.dataDir, 'lib-amont');
    fs.mkdirSync(amont);
    git(amont, ['init', '-q', '-b', 'main']);
    poserIdentiteGit(amont);
    const avancer = (n, tag) => {
      fs.writeFileSync(path.join(amont, 'outil.js'), `module.exports = ${n};\n`);
      git(amont, ['add', '.']);
      git(amont, ['commit', '-q', '-m', `outil ${n}`]);
      if (tag) git(amont, ['tag', '-a', tag, '-m', tag]);
      sha[tag || `c${n}`] = tete(amont);
    };
    avancer(1, 'v1.0.0'); avancer(2, 'v1.1.0'); avancer(3, 'v1.2.0'); avancer(4);
    // Le parent : deux sous-modules du même amont ; `lib/autre` sera désinitialisé.
    dir = path.join(racine, 'proj');
    fs.mkdirSync(dir);
    git(dir, ['init', '-q', '-b', 'main']);
    poserIdentiteGit(dir);
    git(dir, ['config', 'protocol.file.allow', 'always']);
    fs.writeFileSync(path.join(dir, 'README.md'), '# proj\n');
    for (const p of ['lib/sub', 'lib/autre']) {
      git(dir, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', amont, p]);
      git(path.join(dir, p), ['checkout', '-q', 'v1.1.0']);
    }
    git(dir, ['add', '.']);
    git(dir, ['commit', '-q', '-m', 'avec les sous-modules']);
    git(dir, ['submodule', 'deinit', '-q', '-f', 'lib/autre']);
    sub = path.join(dir, 'lib/sub');
    autre = path.join(dir, 'lib/autre');
    poserIdentiteGit(sub);
    idRacine = (await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).body.id;
    assert.ok(idRacine);
    // Un dépôt SANS sous-module, à côté : pas d'onglet.
    fs.mkdirSync(path.join(racine, 'simple'));
    git(path.join(racine, 'simple'), ['init', '-q', '-b', 'main']);
    const e2 = await app.api('GET', `/api/git/atelier/etat?root_id=${idRacine}&name=simple`);
    assert.equal(e2.status, 200, JSON.stringify(e2.body));
    assert.equal(e2.body.sousModules, 0);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(app.base);
    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#tab-git.active');
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    // Rien d'ouvert : le premier projet git du répertoire (« proj ») s'ouvre seul.
    await page.waitForSelector('#gsub-local.active #atlCorps .atl-onglets [data-atab="sousmodules"]');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (pol) { pol.retirer(); if (politique) politique.relire(); }
    if (app) await app.stop();
  });

  test('la liste : commit enregistré et son tag, branche suivie et retard, dernier tag ; non initialisé dit tel', async () => {
    const l = await lister();
    assert.deepEqual(l.map((s) => s.path).sort(), ['lib/autre', 'lib/sub']);
    const s = l.find((x) => x.path === 'lib/sub');
    assert.equal(s.initialise, true);
    assert.equal(s.enregistre.sha, sha['v1.1.0']);
    assert.equal(s.enregistre.tag, 'v1.1.0');
    assert.equal(s.actuel, null, 'sorti sur le commit enregistré');
    assert.equal(s.suivie, 'main');
    assert.equal(s.retard, 2);
    assert.deepEqual([s.dernier_tag.nom, s.dernier_tag.plus_recent], ['v1.2.0', true]);
    const a = l.find((x) => x.path === 'lib/autre');
    assert.equal(a.initialise, false);
    assert.equal(a.enregistre.sha, sha['v1.1.0']);
  });

  /* L'ONGLET FICHIERS DESCEND DANS LES SOUS-MODULES INITIALISÉS : leurs fichiers sous leur chemin, et leur contenu
     s'ouvre. Un sous-module non initialisé n'a rien sur le disque : il reste une entrée. */
  test('Fichiers : les fichiers d’un sous-module initialisé sont listés et s’ouvrent', async () => {
    fs.writeFileSync(path.join(sub, 'nouveau.txt'), 'pas encore suivi\n');
    const a = (await app.api('GET', `/api/git/atelier/arbre?root_id=${idRacine}&name=proj`)).body;
    assert.ok(a.fichiers.includes('lib/sub/outil.js'), JSON.stringify(a.fichiers));
    assert.ok(a.fichiers.includes('lib/sub/nouveau.txt'), 'un nouveau fichier du sous-module aussi');
    assert.ok(!a.fichiers.includes('lib/sub'), 'le sous-module est un dossier, plus une entrée');
    assert.ok(a.fichiers.includes('lib/autre'), 'non initialisé : une entrée seule');
    const c = (await app.api('GET', `/api/git/atelier/contenu?root_id=${idRacine}&name=proj&path=${encodeURIComponent('lib/sub/outil.js')}`)).body;
    assert.equal(c.texte, 'module.exports = 2;\n');
    fs.rmSync(path.join(sub, 'nouveau.txt'));
    await page.locator('#atlCorps .atl-onglets [data-atab="fichiers"]').click();
    await page.locator('#atlArbQ').fill('outil');
    await page.locator('#atlArbre .tree-file', { hasText: 'outil.js' }).click();
    await page.waitForFunction(() => /module\.exports = 2/.test((document.querySelector('#atlArbDetail .atl-fich-code') || {}).textContent || ''));
    await page.locator('#atlArbQ').fill('');
  });

  test('l’onglet compte les sous-modules et montre chacun', async () => {
    const onglet = page.locator('#atlCorps .atl-onglets [data-atab="sousmodules"]');
    assert.match(await onglet.textContent(), /2/);
    await onglet.click();
    await sm('lib/sub').waitFor();
    const txt = await sm('lib/sub').textContent();
    assert.match(txt, /v1\.1\.0/);
    assert.match(txt, /2 commits de retard/);
    assert.match(txt, /Dernier tag v1\.2\.0/);
    assert.match(await sm('lib/autre').textContent(), /non initialisé/);
  });

  test('« Dernier tag » : le sous-module bouge, rien n’est commité, le message est pré-rempli', async () => {
    const commits = git(dir, ['rev-list', '--count', 'HEAD']).trim();
    await sm('lib/sub').locator('[data-atl-sm="pointer"][data-ref="refs/tags/v1.2.0"]').click();
    await toastContient(/lib\/sub pointe maintenant sur v1\.2\.0/);
    assert.equal(tete(sub), sha['v1.2.0']);
    assert.deepEqual(statut(), [' M lib/sub']);
    assert.equal(git(dir, ['rev-list', '--count', 'HEAD']).trim(), commits, 'aucun commit');
    await page.waitForFunction(() => /pointeur modifié/.test((document.querySelector('#atlGrille .atl-sm[data-sm="lib/sub"]') || {}).textContent || ''));
    await page.locator('#atlCorps .atl-onglets [data-atab="modifs"]').click();
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="lib/sub"]');
    assert.equal(await page.locator('#atlMessage').inputValue(), 'Met à jour lib/sub vers v1.2.0');
  });

  test('« Mettre à jour vers… » : la branche distante choisie, avec recherche', async () => {
    await page.locator('#atlCorps .atl-onglets [data-atab="sousmodules"]').click();
    await sm('lib/sub').locator('[data-atl-sm="choisir"]').click();
    const champ = sm('lib/sub').locator('[data-combo="atl-sm-ref"]');
    await champ.fill('origin/ma');
    await page.locator('.combo-opt[data-v="refs/remotes/origin/main"]').click();
    await sm('lib/sub').locator('[data-atl-sm="pointer-choix"]:not([disabled])').click();
    await surDisque(() => tete(sub) === sha.c4, 'le sous-module sur origin/main');
    assert.deepEqual(statut(), [' M lib/sub']);
  });

  test('un recul demande confirmation, puis se fait', async () => {
    // La liste se relit après le geste : attendre son dernier rendu (le commit sorti) avant d'ouvrir le choix.
    await page.waitForFunction((court) => ((document.querySelector('#atlGrille .atl-sm[data-sm="lib/sub"]') || {}).textContent || '').includes(court), sha.c4.slice(0, 7));
    await sm('lib/sub').locator('[data-atl-sm="choisir"]').click();
    await sm('lib/sub').locator('[data-combo="atl-sm-ref"]').fill('v1.0');
    await page.locator('.combo-opt[data-v="refs/tags/v1.0.0"]').click();
    await sm('lib/sub').locator('[data-atl-sm="pointer-choix"]:not([disabled])').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    assert.equal(tete(sub), sha.c4, 'rien ne bouge avant la confirmation');
    assert.match(await page.locator('#confirmDetail').textContent(), /v1\.1\.0 → v1\.0\.0/);
    await page.locator('#confirmOk').click();
    await surDisque(() => tete(sub) === sha['v1.0.0'], 'le sous-module reculé sur v1.0.0');
  });

  test('« Annuler » dans Modifications le ramène au commit enregistré', async () => {
    const r = await app.api('POST', '/api/git/atelier/annuler', corps({ paths: ['lib/sub'] }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(tete(sub), sha['v1.1.0']);
    assert.deepEqual(statut(), []);
  });

  test('un sous-module avec du travail en cours : mise à jour refusée, boutons éteints', async () => {
    fs.writeFileSync(path.join(sub, 'outil.js'), 'module.exports = 99;\n');
    const r = await app.api('POST', '/api/git/atelier/sousmodules/pointer', corps({ path: 'lib/sub', ref: 'refs/tags/v1.2.0' }));
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(tete(sub), sha['v1.1.0']);
    await page.locator('#atlRelire').click();
    await page.waitForSelector('#atlGrille .atl-sm[data-sm="lib/sub"] .atl-sm-modifie');
    assert.equal(await sm('lib/sub').locator('[data-atl-sm="choisir"]').isDisabled(), true);
    git(sub, ['checkout', '-q', '--', 'outil.js']);
  });

  test('« Actualiser » récupère le nouveau commit de l’amont', async () => {
    fs.writeFileSync(path.join(amont, 'outil.js'), 'module.exports = 5;\n');
    git(amont, ['commit', '-q', '-am', 'outil 5']);
    await page.locator('#atlRelire').click();
    await page.waitForFunction(() => /2 commits de retard/.test((document.querySelector('#atlGrille .atl-sm[data-sm="lib/sub"]') || {}).textContent || ''));
    await sm('lib/sub').locator('[data-atl-sm="actualiser"]').click();
    await page.waitForFunction(() => /3 commits de retard/.test((document.querySelector('#atlGrille .atl-sm[data-sm="lib/sub"]') || {}).textContent || ''));
    assert.equal(git(sub, ['rev-parse', 'origin/main']).trim(), tete(amont));
    assert.equal(tete(sub), sha['v1.1.0'], 'le commit sorti ne bouge pas');
  });

  test('« Initialiser » clone le sous-module sur le commit enregistré', async () => {
    await sm('lib/autre').locator('[data-atl-sm="init"]').click();
    await surDisque(() => fs.existsSync(path.join(autre, '.git')) && tete(autre) === sha['v1.1.0'], 'lib/autre initialisé');
    await page.waitForFunction(() => /sur le commit enregistré/.test((document.querySelector('#atlGrille .atl-sm[data-sm="lib/autre"]') || {}).textContent || ''));
    assert.deepEqual(statut(), []);
  });

  test('un chemin qui n’est pas un sous-module est refusé', async () => {
    for (const p of ['README.md', '../proj', 'lib']) {
      const r = await app.api('POST', '/api/git/atelier/sousmodules/pointer', corps({ path: p, ref: 'HEAD' }));
      assert.equal(r.status, 404, `${p} : ${JSON.stringify(r.body)}`);
    }
    const r = await app.api('POST', '/api/git/atelier/sousmodules/pointer', corps({ path: 'lib/sub', ref: '--output=/tmp/x' }));
    assert.equal(r.status, 400, JSON.stringify(r.body));
  });

  test('sous la politique, une adresse hors liste est refusée avant toute connexion', async () => {
    pol.poser({ forges: { hotes_autorises: ['gitlab.example.com'] }, reseau: { connexions: 'refuser' } });
    politique.relire();
    try {
      git(sub, ['remote', 'set-url', 'origin', 'https://evil.example/lib.git']);
      const f = await app.api('POST', '/api/git/atelier/sousmodules/actualiser', corps({ path: 'lib/sub' }));
      assert.equal(f.status, 403, JSON.stringify(f.body));
      // Initialiser : l'adresse résolue est contrôlée avant le clone, et l'init défaite.
      git(dir, ['submodule', 'deinit', '-q', '-f', 'lib/autre']);
      git(dir, ['config', '-f', '.gitmodules', 'submodule.lib/autre.url', 'https://evil.example/autre.git']);
      const i = await app.api('POST', '/api/git/atelier/sousmodules/initialiser', corps({ path: 'lib/autre' }));
      assert.equal(i.status, 403, JSON.stringify(i.body));
      assert.equal(fs.existsSync(path.join(autre, '.git')), false);
      assert.throws(() => git(dir, ['config', '--local', '--get', 'submodule.lib/autre.url']), 'init défaite : plus d’adresse');
      /* Une adresse admise dans `.gitmodules`, mais le dossier git laissé par le `deinit` (réutilisé par
         `submodule update`) récupère ailleurs : refusé aussi. */
      git(dir, ['checkout', '-q', '--', '.gitmodules']);
      const module = path.join(dir, '.git', 'modules', 'lib', 'autre');
      git(module, ['remote', 'set-url', 'origin', 'https://evil.example/autre.git']);
      const m = await app.api('POST', '/api/git/atelier/sousmodules/initialiser', corps({ path: 'lib/autre' }));
      git(module, ['remote', 'set-url', 'origin', amont]);
      assert.equal(m.status, 403, JSON.stringify(m.body));
      assert.equal(fs.existsSync(path.join(autre, '.git')), false);
    } finally {
      git(dir, ['checkout', '-q', '--', '.gitmodules']);
      git(sub, ['remote', 'set-url', 'origin', amont]);
      pol.retirer();
      politique.relire();
      sortie.oublier();
    }
  });

  test('l’adresse affichée ne porte aucun identifiant', async () => {
    try {
      for (const [url, attendu] of [
        ['https://jeton@gitlab.example.com/g/x.git', 'https://gitlab.example.com/g/x.git'],
        ['https://moi:secret@gitlab.example.com/g/x.git', 'https://gitlab.example.com/g/x.git'],
        ['git@gitlab.example.com:g/x.git', 'git@gitlab.example.com:g/x.git'],
      ]) {
        git(dir, ['config', '-f', '.gitmodules', 'submodule.lib/sub.url', url]);
        assert.equal((await lister()).find((x) => x.path === 'lib/sub').url, attendu);
      }
    } finally { git(dir, ['checkout', '-q', '--', '.gitmodules']); }
  });

  /* UN CONFLIT SUR LE POINTEUR : chaque branche fait pointer `lib/sub` sur un autre commit. Le SHA de l'index désigne
     un commit du SOUS-MODULE, absent du parent : lu comme un fichier, `cat-file -s` échouait (« could not get object
     info ») et « Résoudre » ne s'ouvrait pas. */
  test('un conflit sur le pointeur d’un sous-module s’ouvre et se résout d’un côté', async () => {
    git(sub, ['reset', '-q', '--hard']); git(sub, ['clean', '-fdq']);
    git(dir, ['reset', '-q', '--hard']);
    const pointer = (ref) => { git(dir, ['update-index', '--cacheinfo', `160000,${sha[ref]},lib/sub`]); git(dir, ['commit', '-q', '-m', `sub → ${ref}`]); };
    git(dir, ['checkout', '-q', '-b', 'sm-gauche']); pointer('v1.0.0');
    git(dir, ['checkout', '-q', 'main']); pointer('v1.2.0');
    assert.throws(() => git(dir, ['merge', '-q', '--no-edit', 'sm-gauche']), 'le merge s’arrête en conflit');
    try {
      const r = await app.api('GET', `/api/git/atelier/conflit?root_id=${idRacine}&name=proj&path=lib/sub`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.texte, false);
      assert.equal(r.body.sous_module.ours.sha, sha['v1.2.0']);
      assert.equal(r.body.sous_module.theirs.sha, sha['v1.0.0']);
      assert.equal(r.body.sous_module.ours.sujet, 'outil 3', 'le sujet, lu dans le sous-module extrait');

      // À l'écran : les deux boutons disent le commit qu'ils posent.
      await page.evaluate(() => atlFusionOuvrir('lib/sub'));   // eslint-disable-line no-undef
      await page.waitForFunction((court) => /sous-module/i.test((document.querySelector('#atlFusionModal .atl-fus-binaire') || {}).textContent || '')
        && document.querySelector('#atlFusionModal [data-fus-garder="theirs"]').textContent.includes(court), sha['v1.0.0'].slice(0, 8));
      await page.locator('#atlFusionModal [data-fus-garder="theirs"]').click();
      await page.waitForSelector('#confirmModal:not([hidden])');
      await page.locator('#confirmOk').click();
      await surDisque(() => !git(dir, ['ls-files', '-u', '--', 'lib/sub']).trim(), 'le conflit est résolu');
      assert.match(git(dir, ['ls-files', '-s', '--', 'lib/sub']), new RegExp(`^160000 ${sha['v1.0.0']} 0\tlib/sub`), 'le pointeur de droite, à l’étage 0');
    } finally {
      try { git(dir, ['merge', '--abort']); } catch { /* déjà terminé */ }
      git(dir, ['checkout', '-q', 'main']);
      git(dir, ['branch', '-q', '-D', 'sm-gauche']);
    }
  });

  test('aucune erreur JavaScript', () => {
    assert.deepEqual(erreurs, []);
  });
});
