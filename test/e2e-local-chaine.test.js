'use strict';
/* LA CHAÎNE DE VALIDATION D'UNE SESSION HORS DÉPÔT. Elle n'existait que sur dépôt. Hors dépôt, elle vérifie la
 * branche POUSSÉE de chaque dossier, sur le dépôt que Mergerie reconnaît par son remote `origin` : une session
 * de validation sur dépôt est créée pour elle, et la chaîne ordinaire y tourne. On prouve :
 *   — le choix dans la fenêtre hors dépôt (seulement avec une branche ; le vérificateur unique, Jira et la
 *     review restent masqués), son envoi propre, sa relecture à l'édition ; côté serveur, l'auto-push forcé
 *     et la chaîne retirée sans branche ;
 *   — à la fin de la passe, la session de validation porte le dépôt reconnu au SHA poussé, et sa chaîne va
 *     au vert ; un dossier au remote inconnu n'y entre pas ; un nouveau SHA poussé est suivi ;
 *   — la carte hors dépôt dit l'état de la chaîne et ouvre la session de validation, qui ramène à elle et ne se
 *     relance pas ; supprimer la session hors dépôt emporte sa session de validation ;
 *   — la session de validation n'a pas de ligne à elle : ni dans la liste Codage (sauf venue par son lien), ni dans
 *     Supervision, où sa chaîne se lit sur la ligne de la session hors dépôt ; sa carte ne propose ni Lancer ni suivi ;
 *   — ce que la chaîne pousse (une correction) redescend dans le dossier en avance rapide quand il est propre et sur
 *     sa branche ; sinon la carte dit « à récupérer », et « Récupérer » le fait une fois le dossier prêt.
 * Agent en dry-run, git réel, faux GitLab. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { cliquerAction } = require('./helpers/cartes');
const { ongletSessions } = require('./helpers/devia');

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const { dispo } = navigateurDispo();

describe('Hors dépôt : la chaîne de validation', () => {
  let app; let connu; let inconnu; let repoId; let vId; let ltId; let valId;
  const local = async (id) => (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === id);

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = (n) => { const d = path.join(app.dataDir, n); fs.mkdirSync(d, { recursive: true }); return d; };
    connu = makeRemoteRepo(racine('chaine-connu'));
    inconnu = makeRemoteRepo(racine('chaine-inconnu'));
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/chaine-locale', url: connu.bare })).body.id;
    app.state.branches['grp/chaine-locale'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: connu.mainSha } }];
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'chaine-locale-bin-'));
    const script = path.join(bin, 'v.sh');
    fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    vId = (await app.api('POST', '/api/verifiers', {
      name: 'unitaires', kind: 'commands', commands: [script], timeout_s: 60, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }],
    })).body.id;
  });
  after(async () => { if (app) await app.stop(); });

  test('côté serveur : la chaîne force l’auto-push, et sans branche elle est retirée', async () => {
    const r = await app.api('POST', '/api/local-tasks', {
      prompt: 'Range les imports', dirs: [connu.work, inconnu.work], branch: 'feature/chaine-locale', verify_chain: [vId],
    });
    assert.equal(r.status, 200, r.text);
    ltId = r.body.id;
    assert.equal(r.body.verify_chain, JSON.stringify([vId]));
    assert.equal(r.body.auto_push, 1, 'la chaîne vérifie du code poussé');
    const sans = (await app.api('POST', '/api/local-tasks', { prompt: 'x', dirs: [connu.work], verify_chain: [vId] })).body;
    assert.equal(sans.verify_chain, null, 'sans branche, pas de chaîne');
    await app.api('DELETE', `/api/local-tasks/${sans.id}`);
  });

  test('la passe poussée : une session de validation sur le dépôt reconnu, au SHA poussé, et sa chaîne au vert', async () => {
    await app.api('POST', `/api/local-tasks/${ltId}/run`);
    await waitForJobs(app.api);
    const lt = await local(ltId);
    assert.ok(lt.validation, 'la session de validation existe');
    valId = lt.validation.task_id;
    const val = (await app.api('GET', `/api/tasks/${valId}`)).body.task;
    assert.equal(val.local_task_id, ltId);
    assert.equal(val.targets.length, 1, 'seul le dossier au remote reconnu entre dans la chaîne');
    assert.equal(val.targets[0].repo_id, repoId);
    assert.equal(val.targets[0].branch, 'feature/chaine-locale');
    assert.equal(val.targets[0].commit_sha, git(connu.bare, ['rev-parse', 'refs/heads/feature/chaine-locale']), 'le SHA poussé');
    await attendreServeur(async () => ['passed', 'validated'].includes(((await app.api('GET', `/api/tasks/${valId}/chaine`)).body || {}).status), 'la chaîne va au vert', 60000);
    await attendreServeur(async () => ['passed', 'validated'].includes(((await local(ltId)).validation || {}).status), 'la carte hors dépôt le voit');

    /* LA FRISE de la session hors dépôt porte les étapes de la chaîne : le vérificateur sur la base puis la
       branche, et « validée ». Il ne couvre que le dépôt reconnu : ses étapes vont dans la frise de ce dossier,
       « validée » dans les deux. */
    const wf = (await local(ltId)).workflow;
    const [dConnu, dInconnu] = (await local(ltId)).dirs;
    const verifs = wf.etapes.filter((e) => e.cle === 'verif');
    assert.deepEqual(verifs.map((e) => [e.cote, e.etat]), [['base', 'fait'], ['head', 'fait']]);
    for (const e of verifs) assert.deepEqual(e.cibles, [dConnu.id], 'le vérificateur va dans la frise du dossier qu’il couvre');
    const validee = wf.etapes.find((e) => e.cle === 'validee');
    assert.equal(validee.etat, 'fait');
    assert.deepEqual(validee.cibles, [dConnu.id, dInconnu.id]);

    // Relancer la session de validation elle-même est refusé : c'est la session hors dépôt qui code.
    const refus = await app.api('POST', `/api/tasks/${valId}/run`, {});
    assert.equal(refus.status, 409);
    assert.match(refus.body.error, new RegExp(`#${ltId}`));
  });

  test('un suivi pousse un nouveau SHA : la session de validation le suit', async () => {
    const avant = (await app.api('GET', `/api/tasks/${valId}`)).body.task.targets[0].commit_sha;
    await app.api('POST', `/api/local-tasks/${ltId}/followup`, { instruction: 'Encore un import' });
    await waitForJobs(app.api);
    const apres = (await app.api('GET', `/api/tasks/${valId}`)).body.task.targets[0].commit_sha;
    assert.notEqual(apres, avant);
    assert.equal(apres, git(connu.bare, ['rev-parse', 'refs/heads/feature/chaine-locale']));
    assert.equal((await app.api('GET', '/api/tasks')).body.filter((t) => t.local_task_id === ltId).length, 1, 'toujours une seule session de validation');
    await attendreServeur(async () => ['passed', 'validated'].includes(((await app.api('GET', `/api/tasks/${valId}/chaine`)).body || {}).status), 'revérifiée', 60000);
  });

  /* UNE CORRECTION DE LA CHAÎNE : un suivi de la session de validation, comme le diagnostic en envoie un — il commite
     et pousse depuis le clone de Mergerie. Le dossier de l'utilisateur, propre et sur sa branche, la reçoit seul. */
  const distante = () => git(connu.bare, ['rev-parse', 'refs/heads/feature/chaine-locale']);
  const corrigerParLaChaine = async (instruction) => {
    const r = await app.api('POST', `/api/tasks/${valId}/followup`, { instruction });
    assert.equal(r.status, 200, r.text);
    await waitForJobs(app.api);
  };

  test('une correction poussée par la chaîne redescend seule dans le dossier propre, en avance rapide', async () => {
    assert.equal(git(connu.work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/chaine-locale');
    const avant = git(connu.work, ['rev-parse', 'HEAD']);
    await corrigerParLaChaine('Corrige le test rouge');
    assert.notEqual(distante(), avant, 'la chaîne a poussé un commit');
    assert.equal(git(connu.work, ['rev-parse', 'HEAD']), distante(), 'le dossier est au commit de la chaîne');
    const lt = await local(ltId);
    assert.deepEqual(lt.validation.a_recuperer, [], 'plus rien à récupérer');
    assert.equal(app.db.prepare('SELECT commit_sha FROM local_task_dir WHERE task_id = ? AND repo_id = ?').get(ltId, repoId).commit_sha, distante());
  });

  test('dossier modifié : la correction attend, la carte le dit, « Récupérer » refuse puis avance une fois le dossier propre', async () => {
    const fichier = fs.readdirSync(connu.work).find((f) => fs.statSync(path.join(connu.work, f)).isFile() && f !== '.git');
    const original = fs.readFileSync(path.join(connu.work, fichier), 'utf8');
    fs.writeFileSync(path.join(connu.work, fichier), `${original}\n// en cours\n`);
    const avant = git(connu.work, ['rev-parse', 'HEAD']);
    await corrigerParLaChaine('Corrige encore');
    assert.equal(git(connu.work, ['rev-parse', 'HEAD']), avant, 'un dossier modifié ne bouge pas');
    const retard = (await local(ltId)).validation.a_recuperer;
    assert.equal(retard.length, 1);
    assert.equal(retard[0].sha, distante());
    const refus = await app.api('POST', `/api/local-tasks/${ltId}/chaine/recuperer`);
    assert.equal(refus.status, 200, refus.text);
    assert.deepEqual(refus.body.dossiers.map((d) => [d.ok, d.raison]), [[false, 'dirty']]);
    fs.writeFileSync(path.join(connu.work, fichier), original);
    const ok = await app.api('POST', `/api/local-tasks/${ltId}/chaine/recuperer`);
    assert.deepEqual(ok.body.dossiers.map((d) => d.ok), [true]);
    assert.equal(git(connu.work, ['rev-parse', 'HEAD']), distante());
    assert.deepEqual((await local(ltId)).validation.a_recuperer, []);
  });

  test('Supervision : pas de ligne pour la session de validation, sa chaîne se lit sur la session hors dépôt', async () => {
    await waitForJobs(app.api);
    const c = (await app.api('GET', '/api/cockpit')).body;
    const lignes = [...c.a_toi, ...c.pret, ...c.en_cours, ...c.termine];
    assert.ok(!lignes.some((l) => l.task_id === valId), 'la session de validation n’a pas de ligne');
    const sienne = lignes.find((l) => l.kind === 'local' && l.local_id === ltId);
    assert.ok(sienne, 'la session hors dépôt en a une');
    assert.equal(sienne.validation_task_id, valId);
    assert.ok(sienne.chaine, 'avec l’état de la chaîne');
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let nav; let page; const erreurs = [];
    before(async () => {
      nav = await lancerNavigateur();
      page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.locator('[data-tab="task"]').click();
      await ongletSessions(page, 'local');
    });
    after(async () => { if (nav) await nav.close(); });

    test('la fenêtre hors dépôt : la chaîne avec une branche seulement, relue à l’édition', async () => {
      await page.waitForSelector('#btnNewTask:not([hidden])');
      await page.locator('#btnNewTask').click();
      await page.waitForSelector('#taskModal:not([hidden])');
      assert.equal(await page.locator('#taskChaineBox').isVisible(), false, 'sans branche : pas de chaîne');
      await page.locator('#taskLocalBranch').fill('feature/essai');
      await page.locator('#taskChaineBox').waitFor();
      assert.equal(await page.locator('#taskVerifier').isVisible(), false, 'le vérificateur unique reste masqué');
      assert.equal(await page.locator('#taskReviewAfterRow').isVisible(), false);
      await page.locator(`#taskChaineList .task-chaine-pick[value="${vId}"]`).check();
      assert.equal(await page.locator('#taskForm [name="auto_push"]').isChecked(), true, 'la chaîne coche l’auto-push…');
      assert.equal(await page.locator('#taskForm [name="auto_push"]').isDisabled(), true, '…et le verrouille');
      await page.evaluate(() => closeTaskModal());
      await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });

      /* L'édition relit la chaîne de la session. Une session à un dossier, sous une racine locale déclarée : la
         fenêtre retrouve ses dossiers par leur racine et leur nom. */
      await app.api('POST', '/api/local-roots', { path: path.dirname(connu.work) });
      const editee = (await app.api('POST', '/api/local-tasks', { prompt: 'À éditer', dirs: [connu.work], branch: 'feature/editee', verify_chain: [vId] })).body.id;
      await page.evaluate(() => loadTasks());
      await cliquerAction(page.locator(`#taskList [data-local="${editee}"] [data-ledit="${editee}"]`));
      await page.waitForSelector('#taskModal:not([hidden])');
      await page.locator('#taskChaineBox').waitFor();
      assert.equal(await page.locator(`#taskChaineList .task-chaine-pick[value="${vId}"]`).isChecked(), true);
      await page.locator(`#taskChaineList .task-chaine-pick[value="${vId}"]`).uncheck();
      await page.locator('#taskSubmit').click();
      await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
      await attendreServeur(async () => (await local(editee)).verify_chain === null, 'décochée à l’édition, enregistrée');
      assert.equal((await local(editee)).branch, 'feature/editee', 'la branche reste');
      await app.api('DELETE', `/api/local-tasks/${editee}`);
    });

    test('la carte dit l’état de la chaîne et ouvre la session de validation, qui ramène à elle', async () => {
      await ongletSessions(page, 'local');
      const ligne = page.locator(`#taskList [data-chaine-locale="${ltId}"]`);
      await ligne.waitFor();
      // La frise de la carte montre la validation, dans le dossier que le vérificateur couvre.
      const dConnu = (await local(ltId)).dirs[0];
      await page.locator(`#taskList [data-local="${ltId}"] [data-frise-cible="${dConnu.id}"] .frise-phase.ph-validation`).waitFor({ state: 'attached' });
      assert.match(await ligne.textContent(), /Chaîne de validation/);
      // La liste Codage ne la montre pas d'elle-même, et ne la compte pas.
      await ongletSessions(page, 'code');
      await page.locator('#taskList').waitFor();
      assert.equal(await page.locator(`#taskList .task-row[data-task="${valId}"]`).count(), 0, 'pas dans la liste Codage');
      // « Codage » compte les deux sources — sans la session de validation, qui vit sous sa session hors dépôt.
      const n = (await app.api('GET', '/api/tasks')).body.filter((x) => x.kind !== 'explore' && !x.local_task_id).length
        + (await app.api('GET', '/api/local-tasks')).body.length;
      // La session hors dépôt supprimée juste avant via l'API : la liste la relit, puis on attend le compte.
      await page.evaluate(() => loadTasks());
      await page.waitForFunction((v) => document.querySelector('#kindCountCode').textContent === v, String(n));
      await ongletSessions(page, 'local');
      await ligne.locator('[data-lchaine-open]').click();
      const carte = page.locator(`#taskList .task-row[data-task="${valId}"]`);
      await carte.waitFor();
      assert.match(await carte.locator('.task-validation-locale').textContent(), new RegExp(`#${ltId}`));
      // Elle dit ce qu'elle est, et ne se lance ni ne se suit.
      assert.match(await carte.locator('.task-validation-note').textContent(), new RegExp(`#${ltId}`));
      assert.equal(await carte.locator('[data-trun], [data-tfollow], [data-tconverge], [data-tedit], [data-trunone]').count(), 0);
      await carte.locator('.task-validation-locale').click();
      await page.locator(`#taskList [data-local="${ltId}"]`).waitFor();
      assert.deepEqual(erreurs, []);
    });

    test('une correction en attente : la carte le dit, « Récupérer » l’amène dans le dossier', async () => {
      const fichier = fs.readdirSync(connu.work).find((f) => fs.statSync(path.join(connu.work, f)).isFile() && f !== '.git');
      const original = fs.readFileSync(path.join(connu.work, fichier), 'utf8');
      fs.writeFileSync(path.join(connu.work, fichier), `${original}\n// en cours\n`);
      await corrigerParLaChaine('Corrige depuis l’écran');
      fs.writeFileSync(path.join(connu.work, fichier), original);
      await page.evaluate(() => loadTasks());
      const attente = page.locator(`#taskList [data-local="${ltId}"] .task-chaine-pull`);
      await attente.waitFor();
      /* SUR LE RUNNER (2 cœurs), le clic tombait sur un refus qu'on ne voyait pas — la carte restait, et le test
         échouait par délai, muet. On lit la réponse du clic : « busy » (un job de la session tourne encore) est un
         état qu'on a le droit de quitter, on attend les jobs et on reclique ; tout autre refus échoue en le nommant.
         Et le clic peut ne RIEN envoyer : la liste se redessine toutes les 1,5 s, le bouton (son écouteur est posé au
         rendu) est remplacé sous le curseur. Pas de requête en 5 s : on reclique, le nouveau bouton a le sien. */
      let dossiers = null;
      for (let essai = 0; essai < 8; essai++) {
        await waitForJobs(app.api);
        const [rep] = await Promise.all([
          page.waitForResponse((r) => r.url().includes(`/api/local-tasks/${ltId}/chaine/recuperer`) && r.request().method() === 'POST', { timeout: 5000 }).catch(() => null),
          page.locator(`#taskList [data-local="${ltId}"] [data-lchaine-pull]`).click(),
        ]);
        if (!rep) continue;
        dossiers = (await rep.json()).dossiers || [];
        if (!dossiers.some((d) => !d.ok && d.raison === 'busy')) break;
      }
      assert.ok(dossiers, 'aucun clic sur « Récupérer » n’a envoyé de requête');
      assert.deepEqual(dossiers.filter((d) => !d.ok).map((d) => d.raison), [], 'la récupération refusée');
      assert.equal(git(connu.work, ['rev-parse', 'HEAD']), distante());
      await attente.waitFor({ state: 'detached' });
      assert.deepEqual(erreurs, []);
    });
  });

  test('retirer la chaîne de la session hors dépôt la retire aussi de sa session de validation', async () => {
    const r = await app.api('PUT', `/api/local-tasks/${ltId}`, { verify_chain: [] });
    assert.equal(r.status, 200, r.text);
    assert.equal((await app.api('GET', `/api/tasks/${valId}`)).body.task.verify_chain, null, 'tout de suite, pas à la prochaine passe');
    assert.ok(!(await local(ltId)).workflow.etapes.some((e) => e.cle === 'verif'), 'la frise ne la montre plus');
  });

  test('supprimer la session hors dépôt emporte sa session de validation', async () => {
    await app.api('DELETE', `/api/local-tasks/${ltId}`);
    assert.equal((await app.api('GET', `/api/tasks/${valId}`)).status, 400);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM verif_chaine WHERE task_id = ?').get(valId).c, 0);
  });
});
