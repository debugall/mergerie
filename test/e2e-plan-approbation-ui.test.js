'use strict';
/* « PLANIFIER D'ABORD », VU DE LA CARTE. La session a rendu son plan : la ligne du projet dit
 * « plan à approuver », propose de le lire, une remarque, et « Approuver et coder ». Un clic, et
 * la session reprend, code, et la ligne passe en « commité ». Et pendant qu'une session tourne,
 * le formulaire de suivi propose « Stopper et reprendre avec cette consigne » à la place de
 * « Lancer l'itération ».
 */
const fs = require('node:fs');
const path = require('node:path');
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Sessions · plan à approuver, sur la carte', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let repoId; let taskId;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    const r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
    app.state.branches['grp/app'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: r.mainSha } }];
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: r.url, project: 'grp/app' })).body.id;
    const c = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un cache sur le panier', plan_first: true, label: 'Cache panier',
      targets: [{ repo_id: repoId, branch: 'feat/plan-ui' }],
    });
    taskId = c.body.id;
    await app.api('POST', `/api/tasks/${taskId}/run`);
    await waitForJobs(app.api);
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
  });
  after(async () => {
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  test('la ligne du projet dit « plan à approuver », ouvre le plan, et « Approuver et coder » fait coder la session', async () => {
    const carte = `#taskList [data-task="${taskId}"]`;
    // La frise du déroulé porte l'étape Plan, à toi tant qu'il attend ; le codage vient après.
    const frise = async () => ((await app.api('GET', '/api/tasks')).body.find((x) => x.id === taskId).workflow.etapes)
      .filter((e) => e.cle === 'plan' || e.cle === 'code').map((e) => `${e.cle}:${e.etat}`);
    assert.deepEqual(await frise(), ['plan:a_toi', 'code:a_venir']);
    await page.waitForSelector(`${carte} [data-frise-phase^="plan|"]`);
    await page.waitForSelector(`${carte} [data-planform]`);
    assert.match(await page.locator(`${carte} .target-line .tag`).first().textContent(), /plan/i);
    // « Lire le plan » de la frise, déjà sur la carte : il ouvre le plan (il ne faisait que s'y rendre).
    await page.locator(`${carte} [data-frise-continuer][data-plan]`).click();
    await page.waitForSelector('#taskMdView:not([hidden]) #taskMdPlan:not([hidden])');
    await page.evaluate(() => { document.querySelector('#taskMdView').hidden = true; });
    // Lire le plan : la vue des itérations s'ouvre sur la passe « plan ».
    await page.locator(`${carte} [data-planform] [data-tgout]`).click();
    await page.waitForSelector('#taskMdView:not([hidden])');
    await page.waitForFunction(() => /Plan/.test(document.querySelector('#taskMdBody').textContent));
    /* ON LIT UN PLAN, PAS UN RETOUR À SUIVRE : « Préparer un suivi » s'efface, le bloc de retours du
       plan est là, ouvert. « Régénérer le plan » est refusé sans texte, puis renvoie les retours et
       referme la vue ; la ligne reste « plan à approuver » avec un plan réécrit, rien n'est codé. */
    assert.equal(await page.locator('#taskMdFollowToggle').isVisible(), false, 'pas de suivi sur un plan');
    assert.equal(await page.locator('#taskMdPlan').isVisible(), true, 'les retours du plan, à la place');
    await page.locator('#taskMdPlanRevise').click();
    await page.waitForSelector('.toast');
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM job WHERE kind = 'task' AND status = 'running'").get().c, 0, 'sans retours, aucun job ne part');
    await page.locator('#taskMdPlanText').fill('garde le cache en mémoire, pas de Redis');
    await page.locator('#taskMdPlanRevise').click();
    await page.waitForFunction(() => document.querySelector('#taskMdView').hidden === true);
    await waitForJobs(app.api);
    await page.waitForFunction((sel) => !!document.querySelector(`${sel} [data-planform]`) && !document.querySelector(`${sel} [data-planform] .plan-remark`).value, carte);
    const passes1 = (await app.api('GET', `/api/tasks/${taskId}/targets/${(await app.api('GET', `/api/tasks/${taskId}`)).body.task.targets[0].id}/passes`)).body;
    assert.equal(passes1.passes.length, 2, 'le plan, puis le plan révisé');
    assert.equal(passes1.passes[1].kind, 'plan');
    assert.match(passes1.passes[1].prompt, /pas de Redis/);
    assert.equal((await app.api('GET', `/api/tasks/${taskId}`)).body.task.status, 'planned', 'toujours à approuver');
    // Une remarque, puis l'approbation.
    await page.locator(`${carte} [data-planform] .plan-remark`).fill('pas de migration');
    await page.locator(`${carte} [data-tgplanok]`).click();
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-planform]`), carte);
    await waitForJobs(app.api);
    await page.waitForFunction((sel) => /commit/i.test((document.querySelector(`${sel} .target-line .tag`) || {}).textContent || ''), carte);
    const t = (await app.api('GET', `/api/tasks/${taskId}`)).body.task;
    assert.equal(t.status, 'committed', `la session a codé (${t.last_error || ''})`);
    assert.deepEqual(await frise(), ['plan:fait', 'code:fait']);
    const passes = (await app.api('GET', `/api/tasks/${taskId}/targets/${t.targets[0].id}/passes`)).body.passes;
    assert.match(passes[passes.length - 1].prompt, /pas de migration/, 'la remarque est partie avec l’approbation');
    // Une fois codé, le retour se relit comme n'importe quel autre : le suivi revient, le plan s'efface.
    await page.locator(`${carte} .target-line [data-tgout]`).first().click();
    await page.waitForSelector('#taskMdView:not([hidden])');
    assert.equal(await page.locator('#taskMdFollowToggle').isVisible(), true);
    assert.equal(await page.locator('#taskMdPlan').isVisible(), false);
    await page.evaluate(() => { document.querySelector('#taskMdView').hidden = true; });
    /* LE PLAN APPROUVÉ RESTE RELISIBLE : marqué sur sa passe (le plan révisé, pas le premier), et « Plan approuvé »
       sur la ligne l'ouvre directement, quel que soit le nombre de suivis qui ont suivi. */
    assert.deepEqual(passes.map((p) => `${p.kind}:${p.approved}`), ['plan:0', 'plan:1', 'run:0']);
    assert.equal((await app.api('GET', `/api/tasks/${taskId}`)).body.task.targets[0].plan_n, 2);
    await page.locator(`${carte} .target-line [data-tgplan]`).click();
    await page.waitForSelector('#taskMdView:not([hidden])');
    await page.waitForSelector('#taskPassList .pass-item.active[data-pass="2"] .tag.done');
    assert.match(await page.locator('#taskMdBody').textContent(), /Plan approuvé le/);
    assert.match(await page.locator('#taskMdBody').textContent(), /pas de Redis/, 'la passe ouverte est le plan révisé');
    assert.equal(await page.locator('#taskPassList .tag.done').count(), 1, 'seul le plan approuvé porte la marque');
    await page.evaluate(() => { document.querySelector('#taskMdView').hidden = true; });
  });

  test('pendant qu’une session tourne, le suivi propose « Stopper et reprendre » — sinon « Lancer l’itération »', async () => {
    const carte = `#taskList [data-task="${taskId}"]`;
    await page.locator(`${carte} [data-tfollow]`).click();
    await page.waitForSelector(`${carte} [data-followform="${taskId}"]:not([hidden])`);
    assert.equal(await page.locator(`${carte} [data-followsubmit="${taskId}"]`).count(), 1, 'à l’arrêt : lancer l’itération');
    assert.equal(await page.locator(`${carte} [data-followstopresume]`).count(), 0);
    // On rend la carte « en cours » comme la liste la verrait pendant un job, et on la redessine.
    await page.evaluate((id) => {
      const t = allTasks.find((x) => x.id === Number(id));
      t.status = 'running';
      renderTasks();
    }, taskId);
    await page.waitForSelector(`${carte} [data-followstopresume]`);
    assert.equal(await page.locator(`${carte} [data-followsubmit="${taskId}"]`).count(), 0, 'en cours : pas de lancement par-dessus');
  });

  /* PLUSIEURS DÉPÔTS : un plan PAR DÉPÔT, chacun dans sa session d'agent, chacun approuvé pour lui. Approuver
     l'un le fait coder pendant que l'autre attend encore ; la session reste « plan à approuver » tant qu'un
     dépôt attend, et sa frise a une bande par dépôt, chacune avec son étape Plan. */
  test('plusieurs dépôts : un plan par dépôt, approuvés un à un ; la frise suit chaque dépôt', async () => {
    const w = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'web-')));
    app.state.branches['grp/web'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: w.mainSha } }];
    const webId = (await app.api('POST', '/api/repos', { url: w.url, project: 'grp/web' })).body.id;
    const c = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Un contrat de panier partagé', plan_first: true, label: 'Panier partagé',
      targets: [{ repo_id: repoId, branch: 'feat/multi-plan' }, { repo_id: webId, branch: 'feat/multi-plan' }],
    });
    const id = c.body.id;
    await app.api('POST', `/api/tasks/${id}/run`);
    await waitForJobs(app.api);
    const lire = async () => (await app.api('GET', `/api/tasks/${id}`)).body.task;
    let t = await lire();
    assert.deepEqual(t.targets.map((x) => x.status), ['planned', 'planned'], 'un plan rendu par dépôt');
    assert.equal(t.status, 'planned');
    const kinds = (tg) => app.db.prepare("SELECT kind FROM agent_pass WHERE scope = 'task' AND task_id = ? AND unit_id = ? ORDER BY n").all(id, tg.id).map((p) => p.kind);
    assert.deepEqual(t.targets.map(kinds), [['plan'], ['plan']], 'chaque dépôt a sa propre passe de plan');
    const frise = async () => ((await app.api('GET', '/api/tasks')).body.find((x) => x.id === id).workflow.etapes)
      .filter((e) => e.cle === 'plan' || e.cle === 'code').map((e) => `${e.projet}:${e.cle}:${e.etat}`);
    assert.deepEqual(await frise(), ['grp/app:plan:a_toi', 'grp/app:code:a_venir', 'grp/web:plan:a_toi', 'grp/web:code:a_venir']);

    // Sur la carte : un formulaire de plan par ligne de dépôt ; on n'approuve que le premier.
    await page.reload();
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    const carte = `#taskList [data-task="${id}"]`;
    // Les lignes des dépôts sont repliées : « Lire le plan », sous la frise, les déplie et ouvre le premier plan.
    await page.locator(`${carte} [data-frise-continuer]`).first().click();
    await page.waitForFunction((sel) => [...document.querySelectorAll(`${sel} [data-planform]`)].filter((f) => f.offsetParent).length === 2, carte);
    await page.waitForSelector('#taskMdView:not([hidden]) #taskMdPlan:not([hidden])');
    await page.evaluate(() => { document.querySelector('#taskMdView').hidden = true; });
    await page.locator(`${carte} [data-tgplanok="${t.targets[0].id}"]`).click();
    await attendreServeur(async () => (await lire()).targets[0].status === 'committed', 'le premier dépôt a codé');
    await waitForJobs(app.api);
    t = await lire();
    assert.equal(t.targets[1].status, 'planned', 'le second attend toujours son approbation');
    assert.equal(t.status, 'planned', 'la session attend tant qu’un dépôt attend');
    assert.deepEqual(await frise(), ['grp/app:plan:fait', 'grp/app:code:fait', 'grp/web:plan:a_toi', 'grp/web:code:a_venir']);
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-planform]`).length === 1, carte);

    // Sans liste de dépôts, l'approbation vaut pour tous ceux qui attendent encore.
    assert.equal((await app.api('POST', `/api/tasks/${id}/approve-plan`, {})).status, 200);
    await waitForJobs(app.api);
    t = await lire();
    assert.deepEqual(t.targets.map((x) => x.status), ['committed', 'committed']);
    assert.deepEqual(await frise(), ['grp/app:plan:fait', 'grp/app:code:fait', 'grp/web:plan:fait', 'grp/web:code:fait']);
    assert.equal((await app.api('POST', `/api/tasks/${id}/approve-plan`, {})).status, 409, 'plus rien à approuver');
  });

  /* UN PLAN APPROUVÉ QUI A ÉCHOUÉ AU CODAGE (l'état est posé tel que l'approbation le laisse) : relancer ce dépôt
     le recode avec son plan, sans repasser par « plan à approuver ». */
  /* APPROUVÉ, EN ATTENTE DE SON TOUR : le job « approve-plan » d'un dépôt est en file (simulé, un dry-run
     finirait avant qu'on regarde) ; sa ligne n'est plus « à approuver » et un second clic est refusé. */
  test('un plan approuvé qui attend son tour : la ligne le dit, et un second clic est refusé', async () => {
    const c = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Un cache partagé', plan_first: true, label: 'Cache en file',
      targets: [{ repo_id: repoId, branch: 'feat/file-plan' }],
    });
    const id = c.body.id;
    await app.api('POST', `/api/tasks/${id}/run`);
    await waitForJobs(app.api);
    const carteApi = async () => (await app.api('GET', '/api/tasks')).body.find((x) => x.id === id);
    const [tg] = (await carteApi()).targets;
    assert.equal(tg.status, 'planned');
    assert.equal(tg.approbation_en_file, false);
    const { active } = require('../src/jobs/file');
    active.set(-424243, { ctx: null, lane: 'extra', entry: { jobId: -424243, kind: 'task', action: 'approve-plan', taskId: id, opts: { targetIds: [tg.id] } } });
    try {
      assert.equal((await carteApi()).targets[0].approbation_en_file, true);
      assert.equal((await app.api('POST', `/api/tasks/${id}/approve-plan`, {})).status, 409, 'déjà approuvé : pas remis en file');
    } finally {
      active.delete(-424243);
    }
    assert.equal((await app.api('POST', `/api/tasks/${id}/approve-plan`, {})).status, 200);
    await waitForJobs(app.api);
  });

  test('relancer un dépôt dont le plan approuvé a échoué au codage : recodé avec ce plan, sans replanifier', async () => {
    const id = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Passe en PHP 8.4', plan_first: true, targets: [{ repo_id: repoId, branch: 'feat/recode' }],
    })).body.id;
    await app.api('POST', `/api/tasks/${id}/run`);
    await waitForJobs(app.api);
    const lire = async () => (await app.api('GET', `/api/tasks/${id}`)).body.task;
    const tg = (await lire()).targets[0];
    app.db.prepare("UPDATE task_target SET status = 'error', last_error = 'cannot lock ref' WHERE id = ?").run(tg.id);
    app.db.prepare("UPDATE task SET status = 'error' WHERE id = ?").run(id);
    await app.api('POST', `/api/tasks/${id}/run`, { targets: [tg.id] });
    await waitForJobs(app.api);
    const t = await lire();
    assert.notEqual(t.targets[0].status, 'planned', 'recodé, pas replanifié');
    assert.notEqual(t.targets[0].status, 'error');
    const p = app.db.prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'task' AND task_id = ? AND unit_id = ? ORDER BY n").all(id, tg.id);
    assert.deepEqual(p.map((x) => x.kind), ['plan', 'run'], 'aucun nouveau plan');
    assert.match(p[1].prompt, /Le plan que tu as proposé est approuvé/);
  });

  test('aucune erreur de page', () => { assert.deepEqual(erreurs, []); });
});
