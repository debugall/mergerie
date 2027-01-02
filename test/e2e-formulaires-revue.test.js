'use strict';
/* LES FORMULAIRES, APRÈS LA DEUXIÈME REVUE DESIGN.
 *
 * Cette revue-là ne parlait pas de couleurs : elle disait qu'un formulaire ne dit pas ce qu'il
 * fait. Chaque test ci-dessous fixe une de ses conclusions à un fait vérifiable à l'écran —
 * l'ordre des champs, le mot du bouton, l'endroit où l'erreur se pose, ce qui reste atteignable
 * au clavier. Ce sont des faits d'INTERFACE : ils tiennent dans un navigateur, pas dans l'API.
 *
 * Un seul `startApp()` : le harnais démarre le serveur EN PROCESSUS, un second appel dans le
 * même fichier attend un « listening » qui ne viendra jamais.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels, attendreServeur } = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();
const ATTENTE = 20000;

describe('Formulaires — deuxième revue design', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repoId; let mrId;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    app.state.mrs['groupe/api-core'] = [{
      iid: 42, title: 'Ajoute /health', state: 'opened',
      source_branch: 'feature/health', target_branch: 'main',
      web_url: 'https://gitlab.test/groupe/api-core/-/merge_requests/42',
      sha: 'aaaa', created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: 'bbbb', start_sha: 'bbbb', head_sha: 'aaaa' },
    }];
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: 'https://gitlab.test/groupe/api-core.git', project: 'groupe/api-core' })).body.id;
    await app.api('POST', '/api/repos', { url: 'https://gitlab.test/groupe/webapp.git', project: 'groupe/webapp' });
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body[0].id;
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 950 } });
    await afficherMenusOptionnels(page);
    page.on('pageerror', (e) => erreurs.push(String(e)));
    await page.goto(app.base);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  /* ---------- La modale de session ---------- */

  /* Chaque test part d'un écran propre : une assertion qui casse ne doit pas laisser une modale
     ouverte au suivant, qui échouerait alors pour une autre raison que la sienne — et le
     diagnostic porterait sur le mauvais écran. */
  async function ecranPropre() {
    await page.evaluate(() => {
      document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
      // Le toast de SUCCÈS du test précédent vit 3,5 s : sans ça, il se compte dans le suivant.
      document.querySelectorAll('.toast').forEach((t) => t.remove());
      /* …ET LE PANNEAU DE JOB. « Créer et lancer » laisse tourner une session sur un dépôt
         injoignable : elle FINIT EN ERREUR, et un job en erreur ne se replie jamais tout seul
         — c'est voulu, on doit pouvoir lire l'erreur. Le panneau survit donc d'un test au
         suivant, flotte au-dessus de la fin de chaque page et intercepte les clics visant le
         pied du formulaire des Réglages. Mesuré : bouton 769→801, panneau 787→958. */
      const p = document.querySelector('#logPanel');
      if (p) p.hidden = true;
    });
  }

  /* Attendre une CONDITION DU SERVEUR depuis le test, jamais depuis la page : un prédicat
     `async` passé à `page.waitForFunction` n'est jamais attendu par Playwright. */
  async function attendre(cond, quoi, ms = ATTENTE) {
    const fin = Date.now() + ms;
    for (;;) {
      const v = await cond();
      if (v) return v;
      if (Date.now() > fin) throw new Error(`délai dépassé : ${quoi}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async function ouvrirSession(kind = 'code') {
    await ecranPropre();
    await page.click('nav button[data-tab="task"]');
    await ongletSessions(page, kind);
    await page.click('#btnNewTask');
    await page.waitForSelector('#taskModal:not([hidden])', { timeout: ATTENTE });
  }
  async function fermerSession() {
    await page.click('#taskCancel');
    await page.waitForFunction(() => document.querySelector('#taskModal').hidden, null, { timeout: ATTENTE });
  }

  test('le nom et le commit ouvrent le formulaire, le curseur est déjà sur la demande', async () => {
    await ouvrirSession('code');
    /* Le pied de la modale (`.modal-actions`) vit dans le formulaire : on regarde les CHAMPS. */
    // `.task-tete` n'est qu'une enveloppe (libellé et message de commit côte à côte) : on lit ce qu'elle contient.
    const ordre = await page.$$eval('#taskForm > *:not(.modal-actions)', (els) => els.filter((e) => !e.hidden)
      .flatMap((e) => (e.classList.contains('task-tete') ? [...e.children].filter((x) => !x.hidden) : [e]))
      .map((e) => e.id || ((e.querySelector('textarea, input, select') || {}).name) || e.tagName));
    assert.deepEqual(ordre.slice(0, 3), ['label', 'taskCommitRow', 'prompt'], 'le libellé et le message de commit ouvrent le formulaire');
    assert.ok(ordre.indexOf('taskReposWrap') > ordre.indexOf('prompt'), 'le bloc des projets vient APRÈS le prompt');
    /* Les pièces jointes enrichissent la DEMANDE : elles se lisent avec elle, avant les dépôts — et non au milieu
       de ce qui se passe une fois le code écrit. */
    assert.ok(ordre.indexOf('taskImages') > ordre.indexOf('prompt') && ordre.indexOf('taskImages') < ordre.indexOf('taskReposWrap'),
      'les pièces jointes suivent la demande, avant les dépôts');
    assert.ok(ordre.indexOf('taskGrpApres') > ordre.indexOf('taskReposWrap'), 'ce qui se passe une fois le code écrit vient après les dépôts');
    assert.equal(ordre[ordre.length - 1], 'taskAdvanced', 'l’avancé ferme le formulaire');
    assert.equal(await page.evaluate(() => document.activeElement.name), 'prompt');
    await fermerSession();
  });

  test('la chaîne de validation est un bloc encadré : ses cases ne se lisent pas dans la foulée de celles de la session', async () => {
    await ouvrirSession('code');
    const cadre = (sel) => page.locator(sel).evaluate((e) => { const c = getComputedStyle(e); return c.borderTopStyle !== 'none' && parseFloat(c.borderTopWidth) > 0; });
    assert.equal(await cadre('#taskChaineBox'), true, 'la chaîne a son cadre');
    assert.equal(await cadre('#taskChaineList'), true, 'la liste des vérificateurs a sa boîte');
    // Ce qui ne vaut que pour la chaîne est dedans ; les décisions de la session, dehors.
    assert.equal(await page.locator('#taskChaineBox #taskChaineScenRow').count(), 1);
    assert.equal(await page.locator('#taskChaineBox #taskChaineSkillRow').count(), 1);
    for (const n of ['review_after', 'converge_after', 'auto_push', 'commit_message']) {
      assert.equal(await page.locator(`#taskChaineBox [name="${n}"]`).count(), 0, `${n} hors du cadre de la chaîne`);
    }
    await fermerSession();
  });

  test('l’avancé groupe les champs qu’on ne touche pas, replié ; la question de l’IA reste dehors', async () => {
    await ouvrirSession('code');
    /* REGROUPÉS ET REPLIÉS. Ils ferment le formulaire sous un titre qui dit ce qu'ils sont, et
       le bloc démarre fermé : le formulaire tient à l'écran, un clic déplie. La case « l'IA peut
       poser une question » n'en fait plus partie — c'est une décision de chaque session, pas un
       réglage qu'on cherche. */
    assert.equal(await page.locator('#taskAdvanced').evaluate((e) => e.open), false,
      'replié par défaut : le formulaire tient à l’écran, un clic déplie');
    const dedans = await page.$$eval('#taskAdvanced input, #taskAdvanced textarea',
      (els) => els.map((e) => e.name).filter(Boolean));
    assert.deepEqual(dedans, ['session_id']);
    // Le message de commit se décide avec la session : sous les yeux, à côté du push.
    assert.equal(await page.locator('#taskForm [name="commit_message"]').isVisible(), true, 'le message de commit est hors de l’accordéon');
    assert.equal(await page.locator('#taskForm [name="ask_questions"]').isVisible(), true,
      'la case est sous les yeux, hors de l’accordéon');
    await page.locator('#taskAdvanced > summary').click();
    await page.waitForSelector('#taskAdvanced [name="session_id"]', { state: 'visible' });
    await fermerSession();
  });

  test('un verbe par effet, et le même pied dans les quatre saveurs', async () => {
    /* Deux saveurs sur quatre n'offraient AUCUN lancement : on créait, on fermait, on
       retrouvait la carte dans Dev IA, on cliquait « Lancer ». Le parcours principal doit
       tenir en un geste — et le second bouton dit exactement ce qu'il fait de moins. */
    for (const kind of ['code', 'explore', 'local', 'ask']) {
      await ouvrirSession(kind);
      assert.deepEqual(await page.$$eval('#taskModal .modal-actions button',
        (els) => els.filter((e) => !e.hidden).map((e) => e.textContent.trim())),
      ['Annuler', 'Créer sans lancer', 'Créer et lancer'],
      `${kind} : le même effet porte le même mot, quelle que soit la saveur`);
      assert.equal(await page.locator('#taskSubmit').evaluate((e) => e.classList.contains('btn-primary')), true,
        `${kind} : c’est le lancement qui est le geste principal`);
      await fermerSession();
    }
  });

  test('« Créer et lancer » lance vraiment une session de codage', async () => {
    /* Le libellé promet deux effets : le test les constate tous les deux côté serveur — la
       session existe, et un job la fait tourner. Lire le toast prouverait le toast. */
    await ouvrirSession('code');
    await page.fill('#taskForm textarea[name="prompt"]', 'ajoute un endpoint /health');
    await page.fill('#targetRows .target-row input.t-branch', 'ai/health');
    await page.click('#taskSubmit');
    await page.waitForFunction(() => document.querySelector('#taskModal').hidden, null, { timeout: ATTENTE });

    const creee = await attendre(async () => {
      const r = await app.api('GET', '/api/tasks');
      return (r.body || []).find((t) => /health/.test(t.prompt || ''));
    }, 'la session est créée');
    await attendre(async () => {
      const r = await app.api('GET', `/api/tasks/${creee.id}`);
      // « new » = créée et jamais lancée : c'est exactement ce que le bouton promet d'éviter.
      return r.body && r.body.status !== 'new';
    }, 'elle est partie sans qu’on ait à la relancer depuis sa carte');
  });

  test('« Converger » quitte le pied et devient une case qui dit son seuil', async () => {
    await ouvrirSession('code');
    assert.equal(await page.locator('#taskConverge').count(), 0, 'plus de second bouton primaire');
    const libelle = await page.locator('#taskConvergeLbl').textContent();
    assert.match(libelle, /8\/10/, 'le seuil par défaut est annoncé');
    assert.match(libelle, /3 passes/, 'le plafond de passes aussi');
    assert.equal(await page.locator('#taskConvergeRow').evaluate((e) => e.hidden), false);
    await fermerSession();
  });

  test('les ⓘ ne sont plus des arrêts de tabulation, et leur bulle n’ouvre que sur eux', async () => {
    await ouvrirSession('code');
    assert.equal(await page.$$eval('#taskModal .hint',
      (els) => els.filter((e) => e.offsetParent !== null && e.tabIndex >= 0).length), 0,
    'seize arrêts pour huit champs : les ⓘ sortent du parcours');

    /* CLIQUER DANS UN CHAMP N'OUVRE RIEN. Une version montrait la bulle au focus du champ pour
       compenser les icônes sorties du parcours : elle s'affichait par-dessus le champ qu'on
       venait de cliquer, masquant ce qu'on allait y écrire. */
    await page.click('#taskForm textarea[name="prompt"]');
    assert.equal(await page.locator('#tip').evaluate((e) => e.classList.contains('on')), false,
      'la bulle ne s’ouvre pas sur un champ qu’on vient de cliquer');

    // …et le survol de l'ⓘ, lui, l'ouvre toujours.
    await page.locator('#taskForm label:has(textarea[name="prompt"]) .hint').hover();
    await page.waitForFunction(() => {
      const t = document.querySelector('#tip');
      return t && t.classList.contains('on') && t.textContent.trim().length > 0;
    }, null, { timeout: ATTENTE });
    await fermerSession();
  });

  /* ---------- Réglages → Merge Request ---------- */

  async function ouvrirReglages(sub) {
    await ecranPropre();
    await page.click('nav button[data-tab="admin"]');
    await page.click(`button[data-sub="${sub}"]`);
    await page.waitForFunction((s) => document.querySelector(`#sub-${s}`).classList.contains('active'),
      sub, { timeout: ATTENTE });
  }

  test('neuf réglages en vrac deviennent quatre groupes titrés', async () => {
    await ouvrirReglages('mr');
    const ordre = await page.$$eval('#sub-mr > .form > *',
      (els) => els.map((e) => (e.tagName === 'H3' ? `# ${e.textContent}` : ((e.querySelector('input, select, textarea') || {}).name || e.tagName))));
    assert.deepEqual(ordre, [
      '# Review', 'review_explain', 'review_check_findings', 'review_severity_notes', 'review_session_context', 'review_security',
      // La signature des reviews publiées : la case (décochée par défaut), puis son texte.
      'review_signature', 'review_signature_text',
      // La carte des entités (sem) : l'interrupteur, puis le chemin du binaire et son bouton Tester, puis
      // l'avertissement « clone partiel » (P, caché tant que les deux cases ne sont pas cochées).
      'sem_enabled', 'sem_bin', 'P', 'auto_post_review', 'auto_post_blocking_only', 'auto_post_review_link',
      'review_link_template',
      /* L'EXÉCUTANT FERME LE GROUPE : il dit QUI fait tourner les deux automatismes juste
         au-dessus, et le `P` qui suit est l'avertissement affiché quand ils sont cochés sans
         personne pour les exécuter. */
      '# Automatisation', 'auto_refresh_minutes', 'stale_mr_days', 'auto_review_new', 'review_auto_max', 'auto_rereview_stale',
      'auto_runner', 'P',
      // Les croisements : l'interrupteur, son plafond juste dessous, puis le croisement entre cibles.
      '# Découverte', 'mr_files_enabled', 'mr_files_max', 'mr_files_cross_targets', 'mr_commits_enabled', 'P',
      // Les retouches après merge : l'interrupteur, puis ses trois nombres (fenêtre, minimum, plafond).
      'fix_links_enabled', 'fix_window_days', 'fix_min_lines', 'fix_links_max',
      // Les tests touchés : l'interrupteur, la note de dépendance (P), le seuil, puis les deux zones de motifs.
      'tests_touched_enabled', 'P', 'tests_touched_min_code', 'test_patterns', 'neutral_patterns',
      // Les dépendances ajoutées : l'interrupteur, puis la zone des motifs de manifestes.
      'deps_enabled', 'manifest_patterns',
      /* Le contrôle au registre : UN bloc indenté sous « Afficher les dépendances », dont il dépend (il se
         grise avec elle) ; son premier champ est l'interrupteur. */
      'registry_enabled',
      '# Convergence', 'converge_threshold', 'converge_max_passes',
    ], 'l’interrupteur et son plafond ne sont plus séparés par un autre réglage');
    /* Dans le bloc : le titre, l'interrupteur, la liste des hôtes (P), la note de dépendance (P), le seuil,
       le plafond, les motifs privés, les URL de ce poste. */
    const registre = await page.$$eval('#registryZone > *',
      (els) => els.map((e) => (e.tagName === 'H3' ? `# ${e.textContent}` : ((e.querySelector('input, select, textarea') || {}).name || e.tagName))));
    assert.deepEqual(registre, ['# Contrôle au registre', 'registry_enabled', 'P', 'P', 'registry_recent_days', 'registry_max', 'private_patterns', 'registry_urls']);
    assert.ok(await page.$eval('#registryZone', (e) => e.classList.contains('sous-reglage')), 'indenté sous sa case parente');
  });

  /* LE CHOIX DE LA FORME : le rapport, ou son lien. La ligne ne s'affiche qu'avec un dépôt de
     données — sans lui il n'y aurait nulle part où pointer —, et elle suit la case du dessus.
     Et surtout elle S'ENREGISTRE : un champ ajouté au HTML sans sa ligne dans la liste blanche
     s'affiche, se coche, et n'est jamais sauvegardé. C'est le formulaire qu'on éprouve ici, pas
     l'API — passer par l'API prouverait l'API. */
  test('« publier le lien » n’apparaît qu’avec un dépôt de données, et s’enregistre depuis le formulaire', async () => {
    await ouvrirReglages('mr');
    await page.locator('[form="configForm"][name="auto_post_review"]').check();
    await page.waitForFunction(() => !document.querySelector('#autoPostBlockingRow').hidden);
    assert.equal(await page.locator('#autoPostLinkRow').isVisible(), false,
      'sans dépôt de données, la ligne ne prend pas de place : elle n’aurait pas d’adresse où pointer');

    /* L'équipe se donne un dépôt de données : la ligne apparaît. `auto_post_review` part avec —
       la case cochée plus haut ne l'a pas été DANS LA BASE, et le rechargement qui suit repart
       de ce que le serveur a. */
    await app.api('PUT', '/api/config', {
      data_repo_url: 'https://gitlab.test/eq/mergerie-data.git', auto_post_review: '1',
    });
    await page.reload();
    await ouvrirReglages('mr');
    await page.waitForFunction(() => {
      const r = document.querySelector('#autoPostLinkRow');
      return r && !r.hidden;
    }, null, { timeout: ATTENTE });

    /* Le gabarit du commentaire n'apparaît qu'avec la case : un champ de texte inutile coûte
       plus cher qu'une case inutile. */
    assert.equal(await page.locator('#reviewLinkTemplateRow').isVisible(), false,
      'pas de gabarit tant qu’aucun lien ne part');
    await page.locator('[form="configForm"][name="auto_post_review_link"]').check();
    await page.waitForFunction(() => !document.querySelector('#reviewLinkTemplateRow').hidden);
    /* CE QUI PARTIRA SI ON N'ÉCRIT RIEN : le champ vide le MONTRE, il ne le fait pas deviner. */
    assert.match(await page.locator('[form="configForm"][name="review_link_template"]').getAttribute('placeholder'),
      /\{url\}|https?:/, 'le champ vide montre le message livré');

    /* Les variables sont écrites SOUS le champ — on les consulte en tapant, pas en survolant. */
    const vars = await page.locator('#reviewLinkVars').innerText();
    for (const v of ['{url}', '{note}', '{v}', '{iid}', '{project}', '{title}', '{blockers}', '{majors}', '{minors}']) {
      assert.ok(vars.includes(v), `${v} figure dans la liste sous le champ : ${vars}`);
    }
    assert.ok(await page.locator('#reviewLinkVars').isVisible(), 'la liste est visible avec le champ');
    await page.locator('[form="configForm"][name="review_link_template"]').fill('Rapport de review : {url}');
    await page.locator('#sub-mr button[type="submit"][form="configForm"]').first().click();
    await attendreServeur(async () => (await app.api('GET', '/api/config')).body.auto_post_review_link === '1',
      'la case cochée arrive en base', ATTENTE);
    assert.equal((await app.api('GET', '/api/config')).body.review_link_template, 'Rapport de review : {url}',
      'et le gabarit avec elle');

    // …et elle revient cochée : ce qui est enregistré est aussi ce qui est relu.
    await page.reload();
    await ouvrirReglages('mr');
    await page.waitForFunction(() => {
      const c = document.querySelector('#configForm') && document.querySelector('#configForm').auto_post_review_link;
      return c && c.checked;
    }, null, { timeout: ATTENTE });

    /* UN GABARIT SANS {url} EST REFUSÉ, et l'écran le dit — sinon le commentaire annoncerait
       un rapport sans dire où il est, sur les merge requests de toute l'équipe. */
    await page.locator('[form="configForm"][name="review_link_template"]').fill('Le rapport est prêt.');
    await page.locator('#sub-mr button[type="submit"][form="configForm"]').first().click();
    await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')]
      .some((t) => /url/i.test(t.textContent)), null, { timeout: ATTENTE });
    assert.equal((await app.api('GET', '/api/config')).body.review_link_template, 'Rapport de review : {url}',
      'le refus n’écrase pas le gabarit qui marchait');
    /* LE CHAMP FAUTIF RESTE VISIBLE, cases décochées ou non : c'est lui qui bloque
       l'enregistrement de tout le formulaire, le cacher enfermerait dehors. */
    await page.locator('[form="configForm"][name="auto_post_review_link"]').uncheck();
    assert.equal(await page.locator('#reviewLinkTemplateRow').isVisible(), true,
      'un gabarit refusé ne se cache pas : on doit pouvoir le corriger');
    await page.locator('[form="configForm"][name="review_link_template"]').fill('');

    // On repose le décor : les tests suivants n'ont pas demandé un dépôt de données.
    await app.api('PUT', '/api/config', {
      auto_post_review: '0', auto_post_review_link: '0', data_repo_url: '', review_link_template: '',
    });
  });

  /* La passe sécurité : décochée par défaut, cochée depuis l'écran, enregistrée, et relue cochée. */
  test('« Passe sécurité » s’enregistre depuis le formulaire et revient cochée', async () => {
    await ouvrirReglages('mr');
    const caseSecu = page.locator('#sub-mr input[name="review_security"]');
    assert.equal(await caseSecu.isChecked(), false, 'décochée par défaut');
    await caseSecu.click();
    await page.locator('#sub-mr button[type="submit"][form="configForm"]').first().click();
    await attendreServeur(async () => (await app.api('GET', '/api/config')).body.review_security === '1',
      'le serveur a enregistré la passe sécurité', ATTENTE);
    await page.reload();
    await ouvrirReglages('mr');
    await page.waitForFunction(() => document.querySelector('#sub-mr input[name="review_security"]').checked, null, { timeout: ATTENTE });
    await page.locator('#sub-mr input[name="review_security"]').click();
    await page.locator('#sub-mr button[type="submit"][form="configForm"]').first().click();
    await attendreServeur(async () => (await app.api('GET', '/api/config')).body.review_security === '0',
      'décochée à nouveau', ATTENTE);
  });

  test('chaque template de prompt liste SES variables sous son champ, celles que le serveur remplit', async () => {
    await ouvrirReglages('mr');
    await page.locator('#sub-mr details.prompt-templates > summary').click();
    const attendues = {
      prompt_review: ['{source}', '{target}', '{project}', '{title}', '{description}', '{diff_file}', '{lines_file}', '{out_file}'],
      prompt_explain: ['{source}', '{target}', '{diff_file}', '{out_file}'],
      prompt_fix: ['{source}', '{target}', '{report}'],
    };
    for (const [champ, vars] of Object.entries(attendues)) {
      const ligne = page.locator(`#sub-mr textarea[name="${champ}"] ~ .template-vars`);
      await ligne.waitFor({ state: 'visible' });
      const texte = await ligne.innerText();
      for (const v of vars) assert.ok(texte.includes(v), `${champ} : ${v} figure sous le champ : ${texte}`);
    }
    // Les variables d'un autre gabarit ne s'y glissent pas : {report} n'est rempli que pour la correction.
    assert.ok(!(await page.locator('#sub-mr textarea[name="prompt_review"] ~ .template-vars').innerText()).includes('{report}'));
    assert.equal(await page.locator('#sub-mr textarea[name="prompt_modify"]').count(), 0, 'le gabarit de modification, lu nulle part, a disparu');

    /* CE QUI PART QUAND LE CHAMP EST VIDE : le texte livré, montré en grisé — le même que le serveur emploie. */
    const defauts = (await app.api('GET', '/api/config')).body.prompt_defaults;
    await app.api('PUT', '/api/config', { prompt_fix: '' });
    await page.reload();
    await ouvrirReglages('mr');
    await page.locator('#sub-mr details.prompt-templates > summary').click();
    const fix = page.locator('#sub-mr textarea[name="prompt_fix"]');
    await page.waitForFunction((d) => {
      const t = document.querySelector('#sub-mr textarea[name="prompt_fix"]');
      return t && t.placeholder === d;
    }, defauts.prompt_fix, { timeout: ATTENTE });
    assert.equal(await fix.inputValue(), '', 'le champ reste vide : le défaut est montré, pas écrit');
    assert.match(defauts.prompt_fix, /\{report\}/);

    /* « Rétablir le défaut » recopie le texte, comme une saisie : non enregistré tant qu'on n'enregistre pas. */
    await page.locator('#sub-mr [data-prompt-defaut="prompt_fix"]').click();
    assert.equal(await fix.inputValue(), defauts.prompt_fix);
    await page.waitForFunction(() => /non enregistr|unsaved/i.test(document.querySelector('#configInfoMr').textContent), null, { timeout: ATTENTE });
    await page.locator('#sub-mr button[type="submit"][form="configForm"]').first().click();
    await attendreServeur(async () => (await app.api('GET', '/api/config')).body.prompt_fix === defauts.prompt_fix,
      'le défaut rétabli arrive en base', ATTENTE);
    await page.locator('#sub-mr details.prompt-templates > summary').click();
  });

  /* LE TEXTE PAR DÉFAUT SOUS CHAQUE GABARIT : ce qu'on perd en le remplaçant se lit sans vider le champ, et l'écart dit
     si le texte saisi en diffère. */
  /* LES VARIABLES INDISPENSABLES : un gabarit sans `{diff_file}` ou `{report}` ne marche pas, il est refusé à
     l'enregistrement — réglages et groupes — avec le champ et la variable ; rien n'est écrit. */
  test('un gabarit sans sa variable obligatoire est refusé, dans les réglages comme dans un groupe', async () => {
    const avant = (await app.api('GET', '/api/config')).body.prompt_fix;
    const r = await app.api('PUT', '/api/config', { prompt_fix: 'Corrige tout.' });
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.error, /Prompt correction.*\{report\}/);
    assert.equal((await app.api('GET', '/api/config')).body.prompt_fix, avant, 'rien d’écrit');
    const g = await app.api('POST', '/api/repo-groups', { name: 'Sans diff', prompt_review: 'Relis vite.' });
    assert.equal(g.status, 400, g.text);
    assert.match(g.body.error, /Prompt review.*\{diff_file\}/);
    assert.equal((await app.api('PUT', '/api/config', { prompt_fix: '' })).status, 200, 'vide : le défaut vaut');
    assert.equal((await app.api('PUT', '/api/config', { prompt_fix: avant })).status, 200);
  });

  test('sous chaque gabarit, le texte par défaut se déplie, et l’écart suit la saisie', async () => {
    await ouvrirReglages('mr');
    const defauts = (await app.api('GET', '/api/config')).body.prompt_defaults;
    // Le texte éditable livré, sans ce que Mergerie ajoute hors du champ : « Rétablir le défaut » ne doit pas les y recopier.
    assert.doesNotMatch(defauts.prompt_fix, /Corrige le CODE|Fix the CODE/);
    assert.doesNotMatch(defauts.prompt_review, /Règles toujours appliquées|Rules always applied/);
    await page.locator('#sub-mr details.prompt-templates > summary').click();
    for (const champ of ['prompt_review', 'prompt_explain', 'prompt_fix']) {
      const d = page.locator(`#sub-mr [data-prompt-defaut-texte="${champ}"][data-prompt-form="configForm"]`);
      await d.locator('summary').click();
      assert.equal(await d.locator('pre').textContent(), defauts[champ], champ);
    }
    const d = page.locator('#sub-mr [data-prompt-defaut-texte="prompt_fix"]');
    const fix = page.locator('#sub-mr textarea[name="prompt_fix"]');
    await page.waitForFunction(() => /identique|same/.test(document.querySelector('#sub-mr [data-prompt-defaut-texte="prompt_fix"] .reglages-prompt-ecart').textContent), null, { timeout: ATTENTE });
    await fix.fill(`${defauts.prompt_fix} Sois bref.`);
    assert.match(await d.locator('.reglages-prompt-ecart').textContent(), /en diffère|differs/);
    await page.locator('#sub-mr [data-prompt-defaut="prompt_fix"]').click();
    assert.match(await d.locator('.reglages-prompt-ecart').textContent(), /identique|same/);
    await page.locator('#sub-mr details.prompt-templates > summary').click();
  });

  test('le plafond des reviews auto est indenté sous sa case, et éteint avec elle', async () => {
    await ouvrirReglages('mr');
    const lire = () => page.locator('#reviewAutoMaxRow').evaluate((e) => ({
      indente: e.classList.contains('sous-reglage'),
      eteint: e.classList.contains('is-off'),
      desactive: e.querySelector('input').disabled,
    }));
    const coche = await page.locator('#sub-mr input[name="auto_review_new"]').isChecked();
    if (coche) await page.click('#sub-mr input[name="auto_review_new"]');
    assert.deepEqual(await lire(), { indente: true, eteint: true, desactive: true },
      'un plafond sans automatisme ne veut rien dire');
    await page.click('#sub-mr input[name="auto_review_new"]');
    assert.deepEqual(await lire(), { indente: true, eteint: false, desactive: false });
  });

  test('le plafond des vérifications a rejoint son interrupteur, dans Vérificateurs', async () => {
    assert.equal(await page.locator('#sub-mr input[name="verif_auto_max"]').count(), 0,
      'il n’est plus dans Merge Request');
    await ouvrirReglages('verifiers');
    await page.waitForFunction(() => {
      const c = document.querySelector('#sub-verifiers input[name="verif_auto_max"]');
      return c && c.value !== '';
    }, null, { timeout: ATTENTE });
    assert.equal(await page.locator('#sub-verifiers input[name="verif_auto_max"]').inputValue(), '5',
      'et il affiche la valeur du serveur, pas un champ vide');
  });

  test('« modifications non enregistrées » suit d’un sous-onglet à l’autre, et s’efface à l’enregistrement', async () => {
    await ouvrirReglages('mr');
    await page.fill('#sub-mr input[name="converge_max_passes"]', '4');
    await page.waitForFunction(() => document.querySelector('#configInfoMr').textContent.includes('non enregistr'),
      null, { timeout: ATTENTE });
    await ouvrirReglages('jiracfg');
    assert.match(await page.locator('#configInfoJira').textContent(), /non enregistr/,
      'changer de sous-onglet ne fait pas disparaître l’avertissement');
    await ouvrirReglages('mr');
    assert.equal(await page.locator('#sub-mr input[name="converge_max_passes"]').inputValue(), '4',
      'et la valeur tapée n’est pas écrasée par le serveur au retour');
    await page.click('#sub-mr .form-actions button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#configInfoMr').textContent.includes('non enregistr'),
      null, { timeout: ATTENTE });
    const c = await app.api('GET', '/api/config');
    assert.equal(String(c.body.converge_max_passes), '4', 'et c’est bien parti au serveur');
  });

  /* ---------- Les formulaires de connexion ---------- */

  test('le bouton « tester » a une garde à vide, sous le champ (celui de Jenkins : dans le dépôt du plugin)', async () => {
    await ouvrirReglages('gitcfg');
    await page.fill('[name="gitlab_url"]', '');
    await page.click('#btnTestGitlab');
    await page.waitForSelector('#sub-gitcfg .field-error', { timeout: ATTENTE });
    assert.match(await page.locator('#sub-gitcfg .field-error').first().textContent(), /URL GitLab/);
    assert.equal(await page.locator('.toast.err').count(), 0, 'une erreur de champ n’est pas un toast');

  });

  test('Entrée enregistre, et le dit', async () => {
    /* Les champs de réglages vivent HORS de #configForm (attribut `form=`), et son bouton
       « Enregistrer » aussi : le navigateur ne trouvait alors aucun bouton par défaut, et la
       soumission implicite n'arrivait jamais. On tapait son jeton, on appuyait sur Entrée, et
       il ne se passait rien — ni enregistrement, ni message. */
    const marque = `${app.gitlabUrl}/sous-chemin`;
    await ouvrirReglages('gitcfg');
    await page.fill('[name="gitlab_url"]', marque);
    await page.press('[name="gitlab_url"]', 'Enter');
    await page.waitForFunction(() => /enregistr/i.test(document.querySelector('#configInfoGit').textContent),
      null, { timeout: ATTENTE });
    const c = await app.api('GET', '/api/config');
    assert.equal(c.body.gitlab_url, marque, 'la valeur est bien partie, pas seulement affichée');
    await app.configure();                 // on rend le décor tel qu'on l'a trouvé
  });

  test('les jetons refusent l’autocomplétion et les champs d’une connexion sont marqués', async () => {
    await ouvrirReglages('jiracfg');
    /* CHAQUE jeton, pas un compte figé : la liste s'allonge, et figer un compte transformait
       l'ajout d'un secret en échec de test au lieu de rester ce qu'il doit être — la même
       exigence appliquée à un champ de plus. */
    const auto = await page.$$eval('[form="configForm"][type="password"]', (els) => els.map((e) => e.autocomplete));
    assert.ok(auto.length >= 4, `${auto.length} champs de jeton trouvés`);
    assert.deepEqual([...new Set(auto)], ['off'], 'aucun jeton ne s’autocomplète');
    assert.deepEqual(await page.$$eval('#sub-jiracfg .req', (els) => els.map((e) => e.textContent)),
      ['URL Jira', 'Email Jira', 'Jeton d’API Jira'.replace('’', "'")]);
  });

  /* ---------- Un geste, un mot, une porte ---------- */

  test('le badge de verdict est un bouton, atteignable au clavier, qui annonce sa porte', async () => {
    /* Un verdict rendu, posé directement en base : ce test porte sur le BADGE, pas sur le
       moteur de vérification — que six autres fichiers éprouvent déjà de bout en bout. */
    const now = new Date().toISOString();
    app.db.prepare(`INSERT INTO verification
      (verifier_name, status, verdict, targets_json, head_run_json, created_at, finished_at)
      VALUES (?, 'done', 'verified_fail', ?, ?, ?, ?)`)
      .run('tests unitaires', JSON.stringify([{ repo_id: repoId, mr_id: mrId }]),
        JSON.stringify({ failed: ['t1'] }), now, now);

    await page.goto(app.base);
    /* Le dernier onglet visité est mémorisé dans le navigateur : un rechargement ne revient
       pas forcément sur Reviews. On y va. */
    await page.click('nav button[data-tab="review"]');
    await page.waitForSelector('#toReviewList .tag.verify[data-vreport]', { timeout: ATTENTE });
    const badge = page.locator('#toReviewList .tag.verify[data-vreport]').first();
    assert.equal(await badge.evaluate((e) => e.tagName), 'BUTTON',
      'un <span> cliquable n’existe pas pour le clavier');
    assert.ok(await badge.evaluate((e) => e.tabIndex >= 0), 'et il est dans le parcours de tabulation');
    assert.match(await badge.textContent(), /voir le rapport/,
      'le badge dit la porte qu’il ouvre, au lieu de la laisser deviner au survol');
    await badge.click();
    await page.waitForSelector('#verifyModal:not([hidden])', { timeout: ATTENTE });
    await page.evaluate(() => { document.querySelector('#verifyModal').hidden = true; });
  });

  test('l’erreur de branche se pose SOUS la rangée, sans écraser les champs voisins', async () => {
    /* Elle s'insérait entre « Branche de travail » et « Branche de départ », dans une ligne
       flex : elle devenait une colonne de plus, écrasait la branche de départ de 285 à 157 px
       et renvoyait le « × » du projet à la ligne suivante. */
    await ouvrirSession('code');
    /* Les positions sont mesurées DANS la rangée, pas dans la page. La modale est centrée
       verticalement : lui ajouter une ligne d'erreur change sa hauteur, donc décale tout son
       contenu d'un demi-pixel — un décalage qui ne dit rien de ce qu'on veut prouver, et qui
       faisait échouer le test au premier champ ajouté ailleurs dans le formulaire. Ce qu'on
       vérifie est que les champs ne bougent pas LES UNS PAR RAPPORT AUX AUTRES. */
    const geo = () => page.$$eval('#targetRows .target-row', (rows) => {
      const base = rows[0].getBoundingClientRect().y;
      return [...rows[0].children].map((x) => {
        const r = x.getBoundingClientRect();
        return { cls: (x.className || '').split(' ')[0] || x.tagName, y: Math.round(r.y - base), w: Math.round(r.width) };
      });
    });
    const avant = await geo();

    await page.fill('#taskForm textarea[name="prompt"]', 'une tâche');
    await page.fill('#targetRows .target-row input.t-branch', '');
    await page.click('#taskSubmit');
    await page.waitForSelector('#targetRows .field-error', { timeout: ATTENTE });

    const apres = await geo();
    assert.deepEqual(apres.slice(0, avant.length), avant,
      'aucun champ de la rangée ne bouge ni ne rétrécit : le message n’est pas une colonne');
    const err = apres[apres.length - 1];
    assert.equal(err.cls, 'field-error', 'le message ferme la rangée');
    // …et il est SOUS le champ, mesuré dans la même page au même instant.
    const { hautErreur, basBranche } = await page.evaluate(() => ({
      hautErreur: Math.round(document.querySelector('#targetRows .field-error').getBoundingClientRect().y),
      basBranche: Math.round(document.querySelector('#targetRows .target-row input.t-branch').getBoundingClientRect().bottom),
    }));
    assert.ok(hautErreur >= basBranche, `le message est sous le champ (${hautErreur} ≥ ${basBranche})`);
    assert.equal(await page.locator('.toast.err').count(), 0);
    await fermerSession();
  });

  test('la palette dit comment la rouvrir', async () => {
    assert.match(await page.locator('.palette-hint').textContent(), /⌘K|o/);
  });

  test('le filtre de l’ajout en masse reçoit le focus', async () => {
    await ouvrirReglages('repos');
    await page.click('#btnBrowseProjects');
    await page.waitForSelector('#bulkModal:not([hidden])', { timeout: ATTENTE });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'bulkSearch');
    await page.evaluate(() => { document.querySelector('#bulkModal').hidden = true; });
  });

  test('aucune erreur de page pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
