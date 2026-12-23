'use strict';
/* GIT → « DÉPÔT LOCAL » → HISTORIQUE : SQUASHER PLUSIEURS COMMITS.
 *
 * Sur un vrai dépôt cloné d'un origin, dans un vrai navigateur ; la vérité se lit SUR LE DISQUE.
 *   - à l'écran : cocher deux commits, « Squasher… », le message proposé (les deux bout à bout), le retoucher,
 *     squasher ; le premier commit a sa case éteinte ; le toast rétablit ;
 *   - des commits non voisins : réunis à la place du plus ancien, celui qui les séparait rejoué après, le contenu final
 *     identique, l'auteur du plus ancien gardé ;
 *   - refusé sans rien toucher : un commit poussé sans l'accord de l'écran, un seul commit, un rejeu en conflit, un
 *     message vide ;
 *   - DÉJÀ POUSSÉS : l'écran avertit, propose le push forcé, confirme, et le distant suit ; une lease périmée (le distant
 *     a bougé) laisse le squash local et dit l'échec ; la branche par défaut du distant n'est jamais forcée ; une
 *     branche divergée se pousse en forçant depuis « Pousser ».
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

  test('écran : cocher deux commits, le message proposé, squasher ; le premier commit a sa case éteinte ; le toast rétablit', async () => {
    const depart = g('rev-parse', 'HEAD');
    await historique();
    assert.equal(await coche('init').isDisabled(), true, 'premier commit : case éteinte');
    assert.match(await coche('init').getAttribute('title'), /premier commit/);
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

  const distantSha = (branche) => git(distant.bare, ['rev-parse', `refs/heads/${branche}`]).trim();
  const recharger = async () => {
    await page.reload();
    await page.locator('#tab-git .subnav [data-gsub="local"]').click().catch(() => {});
    await historique();
  };

  test('déjà poussés, à l’écran : avertissement, push forcé proposé, confirmation ; le distant suit', async () => {
    g('checkout', '-q', '-b', 'feat');
    commiter('p1', 'p.txt', 'p1\n');
    commiter('p2', 'p.txt', 'p1\np2\n');
    g('push', '-q', '-u', 'origin', 'feat');
    const head = g('rev-parse', 'HEAD'); const st = g('status', '--porcelain');
    const sans = await squasher([sha.p1, sha.p2]);
    assert.equal(sans.status, 409, 'sans l’accord de l’écran : refusé');
    assert.match(sans.body.error, /déjà poussé \(origin\/feat\)/);
    rienNaBouge(head, st);

    await recharger();
    assert.equal(await coche('p1').isDisabled(), false, 'un commit poussé se coche');
    assert.match(await coche('p1').getAttribute('title'), /déjà poussé/);
    await coche('p1').click();
    await coche('p2').click();
    await page.waitForFunction(() => !document.querySelector('#atlSqOuvrir').disabled);
    await page.locator('#atlSqOuvrir').click();
    await page.locator('#atlDetail .atl-sq-pousses').waitFor();
    assert.match(await page.locator('#atlDetail .atl-sq-pousses').textContent(), /2 de ces commits sont déjà poussés \(origin\/feat\)/);
    assert.equal(await page.locator('#atlSqForcer').isChecked(), true, 'push forcé proposé, coché');
    await page.locator('#atlSqOk').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    assert.match(await page.locator('#confirmText').textContent(), /poussée en forçant sur origin\/feat/);
    await page.locator('#confirmOk').click();
    await surDisque(() => sujets()[0] === 'p1' && distantSha('feat') === g('rev-parse', 'HEAD'), 'squashé et poussé en forçant');
    assert.deepEqual(sujets().slice(0, 2), ['p1', 'six'], 'p1 + p2 réunis (message proposé : les deux)');
    assert.equal(lire('p.txt'), 'p1\np2\n');
    assert.equal(lire('src/app.js'), 'travail en cours\n');
  });

  test('lease périmée : le distant a bougé, le squash reste local et l’échec est dit ; « Pousser » force ensuite', async () => {
    commiter('q1', 'q.txt', 'q1\n');
    commiter('q2', 'q.txt', 'q1\nq2\n');
    g('push', '-q', 'origin', 'feat');
    // Quelqu'un d'autre pousse sur feat ; on n'a pas actualisé.
    const autre = fs.mkdtempSync(path.join(app.dataDir, 'autre-'));
    git(autre, ['clone', '-q', '-b', 'feat', distant.bare, 'c']);
    const c = path.join(autre, 'c');
    poserIdentiteGit(c);
    fs.writeFileSync(path.join(c, 'z.txt'), 'z\n');
    git(c, ['add', 'z.txt']); git(c, ['commit', '-q', '-m', 'z']); git(c, ['push', '-q', 'origin', 'feat']);
    const leur = git(c, ['rev-parse', 'HEAD']).trim();
    const r = await squasher([sha.q1, sha.q2], 'q');
    assert.equal(r.status, 409, 'sans pousses: true : refusé');
    const f = await app.api('POST', '/api/git/atelier/squash', { root_id: idRacine, name: 'proj', shas: [sha.q1, sha.q2], message: 'q', pousses: true, forcer: true });
    assert.equal(f.status, 200, JSON.stringify(f.body));
    assert.equal(f.body.push.ok, false);
    assert.match(f.body.push.erreur, /refusé/);
    assert.equal(sujets()[0], 'q', 'le squash est fait en local');
    assert.equal(distantSha('feat'), leur, 'le distant garde le commit de l’autre');
    // Un push forcé non confirmé (sans cible ni commit attendu) ou confirmé sur un autre commit : refusé.
    const pousserForce = (extra) => app.api('POST', '/api/git/atelier/pousser', { root_id: idRacine, name: 'proj', forcer: true, ...extra });
    let p = await pousserForce({});
    assert.equal(p.status, 409, JSON.stringify(p.body));
    assert.match(p.body.error, /a changé depuis ta confirmation/);
    const suivi = g('rev-parse', 'origin/feat');
    p = await pousserForce({ cible: 'origin/feat', lease: 'f'.repeat(40) });
    assert.equal(p.status, 409);
    // Confirmé sur le suivi périmé : la lease (ce commit) ne correspond plus au distant, git refuse.
    p = await pousserForce({ cible: 'origin/feat', lease: suivi });
    assert.equal(p.status, 409, JSON.stringify(p.body));
    assert.match(p.body.error, /push forcé sur origin\/feat a été refusé/);
    assert.equal(distantSha('feat'), leur);
    // Actualisé : le distant a « z », que la branche n'a pas. Un squash suivi d'un push forcé l'effacerait : refusé avant tout.
    g('fetch', '-q', 'origin');
    const head = g('rev-parse', 'HEAD'); const st = g('status', '--porcelain');
    const p1 = g('rev-parse', 'HEAD^');   // « p1 » réécrit par le squash précédent, poussé en forçant
    const ap = await app.api('POST', '/api/git/atelier/squash/apercu', { root_id: idRacine, name: 'proj', shas: [p1, f.body.sha] });
    assert.equal(ap.status, 200, JSON.stringify(ap.body));
    assert.equal(ap.body.forcer.retard, true);
    const enRetard = await app.api('POST', '/api/git/atelier/squash', { root_id: idRacine, name: 'proj', shas: [p1, f.body.sha], message: 'x', pousses: true, forcer: true });
    assert.equal(enRetard.status, 409, JSON.stringify(enRetard.body));
    assert.match(enRetard.body.error, /a des commits que ta branche n’a pas/);
    rienNaBouge(head, st);
    // L'écran propose le push forcé sur la branche divergée, en nommant le commit remplacé, et il passe.
    await recharger();
    await page.locator('#atlPousser').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    assert.match(await page.locator('#confirmTitle').textContent(), /Pousser en forçant sur origin\/feat/);
    assert.match(await page.locator('#confirmText').textContent(), new RegExp(`aujourd’hui sur ${leur.slice(0, 7)}`));
    await page.locator('#confirmOk').click();
    await surDisque(() => distantSha('feat') === g('rev-parse', 'HEAD'), 'poussé en forçant');
  });

  test('la branche par défaut du distant n’est jamais forcée : squash de ses commits poussés refusé, push forcé refusé', async () => {
    g('checkout', '-q', 'main');
    g('push', '-q', 'origin', 'main');
    const head = g('rev-parse', 'HEAD'); const st = g('status', '--porcelain');
    const r = await app.api('POST', '/api/git/atelier/squash', { root_id: idRacine, name: 'proj', shas: [sha.un, sha.deux], message: 'x', pousses: true, forcer: true });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /branche par défaut du distant/);
    rienNaBouge(head, st);
    const pousserMain = () => app.api('POST', '/api/git/atelier/pousser', { root_id: idRacine, name: 'proj', forcer: true, cible: 'origin/main', lease: g('rev-parse', 'origin/main') });
    let p = await pousserMain();
    assert.equal(p.status, 409);
    assert.match(p.body.error, /branche par défaut/);
    // Sans `origin/HEAD` en local, on le demande au distant : toujours refusé.
    g('symbolic-ref', '-d', 'refs/remotes/origin/HEAD');
    p = await pousserMain();
    assert.equal(p.status, 409);
    assert.match(p.body.error, /branche par défaut du distant/);
    // `origin/HEAD` local PÉRIMÉ (il désigne une autre branche) : c'est le distant qui fait foi, toujours refusé.
    g('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feat');
    p = await pousserMain();
    assert.equal(p.status, 409);
    assert.match(p.body.error, /branche par défaut du distant/);
  });

  test('aucune erreur JavaScript', () => {
    assert.deepEqual(erreurs, []);
  });
});
