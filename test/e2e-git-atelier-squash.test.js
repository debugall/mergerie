'use strict';
/* GIT → « DÉPÔT LOCAL » → HISTORIQUE : SQUASHER PLUSIEURS COMMITS.
 *
 * Sur un vrai dépôt cloné d'un origin, dans un vrai navigateur ; la vérité se lit SUR LE DISQUE.
 *   - à l'écran : cocher deux commits, « Squasher… », le message proposé (les deux bout à bout), le retoucher,
 *     squasher ; un commit poussé a sa case éteinte ; le toast rétablit ;
 *   - des commits non voisins : réunis à la place du plus ancien, celui qui les séparait rejoué après, le contenu final
 *     identique, l'auteur du plus ancien gardé ;
 *   - refusé sans rien toucher : un commit poussé, un seul commit, un rejeu en conflit, un message vide.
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

describe('Git → Dépôt local → Historique → Squasher', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let distant; let dir; let idRacine;
  const erreurs = [];
  const sha = {};
  const g = (...a) => git(dir, a).trim();
  const lire = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
  const ecrire = (rel, txt) => fs.writeFileSync(path.join(dir, rel), txt);
  const sujets = () => g('log', '--format=%s').split('\n');
  const commiter = (sujet, rel, txt, auteur = null) => {
    ecrire(rel, txt); g('add', rel);
    g('commit', '-q', '-m', sujet, ...(auteur ? [`--author=${auteur}`] : []));
    sha[sujet] = g('rev-parse', 'HEAD');
  };
  const squasher = (shas, message = 'réunis') => app.api('POST', '/api/git/atelier/squash', { root_id: idRacine, name: 'proj', shas, message });
  const surDisque = (cond, quoi) => attendreServeur(async () => { try { return await cond(); } catch { return false; } }, quoi, 15000);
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
    commiter('un', 'a.txt', 'a1\n', 'Lina Autre <lina@exemple.invalid>');
    commiter('deux', 'b.txt', 'b1\n');
    commiter('trois', 'c.txt', 'c1\n');
    ecrire('src/app.js', 'travail en cours\n');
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

  const historique = async () => {
    await page.locator('#atlCorps [data-atab="historique"]').click();
    await page.waitForSelector('#atlCorps [data-atab="historique"].active');
    await page.locator('#atlLogListe .atl-commit-ligne').first().waitFor();
  };
  const coche = (sujet) => page.locator('#atlLogListe .atl-commit-ligne', { hasText: sujet }).first().locator('.atl-log-coche');

  test('écran : cocher deux commits, le message proposé, squasher ; un commit poussé a sa case éteinte ; le toast rétablit', async () => {
    const depart = g('rev-parse', 'HEAD');
    await historique();
    assert.equal(await coche('init').isDisabled(), true, 'poussé : case éteinte');
    assert.match(await coche('init').getAttribute('title'), /Déjà poussé/);
    await coche('deux').click();
    await page.waitForSelector('#atlLogSel:not([hidden])');
    assert.equal(await page.locator('#atlSqOuvrir').isDisabled(), true, 'un seul commit : pas de squash');
    await coche('trois').click();
    await page.waitForFunction(() => !document.querySelector('#atlSqOuvrir').disabled);
    await page.locator('#atlSqOuvrir').click();
    await page.locator('#atlSqMessage').waitFor();
    assert.equal(await page.locator('#atlSqMessage').inputValue(), 'deux\n\ntrois', 'les messages bout à bout, du plus ancien au plus récent');
    assert.equal(await page.locator('#atlDetail .converge-note').count(), 0, 'voisins : rien n’est rejoué');
    await page.locator('#atlSqMessage').fill('deux et trois');
    await page.locator('#atlSqOk').click();
    await surDisque(() => sujets().join(',') === 'deux et trois,un,init', 'squashés');
    assert.equal(lire('b.txt'), 'b1\n');
    assert.equal(lire('c.txt'), 'c1\n');
    assert.equal(lire('src/app.js'), 'travail en cours\n', 'le travail en cours reste');
    assert.equal(g('worktree', 'list').split('\n').length, 1);
    await page.locator('#atlLogListe .atl-commit-ligne', { hasText: 'deux et trois' }).waitFor();
    await page.locator('#toasts .toast', { hasText: /réunis en/ }).locator('.toast-btn').click();
    await surDisque(() => g('rev-parse', 'HEAD') === depart, 'rétabli');
    assert.equal(lire('src/app.js'), 'travail en cours\n');
  });

  test('non voisins : réunis à la place du plus ancien, celui du milieu rejoué après ; même contenu, auteur du plus ancien', async () => {
    const arbre = g('rev-parse', 'HEAD^{tree}');
    const auteurUn = g('show', '-s', '--format=%an <%ae>', sha.un);
    const apercu = await app.api('POST', '/api/git/atelier/squash/apercu', { root_id: idRacine, name: 'proj', shas: [sha.trois, sha.un] });
    assert.equal(apercu.status, 200, JSON.stringify(apercu.body));
    assert.deepEqual(apercu.body.commits.map((c) => c.sujet), ['un', 'trois']);
    assert.equal(apercu.body.rejoues, 1);
    const r = await squasher([sha.trois, sha.un], 'un et trois');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(sujets(), ['deux', 'un et trois', 'init']);
    assert.equal(g('rev-parse', 'HEAD^{tree}'), arbre, 'le contenu final ne change pas');
    assert.equal(auteurUn, 'Lina Autre <lina@exemple.invalid>');
    assert.equal(g('show', '-s', '--format=%an <%ae>', 'HEAD^'), auteurUn, 'l’auteur du plus ancien, pas celui de « trois »');
    assert.equal(lire('src/app.js'), 'travail en cours\n');
    // Rétablir pour la suite.
    const ret = await app.api('POST', '/api/git/atelier/retablir', { root_id: idRacine, name: 'proj', id: r.body.sauvegarde.id });
    assert.equal(ret.status, 200, JSON.stringify(ret.body));
    assert.equal(g('rev-parse', 'HEAD'), sha.trois);
  });

  test('refusé sans rien toucher : un commit poussé, un seul commit, un message vide, un rejeu en conflit', async () => {
    const head = g('rev-parse', 'HEAD'); const st = g('status', '--porcelain');
    let r = await squasher([distant.mainSha, sha.un]);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /déjà poussé \(origin\/(?!HEAD)[^)]+\)/);
    rienNaBouge(head, st);
    r = await squasher([sha.un]);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /au moins deux commits/);
    r = await squasher([sha.un, sha.deux], '   ');
    assert.equal(r.status, 400);
    rienNaBouge(head, st);
    // « quatre » réécrit a.txt après « deux » ; le remonter près de « un »… passe. Mais « cinq » dépend de « quatre »
    // et « six » de « cinq » : squasher « quatre » et « six » fait passer « six » avant « cinq » → conflit.
    commiter('quatre', 'a.txt', 'a1\na2\n');
    commiter('cinq', 'a.txt', 'a1\na2\na3\n');
    commiter('six', 'a.txt', 'a1\na2\na3\na4\n');
    const head2 = g('rev-parse', 'HEAD'); const st2 = g('status', '--porcelain');
    r = await squasher([sha.quatre, sha.six]);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, new RegExp(`Le rejeu de ${sha.six.slice(0, 7)} tombe en conflit`));
    rienNaBouge(head2, st2);
  });

  test('aucune erreur JavaScript', () => {
    assert.deepEqual(erreurs, []);
  });
});
