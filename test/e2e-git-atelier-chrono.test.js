'use strict';
/* GIT → DÉPÔT LOCAL → CHRONOLOGIE, SUR UN VRAI DÉPÔT, DANS UN VRAI NAVIGATEUR.
 *
 * La frise de l'explorateur, lue dans le dossier de l'utilisateur : ses branches locales ET celles d'origin,
 * réunies par nom, et ses tags sur la branche où ils ont été posés. On y crée et supprime des tags — poussés sur
 * origin par défaut —, et « Actualiser depuis origin » (`fetch --prune --prune-tags`) retire ce qui a disparu
 * d'origin, après avoir nommé les tags locaux qui partiraient. La vérité se lit SUR LE DISQUE : `git tag`, les
 * refs du dépôt nu, jamais le texte de l'écran.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, git, poserIdentiteGit, attendreServeur, navigateurDispo, lancerNavigateur,
  MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Git → Dépôt local → Chronologie', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let distant; let dir; let idRacine;
  const erreurs = [];
  const g = (...a) => git(dir, a).trim();
  const tagsIci = () => g('tag', '--list').split('\n').filter(Boolean).sort();
  const tagsOrigin = () => git(distant.bare, ['tag', '--list']).trim().split('\n').filter(Boolean).sort();
  const chrono = async () => (await app.api('GET', `/api/git/atelier/chrono?root_id=${idRacine}&name=proj`)).body;

  before(async () => {
    app = await startApp();
    await app.configure();
    distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'rem-')));
    const w = (...a) => git(distant.work, a);
    // La branche de fonctionnalité, taguée sur sa pointe, puis mergée dans main par un commit de merge.
    w('tag', 'v-feat', distant.branchSha);
    w('merge', '--no-ff', distant.branch, '-m', 'Merge feature');
    w('tag', '-a', 'v0.9', '-m', 'Release 0.9', distant.mainSha);
    w('checkout', '-b', 'release/1.0');
    fs.writeFileSync(path.join(distant.work, 'VERSION'), '1.0\n');
    w('add', '-A'); w('commit', '-m', 'version 1.0');
    w('checkout', '-b', 'origin-seule', 'main');
    w('checkout', 'main');
    w('push', 'origin', 'main', 'release/1.0', 'origin-seule', '--tags');

    const racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    git(racine, ['clone', distant.bare, 'proj']);
    dir = path.join(racine, 'proj');
    poserIdentiteGit(dir);
    // Une branche jamais poussée, et un tag jamais poussé.
    g('checkout', '-b', 'locale');
    fs.writeFileSync(path.join(dir, 'locale.txt'), 'ici seulement\n');
    g('add', '-A'); g('commit', '-m', 'travail local');
    g('checkout', 'main');
    g('tag', 'essai');
    idRacine = (await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).body.id;

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(app.base);
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlCorps [data-atab="chrono"]');
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  const toastContient = (re) => page.waitForFunction((src) => [...document.querySelectorAll('#toasts .toast')]
    .some((t) => new RegExp(src, 'i').test(t.textContent)), re.source);
  const ligne = (b) => page.locator(`#atlChrono .git-frise-ligne[data-frise-branche="${b}"]`);
  // Une frise FRAÎCHE : la lecture lancée par ce clic, pas celle d'avant (le jeton de la Chronologie a avancé et est servi).
  const recharge = async () => {
    const avant = await page.evaluate(() => ATL_CHRONO.jeton);
    // Le dépôt a changé hors de l'écran (git, base) : recliquer l'onglet redessine ce qui était lu, ↻ relit.
    await page.locator('#atlCorps [data-atab="chrono"]').click();
    await page.locator('#atlRelire').click();
    // Deux dessins : celui de l'onglet (depuis ce qui était lu), puis celui de ↻ — c'est le second qu'on attend.
    await page.waitForFunction((n) => ATL_CHRONO.jeton >= n + 2 && !document.querySelector('#atlCorps[aria-busy]') && document.querySelector('#atlChrono .atl-chrono-frise .git-frise-grille'), avant);
  };

  test('le serveur réunit branches locales et d’origin, et pose chaque tag sur la branche où il a été posé', async () => {
    const d = await chrono();
    assert.equal(d.default, 'main');
    const par = Object.fromEntries(d.branches.map((b) => [b.name, [b.local, b.distante]]));
    assert.deepEqual(par.main, [true, true]);
    assert.deepEqual(par.locale, [true, false], 'jamais poussée');
    assert.deepEqual(par['release/1.0'], [false, true], 'sur origin seulement');
    assert.ok(par['origin-seule']);
    const tags = Object.fromEntries(d.tags.map((t) => [t.name, t.branche]));
    assert.equal(tags['v-feat'], distant.branch, 'mergée par un commit de merge : le tag reste sur sa branche');
    assert.equal(tags['v0.9'], 'main');
    assert.equal(d.tags.find((t) => t.name === 'v0.9').annotated, true);
  });

  test('l’onglet Chronologie : la frise, les tags sur leur ligne, la recherche qui masque des branches', async () => {
    await recharge();
    await ligne('main').locator('[data-frise-tag="v0.9"]').waitFor({ state: 'attached' });
    assert.equal(await ligne(distant.branch).locator('[data-frise-tag="v-feat"]').count(), 1);
    await page.locator('#atlChronoFiltre').fill('release');
    await page.waitForFunction(() => document.querySelector('#atlChrono [data-frise-branche="locale"]').hidden);
    assert.equal(await ligne('release/1.0').isVisible(), true);
    await page.locator('#atlChronoFiltre').fill('');
  });

  test('créer un tag annoté sur une branche, poussé sur origin', async () => {
    await page.locator('#atlTagNouveau').click();
    await page.locator('#atlTagNom').fill('v1.0.0');
    await page.locator('#atlChronoForm [data-combo="atl-tag-cible"]').fill('release/1.0');
    await page.locator('#atlChronoForm .combo-opt[data-v="release/1.0"]').click();
    await page.locator('#atlTagMsg').fill('Release 1.0');
    assert.match(await page.locator('#atlTagCreer').getAttribute('data-tip-cmd'), /git tag -a v1\.0\.0 -m "Release 1\.0" origin\/release\/1\.0\ngit push origin refs\/tags\/v1\.0\.0/);
    await page.locator('#atlTagCreer').click();
    await attendreServeur(() => tagsOrigin().includes('v1.0.0'), 'poussé sur origin');
    assert.equal(g('cat-file', '-t', 'v1.0.0'), 'tag', 'annoté');
    assert.equal(g('rev-parse', 'v1.0.0^{commit}'), g('rev-parse', 'origin/release/1.0'));
    await ligne('release/1.0').locator('[data-frise-tag="v1.0.0"]').waitFor({ state: 'attached' });
  });

  test('un tag sur la pointe d’une branche, depuis sa barre, gardé ici sans le pousser ; un nom déjà pris est refusé', async () => {
    await ligne('locale').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-atl-tag-pointe]').click();
    await page.locator('#atlTagNom').waitFor();
    assert.equal(await page.locator('#atlChronoForm .atl-tag-cible').inputValue(), 'locale');
    await page.locator('#atlTagNom').fill('wip-locale');
    await page.locator('#atlTagPousser').uncheck();
    await page.locator('#atlTagCreer').click();
    await attendreServeur(() => tagsIci().includes('wip-locale'), 'créé ici');
    assert.equal(g('rev-parse', 'wip-locale'), g('rev-parse', 'locale'));
    assert.ok(!tagsOrigin().includes('wip-locale'), 'pas poussé');

    const r = await app.api('POST', '/api/git/atelier/tag', { root_id: idRacine, name: 'proj', nom: 'v1.0.0' });
    assert.notEqual(r.status, 200);
    assert.match(r.body.error, /existe déjà/);
    assert.notEqual((await app.api('POST', '/api/git/atelier/tag', { root_id: idRacine, name: 'proj', nom: 'a b' })).status, 200, 'nom invalide');
  });

  /* LA BRANCHE PAR DÉFAUT N'ÉTAIT QU'UN TRAIT : rien au clic. Son axe ouvre la même popup que les autres barres ; on y
     pose un tag sur sa pointe. Le clic se fait au milieu de l'axe — par la souris, pas par `dispatchEvent` : c'est ce
     que l'utilisateur fait, et un losange de tag par-dessus ne doit pas le prendre. */
  test('la branche par défaut est cliquable : un tag sur sa pointe, depuis son axe', async () => {
    await recharge();
    const axe = ligne('main').locator('.git-frise-barre');
    await axe.waitFor();
    const r = await axe.boundingBox();
    assert.ok(r && r.width > 100 && r.height >= 10, `une zone cliquable, pas un trait : ${JSON.stringify(r)}`);
    await page.mouse.click(r.x + r.width * 0.37, r.y + r.height / 2);
    await page.locator('.git-frise-pop[data-nom="main"] [data-atl-tag-pointe]').click();
    await page.locator('#atlTagNom').waitFor();
    assert.equal(await page.locator('#atlChronoForm .atl-tag-cible').inputValue(), 'main');
    await page.locator('#atlTagNom').fill('sur-main');
    await page.locator('#atlTagPousser').uncheck();
    await page.locator('#atlTagCreer').click();
    await attendreServeur(() => tagsIci().includes('sur-main'), 'créé ici');
    assert.equal(g('rev-parse', 'sur-main'), g('rev-parse', 'main'));
    g('tag', '-d', 'sur-main');
  });

  test('supprimer un tag, ici et sur origin', async () => {
    await ligne('release/1.0').locator('[data-frise-tag="v1.0.0"]').click();
    await page.locator('.git-frise-pop [data-atl-tag-suppr]').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    assert.equal(await page.locator('#confirmCheck').isChecked(), true, 'sur origin aussi, par défaut');
    await page.locator('#confirmOk').click();
    await attendreServeur(() => !tagsIci().includes('v1.0.0') && !tagsOrigin().includes('v1.0.0'), 'supprimé des deux côtés');
    await toastContient(/supprimé ici et sur origin/);
  });

  /* Une forge qui protège un tag refuse sa suppression : simulée par un hook du dépôt nu. Le tag reste ICI aussi —
     on ne laisse pas croire qu'il est parti. */
  test('un tag protégé par origin : la suppression est refusée, et le tag reste ici', async () => {
    const hook = path.join(distant.bare, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = "refs/tags/v-feat" ] && [ "$new" = "0000000000000000000000000000000000000000" ]; then echo "tag protégé"; exit 1; fi\ndone\n', { mode: 0o755 });
    const r = await app.api('POST', '/api/git/atelier/tag/supprimer', { root_id: idRacine, name: 'proj', nom: 'v-feat', pousser: true });
    assert.notEqual(r.status, 200);
    assert.match(r.body.error, /origin refuse/);
    assert.ok(tagsIci().includes('v-feat') && tagsOrigin().includes('v-feat'), 'gardé des deux côtés');
    fs.rmSync(hook);
  });

  /* L'`origin` du dossier est un dépôt enregistré : les merge requests que Mergerie en connaît datent le merge et
     nomment la MR sur la frise, comme dans l'explorateur. */
  test('un origin reconnu : la MR mergée connue de Mergerie date le merge de sa branche', async () => {
    const repoId = (await app.api('POST', '/api/repos', { project: 'grp/chrono', url: distant.bare })).body.id;
    const mergee = new Date(Date.now() - 2 * 86400000).toISOString();
    app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, web_url, merged_at, gitlab_created_at, updated_at)
      VALUES (?, 42, 'Feature', ?, 'main', 'http://forge/grp/chrono/-/merge_requests/42', ?, ?, ?)`)
      .run(repoId, distant.branch, mergee, new Date(Date.now() - 5 * 86400000).toISOString(), mergee);
    const b = (await chrono()).branches.find((x) => x.name === distant.branch);
    assert.equal(b.merged_mr && b.merged_mr.iid, 42);
    assert.equal(b.merged_into, 'main');
    assert.equal(b.merged_at, mergee);
    // Commitée depuis son merge, elle vit encore : l'encoche de son dernier merge nomme la MR.
    await recharge();
    assert.match(await ligne(distant.branch).locator('.git-frise-encoche').getAttribute('title'), /!42/);
  });

  test('supprimer un tag jamais poussé, case « origin » cochée : supprimé ici, origin ne l’avait pas', async () => {
    assert.equal((await app.api('POST', '/api/git/atelier/tag', { root_id: idRacine, name: 'proj', nom: 'brouillon', pousser: false })).status, 200);
    const r = await app.api('POST', '/api/git/atelier/tag/supprimer', { root_id: idRacine, name: 'proj', nom: 'brouillon', pousser: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.absent, true);
    assert.ok(!tagsIci().includes('brouillon'));
  });

  /* Un dossier sans `origin` : le tag se crée ici et le dit (rien où pousser), l'actualisation est refusée, et
     l'écran le sait d'avance — case et bouton désactivés. */
  test('un dossier sans origin : le tag reste local, l’actualisation est refusée et ses boutons désactivés', async () => {
    const seul = path.join(path.dirname(dir), 'sans-origine');
    fs.mkdirSync(seul);
    git(seul, ['init', '-q', '-b', 'main']);
    poserIdentiteGit(seul);
    fs.writeFileSync(path.join(seul, 'a.txt'), 'a\n');
    git(seul, ['add', '-A']); git(seul, ['commit', '-qm', 'init']);
    const base = { root_id: idRacine, name: 'sans-origine' };
    const r = await app.api('POST', '/api/git/atelier/tag', { ...base, nom: 'v0.1', pousser: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.pousse, false);
    assert.match(r.body.erreur, /origin/);
    assert.ok(git(seul, ['tag', '--list']).includes('v0.1'));
    const a = await app.api('GET', `/api/git/atelier/actualiser?root_id=${idRacine}&name=sans-origine`);
    assert.notEqual(a.status, 200);
    assert.equal((await app.api('GET', `/api/git/atelier/chrono?root_id=${idRacine}&name=sans-origine`)).body.remote, false);

    await page.evaluate(() => { ATL.projet = 'sans-origine'; atlChronoReinit(); return atlCharger(); });
    await page.locator('#atlCorps [data-atab="chrono"]').click();
    await page.locator('#atlChrono [data-frise-tag="v0.1"]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#atlCorps .atl-tete #atlActualiser').isDisabled(), true, 'sans origin, rien à actualiser');
    await page.locator('#atlTagNouveau').click();
    assert.equal(await page.locator('#atlTagPousser').isDisabled(), true);
    await page.evaluate(() => { ATL.projet = 'proj'; atlChronoReinit(); return atlCharger(); });
    await page.waitForFunction(() => ATL.etat && ATL.projet === 'proj');
  });

  test('le lien vers la forge : la branche suivie sur GitLab, rien sans remote, jamais les identifiants', async () => {
    const { pageWeb } = require('../src/git/atelier');
    assert.deepEqual(pageWeb('git@gitlab.com:amady/mergerie.git'), { url: 'https://gitlab.com/amady/mergerie', forge: 'gitlab' });
    assert.deepEqual(pageWeb('ssh://git@gitlab.acme.fr:2222/grp/sous/p.git'), { url: 'https://gitlab.acme.fr/grp/sous/p', forge: 'gitlab' });
    assert.deepEqual(pageWeb('https://oauth2:jeton@github.com/o/r.git\n'), { url: 'https://github.com/o/r', forge: 'github' });
    assert.deepEqual(pageWeb('http://forge.local:8080/a/b'), { url: 'http://forge.local:8080/a/b', forge: null });
    for (const u of ['/Users/x/repo', 'file:///x/y', 'C:\\repos\\x', 'git@hote:../../etc', 'javascript:alert(1)', 'https://h/a b', '']) {
      assert.equal(pageWeb(u), null, u);
    }

    const enLigne = path.join(path.dirname(dir), 'en-ligne');
    fs.mkdirSync(enLigne);
    git(enLigne, ['init', '-q', '-b', 'feat/x']);
    poserIdentiteGit(enLigne);
    fs.writeFileSync(path.join(enLigne, 'a.txt'), 'a\n');
    git(enLigne, ['add', '-A']); git(enLigne, ['commit', '-qm', 'init']);
    git(enLigne, ['remote', 'add', 'origin', 'git@gitlab.example.com:grp/en-ligne.git']);
    git(enLigne, ['update-ref', 'refs/remotes/origin/feat/x', 'HEAD']);
    git(enLigne, ['branch', '-u', 'origin/feat/x']);
    await page.evaluate(() => { ATL.projet = 'en-ligne'; atlChronoReinit(); return atlCharger(); });
    const lien = page.locator('#atlCorps .atl-tete a.atl-forge');
    await lien.waitFor();
    assert.equal(await lien.getAttribute('href'), 'https://gitlab.example.com/grp/en-ligne/-/tree/feat/x');
    assert.equal(await lien.getAttribute('target'), '_blank');

    await page.evaluate(() => { ATL.projet = 'sans-origine'; atlChronoReinit(); return atlCharger(); });
    await page.waitForFunction(() => ATL.etat && ATL.projet === 'sans-origine' && !document.querySelector('#atlCorps .atl-tete a.atl-forge')
      && document.querySelector('#atlCorps .atl-tete'));
    await page.evaluate(() => { ATL.projet = 'proj'; atlChronoReinit(); return atlCharger(); });
    await page.waitForFunction(() => ATL.etat && ATL.projet === 'proj');
  });

  /* Les gestes de l'explorateur sur une branche, ici, dans le dossier : récupérer les modifications d'une autre
     (vérifier sans rien toucher, puis un commit de merge LOCAL, pas poussé) et supprimer la branche. */
  test('récupérer main dans une autre branche : vérifié, puis un commit de merge ici, sans toucher l’arbre de travail', async () => {
    fs.writeFileSync(path.join(dir, 'avance.txt'), 'main avance\n');
    g('add', '-A'); g('commit', '-m', 'main avance');
    const avantLocale = g('rev-parse', 'locale');
    await recharge();
    await ligne('locale').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-frise-recup-ouvrir]').click();
    assert.equal(await page.locator('.git-frise-pop .git-frise-src').inputValue(), 'main', 'proposée d’office : la branche par défaut');
    await page.locator('.git-frise-pop [data-frise-recup-verif]').click();
    await page.locator('.git-frise-pop .git-frise-recup-res', { hasText: /1 commit de main à récupérer, sans conflit/ }).waitFor();
    assert.equal(g('rev-parse', 'locale'), avantLocale, 'vérifier ne bouge rien');
    await page.locator('.git-frise-pop [data-atl-recup-go]').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    await page.locator('#confirmOk').click();
    await attendreServeur(() => g('rev-parse', 'locale') !== avantLocale, 'locale a récupéré main');
    assert.equal(g('rev-parse', 'locale^1'), avantLocale);
    assert.equal(g('rev-parse', 'locale^2'), g('rev-parse', 'main'));
    assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'on reste sur main');
    assert.equal(g('status', '--porcelain'), '', 'l’arbre de travail ne bouge pas');
    assert.ok(!git(distant.bare, ['branch', '--list', 'locale']).trim(), 'rien n’est poussé');
    await toastContient(/a récupéré main/);
  });

  test('un conflit : nommé à la vérification, puis « se placer et merger » l’ouvre dans l’écran du dépôt', async () => {
    g('checkout', '-b', 'divergente');
    fs.writeFileSync(path.join(dir, 'avance.txt'), 'divergente\n');
    g('commit', '-am', 'divergente');
    g('checkout', 'main');
    fs.writeFileSync(path.join(dir, 'avance.txt'), 'main encore\n');
    g('commit', '-am', 'main encore');
    const v = await app.api('POST', '/api/git/atelier/branche/recup/verifier', { root_id: idRacine, name: 'proj', source: 'main', cible: 'divergente' });
    assert.equal(v.status, 200, v.text);
    assert.equal(v.body.etat, 'conflit');
    assert.deepEqual(v.body.conflits, ['avance.txt']);
    const r = await app.api('POST', '/api/git/atelier/branche/recup', { root_id: idRacine, name: 'proj', source: 'main', cible: 'divergente' });
    assert.equal(r.body.etat, 'conflit', 'rien n’est écrit sur un conflit');

    await recharge();
    await ligne('divergente').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-frise-recup-ouvrir]').click();
    await page.locator('.git-frise-pop [data-frise-recup-verif]').click();
    await page.locator('.git-frise-pop [data-atl-recup-merger]', { hasText: /Se placer sur divergente et merger/ }).click();
    await attendreServeur(() => fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'merge en cours, en conflit');
    assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD'), 'divergente');
    await page.waitForFunction(() => ATL.etat && ATL.etat.operation);
    g('merge', '--abort');
    g('checkout', 'main');
    await page.evaluate(() => atlCharger());
  });

  /* Une branche qui n'est que sur origin : sans conflit, plus besoin de s'y placer — la branche locale naît sur le
     commit de merge, suit origin/<nom>, et part vers origin si « Pousser ensuite » est coché. */
  test('récupérer dans une branche qui n’est que sur origin : créée ici sur le commit de merge, sans s’y placer, puis poussée', async () => {
    const courante = g('rev-parse', '--abbrev-ref', 'HEAD');
    const surOrigin = git(distant.bare, ['rev-parse', 'release/1.0']).trim();
    assert.equal(g('branch', '--list', 'release/1.0'), '', 'pas encore ici');
    await recharge();
    await ligne('release/1.0').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-frise-recup-ouvrir]').click();
    await page.locator('.git-frise-pop [data-frise-recup-verif]').click();
    await page.locator('.git-frise-pop .git-frise-recup-res', { hasText: /n’est que sur origin : la branche est créée ici/ }).waitFor();
    assert.equal(await page.locator('.git-frise-pop [data-atl-recup-merger]').count(), 0, 'plus de « Se placer sur … et merger »');
    const caseP = page.locator('.git-frise-pop [data-atl-recup-pousser]');
    if (!await caseP.isChecked()) await caseP.click();
    await page.locator('.git-frise-pop [data-atl-recup-go]').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    await page.locator('#confirmOk').click();
    await attendreServeur(() => git(distant.bare, ['rev-parse', 'release/1.0']).trim() !== surOrigin, 'release/1.0 poussée');
    assert.equal(g('rev-parse', 'release/1.0^1'), surOrigin, 'le merge part de la version d’origin');
    assert.equal(g('rev-parse', 'release/1.0^2'), g('rev-parse', 'main'));
    assert.equal(git(distant.bare, ['rev-parse', 'release/1.0']).trim(), g('rev-parse', 'release/1.0'));
    assert.equal(g('rev-parse', '--abbrev-ref', 'release/1.0@{upstream}'), 'origin/release/1.0', 'elle suit origin');
    assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD'), courante, 'on reste où on était');
    await page.evaluate(() => atlMemoriser({ recupPousser: false }));
  });

  /* Une branche locale en retard sur origin : un collègue a poussé. La liste ne proposait que `collegue` (la locale)
     et rien n'était relu d'origin : « rien à récupérer », quand `git pull origin collegue` apportait des commits.
     Elle propose maintenant la locale ET `origin/collegue`, et la vérification relit origin d'abord. */
  test('récupérer origin/<branche> : proposée à côté de la locale, relue après un fetch, c’est elle qui est mergée', async () => {
    const w = (...a) => git(distant.work, a).trim();
    w('checkout', '-q', '-b', 'collegue', 'main');
    fs.writeFileSync(path.join(distant.work, 'partage.txt'), 'un\n');
    w('add', '-A'); w('commit', '-qm', 'collègue : un'); w('push', '-q', 'origin', 'collegue');
    g('fetch', '-q', 'origin');
    g('branch', 'collegue', 'origin/collegue');
    g('branch', 'cible-c', 'collegue');                        // contient déjà toute la locale
    fs.writeFileSync(path.join(distant.work, 'partage.txt'), 'deux\n');
    w('commit', '-qam', 'collègue : deux, poussé après notre fetch'); w('push', '-q', 'origin', 'collegue');
    const surOrigin = git(distant.bare, ['rev-parse', 'collegue']).trim();
    w('checkout', '-q', 'main');

    await recharge();
    await ligne('cible-c').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-frise-recup-ouvrir]').click();
    // Le menu se remplit à la saisie : on attend que la liste filtrée porte l'option d'origin, la seule nouvelle.
    await page.locator('.git-frise-pop .cb-search[data-combo="git-frise-src"]').fill('collegue');
    await page.locator('.git-frise-pop .combo-opt[data-v="origin/collegue"]').waitFor({ state: 'attached' });
    const proposees = await page.locator('.git-frise-pop .combo-opt[data-v]').evaluateAll((os) => os.map((o) => o.dataset.v));
    assert.deepEqual(proposees.sort(), ['collegue', 'origin/collegue'], 'la locale et celle d’origin, chacune son choix');
    await page.keyboard.press('Escape');

    const corps = { root_id: idRacine, name: 'proj', cible: 'cible-c' };
    const locale = await app.api('POST', '/api/git/atelier/branche/recup/verifier', { ...corps, source: 'collegue' });
    assert.equal(locale.body.etat, 'a_jour', 'la locale, elle, n’a rien de plus');
    const v = await app.api('POST', '/api/git/atelier/branche/recup/verifier', { ...corps, source: 'origin/collegue' });
    assert.equal(v.status, 200, v.text);
    assert.equal(v.body.etat, 'propre', 'origin a un commit de plus, relu par le fetch');
    assert.equal(v.body.commits, 1);
    assert.equal(v.body.source_ref, 'origin/collegue');
    assert.equal(g('rev-parse', 'origin/collegue'), surOrigin, 'la vérification a relu origin');
    assert.notEqual(g('rev-parse', 'collegue'), surOrigin, 'la branche locale ne bouge pas');

    const r = await app.api('POST', '/api/git/atelier/branche/recup', { ...corps, source: 'origin/collegue' });
    assert.equal(r.body.etat, 'recupere', r.text);
    assert.equal(g('rev-parse', 'cible-c^2'), surOrigin, 'le merge prend la version d’origin');
  });

  /* « Merger origin/<branche> ici » sur un conflit : l'écran envoyait `develop` au lieu d'`origin/develop`, et le
     serveur, qui cherche `refs/remotes/<nom>`, répondait « nom de branche invalide ». */
  test('origin/<branche> en conflit : « Merger … ici » lance le merge de la version d’origin', async () => {
    const w = (...a) => git(distant.work, a).trim();
    w('checkout', '-q', 'collegue');
    fs.writeFileSync(path.join(distant.work, 'avance.txt'), 'le collègue aussi\n');
    w('add', '-A'); w('commit', '-qm', 'collègue : avance.txt'); w('push', '-q', 'origin', 'collegue');
    const surOrigin = git(distant.bare, ['rev-parse', 'collegue']).trim();
    w('checkout', '-q', 'main');
    // Ici, une branche courante qui a son propre avance.txt : le merge de la version d'origin tombe en conflit.
    g('checkout', '-q', 'cible-c');
    fs.writeFileSync(path.join(dir, 'avance.txt'), 'ici autrement\n');
    g('add', '-A'); g('commit', '-qm', 'ici : avance.txt');

    await recharge();
    await ligne('cible-c').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-frise-recup-ouvrir]').click();
    await page.locator('.git-frise-pop .cb-search[data-combo="git-frise-src"]').fill('origin/collegue');
    await page.locator('.git-frise-pop .combo-opt[data-v="origin/collegue"]').click();
    await page.locator('.git-frise-pop [data-frise-recup-verif]').click();
    const merger = page.locator('.git-frise-pop [data-atl-recup-merger]');
    await merger.waitFor();
    assert.match(await page.locator('.git-frise-pop .git-frise-recup-res').textContent(), /conflit/);
    await merger.click();
    await attendreServeur(() => fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'merge en cours, en conflit');
    assert.equal(fs.readFileSync(path.join(dir, '.git', 'MERGE_HEAD'), 'utf8').trim(), surOrigin, 'la version d’origin');
    await page.waitForFunction(() => ATL.etat && ATL.etat.operation);
    g('merge', '--abort');
    g('checkout', '-q', 'main');
    await page.evaluate(() => atlCharger());
  });

  /* « Pousser ensuite » : la cible part vers origin juste après le commit de merge, même quand ce n'est pas la branche
     courante — le push nomme la ref (`refs/heads/<cible>:refs/heads/<distante>`), il n'a pas besoin de s'y placer. */
  test('récupérer avec « Pousser ensuite » coché : la cible, qui n’est pas la courante, est poussée vers sa branche d’origin', async () => {
    g('checkout', '-q', 'main');
    g('branch', 'suivie', 'main');
    g('push', '-q', '-u', 'origin', 'suivie');
    fs.writeFileSync(path.join(dir, 'pousse.txt'), 'main avance encore\n');
    g('add', '-A'); g('commit', '-qm', 'main avance encore');
    const avant = g('rev-parse', 'suivie');

    await recharge();
    await ligne('suivie').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-frise-recup-ouvrir]').click();
    await page.locator('.git-frise-pop [data-frise-recup-verif]').click();
    const caseP = page.locator('.git-frise-pop [data-atl-recup-pousser]');
    await caseP.waitFor();
    assert.equal(await caseP.isChecked(), false, 'décochée par défaut : rien ne part sans le demander');
    await caseP.click();
    await page.locator('.git-frise-pop [data-atl-recup-go]').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    assert.match(await page.locator('#confirmDetail').textContent(), /commit de merge est créé ici, puis suivie est poussée vers origin/);
    await page.locator('#confirmOk').click();
    await attendreServeur(() => git(distant.bare, ['rev-parse', 'suivie']).trim() !== avant, 'suivie poussée sur origin');
    assert.equal(git(distant.bare, ['rev-parse', 'suivie']).trim(), g('rev-parse', 'suivie'), 'origin a le commit de merge');
    assert.equal(g('rev-parse', 'suivie^2'), g('rev-parse', 'main'));
    assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'on reste sur main');
    await toastContient(/poussé vers origin\/suivie/);
    assert.equal(await page.evaluate(() => atlMemo().recupPousser), true, 'le choix est retenu pour la prochaine fois');
  });

  test('« Pousser ensuite » sur une branche jamais poussée : créée sur origin et suivie ; origin qui a avancé refuse, le merge reste ici', async () => {
    const corps = { root_id: idRacine, name: 'proj', source: 'main', pousser: true };
    g('branch', 'neuve', 'main^');
    const r = await app.api('POST', '/api/git/atelier/branche/recup', { ...corps, cible: 'neuve' });
    assert.equal(r.body.etat, 'recupere', r.text);
    assert.equal(r.body.pousse, true, r.text);
    assert.equal(r.body.distante, 'origin/neuve');
    assert.equal(git(distant.bare, ['rev-parse', 'neuve']).trim(), g('rev-parse', 'neuve'));
    assert.equal(g('rev-parse', '--abbrev-ref', 'neuve@{upstream}'), 'origin/neuve', 'suivie dès ce push');

    // Un collègue pousse sur suivie ; ici, main avance encore : le push, jamais forcé, est refusé.
    const w = (...a) => git(distant.work, a).trim();
    w('fetch', '-q', 'origin'); w('checkout', '-q', '-b', 'suivie', 'origin/suivie');
    fs.writeFileSync(path.join(distant.work, 'collegue-suivie.txt'), 'avant toi\n');
    w('add', '-A'); w('commit', '-qm', 'collègue sur suivie'); w('push', '-q', 'origin', 'suivie'); w('checkout', '-q', 'main');
    const surOrigin = git(distant.bare, ['rev-parse', 'suivie']).trim();
    fs.writeFileSync(path.join(dir, 'pousse.txt'), 'et encore\n');
    g('commit', '-qam', 'main avance toujours');
    const k = await app.api('POST', '/api/git/atelier/branche/recup', { ...corps, cible: 'suivie' });
    assert.equal(k.body.etat, 'recupere', k.text);
    assert.equal(k.body.pousse, false);
    assert.ok(k.body.push_erreur, 'la raison du refus est rendue');
    assert.equal(g('rev-parse', 'suivie^2'), g('rev-parse', 'main'), 'le commit de merge reste ici');
    assert.equal(git(distant.bare, ['rev-parse', 'suivie']).trim(), surOrigin, 'origin n’est pas écrasé');
  });

  test('supprimer une branche locale : la confirmation compte ses commits seuls et donne de quoi la recréer', async () => {
    g('checkout', '-b', 'jetable');
    fs.writeFileSync(path.join(dir, 'jetable.txt'), 'x\n');
    g('add', '-A'); g('commit', '-m', 'jetable');
    g('checkout', 'main');
    const sha = g('rev-parse', 'jetable');
    await recharge();
    await ligne('jetable').locator('.git-frise-barre').dispatchEvent('click');
    await page.locator('.git-frise-pop [data-atl-branche-suppr]').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    const detail = await page.locator('#confirmDetail').textContent();
    assert.match(detail, /1 commit n’est sur aucune autre branche/);
    assert.match(detail, new RegExp(`git branch jetable ${sha.slice(0, 12)}`));
    await page.locator('#confirmOk').click();
    await attendreServeur(() => !g('branch', '--list', 'jetable'), 'supprimée ici');
    await toastContient(/supprimée ici/);
    await page.waitForFunction(() => !document.querySelector('#atlChrono [data-frise-branche="jetable"]'));
  });

  test('supprimer une branche poussée : sur origin d’abord ; une origin qui la protège refuse, et elle reste ici', async () => {
    for (const b of ['partagee', 'gardee']) { g('branch', b, 'main'); g('push', '-q', 'origin', b); }
    const base = { root_id: idRacine, name: 'proj' };
    const r = await app.api('POST', '/api/git/atelier/branche/supprimer', { ...base, nom: 'partagee', pousser: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.pousse, true);
    assert.ok(!git(distant.bare, ['branch', '--list', 'partagee']).trim() && !g('branch', '--list', 'partagee'), 'partie des deux côtés');

    const hook = path.join(distant.bare, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = "refs/heads/gardee" ]; then echo "branche protégée"; exit 1; fi\ndone\n', { mode: 0o755 });
    const k = await app.api('POST', '/api/git/atelier/branche/supprimer', { ...base, nom: 'gardee', pousser: true });
    assert.notEqual(k.status, 200);
    assert.match(k.body.error, /origin refuse/);
    assert.ok(g('branch', '--list', 'gardee'), 'gardée ici');
    fs.rmSync(hook);
    assert.notEqual((await app.api('POST', '/api/git/atelier/branche/supprimer', { ...base, nom: 'main' })).status, 200, 'ni la courante ni celle par défaut');
  });

  test('actualiser depuis origin : les tags locaux qui partiraient sont nommés, puis branches et tags disparus d’origin retirés', async () => {
    git(distant.work, ['push', 'origin', '--delete', 'origin-seule', 'refs/tags/v0.9']);
    // Le bouton est dans l'en-tête du dépôt, pas dans la Chronologie : il sert depuis n'importe quel onglet.
    assert.equal(await page.locator('#atlChrono #atlActualiser').count(), 0);
    await page.locator('#atlCorps [data-atab="modifs"]').click();
    await page.locator('#atlCorps .atl-tete #atlActualiser').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    const detail = await page.locator('#confirmDetail').textContent();
    for (const t of ['essai', 'v0.9', 'wip-locale']) assert.match(detail, new RegExp(t.replace('.', '\\.')));
    await page.locator('#confirmOk').click();
    await attendreServeur(() => !tagsIci().includes('v0.9') && !tagsIci().includes('essai'), 'tags disparus retirés');
    assert.deepEqual(tagsIci(), ['v-feat']);
    assert.ok(!g('branch', '-r').includes('origin-seule'), 'la branche d’origin disparue est retirée');
    assert.ok(g('branch', '--list', 'locale').includes('locale'), 'la branche locale reste');
    await page.locator('#atlCorps [data-atab="chrono"]').click();
    await page.locator('#atlChrono .atl-chrono-frise').waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.querySelector('#atlChrono .atl-chrono-frise') && !document.querySelector('#atlChrono [data-frise-branche="origin-seule"]'));
    assert.deepEqual(erreurs, []);
  });
});
