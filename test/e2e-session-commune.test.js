'use strict';
/* « UN SEUL AGENT POUR TOUS LES DÉPÔTS » (session commune). Une session de codage à plusieurs dépôts lance d'ordinaire
   une passe isolée par dépôt ; cochée, UNE passe travaille dans tous à la fois, depuis un espace où chacun a son lien
   sous un nom court. À la fin, chaque dépôt modifié a son commit ; un dépôt non touché passe « inchangé », sans
   erreur. On le prouve par l'API (espace, consigne, découpage, suivis, plan, questions), puis à l'écran (la case,
   le badge, pas de « Lancer » par ligne). En dry-run, `DRYRUN_DEPOTS=a,b` dans la demande dit où l'agent simulé
   écrit. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Session commune — un seul agent pour tous les dépôts', () => {
  let app; let navigateur; let page; let espace; let wf;
  let n = 0;
  const depot = async (nom) => {
    const r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `${nom.replace(/\//g, '-')}-`)));
    app.state.mrs[nom] = app.state.mrs[nom] || [];   // le faux GitLab : la convergence y ouvre ses MR
    return (await app.api('POST', '/api/repos', { url: r.url, project: nom })).body.id;
  };
  const tache = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task;
  const passes = (taskId) => app.db
    .prepare("SELECT unit_id, kind, prompt FROM agent_pass WHERE scope = 'task' AND task_id = ? ORDER BY id").all(taskId);

  /* Trois dépôts : un projet et deux librairies, sous des noms uniques à chaque appel. `prompt` peut être une
     fonction des noms dans l'espace — pour viser certains dépôts en dry-run. */
  async function session(prompt, extra = {}) {
    n += 1;
    const nomsAttendus = [`app${n}`, `lib-a${n}`, `lib-b${n}`];
    if (typeof prompt === 'function') prompt = prompt(nomsAttendus);
    const ids = [await depot(`grp/app${n}`), await depot(`grp/libs/lib-a${n}`), await depot(`grp/libs/lib-b${n}`)];
    const { body: t, status } = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt, commune: true, ...extra,
      targets: ids.map((id) => ({ repo_id: id, branch: `ai/php83-${n}` })),
    });
    assert.equal(status, 200, JSON.stringify(t));
    return { t, noms: nomsAttendus };
  }

  before(async () => {
    app = await startApp(); await app.configure({ review_explain: '0', converge_threshold: '8', converge_max_passes: '3' });
    // eslint-disable-next-line global-require
    espace = require('../src/session/espace');
    // eslint-disable-next-line global-require
    wf = require('../src/jobs/workflow');
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  test('les noms dans l’espace : courts, chemin aplati en cas de collision seulement, figés une fois donnés', () => {
    const noms = espace.nommer([
      { id: 1, chemin: 'grp/app' }, { id: 2, chemin: 'grp/libs/lib-a' }, { id: 3, chemin: 'autre/libs/lib-a' },
      { id: 4, chemin: 'grp/contexte' },
    ]);
    assert.equal(noms.get(1), 'app');
    assert.equal(noms.get(2), 'grp-libs-lib-a', 'collision : chacun remonte jusqu’à se distinguer');
    assert.equal(noms.get(3), 'autre-libs-lib-a');
    assert.notEqual(noms.get(4), 'contexte', '« contexte » est réservé aux dépôts liés');
    const figes = espace.nommer([{ id: 1, chemin: 'grp/app', nom: 'app' }, { id: 5, chemin: 'x/app' }]);
    assert.equal(figes.get(1), 'app', 'un nom figé ne bouge pas');
    assert.equal(figes.get(5), 'x-app', 'le nouveau venu se distingue, lui');
  });

  test('une seule passe, dans un espace à liens ; chaque dépôt modifié est commité, l’autre passe « inchangé »', async () => {
    const { t, noms } = await session((x) => `Migre en PHP 8.3 DRYRUN_DEPOTS=${x[0]},${x[1]}`);
    assert.equal(t.commune, 1, 'l’option est persistée');
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const task = await tache(t.id);
    const [c1, c2, c3] = task.targets;
    assert.equal(c1.status, 'committed', c1.last_error || '');
    assert.equal(c2.status, 'committed', c2.last_error || '');
    assert.equal(c3.status, 'unchanged', 'la librairie non touchée n’est pas une erreur');
    assert.ok(c1.commit_sha && c2.commit_sha && !c3.commit_sha);
    assert.notEqual(task.status, 'error', task.last_error || '');
    assert.deepEqual(task.targets.map((x) => x.espace_nom), noms, 'les noms sont figés sur les lignes');

    const p = passes(t.id);
    assert.equal(p.length, 1, 'une seule passe d’agent pour les trois dépôts');
    assert.match(p[0].prompt, /ESPACE DE TRAVAIL COMMUN/);
    for (const nom of noms) assert.match(p[0].prompt, new RegExp(`\`${nom}/\``));
    assert.doesNotMatch(p[0].prompt, /PÉRIMÈTRE DE CETTE PASSE/, 'pas de bloc « ne touche qu’à ce dépôt »');

    const dossier = path.join(app.dataDir, 'tasks', String(t.id), 'espace');
    for (const nom of noms) assert.ok(fs.lstatSync(path.join(dossier, nom)).isSymbolicLink(), `${nom} est un lien`);

    // La frise : l'inchangé est sauté, rien ne l'attend.
    const etapes = wf.frise(app.db.prepare('SELECT * FROM task WHERE id = ?').get(t.id)).etapes.filter((e) => e.cible === c3.id);
    assert.deepEqual(etapes.map((e) => [e.cle, e.etat]), [['code', 'saute']]);
  });

  test('aucun dépôt touché : la session échoue avec un message clair', async () => {
    const { t } = await session('Rien à faire DRYRUN_DEPOTS=aucun');
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const task = await tache(t.id);
    assert.equal(task.status, 'error');
    assert.match(task.targets[0].last_error, /Aucun dépôt n’a été modifié|No repository was changed/);
  });

  test('un suivi envoyé depuis une ligne est une passe commune, centrée sur ce dépôt', async () => {
    const { t, noms } = await session('Migre tout');
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const tgs = (await tache(t.id)).targets;
    assert.ok(tgs.every((x) => x.status === 'committed'), JSON.stringify(tgs.map((x) => [x.status, x.last_error])));
    const r = await app.api('POST', `/api/tasks/${t.id}/followup`, { instruction: `Corrige le typage DRYRUN_DEPOTS=${noms[2]}`, targets: [tgs[2].id] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitForJobs(app.api, { timeout: 120000 });
    const p = passes(t.id);
    assert.equal(p.length, 2, 'une passe de plus, pas une par dépôt');
    assert.equal(p[1].kind, 'followup');
    assert.match(p[1].prompt, new RegExp(`Ce suivi porte d'abord sur le dépôt \`${noms[2]}/\``));
    const apres = (await tache(t.id)).targets;
    assert.notEqual(apres[2].commit_sha, tgs[2].commit_sha, 'le dépôt visé a un nouveau commit');
    assert.equal(apres[0].commit_sha, tgs[0].commit_sha, 'les autres gardent le leur');
    assert.equal(apres[0].status, 'committed', 'et leur état');
  });

  test('planifier d’abord : un seul plan pour tous, puis « Approuver et coder » code partout', async () => {
    const { t } = await session('Migre tout', { plan_first: true });
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    let task = await tache(t.id);
    assert.equal(task.status, 'planned', task.last_error || '');
    assert.ok(task.targets.every((x) => x.status === 'planned' && !x.commit_sha));
    assert.equal(passes(t.id).length, 1, 'un seul plan');
    const ok = await app.api('POST', `/api/tasks/${t.id}/approve-plan`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    await waitForJobs(app.api, { timeout: 120000 });
    task = await tache(t.id);
    assert.ok(task.targets.every((x) => x.status === 'committed'), JSON.stringify(task.targets.map((x) => [x.status, x.last_error])));
    assert.equal(passes(t.id).length, 2);
  });

  test('questions : un seul formulaire, sur la première ligne ; la réponse reprend la passe commune', async () => {
    const { t } = await session('Migre tout', { ask_questions: true });
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    let task = await tache(t.id);
    assert.equal(task.status, 'needs_input', task.last_error || '');
    const [q, ...autres] = task.targets;
    assert.ok(q.questions_json, 'les questions sont sur la première ligne');
    assert.ok(autres.every((x) => x.status === 'needs_input' && !x.questions_json), 'les autres attendent sans formulaire');
    const answers = Object.fromEntries(JSON.parse(q.questions_json).map((x) => [x.id, 'oui']));
    const ans = await app.api('POST', `/api/tasks/${t.id}/targets/${q.id}/answer`, { answers });
    assert.equal(ans.status, 200, JSON.stringify(ans.body));
    await waitForJobs(app.api, { timeout: 120000 });
    task = await tache(t.id);
    assert.ok(task.targets.every((x) => x.status === 'committed'), JSON.stringify(task.targets.map((x) => [x.status, x.last_error])));
  });

  test('décochée à l’édition : la session repart en passes par dépôt', async () => {
    const { t } = await session('Migre tout');
    assert.equal((await app.api('PUT', `/api/tasks/${t.id}`, { commune: false })).body.commune, 0);
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    assert.equal(passes(t.id).length, 3, 'une passe par dépôt');
  });

  /* CONVERGER : le code en UNE passe commune, puis chaque MR converge séparément ; la correction d'une MR repasse par
     la session commune, centrée sur son dépôt. Le dépôt inchangé n'a ni MR ni convergence. */
  test('converger : une passe commune, une MR par dépôt modifié, la correction passe par l’agent commun', async () => {
    const { t, noms } = await session((x) => `Migre tout DRYRUN_DEPOTS=${x[0]},${x[1]}`);
    const job = await app.api('POST', `/api/tasks/${t.id}/converge`, { threshold: 9, maxPasses: 1 });
    assert.equal(job.status, 200, JSON.stringify(job.body));
    await waitForJobs(app.api, { timeout: 180000 });
    const task = await tache(t.id);
    const [c1, c2, c3] = task.targets;
    assert.ok(c1.mr_iid && c2.mr_iid, `une MR par dépôt modifié (${task.targets.map((x) => `${x.status}:${x.last_error || ''}`).join(' | ')})`);
    assert.equal(c3.status, 'unchanged');
    assert.ok(!c3.mr_iid, 'pas de MR pour le dépôt inchangé');
    const p = passes(t.id);
    assert.equal(p.filter((x) => x.kind === 'converge').length, 1, 'le code : une seule passe pour les trois dépôts');
    const fixes = p.filter((x) => x.kind === 'converge-fix');
    assert.ok(fixes.length >= 1, 'au moins une correction (seuil 9, le faux relecteur note 8)');
    assert.match(fixes[0].prompt, /ESPACE DE TRAVAIL COMMUN/, 'la correction passe par l’espace commun');
    assert.match(fixes[0].prompt, new RegExp(`porte d'abord sur le dépôt \`${noms[0]}/\``), '…centrée sur le dépôt de la MR');
  });

  /* HORS DÉPÔT : la même passe commune, sur des dossiers locaux. Ici, pas de clone — les liens pointent sur les
     dossiers eux-mêmes ; un dossier non touché passe « inchangé ». */
  test('hors dépôt : une seule passe pour tous les dossiers, l’inchangé n’est pas une erreur', async () => {
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'lcommune-'));
    const dirs = ['site', 'theme', 'outils'].map((x) => { const p = path.join(racine, x); fs.mkdirSync(p); fs.writeFileSync(path.join(p, 'a.txt'), 'x'); return p; });
    const { body: lt, status } = await app.api('POST', '/api/local-tasks', { prompt: 'Passe en PHP 8.3 DRYRUN_DEPOTS=site,theme', dirs, commune: true });
    assert.equal(status, 200, JSON.stringify(lt));
    assert.equal(lt.commune, 1);
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const task = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    assert.deepEqual(task.dirs.map((d) => d.status), ['done', 'done', 'unchanged'], JSON.stringify(task.dirs.map((d) => d.last_error)));
    assert.notEqual(task.status, 'error');
    assert.deepEqual(task.dirs.map((d) => d.espace_nom), ['site', 'theme', 'outils']);
    assert.ok(fs.existsSync(path.join(dirs[0], 'PROJ_LOCAL_DRYRUN.md')) && !fs.existsSync(path.join(dirs[2], 'PROJ_LOCAL_DRYRUN.md')));
    const p = app.db.prepare("SELECT unit_id, prompt FROM agent_pass WHERE scope = 'local' AND task_id = ?").all(lt.id);
    assert.equal(p.length, 1, 'une seule passe');
    assert.match(p[0].prompt, /ESPACE DE TRAVAIL COMMUN/);
    assert.match(p[0].prompt, /dans les dossiers de l’espace de travail/);
    assert.doesNotMatch(p[0].prompt, /PÉRIMÈTRE DE CETTE PASSE/);
    // Le script exporté lancerait une passe par dossier : refusé tant que la case est cochée.
    assert.equal((await app.api('GET', `/api/local-tasks/${lt.id}/script`)).status, 400);
    // Un suivi depuis la ligne d'un dossier : une passe commune de plus, centrée sur lui.
    const r = await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Ajoute un log', dirs: [task.dirs[2].id] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitForJobs(app.api, { timeout: 120000 });
    const p2 = app.db.prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'local' AND task_id = ? ORDER BY id").all(lt.id);
    assert.equal(p2.length, 2);
    assert.match(p2[1].prompt, /Ce suivi porte d'abord sur le dossier `outils\/`/);
    const apres = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs;
    assert.deepEqual(apres.map((d) => d.status), ['done', 'done', 'done'], 'le dossier visé a changé ; les autres gardent « fait »');
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage();
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
    });

    test('la case n’apparaît qu’à partir de deux dépôts ; la carte porte le badge, sans « Lancer » par ligne', async () => {
      await page.locator('#tab-task .subnav [data-kind="code"]').click();
      await page.locator('#btnNewTask').click();
      const row = page.locator('#taskCommuneRow');
      await page.locator('#taskModal').waitFor();
      await row.waitFor({ state: 'hidden' });
      await page.locator('#addTarget').click();
      await row.waitFor({ state: 'visible' });
      await page.locator('#taskCancel').click();

      const { t } = await session('Migre tout');
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      const carte = `#taskList .task-row[data-task="${t.id}"]`;
      await page.locator(`${carte} .sp-tag-commune`).waitFor();
      const pli = page.locator(`${carte} [data-tfold][aria-expanded="false"]`);
      if (await pli.count()) await pli.click();
      await page.locator(`${carte} .target-bloc`).first().waitFor();
      assert.equal(await page.locator(`${carte} [data-tgrun]`).count(), 0, 'pas de « Lancer » par ligne');
    });
  });
});
