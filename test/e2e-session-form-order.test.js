'use strict';
/* L'ORDRE DES CHAMPS DU FORMULAIRE DE SESSION, DANS SES QUATRE SAVEURS.
 *
 * Le formulaire est unique et se réarrange par saveur : codage, hors dépôt, exploration,
 * question libre. Il raconte cinq choses, et l'ordre EST le propos —
 *
 *   1. LE NOM        le libellé de la session et le message de commit — deux lignes courtes,
 *                    facultatives, qui OUVRENT le formulaire (le commit en codage seulement). En bas, on
 *                    les oubliait à chaque fois : ils ne bougent plus de là ;
 *   2. QUOI          le prompt : c'est ce que l'utilisateur vient dire, et c'est là que se pose
 *                    le curseur. Le ticket Jira, qui le REMPLIT, le suit IMMÉDIATEMENT — rien ne
 *                    s'intercale. Puis les pièces jointes, qui enrichissent la demande elles aussi ;
 *   3. OÙ            projets et branches, ou répertoire et dossiers (et l'avertissement
 *                    « en place », qui qualifie ce choix-là) ;
 *   4. COMMENT       un groupe repliable : la connaissance jointe, l'IA peut-elle poser une question,
 *                    planifier d'abord. Ouvert par défaut — un champ hors de vue s'oublie ;
 *   5. APRÈS         un groupe : ce qui change le RÉSULTAT une fois le code écrit — le vérificateur,
 *                    la chaîne, la review, la convergence, l'auto-push ;
 *   6. QUAND         un groupe : la date d'un lancement différé, la répétition — elles changent
 *                    le BOUTON qui suit, et ferment donc le parcours principal ;
 *   7. AVANCÉ        reprise d'une session d'agent, skills — ce qu'on ne
 *                    touche pas une fois sur dix. Regroupés et REPLIÉS par défaut : ils ne
 *                    coupent plus le parcours principal, ils le ferment, et le formulaire tient.
 *
 * Le bloc gris des projets ouvrait ce formulaire : on choisissait des dépôts avant d'avoir
 * formulé la tâche. Un champ qui remonte ou qui descend d'un cran ne casse rien et ne se voit
 * dans aucun autre test : c'est exactement ce qui laisse un formulaire redevenir une pile de
 * champs.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Formulaire de session : l’ordre des champs', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    // Jira configuré : sans lui, la ligne « enrichir depuis un ticket » ne s'affiche pas et
    // le test ne prouverait rien de sa place.
    await app.configure({ jira_url: 'https://jira.test', jira_email: 'moi@test', jira_token: 'x' });
    await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/app', project: 'grp/app' });
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'racine-'));
    fs.mkdirSync(path.join(racine, 'outil'), { recursive: true });
    await app.api('POST', '/api/local-roots', { path: racine });

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await page.waitForSelector('#tab-task .subnav [data-kind="code"]', { state: 'visible' });
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  /* Ce que l'écran montre, de haut en bas, sans les champs masqués. On désigne chaque bloc par
     son `id` ou le `name` de son champ — un libellé traduit changerait avec la langue, un
     intertitre est identifié par sa CLÉ de traduction pour la même raison. */
  const ordreAffiche = async (kind) => {
    await ongletSessions(page, kind);
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    // Les groupes se règlent au rendu suivant l'ouverture : on attend qu'ils aient lu la saveur.
    await page.waitForFunction(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))));
    const vu = await page.evaluate(() => {
      const out = [];
      const cle = (el) => {
        if (el.classList.contains('task-groupe')) return `groupe:${el.querySelector('.task-groupe-titre').dataset.i18n}`;
        if (el.id) return el.id;
        const champ = el.querySelector('[name]');
        return champ ? champ.name : el.className;
      };
      const marche = (parent) => {
        for (const el of parent.children) {
          if (el.hidden || el.getClientRects().length === 0) continue;
          // `taskCodeChecks` n'est qu'une enveloppe (elle se masque d'un bloc hors dépôt) : on lit ce qu'elle contient.
          if (el.id === 'codeOnlyFields' || el.id === 'taskCodeChecks' || el.classList.contains('task-tete')) { marche(el); continue; }
          if (el.tagName === 'SUMMARY') continue;
          // Un groupe : son intertitre s'il en montre un (un groupe d'une seule ligne la montre nue), puis ses lignes.
          if (el.classList.contains('task-groupe')) { if (!el.classList.contains('task-groupe-nu')) out.push(cle(el)); marche(el); continue; }
          if (el.classList.contains('modal-actions')) continue;
          out.push(cle(el));
        }
      };
      marche(document.querySelector('#taskForm'));
      return out;
    });
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    return vu;
  };

  test('codage : le nom → quoi → où → ce qui change le résultat → avancé', async () => {
    assert.deepEqual(await ordreAffiche('code'), [
      'label',                         // LE NOM de la session…
      'taskCommitRow',                 // …et celui du commit : ils ouvrent le formulaire
      'prompt',                        // QUOI : ce qu'on vient dire
      'taskJiraRow',                   // le ticket le remplit : il le suit IMMÉDIATEMENT, rien ne s'intercale
      'taskImages',                    // les pièces jointes enrichissent la demande : après le ticket, jamais avant
      'taskSourceSwitch',              // OÙ : la source (dépôts de la forge ou dossiers locaux)…
      'taskReposWrap',                 // …puis les dépôts
      'groupe:task.group.before',      // COMMENT l'IA travaille
      'taskConnaissanceRow',           // ce que l'agent sait du domaine
      'taskAskQuestionsRow',           // l'IA peut demander
      'taskCriteriaFirstRow',          // critères d'abord : ils viennent avant le plan, comme dans le déroulé
      'taskPlanFirstRow',              // …et planifier d'abord : même famille, les saveurs qui codent
      'groupe:task.group.after',       // APRÈS : les décisions qui changent le résultat
      'verifier_id',
      /* La liste des vérificateurs est vide ici (aucun ne couvre le dépôt) : elle DIT pourquoi,
         juste dessous, au lieu de laisser un menu muet. */
      'taskVerifierMissing',
      // La chaîne de validation : elle remplace « Vérifier après » quand on la choisit, juste dessous.
      'taskChaineBox',
      /* « Prévenir Jira » vit avec les décisions qui portent sur la merge request : il
         n'apparaît qu'en codage, et seulement si Jira est connecté. */
      'taskNotifyJiraRow',
      /* « Reviewer dès la création » précède « converger » : c'est la décision la plus simple
         des deux (un avis sur ce qui vient d'être écrit), et la convergence l'englobe. */
      'taskReviewAfterRow',
      'taskConvergeRow',
      'taskAutoPushRow',
      'groupe:task.group.when',        // QUAND et avec quoi
      'taskScheduleRow',               // lancer plus tard, au-dessus du bouton qu'elle renomme
      'taskRepeatRow',                 // …ou répéter : l'autre façon de dire quand, elle aussi renomme le bouton
      'taskAdvanced',                  // session d'agent, skills — replié
    ]);
    assert.equal(await page.evaluate(() => document.querySelector('#taskAdvanced').open), false, 'l’avancé démarre replié');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#taskForm details.task-groupe')].map((g) => g.open)), [true, true, true],
      'les trois groupes démarrent ouverts : un champ hors de vue est un champ oublié');
    assert.deepEqual(erreurs, []);
  });

  /* Hors dépôt : l'avertissement « l'IA modifie en place, sans commit » suit le choix des
     dossiers qu'il qualifie. Lu en bas du formulaire, il arrivait après la décision. */
  test('hors dépôt : l’avertissement suit le choix des dossiers', async () => {
    const ordre = await ordreAffiche('local');
    assert.deepEqual(ordre, [
      'label',                         // le message de commit attend une branche : masqué ici
      'prompt',
      'taskJiraRow',                   // le ticket remplit le prompt, hors dépôt aussi
      'taskImages',
      'taskSourceSwitch',              // la source, juste avant ce qu'elle décide
      'taskLocalWrap',
      'taskLocalWarn',
      'taskLocalBranchRow',            // la branche, facultative : les cases git la proposent si elle manque
      'groupe:task.group.before',
      'taskConnaissanceRow',           // la connaissance jointe, hors dépôt aussi
      'taskAskQuestionsRow',
      'taskPlanFirstRow',              // planifier d'abord : hors dépôt aussi, à la même place qu'en codage
      'groupe:task.group.after',
      'taskConvergeRow',
      'taskAutoPushRow',
      'taskCreateMrRow',
      'taskScheduleRow',               // seule de son groupe : elle se montre nue
      'taskAdvanced',
    ]);
    assert.equal(ordre[ordre.indexOf('taskLocalWrap') + 1], 'taskLocalWarn',
      '« l’IA modifie en place, sans commit » qualifie le choix des dossiers : il le suit '
      + 'immédiatement, au lieu d’attendre le bas du formulaire');
  });

  test('exploration : rien de ce qui suppose un commit', async () => {
    const ordre = await ordreAffiche('explore');
    assert.deepEqual(ordre, [
      'label',
      'prompt',
      'taskJiraRow',
      'taskImages',
      'taskReposWrap',
      'groupe:task.group.before',
      'taskConnaissanceRow',
      'taskAskQuestionsRow',
      'groupe:task.group.when',
      'taskScheduleRow',
      'taskRepeatRow',
      'taskAdvanced',
    ]);
    assert.ok(!ordre.includes('groupe:task.group.after'),
      'une exploration ne commite rien : le groupe entier disparaît, intertitre compris');
  });

  /* La question libre n'a ni cible, ni passe sur un dépôt : il ne reste que la demande. Un
     intertitre « comment l'IA travaille » qui surmonterait le vide serait pire que rien. */
  test('question libre : la demande, et rien d’autre', async () => {
    /* L'accordéon « Avancé » disparaît lui aussi : ses champs supposent une cible sur laquelle l'agent
       travaille. Un accordéon vide serait pire que rien. Seule la case « l'IA peut me poser des
       questions » reste : une question aussi peut manquer d'une précision avant de répondre. */
    // Ni date : une question ne se programme pas, on programme un travail sur des fichiers.
    assert.deepEqual(await ordreAffiche('ask'), ['label', 'prompt', 'taskImages', 'taskAskQuestionsRow']);
    assert.deepEqual(erreurs, []);
  });

  /* LA TÊTE TIENT DANS UNE HAUTEUR D'ÉCRAN. Libellé et message de commit côte à côte, le titre et le pied collants :
     à 900 px de haut, on voit d'un coup ce qu'on nomme, ce qu'on demande, et le bouton qui crée. */
  test('à 900 px de haut : libellé, message de commit, prompt et « Créer » visibles sans défiler, le titre reste en haut', async () => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await ongletSessions(page, 'code');
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    const dansLaVue = (sel) => page.locator(sel).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
    });
    for (const sel of ['#taskForm [name="label"]', '#taskForm [name="commit_message"]', '#taskPrompt', '#taskSubmit', '#taskModalTitle']) {
      assert.equal(await dansLaVue(sel), true, `${sel} est visible sans défiler`);
    }
    const cote = await page.evaluate(() => {
      const a = document.querySelector('#taskForm [name="label"]').getBoundingClientRect();
      const b = document.querySelector('#taskForm [name="commit_message"]').getBoundingClientRect();
      return Math.abs(a.top - b.top) < 4 && b.left > a.right;
    });
    assert.equal(cote, true, 'libellé et message de commit sont côte à côte');
    // On fait défiler jusqu'en bas : le titre ne part pas.
    await page.locator('#taskModal .modal-box').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    assert.equal(await dansLaVue('#taskModalTitle'), true, 'le titre reste collé en haut');
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    await page.setViewportSize({ width: 1400, height: 1000 });
  });

  /* UN GROUPE REPLIÉ DIT CE QU'IL PORTE, et le choix de le replier est retenu. Sans le résumé, replier un groupe
     reviendrait à cacher une case cochée — exactement ce qui faisait oublier des champs. */
  test('un groupe replié résume ce qui y est choisi, reste replié à la réouverture, et se rouvre d’un clic', async () => {
    await ongletSessions(page, 'code');
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    const avant = page.locator('#taskGrpAvant');
    const plan = page.locator('#taskForm [name="plan_first"]');
    if (!(await plan.isChecked())) await plan.click();
    await page.waitForFunction(() => document.querySelector('#taskForm [name="plan_first"]').checked);
    await avant.locator('summary').click();
    await page.waitForFunction(() => !document.querySelector('#taskGrpAvant').open
      && /Planifier d’abord|Planifier d'abord/.test(document.querySelector('#taskGrpAvant .task-groupe-resume').textContent));
    assert.equal(await plan.isVisible(), false, 'replié, la case n’est plus à l’écran — le résumé la dit');
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    // Rouverte : le groupe est resté replié (choix retenu), les deux autres ouverts.
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction(() => !document.querySelector('#taskGrpAvant').open && document.querySelector('#taskGrpAvant .task-groupe-resume').textContent.length > 0);
    assert.deepEqual(await page.evaluate(() => ['taskGrpApres', 'taskGrpQuand'].map((id) => document.querySelector(`#${id}`).open)), [true, true]);
    await avant.locator('summary').click();
    await page.waitForFunction(() => document.querySelector('#taskGrpAvant').open && document.querySelector('#taskGrpAvant .task-groupe-resume').textContent === '');
    assert.equal(await plan.isVisible(), true);
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    assert.deepEqual(erreurs, []);
  });
});
