'use strict';
/* GIT → « DÉPÔT LOCAL » → COMPARER : la copie de travail (ou HEAD) face à une branche locale, distante ou un tag.
 *
 * Sur un vrai dépôt cloné d'un origin, dans un vrai navigateur :
 *   - les références proposées (locales, distantes, tags) ; une référence forgée est refusée ;
 *   - la liste des fichiers, dans le bon sens (ajouté = chez moi seul, supprimé = chez eux seul), modifications non
 *     commitées et fichiers jamais suivis compris côté « copie de travail », absents côté « HEAD » ;
 *   - l'arbre : dossiers repliables, filtre qui masque ;
 *   - le fichier côte à côte : ma version à gauche, la leur à droite, inversables, et la navigation entre différences ;
 *   - LECTURE SEULE : rien n'a bougé dans le dépôt.
 *
 * Un seul `startApp()`, un seul navigateur. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, git, poserIdentiteGit, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const DISTANTE = 'refs/remotes/origin/feature/PROJ-42-ajout';

describe('Git → Dépôt local → Comparer', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let dir; let idRacine;
  const erreurs = [];
  const g = (...a) => git(dir, a).trim();
  const qs = (extra) => `/api/git/atelier/comparer${extra}${extra.includes('?') ? '&' : '?'}root_id=${idRacine}&name=proj`;

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    const distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'rem-')));
    git(racine, ['clone', '-q', distant.bare, 'proj']);
    dir = path.join(racine, 'proj');
    poserIdentiteGit(dir);
    g('tag', 'v0');
    g('branch', 'autre');
    // Du travail en cours : une modification non commitée et un fichier jamais suivi.
    fs.writeFileSync(path.join(dir, 'README.md'), '# projet de test\nen cours\n');
    fs.mkdirSync(path.join(dir, 'notes'));
    fs.writeFileSync(path.join(dir, 'notes/n.txt'), 'note\n');
    idRacine = (await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).body.id;
    assert.ok(idRacine);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(app.base);
    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#tab-git.active');
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlCorps [data-atab="comparer"]');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('API : les références, le sens des natures, copie de travail contre HEAD ; une référence forgée est refusée', async () => {
    const refs = (await app.api('GET', qs('/refs'))).body.refs;
    const par = Object.fromEntries(refs.map((r) => [r.ref, r.genre]));
    assert.equal(par['refs/heads/autre'], 'locale');
    assert.equal(par[DISTANTE], 'distante');
    assert.equal(par['refs/tags/v0'], 'tag');
    assert.ok(!refs.some((r) => r.ref.endsWith('/HEAD')), 'pas de origin/HEAD');

    const travail = (await app.api('GET', qs(`?ref=${encodeURIComponent(DISTANTE)}&cote=travail`))).body;
    const natures = Object.fromEntries(travail.fichiers.map((f) => [f.path, f.nature]));
    assert.deepEqual(natures, { 'README.md': 'modifie', 'db/migration.sql': 'supprime', 'notes/n.txt': 'ajoute', 'src/app.js': 'modifie' });
    const head = (await app.api('GET', qs(`?ref=${encodeURIComponent(DISTANTE)}&cote=head`))).body;
    assert.deepEqual(head.fichiers.map((f) => f.path), ['db/migration.sql', 'src/app.js'], 'HEAD : ni le travail en cours, ni le non suivi');
    assert.deepEqual((await app.api('GET', qs('?ref=refs%2Ftags%2Fv0&cote=head'))).body.fichiers, [], 'HEAD = v0');

    for (const forge of ['HEAD@{1}', '--output=/tmp/x', 'refs/heads/inexistante', 'main']) {
      const r = await app.api('GET', qs(`?ref=${encodeURIComponent(forge)}`));
      assert.equal(r.status, 404, forge);
    }
    const hors = await app.api('GET', qs(`/diff?ref=${encodeURIComponent(DISTANTE)}&path=${encodeURIComponent('../secret')}`));
    assert.equal(hors.status, 409, 'un chemin hors de la liste');
    // Un fichier jamais suivi : son diff passe par --no-index, tout chez moi.
    const nouveau = (await app.api('GET', qs(`/diff?ref=${encodeURIComponent(DISTANTE)}&path=notes%2Fn.txt`))).body;
    assert.match(nouveau.diff, /^\+note$/m);
  });

  test('écran : choisir la branche, l’arbre (replier, filtrer), le fichier côte à côte, inverser, naviguer', async () => {
    await page.locator('#atlCorps [data-atab="comparer"]').click();
    await page.waitForSelector('#atlCorps [data-atab="comparer"].active');
    await page.locator('#atlCorps [data-combo="atl-cmp-ref"]').click();
    await page.locator('#atlCorps [data-combo="atl-cmp-ref"]').fill('PROJ-42');
    await page.locator('#atlCorps .combo-opt[data-v="' + DISTANTE + '"]').click();
    await page.locator('#atlCmpArbre .atl-cmp-fichier[data-path="src/app.js"]').waitFor();
    assert.equal(await page.locator('#atlCmpArbre .atl-cmp-fichier').count(), 4);
    assert.match(await page.locator('#atlCmpCompte').textContent(), /4 fichiers diffèrent/);

    // Replier « src » masque son fichier ; le déplier le rend.
    await page.locator('#atlCmpArbre [data-atl-cmp-plier="src"]').click();
    await page.locator('#atlCmpArbre .atl-cmp-fichier[data-path="src/app.js"]').waitFor({ state: 'hidden' });
    await page.locator('#atlCmpArbre [data-atl-cmp-plier="src"]').click();
    await page.locator('#atlCmpArbre .atl-cmp-fichier[data-path="src/app.js"]').waitFor();
    // Le filtre masque sans retirer : « 1 sur 4 ».
    await page.locator('#atlCmpFiltre').fill('migration');
    await page.waitForFunction(() => document.querySelector('#atlCmpCompte').textContent.includes('1 sur 4'));
    assert.equal(await page.locator('#atlCmpArbre .atl-cmp-fichier:not([hidden])').count(), 1);
    await page.locator('#atlCmpFiltre').fill('');

    await page.locator('#atlCmpArbre [data-atl-cmp-ouvrir="src/app.js"]').click();
    await page.locator('#atlCmpVue .atl-cmp-table').waitFor();
    const entetes = await page.locator('.atl-cmp-entetes span').allTextContents();
    assert.deepEqual(entetes, ['Copie de travail', 'origin/feature/PROJ-42-ajout']);
    // Ligne modifiée : ma version à gauche, la leur à droite ; puis la ligne qu'eux seuls ont.
    const mod = page.locator('#atlCmpVue tr.atl-cmp-mod').first();
    assert.deepEqual((await mod.locator('td.atl-cmp-c').allTextContents()), ['module.exports = { a };', 'const b = 2;']);
    assert.equal(await page.locator('#atlCmpVue tr.atl-cmp-eux').count(), 1);
    assert.equal(await page.locator('#atlCmpVue tr.atl-cmp-egal').count(), 1);

    await page.locator('#atlCmpSuiv').click();
    await page.locator('#atlCmpVue tr.atl-cmp-courant').waitFor();
    assert.equal(await page.locator('#atlCmpPos').textContent(), '1 / 1');

    await page.locator('#atlCmpInverser').click();
    await page.waitForFunction(() => document.querySelector('.atl-cmp-entetes span').textContent === 'origin/feature/PROJ-42-ajout');
    assert.deepEqual((await page.locator('#atlCmpVue tr.atl-cmp-mod td.atl-cmp-c').allTextContents()), ['const b = 2;', 'module.exports = { a };']);

    // Côté HEAD : le travail en cours sort de la liste.
    await page.locator('#atlCorps [data-atl-cmp-cote="head"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#atlCmpArbre .atl-cmp-fichier').length === 2);

    // Lecture seule : rien n'a bougé.
    assert.equal(g('status', '--porcelain'), 'M README.md\n?? notes/', 'trim() mange l’espace de tête');
    assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.deepEqual(erreurs, []);
  });
});
