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
  const recharge = async () => {
    await page.locator('#atlCorps [data-atab="chrono"]').click();
    await page.locator('#atlChrono .atl-chrono-frise .git-frise-grille').waitFor({ state: 'attached' });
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
    await ligne('locale').locator('.git-frise-barre').click();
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
    assert.equal(await page.locator('#atlActualiser').isDisabled(), true);
    await page.locator('#atlTagNouveau').click();
    assert.equal(await page.locator('#atlTagPousser').isDisabled(), true);
    await page.evaluate(() => { ATL.projet = 'proj'; atlChronoReinit(); return atlCharger(); });
    await page.waitForFunction(() => ATL.etat && ATL.projet === 'proj');
  });

  test('actualiser depuis origin : les tags locaux qui partiraient sont nommés, puis branches et tags disparus d’origin retirés', async () => {
    git(distant.work, ['push', 'origin', '--delete', 'origin-seule', 'refs/tags/v0.9']);
    await page.locator('#atlActualiser').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    const detail = await page.locator('#confirmDetail').textContent();
    for (const t of ['essai', 'v0.9', 'wip-locale']) assert.match(detail, new RegExp(t.replace('.', '\\.')));
    await page.locator('#confirmOk').click();
    await attendreServeur(() => !tagsIci().includes('v0.9') && !tagsIci().includes('essai'), 'tags disparus retirés');
    assert.deepEqual(tagsIci(), ['v-feat']);
    assert.ok(!g('branch', '-r').includes('origin-seule'), 'la branche d’origin disparue est retirée');
    assert.ok(g('branch', '--list', 'locale').includes('locale'), 'la branche locale reste');
    await page.waitForFunction(() => !document.querySelector('#atlChrono [data-frise-branche="origin-seule"]'));
    assert.deepEqual(erreurs, []);
  });
});
