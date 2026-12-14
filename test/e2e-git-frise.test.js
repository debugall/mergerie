'use strict';
/* Git → Explorateur : la CHRONOLOGIE au-dessus du tableau des branches.
 *
 * Ce qui se prouve ici, dans un vrai navigateur et contre un vrai dépôt :
 *   - le serveur date chaque branche — début au premier commit PROPRE (date d'auteur, celle
 *     qu'un rebase ne réécrit pas), fin au merge de sa merge request ;
 *   - la branche par défaut en tête, les autres par dernier commit, le plus récent d'abord ;
 *   - la période (1 / 3 / 6 / 12 mois) fait entrer et sortir les branches, et se retient ;
 *   - le champ de recherche filtre la frise comme le tableau ;
 *   - une branche qui VIT et se merge régulièrement (`develop` → `main`) garde son vrai début ;
 *   - un clic sur une barre ou un tag ouvre une popup : voir la ligne du tableau, supprimer — par
 *     l'aperçu du serveur et le job des Actions, jamais pour une ref protégée ;
 *   - « Récupérer les modifications d'une branche » : vérifier sans rien toucher, récupérer si
 *     c'est propre (merge poussé), Git → Merge pré-rempli s'il y a des conflits ;
 *   - au-delà de quinze branches, « + N autres branches ».
 *
 * Un seul `startApp()`, un seul navigateur ; les tests s'enchaînent dans l'ordre. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, makeRemoteRepo, git, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const JOUR = 86400000;
const ilYa = (j) => new Date(Date.now() - j * JOUR).toISOString();

/* Un commit DATÉ : c'est la date d'AUTEUR que la frise retient comme début de branche. Celle de
   commit est posée à aujourd'hui, comme après un rebase : la frise ne doit pas la prendre. */
