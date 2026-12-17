'use strict';
/* MENU GIT — « EXPLORATEUR DE BRANCHES » ET « TROUVER UNE REF », DANS UN VRAI NAVIGATEUR.
 *
 * e2e-git-explorer-ui éprouve ce que l'écran dit PENDANT l'analyse (états, chevron, erreur) ;
 * e2e-git couvre les routes. Ici, les gestes qui partent d'une ligne de l'explorateur, jusqu'à
 * leur effet côté serveur :
 *   - la recherche de dépôts et le filtre de branches (ils MASQUENT, ne décochent rien) ;
 *   - cocher des branches → « Supprimer la sélection » ouvre Actions sur l'aperçu ;
 *   - « Créer la MR » (la MR existe sur la forge), l'auteur d'un tag lu à la demande ;
 *   - « Vérifier », « Coder dessus », « Ajouter aux todos » depuis la ligne ;
 *   - les dépôts cochés ne sont PAS retenus au rechargement ;
 *   - Tags par période : la période posée, le tableau, sa copie HTML + texte, « Vérifier ces
 *     tags » (la modale s'ouvre sur les dépôts du tableau, en genre tag, sans les masqués), le vide ;
 *   - Trouver une ref : tag, branche, rien, dépôt inaccessible, auteur, mémoire.
 *
 * Un seul `startApp()`, un seul navigateur ; les tests s'enchaînent dans l'ordre. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, git, attendreServeur, navigateurDispo, lancerNavigateur,
  MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const BRANCHE = 'feature/PROJ-42-ajout';

describe('Menu Git : Explorateur de branches et Trouver une ref', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page;
  let alpha; let beta; let idAlpha; let idBeta;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    await app.configure();
    alpha = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'alpha-')), { branch: BRANCHE });
    beta = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'beta-')), { branch: BRANCHE });
    // Un tag ANNOTÉ sur main : son auteur (le tagger) ne se lit que dans le clone.
    git(alpha.work, ['tag', '-a', 'v1.0.0', '-m', 'Première livraison']);
    git(alpha.work, ['push', 'origin', '--tags']);
    const br = (name, sha, extra = {}) => ({
      name, default: false, protected: false, merged: false,
      commit: { id: sha, committed_date: '2026-08-01T10:00:00Z', author_name: 'Alice' }, ...extra,
    });
    for (const [projet, d] of [['grp/alpha', alpha], ['grp/beta', beta]]) {
      app.state.branches[projet] = [br('main', d.mainSha, { default: true, protected: true }), br(BRANCHE, d.branchSha)];
      app.state.protectedBranches[projet] = ['main'];
      app.state.mrs[projet] = [];
    }
    app.state.tags['grp/alpha'] = [{ name: 'v1.0.0', target: 'tagobj', message: 'Première livraison',
      commit: { id: alpha.mainSha, committed_date: '2026-08-01T10:00:00Z', author_name: 'Alice' } },
    // Un tag de test dans la même période : celui qu'on MASQUE avant de copier le tableau pour Teams.
    { name: 'v1.0.0-rc1', target: alpha.mainSha, message: 'Candidate, pas pour Teams',
      commit: { id: alpha.mainSha, committed_date: '2026-07-25T10:00:00Z', author_name: 'Alice' } }];
    app.state.tags['grp/beta'] = [];
    idAlpha = (await app.api('POST', '/api/repos', { url: alpha.url, project: 'grp/alpha' })).body.id;
    idBeta = (await app.api('POST', '/api/repos', { url: beta.url, project: 'grp/beta' })).body.id;
    // Un vérificateur qui couvre grp/alpha : « Vérifier cette branche » a de quoi s'ouvrir.
    const script = path.join(app.dataDir, 'verif-ok.sh');
    fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const v = await app.api('POST', '/api/verifiers', {
      name: 'Tests unitaires', kind: 'commands', commands: [script], timeout_s: 60,
      repos: [{ repo_id: idAlpha, mode: 'worktree' }],
    });
    assert.equal(v.status, 200, v.text);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    /* Le presse-papiers d'un Chromium sans tête ne se relit pas : un double garde ce qu'on y
       écrit, dans les deux formes (ClipboardItem pour le tableau, texte pour le reste). */
    await page.addInitScript(() => {
      window.__copieItems = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { write: async (items) => { window.__copieItems = items; }, writeText: async () => {}, readText: async () => '' },
      });
    });
    await page.goto(app.base);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  /** Ouvre Git sur un sous-onglet ; la liste des dépôts de l'explorateur est vidée d'abord,
      pour attendre celle que `loadGit` réécrit et non celle d'avant. */
  async function allerGit(sub) {
    await page.evaluate(() => { const e = document.querySelector('#gitExploreRepoBox'); if (e) e.innerHTML = ''; });
    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#tab-git.active');
    await page.waitForFunction(() => document.querySelector('#gitExploreRepoBox .git-multi-pick'));
    await page.locator(`#tab-git .subnav [data-gsub="${sub}"]`).click();
    await page.waitForSelector(`#gsub-${sub}.active`);
  }
  const caseDepot = (id) => page.locator(`#gitExploreRepoBox .git-multi-pick[value="${id}"]`);
  const bloc = () => page.locator(`.git-ex-project[data-repo="${idAlpha}"]`);

  async function toast(motif) {
    await page.waitForFunction((src) => [...document.querySelectorAll('#toasts .toast')]
      .some((t) => new RegExp(src).test(t.textContent)), motif.source);
  }

  /** Analyse grp/alpha seul et déplie son bloc. */
  async function analyserAlpha() {
    await page.evaluate(() => document.querySelectorAll('#gitExploreRepoBox .git-multi-pick:checked').forEach((c) => { c.checked = false; }));
    await caseDepot(idAlpha).check();
    await page.evaluate(() => { document.querySelector('#gitExploreBox').innerHTML = ''; });
    await page.locator('#gitExploreGo').click();
    await bloc().locator('.git-explorer').waitFor({ state: 'attached', timeout: 60000 });
    await page.waitForFunction(() => !document.querySelector('#gitExploreGo').hasAttribute('data-busy'));
    await bloc().locator('summary').click();
    await page.waitForFunction((id) => document.querySelector(`.git-ex-project[data-repo="${id}"]`).open, idAlpha);
  }

  test('Analyser sans dépôt coché est refusé, en le disant', async () => {
    await allerGit('explore');
    assert.equal(await page.locator('#gitExploreRepoBox .git-multi-pick:checked').count(), 0, 'rien de coché d’office');
    await page.locator('#gitExploreGo').click();
    await toast(/Sélectionne au moins un dépôt à analyser/);
    assert.equal(await page.locator('#gitExploreBox .git-ex-project').count(), 0);
  });

  test('la recherche de dépôts masque, sans décocher', async () => {
    await caseDepot(idAlpha).check();
    await page.locator('#gitExploreRepoBox .repo-multi-search').fill('beta');
    await page.waitForFunction((id) => document.querySelector(`#gitExploreRepoBox .git-multi-pick[value="${id}"]`)
      .closest('.repo-multi-item').hidden, idAlpha);
    assert.equal(await caseDepot(idAlpha).isChecked(), true, 'masqué, grp/alpha reste coché');
    assert.equal(await caseDepot(idBeta).isVisible(), true);
    await page.locator('#gitExploreRepoBox .repo-multi-search').fill('');
    await page.waitForFunction(() => !document.querySelector('#gitExploreRepoBox .repo-multi-item[hidden]'));
  });

  test('l’analyse rend les branches (défaut, avance) et les tags du dépôt', async () => {
    await analyserAlpha();
    assert.match(await bloc().locator('.git-ex-proj-info').innerText(), /2/);
    const lignes = await bloc().locator('.git-explorer tbody tr').allInnerTexts();
    assert.equal(lignes.length, 2);
    const defaut = lignes.find((l) => /main/.test(l) && !/PROJ-42/.test(l));
    assert.match(defaut, /défaut/i, 'la branche par défaut est marquée');
    const travail = lignes.find((l) => /PROJ-42/.test(l));
    assert.match(travail, /↑1/, 'la branche de travail a un commit d’avance');
    // La branche par défaut ne se coche pas : on ne la supprime pas depuis ici.
    assert.equal(await bloc().locator('.git-ex-pick').count(), 1);
    const tags = await bloc().locator('.git-tags').innerText();
    assert.match(tags, /v1\.0\.0/);
    assert.match(tags, /annoté/i);
    assert.match(tags, /Première livraison/);
  });

  test('le filtre de branches masque les lignes, et dit quand rien ne correspond', async () => {
    const filtre = bloc().locator('.git-ex-filter');
    await filtre.fill('PROJ');
    await page.waitForFunction((id) => [...document.querySelectorAll(`.git-ex-project[data-repo="${id}"] .git-explorer tbody tr`)]
      .filter((tr) => !tr.hidden).length === 1, idAlpha);
    await filtre.fill('zzz');
    await bloc().locator('.git-ex-nomatch:not([hidden])').waitFor();
    await filtre.fill('');
    await page.waitForFunction((id) => ![...document.querySelectorAll(`.git-ex-project[data-repo="${id}"] .git-explorer tbody tr`)]
      .some((tr) => tr.hidden), idAlpha);
    assert.equal(await bloc().locator('.git-ex-nomatch').isVisible(), false);
  });

  test('l’auteur d’un tag annoté se lit à la demande', async () => {
    await bloc().locator('[data-tagauthor="v1.0.0"]').click();
    await bloc().locator('.git-tags .git-tagger').waitFor();
    const auteur = await bloc().locator('.git-tags .git-tagger').innerText();
    assert.match(auteur, /Test/, 'le tagger du clone, pas l’auteur du commit que dit l’API');
    assert.match(auteur, /tagger/);
  });

  test('« Créer la MR » : la modale part de la branche vers sa source, et la MR existe sur la forge', async () => {
    const bouton = bloc().locator(`[data-gitmr="${BRANCHE}"]`);
    assert.equal(await bouton.getAttribute('data-target'), 'main');
    await bouton.click();
    await page.waitForSelector('#mrModal:not([hidden])');
    assert.match(await page.locator('#mrModalIntro').innerText(), /PROJ-42-ajout[\s\S]*main/);
    assert.equal(await page.locator('#mrTitle').inputValue(), BRANCHE, 'le titre part du nom de la branche');
    await page.locator('#mrTitle').fill('Ajout de b, depuis l’explorateur');
    await page.locator('#mrGo').click();
    await page.waitForSelector('#mrModal', { state: 'hidden' });
    await attendreServeur(() => (app.state.mrs['grp/alpha'] || []).some((m) => m.title === 'Ajout de b, depuis l’explorateur'),
      'la MR est créée sur la forge');
    const mr = app.state.mrs['grp/alpha'].find((m) => m.title === 'Ajout de b, depuis l’explorateur');
    assert.equal(mr.source_branch, BRANCHE);
    assert.equal(mr.target_branch, 'main');
    // Le bouton devient le lien vers la MR : on ne la recrée pas d'un second clic.
    await bloc().locator(`a.btn:has-text("!${mr.iid}")`).waitFor();
    assert.equal(await bloc().locator(`[data-gitmr="${BRANCHE}"]`).count(), 0);
  });

  test('cocher une branche puis « Supprimer la sélection » ouvre Actions sur l’aperçu, sans rien supprimer', async () => {
    const suppr = bloc().locator('.git-ex-delete');
    assert.equal(await suppr.isDisabled(), true, 'rien de coché, rien à supprimer');
    await bloc().locator(`.git-ex-pick[value="${BRANCHE}"]`).check();
    await page.waitForFunction((id) => !document.querySelector(`.git-ex-project[data-repo="${id}"] .git-ex-delete`).disabled, idAlpha);
    assert.match(await bloc().locator('.git-ex-count').innerText(), /1 branche sélectionnée/);
    await suppr.click();
    await page.waitForSelector('#gsub-actions.active');
    await page.waitForSelector('#gitPreviewBox:not([hidden]) #gitRun');
    assert.equal(await page.locator('#gitAction').inputValue(), 'delete_branch');
    const apercu = await page.locator('#gitPreviewBox').innerText();
    assert.match(apercu, /grp\/alpha/);
    assert.match(apercu, /PROJ-42-ajout/);
    assert.match(apercu, /1 à exécuter/);
    // La sûreté est dite ligne par ligne : ni mergée, ni portée par une MR connue en base.
    assert.match(apercu, /non mergée/);
    assert.ok(app.state.branches['grp/alpha'].some((b) => b.name === BRANCHE), 'l’aperçu ne supprime rien');
    await page.locator('#gitCancel').click();
    await page.waitForSelector('#gitPreviewBox', { state: 'hidden' });
  });

  test('« Vérifier cette branche » ouvre la vérification sur CETTE branche', async () => {
    await page.locator('#tab-git .subnav [data-gsub="explore"]').click();
    await bloc().locator(`[data-gitverif="${BRANCHE}"]`).click();
    await page.waitForSelector('#branchVerifyModal:not([hidden]) #branchVerifyGo:not([disabled])');
    await page.waitForFunction((b) => (document.querySelector('#branchVerifyRows .cb-search') || {}).value === b, BRANCHE);
    assert.match(await page.locator('#branchVerifySelect').innerText(), /Tests unitaires/);
    await page.locator('#branchVerifyCancel').click();
    await page.waitForSelector('#branchVerifyModal', { state: 'hidden' });
  });

  test('« Ajouter aux todos » crée une todo liée à la branche', async () => {
    await bloc().locator('[data-add-todo="branch"]').click();
    await page.waitForSelector('#captureModal:not([hidden])');
    assert.equal(await page.locator('#captureTitle').inputValue(), `Branche ${BRANCHE}`);
    await page.locator('#captureOk').click();
    await page.waitForSelector('#captureModal', { state: 'hidden' });
    const trouver = async () => ((await app.api('GET', '/api/todos')).body.todos || [])
      .find((t) => t.link_kind === 'branch' && t.link_ref === `${idAlpha}:${BRANCHE}`);
    await attendreServeur(async () => Boolean(await trouver()), 'la todo est créée');
    assert.equal((await trouver()).title, `Branche ${BRANCHE}`);
  });

  test('« Coder sur cette branche » ouvre une session de codage sur le dépôt et la branche', async () => {
    await bloc().locator(`[data-gitcode="${BRANCHE}"]`).click();
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction(([id, b]) => {
      const row = document.querySelector('#targetRows .target-row');
      return row && row.querySelector('.t-repo').value === String(id) && row.querySelector('.t-branch').value === b;
    }, [idAlpha, BRANCHE]);
    assert.equal(await page.locator('#tab-task.active').count(), 1, 'on est passé sur Dev IA');
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal', { state: 'hidden' });
  });

  test('les dépôts cochés ne sont pas retenus au rechargement', async () => {
    /* Une analyse porte sur les dépôts du moment : retrouver cochés ceux de la veille faisait
       lancer sans le vouloir une analyse sur trois dépôts au lieu d'un. Une ancienne mémoire
       posée dans le navigateur est effacée, pas relue. */
    await page.evaluate(() => localStorage.setItem('aidevtools_git_explorer', JSON.stringify([1, 2])));
    await page.reload();
    await allerGit('explore');
    assert.equal(await caseDepot(idAlpha).isChecked(), false);
    assert.equal(await caseDepot(idBeta).isChecked(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('aidevtools_git_explorer')), null, 'l’ancienne clé est effacée');
  });

  describe('Tags par période', () => {
    const chercher = async (from, to) => {
      await page.evaluate(() => { document.querySelector('#tagsPeriodBox').innerHTML = ''; });
      await page.locator('#tagsPeriodFrom').fill(from);
      await page.locator('#tagsPeriodTo').fill(to);
      await page.locator('#tagsPeriodGo').click();
      await page.waitForFunction(() => {
        const b = document.querySelector('#tagsPeriodBox');
        return b.textContent.trim() && !b.querySelector('.sk');
      });
    };

    test('à l’ouverture, la période est posée (30 jours) ; un raccourci la change', async () => {
      await allerGit('tags');
      const from = await page.locator('#tagsPeriodFrom').inputValue();
      const to = await page.locator('#tagsPeriodTo').inputValue();
      assert.match(from, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(from < to, 'du plus ancien au plus récent');
      await page.locator('[data-tags-preset="7"]').click();
      const from7 = await page.locator('#tagsPeriodFrom').inputValue();
      assert.ok(from7 > from, 'sept jours commencent après trente');
    });

    test('le tableau : un tag par ligne avec son dépôt, et le compte au-dessus', async () => {
      await chercher('2026-07-01', '2026-08-31');
      assert.match(await page.locator('#tagsPeriodInfo').innerText(), /2 tags du 01\/07\/2026 au 31\/08\/2026, dans 1 dépôt/);
      const lignes = page.locator('#tagsPeriodBox tbody tr');
      assert.equal(await lignes.count(), 2);
      assert.match(await lignes.first().innerText(), /grp\/alpha\s+v1\.0\.0 ↗\s+01\/08\/2026 \d\d:\d\d\s+Première livraison/);
    });

    test('masquer une ligne la sort de l’écran et de la copie ; « Tout réafficher » la rend', async () => {
      const rc = page.locator('#tagsPeriodBox tbody tr', { hasText: 'v1.0.0-rc1' });
      await rc.locator('[data-tags-hide]').click();
      await rc.waitFor({ state: 'hidden' });
      assert.match(await page.locator('#tagsPeriodHidden').innerText(), /1 ligne masquée, hors de la copie/);
      assert.equal(await page.locator('#tagsPeriodBox tbody tr:not([hidden])').count(), 1);
      await page.locator('#tagsPeriodShowAll').click();
      await rc.waitFor({ state: 'visible' });
      assert.equal(await page.locator('#tagsPeriodHidden').isHidden(), true);
      // Masquée de nouveau : c'est l'état dans lequel on copie, au test suivant.
      await rc.locator('[data-tags-hide]').click();
      await rc.waitFor({ state: 'hidden' });
    });

    test('« Copier le tableau » pose un vrai tableau HTML et sa version tabulée — sans la ligne masquée', async () => {
      await page.locator('#tagsPeriodCopy').click();
      await toast(/Tableau copié : 1 ligne/);
      const copie = await page.evaluate(async () => {
        const item = window.__copieItems[0];
        return { html: await (await item.getType('text/html')).text(), text: await (await item.getType('text/plain')).text() };
      });
      assert.match(copie.html, /^<table[\s\S]*<th[^>]*>Dépôt<\/th><th[^>]*>Tag<\/th><th[^>]*>Date<\/th><th[^>]*>Message<\/th>/);
      assert.match(copie.html, /<td[^>]*>grp\/alpha<\/td><td[^>]*><a href="[^"]*\/-\/tags\/v1\.0\.0">v1\.0\.0<\/a><\/td><td[^>]*>01\/08\/2026 \d\d:\d\d<\/td><td[^>]*>Première livraison<\/td>/);
      assert.match(copie.text, /^Dépôt\tTag\tDate\tMessage\ngrp\/alpha\tv1\.0\.0\t01\/08\/2026 \d\d:\d\d\tPremière livraison$/);
      assert.ok(!/rc1/.test(copie.html) && !/rc1/.test(copie.text), 'la ligne masquée n’est dans aucune des deux formes');
    });

    /* Les COLONNES se masquent par l'œil de leur en-tête : hors de l'écran ET de la copie. Le choix
       survit à une nouvelle recherche (c'est une mise en forme) ; la dernière colonne visible ne se
       masque pas ; « Tout réafficher » rend lignes et colonnes. */
    test('masquer des colonnes les sort de l’écran et de la copie ; le choix survit à une recherche', async () => {
      const copier = async () => {
        await page.evaluate(() => { window.__copieItems = []; });
        await page.locator('#tagsPeriodCopy').click();
        await page.waitForFunction(() => window.__copieItems.length === 1);
        return page.evaluate(async () => {
          const item = window.__copieItems[0];
          return { html: await (await item.getType('text/html')).text(), text: await (await item.getType('text/plain')).text() };
        });
      };
      await page.locator('[data-tags-hide-col="message"]').click();
      await page.locator('#tagsPeriodBox th[data-tags-col="message"]').waitFor({ state: 'hidden' });
      await page.locator('[data-tags-hide-col="date"]').click();
      await page.locator('#tagsPeriodBox th[data-tags-col="date"]').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#tagsPeriodBox td[data-tags-col="message"]:not([hidden])').count(), 0, 'les cellules suivent l’en-tête');
      assert.match(await page.locator('#tagsPeriodHidden').innerText(), /1 ligne masquée, hors de la copie · 2 colonnes masquées : Date, Message/);

      const copie = await copier();
      assert.match(copie.text, /^Dépôt\tTag\ngrp\/alpha\tv1\.0\.0$/);
      assert.match(copie.html, /<th[^>]*>Dépôt<\/th><th[^>]*>Tag<\/th><\/tr>/);
      assert.ok(!/Message|Première livraison|01\/08\/2026/.test(copie.html), 'ni la colonne ni ses valeurs dans le HTML');

      await page.locator('[data-tags-hide-col="repo"]').click();
      await page.locator('#tagsPeriodBox th[data-tags-col="repo"]').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('[data-tags-hide-col="tag"]').isDisabled(), true, 'la dernière colonne ne se masque pas');

      await chercher('2026-07-01', '2026-08-31');
      assert.equal(await page.locator('#tagsPeriodBox th[data-tags-col="message"]').isHidden(), true, 'une nouvelle recherche garde les colonnes masquées');
      assert.equal(await page.locator('#tagsPeriodBox tbody tr:not([hidden])').count(), 2, '… mais pas les lignes');
      assert.match((await copier()).text, /^Tag\nv1\.0\.0\nv1\.0\.0-rc1$/);

      await page.locator('#tagsPeriodShowAll').click();
      await page.locator('#tagsPeriodBox th[data-tags-col="message"]').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#tagsPeriodBox th[data-tags-col]:not([hidden])').count(), 4);
      assert.equal(await page.locator('#tagsPeriodHidden').isHidden(), true);
    });

    /* « VÉRIFIER CES TAGS » : la modale « Vérifier une branche » s'ouvre sur les dépôts du tableau,
       chacun en genre TAG sur son tag — les lignes MASQUÉES restent dehors, comme pour la copie ; avec
       deux tags visibles sur un même dépôt, le plus récent est posé et la note le dit ; un dépôt du
       tableau que le vérificateur ne couvre pas est nommé, pas tu. Et « Lancer » part bien sur le tag. */
    test('« Vérifier ces tags » ouvre la modale sur les dépôts du tableau, en tag, sans les lignes masquées', async () => {
      // Un tag sur beta dans la période : beta n'est couvert par aucun vérificateur, la modale doit le dire.
      app.state.tags['grp/beta'] = [{ name: 'v2.0.0', target: beta.mainSha, message: 'Beta livrée',
        commit: { id: beta.mainSha, committed_date: '2026-08-10T10:00:00Z', author_name: 'Alice' } }];
      await chercher('2026-07-01', '2026-08-31');
      assert.equal(await page.locator('#tagsPeriodBox tbody tr').count(), 3);

      // v1.0.0 (la plus récente d'alpha) masquée : c'est rc1 qui doit partir, pas elle.
      const v1 = page.locator('#tagsPeriodBox tbody tr', { hasText: 'Première livraison' });
      await v1.locator('[data-tags-hide]').click();
      await v1.waitFor({ state: 'hidden' });
      await page.locator('#tagsPeriodVerify').click();
      await page.waitForSelector('#branchVerifyModal:not([hidden]) #branchVerifyGo:not([disabled])');
      const ligne = page.locator('#branchVerifyRows .verif-branche-row');
      assert.equal(await ligne.count(), 1, 'le vérificateur ne couvre qu’alpha');
      await page.waitForFunction(() => (document.querySelector('#branchVerifyRows .cb-search') || {}).value === 'v1.0.0-rc1');
      assert.equal(await ligne.first().locator('.vb-genre').inputValue(), 'tag');
      assert.equal(await ligne.first().locator('.vb-pick').isChecked(), true);
      assert.match(await page.locator('#branchVerifyNote').innerText(), /Hors de ce vérificateur, ne partira pas : grp\/beta/);
      await page.locator('#branchVerifyCancel').click();
      await page.waitForSelector('#branchVerifyModal', { state: 'hidden' });

      // Tout réaffiché : deux tags visibles sur alpha, le plus récent est posé et la note le dit.
      await page.locator('#tagsPeriodShowAll').click();
      await v1.waitFor({ state: 'visible' });
      await page.locator('#tagsPeriodVerify').click();
      await page.waitForSelector('#branchVerifyModal:not([hidden]) #branchVerifyGo:not([disabled])');
      await page.waitForFunction(() => (document.querySelector('#branchVerifyRows .cb-search') || {}).value === 'v1.0.0');
      assert.match(await page.locator('#branchVerifyNote').innerText(), /grp\/alpha : 2 tags dans le tableau, le plus récent est proposé \(v1\.0\.0\)/);

      // « Lancer » : c'est le TAG qui part, sur alpha seul.
      const avant = app.db.prepare('SELECT COUNT(*) c FROM verification').get().c;
      await page.locator('#branchVerifyGo').click();
      await page.waitForSelector('#branchVerifyModal', { state: 'hidden' });
      const derniere = app.db.prepare('SELECT id, targets_json t FROM verification ORDER BY id DESC LIMIT 1').get();
      assert.equal(app.db.prepare('SELECT COUNT(*) c FROM verification').get().c, avant + 1);
      const cibles = JSON.parse(derniere.t);
      assert.deepEqual(cibles.map((c) => [c.repo_id, c.tag]), [[idAlpha, 'v1.0.0']]);
      // La vérification tient le verrou du dépôt : on la laisse finir avant la suite.
      await attendreServeur(async () => {
        const { body } = await app.api('GET', `/api/verifications/${derniere.id}`);
        const { body: st } = await app.api('GET', '/api/status');
        return (body.status === 'done' || body.status === 'error') && !st.running && !st.queued;
      }, 'la vérification lancée sur le tag se termine', 120000);
      assert.equal(erreurs.length, 0, `aucune erreur JS : ${erreurs.join(' | ')}`);
    });

    /* « PRÉPARER UNE VÉRIFICATION » : la même sélection, mais GARDÉE — on passe dans Git → Vérificateur,
       la modale de préparation ouverte sur un nom tiré de la période, les dépôts du tableau cochés en
       tête, chacun en TAG sur son tag ; une ligne masquée reste dehors, deux tags sur un dépôt le disent. */
    test('« Préparer une vérification » ouvre une préparation composée des dépôts et tags du tableau', async () => {
      await chercher('2026-07-01', '2026-08-31');
      const v1 = page.locator('#tagsPeriodBox tbody tr', { hasText: 'Première livraison' });
      await v1.locator('[data-tags-hide]').click();
      await v1.waitFor({ state: 'hidden' });
      await page.locator('#tagsPeriodPrepare').click();
      await page.waitForSelector('#planVerifModal:not([hidden]) .pv-repo-row');
      assert.equal(await page.locator('#gsub-verif.active').count(), 1, 'on est passé sur Vérificateur');
      assert.equal(await page.locator('#planVerifName').inputValue(), 'Tags du 01/07/2026 au 31/08/2026');
      const rangees = page.locator('#planVerifRepos .pv-repo-row');
      const premieres = await rangees.evaluateAll((rs) => rs.slice(0, 2).map((r) => [Number(r.dataset.repo), r.querySelector('.pv-pick').checked, r.dataset.genre, r.querySelector('.cb-search').value]));
      assert.deepEqual(premieres.sort(), [[idAlpha, true, 'tag', 'v1.0.0-rc1'], [idBeta, true, 'tag', 'v2.0.0']].sort(), 'les dépôts du tableau en tête, cochés, sur leur tag — la ligne masquée dehors');
      assert.equal(await page.locator('#planVerifRepos .pv-note').count(), 0, 'un seul tag visible par dépôt : rien à dire');
      await page.locator('#planVerifCancel').click();
      await page.waitForSelector('#planVerifModal', { state: 'hidden' });

      // Tout réaffiché : deux tags sur alpha, le plus récent est posé et la note le dit.
      await allerGit('tags');
      await page.locator('#tagsPeriodShowAll').click();
      await v1.waitFor({ state: 'visible' });
      await page.locator('#tagsPeriodPrepare').click();
      await page.waitForSelector('#planVerifModal:not([hidden]) .pv-repo-row');
      await page.waitForFunction((id) => (document.querySelector(`#planVerifRepos .pv-repo-row[data-repo="${id}"] .cb-search`) || {}).value === 'v1.0.0', idAlpha);
      assert.match(await page.locator('#planVerifRepos .pv-note').innerText(), /grp\/alpha : 2 tags dans le tableau, le plus récent est proposé \(v1\.0\.0\)/);
      await page.locator('#planVerifCancel').click();
      await page.waitForSelector('#planVerifModal', { state: 'hidden' });
      await allerGit('tags');
      assert.equal(erreurs.length, 0, `aucune erreur JS : ${erreurs.join(' | ')}`);
    });

    test('une période sans tag : un vide qui le dit, sans bouton copier', async () => {
      await chercher('2026-09-01', '2026-09-30');
      assert.match(await page.locator('#tagsPeriodBox').innerText(), /Aucun tag du 01\/09\/2026 au 30\/09\/2026/);
      assert.equal(await page.locator('#tagsPeriodCopy').count(), 0);
    });

    test('dates inversées : refusé à l’écran, sans appel', async () => {
      await page.locator('#tagsPeriodFrom').fill('2026-09-30');
      await page.locator('#tagsPeriodTo').fill('2026-09-01');
      await page.locator('#tagsPeriodGo').click();
      await page.locator('#tagsPeriodBox .errbox, #tagsPeriodBox .err').first().waitFor();
      assert.match(await page.locator('#tagsPeriodBox').innerText(), /La date de début est après la date de fin/);
    });
  });

  describe('Trouver une ref', () => {
    const chercher = async (nom, type) => {
      await page.evaluate(() => { document.querySelector('#findRefBox').innerHTML = ''; });
      await page.locator('#findRefName').fill(nom);
      await page.locator('#findRefType').selectOption(type);
      await page.locator('#findRefGo').click();
      await page.waitForFunction(() => {
        const b = document.querySelector('#findRefBox');
        return b.textContent.trim() && !b.querySelector('.skeleton, .sk-line');
      });
    };

    test('un tag : le dépôt qui l’a, ses branches, et son auteur à la demande', async () => {
      await allerGit('findref');
      await chercher('v1.0.0', 'tag');
      assert.match(await page.locator('#findRefInfo').innerText(), /1 dépôt\(s\) sur 2 ont « v1\.0\.0 »/);
      const lignes = page.locator('#findRefBox tbody tr');
      assert.equal(await lignes.count(), 1);
      const texte = await lignes.first().innerText();
      assert.match(texte, /grp\/alpha/);
      assert.match(texte, /tag/);
      assert.match(await lignes.first().locator('.findref-branches').innerText(), /main/, 'la branche qui porte le tag');
      assert.equal(await page.locator('#findRefToNav').count(), 0, 'un tag ne se « positionne » pas');
      await lignes.first().locator('[data-findref-author]').click();
      await page.locator('#findRefBox .git-tagger').waitFor();
      assert.match(await page.locator('#findRefBox .git-tagger').innerText(), /Test/);
    });

    test('une branche : tous les dépôts qui la portent, et le pont vers Navigation', async () => {
      await chercher(BRANCHE, 'branch');
      assert.match(await page.locator('#findRefInfo').innerText(), /2 dépôt\(s\) sur 2/);
      assert.equal(await page.locator('#findRefBox tbody tr').count(), 2);
      assert.equal(await page.locator('#findRefToNav').count(), 1);
    });

    test('une ref inconnue : un vide qui le dit ; un dépôt injoignable : nommé', async () => {
      await chercher('zzz-nulle-part', 'both');
      assert.match(await page.locator('#findRefBox').innerText(), /Aucun dépôt avec « zzz-nulle-part »/);

      app.state.fail = { 'grp%2Fbeta/repository': { status: 500, body: { message: 'panne' } } };
      try {
        await chercher('v1.0.0', 'both');
      } finally { app.state.fail = {}; }
      assert.match(await page.locator('#findRefBox').innerText(), /1 dépôt inaccessible\s*:\s*grp\/beta/);
    });

    test('la dernière recherche est retenue au rechargement', async () => {
      await page.reload();
      await allerGit('findref');
      assert.equal(await page.locator('#findRefName').inputValue(), 'v1.0.0');
      assert.equal(await page.locator('#findRefType').inputValue(), 'both');
    });
  });

  /* Trouver une ref → agir sur les dépôts trouvés : merger la branche (vérifier, PUIS merger,
     jamais d'un seul geste) et la supprimer partout. grp/alpha merge proprement ; grp/beta a
     changé `src/app.js` sur main, que la branche touche aussi : conflit. */
  describe('Trouver une ref : merger et supprimer sur les dépôts trouvés', () => {
    const sha = (d, ref) => git(d.bare, ['rev-parse', ref]).trim();
    const ligne = (id) => page.locator(`#findRefBox tr[data-findref-branch][data-repo="${id}"]`);
    let mainAlphaAvant;

    before(() => {
      git(beta.work, ['checkout', 'main']);
      fs.writeFileSync(path.join(beta.work, 'src/app.js'), 'const a = 10;\nconst c = 3;\nmodule.exports = { a, c };\n');
      git(beta.work, ['commit', '-am', 'main bouge aussi']);
      git(beta.work, ['push', 'origin', 'main']);
      mainAlphaAvant = sha(alpha, 'main');
    });

    test('la colonne « Merger dans » pose la branche par défaut ; « Vérifier tout » ne merge rien', async () => {
      await allerGit('findref');
      await page.evaluate(() => { document.querySelector('#findRefBox').innerHTML = ''; });
      await page.locator('#findRefName').fill(BRANCHE);
      await page.locator('#findRefType').selectOption('branch');
      await page.locator('#findRefGo').click();
      await page.locator('#findRefBox [data-findref-check-all]').waitFor();
      assert.match(await page.locator('#findRefBox thead').innerText(), /Merger dans/);
      // La cible par défaut arrive après le chargement des branches de chaque dépôt.
      await page.waitForFunction(() => [...document.querySelectorAll('#findRefBox .findref-target')]
        .every((h) => h.value === 'main'));

      await page.locator('#findRefBox [data-findref-check-all]').click();
      await ligne(idAlpha).locator('[data-findref-merge]').waitFor({ timeout: 60000 });
      await ligne(idBeta).locator('.findref-ko').waitFor({ timeout: 60000 });
      assert.match(await ligne(idAlpha).innerText(), /Sans conflit/);
      assert.match(await ligne(idBeta).innerText(), /1 fichier en conflit/);
      assert.match(await ligne(idBeta).innerText(), /src\/app\.js/);
      assert.equal(await ligne(idBeta).locator('[data-findref-merge]').count(), 0, 'pas de « Merger » sur un conflit');
      assert.match(await page.locator('#findRefBox .findref-bar-sum').innerText(), /1 sans conflit · 1 en conflit/);
      await page.locator('#findRefBox [data-findref-merge-all]:not([hidden])').waitFor();
      assert.equal(sha(alpha, 'main'), mainAlphaAvant, 'vérifier ne pousse rien');
    });

    test('« Merger les lignes sans conflit » demande confirmation ; Annuler ne merge rien', async () => {
      await page.locator('#findRefBox [data-findref-merge-all]').click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      assert.match(await page.locator('#confirmBody').innerText(), /grp\/alpha : feature\/PROJ-42-ajout → main/);
      assert.doesNotMatch(await page.locator('#confirmBody').innerText(), /grp\/beta/);
      await page.locator('#confirmCancel').click();
      await page.locator('#confirmModal').waitFor({ state: 'hidden' });
      assert.equal(sha(alpha, 'main'), mainAlphaAvant);
    });

    test('le second clic, « Merger dans main », merge et pousse', async () => {
      await ligne(idAlpha).locator('[data-findref-merge]').click();
      await ligne(idAlpha).getByText(/Mergé dans main/).waitFor({ timeout: 60000 });
      assert.notEqual(sha(alpha, 'main'), mainAlphaAvant);
      // La branche est désormais contenue dans main : `--is-ancestor` répond 0, sinon `git` lève.
      git(alpha.bare, ['merge-base', '--is-ancestor', alpha.branchSha, 'main']);
      assert.equal(sha(beta, 'main'), git(beta.work, ['rev-parse', 'main']).trim(), 'beta, en conflit, n’a pas bougé');
    });

    test('la corbeille d’une ligne ne supprime la branche que sur CE dépôt', async () => {
      const JETABLE = 'tmp/a-jeter';
      for (const [p, d] of [['grp/alpha', alpha], ['grp/beta', beta]]) {
        app.state.branches[p].push({ name: JETABLE, default: false, protected: false, merged: false,
          commit: { id: d.mainSha, committed_date: '2026-08-01T10:00:00Z', author_name: 'Alice' } });
      }
      await page.evaluate(() => { document.querySelector('#findRefBox').innerHTML = ''; });
      await page.locator('#findRefName').fill(JETABLE);
      await page.locator('#findRefGo').click();
      await ligne(idBeta).locator('[data-findref-delete-row]').waitFor();
      await ligne(idBeta).locator('[data-findref-delete-row]').click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      assert.match(await page.locator('#confirmText').innerText(), /sur 1 dépôt/);
      assert.match(await page.locator('#confirmBody').innerText(), /grp\/beta/);
      assert.doesNotMatch(await page.locator('#confirmBody').innerText(), /grp\/alpha/);
      await page.locator('#confirmOk').click();
      // La recherche relancée en fin de job ne trouve plus que grp/alpha.
      await page.waitForFunction(() => document.querySelectorAll('#findRefBox tr[data-findref-branch]').length === 1
        && !document.querySelector('#findRefBox [data-findref-delete][disabled]'), null, { timeout: 60000 });
      assert.equal(await ligne(idAlpha).count(), 1);
      assert.ok(!app.state.branches['grp/beta'].some((b) => b.name === JETABLE), 'supprimée sur grp/beta');
      assert.ok(app.state.branches['grp/alpha'].some((b) => b.name === JETABLE), 'gardée sur grp/alpha');
    });

    test('« Supprimer la branche » : aperçu par dépôt, confirmation, puis supprimée partout', async () => {
      await page.evaluate(() => { document.querySelector('#findRefBox').innerHTML = ''; });
      await page.locator('#findRefName').fill(BRANCHE);
      await page.locator('#findRefGo').click();
      await page.locator('#findRefBox [data-findref-delete]').waitFor();
      await page.locator('#findRefBox [data-findref-delete]').click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      const corps = await page.locator('#confirmBody').innerText();
      assert.match(corps, /grp\/alpha/);
      assert.match(corps, /grp\/beta/);
      assert.match(await page.locator('#confirmText').innerText(), /sur 2 dépôts/);
      await page.locator('#confirmOk').click();
      // L'effet côté forge, puis la recherche relancée par l'écran qui ne trouve plus rien.
      await page.waitForFunction(() => /Aucun dépôt avec/.test(document.querySelector('#findRefBox').textContent), null, { timeout: 60000 });
      for (const p of ['grp/alpha', 'grp/beta']) {
        assert.ok(!app.state.branches[p].some((b) => b.name === BRANCHE), `${p} n’a plus la branche`);
      }
    });
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
