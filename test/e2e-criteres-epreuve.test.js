'use strict';
/* LE PONT ENTRE LES CRITÈRES ET L'ÉPREUVE DU VÉRIFICATEUR, de bout en bout : une session « critères d'abord » sur une
 * vraie branche, un vrai vérificateur qui écrit du TAP (ses tests nommés), la lecture finale lancée à la main, puis
 * « Éprouver les critères » — une épreuve CIBLÉE sur les lignes d'appui que le lecteur a citées. Chaque issue est prise :
 *   - la cassure vue par le test cité → « éprouvé », le critère reste prouvé ;
 *   - vue par un AUTRE test → « autre test », nommé, le critère reste prouvé ;
 *   - non vue → le critère redescend « non vérifiable » (motif `probe-undetected`) ;
 *   - sans ligne d'appui → « non éprouvé », rien ne bouge ;
 *   - un critère par lecture, ou un test jamais vu vert, n'est pas éprouvé et ne monte JAMAIS ;
 *   - la ligne non vue ÉCARTÉE par un humain : l'épreuve suivante la saute, le critère redevient prouvé, « non éprouvé ».
 * La décision de la MR reste une information ou un « à décider », jamais un blocage. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, poserIdentiteGit, attendreServeur, waitForJobs } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

const PRIX = [
  'function prix(q) {',
  '  if (q >= 10) return 9;',
  '  return 10;',
  '}',
  'function remise(code) {',
  "  return code === 'NOEL';",
  '}',
  'module.exports = { prix, remise };',
  '',
].join('\n');

// Deux tests nommés sur `prix`, aucun sur `remise` : la ligne 6 cassée ne se voit pas.
const TAP = `
const path = require('path');
let m = {};
try { m = require(path.resolve('src/prix.js')); } catch {}
const cas = [['prix de 10 vaut 9', () => m.prix(10) === 9], ['prix de 1 vaut 10', () => m.prix(1) === 10]];
console.log('TAP version 13'); console.log('1..' + cas.length);
let ko = 0;
cas.forEach(([nom, f], i) => { let ok = false; try { ok = f(); } catch {} if (!ok) ko++; console.log((ok ? 'ok ' : 'not ok ') + (i + 1) + ' - ' + nom); });
process.exit(ko ? 1 : 0);
`;

describe('Critères d’abord · le pont avec l’épreuve du vérificateur', () => {
  let app; let faux; let repoId; let taskId; let mrId; let verifierId; let bin;

  const vue = async () => (await app.api('GET', `/api/tasks/${taskId}/criteria`)).body;
  const ligne = (v, cid) => v.bilan.lignes.find((l) => l.cid === cid);
  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 120000);
  async function eprouver() {
    const r = await app.api('POST', `/api/tasks/${taskId}/criteria/probe`, { verifier_id: verifierId });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.probes.length, 1, 'une épreuve, un seul dépôt');
    const id = r.body.probes[0];
    let p = null;
    await attendreServeur(async () => {
      p = (await app.api('GET', `/api/probes/${id}`)).body;
      return p && !['queued', 'running'].includes(p.probe.status);
    }, 'l’épreuve se termine', 120000);
    await calme();
    return p;
  }

  before(async () => {
    app = await startApp();
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'crit-ep-bin-'));
    fs.writeFileSync(path.join(bin, 'tap.js'), TAP);
    const distant = fs.mkdtempSync(path.join(os.tmpdir(), 'crit-ep-remote-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'README.md'), '# app\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    git(distant, 'checkout', '-q', '-b', 'feature/prix');
    fs.mkdirSync(path.join(distant, 'src'));
    fs.writeFileSync(path.join(distant, 'src', 'prix.js'), PRIX);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'prix');
    git(distant, 'checkout', '-q', 'main');
    // Un dépôt non nu qui accepte le push de la branche de travail (elle n'est pas extraite).
    git(distant, 'config', 'receive.denyCurrentBranch', 'ignore');

    const clones = fs.mkdtempSync(path.join(os.tmpdir(), 'crit-ep-clones-'));
    faux = creerFauxAgent(fs.mkdtempSync(path.join(os.tmpdir(), 'crit-ep-agent-')));
    process.env.COPILOT_DRY_RUN = '0';
    await app.configure({ clone_path: clones, agent_bin: faux.bin });
    await app.api('PUT', '/api/config', { probe_enabled: '1', probe_max: 6 });
    faux.jouer('bien');
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: distant })).body.id;
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/app', http_url_to_repo: distant }];
    verifierId = (await app.api('POST', '/api/verifiers', {
      name: 'tap', kind: 'commands', commands: [`node ${path.join(bin, 'tap.js')}`], timeout_s: 60, run_base: false,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    })).body.id;

    // La session : critères relevés, validés, code poussé sur la branche existante.
    faux.repondreCriteres([
      { id: 'C1', enonce: 'Dès 10 unités, le prix unitaire est de 9', mode: 'test' },
      { id: 'C2', enonce: 'Le code NOEL donne droit à la remise', mode: 'test' },
      { id: 'C3', enonce: 'Sous 10 unités, le prix reste 10', mode: 'test' },
      { id: 'C4', enonce: 'Le prix de 1 unité vaut 10', mode: 'test' },
      { id: 'C5', enonce: 'Le module exporte prix et remise', mode: 'lecture' },
      { id: 'C6', enonce: 'Le prix de 20 unités vaut 9', mode: 'test' },
    ]);
    taskId = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Prix dégressifs et code NOEL', criteria_first: true, auto_push: true,
      targets: [{ repo_id: repoId, branch: 'feature/prix', base_branch: 'main' }],
    })).body.id;
    await app.api('POST', `/api/tasks/${taskId}/run`);
    await waitForJobs(app.api);
    const brouillon = (await vue()).brouillon;
    assert.equal(brouillon.criteres.length, 6);
    assert.equal((await app.api('POST', `/api/tasks/${taskId}/criteria/${brouillon.id}/validate`)).status, 200);
    await waitForJobs(app.api);
    const tg = (await app.api('GET', `/api/tasks/${taskId}`)).body.task.targets[0];
    assert.equal(tg.status, 'pushed', tg.last_error || '');

    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Prix dégressifs', state: 'opened', source_branch: 'feature/prix', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/7', sha: tg.commit_sha, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    await calme();
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 7).id;
    // La vérification de la tête : ses tests nommés, vus verts.
    const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: verifierId });
    assert.equal(r.status, 200, r.text);
    await calme();
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/probe`)).body.ok, true, 'l’épreuve est possible sur cette MR');

    // La lecture finale, lancée à la main : chaque critère avec sa preuve et, pour les tests, sa ligne d'appui.
    faux.repondreJugement([
      'C1 | tenu | prix de 10 vaut 9 | le seuil est >= 10 | src/prix.js:2',
      'C2 | tenu | prix de 1 vaut 10 | le code est comparé | src/prix.js:6',
      'C3 | tenu | prix de 10 vaut 9 | le prix par défaut | src/prix.js:3',
      'C4 | tenu | prix de 1 vaut 10 | vu dans les tests',
      'C5 | tenu | src/prix.js:8 | exporté',
      'C6 | tenu | prix de 20 vaut 9 | un test qui n’existe pas | src/prix.js:2',
    ]);
    assert.equal((await app.api('POST', `/api/tasks/${taskId}/criteria/check`)).status, 200);
    await waitForJobs(app.api);
    await calme();
  });

  after(async () => {
    try { await calme(); } catch { /* on coupe quand même */ }
    process.env.COPILOT_DRY_RUN = '1';
    if (app) await app.stop();
  });

  test('avant l’épreuve : quatre critères prouvés par un test vu vert, trois ont une ligne d’appui', async () => {
    const v = await vue();
    assert.equal(v.lecture.statut, 'done', v.lecture.error || '');
    const f = (cid) => { const r = ligne(v, cid).retenu; return [r.retenu, r.force, r.motif, r.epreuve]; };
    for (const cid of ['C1', 'C2', 'C3', 'C4']) assert.deepEqual(f(cid), ['held', 'proven', null, null], cid);
    assert.deepEqual(f('C5'), ['held', 'reading', null, null]);
    assert.deepEqual(f('C6'), ['unverifiable', null, 'test-not-seen', null]);
    assert.deepEqual([v.epreuve.disponible, v.epreuve.n], [true, 3], 'C1, C2, C3 — pas C4 (sans appui), ni C5, ni C6');
  });

  test('l’épreuve ciblée : éprouvé, autre test, non vu ; rien ne monte, la MR n’est jamais bloquée', async () => {
    const p = await eprouver();
    assert.equal(p.probe.status, 'done', JSON.stringify(p.probe));
    // Seules les lignes d'appui ont été cassées.
    assert.deepEqual(p.items.filter((i) => i.outcome !== 'refused').map((i) => i.line).sort(), [2, 3, 6]);
    const v = await vue();
    const C1 = ligne(v, 'C1').retenu;
    assert.deepEqual([C1.retenu, C1.force, C1.epreuve], ['held', 'proven', 'probed']);
    const C2 = ligne(v, 'C2').retenu;
    assert.deepEqual([C2.retenu, C2.force, C2.motif], ['unverifiable', null, 'probe-undetected'], 'non vue : il redescend');
    const C3 = ligne(v, 'C3').retenu;
    assert.deepEqual([C3.retenu, C3.epreuve, C3.autres], ['held', 'other-test', ['prix de 1 vaut 10']]);
    const C4 = ligne(v, 'C4').retenu;
    assert.deepEqual([C4.retenu, C4.force, C4.epreuve], ['held', 'proven', 'unprobed'], 'sans appui : rien ne bouge');
    assert.equal(ligne(v, 'C5').retenu.epreuve, null, 'une lecture n’est pas éprouvée');
    const C6 = ligne(v, 'C6').retenu;
    assert.deepEqual([C6.retenu, C6.epreuve], ['unverifiable', null], 'la ligne 2 vue ne promeut pas un test jamais vu vert');
    assert.deepEqual([v.bilan.eprouves, v.bilan.ouverts], [1, 2]);

    const d = (await app.api('GET', `/api/mrs/${mrId}`)).body.decision;
    const todo = d.todo.find((x) => x.code === 'criteria-open');
    assert.ok(todo, JSON.stringify(d));
    assert.equal(todo.n, 2);
    assert.ok(!d.blockers.some((x) => String(x.code).startsWith('criteria')));
  });

  test('la ligne non vue écartée par un humain : l’épreuve suivante la saute, le critère redevient prouvé', async () => {
    const premiere = (await vue()).epreuve.probes[0];
    const items = (await app.api('GET', `/api/probes/${premiere.id}`)).body.items;
    const l6 = items.find((i) => i.line === 6);
    assert.equal(l6.outcome, 'undetected');
    assert.equal((await app.api('POST', `/api/probes/items/${l6.id}/dismiss`, { reason: '' })).status >= 400, true, 'raison obligatoire');
    assert.equal((await app.api('POST', `/api/probes/items/${l6.id}/dismiss`, { reason: 'le code NOEL est testé à la main' })).status, 200);
    const p = await eprouver();
    assert.equal(p.probe.status, 'done', JSON.stringify(p.probe));
    assert.ok(!p.items.some((i) => i.line === 6 && i.outcome !== 'refused'), 'la ligne écartée n’est plus cassée');
    const v = await vue();
    const C2 = ligne(v, 'C2').retenu;
    assert.deepEqual([C2.retenu, C2.force, C2.epreuve, C2.ecartee], ['held', 'proven', 'unprobed', true]);
    assert.equal(ligne(v, 'C1').retenu.epreuve, 'probed');
    assert.equal(v.bilan.ouverts, 1, 'reste C6');
  });

  /* DEUX VÉRIFICATEURS AU MÊME COMMIT : un lint passé APRÈS les tests ne nomme aucun test ; il ne doit pas faire retomber
     un critère prouvé. Les noms se réunissent vérificateur par vérificateur, un rouge l'emportant sur un vert. */
  async function verifier(nom, script) {
    fs.writeFileSync(path.join(bin, `${nom}.js`), script);
    const id = (await app.api('POST', '/api/verifiers', {
      name: nom, kind: 'commands', commands: [`node ${path.join(bin, `${nom}.js`)}`], timeout_s: 60, run_base: false,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    })).body.id;
    const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: id });
    assert.equal(r.status, 200, r.text);
    await calme();
    return id;
  }

  test('un lint après les tests, au même commit : le critère reste prouvé ; les noms verts vivent hors de head_run_json', async () => {
    const lint = await verifier('lint', "console.log('aucune erreur de style');\n");
    const vl = app.db.prepare('SELECT status, verdict FROM verification WHERE verifier_id = ? ORDER BY id DESC LIMIT 1').get(lint);
    assert.deepEqual([vl.status, vl.verdict], ['done', 'verified_pass']);
    const v = await vue();
    const C1 = ligne(v, 'C1').retenu;
    assert.deepEqual([C1.retenu, C1.force], ['held', 'proven'], JSON.stringify(C1));
    assert.equal(ligne(v, 'C4').retenu.force, 'proven');
    // Le poids : la liste des MR relit head_run_json, qui ne porte plus les noms.
    const tap = app.db.prepare('SELECT head_run_json, head_passed_json FROM verification WHERE verifier_id = ? ORDER BY id DESC LIMIT 1').get(verifierId);
    assert.equal(JSON.parse(tap.head_run_json).passed, undefined);
    assert.deepEqual(JSON.parse(tap.head_passed_json).passed.sort(), ['prix de 1 vaut 10', 'prix de 10 vaut 9']);
  });

  test('un autre vérificateur voit rouge le test cité : le rouge l’emporte sur le vert', async () => {
    await verifier('tests-bis', [
      "console.log('TAP version 13'); console.log('1..1');",
      "console.log('not ok 1 - prix de 10 vaut 9');",
      'process.exit(1);', '',
    ].join('\n'));
    const v = await vue();
    const C1 = ligne(v, 'C1').retenu;
    assert.deepEqual([C1.retenu, C1.motif], ['unverifiable', 'test-red'], JSON.stringify(C1));
    assert.equal(ligne(v, 'C4').retenu.force, 'proven', 'l’autre test, vert chez « tap », reste une preuve');
  });

  test('un dépôt sans critères : ses tests verts ne sont pas gardés nom par nom', async () => {
    // Une copie du dépôt, enregistrée sous un autre projet, que rien ne relie à une liste de critères.
    const autre = fs.mkdtempSync(path.join(os.tmpdir(), 'crit-ep-autre-'));
    execFileSync('git', ['clone', '-q', app.db.prepare('SELECT url FROM repo WHERE id = ?').get(repoId).url, autre], { stdio: 'pipe' });
    git(autre, 'config', 'receive.denyCurrentBranch', 'ignore');
    const autreId = (await app.api('POST', '/api/repos', { project: 'grp/autre', url: autre })).body.id;
    const sha = git(autre, 'rev-parse', 'origin/feature/prix');
    app.state.mrs['grp/autre'] = [{
      iid: 8, title: 'Prix, ailleurs', state: 'opened', source_branch: 'feature/prix', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/autre/-/merge_requests/8', sha, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    await calme();
    const mr8 = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 8 && m.repo_id === autreId).id;
    const vid = (await app.api('POST', '/api/verifiers', {
      name: 'tap-autre', kind: 'commands', commands: [`node ${path.join(bin, 'tap.js')}`], timeout_s: 60, run_base: false,
      repos: [{ repo_id: autreId, mode: 'worktree' }],
    })).body.id;
    assert.equal((await app.api('POST', `/api/mrs/${mr8}/verify`, { verifier_id: vid })).status, 200);
    await calme();
    const v = app.db.prepare('SELECT status, verdict, head_run_json, head_passed_json FROM verification WHERE verifier_id = ? ORDER BY id DESC LIMIT 1').get(vid);
    assert.deepEqual([v.status, v.verdict], ['done', 'verified_pass']);
    assert.ok(JSON.parse(v.head_run_json).total >= 2, 'les tests ont bien tourné et été comptés');
    assert.equal(v.head_passed_json, null, 'sans liste de critères sur ce dépôt, aucun nom vert n’est gardé');
  });
});

