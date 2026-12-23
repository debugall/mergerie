'use strict';
/* L'ORDRE DES CHAMPS DU FORMULAIRE DE SESSION, DANS SES QUATRE SAVEURS.
 *
 * Le formulaire est unique et se réarrange par saveur : codage, hors dépôt, exploration,
 * question libre. Il raconte cinq choses, et l'ordre EST le propos —
 *
 *   1. LE NOM        le libellé de la session et le message de commit — deux lignes courtes,
 *                    facultatives, qui ouvrent le formulaire (le commit en codage seulement) ;
 *   2. QUOI          le prompt : c'est ce que l'utilisateur vient dire, et c'est là que se pose
 *                    le curseur. Le ticket Jira, qui le REMPLIT, se lit juste après ;
 *   3. OÙ            projets et branches, ou répertoire et dossiers (et l'avertissement
 *                    « en place », qui qualifie ce choix-là) ;
 *   4. APRÈS         ce qui change le RÉSULTAT une fois le code écrit : le vérificateur, la
 *                    convergence, l'auto-push. Puis les pièces jointes, qui sont une possibilité ;
 *   5. COMMENT       l'IA peut-elle poser une question ? Une décision qu'on prend à chaque
 *                    session, pas un réglage : elle reste sous les yeux, hors de l'accordéon ;
 *   6. QUAND         la date d'un lancement différé — vide neuf fois sur dix, mais elle change
 *                    le BOUTON qui suit (« Créer et programmer ») : elle ferme donc le parcours
 *                    principal, juste au-dessus des actions, et hors de l'accordéon ;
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
    const vu = await page.evaluate(() => {
      const out = [];
      const cle = (el) => {
        if (el.dataset && el.classList.contains('form-group-title')) return `groupe:${el.dataset.i18n}`;
        if (el.id) return el.id;
        const champ = el.querySelector('[name]');
        return champ ? champ.name : el.className;
      };
      const marche = (parent) => {
        for (const el of parent.children) {
          if (el.hidden || el.getClientRects().length === 0) continue;
          // `taskCodeChecks` n'est qu'une enveloppe (elle se masque d'un bloc hors dépôt) : on lit ce qu'elle contient.
          if (el.id === 'codeOnlyFields' || el.id === 'taskCodeChecks') { marche(el); continue; }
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
      'taskJiraRow',                   // le ticket le remplit : il se lit contre lui
      /* CE QUE L'AGENT SAIT DU DOMAINE, après la demande. La ligne Agent n'apparaît que pour une session lancée
         depuis un agent : une session ordinaire ne la montre pas. */
      'taskConnaissanceRow',
      'taskSourceSwitch',              // OÙ : la source (dépôts de la forge ou dossiers locaux)…
      'taskReposWrap',                 // …puis les dépôts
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
      'taskImages',                    // une possibilité, pas une étape
      'taskAskQuestionsRow',           // COMMENT : l'IA peut demander, hors de l'accordéon
      'taskPlanFirstRow',              // …et planifier d'abord : même famille, les saveurs qui codent
      'taskScheduleRow',               // QUAND : lancer plus tard, juste au-dessus du bouton qu'elle renomme
      'taskRepeatRow',                 // …ou répéter : l'autre façon de dire quand, elle aussi renomme le bouton
      'taskAdvanced',                  // session d'agent, skills — replié
    ]);
    assert.equal(await page.evaluate(() => document.querySelector('#taskAdvanced').open), false, 'l’avancé démarre replié');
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
      'taskConnaissanceRow',           // la connaissance jointe, hors dépôt aussi
      'taskSourceSwitch',              // la source, juste avant ce qu'elle décide
      'taskLocalWrap',
      'taskLocalWarn',
      'taskLocalBranchRow',            // la branche, facultative : les cases git la proposent si elle manque
      'groupe:task.group.after',
      'taskConvergeRow',
      'taskAutoPushRow',
      'taskCreateMrRow',
      'taskImages',
      'taskAskQuestionsRow',
      'taskPlanFirstRow',              // planifier d'abord : hors dépôt aussi, à la même place qu'en codage
      'taskScheduleRow',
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
      'taskConnaissanceRow',
      'taskReposWrap',
      'taskImages',
      'taskAskQuestionsRow',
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
});
