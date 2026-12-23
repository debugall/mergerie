'use strict';
/* « Converger » depuis une session de dev IA — du prompt à la MR convergée, de bout en
   bout (vrais dépôts git locaux, agent en dry-run, faux GitLab). Le NOUVEAU morceau est
   l'amorce : dev IA → commit → push → CRÉE la MR → upsert ciblé → délègue à convergeRun
   (déjà testé par ailleurs). En dry-run, le dev produit une branche à 1 fichier de diff
   → review notée 8/10 par le mock → convergence immédiate (le fond de la boucle est
   couvert par e2e-converge.test.js). On vérifie ici l'amorce et le multi-projet en série. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, git, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

describe('Converger depuis une session de dev IA', () => {
  let app;
  let mrVerdict;   // la MR convergée avec un vérificateur : son verdict se lit à l'écran, plus bas

  async function addRepo(key, project) {
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `remote-${key}-`)), { branch: `feature/${key}` });
    app.state.mrs[project] = app.state.mrs[project] || [];
    const repoId = (await app.api('POST', '/api/repos', { url: repo.url, project })).body.id;
    return { repo, repoId, project };
  }

  before(async () => {
    app = await startApp();
    await app.configure({ review_explain: '0', converge_threshold: '8', converge_max_passes: '3' });
  });

  after(async () => { await app.stop(); });

  test('mono-projet : dev → push → crée la MR → review → convergé', async () => {
    const { repo, repoId, project } = await addRepo('mono', 'grp/mono');

    // Session de codage sur une branche NEUVE (l'IA la crée depuis main).
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un endpoint /health',
      targets: [{ repo_id: repoId, branch: 'ai/health', base_branch: 'main' }],
    })).body;

    // Converger : seuil 8. Le dev dry-run produit une branche à 1 fichier → review 8/10 → convergé d'emblée.
    const job = await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    assert.equal(job.body.kind, 'converge-session');
    await waitForJobs(app.api);

    // La branche a été CRÉÉE et POUSSÉE sur le dépôt distant.
    assert.doesNotThrow(() => git(repo.bare, ['rev-parse', 'ai/health']), 'la branche ai/health existe sur origin');

    // Une MR a été créée et rattachée au projet de la session.
    const tg = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0];
    assert.ok(tg.mr_iid, 'une MR a été ouverte pour la session');

    // La MR est en base, reviewée, et sa convergence est enregistrée.
    const mrRow = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === project && m.source_branch === 'ai/health');
    assert.ok(mrRow, 'la MR créée est upsertée dans la liste');
    const detail = (await app.api('GET', `/api/mrs/${mrRow.id}`)).body;
    assert.equal(detail.mr.iid, tg.mr_iid);
    assert.ok(detail.convergence, 'une run de convergence existe');
    assert.equal(detail.convergence.status, 'converged');
    assert.equal(detail.convergence.passes_done, 0, 'déjà au seuil : aucune correction');
    assert.equal(detail.convergence.best_note, 8);
  });

  /* « …PUIS CONVERGER » RETENU : la case vit sur la session ; son premier « Lancer » converge, une relance non. */
  test('« …puis converger » retenu : modifiable avant le lancement, le premier « Lancer » converge, la frise l’annonce', async () => {
    const { repoId } = await addRepo('retenue', 'grp/retenue');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un endpoint /version', converge_after: true,
      targets: [{ repo_id: repoId, branch: 'ai/version', base_branch: 'main' }],
    })).body;
    assert.equal(task.converge_after, 1);
    const ligne = async () => Object.values((await app.api('GET', '/api/cockpit')).body).flat().find((l) => l && l.task_id === task.id);
    assert.deepEqual((await ligne()).workflow.etapes.slice(0, 3).map((e) => `${e.cle}${e.n == null ? '' : e.n}:${e.etat}`),
      ['code:a_venir', 'push:a_venir', 'review0:a_venir'], 'la convergence fait partie de ce qui va se passer');
    // Décochée puis recochée avant le lancement : la route d'édition la prend.
    assert.equal((await app.api('PUT', `/api/tasks/${task.id}`, { converge_after: false })).body.converge_after, 0);
    assert.equal((await app.api('PUT', `/api/tasks/${task.id}`, { converge_after: true })).body.converge_after, 1);
    const job = await app.api('POST', `/api/tasks/${task.id}/run`, {});
    assert.equal(job.body.kind, 'converge-session', 'le premier lancement converge');
    await waitForJobs(app.api);
    const tg = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0];
    assert.ok(tg.mr_iid, 'la MR est ouverte');
    assert.ok((await ligne()).workflow.etapes.some((e) => e.cle === 'converge-fin' && e.etat === 'fait'));
    // Convergée : la case se modifie encore, mais « Relancer » reste une relance — on reconverge depuis la carte.
    assert.equal((await app.api('PUT', `/api/tasks/${task.id}`, { converge_after: true })).body.converge_after, 1);
    const relance = await app.api('POST', `/api/tasks/${task.id}/run`, {});
    assert.equal(relance.body.kind, 'task');
    await waitForJobs(app.api);
  });

  /* « PLANIFIER D'ABORD » + « …PUIS CONVERGER » : le lancement rend le plan et s'arrête — la convergence codait
     directement, sans plan. L'approbation code le plan, puis la convergence prend la suite (push, MR, boucle). */
  test('« Planifier d’abord » avec « …puis converger » : le plan d’abord, la convergence après l’approbation', async () => {
    const { repoId } = await addRepo('plan', 'grp/plan');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un endpoint /plan', plan_first: true, converge_after: true,
      targets: [{ repo_id: repoId, branch: 'ai/plan', base_branch: 'main' }],
    })).body;
    assert.equal(task.plan_first, 1);
    const job = await app.api('POST', `/api/tasks/${task.id}/run`, {});
    assert.equal(job.body.kind, 'task', 'le premier lancement planifie, il ne converge pas');
    await waitForJobs(app.api);
    let lue = (await app.api('GET', `/api/tasks/${task.id}`)).body.task;
    assert.equal(lue.status, 'planned', `la session attend l’approbation (${lue.last_error || ''})`);
    assert.ok(!lue.targets[0].commit_sha && !lue.targets[0].mr_iid, 'rien n’est codé ni ouvert');
    // Relancer avant d'approuver replanifie, toujours sans converger.
    assert.equal((await app.api('POST', `/api/tasks/${task.id}/run`, {})).body.kind, 'task');
    await waitForJobs(app.api);
    const ok = await app.api('POST', `/api/tasks/${task.id}/approve-plan`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    await waitForJobs(app.api);
    lue = (await app.api('GET', `/api/tasks/${task.id}`)).body.task;
    assert.ok(lue.targets[0].commit_sha, `le plan approuvé est codé (${lue.last_error || ''})`);
    assert.ok(lue.targets[0].mr_iid, 'la convergence a suivi : la MR est ouverte');
    const mrRow = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === 'grp/plan' && m.source_branch === 'ai/plan');
    assert.equal((await app.api('GET', `/api/mrs/${mrRow.id}`)).body.convergence.status, 'converged');
  });

  /* PLUSIEURS PROJETS : approuver le plan d'UN projet ne doit faire coder que lui. La convergence (enchaînée ou
     demandée à la main) laisse de côté un projet dont le plan n'est pas approuvé ; la dernière approbation l'enchaîne. */
  test('« Planifier d’abord » multi-projets : la convergence ne code jamais un plan non approuvé', async () => {
    const a = await addRepo('pa', 'grp/pa');
    const b = await addRepo('pb', 'grp/pb');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un endpoint /multi', plan_first: true, converge_after: true,
      targets: [{ repo_id: a.repoId, branch: 'ai/multi', base_branch: 'main' }, { repo_id: b.repoId, branch: 'ai/multi', base_branch: 'main' }],
    })).body;
    await app.api('POST', `/api/tasks/${task.id}/run`, {});
    await waitForJobs(app.api);
    const cibles = async () => (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets;
    const [ta, tb] = await cibles();
    assert.deepEqual([ta.status, tb.status], ['planned', 'planned']);
    assert.equal((await app.api('POST', `/api/tasks/${task.id}/approve-plan`, { targets: [ta.id] })).status, 200);
    await waitForJobs(app.api);
    let [la, lb] = await cibles();
    assert.ok(la.commit_sha, 'le projet approuvé est codé');
    assert.ok(!la.mr_iid, 'pas de convergence tant qu’un autre plan attend');
    assert.equal(lb.status, 'planned');
    assert.ok(!lb.commit_sha);
    // Converger à la main : le projet sans plan approuvé reste de côté.
    await app.api('POST', `/api/tasks/${task.id}/converge`, {});
    await waitForJobs(app.api);
    [la, lb] = await cibles();
    assert.ok(la.mr_iid, 'le projet approuvé converge');
    assert.ok(!lb.commit_sha && !lb.mr_iid, 'jamais codé sans approbation');
    assert.equal(lb.status, 'planned');
    // Approuvé à son tour, il est codé ; déjà convergée une fois, la session reconverge depuis la carte.
    assert.equal((await app.api('POST', `/api/tasks/${task.id}/approve-plan`, { targets: [lb.id] })).status, 200);
    await waitForJobs(app.api);
    [la, lb] = await cibles();
    assert.ok(lb.commit_sha, `le second plan approuvé est codé (${lb.last_error || ''})`);
    await app.api('POST', `/api/tasks/${task.id}/converge`, {});
    await waitForJobs(app.api);
    [la, lb] = await cibles();
    assert.ok(la.mr_iid && lb.mr_iid, 'les deux projets ont leur MR');
  });

  /* COCHÉE APRÈS COUP : une session lancée sans convergence, rouverte, « …puis converger » coché — le prochain
     « Lancer » complet converge, et la frise l'annonce dès l'enregistrement. */
  test('« …puis converger » coché sur une session déjà lancée : le prochain lancement complet converge', async () => {
    const { repoId } = await addRepo('apres', 'grp/apres');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un endpoint /sante',
      targets: [{ repo_id: repoId, branch: 'ai/sante', base_branch: 'main' }],
    })).body;
    await app.api('POST', `/api/tasks/${task.id}/run`, {});
    await waitForJobs(app.api);
    assert.notEqual((await app.api('GET', `/api/tasks/${task.id}`)).body.task.status, 'new');
    const ligne = async () => Object.values((await app.api('GET', '/api/cockpit')).body).flat().find((l) => l && l.task_id === task.id);
    const avecBoucle = async () => ((await ligne()) || { workflow: { etapes: [] } }).workflow.etapes.some((e) => e.cle === 'review' || /^review/.test(e.cle));
    assert.equal((await app.api('PUT', `/api/tasks/${task.id}`, { converge_after: true })).body.converge_after, 1, 'la case s’enregistre après le lancement');
    if (await ligne()) assert.equal(await avecBoucle(), true, 'la frise annonce la convergence à venir');
    const job = await app.api('POST', `/api/tasks/${task.id}/run`, {});
    assert.equal(job.body.kind, 'converge-session', 'le lancement complet converge');
    await waitForJobs(app.api);
    assert.ok((await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0].mr_iid, 'la MR est ouverte');
    // Relancer un seul projet reste une relance, et une fois convergée la session ne reconverge pas d'elle-même.
    const relance = await app.api('POST', `/api/tasks/${task.id}/run`, {});
    assert.equal(relance.body.kind, 'task');
    await waitForJobs(app.api);
  });

  /* « CONTINUER » DEPUIS LE COCKPIT : une convergence coupée (serveur arrêté pendant la review) arrête la frise sur
     cette étape ; l'action proposée reprend la convergence, sans recoder, et la frise va au bout. */
  test('une convergence coupée : le cockpit propose de la reprendre, et la reprise va au bout', async () => {
    const { repoId } = await addRepo('reprise', 'grp/reprise');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un endpoint /live', auto_push: 1,
      targets: [{ repo_id: repoId, branch: 'ai/live', base_branch: 'main' }],
    })).body;
    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    await waitForJobs(app.api);
    // La coupure : la boucle était dans sa review, le serveur s'arrête.
    app.db.prepare("UPDATE convergence_run SET status = 'running', phase = 'review', notes_json = NULL WHERE id = (SELECT MAX(id) FROM convergence_run)").run();
    app.db.reconcilierTravauxCoupes('serveur arrêté');
    const ligne = async () => Object.values((await app.api('GET', '/api/cockpit')).body).flat().find((l) => l && l.task_id === task.id);
    let l = await ligne();
    assert.equal(l.workflow.etapes[l.workflow.courante].cle, 'review');
    assert.equal(l.workflow.etapes[l.workflow.courante].etat, 'echec');
    assert.deepEqual(l.workflow.continuer, { action: 'converge' });
    const passes = app.db.prepare("SELECT COUNT(*) n FROM agent_pass WHERE task_id = ? AND kind = 'run'").get(task.id).n;
    // « Continuer » : la route qu'appelle l'écran.
    assert.equal((await app.api('POST', `/api/tasks/${task.id}/converge`, {})).status, 200);
    await waitForJobs(app.api);
    l = await ligne();
    assert.ok(l.workflow.etapes.some((e) => e.cle === 'converge-fin' && e.etat === 'fait' && e.detail === 'converged'), JSON.stringify(l.workflow.etapes));
    assert.equal(l.workflow.continuer, null, 'plus rien à reprendre');
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM agent_pass WHERE task_id = ? AND kind = 'run'").get(task.id).n, passes, 'le code n’est pas refait');
  });

  /* LE VERDICT À CÔTÉ DE LA BOUCLE. La session porte un vérificateur : après chaque passe de
     correction, il tourne dans le job (HOME jetable) et son verdict se lit sur la merge request —
     sans jamais décider de la sortie : ici le seuil est inatteignable, et c'est la note qui arrête. */
  test('la session porte un vérificateur : il tourne après chaque passe, son verdict se lit, et n’arrête rien', async () => {
    const { repoId, project } = await addRepo('verdict', 'grp/verdict');
    const v = (await app.api('POST', '/api/verifiers', { name: 'verdict-passe', commands: ['true'], repos: [{ repo_id: repoId, mode: 'worktree' }] })).body;
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un endpoint /ready', verifier_id: v.id, auto_push: 1,
      targets: [{ repo_id: repoId, branch: 'ai/ready', base_branch: 'main' }],
    })).body;
    assert.equal(task.verifier_id, v.id);
    // Seuil 10 : la review dry-run rend 8, une passe de correction part, puis la note stagne.
    const job = await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 10, maxPasses: 2 });
    assert.equal(job.status, 200, JSON.stringify(job.body));
    await waitForJobs(app.api);
    const mrRow = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === project && m.source_branch === 'ai/ready');
    assert.ok(mrRow, 'la MR de la session existe');
    const detail = (await app.api('GET', `/api/mrs/${mrRow.id}`)).body;
    assert.ok(detail.convergence, 'une run de convergence existe');
    assert.ok(detail.convergence.passes_done >= 1, `au moins une passe (${detail.convergence.status})`);
    assert.ok(['regressed', 'capped', 'no_change', 'converged'].includes(detail.convergence.status), 'la boucle s’est arrêtée sur la note, pas sur les tests');
    // Celles de la BOUCLE (parties seules, HOME jetable) — la session en lance une de plus en finissant.
    const verifs = app.db.prepare("SELECT * FROM verification WHERE targets_json LIKE ? AND automatic = 1 ORDER BY id").all(`%"mr_id":${mrRow.id}%`);
    assert.ok(verifs.length >= 1, 'le vérificateur a tourné dans la boucle');
    assert.ok(verifs.every((x) => x.isolated_home === 1), 'parti seul : HOME jetable');
    assert.ok(verifs.every((x) => x.status === 'done'), `chaque run est allé au bout (${verifs.map((x) => `${x.status}/${x.verdict}`).join(', ')})`);
    assert.ok(detail.verification && detail.verification.verdict, 'le panneau lit le dernier verdict');
    const log = app.db.prepare('SELECT GROUP_CONCAT(text, char(10)) AS t FROM job_log WHERE job_id = ?').get(job.body.id).t || '';
    assert.match(log, /verdict-passe/, 'le journal nomme le vérificateur et son verdict');
    // La boucle note chaque review et dit où elle en est : la frise du cockpit les relit.
    const run = app.db.prepare('SELECT * FROM convergence_run WHERE mr_id = ? ORDER BY id DESC').get(mrRow.id);
    assert.equal(JSON.parse(run.notes_json).length, run.passes_done + 1, 'la note de départ, puis une par passe');
    assert.equal(run.phase, null, 'finie : plus d’étape en cours');
    assert.ok(run.phase_at && run.phase_at >= run.started_at && run.phase_at <= run.finished_at, `l’heure du dernier changement d’étape (${run.phase_at})`);
    const ligne = Object.values((await app.api('GET', '/api/cockpit')).body).flat().find((l) => l && l.task_id === task.id);
    const cles = ligne.workflow.etapes.map((e) => `${e.cle}${e.n == null ? '' : e.n}:${e.etat}`);
    assert.deepEqual(cles.slice(0, 5), ['code:fait', 'push:fait', 'review0:fait', 'fix1:fait', 'review1:fait']);
    assert.ok(cles.includes('converge-fin:fait'), cles.join(' '));
    assert.equal(ligne.workflow.etapes.find((e) => e.cle === 'review').note, 8, 'la note de la première review');
    assert.equal(ligne.workflow.etapes.at(-1).cle, 'verif', 'puis le vérificateur de la session');
    mrVerdict = mrRow;
  });

  test('depuis l’écran : le panneau de la MR montre le verdict à côté de la convergence, en vert', async (t) => {
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    assert.ok(mrVerdict, 'la MR convergée avec vérificateur existe (test précédent)');
    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="review"]').click();
      // La liste est segmentée par état : une MR convergée est relue, elle vit sous « reviewed ».
      const seg = (await app.api('GET', `/api/mrs/${mrVerdict.id}`)).body.mr.status === 'to_review' ? 'to_review' : 'reviewed';
      await page.locator(`[data-seg="${seg}"]`).click();
      await page.locator(`#reportList .card[data-id="${mrVerdict.id}"] .title`).click();
      await page.waitForSelector('#reportDetail .converge-box');
      await page.waitForSelector('#reportDetail .converge-verdict-pass');
      assert.match(await page.locator('#reportDetail .converge-verdict-pass').textContent(), /tests verts|tests green/i);
      assert.match(await page.locator('#reportDetail .converge-verdict-pass').getAttribute('title'), /verdict-passe/, 'le badge nomme le vérificateur');
      assert.equal(erreurs.length, 0, `aucune erreur JS : ${erreurs.join(' | ')}`);
    } finally { await nav.close(); }
  });

  test('converge avec questions : le dev pose une question → en attente, pas de MR ; réponses → reprise', async () => {
    const { repo, repoId } = await addRepo('ask', 'grp/ask');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un retry', ask_questions: true,
      targets: [{ repo_id: repoId, branch: 'ai/ask', base_branch: 'main' }],
    })).body;

    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    await waitForJobs(app.api);

    // Le dev IA a posé des questions : la session est EN ATTENTE, aucune MR n'a été créée,
    // la branche n'est pas poussée (la convergence ne démarre pas).
    let tg = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0];
    assert.equal(tg.status, 'needs_input', 'la convergence attend les réponses');
    assert.ok(!tg.mr_iid, 'aucune MR tant que la question n’est pas répondue');
    assert.equal(tg.questions.length, 2);
    assert.throws(() => git(repo.bare, ['rev-parse', 'ai/ask']), 'la branche n’est pas poussée');

    // Réponses → reprise (commit), puis on peut relancer Converger.
    await app.api('POST', `/api/tasks/${task.id}/targets/${tg.id}/answer`, { answers: { q1: 'decorator', q2: 'Non' } });
    await waitForJobs(app.api);
    tg = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0];
    assert.equal(tg.status, 'committed', 'après réponses, le dev aboutit');

    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    await waitForJobs(app.api);
    tg = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0];
    assert.ok(tg.mr_iid, 'la convergence relancée crée la MR');
  });

  test('multi-projet : une MR convergée PAR projet, en série', async () => {
    const a = await addRepo('multiA', 'grp/multiA');
    const b = await addRepo('multiB', 'grp/multiB');

    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un logger structuré',
      targets: [
        { repo_id: a.repoId, branch: 'ai/logger', base_branch: 'main' },
        { repo_id: b.repoId, branch: 'ai/logger', base_branch: 'main' },
      ],
    })).body;

    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    await waitForJobs(app.api);

    // Chaque projet : branche poussée + MR ouverte + convergence enregistrée.
    for (const p of [a, b]) {
      assert.doesNotThrow(() => git(p.repo.bare, ['rev-parse', 'ai/logger']), `${p.project} : branche poussée`);
      const mrRow = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === p.project && m.source_branch === 'ai/logger');
      assert.ok(mrRow, `${p.project} : MR upsertée`);
      const detail = (await app.api('GET', `/api/mrs/${mrRow.id}`)).body;
      assert.equal(detail.convergence.status, 'converged', `${p.project} : convergé`);
    }

    // Les deux projets de la session portent chacun leur MR.
    const targets = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets;
    assert.equal(targets.length, 2);
    assert.ok(targets.every((tg) => tg.mr_iid), 'chaque projet a sa MR');

    // La frise : chaque projet a ses étapes — son codage, son push, sa convergence —, l'écran en fait une frise chacun.
    const wf = (await app.api('GET', '/api/tasks')).body.find((x) => x.id === task.id).workflow;
    for (const p of [a, b]) {
      const siennes = wf.etapes.filter((e) => e.projet === p.project).map((e) => `${e.cle}${e.n == null ? '' : e.n}:${e.etat}`);
      assert.deepEqual(siennes, ['code:fait', 'push:fait', 'review0:fait', 'converge-fin:fait'], `${p.project} : ${siennes.join(' ')}`);
    }
    assert.ok(wf.etapes.every((e) => e.projet), 'aucune étape commune sans chaîne');
  });

  test('une session déjà exécutée n’est PAS recodée : la MR existante est convergée directement', async () => {
    const { repo, repoId, project } = await addRepo('reuse', 'grp/reuse');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un cache', auto_push: true,
      targets: [{ repo_id: repoId, branch: 'ai/cache', base_branch: 'main' }],
    })).body;

    // 1) on exécute d'abord la session normalement (code + push), puis on crée la MR.
    await app.api('POST', `/api/tasks/${task.id}/run`);
    await waitForJobs(app.api);
    const tg0 = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0];
    assert.equal(tg0.status, 'pushed');
    const shaAvant = git(repo.bare, ['rev-parse', 'ai/cache']).trim();
    await app.api('POST', `/api/tasks/${task.id}/targets/${tg0.id}/mr`);
    const iidAvant = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0].mr_iid;
    assert.ok(iidAvant);

    // 2) Converger : ne doit NI recoder NI créer une 2e MR — juste converger l'existante.
    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    await waitForJobs(app.api);

    assert.equal(git(repo.bare, ['rev-parse', 'ai/cache']).trim(), shaAvant, 'aucun nouveau commit de dev (pas de recodage)');
    const iidApres = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0].mr_iid;
    assert.equal(iidApres, iidAvant, 'la MR existante est réutilisée (pas de doublon)');
    const mrRow = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === project && m.source_branch === 'ai/cache');
    assert.equal((await app.api('GET', `/api/mrs/${mrRow.id}`)).body.convergence.status, 'converged');
  });

  test('MR ouverte à la main sur GitLab : rattachée, pas de 2e création (409)', async () => {
    const { repo, repoId, project } = await addRepo('manual', 'grp/manual');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un health check', auto_push: true,
      targets: [{ repo_id: repoId, branch: 'ai/manual', base_branch: 'main' }],
    })).body;

    // 1) la session code et pousse la branche, SANS créer de MR depuis l'app.
    await app.api('POST', `/api/tasks/${task.id}/run`);
    await waitForJobs(app.api);
    assert.equal((await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0].status, 'pushed');

    // 2) quelqu'un ouvre la MR à la main sur GitLab, et discover la ramasse : la ligne
    //    `mr` existe alors que task_target.mr_iid est toujours NULL.
    app.state.mrs[project].push({
      iid: 4242, title: 'MR ouverte à la main', state: 'opened',
      source_branch: 'ai/manual', target_branch: 'main',
      web_url: `https://gitlab.test/${project}/-/merge_requests/4242`,
      sha: git(repo.bare, ['rev-parse', 'ai/manual']).trim(),
      created_at: new Date().toISOString(), author: { name: 'Humain' },
    });
    await app.api('POST', '/api/discover');
    assert.equal((await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0].mr_iid, null);

    // 3) Converger : la MR existante est RATTACHÉE (pas de création → pas de 409).
    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    const job = await waitForJobs(app.api);

    const tg = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets[0];
    assert.equal(tg.mr_iid, 4242, 'la MR ouverte à la main est rattachée au projet');
    assert.equal(tg.status, 'pushed', 'le projet converge au lieu de partir en erreur');
    assert.equal(job.status, 'done');
    const opened = app.state.mrs[project].filter((m) => m.source_branch === 'ai/manual');
    assert.equal(opened.length, 1, 'aucune MR en double créée sur GitLab');
    const mrRow = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === project && m.source_branch === 'ai/manual');
    assert.equal((await app.api('GET', `/api/mrs/${mrRow.id}`)).body.convergence.status, 'converged');
  });

  test('MR de session : projets liés par défaut du dépôt recopiés (contexte de review)', async () => {
    const { repoId, project } = await addRepo('ctxMain', 'grp/ctxMain');
    const lib = await addRepo('ctxLib', 'grp/ctxLib');
    // Le dépôt déclare un projet lié par défaut : toute MR neuve doit en hériter.
    await app.api('POST', `/api/repos/${repoId}/links`, { links: [{ repo_id: lib.repoId, branch: 'main' }] });

    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un client HTTP',
      targets: [{ repo_id: repoId, branch: 'ai/ctx', base_branch: 'main' }],
    })).body;
    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    await waitForJobs(app.api);

    const mrRow = (await app.api('GET', '/api/mrs')).body.find((m) => m.project === project && m.source_branch === 'ai/ctx');
    assert.ok(mrRow, 'la MR de session est en base');
    const links = (await app.api('GET', `/api/mrs/${mrRow.id}`)).body.links;
    assert.deepEqual(links.map((l) => l.project), ['grp/ctxLib'], 'la MR hérite des projets liés du dépôt');
  });

  test('un projet en échec n’interrompt pas les suivants ; tout en échec ⇒ job en erreur', async () => {
    // Dépôt volontairement injoignable : le clone git échoue → CE projet part en erreur.
    const brokenId = (await app.api('POST', '/api/repos', {
      url: path.join(app.dataDir, 'nexiste-pas.git'), project: 'grp/broken',
    })).body.id;
    const ok = await addRepo('survivor', 'grp/survivor');

    // Projet cassé EN PREMIER (ordre = tt.id) : le suivant doit quand même converger.
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un retry',
      targets: [
        { repo_id: brokenId, branch: 'ai/retry', base_branch: 'main' },
        { repo_id: ok.repoId, branch: 'ai/retry', base_branch: 'main' },
      ],
    })).body;
    await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    const job = await waitForJobs(app.api);

    const targets = (await app.api('GET', `/api/tasks/${task.id}`)).body.task.targets;
    const broken = targets.find((tg) => tg.repo_id === brokenId);
    const survivor = targets.find((tg) => tg.repo_id === ok.repoId);
    assert.equal(broken.status, 'error', 'le projet injoignable est en erreur');
    assert.ok(broken.last_error, 'son erreur est consignée sur SA ligne');
    assert.equal(survivor.status, 'pushed', 'le projet suivant a bien été traité');
    assert.ok(survivor.mr_iid, 'le projet suivant a sa MR');
    // Au moins un projet a convergé : le job n'est pas en erreur.
    assert.equal(job.status, 'done');

    // Session dont TOUS les projets échouent : le job doit le DIRE (pas « ✅ terminé »).
    const doomed = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un retry',
      targets: [{ repo_id: brokenId, branch: 'ai/doomed', base_branch: 'main' }],
    })).body;
    await app.api('POST', `/api/tasks/${doomed.id}/converge`, { threshold: 8 });
    const failedJob = await waitForJobs(app.api);
    assert.equal(failedJob.status, 'error', 'échec total ⇒ job en erreur');
    assert.equal((await app.api('GET', `/api/tasks/${doomed.id}`)).body.task.status, 'error');
  });

  test('convergence refusée sur une session d’exploration', async () => {
    const { repoId } = await addRepo('explore', 'grp/explore');
    const task = (await app.api('POST', '/api/tasks', {
      kind: 'explore', prompt: 'Comment marche le cache ?',
      targets: [{ repo_id: repoId, branch: 'main' }],
    })).body;
    const res = await app.api('POST', `/api/tasks/${task.id}/converge`, { threshold: 8 });
    assert.equal(res.status, 400);
  });
});
