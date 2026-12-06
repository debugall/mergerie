'use strict';
/* LE PÉRIMÈTRE D'UNE PASSE, sur une session à plusieurs dossiers ou dépôts. Chaque cible a sa passe et sa
 * session d'agent, mais toutes recevaient la même demande sans qu'on leur dise laquelle était la leur :
 * l'agent d'un dossier planifiait — et codait — la part des autres. On lit ici le prompt RÉELLEMENT
 * transmis à chaque passe (consigné avec elle) : il nomme sa cible et cite les autres, à chaque sorte de
 * passe ; la liberté d'écrire hors du dossier (yolo) s'arrête aux autres dossiers de la session, et
 * n'existe pas en sécurisé ; une session à une seule cible n'a pas de bloc.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

const LIBRE = 'Tu peux lire et écrire des fichiers en dehors de ce dossier';
const SAUF = 'sauf dans les autres dossiers de cette session';

describe('Session à plusieurs cibles : chaque passe connaît son périmètre', () => {
  let app; let a; let b; let seul;
  const prompts = (scope, taskId, unitId) => app.db
    .prepare('SELECT kind, prompt FROM agent_pass WHERE scope = ? AND task_id = ? AND unit_id = ? ORDER BY n').all(scope, taskId, unitId);
  const dernier = (scope, taskId, unitId) => prompts(scope, taskId, unitId).pop();
  const local = async (id) => (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === id);
  const mode = (m) => app.api('PUT', '/api/config', { agent_mode: m });
  // Le prompt d'un dossier : sa passe est pour lui, l'autre est cité comme traité ailleurs.
  const pourDossier = (p, ici, autre) => {
    assert.ok(p.includes(`PÉRIMÈTRE DE CETTE PASSE — cette session porte sur 2 dossiers ; cette passe ne traite que \`${ici}\``), p);
    assert.ok(p.includes(`\n- \`${autre}\`\n`), `l’autre dossier est cité : ${p}`);
    assert.ok(!p.includes(`\n- \`${ici}\`\n`), 'pas lui-même parmi les autres');
    assert.ok(p.includes('lis-les si besoin'), 'un dossier voisin se lit');
  };

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'perim-'));
    [a, b, seul] = ['front', 'back', 'seul'].map((n) => { const d = path.join(racine, n); fs.mkdirSync(d); return d; });
    await app.api('POST', '/api/local-roots', { path: racine });
  });
  after(async () => { if (app) await app.stop(); });

  test('hors dépôt, yolo : chaque dossier est nommé, l’autre cité, et la liberté d’écrire à côté s’arrête à lui', async () => {
    await mode('yolo');
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Le front appelle la nouvelle route du back', dirs: [a, b] })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const [da, db] = (await local(lt.id)).dirs;
    for (const [d, ici, autre] of [[da, a, b], [db, b, a]]) {
      const p = dernier('local', lt.id, d.id).prompt;
      pourDossier(p, ici, autre);
      assert.ok(p.includes(`${LIBRE} si la tâche l’exige, ${SAUF}`), 'yolo : libre, sauf les autres dossiers');
      assert.ok(!p.includes('l’exige : rien ne te l’interdit'), 'plus la liberté sans réserve');
    }

    // Un suivi, puis une relance ciblée sur UN dossier : le périmètre cite toujours toute la session.
    await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Renomme la route' });
    await waitForJobs(app.api);
    const suivi = dernier('local', lt.id, da.id);
    assert.equal(suivi.kind, 'followup');
    pourDossier(suivi.prompt, a, b);
    await app.api('POST', `/api/local-tasks/${lt.id}/run`, { dirs: [db.id] });
    await waitForJobs(app.api);
    pourDossier(dernier('local', lt.id, db.id).prompt, b, a);
  });

  test('hors dépôt, sécurisé : le périmètre, et aucune liberté d’écrire à côté', async () => {
    await mode('secure');
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Aligne les deux configurations', dirs: [a, b] })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const [da] = (await local(lt.id)).dirs;
    const p = dernier('local', lt.id, da.id).prompt;
    pourDossier(p, a, b);
    assert.ok(!p.includes(LIBRE), 'sécurisé : pas de liberté hors du dossier');
  });

  test('hors dépôt, un seul dossier : pas de bloc, la liberté de yolo intacte', async () => {
    await mode('yolo');
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Range le dossier', dirs: [seul] })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const p = dernier('local', lt.id, (await local(lt.id)).dirs[0].id).prompt;
    assert.ok(!p.includes('PÉRIMÈTRE'), p);
    assert.ok(p.includes(`${LIBRE} si la tâche l’exige : rien ne te l’interdit.`), 'yolo mono-dossier : rien ne change');
    await mode('secure');
  });

  test('hors dépôt, planifier d’abord : le plan, sa révision et son approbation portent le périmètre', async () => {
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Un contrat partagé', dirs: [a, b], plan_first: true })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const [da, db] = (await local(lt.id)).dirs;
    assert.equal(dernier('local', lt.id, da.id).kind, 'plan');
    pourDossier(dernier('local', lt.id, da.id).prompt, a, b);
    pourDossier(dernier('local', lt.id, db.id).prompt, b, a);
    await app.api('POST', `/api/local-tasks/${lt.id}/revise-plan`, { instruction: 'Ajoute un test', dirs: [db.id] });
    await waitForJobs(app.api);
    const revise = dernier('local', lt.id, db.id);
    assert.equal(revise.kind, 'plan');
    pourDossier(revise.prompt, b, a);
    await app.api('POST', `/api/local-tasks/${lt.id}/approve-plan`, { instruction: 'Va', dirs: [da.id] });
    await waitForJobs(app.api);
    const approuve = dernier('local', lt.id, da.id);
    assert.match(approuve.prompt, /Le plan que tu as proposé est approuvé/);
    pourDossier(approuve.prompt, a, b);
  });

  test('dépôts distants : chaque dépôt est nommé par son projet, les autres cités, sans « lis-les »', async () => {
    const r1 = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
    const r2 = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'web-')));
    app.state.branches['grp/app'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: r1.mainSha } }];
    app.state.branches['grp/web'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: r2.mainSha } }];
    const appId = (await app.api('POST', '/api/repos', { url: r1.url, project: 'grp/app' })).body.id;
    const webId = (await app.api('POST', '/api/repos', { url: r2.url, project: 'grp/web' })).body.id;
    const lire = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task;

    const multi = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Le web consomme la nouvelle API de app', plan_first: true,
      targets: [{ repo_id: appId, branch: 'feat/perim' }, { repo_id: webId, branch: 'feat/perim' }],
    })).body.id;
    await app.api('POST', `/api/tasks/${multi}/run`);
    await waitForJobs(app.api);
    const [ta, tw] = (await lire(multi)).targets;
    const pourDepot = (p, ici, autre) => {
      assert.ok(p.includes(`cette session porte sur 2 dépôts ; cette passe ne traite que \`${ici}\``), p);
      assert.ok(p.includes(`\n- \`${autre}\`\n`), p);
      assert.ok(!p.includes('lis-les'), 'le clone d’un autre dépôt ne se lit pas d’ici');
    };
    assert.equal(dernier('task', multi, ta.id).kind, 'plan');
    pourDepot(dernier('task', multi, ta.id).prompt, 'grp/app', 'grp/web');
    pourDepot(dernier('task', multi, tw.id).prompt, 'grp/web', 'grp/app');
    await app.api('POST', `/api/tasks/${multi}/approve-plan`, { targets: [tw.id] });
    await waitForJobs(app.api);
    const approuve = dernier('task', multi, tw.id);
    assert.match(approuve.prompt, /Le plan que tu as proposé est approuvé/);
    pourDepot(approuve.prompt, 'grp/web', 'grp/app');

    const mono = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Seul dans son dépôt', targets: [{ repo_id: appId, branch: 'feat/seul' }],
    })).body.id;
    await app.api('POST', `/api/tasks/${mono}/run`);
    await waitForJobs(app.api);
    assert.ok(!dernier('task', mono, (await lire(mono)).targets[0].id).prompt.includes('PÉRIMÈTRE'), 'un seul dépôt : pas de bloc');
  });
});
