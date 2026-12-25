'use strict';
/* GIT → « DÉPÔT LOCAL » → ASSISTANT IA : un prompt, et l'agent travaille DANS ce dossier.
 *
 * Dans un vrai navigateur, l'agent en dry-run (il écrit `PROJ_LOCAL_DRYRUN.md` dans le dossier traité) :
 *   - le premier prompt crée une session hors dépôt sur CE dossier, sans branche, et la lance ; la réponse s'affiche
 *     sous le texte tapé, le fichier écrit par l'agent apparaît dans Modifications ;
 *   - le second est un SUIVI de la même session (l'agent garde le contexte) ;
 *   - la conversation survit à un rechargement de la page, avec les textes tapés ;
 *   - « Nouvelle conversation » repart d'un fil vide : le prompt suivant crée une autre session ;
 *   - ce n'est PAS une session de codage : elle ne paraît ni dans Sessions ni dans ce qui les compte ;
 *   - l'agent peut poser une question : elle s'affiche dans le fil, le message suivant y répond ;
 *   - « Conversations précédentes » rouvre une conversation rangée.
 *
 * Un seul `startApp()`, un seul navigateur ; les tests s'enchaînent dans l'ordre. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, git, poserIdentiteGit, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const { dispo } = navigateurDispo();

describe('Git → Dépôt local → Assistant IA', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let dir;
  const erreurs = [];
  const sessions = async () => (await app.api('GET', '/api/local-tasks?origine=assistant')).body
    .filter((s) => /^Assistant · proj$/.test(s.label || ''));
  const passes = async (lt) => {
    const t = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    return (await app.api('GET', `/api/local-tasks/${t.id}/dirs/${t.dirs[0].id}/passes`)).body.passes;
  };
  const tours = () => page.locator('#atlIaFil .atl-ia-tour:not(.is-encours)');
  async function envoyer(texte) {
    await page.locator('#atlIaPrompt').fill(texte);
    await page.locator('#atlIaPrompt').press('Control+Enter');
  }
  async function ouvrirOnglet() {
    await page.locator('#atlCorps [data-atab="assistant"]').click();
    await page.waitForSelector('#atlCorps [data-atab="assistant"].active');
    await filCharge();
  }
  // Le fil s'ouvre sur un squelette, puis ses tours arrivent : compter avant, c'est compter zéro.
  async function filCharge() {
    await page.waitForFunction(() => { const f = document.querySelector('#atlIaFil'); return f && !f.querySelector('.sk-wrap'); });
  }

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = path.join(app.dataDir, 'postes');
    dir = path.join(racine, 'proj');
    fs.mkdirSync(dir, { recursive: true });
    git(dir, ['init', '-q', '-b', 'main']);
    poserIdentiteGit(dir);
    fs.writeFileSync(path.join(dir, 'README.md'), '# proj\n');
    git(dir, ['add', '.']);
    git(dir, ['commit', '-q', '-m', 'init']);
    assert.ok((await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).body.id);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(app.base);
    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#tab-git.active');
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlCorps [data-atab="assistant"]');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('le premier prompt : une session hors dépôt sur ce dossier, la réponse sous le texte tapé, le fichier dans Modifications', async () => {
    await ouvrirOnglet();
    assert.match(await page.locator('#atlIaFil').textContent(), /Aucune conversation/);
    // L'assistant occupe toute la largeur de l'atelier, pas la seule colonne de gauche de sa grille.
    const [large, grille] = await page.evaluate(() => [document.querySelector('#atlIa').getBoundingClientRect().width, document.querySelector('#atlGrille').getBoundingClientRect().width]);
    assert.ok(large >= grille - 1, `assistant ${large}px pour une grille de ${grille}px`);
    assert.match(await page.locator('#atlIa .atl-ia-note').textContent(), new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await envoyer('Ajoute un fichier de notes');
    await page.waitForFunction(() => /Tâche réalisée/.test((document.querySelector('#atlIaFil .atl-ia-tour:not(.is-encours) .atl-ia-rep') || {}).textContent || ''));
    assert.equal(await tours().count(), 1);
    assert.equal(await tours().first().locator('.atl-ia-moi').textContent(), 'Ajoute un fichier de notes');
    assert.ok(fs.existsSync(path.join(dir, 'PROJ_LOCAL_DRYRUN.md')), 'l’agent a travaillé dans CE dossier');
    // L'en-tête se relit à la fin du tour : le fichier écrit par l'agent est compté dans Modifications.
    await page.waitForFunction(() => /1/.test((document.querySelector('#atlCorps [data-atab="modifs"] .seg-count') || {}).textContent || ''));
    const s = await sessions();
    assert.equal(s.length, 1, 'une session hors dépôt, visible dans Sessions');
    const t = (await app.api('GET', `/api/local-tasks/${s[0].id}`)).body.task;
    assert.equal(t.dirs.length, 1);
    assert.equal(t.dirs[0].path, dir);
    assert.ok(!t.branch, 'sans branche : ni commit ni push');
    assert.equal(git(dir, ['rev-list', '--count', 'HEAD']).trim(), '1', 'rien n’a été commité');
  });

  test('le second prompt est un suivi de la même session ; le fil survit au rechargement', async () => {
    await envoyer('Et une section installation');
    await page.waitForFunction(() => document.querySelectorAll('#atlIaFil .atl-ia-tour:not(.is-encours)').length === 2);
    assert.match(await tours().nth(1).locator('.atl-ia-rep').textContent(), /Suivi appliqué/);
    const s = await sessions();
    assert.equal(s.length, 1, 'pas de seconde session');
    assert.deepEqual((await passes(s[0])).map((p) => p.kind), ['run', 'followup']);

    await page.reload();
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlCorps [data-atab="assistant"]');
    await ouvrirOnglet();
    await page.waitForFunction(() => document.querySelectorAll('#atlIaFil .atl-ia-tour').length === 2);
    assert.deepEqual(await page.locator('#atlIaFil .atl-ia-moi').allTextContents(), ['Ajoute un fichier de notes', 'Et une section installation']);
  });

  test('« Nouvelle conversation » : un fil vide, et le prompt suivant crée une autre session', async () => {
    await page.locator('#atlIaNouvelle').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    await page.locator('#confirmOk').click();
    await page.waitForFunction(() => /Aucune conversation/.test(document.querySelector('#atlIaFil').textContent));
    await envoyer('Repars de zéro');
    await page.waitForFunction(() => document.querySelectorAll('#atlIaFil .atl-ia-tour:not(.is-encours) .atl-ia-rep').length === 1
      && /Tâche réalisée/.test(document.querySelector('#atlIaFil .atl-ia-rep').textContent));
    await attendreServeur(async () => (await sessions()).length === 2, 'une seconde session');
  });

  /* « CONVERSATIONS PRÉCÉDENTES » : la conversation rangée par « Nouvelle conversation » se rouvre, avec ses tours et
     les textes tapés ; la courante prend sa place dans la liste. */
  test('« Conversations précédentes » rouvre la conversation rangée, avec ses tours', async () => {
    await page.waitForFunction(() => document.querySelector('#atlIaHistoN').textContent.trim() === '1');
    await page.locator('#atlIaHisto > summary').click();
    await page.locator('#atlIaHistoListe [data-ia-reprendre]').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    await page.locator('#atlIaHistoListe [data-ia-reprendre]').waitFor({ state: 'visible' });
    assert.match(await page.locator('#atlIaHistoListe [data-ia-reprendre]').textContent(), /Ajoute un fichier de notes/);
    await page.locator('#atlIaHistoListe [data-ia-reprendre]').click();
    await page.waitForFunction(() => document.querySelectorAll('#atlIaFil .atl-ia-tour:not(.is-encours)').length === 2);
    assert.deepEqual(await page.locator('#atlIaFil .atl-ia-moi').allTextContents(), ['Ajoute un fichier de notes', 'Et une section installation']);
    // L'autre est maintenant « précédente » ; on y revient pour la suite.
    await page.waitForFunction(() => document.querySelector('#atlIaHistoN').textContent.trim() === '1');
    await page.locator('#atlIaHisto > summary').click();
    await page.locator('#atlIaHistoListe [data-ia-reprendre]').waitFor({ state: 'visible' });
    assert.match(await page.locator('#atlIaHistoListe [data-ia-reprendre]').textContent(), /Repars de zéro/);
    await page.locator('#atlIaHistoListe [data-ia-reprendre]').click();
    await page.waitForFunction(() => document.querySelectorAll('#atlIaFil .atl-ia-tour:not(.is-encours)').length === 1);
    assert.deepEqual(await page.locator('#atlIaFil .atl-ia-moi').allTextContents(), ['Repars de zéro']);
  });

  /* CE N'EST PAS UNE SESSION DE CODAGE. Un prompt libre et sa réponse ne vivent que dans cet onglet : ni dans la liste
     de Dev IA (plus de case pour les y montrer), ni dans ce qui compte ou liste des sessions. Écran par écran — un
     futur écran qui lit `local_task` sans `HORS_ASSISTANT` (src/data/origine-session.js) doit être ajouté ici. */
  const nullePart = async (quand) => {
    const ids = (await sessions()).map((x) => x.id);
    assert.ok(ids.length >= 2, 'des conversations existent');
    const liste = (await app.api('GET', '/api/local-tasks')).body;
    assert.deepEqual(liste.filter((x) => ids.includes(x.id) || x.origine === 'assistant'), [], `${quand} : liste des sessions`);
    const statut = (await app.api('GET', '/api/status')).body;
    assert.equal(statut.tasksAToi, 0, `${quand} : rien n’attend dans la pastille`);
    const brief = JSON.stringify((await app.api('GET', '/api/brief')).body);
    assert.doesNotMatch(brief, /Assistant · proj/, `${quand} : brief`);
    const cockpit = JSON.stringify((await app.api('GET', '/api/cockpit')).body);
    assert.doesNotMatch(cockpit, /Assistant · proj/, `${quand} : vue d’ensemble`);
    const live = (await app.api('GET', '/api/live')).body;
    assert.doesNotMatch(JSON.stringify(live), /"saveur":"local"/, `${quand} : Live`);
    const notifs = JSON.stringify((await app.api('GET', '/api/notifications')).body);
    assert.doesNotMatch(notifs, /local_task_id/, `${quand} : notifications`);
  };
  test('ce n’est pas une session de codage : ni dans Sessions, ni dans les attentes, le brief, la vue d’ensemble, Live, les notifications', async () => {
    const assistant = await sessions();
    assert.equal(assistant.length, 2);
    assert.ok(assistant.every((x) => x.origine === 'assistant'), 'marquées à la création');
    await nullePart('après deux conversations');
    const autre = fs.mkdtempSync(path.join(app.dataDir, 'ldir-'));
    const ordinaire = (await app.api('POST', '/api/local-tasks', { prompt: 'Une session ordinaire', dirs: [autre] })).body;
    assert.equal(ordinaire.origine, null);

    await page.locator('nav button[data-tab="task"]').click();
    await page.waitForSelector('#tab-task.active');
    await page.locator('#tab-task .subnav [data-kind="code"]').click();
    await page.locator(`#taskList [data-local="${ordinaire.id}"]`).waitFor();
    for (const x of assistant) assert.equal(await page.locator(`#taskList [data-local="${x.id}"]`).count(), 0, 'absente de Sessions');
    assert.equal(await page.locator('#kindCountCode').textContent(), '1', 'hors du compteur');
    assert.equal(await page.locator('#taskShowAssistantBox, #taskShowAssistant').count(), 0, 'plus de case pour les y montrer');
    await app.api('DELETE', `/api/local-tasks/${ordinaire.id}`);
    // Leur coût, lui, reste compté : Statistiques → Coût les nomme, sans porte vers Sessions.
    const top = (await app.api('GET', '/api/stats?section=cout')).body.topTasks.filter((x) => x.kind === 'local');
    assert.ok(top.every((x) => x.assistant === true), JSON.stringify(top));
    // Retour à l'atelier pour la suite.
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlCorps [data-atab="assistant"]');
    await ouvrirOnglet();
  });

  /* L'AGENT POSE UNE QUESTION — le faux agent, qui rend un bloc QUESTIONS valide. Elle s'affiche dans le fil ; le
     message suivant est la réponse, et l'agent repart avec. Même en attente, rien n'en paraît ailleurs. */
  test('l’agent pose une question : elle s’affiche dans le fil, le message suivant y répond', async () => {
    const faux = creerFauxAgent(path.join(app.dataDir, 'faux-agent-q'));
    process.env.COPILOT_DRY_RUN = '0';
    try {
      await app.api('PUT', '/api/config', { agent_bin: faux.bin });
      await filCharge();
      const avant = await tours().count();
      faux.jouer('*=question');
      await envoyer('Configure le serveur');
      const q = page.locator('#atlIaQuestion');
      await q.waitFor();
      assert.match(await q.textContent(), /L’agent a une question/);
      assert.match(await q.textContent(), /Quel port écouter \?/);
      assert.match(await q.textContent(), /8080 · 9090/);
      assert.equal(await page.locator('#atlIaPrompt').getAttribute('placeholder'), 'Ta réponse à l’agent…');
      assert.equal(await page.locator('#atlIaEnvoyer').isDisabled(), false, 'on peut répondre');
      const lt = (await sessions()).find((x) => x.status === 'needs_input');
      assert.ok(lt, 'la conversation attend une réponse');
      await nullePart('pendant que l’agent attend une réponse');
      // Recharger ne perd pas la question.
      await page.reload();
      await page.locator('nav button[data-tab="git"]').click();
      await page.locator('#tab-git .subnav [data-gsub="local"]').click();
      await page.waitForSelector('#gsub-local.active #atlCorps [data-atab="assistant"]');
      await ouvrirOnglet();
      await page.locator('#atlIaQuestion').waitFor();

      faux.jouer('*=bien');
      await envoyer('Le 9090');
      await page.locator('#atlIaQuestion').waitFor({ state: 'detached' });
      await page.waitForFunction((n) => document.querySelectorAll('#atlIaFil .atl-ia-tour:not(.is-encours)').length > n
        && !document.querySelector('#atlIaStop:not([hidden])'), avant);
      const dossier = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs[0];
      assert.notEqual(dossier.status, 'needs_input');
      assert.equal((dossier.questions || [])[0].answer, 'Le 9090', 'la réponse est celle tapée dans le fil');
      await nullePart('après la réponse');
    } finally {
      process.env.COPILOT_DRY_RUN = '1';
      await app.api('PUT', '/api/config', { agent_bin: '' });
    }
  });

  /* CE QUE FAIT UN VRAI AGENT QUI TOURNE MAL — le faux agent, pas le dry-run qui répond toujours bien et tout de suite :
     un agent qui ne rend pas la main s'arrête par « Arrêter », un agent qui sort en 1 le dit ; dans les deux cas la
     saisie revient, et le fil ne gagne aucun tour. */
  test('un agent bloqué s’arrête par « Arrêter » ; un agent en échec le dit ; la saisie revient', async () => {
    const faux = creerFauxAgent(path.join(app.dataDir, 'faux-agent'));
    process.env.COPILOT_DRY_RUN = '0';
    try {
      await app.api('PUT', '/api/config', { agent_bin: faux.bin });
      await filCharge();
      const avant = await tours().count();
      faux.jouer('*=delai');
      await envoyer('Une tâche qui ne finira pas');
      await page.locator('#atlIaStop').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#atlIaEnvoyer').isDisabled(), true, 'pas de second envoi pendant qu’il travaille');
      await attendreServeur(() => faux.appels().length > 0, 'l’agent est lancé');
      await page.locator('#atlIaStop').click();
      await page.locator('#atlIaStop').waitFor({ state: 'hidden' });
      await page.waitForFunction(() => !document.querySelector('#atlIaEnvoyer').disabled);
      await filCharge();
      assert.equal(await tours().count(), avant, 'arrêté : aucun tour de plus');

      faux.jouer('*=code-1');
      await envoyer('Celle-ci échoue');
      await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /L’agent a échoué/.test(t.textContent)));
      await page.waitForFunction(() => !document.querySelector('#atlIaEnvoyer').disabled && document.querySelector('#atlIaStop').hidden);
    } finally {
      process.env.COPILOT_DRY_RUN = '1';
      await app.api('PUT', '/api/config', { agent_bin: '' });
    }
  });

  test('aucune erreur JavaScript', () => {
    assert.deepEqual(erreurs, []);
  });
  /* FIGÉS : l'en-tête du dépôt et ses onglets en haut, la saisie et « Envoyer » en bas. Sur une fenêtre basse
     la page dépasse l'écran ; où qu'on soit dans le défilement, les quatre restent dans la partie visible. */
  test('en défilant, l’en-tête du dépôt et les onglets restent en haut, la saisie et « Envoyer » en bas', async () => {
    await page.setViewportSize({ width: 1500, height: 700 });
    try {
      await ouvrirOnglet();
      // Un fil long, comme après une vraie conversation : il prend sa hauteur maximale.
      await page.evaluate(() => { document.querySelector('#atlIaFil').style.minHeight = '2000px'; });
      const visibles = () => page.evaluate(() => {
        const dans = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1; };
        return ['#atlCorps .atl-tete', '#atlCorps .atl-onglets', '#atlIaPrompt', '#atlIaForm button[type="submit"]'].filter((s) => !dans(s));
      });
      const defilable = await page.evaluate(() => document.scrollingElement.scrollHeight - window.innerHeight);
      assert.ok(defilable > 100, `la page doit dépasser l’écran pour que le test prouve quelque chose (${defilable}px)`);
      for (const y of [0, Math.round(defilable / 2), defilable]) {
        await page.evaluate((v) => window.scrollTo(0, v), y);
        await page.waitForFunction((v) => Math.abs(window.scrollY - v) <= 1, y);
        assert.deepEqual(await visibles(), [], `hors de l’écran à ${y}px : ${JSON.stringify(await page.evaluate(() => ['#atlCorps .atl-tete', '#atlIa', '#atlIaForm'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [s, Math.round(r.top), Math.round(r.bottom)]; })))}`);
      }
      // L'en-tête ne recouvre pas les onglets, ni les onglets le haut du fil.
      const [tete, onglets] = await page.evaluate(() => ['.atl-tete', '.atl-onglets-barre'].map((s) => { const r = document.querySelector(`#atlCorps ${s}`).getBoundingClientRect(); return [r.top, r.bottom]; }));
      assert.ok(onglets[0] >= tete[1] - 1, `onglets (${onglets[0]}) sous l’en-tête (${tete[1]})`);
    } finally {
      await page.evaluate(() => { document.querySelector('#atlIaFil').style.minHeight = ''; window.scrollTo(0, 0); });
      await page.setViewportSize({ width: 1500, height: 1000 });
    }
  });

});