function commitDate(work, branche, fichier, jours, { continuer = false } = {}) {
  const env = { ...process.env, GIT_AUTHOR_DATE: ilYa(jours), GIT_COMMITTER_DATE: ilYa(0), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const g = (args) => execFileSync('git', args, { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(continuer ? ['checkout', branche] : ['checkout', '-B', branche, 'main']);
  fs.writeFileSync(path.join(work, fichier), `${branche} ${jours}\n`);
  g(['add', '-A']);
  g(['commit', '-m', `travail sur ${branche}`]);
  g(['push', '-f', 'origin', branche]);
  const sha = g(['rev-parse', 'HEAD']).trim();
  g(['checkout', 'main']);
  return sha;
}

describe('Git · Explorateur : la chronologie des branches', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let idDepot; let depot; let shas;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    await app.configure();
    depot = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'frise-')), { branch: 'feat/recente' });
    const shaRecente = commitDate(depot.work, 'feat/recente', 'recente.txt', 10);
    const shaAncienne = commitDate(depot.work, 'feat/ancienne', 'ancienne.txt', 260);
    const shaMergee = commitDate(depot.work, 'feat/mergee', 'mergee.txt', 45);
    /* Deux branches VRAIMENT mergées dans main (commit de merge) : leurs commits sont dans main,
       `main..branche` est vide — le début se retrouve derrière le commit de merge. L'une a une
       MR ouverte bien après son premier commit, l'autre n'en a pas. */
    const shaFusionnee = commitDate(depot.work, 'feat/fusionnee', 'fusionnee.txt', 70);
    const shaSansMr = commitDate(depot.work, 'feat/sans-mr', 'sans-mr.txt', 90);
    /* `develop` VIT : née il y a 150 jours, mergée dans main il y a 120 puis 40 jours, et commitée
       encore depuis. Son début ne doit pas reculer au dernier merge. */
    commitDate(depot.work, 'develop', 'develop.txt', 150);
    git(depot.work, ['merge', '--no-ff', 'develop', '-m', 'Merge develop (1)']);
    commitDate(depot.work, 'develop', 'develop.txt', 60, { continuer: true });
    git(depot.work, ['merge', '--no-ff', 'develop', '-m', 'Merge develop (2)']);
    const shaDevelop = commitDate(depot.work, 'develop', 'develop.txt', 5, { continuer: true });
    git(depot.work, ['merge', '--no-ff', 'feat/fusionnee', '-m', 'Merge feat/fusionnee']);
    git(depot.work, ['merge', '--no-ff', 'feat/sans-mr', '-m', 'Merge feat/sans-mr']);
    // main touche le fichier de feat/recente : la récupérer y fera un conflit.
    fs.writeFileSync(path.join(depot.work, 'recente.txt'), 'main a sa version\n');
    git(depot.work, ['add', '-A']);
    git(depot.work, ['commit', '-m', 'main touche recente.txt']);
    git(depot.work, ['push', 'origin', 'main']);
    const shaMain = git(depot.work, ['rev-parse', 'HEAD']).trim();
    shas = { recente: shaRecente, fusionnee: shaFusionnee, main: shaMain };
    const br = (name, sha, jours, extra = {}) => ({
      name, default: false, protected: false, merged: false,
      commit: { id: sha, committed_date: ilYa(jours), author_name: 'Alice' }, ...extra,
    });
    app.state.branches['grp/frise'] = [
      br('main', shaMain, 1, { default: true, protected: true }),
      br('feat/ancienne', shaAncienne, 200),
      br('feat/mergee', shaMergee, 20),
      br('feat/fusionnee', shaFusionnee, 25),
      br('feat/sans-mr', shaSansMr, 60),
      br('feat/recente', shaRecente, 2),
      br('develop', shaDevelop, 5, { protected: true }),
    ];
    app.state.protectedBranches['grp/frise'] = ['main', 'develop'];
    app.state.mrs['grp/frise'] = [{
      iid: 7, state: 'merged', source_branch: 'feat/mergee', target_branch: 'main', title: 'Mergée',
      web_url: 'http://forge/grp/frise/-/merge_requests/7', created_at: ilYa(40), merged_at: ilYa(18), updated_at: ilYa(18),
    }, {
      iid: 8, state: 'merged', source_branch: 'feat/fusionnee', target_branch: 'main', title: 'Fusionnée',
      web_url: 'http://forge/grp/frise/-/merge_requests/8', created_at: ilYa(21), merged_at: ilYa(20), updated_at: ilYa(20),
    }, {
      iid: 9, state: 'merged', source_branch: 'develop', target_branch: 'main', title: 'Release 1',
      web_url: 'http://forge/grp/frise/-/merge_requests/9', created_at: ilYa(121), merged_at: ilYa(120), updated_at: ilYa(120),
    }, {
      iid: 10, state: 'merged', source_branch: 'develop', target_branch: 'main', title: 'Release 2',
      web_url: 'http://forge/grp/frise/-/merge_requests/10', created_at: ilYa(41), merged_at: ilYa(40), updated_at: ilYa(40),
    }];
    /* 25 jours, pas 30 : « 1 mois » recule d'un mois CALENDAIRE — 28 à 31 jours selon le mois précédent. Un tag
       daté de 30 jours sortait de la fenêtre un 2 décembre (novembre a 30 jours), et le test d'après restait sur
       « 1 mois », sans les tags que les suivants cliquent. */
    app.state.tags['grp/frise'] = [{ name: 'v1.0.0', target: depot.mainSha, message: '',
      commit: { id: depot.mainSha, committed_date: ilYa(25), author_name: 'Alice' } },
    // Un tag PROTÉGÉ : la liste du tableau ne le sait pas, l'aperçu du serveur si.
    { name: 'v0.9.0', target: depot.mainSha, message: '',
      commit: { id: depot.mainSha, committed_date: ilYa(50), author_name: 'Alice' } }];
    app.state.protectedTags['grp/frise'] = ['v0.9.0'];
    git(depot.work, ['tag', 'v1.0.0']);
    git(depot.work, ['push', 'origin', '--tags']);
    idDepot = (await app.api('POST', '/api/repos', { url: depot.url, project: 'grp/frise' })).body.id;

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(app.base);
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#tab-git .subnav [data-gsub="explore"]').click();
    await page.waitForSelector('#gitExploreRepoBox .git-multi-pick');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  const lignes = () => page.$$eval('.git-frise-ligne[data-frise-branche]', (ls) => ls.filter((l) => !l.hidden).map((l) => l.dataset.friseBranche));

  test('le serveur date chaque branche : premier commit propre, merge de sa merge request', async () => {
    const d = (await app.api('GET', `/api/git/branches?repo_id=${idDepot}`)).body;
    const par = Object.fromEntries(d.branches.map((b) => [b.name, b]));
    const ecart = (iso, jours) => Math.abs(Date.parse(iso) - (Date.now() - jours * JOUR)) / JOUR;
    assert.ok(ecart(par['feat/recente'].started_at, 10) < 1, `début = premier commit propre (${par['feat/recente'].started_at})`);
    assert.ok(ecart(par['feat/ancienne'].started_at, 260) < 1, 'date d’auteur, pas celle de commit (réécrite par un rebase)');
    assert.equal(par['feat/recente'].merged_at, null);
    assert.ok(ecart(par['feat/mergee'].started_at, 45) < 1, 'MR mergée : début = premier commit, plus ancien que la MR');
    assert.ok(ecart(par['feat/mergee'].merged_at, 18) < 1, 'fin = merge de la MR');
    assert.ok(ecart(par['feat/fusionnee'].started_at, 70) < 1, `vrai merge : le début se retrouve derrière le commit de merge, pas à l'ouverture de la MR (${par['feat/fusionnee'].started_at})`);
    assert.ok(ecart(par['feat/fusionnee'].merged_at, 20) < 1);
    assert.equal(par['feat/sans-mr'].merged_into, 'main');
    assert.ok(ecart(par['feat/sans-mr'].started_at, 90) < 1, `mergée sans MR : même chose (${par['feat/sans-mr'].started_at})`);
    assert.equal(par.main.started_at, null);
    assert.ok(ecart(par.develop.started_at, 150) < 1, `develop mergée deux fois : son début reste sa naissance (${par.develop.started_at})`);
    assert.ok(ecart(par.develop.merged_at, 40) < 1, 'son DERNIER merge');
  });

  test('6 mois par défaut : branche par défaut en tête, puis par dernier commit ; le tag est posé', async () => {
    await page.evaluate(() => { $$('#gitExploreRepoBox .git-multi-pick').forEach((c) => { c.checked = true; }); });
    await page.locator('#gitExploreGo').click();
    await page.waitForSelector('.git-frise-grille', { state: 'attached' });
    await page.evaluate(() => { document.querySelector('.git-ex-project').open = true; });
    assert.equal(await page.locator('[data-frise-mois].is-actif').getAttribute('data-frise-mois'), '6');
    assert.deepEqual(await lignes(), ['main', 'feat/recente', 'develop', 'feat/mergee', 'feat/fusionnee', 'feat/sans-mr'], 'l’ancienne (200 j) sort de la fenêtre');
    assert.match(await page.locator('[data-frise-tag="v1.0.0"]').getAttribute('title'), /v1\.0\.0/);
    assert.equal(await page.locator('.git-frise-repere').count(), 2, 'un repère vertical par tag');
    /* develop vit encore après son dernier merge : active, une encoche au merge, et sa barre part
       de sa naissance (150 j sur ~182) — pas du merge. */
    const dev = page.locator('[data-frise-branche="develop"]');
    assert.ok(await dev.evaluate((l) => l.classList.contains('is-active')), 'commitée après son merge : active, pas « mergée »');
    assert.match(await dev.locator('.git-frise-encoche').getAttribute('title'), /main/);
    const [barre, piste] = await Promise.all([dev.locator('.git-frise-barre'), dev.locator('.git-frise-piste')].map((l) => l.evaluate((e) => e.getBoundingClientRect().width)));
    assert.ok(barre > piste * 0.7, `de sa naissance à son dernier commit (${barre} / ${piste})`);
    assert.ok(await page.locator('[data-frise-branche="feat/mergee"]').evaluate((l) => l.classList.contains('is-mergee')));
    assert.match(await page.locator('[data-frise-branche="feat/mergee"] .git-frise-fin').textContent(), /main !7/);
    assert.match(await page.locator('[data-frise-branche="feat/recente"] .git-frise-barre').getAttribute('title'), /feat\/recente/);
  });

  test('la période fait entrer et sortir les branches, et se retient', async () => {
    await page.locator('[data-frise-mois="12"]').click();
    await page.waitForFunction(() => document.querySelector('.git-frise').dataset.mois === '12');
    assert.deepEqual(await lignes(), ['main', 'feat/recente', 'develop', 'feat/mergee', 'feat/fusionnee', 'feat/sans-mr', 'feat/ancienne']);
    /* La barre d'une branche mergée part de son premier commit (70 j), pas de son merge (20 j). */
    const largeur = await page.locator('[data-frise-branche="feat/fusionnee"] .git-frise-barre').evaluate((b) => b.getBoundingClientRect().width);
    const piste = await page.locator('[data-frise-branche="feat/fusionnee"] .git-frise-piste').evaluate((p) => p.getBoundingClientRect().width);
    assert.ok(largeur > piste * 0.1, `50 jours sur 12 mois ≈ 14 % de la piste (${largeur} / ${piste})`);
    assert.ok(await page.locator('[data-frise-branche="feat/ancienne"]').evaluate((l) => l.classList.contains('is-inactive')), 'sans commit depuis 200 j');

    await page.locator('[data-frise-mois="1"]').click();
    await page.waitForFunction(() => document.querySelector('.git-frise').dataset.mois === '1');
    assert.deepEqual(await lignes(), ['main', 'feat/recente', 'develop', 'feat/mergee', 'feat/fusionnee'], 'mergées il y a 18 et 20 j : encore dans le mois');
    assert.equal(await page.locator('.git-frise-repere').count(), 1, 'v1.0.0 (25 j) dans le mois, quel que soit le mois');

    // Une nouvelle analyse rouvre sur la période choisie.
    await page.locator('[data-frise-mois="3"]').click();
    await page.locator('#gitExploreGo').click();
    await page.waitForFunction(() => { const f = document.querySelector('.git-frise'); return f && f.dataset.mois && document.querySelector('.git-ex-proj-body .git-explorer'); });
    assert.equal(await page.locator('.git-frise').getAttribute('data-mois'), '3');
  });

  test('le champ de recherche filtre la frise comme le tableau', async () => {
    await page.evaluate(() => { document.querySelector('.git-ex-project').open = true; });
    await page.locator('.git-ex-filter').fill('recente');
    await page.waitForFunction(() => document.querySelectorAll('.git-frise-ligne[data-frise-branche]:not([hidden])').length === 2);
    assert.deepEqual(await lignes(), ['main', 'feat/recente'], 'la branche par défaut reste comme axe');
    await page.locator('.git-ex-filter').fill('introuvable');
    await page.waitForFunction(() => !document.querySelector('.git-frise-vide').hidden);
    await page.locator('.git-ex-filter').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.git-frise-ligne[data-frise-branche]:not([hidden])').length === 6);
  });

  test('une barre ouvre sa popup : « Voir dans le tableau » mène à la ligne', async () => {
    await page.locator('[data-frise-branche="feat/fusionnee"] .git-frise-barre').click();
    const pop = page.locator('.git-frise-pop');
    await pop.waitFor();
    assert.match(await pop.textContent(), /feat\/fusionnee/);
    assert.equal(await pop.locator('[data-frise-suppr="branch"]').count(), 1, 'non protégée : supprimable');
    await pop.locator('[data-frise-voir]').click();
    await page.waitForSelector('.git-explorer tr[data-branche="feat/fusionnee"].git-ex-surligne');
    assert.equal(await page.locator('.git-frise-pop').count(), 0, 'la popup se ferme');
  });

  test('une branche protégée : la popup le dit, sans bouton de suppression ; Échap la ferme', async () => {
    await page.locator('[data-frise-branche="develop"] .git-frise-barre').click();
    const pop = page.locator('.git-frise-pop');
    await pop.waitFor();
    assert.equal(await pop.locator('[data-frise-suppr]').count(), 0);
    assert.equal(await pop.locator('.git-frise-pop-protege').count(), 1);
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
  });

  test('supprimer une branche depuis la frise : confirmation, job des Actions, la ref quitte l’écran', async () => {
    await page.locator('[data-frise-branche="feat/mergee"] .git-frise-barre').click();
    await page.locator('.git-frise-pop [data-frise-suppr="branch"]').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    assert.match(await page.locator('#confirmText').textContent(), /feat\/mergee/);
    assert.match(await page.locator('#confirmDetail').textContent(), /Historique|History/, 'restaurable');
    await page.locator('#confirmOk').click();
    await page.waitForFunction(() => !document.querySelector('[data-frise-branche="feat/mergee"]') && !document.querySelector('.git-explorer tr[data-branche="feat/mergee"]'));
    await waitForJobs(app.api);
    assert.ok(!app.state.branches['grp/frise'].some((b) => b.name === 'feat/mergee'), 'supprimée sur la forge');
    const op = (await app.api('GET', '/api/git/ops')).body.find((o) => o.action === 'delete_branch' && o.ref_name === 'feat/mergee');
    assert.equal(op && op.status, 'done');
    assert.ok(op.restorable, 'notée dans Historique, restaurable');
  });

  test('un tag protégé : l’aperçu du serveur refuse, rien n’est demandé', async () => {
    await page.locator('[data-frise-tag="v0.9.0"]').click();
    await page.locator('.git-frise-pop [data-frise-suppr="tag"]').click();
    await page.waitForSelector('.toast.err');
    assert.match(await page.locator('.toast.err .toast-msg').last().textContent(), /impossible/i);
    assert.equal(await page.locator('#confirmModal').isVisible(), false);
    assert.ok(app.state.tags['grp/frise'].some((t) => t.name === 'v0.9.0'));
    await page.keyboard.press('Escape');
  });

  test('supprimer un tag depuis la frise', async () => {
    await page.locator('[data-frise-tag="v1.0.0"]').click();
    await page.locator('.git-frise-pop [data-frise-suppr="tag"]').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    assert.match(await page.locator('#confirmText').textContent(), /v1\.0\.0/);
    await page.locator('#confirmOk').click();
    await page.waitForFunction(() => !document.querySelector('[data-frise-tag="v1.0.0"]') && !document.querySelector('.git-tags tr[data-tag="v1.0.0"]'));
    await waitForJobs(app.api);
    assert.ok(!app.state.tags['grp/frise'].some((t) => t.name === 'v1.0.0'), 'supprimé sur la forge');
  });

  test('récupérer main dans une branche : vérifier sans rien toucher, puis récupérer si c’est propre', async () => {
    const avant = git(depot.bare, ['rev-parse', 'feat/fusionnee']).trim();
    await page.locator('[data-frise-branche="feat/fusionnee"] .git-frise-barre').click();
    const pop = page.locator('.git-frise-pop');
    await pop.locator('[data-frise-recup-ouvrir]').click();
    assert.equal(await pop.locator('.git-frise-src').inputValue(), 'main', 'proposée d’office : son origine');
    /* Choisie à la souris dans la liste : la liste se ferme au `mousedown`, le `mouseup` tombe sur ce qu'elle
       couvrait, et le `click` part de hors de la popup. Ce n'est pas un clic ailleurs : la popup reste. */
    await pop.locator('[data-combo="git-frise-src"]').click();
    const opt = pop.locator('.combo-opt[data-v="main"]');
    await opt.waitFor();
    const b = await opt.boundingBox();
    const sous = await page.evaluate(({ x, y }) => {
      const o = document.querySelector('.git-frise-pop .combo-options'); o.hidden = true;
      const el = document.elementFromPoint(x, y); o.hidden = false;
      return !!(el && el.closest('.git-frise-pop'));
    }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    assert.equal(sous, false, 'le cas du bug : sous l’option, autre chose que la popup');
    await opt.click();
    await pop.locator('.combo-options').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.git-frise-pop').count(), 1, 'la popup reste ouverte');
    assert.equal(await pop.locator('.git-frise-src').inputValue(), 'main');
    await pop.locator('[data-frise-recup-verif]').click();
    await pop.locator('[data-frise-recup-go]').waitFor();
    assert.match(await pop.locator('.git-frise-recup-ok').textContent(), /main/);
    assert.equal(git(depot.bare, ['rev-parse', 'feat/fusionnee']).trim(), avant, 'vérifier ne touche à rien');

    await pop.locator('[data-frise-recup-go]').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    assert.match(await page.locator('#confirmText').textContent(), /main.*feat\/fusionnee/);
    await page.locator('#confirmOk').click();
    await pop.locator('.git-frise-recup-ok', { hasText: /[0-9a-f]{8}/ }).waitFor();
    assert.equal(await pop.locator('[data-frise-recup-go]').count(), 0);
    const apres = git(depot.bare, ['rev-parse', 'feat/fusionnee']).trim();
    assert.notEqual(apres, avant, 'poussée sur la forge');
    git(depot.bare, ['merge-base', '--is-ancestor', 'main', 'feat/fusionnee']);   // lève si main n'y est pas
    assert.equal(git(depot.bare, ['rev-parse', `${apres}^1`]).trim(), avant, 'un commit de merge, la branche en premier parent');
    await page.keyboard.press('Escape');
  });

  test('des conflits : rien n’est récupéré, Git → Merge s’ouvre pré-rempli', async () => {
    const avant = git(depot.bare, ['rev-parse', 'feat/recente']).trim();
    await page.locator('[data-frise-branche="feat/recente"] .git-frise-barre').click();
    const pop = page.locator('.git-frise-pop');
    await pop.locator('[data-frise-recup-ouvrir]').click();
    await pop.locator('[data-frise-recup-verif]').click();
    await pop.locator('.git-frise-recup-ko').waitFor();
    assert.match(await pop.locator('.git-frise-recup-fichiers').textContent(), /recente\.txt/);
    assert.equal(await pop.locator('[data-frise-recup-go]').count(), 0, 'pas de « Récupérer » en cas de conflit');
    assert.equal(git(depot.bare, ['rev-parse', 'feat/recente']).trim(), avant);

    await pop.locator('[data-frise-recup-merge]').click();
    await page.locator('#gsub-merge.active').waitFor();
    await page.waitForFunction(() => document.querySelector('#gsub-merge .merge-target') && document.querySelector('#gsub-merge .merge-target').value === 'feat/recente');
    assert.equal(await page.locator('#gsub-merge .merge-source').inputValue(), 'main');
    assert.equal(await page.locator('#gsub-merge .merge-repo').inputValue(), String(idDepot));
    await page.locator('#tab-git .subnav [data-gsub="explore"]').click();
  });

  test('l’API : déjà à jour, et une branche ne se récupère pas elle-même', async () => {
    const r = await app.api('POST', '/api/git/catch-up/check', { repo_id: idDepot, source: 'feat/sans-mr', target: 'main' });
    assert.deepEqual(r.body, { etat: 'a_jour', commits: 0, conflits: [] });
    const meme = await app.api('POST', '/api/git/catch-up/check', { repo_id: idDepot, source: 'main', target: 'main' });
    assert.ok(meme.status >= 400);
  });

  test('au-delà de quinze branches : « + N autres branches », qui déplie le reste', async () => {
    const etat = await page.evaluate(() => {
      const box = document.createElement('div');
      box.innerHTML = '<div class="git-frise"></div>';
      document.body.appendChild(box);
      const ilYa = (j) => new Date(Date.now() - j * 86400000).toISOString();
      const branches = [{ name: 'main', default: true, committed_date: ilYa(0) }];
      for (let i = 1; i <= 20; i += 1) branches.push({ name: `b${i}`, committed_date: ilYa(i), started_at: ilYa(i + 5) });
      gitFriseMonter({ branches, tags: [] }, box);
      const vues = () => [...box.querySelectorAll('.git-frise-ligne[data-frise-branche]')].filter((l) => !l.hidden).length;
      const avant = { vues: vues(), plus: box.querySelector('.git-frise-plus').textContent, cache: box.querySelector('.git-frise-plus').hidden };
      box.querySelector('.git-frise-plus').click();
      const apres = { vues: vues(), cache: box.querySelector('.git-frise-plus').hidden };
      box.remove();
      return { avant, apres };
    });
    assert.equal(etat.avant.vues, 16, 'la branche par défaut + quinze');
    assert.match(etat.avant.plus, /5/);
    assert.equal(etat.avant.cache, false);
    assert.deepEqual(etat.apres, { vues: 21, cache: true });
  });

  test('un nom de branche long passe à la ligne, entier, et les repères des tags suivent', async () => {
    const etat = await page.evaluate(() => {
      const box = document.createElement('div');
      box.style.width = '1200px';
      box.innerHTML = '<div class="git-frise"></div>';
      document.body.appendChild(box);
      const ilYa = (j) => new Date(Date.now() - j * 86400000).toISOString();
      const long = 'hotfix/COMPTA-2210-correction-arrondi-echeances-trimestrielles';
      gitFriseMonter({
        branches: [{ name: 'main', default: true, committed_date: ilYa(0) }, { name: long, committed_date: ilYa(2), started_at: ilYa(9) }],
        tags: [{ name: 'v9.9.9', committed_date: ilYa(3) }],
      }, box);
      const nom = box.querySelector(`[data-frise-branche="${long}"] .git-frise-nom`);
      const ligne = nom.closest('.git-frise-ligne');
      const repere = box.querySelector('.git-frise-repere').getBoundingClientRect();
      const defaut = box.querySelector('.git-frise-ligne.is-defaut').getBoundingClientRect();
      const r = {
        texte: nom.textContent, haut: ligne.getBoundingClientRect().height,
        deborde: nom.scrollWidth > nom.clientWidth,
        repereSousDefaut: repere.top >= defaut.bottom - 0.5, repereJusquEnBas: repere.bottom >= ligne.getBoundingClientRect().bottom - 0.5,
      };
      box.remove();
      return r;
    });
    assert.equal(etat.texte, 'hotfix/COMPTA-2210-correction-arrondi-echeances-trimestrielles', 'le nom entier, sans points de suspension');
    assert.ok(etat.haut > 30, `sur plusieurs lignes (${etat.haut} px)`);
    assert.equal(etat.deborde, false);
    assert.ok(etat.repereSousDefaut && etat.repereJusquEnBas, 'le repère couvre les branches, pas la ligne des tags');
  });

  /* CHAQUE TAG SUR LA BRANCHE OÙ IL A ÉTÉ POSÉ. Tous allaient sur la ligne de la branche par défaut — qui contient
     aussi les commits des branches mergées. Un tag sur la pointe de main reste sur main ; un tag sur une branche
     jamais mergée va sur elle ; un tag sur une branche mergée dans main par un commit de merge va sur ELLE, pas
     sur main (son commit n'est pas sur la ligne de premier parent de main). */
  test('chaque tag sur la ligne de la branche où il a été posé', async () => {
    const tag = (name, sha, jours) => ({ name, target: sha, message: '', commit: { id: sha, committed_date: ilYa(jours), author_name: 'Alice' } });
    app.state.tags['grp/frise'] = [tag('v-main', shas.main, 1), tag('v-recente', shas.recente, 10), tag('v-fusionnee', shas.fusionnee, 70)];
    const d = (await app.api('GET', `/api/git/branches?repo_id=${idDepot}`)).body;
    assert.deepEqual(Object.fromEntries(d.tags.map((t) => [t.name, t.branche])),
      { 'v-main': 'main', 'v-recente': 'feat/recente', 'v-fusionnee': 'feat/fusionnee' });
    assert.ok(d.tags.find((t) => t.name === 'v-fusionnee').branches.includes('main'), 'main contient pourtant son commit');

    await page.locator('#gitExploreGo').click();
    // La frise d'avant peut encore être là : on attend celle qui porte les nouveaux tags, puis la période de 6 mois.
    await page.locator('[data-frise-tag="v-main"]').waitFor({ state: 'attached' });
    await page.evaluate(() => document.querySelector('[data-frise-mois="6"]').click());
    for (const [branche, nom] of [['main', 'v-main'], ['feat/recente', 'v-recente'], ['feat/fusionnee', 'v-fusionnee']]) {
      await page.locator(`.git-frise-ligne[data-frise-branche="${branche}"] [data-frise-tag="${nom}"]`).waitFor({ state: 'attached' });
    }
    assert.equal(await page.locator('.git-frise-ligne[data-frise-branche="main"] .git-frise-tag').count(), 1, 'main ne porte que le sien');
    assert.equal(await page.locator('.git-frise-ligne[data-frise-branche="feat/recente"].a-tags').count(), 1, 'la ligne s’élargit pour le nom');
  });

  /* Trois tags posés le même jour : leurs losanges s'écartent, leurs noms se rangent sur deux étages sans se
     couvrir, le troisième passe au survol (mesuré en pixels, pas en pourcentage de la période). */
  test('des tags très proches ne se superposent pas : losanges écartés, noms sur deux étages, le reste au survol', async () => {
    const tag = (name, heures) => ({ name, target: shas.main, message: '', commit: { id: shas.main, committed_date: new Date(Date.now() - heures * 3600 * 1000).toISOString(), author_name: 'Alice' } });
    app.state.tags['grp/frise'] = [tag('v2.0.0', 20), tag('v2.0.0-rc.2', 22), tag('v2.0.0-rc.1', 24)];
    await page.locator('#gitExploreGo').click();
    await page.locator('[data-frise-tag="v2.0.0-rc.1"]').waitFor({ state: 'attached' });
    const mesure = () => page.$$eval('.git-frise-ligne[data-frise-branche="main"] .git-frise-tag', (els) => els.map((el) => {
      const n = el.querySelector('.git-frise-tag-nom');
      const r = n.getBoundingClientRect();
      return { nom: el.dataset.friseTag, x: el.getBoundingClientRect().left, g: r.left, d: r.right, haut: r.top, vu: getComputedStyle(n).display !== 'none' };
    }));
    // Le rangement suit le rendu : on attend qu'il soit posé (un losange en pixels), puis on le lit.
    await page.waitForFunction(() => /px$/.test(document.querySelector('[data-frise-tag="v2.0.0"]').style.left));
    const tags = await mesure();
    const xs = tags.map((t) => t.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 1) assert.ok(xs[i] - xs[i - 1] >= 12, `losanges écartés : ${xs.join(', ')}`);
    const vus = tags.filter((t) => t.vu);
    assert.ok(vus.some((t) => t.nom === 'v2.0.0'), 'le plus récent est nommé');
    for (const a of vus) {
      for (const b of vus) {
        if (a !== b && Math.abs(a.haut - b.haut) < 4) assert.ok(a.d <= b.g || b.d <= a.g, `${a.nom} et ${b.nom} se couvrent`);
      }
    }
    assert.ok(new Set(vus.map((t) => Math.round(t.haut))).size === 2, 'deux étages de noms');
    assert.ok(tags.some((t) => !t.vu), 'le troisième nom passe au survol');
    assert.match(await page.locator('[data-frise-tag="v2.0.0-rc.1"]').getAttribute('title'), /^v2\.0\.0-rc\.1 · /);
  });

  test('aucune erreur de page', () => {
    assert.deepEqual(erreurs, []);
  });
});
