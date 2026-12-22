'use strict';
/* GIT → « DÉPÔT LOCAL » → HISTORIQUE : SUPPRIMER UN COMMIT QUI N'EST PAS POUSSÉ.
 *
 * Sur un vrai dépôt cloné d'un origin, dans un vrai navigateur ; la vérité se lit SUR LE DISQUE.
 *   - un commit poussé : le bouton est éteint, et le serveur refuse ;
 *   - un commit au milieu : il quitte la branche, les suivants sont rejoués sans lui, le travail en cours reste ;
 *     le toast le rétablit ;
 *   - un rejeu en conflit, des modifications en cours touchées, un merge : refusé, RIEN n'a bougé (ni HEAD, ni
 *     l'arbre, ni worktree temporaire laissé derrière) ;
 *   - le dernier commit se supprime aussi.
 *
 * Un seul `startApp()`, un seul navigateur ; les tests s'enchaînent dans l'ordre. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, git, poserIdentiteGit, attendreServeur, navigateurDispo, lancerNavigateur,
  MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Git → Dépôt local → Historique → Supprimer un commit', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let distant; let dir; let idRacine;
  const erreurs = [];
  const sha = {};
  const g = (...a) => git(dir, a).trim();
  const lire = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
  const ecrire = (rel, txt) => fs.writeFileSync(path.join(dir, rel), txt);
  const sujets = () => g('log', '--format=%s').split('\n');
  const commiter = (sujet, rel, txt) => { ecrire(rel, txt); g('add', rel); g('commit', '-q', '-m', sujet); sha[sujet] = g('rev-parse', 'HEAD'); };
  const supprimer = (s) => app.api('POST', '/api/git/atelier/commit/supprimer', { root_id: idRacine, name: 'proj', sha: s });
  const surDisque = (cond, quoi) => attendreServeur(async () => { try { return await cond(); } catch { return false; } }, quoi, 15000);
  // Un refus ne laisse rien : même HEAD, même arbre, aucun worktree temporaire.
  const rienNaBouge = (head, statut) => {
    assert.equal(g('rev-parse', 'HEAD'), head);
    assert.equal(g('status', '--porcelain'), statut);
    assert.equal(g('worktree', 'list').split('\n').length, 1, 'pas de worktree temporaire laissé');
  };

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'rem-')));
    git(racine, ['clone', '-q', distant.bare, 'proj']);
    dir = path.join(racine, 'proj');
    poserIdentiteGit(dir);
    // Quatre commits jamais poussés ; « quatre » dépend de « un » (même fichier).
    commiter('un', 'a.txt', 'a1\n');
    commiter('deux', 'b.txt', 'b1\n');
    commiter('trois', 'c.txt', 'c1\n');
    commiter('quatre', 'a.txt', 'a1\na2\n');
    ecrire('src/app.js', 'travail en cours\n');   // du travail en cours, sur un autre fichier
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
    await page.waitForSelector('#gsub-local.active #atlCorps [data-atab="historique"]');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  const ouvrirCommit = async (sujet) => {
    await page.locator('#atlLogListe .atl-commit-ligne', { hasText: sujet }).first().locator('.atl-ouvrir').click();
    await page.waitForFunction((s) => (document.querySelector('#atlDetail .atl-commit-message') || {}).textContent === s, sujet);
  };
  const historique = async () => {
    await page.locator('#atlCorps [data-atab="historique"]').click();
    await page.waitForSelector('#atlCorps [data-atab="historique"].active');
    await page.locator('#atlLogListe .atl-commit-ligne').first().waitFor();
  };

  test('un commit poussé : le bouton est éteint et dit pourquoi ; le serveur refuse', async () => {
    await historique();
    await ouvrirCommit('init');
    const b = page.locator('#atlDetail [data-atl-log="supprimer"]');
    assert.equal(await b.isDisabled(), true);
    assert.match(await b.getAttribute('data-tip'), /Déjà poussé/);
    const head = g('rev-parse', 'HEAD'); const st = g('status', '--porcelain');
    const r = await supprimer(distant.mainSha);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /déjà poussé \(origin\/(?!HEAD)[^)]+\)/, 'nomme une vraie branche distante, pas l’alias origin/HEAD');
    rienNaBouge(head, st);
  });

  test('un commit au milieu : il quitte la branche, les suivants sont rejoués, le travail en cours reste ; le toast le rétablit', async () => {
    const depart = g('rev-parse', 'HEAD');
    await ouvrirCommit('deux');
    const b = page.locator('#atlDetail [data-atl-log="supprimer"]');
    assert.equal(await b.isDisabled(), false);
    assert.match(await b.getAttribute('data-tip-cmd'), new RegExp(`^git rebase --onto ${sha.deux.slice(0, 7)}\\^ ${sha.deux.slice(0, 7)}$`));
    await b.click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    assert.match(await page.locator('#confirmText').textContent(), /les 2 commits qui le suivent sont rejoués/);
    await page.locator('#confirmOk').click();
    await surDisque(() => sujets().join(',') === 'quatre,trois,un,init', 'deux a quitté la branche');
    assert.equal(fs.existsSync(path.join(dir, 'b.txt')), false, 'ses changements partent avec lui');
    assert.equal(lire('a.txt'), 'a1\na2\n');
    assert.equal(lire('src/app.js'), 'travail en cours\n', 'le travail en cours reste');
    assert.equal(g('worktree', 'list').split('\n').length, 1);
    // Le toast « Annuler » ramène la branche où elle était, travail en cours compris.
    await page.locator('#toasts .toast', { hasText: /supprimé de main/ }).locator('.toast-btn').click();
    await surDisque(() => g('rev-parse', 'HEAD') === depart, 'rétabli');
    assert.equal(lire('b.txt'), 'b1\n');
    assert.equal(lire('src/app.js'), 'travail en cours\n');
  });

  test('refusé sans rien toucher : un rejeu en conflit, des modifications en cours touchées, un merge', async () => {
    const head = g('rev-parse', 'HEAD');
    // « quatre » modifie a.txt, que « un » a créé : sans « un », il ne s'applique plus.
    let st = g('status', '--porcelain');
    let r = await supprimer(sha.un);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, new RegExp(`${sha.quatre.slice(0, 7)} ne s’applique plus sans conflit`));
    rienNaBouge(head, st);

    // c.txt modifié en cours, et « trois » le crée : `reset --keep` refuse.
    ecrire('c.txt', 'c1 retouché\n');
    st = g('status', '--porcelain');
    r = await supprimer(sha.trois);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /modifications en cours touchent/);
    rienNaBouge(head, st);
    assert.equal(lire('c.txt'), 'c1 retouché\n');
    g('checkout', '-q', '--', 'c.txt');

    // Un merge au-dessus : on ne réécrit pas un merge.
    g('checkout', '-q', '-b', 'cote');
    commiter('cote', 'd.txt', 'd\n');
    g('checkout', '-q', 'main');
    g('merge', '-q', '--no-ff', '--no-edit', 'cote');
    const avecMerge = g('rev-parse', 'HEAD');
    st = g('status', '--porcelain');
    r = await supprimer(sha.deux);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /Un commit de merge suit celui-ci/);
    rienNaBouge(avecMerge, st);
    r = await supprimer(avecMerge);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /commit de merge ne se supprime pas/);
    g('reset', '-q', '--keep', head);
    g('branch', '-q', '-D', 'cote');
  });

  test('le dernier commit se supprime aussi', async () => {
    const r = await supprimer(sha.quatre);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.rejoues, 0);
    assert.equal(g('rev-parse', 'HEAD'), sha.trois, 'la branche revient sur son parent, rien n’est réécrit');
    assert.equal(lire('a.txt'), 'a1\n');
    assert.equal(lire('src/app.js'), 'travail en cours\n');
  });

  test('aucune erreur JavaScript', () => {
    assert.deepEqual(erreurs, []);
  });
});
