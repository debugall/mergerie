'use strict';
/* LES CINQ PREMIÈRES MINUTES, dans un vrai navigateur.
 *
 * Une base vierge, aucun jeton, aucun dépôt. Ce fichier éprouve ce que voit quelqu'un qui
 * ouvre Mergerie pour la première fois — le seul parcours qu'aucun test ne couvrait, et
 * celui où trois défauts se sont accumulés : l'application ouvrait sur le brief du matin (qui
 * annonce « rien ne réclame ton attention » à qui n'a rien branché), « Tester la connexion »
 * lisait la configuration enregistrée au lieu du formulaire, et les étapes de l'assistant ne
 * se cochaient jamais.
 *
 * Un seul `startApp()` : le harnais démarre le serveur EN PROCESSUS, un second appel dans le
 * même fichier attend un « listening » qui ne viendra pas.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { attendreServeur, startApp, afficherMenusOptionnels } = require('./helpers/app');
const { creerDepotNu, collegue, fichiersDuDepot } = require('./helpers/partage');

const FIXTURE_REPLIE = path.join(__dirname, 'fixtures', 'plugins', 'onglet-replie');

let chromium = null;
let dispo = false;
try {
  ({ chromium } = require('playwright'));
  dispo = fs.existsSync(chromium.executablePath());
} catch { /* playwright absent */ }

const ATTENTE = 20000;

