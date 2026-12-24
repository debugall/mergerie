'use strict';
/* « PLANIFIER D'ABORD », HORS DÉPÔT. La case existait pour le codage sur dépôt seulement : une session sur
 * des dossiers locaux codait d'emblée. On prouve ici, de bout en bout, que la case est proposée et câblée
 * dans l'envoi PROPRE au hors dépôt (création, puis relecture à l'édition) ; que la première passe rend un
 * plan par dossier sans rien écrire ; que la carte du dossier le fait lire, réviser avec des retours, puis
 * approuver avec une remarque — et que l'agent code alors, dans la même session ; et que la frise du
 * déroulé porte une étape Plan, à toi tant qu'il attend, faite une fois approuvé.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { cliquerAction } = require('./helpers/cartes');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Hors dépôt — planifier d’abord', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let dossier;
  const erreurs = [];
  const passes = (taskId, dirId) => app.db
    .prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'local' AND task_id = ? AND unit_id = ? ORDER BY n").all(taskId, dirId);
  const lire = async (id) => (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === id);
  const etapes = (lt) => lt.workflow.etapes.map((e) => `${e.cle}:${e.etat}`);
  const ecrit = () => fs.existsSync(path.join(dossier, 'PROJ_LOCAL_DRYRUN.md'));

  before(async () => {
    app = await startApp();
    await app.configure();
    dossier = fs.mkdtempSync(path.join(app.dataDir, 'lplan-'));
    await app.api('POST', '/api/local-roots', { path: path.dirname(dossier) });
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('[data-tab="task"]').click();
    await ongletSessions(page, 'local');
  });
  after(async () => {
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  let ltId;
  test('la case est proposée hors dépôt, arrive en base par son propre envoi, et se relit à l’édition', async () => {
    await page.waitForSelector('#btnNewTask:not([hidden])');
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    const casePlan = page.locator('#taskForm [name="plan_first"]');
    assert.equal(await casePlan.isVisible(), true, 'proposée en hors dépôt');
    await page.locator('#taskForm [name="prompt"]').fill('Ajoute un cache au panier');
    await casePlan.check();
    // Cochée par défaut : en dry-run, l'agent poserait une question au lieu de rendre son plan.
    await page.locator('#taskForm [name="ask_questions"]').uncheck();
    await page.locator('#taskLocalDirRows .cb-search').first().fill(path.basename(dossier));
    await page.waitForSelector('.combo-options:not([hidden]) .combo-opt[data-v]');
    await page.locator('.combo-options:not([hidden]) .combo-opt[data-v]').first().click();
    await page.locator('#taskSubmitOnly').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    const cree = app.db.prepare('SELECT id, plan_first FROM local_task ORDER BY id DESC LIMIT 1').get();
    assert.equal(cree.plan_first, 1, 'cochée à l’écran, retenue en base');
    ltId = cree.id;

    await cliquerAction(page.locator(`#taskList [data-local="${ltId}"] [data-ledit="${ltId}"]`));
    await page.waitForSelector('#taskModal:not([hidden])');
    assert.equal(await page.locator('#taskForm [name="plan_first"]').isChecked(), true, 'relue à l’édition');
    await page.locator('#taskForm [name="plan_first"]').uncheck();
    await page.locator('#taskSubmit').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    await attendreServeur(() => app.db.prepare('SELECT plan_first FROM local_task WHERE id = ?').get(ltId).plan_first === 0, 'décochée à l’édition, enregistrée');
    await app.api('PUT', `/api/local-tasks/${ltId}`, { plan_first: true });
  });

  test('la première passe rend un plan par dossier, sans rien écrire ; la frise porte « Plan », à toi', async () => {
    assert.equal((await lire(ltId)).workflow.etapes[0].cle, 'plan', 'l’étape Plan est là avant même de lancer');
    await app.api('POST', `/api/local-tasks/${ltId}/run`);
    await waitForJobs(app.api);
    const lt = await lire(ltId);
    assert.equal(lt.status, 'planned');
    assert.equal(lt.dirs[0].status, 'planned');
    assert.deepEqual(passes(ltId, lt.dirs[0].id).map((p) => p.kind), ['plan']);
    assert.match(passes(ltId, lt.dirs[0].id)[0].prompt, /NE MODIFIE AUCUN FICHIER/);
    assert.equal(ecrit(), false, 'une passe de plan n’écrit rien dans le dossier');
    assert.deepEqual(etapes(lt), ['plan:a_toi', 'code:a_venir']);
    assert.deepEqual(lt.workflow.continuer, { action: 'repondre', plan: true }, '« Lire le plan » ouvre la session');
    const todos = (await app.api('GET', '/api/todos')).body;
    assert.ok((todos.todos || todos).some((x) => x.auto_kind === 'local_question' && x.auto_ref === String(ltId)), 'une todo attend l’approbation');
  });

  test('sur la carte : la frise montre la phase Plan ; réviser exige des retours, puis approuver fait coder avec la remarque', async () => {
    await page.reload();
    await page.locator('[data-tab="task"]').click();
    await ongletSessions(page, 'local');
    const carte = `#taskList [data-local="${ltId}"]`;
    await page.waitForSelector(`${carte} [data-frise-phase^="plan|"]`);
    await page.waitForSelector(`${carte} [data-lplanform]`);
    // « Lire le plan » ouvre le plan à approuver, avec le bloc de retours à la place du suivi.
    await page.locator(`${carte} [data-lplanform] [data-ldout]`).click();
    await page.waitForSelector('#taskMdView:not([hidden])');
    await page.waitForSelector('#taskMdPlan:not([hidden])');
    assert.match(await page.locator('#taskMdBody').textContent(), /\S/);
    await page.evaluate(() => { document.querySelector('#taskMdView').hidden = true; });
    // Celui de la frise aussi, quand on est déjà sur la carte (il ne faisait que s'y rendre : rien ne bougeait).
    await page.locator(`${carte} [data-frise-continuer][data-plan]`).click();
    await page.waitForSelector('#taskMdView:not([hidden]) #taskMdPlan:not([hidden])');
    await page.evaluate(() => { document.querySelector('#taskMdView').hidden = true; });

    await page.locator(`${carte} [data-ldplanrevise]`).click();
    await page.waitForSelector('.toast');
    // Les retours partent aussi depuis la vue du plan : elle se referme, le plan se réécrit.
    await page.locator(`${carte} [data-frise-continuer][data-plan]`).click();
    await page.waitForSelector('#taskMdView:not([hidden]) #taskMdPlan:not([hidden])');
    await page.locator('#taskMdPlanText').fill('garde le cache en mémoire');
    await page.locator('#taskMdPlanRevise').click();
    await page.waitForFunction(() => document.querySelector('#taskMdView').hidden === true);
    const dirId = (await lire(ltId)).dirs[0].id;
    await attendreServeur(() => passes(ltId, dirId).length === 2, 'le plan révisé');
    await waitForJobs(app.api);
    assert.deepEqual(passes(ltId, dirId).map((p) => p.kind), ['plan', 'plan'], 'le plan, puis le plan révisé');
    assert.match(passes(ltId, dirId)[1].prompt, /garde le cache en mémoire/);
    assert.equal((await lire(ltId)).status, 'planned', 'toujours à approuver');
    assert.equal(ecrit(), false);

    await page.waitForFunction((sel) => {
      const f = document.querySelector(`${sel} [data-lplanform] .plan-remark`);
      return f && !f.value;
    }, carte);
    await page.locator(`${carte} [data-lplanform] .plan-remark`).fill('pas de migration');
    await page.locator(`${carte} [data-ldplanok]`).click();
    await attendreServeur(async () => (await lire(ltId)).status === 'done', 'la session a codé');
    await waitForJobs(app.api);
    const lt = await lire(ltId);
    assert.equal(lt.status, 'done', `la session a codé (${lt.last_error || ''})`);
    const toutes = passes(ltId, dirId);
    assert.equal(toutes[toutes.length - 1].kind, 'run');
    assert.match(toutes[toutes.length - 1].prompt, /plan que tu as proposé est approuvé[\s\S]*pas de migration/);
    assert.equal(ecrit(), true, 'approuvé, l’agent a écrit dans le dossier');
    assert.deepEqual(etapes(lt), ['plan:fait', 'code:fait']);
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-lplanform]`), carte);
    // Le plan approuvé (le révisé) reste relisible depuis la ligne du dossier.
    assert.equal(lt.dirs[0].plan_n, 2);
    await page.locator(`${carte} [data-ldplan="${dirId}"]`).click();
    await page.waitForSelector('#taskMdView:not([hidden])');
    await page.waitForSelector('#taskPassList .pass-item.active[data-pass="2"] .tag.done');
    assert.match(await page.locator('#taskMdBody').textContent(), /Plan approuvé le[\s\S]*garde le cache en mémoire/);
    await page.evaluate(() => { document.querySelector('#taskMdView').hidden = true; });
  });

  test('approuver ou réviser un dossier qui n’a pas de plan est refusé', async () => {
    assert.equal((await app.api('POST', `/api/local-tasks/${ltId}/approve-plan`, {})).status, 409);
    assert.equal((await app.api('POST', `/api/local-tasks/${ltId}/revise-plan`, {})).status, 400, 'sans retours');
  });

  /* PLUSIEURS DOSSIERS : un plan PAR DOSSIER, chacun approuvé pour lui ; la session attend tant qu'un dossier
     attend, et sa frise a une bande par dossier. Sans liste, l'approbation vaut pour tous ceux qui attendent. */
  test('plusieurs dossiers : un plan par dossier, approuvés un à un ; la frise suit chaque dossier', async () => {
    const a = fs.mkdtempSync(path.join(app.dataDir, 'lplan-a-'));
    const b = fs.mkdtempSync(path.join(app.dataDir, 'lplan-b-'));
    const { body: cree } = await app.api('POST', '/api/local-tasks', { prompt: 'Un format de log commun', dirs: [a, b], plan_first: true });
    await app.api('POST', `/api/local-tasks/${cree.id}/run`);
    await waitForJobs(app.api);
    let lt = await lire(cree.id);
    const [d1, d2] = lt.dirs;
    assert.deepEqual(lt.dirs.map((d) => d.status), ['planned', 'planned']);
    assert.deepEqual([passes(cree.id, d1.id), passes(cree.id, d2.id)].map((p) => p.map((x) => x.kind)), [['plan'], ['plan']]);
    assert.equal(lt.status, 'planned');
    const bandes = (w) => w.etapes.map((e) => `${e.dir_id === d1.id ? 'a' : 'b'}:${e.cle}:${e.etat}`);
    assert.deepEqual(bandes(lt.workflow), ['a:plan:a_toi', 'a:code:a_venir', 'b:plan:a_toi', 'b:code:a_venir']);

    assert.equal((await app.api('POST', `/api/local-tasks/${cree.id}/approve-plan`, { dirs: [d1.id] })).status, 200);
    await waitForJobs(app.api);
    lt = await lire(cree.id);
    assert.deepEqual(lt.dirs.map((d) => d.status), ['done', 'planned'], 'seul le dossier approuvé a codé');
    assert.equal(lt.status, 'planned', 'la session attend tant qu’un dossier attend');
    assert.ok(fs.existsSync(path.join(a, 'PROJ_LOCAL_DRYRUN.md')) && !fs.existsSync(path.join(b, 'PROJ_LOCAL_DRYRUN.md')));
    assert.deepEqual(bandes(lt.workflow), ['a:plan:fait', 'a:code:fait', 'b:plan:a_toi', 'b:code:a_venir']);
    const todos = (await app.api('GET', '/api/todos')).body;
    assert.ok((todos.todos || todos).some((x) => x.auto_kind === 'local_question' && x.auto_ref === String(cree.id) && x.status === 'open'),
      'la todo reste ouverte tant qu’un plan attend');

    assert.equal((await app.api('POST', `/api/local-tasks/${cree.id}/approve-plan`, {})).status, 200);
    await waitForJobs(app.api);
    lt = await lire(cree.id);
    assert.deepEqual(lt.dirs.map((d) => d.status), ['done', 'done']);
    assert.equal(lt.status, 'done');
    assert.deepEqual(bandes(lt.workflow), ['a:plan:fait', 'a:code:fait', 'b:plan:fait', 'b:code:fait']);
  });

  /* APPROUVÉ, EN ATTENTE DE SON TOUR. Sur une session à plusieurs dossiers, « Approuver et coder » met un job
     en file ; le dossier reste « plan à approuver » jusqu'à ce que ce job l'atteigne. La carte gardait le
     bouton, et un second clic remettait le même codage en file. Le job qui tourne est simulé par une entrée
     de la file des actifs : un vrai job, en dry-run, finirait avant qu'on ait pu regarder la carte. */
  test('un plan approuvé qui attend son tour : plus de bouton sur la carte, et un second clic est refusé', async () => {
    const a = fs.mkdtempSync(path.join(path.dirname(dossier), 'lfile-a-'));
    const b = fs.mkdtempSync(path.join(path.dirname(dossier), 'lfile-b-'));
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Un en-tête commun', dirs: [a, b], plan_first: true })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const [d1, d2] = (await lire(lt.id)).dirs;
    assert.deepEqual([d1.status, d2.status], ['planned', 'planned']);

    const { active } = require('../src/jobs/file');
    active.set(-424242, { ctx: null, lane: 'extra', entry: { jobId: -424242, kind: 'local', taskId: lt.id, opts: { dirIds: [d1.id], approuver: { remarque: '' } } } });
    try {
      const l = await lire(lt.id);
      assert.deepEqual(l.dirs.map((d) => d.approbation_en_file), [true, false], 'seul le dossier approuvé attend son tour');
      const refus = await app.api('POST', `/api/local-tasks/${lt.id}/approve-plan`, { dirs: [d1.id] });
      assert.equal(refus.status, 409, 'déjà approuvé : pas remis en file');

      await page.reload();
      await page.locator('[data-tab="task"]').click();
      await ongletSessions(page, 'local');
      const carte = `#taskList [data-local="${lt.id}"]`;
      await page.waitForSelector(`${carte} [data-ldplanok="${d2.id}"]`, { state: 'attached' }); // dossiers repliés sur une carte à plusieurs
      assert.equal(await page.locator(`${carte} [data-ldplanok="${d1.id}"]`).count(), 0, 'plus de bouton sur le dossier approuvé');
      assert.equal(await page.locator(`${carte} .plan-en-file`).count(), 1, 'la carte dit qu’il attend son tour');
    } finally {
      active.delete(-424242);
    }
    assert.equal((await app.api('POST', `/api/local-tasks/${lt.id}/approve-plan`, {})).status, 200);
    await waitForJobs(app.api);
    assert.deepEqual((await lire(lt.id)).dirs.map((d) => d.status), ['done', 'done']);
  });

  /* UN PLAN APPROUVÉ QUI ÉCHOUE AU CODAGE : relancer ce dossier le recode avec son plan, sans repasser par
     « plan à approuver » ; un dossier jamais planifié, dans la même relance, est planifié normalement. */
  test('relancer un dossier dont le plan approuvé a échoué au codage : recodé avec ce plan, sans replanifier', async () => {
    const d1 = fs.mkdtempSync(path.join(path.dirname(dossier), 'lrecode-'));
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Migre en PHP 8.4', dirs: [d1], plan_first: true })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const dirId = (await lire(lt.id)).dirs[0].id;
    // Le dossier disparaît le temps de l'approbation : le codage échoue, le plan reste approuvé.
    const cache = `${d1}-cache`;
    fs.renameSync(d1, cache);
    await app.api('POST', `/api/local-tasks/${lt.id}/approve-plan`, { dirs: [dirId] });
    await waitForJobs(app.api);
    let l = await lire(lt.id);
    assert.equal(l.dirs[0].status, 'error');
    assert.deepEqual(etapes(l).slice(0, 2), ['plan:fait', 'code:echec'], 'la frise : plan fait, codage en échec');
    assert.deepEqual(l.workflow.continuer, { action: 'code', targets: [dirId] });
    fs.renameSync(cache, d1);
    await app.api('POST', `/api/local-tasks/${lt.id}/run`, { dirs: [dirId] });
    await waitForJobs(app.api);
    l = await lire(lt.id);
    assert.equal(l.dirs[0].status, 'done', 'codé, pas « plan à approuver »');
    const p = passes(lt.id, dirId);
    assert.deepEqual(p.map((x) => x.kind), ['plan', 'run'], 'aucun nouveau plan');
    assert.match(p[1].prompt, /Le plan que tu as proposé est approuvé/);
    assert.ok(fs.existsSync(path.join(d1, 'PROJ_LOCAL_DRYRUN.md')), 'le dossier est codé');
  });

  /* LA TODO SUIT L'ÉTAT DE LA SESSION, pas le bouton qui l'a fait avancer : restée ouverte alors que plus rien
     n'attend (ici posée à la main pour simuler un chemin qui ne la refermait pas), elle se coche à la fin du
     job suivant ; tant qu'un plan attend, elle reste ; la session supprimée, elle se coche. */
  test('la todo « répondre à l’IA » se referme dès que plus rien n’attend, quel que soit le chemin', async () => {
    const notes = require('../src/notes/notes');   // eslint-disable-line global-require
    const todo = (id) => app.db.prepare("SELECT status FROM todo WHERE auto_kind = 'local_question' AND auto_ref = ?").get(String(id));

    const a = fs.mkdtempSync(path.join(path.dirname(dossier), 'ltodo-a-'));
    const fini = (await app.api('POST', '/api/local-tasks', { prompt: 'Range le README', dirs: [a] })).body;
    notes.todoAuto('local_question', fini.id, 'Répondre à l’IA', 'restée ouverte');
    await app.api('POST', `/api/local-tasks/${fini.id}/run`);
    await waitForJobs(app.api);
    assert.equal((await lire(fini.id)).status, 'done');
    assert.equal(todo(fini.id).status, 'done', 'plus rien n’attend : la todo est cochée');

    const b = fs.mkdtempSync(path.join(path.dirname(dossier), 'ltodo-b-'));
    const plan = (await app.api('POST', '/api/local-tasks', { prompt: 'Un plan à lire', dirs: [b], plan_first: true })).body;
    await app.api('POST', `/api/local-tasks/${plan.id}/run`);
    await waitForJobs(app.api);
    assert.equal(todo(plan.id).status, 'open', 'un plan attend : la todo reste');
    assert.equal((await app.api('DELETE', `/api/local-tasks/${plan.id}`)).status, 200);
    assert.equal(todo(plan.id).status, 'done', 'session supprimée : la todo est cochée, pas effacée');
  });

  test('aucune erreur de page', () => { assert.deepEqual(erreurs, []); });
});