describe('Premier lancement', { skip: dispo ? false : 'chromium absent — npx playwright install chromium' }, () => {
  let app;
  let navigateur;
  let page;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    // Un plugin de test pose un onglet replié d'office, avec sa case dans l'assistant (Jenkins, Docker, Liens en font autant, chez eux).
    assert.equal((await app.api('POST', '/api/plugins/install', { path: FIXTURE_REPLIE })).status, 200);
    assert.equal((await app.api('POST', '/api/plugins/onglet-replie/enable')).body.ok, true);
    /* PAS de `configure()` : c'est tout l'objet du fichier. On pose seulement `brief_on_open`
       à '1' — sa valeur par défaut dans l'application — pour éprouver que le brief NE prend
       PAS la main quand rien n'est configuré. Le harnais le met à '0' d'ordinaire, ce qui
       aurait masqué le défaut. */
    await app.api('PUT', '/api/config', { brief_on_open: '1' });

    navigateur = await chromium.launch();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
    await afficherMenusOptionnels(page);
    page.on('pageerror', (e) => erreurs.push(String(e)));
    await page.goto(app.base);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('rien de configuré : on ouvre sur Reviews et son assistant, pas sur le brief', async () => {
    await page.waitForSelector('#tab-review.active', { timeout: ATTENTE });
    assert.equal(await page.locator('#tab-notes').evaluate((e) => e.classList.contains('active')), false,
      'le brief du matin est le bon écran d’accueil à partir du deuxième jour, pas à la première seconde');

    await page.waitForSelector('#toReviewList .steps', { timeout: ATTENTE });
    assert.equal(await page.locator('#toReviewList .step:not(.step-conseil)').count(), 5, 'les cinq étapes de démarrage');
    /* L'AGENT compte pour fait : les tests tournent en dry-run VOULU (COPILOT_DRY_RUN=1), et
       l'étape le dit — c'est l'agent INTROUVABLE, sans l'avoir voulu, qui la laisse ouverte. */
    assert.equal(await page.locator('#toReviewList .step.done').count(), 1, 'seul l’agent (simulé exprès) est coché');
    assert.match(await page.locator('#toReviewList .step[data-step="0"]').textContent(), /simul|COPILOT_DRY_RUN/i);
    /* LA FORGE, L'UNE OU L'AUTRE : l'étape propose GitLab ET GitHub, elle ne se cochait qu'avec GitLab. */
    assert.equal(await page.locator('#toReviewList .step[data-step="1"] [data-empty-act="go-config-github"]').count(), 1);
  });

  /* REJOINDRE UNE ÉQUIPE EST PROPOSÉ EN PREMIER. Le dépôt de données d'une équipe porte déjà ses règles : le deuxième
     poste n'a pas à les refaire. La ligne ouvre le rattachement de Réglages → Données partagées — même aperçu, même
     confirmation — et le test va jusqu'à la règle de la collègue arrivée dans la base de CE poste. */
  test('l’assistant propose d’abord de rejoindre une équipe : la règle de la collègue arrive, la ligne disparaît', async () => {
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'equipe-'));
    const nu = creerDepotNu(racine);
    collegue(racine, nu, 'Claire').publier('règle de l’équipe', ({ ecrire }) => {
      ecrire('rules/01EQUIPEREGLE000000000000AA.json', {
        uid: '01EQUIPEREGLE000000000000AA', label: 'migrations-equipe', branch_match: '', path_match: 'migrations/**',
        content: 'Toute migration a son retour arrière.', enabled: 1, repo: null, group: null, created_at: '2026-12-01T08:00:00.000Z',
      });
    });
    const ligne = page.locator('#toReviewList .step[data-step="equipe"]');
    await ligne.waitFor({ state: 'visible', timeout: ATTENTE });
    assert.equal(await page.locator('#toReviewList .step').first().getAttribute('data-step'), 'equipe', 'en tête, avant l’agent');
    assert.equal(await ligne.evaluate((e) => e.classList.contains('done')), false, 'une proposition, pas une étape cochée');

    // Sans adresse : on reste sur l'assistant, curseur dans le champ.
    await ligne.locator('[data-empty-act="join-team"]').click();
    await page.waitForFunction(() => document.activeElement && document.activeElement.hasAttribute('data-equipe-url'), null, { timeout: ATTENTE });
    assert.equal(await page.locator('#tab-review.active').count(), 1);

    // « Je démarre seul » la retire, et le choix tient à la relecture de l'état.
    await ligne.locator('[data-empty-act="team-later"]').click();
    await ligne.waitFor({ state: 'detached', timeout: ATTENTE });
    await page.evaluate(() => rafraichirDemarrage());
    assert.equal(await ligne.count(), 0);
    await page.evaluate(() => { localStorage.removeItem('mergerie_onboard_equipe'); return rafraichirDemarrage(); });
    await ligne.waitFor({ state: 'visible', timeout: ATTENTE });

    // Avec l'adresse : l'aperçu de Données partagées s'ouvre, on confirme, la règle de Claire est là.
    await ligne.locator('[data-equipe-url]').fill(nu);
    await ligne.locator('[data-empty-act="join-team"]').click();
    await page.waitForSelector('#confirmModal:not([hidden]) #confirmOk', { timeout: ATTENTE });
    assert.equal(await page.locator('#sub-datasync.active, #sub-datasync:not([hidden])').count() > 0, true, 'on est sur Données partagées');
    await page.locator('#confirmOk').click();
    await attendreServeur(async () => ((await app.api('GET', '/api/rules')).body || []).some((r) => r.label === 'migrations-equipe'), 'la règle de l’équipe est arrivée');
    assert.equal((await app.api('GET', '/api/data-sync')).body.configure, true);
    assert.equal(fichiersDuDepot(nu).includes('rules/01EQUIPEREGLE000000000000AA.json'), true, 'rien n’est retiré du dépôt de l’équipe');
    assert.equal(await page.locator('input[name="data_repo_url"]').inputValue(), nu, 'le champ montre ce qui a été rattaché');

    // De retour sur l'assistant : la proposition n'a plus lieu d'être, les étapes sont toujours là.
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#toReviewList .steps', { timeout: ATTENTE });
    await ligne.waitFor({ state: 'detached', timeout: ATTENTE });
    assert.equal(await page.locator('#toReviewList .step:not(.step-conseil)').count(), 5);
  });

  /* L'ÉTAPE QUI PORTE DES CHOIX RESTE LISIBLE. Cases, liste « mode de l'agent » et bouton partageaient
     la ligne du texte sans pouvoir se replier : le texte, seul à rétrécir, tombait à un mot par ligne
     sur 450 px de haut, sous les contrôles. Et la coche d'une étape faite héritait des 34 px de la
     grande icône de l'état vide. */
  test('l’étape « ton équipe utilise » range ses choix sous son texte, sans recouvrement', async () => {
    for (const largeur of [1400, 768]) {
      await page.setViewportSize({ width: largeur, height: 900 });
      await page.waitForSelector('#toReviewList .step[data-step="3"] .onboard-outils', { timeout: ATTENTE });
      const m = await page.evaluate(() => {
        const etape = document.querySelector('#toReviewList .step[data-step="3"]');
        const r = (el) => el.getBoundingClientRect();
        const texte = r(etape.querySelector('.step-txt'));
        const choix = r(etape.querySelector('.onboard-outils'));
        const coche = r(document.querySelector('#toReviewList .step.done .step-n .ico'));
        const rond = r(document.querySelector('#toReviewList .step.done .step-n'));
        return { hauteur: r(etape).height, texteBas: texte.bottom, texteLarge: texte.width, choixHaut: choix.top,
          cocheDedans: coche.width <= rond.width && coche.height <= rond.height, rondCarre: Math.abs(rond.width - rond.height) < 1 };
      });
      assert.ok(m.hauteur < 220, `${largeur}px : l’étape fait ${m.hauteur}px de haut`);
      assert.ok(m.texteLarge > 200, `${largeur}px : le texte tient sur ${m.texteLarge}px de large`);
      assert.ok(m.choixHaut >= m.texteBas - 0.5, `${largeur}px : les choix recouvrent le texte`);
      assert.ok(m.cocheDedans && m.rondCarre, `${largeur}px : la coche déborde de son rond`);
    }
    await page.setViewportSize({ width: 1400, height: 900 });
  });

  /* TROIS CARTES GRISES PLUTÔT QU'UN BLANC MUET. Le squelette était posé par le JavaScript,
     au moment où partait la requête des merge requests — mais celle-ci ne part qu'APRÈS la
     configuration, qui décide de l'onglet à ouvrir. Sur une instance lente, cela laissait
     plusieurs secondes de vide : mesuré à 400, 900, 1600, 2600 et 3600 ms, la zone de liste
     ne contenait rien du tout. Il est désormais écrit dans le HTML, donc à l'écran dès le
     premier rendu, avant la moindre réponse du serveur. */
  test('la file montre un squelette avant même la première réponse du serveur', async () => {
    let liberer;
    const feuVert = new Promise((r) => { liberer = r; });
    await page.route('**/api/**', async (route) => {
      await feuVert;
      await route.continue().catch(() => { /* page déjà partie */ });
    });
    await page.goto(app.base, { waitUntil: 'domcontentloaded' });

    /* Aucune réponse n'est encore arrivée — c'est tout l'objet du test : ce qu'on voit à cet
       instant ne peut venir que du HTML. */
    assert.equal(await page.locator('#toReviewList .sk').count(), 3,
      'trois cartes fantômes, pas un blanc');
    assert.equal(await page.locator('#reportList .sk').count(), 3);

    liberer();
    await page.unroute('**/api/**').catch(() => {});
    /* Et il laisse la place : ici la base est vierge, donc c'est l'assistant qui vient. */
    await page.waitForSelector('#toReviewList .steps', { timeout: ATTENTE });
    assert.equal(await page.locator('#toReviewList .sk').count(), 0,
      'le squelette ne doit pas rester coincé par-dessus le contenu réel');
  });

  /* LA CONFIGURATION RÉPOND AVANT LA FILE. C'est le cas courant — trois petites requêtes
     contre une liste de merge requests — et l'assistant de démarrage redessine la file dès
     qu'il connaît l'état. Sans garde, il concluait « aucune merge request » sur une liste
     qu'on n'avait pas encore reçue : le squelette laissait place à un écran d'accueil qui
     mentait, puis les cartes arrivaient. Mesuré : sans le garde, l'assistant s'affiche à
     1,5 s alors que la file n'a pas répondu. */
  test('un écran d’accueil ne s’affiche pas à la place d’une file encore en vol', async () => {
    let libererMrs;
    const feuVertMrs = new Promise((r) => { libererMrs = r; });
    await page.route('**/api/mrs**', async (route) => {
      await feuVertMrs;
      await route.continue().catch(() => { /* page déjà partie */ });
    });
    await page.goto(app.base, { waitUntil: 'domcontentloaded' });

    /* Le reste de l'API répond normalement. Le témoin que les petites requêtes SONT revenues :
       les compteurs de segment ont quitté leur état d'attente — ils viennent de `/api/stats`,
       de la même famille que celles qui alimentent l'assistant. */
    await page.waitForFunction(
      () => [...document.querySelectorAll('#tab-review .segmented .seg-count')]
        .every((e) => !e.classList.contains('is-waiting')),
      null, { timeout: ATTENTE },
    );
    await page.waitForSelector('#toReviewList .sk', { timeout: ATTENTE });
    assert.equal(await page.locator('#toReviewList .steps').count(), 0,
      'tant que la file n’a pas répondu, on ne conclut rien sur son contenu');

    libererMrs();
    await page.unroute('**/api/mrs**').catch(() => {});
    await page.waitForSelector('#toReviewList .steps', { timeout: ATTENTE });
  });

  /* Le compteur affichait « 0 » pendant que la requête était en vol : sur une instance lente,
     on lit « rien à traiter » et on conclut que la recherche n'a rien trouvé. On RALENTIT donc
     `/api/stats` pour observer l'état d'attente — sans quoi le test ne prouverait que l'état
     d'après, qui n'a jamais été en cause. */
  test('pendant que la donnée est en vol, le compteur ne dit rien', async () => {
    /* On BLOQUE `/api/stats` jusqu'à un feu vert donné par le test, plutôt que de le retarder
       d'un délai : un délai est un pari sur la vitesse de la machine (sous charge, la réponse
       arrivait avant l'observation), et une route encore endormie au moment de la retirer
       tente de reprendre une requête déjà traitée — « Route is already handled », levé hors
       du test, qui fait tomber tout le fichier. Ici, au feu vert, plus rien ne dort. */
    let liberer;
    const feuVert = new Promise((r) => { liberer = r; });
    await page.route('**/api/stats', async (route) => {
      await feuVert;
      await route.continue().catch(() => { /* page ou route déjà partie */ });
    });
    await page.reload();
    await page.waitForSelector('#tab-review.active', { timeout: ATTENTE });
    const pendant = await page.evaluate(() => [...document.querySelectorAll('#tab-review .segmented .seg-count')]
      .map((s) => s.textContent.trim()));
    assert.deepEqual(pendant, ['', '', ''],
      'affirmer « 0 » avant d’avoir la réponse, c’est dire « rien à traiter » à quelqu’un qui a onze merge requests');

    liberer();
    await page.waitForFunction(
      () => [...document.querySelectorAll('#tab-review .segmented .seg-count')].every((s) => s.textContent.trim() !== ''),
      null, { timeout: ATTENTE },
    );
    await page.unroute('**/api/stats').catch(() => { /* rien à retirer */ });
  });

  test('un compteur ne s’affiche pas avant sa donnée', async () => {
    const vide = await page.evaluate(() => {
      const spans = [...document.querySelectorAll('#tab-review .segmented .seg-count')];
      return spans.map((s) => ({ texte: s.textContent.trim(), attente: s.classList.contains('is-waiting') }));
    });
    // Ici la donnée EST arrivée (funnel à zéro) : ce qu'on vérifie est qu'elle a bien été
    // posée, et que la classe d'attente a été retirée — c'est elle qui masquait le chiffre.
    assert.ok(vide.every((s) => !s.attente), 'la classe d’attente est retirée quand la donnée arrive');
    assert.deepEqual(vide.map((s) => s.texte), ['0', '0', '0'], 'et le vrai zéro, lui, s’affiche');
  });

  /* LE DÉCROCHAGE LE PLUS GRAVE : on saisit l'URL et le jeton, on clique le bouton le plus
     engageant de l'écran — et on se fait répondre que le jeton n'est pas configuré. Le test
     doit porter sur CE QUI EST À L'ÉCRAN. Et l'arrivée depuis l'assistant pose le curseur :
     l'écran changeait sans que le curseur suive, il fallait viser le premier champ. */
  /* LE BOUTON RESTE, C'EST LA MODALE QUI EXPLIQUE. « Ajout en masse depuis GitLab » dit ce que
     l'outil sait faire, et c'est utile à savoir AVANT d'avoir un jeton : le masquer ferait
     disparaître la fonctionnalité au lieu de la rendre atteignable. Mais cliquer partait
     chercher la liste chez la forge et revenait avec SON message — « 401 », « jeton manquant » —
     qui dit ce qui s'est passé, jamais quoi faire. La modale dit maintenant ce qui manque, et
     porte la porte : Réglages → Git, curseur dans le champ. */
  test('« Ajout en masse » sans jeton explique ce qui manque, et ouvre la porte', async () => {
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator('#tab-admin .subnav [data-sub="repos"]').click();
    await page.waitForFunction(() => document.querySelector('#sub-repos').classList.contains('active'),
      null, { timeout: ATTENTE });

    await page.locator('#btnBrowseProjects').click();
    await page.waitForSelector('#bulkModal:not([hidden])', { timeout: ATTENTE });
    await page.waitForSelector('#bulkList .empty', { timeout: ATTENTE });
    const texte = await page.locator('#bulkList').textContent();
    assert.match(texte, /GitLab/, 'la modale nomme la forge dont la connexion manque');
    assert.doesNotMatch(texte, /401|Unauthorized/i,
      'et pas le message de la forge : il dit ce qui s’est passé, jamais quoi faire');

    await page.locator('#bulkList [data-empty-act]').click();
    await page.waitForFunction(() => document.querySelector('#bulkModal').hidden, null, { timeout: ATTENTE });
    await page.waitForFunction(() => document.querySelector('#sub-gitcfg')
      && document.querySelector('#sub-gitcfg').classList.contains('active'), null, { timeout: ATTENTE });

    /* LA PORTE DE GITHUB MÈNE AU CHAMP DE GITHUB. Envoyer sur l'URL GitLab quelqu'un à qui il
       manque un jeton GitHub, c'est le faire chercher. */
    await page.locator('#tab-admin .subnav [data-sub="repos"]').click();
    await page.locator('#btnBrowseGithub').click();
    await page.waitForSelector('#bulkList .empty', { timeout: ATTENTE });
    assert.match(await page.locator('#bulkList').textContent(), /GitHub/);
    await page.locator('#bulkList [data-empty-act]').click();
    await page.waitForFunction(() => document.activeElement
      && document.activeElement.name === 'github_token', null, { timeout: ATTENTE });

    /* ON REPOSE L'ÉCRAN OÙ ON L'A TROUVÉ : ce fichier raconte un PARCOURS, et l'épreuve suivante
       repart de la file de Reviews et de son écran vide. */
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#toReviewList [data-empty-act="go-config"]', { timeout: ATTENTE });
  });

  test('« Enregistrer et tester » part du formulaire, et dit sous le champ ce qui manque', async () => {
    await page.locator('#toReviewList [data-empty-act="go-config"]').click();
    await page.waitForSelector('#btnTestGitlab', { timeout: ATTENTE });
    assert.equal(await page.evaluate(() => document.activeElement.name), 'gitlab_url',
      'on arrive sur le champ, pas sur un bouton qui n’existe plus');

    await page.locator('#btnTestGitlab').click();
    await page.waitForSelector('#sub-gitcfg .field-error', { timeout: ATTENTE });
    assert.match(await page.locator('#sub-gitcfg .field-error').first().innerText(), /Renseigne/i,
      'champs vides : on dit quoi faire, sous le champ, sans exposer de catégorie interne');
    assert.equal(await page.locator('#toasts .toast').count(), 0,
      'une erreur de champ n’est pas un toast : le toast annonce un RÉSULTAT d’action');

    await page.locator('input[name="gitlab_url"]').fill(app.gitlabUrl);
    await page.locator('input[name="access_token"]').fill(app.state.token);
    await page.locator('#btnTestGitlab').click();
    // Le témoin est le message de succès, pas l'absence d'erreur : il porte le nombre de projets.
    await page.waitForFunction(
      () => /\d/.test(document.querySelector('#configInfoGit')?.textContent || ''),
      null, { timeout: ATTENTE },
    );
    assert.match(await page.locator('#configInfoGit').innerText(), /projet/i);
    /* LE PARCOURS NOMINAL EN UN CLIC : le bouton principal ENREGISTRE puis teste. Deux boutons
       de même poids laissaient le choix de l'ordre — et tester sans enregistrer donnait un vert
       qui ne survivait pas au rechargement. « Enregistrer seulement » reste à côté. */
    assert.equal((await app.api('GET', '/api/config')).body.gitlab_url, app.gitlabUrl,
      '« Enregistrer et tester » fait bien les deux');
  });

  test('l’étape 1 se coche dès que la connexion est enregistrée', async () => {
    await page.locator('#sub-gitcfg button[type="submit"]').first().click();
    await page.waitForFunction(
      () => /enregistr|saved/i.test(document.querySelector('#configInfoGit')?.textContent || ''),
      null, { timeout: ATTENTE },
    );
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#toReviewList .steps', { timeout: ATTENTE });
    /* On attend le RÉSULTAT, pas un délai : l'assistant se redessine après une relecture de
       l'état, qui est une requête. */
    await page.waitForFunction(
      () => document.querySelectorAll('#toReviewList .step.done').length === 2,
      null, { timeout: ATTENTE },
    );
    const premiere = page.locator('#toReviewList .step[data-step="1"]');
    assert.equal(await premiere.evaluate((e) => e.classList.contains('done')), true,
      'trois boutons sans progression ne sont pas un assistant');
    assert.equal(await premiere.locator('button').count(), 0,
      'une étape faite ne propose plus de la faire');
  });

  /* LE COFFRE EST PROPOSÉ AU MOMENT OÙ LE PREMIER JETON EST POSÉ. Le jeton vient d'être enregistré, en clair : c'est
     là que l'assistant le dit et offre de le chiffrer — sans numéro, sans retenir la suite. Le test va jusqu'au
     bout du formulaire : arriver sur Réglages → Sécurité ne prouve pas que le jeton est chiffré. */
  test('forge connectée, jetons en clair : l’assistant propose le coffre, « Plus tard » le retire, « Chiffrer » y mène', async () => {
    const MDP = 'un-mot-de-passe-de-test';
    const db = require('../src/db');
    const jetonEnBase = () => db.prepare('SELECT access_token FROM local_config WHERE id = 1').get().access_token;
    const proposition = page.locator('#toReviewList .step[data-step="coffre"]');
    await proposition.waitFor({ state: 'visible', timeout: ATTENTE });
    assert.equal(await proposition.evaluate((e) => e.classList.contains('done')), false, 'une proposition, pas une étape cochée');
    assert.equal(await page.locator('#toReviewList .step.done').count(), 2, 'elle ne compte pas parmi les étapes');
    assert.equal(jetonEnBase(), app.state.token, 'avant le coffre, le jeton est bien en clair dans la base');

    // « Plus tard » : la ligne disparaît, l'assistant reste.
    await proposition.locator('[data-empty-act="vault-later"]').click();
    await proposition.waitFor({ state: 'detached', timeout: ATTENTE });
    assert.equal(await page.locator('#toReviewList .steps').count(), 1);
    /* Le choix est gardé par le navigateur : une relecture de l'état ne ramène pas la ligne. (Pas de rechargement
       de page ici : forge connectée, il ouvrirait le brief du matin par-dessus l'assistant.) */
    await page.evaluate(() => rafraichirDemarrage());
    assert.equal(await page.evaluate(() => localStorage.getItem('mergerie_onboard_coffre')), 'later');
    assert.equal(await proposition.count(), 0, '« Plus tard » tient à la relecture de l’état');

    // Le choix oublié, elle revient ; « Chiffrer mes jetons » ouvre le formulaire, curseur dans le mot de passe.
    await page.evaluate(() => { localStorage.removeItem('mergerie_onboard_coffre'); return rafraichirDemarrage(); });
    await proposition.waitFor({ state: 'visible', timeout: ATTENTE });
    await proposition.locator('[data-empty-act="go-vault"]').click();
    await page.waitForSelector('#secuFormActiver:not([hidden])', { timeout: ATTENTE });
    await page.waitForFunction(() => document.activeElement && document.activeElement.name === 'mdp', null, { timeout: ATTENTE });
    await page.locator('#secuFormActiver input[name="mdp"]').fill(MDP);
    await page.locator('#secuFormActiver input[name="confirmation"]').fill(MDP);
    await page.locator('#secuFormActiver button[type="submit"]').click();
    // L'effet, lu au serveur : le coffre est actif, et le jeton a quitté la table en clair.
    await page.waitForFunction(() => fetch('/api/coffre').then((r) => r.json()).then((e) => e.actif === true), null, { timeout: ATTENTE });
    assert.equal(jetonEnBase(), '', 'coffre actif : plus de jeton en clair dans local_config');

    // De retour sur l'assistant : la forge reste connectée, la proposition n'a plus lieu d'être.
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#toReviewList .step[data-step="1"].done', { timeout: ATTENTE });
    await proposition.waitFor({ state: 'detached', timeout: ATTENTE });

    // La suite du fichier se joue sans coffre, comme avant ce test ; le choix du navigateur est remis à zéro.
    assert.equal((await app.api('POST', '/api/coffre/desactiver', { mdp: MDP })).status, 200);
    assert.equal(jetonEnBase(), app.state.token, 'coffre désactivé : le jeton est revenu');
    await page.evaluate(() => { localStorage.setItem('mergerie_onboard_coffre', 'later'); return rafraichirDemarrage(); });
  });

  test('l’onglet Git sans dépôt suivi montre un vide guidé, pas trois impasses', async () => {
    /* AVANT le test qui ajoute un dépôt : c'est justement l'écran « aucun dépôt suivi » qu'on
       éprouve. Il affichait une ligne de projet désactivée portant « (ajoute d'abord un dépôt) »,
       un combo de branches bloqué sur « chargement… » et un bouton « Vérifier une branche » seul
       en haut — trois impasses au lieu d'une porte. */
    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#gitNoRepo .empty', { timeout: ATTENTE });
    assert.match(await page.locator('#gitNoRepo .empty-t').textContent(), /Aucun dépôt suivi/);
    assert.equal(await page.locator('#gitNoRepo [data-empty-act="go-repos"]').count(), 1,
      'et la porte est là : Réglages → Dépôts');
    assert.equal(await page.locator('#gsub-actions .form').evaluate((e) => e.hidden), true,
      'le formulaire disparaît avec ses impasses : deux réponses à la même question en font une de trop');
    /* « Vérifier une branche » a quitté le haut de l'écran pour la rangée d'actions, à côté de
       « Prévisualiser » : un bouton se lit avec ce sur quoi il porte. */
    assert.equal(await page.locator('#gsub-actions .form-actions #btnVerifyBranch').count(), 1);
  });

  test('l’étape 2 se coche dès qu’un dépôt est ajouté', async () => {
    await app.api('POST', '/api/repos', { url: `${app.gitlabUrl}/grp/app.git`, branch_pattern: '' });
    /* On passe par l'écran, comme l'utilisateur : c'est l'ouverture de Réglages → Dépôts qui
       relit la liste, et c'est ce chemin-là qui doit tenir l'assistant à jour. */
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator('[data-sub="repos"]').click();
    await page.waitForSelector('#repoList .repo-row', { timeout: ATTENTE });
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForFunction(
      () => document.querySelectorAll('#toReviewList .step.done').length === 3,
      null, { timeout: ATTENTE },
    );
    assert.equal(await page.locator('#toReviewList .step.done').count(), 3);
  });

  /* « CE QUE TON ÉQUIPE UTILISE » : cocher Jira et un plugin (sa case vient de son `onboarding`) déplie ces deux menus — repliés d'office —
     et la préférence est celle des Réglages → Général → Menus, écrite comme si on y avait coché. */
  test('l’étape « ton équipe utilise » déplie les menus cochés et se coche', async () => {
    /* Le harnais avait déplié tous les menus (pour les épreuves de l'onglet Git) : on remet
       l'état du DÉPART — les commodités repliées — sans recharger, par la fonction
       qu'applique l'écran lui-même. */
    await page.evaluate(() => {
      localStorage.setItem('mergerie_nav', JSON.stringify({ ordre: [], masques: ['git', 'replie'] }));
      appliquerNav();
    });
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#toReviewList .step[data-step="3"] [data-outil="replie"]', { timeout: ATTENTE });
    await page.locator('#toReviewList [data-outil="replie"]').check();
    await page.locator('#toReviewList [data-outil="jira"]').check();
    /* « Sécurisé ou yolo ? » se pose ici, une fois : on choisit yolo (le harnais avait forcé le
       sécurisé) et on relit le réglage sur le serveur, pas à l'écran. */
    await page.locator('#toReviewList [data-agent-mode]').selectOption('yolo');
    await page.locator('#toReviewList [data-empty-act="outils-ok"]').click();
    await attendreServeur(async () => (await app.api('GET', '/api/config')).body.agent_mode === 'yolo', 'le mode yolo choisi dans l’assistant est enregistré');
    // Pas de badge « yolo » dans l'en-tête : le mode se lit dans Réglages → Sessions IA, et nulle part ailleurs.
    assert.equal(await page.locator('#yoloBadge').count(), 0);
    await page.waitForFunction(
      () => document.querySelectorAll('#toReviewList .step.done').length === 4,
      null, { timeout: ATTENTE },
    );
    assert.equal(await page.locator('nav button[data-tab="replie"]').evaluate((b) => b.hidden), false, 'l’onglet du plugin sort des menus repliés');
    assert.equal(await page.locator('nav button[data-tab="git"]').evaluate((b) => b.hidden), true, 'Git, non coché, reste replié');
    const pref = await page.evaluate(() => JSON.parse(localStorage.getItem('mergerie_nav') || '{}'));
    assert.ok(Array.isArray(pref.masques) && !pref.masques.includes('replie') && pref.masques.includes('git'),
      'la préférence est celle des Réglages, pas un état d’écran');
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
