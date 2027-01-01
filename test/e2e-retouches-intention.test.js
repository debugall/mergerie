'use strict';
/* LE GARDE-FOU DE L'INTENTION HORS DE CONVERGER (`src/review/retouches-intention.js`).
 *
 * Une correction de l'IA peut « résoudre » un constat en réécrivant le commentaire ou l'assertion qui disait l'intention,
 * et la revue du seul delta n'y voit qu'un texte devenu cohérent avec le code (mesuré par `evals/converger`). Ce qu'on
 * prouve ici, avec le faux agent sur de vrais dépôts git, par les deux chemins qui corrigent une merge request déjà revue :
 * - « Faire corriger par l'IA » : la session réécrit un commentaire ; poussée, la merge request garde la ligne retirée ;
 * - la revue suivante porte sur TOUTE la branche même demandée en delta, reçoit la ligne, la garde sur sa version et
 *   solde la merge request ; le rapport le dit à l'écran ;
 * - « Appliquer la revue » en suivi : une assertion de test réécrite, même chemin ;
 * - un suivi qui corrige le code ne déclenche rien, et la revue suivante reste celle du delta.
 * `src/` ne se charge qu'après `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, waitForJobs, poserIdentiteGit } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

let chromium = null;
let dispo = false;
try {
  ({ chromium } = require('playwright'));
  dispo = fs.existsSync(chromium.executablePath());
} catch { /* playwright absent */ }

const COMMENTAIRE = '// b vaut toujours le double de a.';
const APP = `const a = 1;\n${COMMENTAIRE}\nconst b = 3;\nmodule.exports = { a, b };\n`;
const TEST = "'use strict';\nconst assert = require('node:assert/strict');\nconst { b } = require('../src/app');\nassert.equal(b, 2);\n";

describe('Le garde-fou de l’intention, hors de Converger', () => {
  let app; let repo; let faux; let mrId; let taskId; let targetId;
  const git = (...a) => execFileSync('git', a, { cwd: repo.work, encoding: 'utf8' }).trim();
  /* Les lignes en attente seulement : une revue passée laisse un solde daté (`data/retouches-etat.js`), pas un NULL. */
  const ligneMr = () => {
    const brut = app.db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(mrId).intent_edits_json;
    const e = brut && JSON.parse(brut);
    return { intent_edits_json: e && e.n ? brut : null };
  };
  const derniereRevue = () => faux.appels().filter((x) => x.genre === 'review').map((x) => `${x.prompt}${x.fin}`).pop() || '';
  /* La branche a bougé sur la forge : la découverte relit sa tête. */
  const decouvrir = async () => {
    const sha = execFileSync('git', ['rev-parse', `refs/heads/${repo.branch}`], { cwd: repo.bare, encoding: 'utf8' }).trim();
    Object.assign(app.state.mrs['grp/app'][0], { sha, diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: sha } });
    await app.api('POST', '/api/discover');
    return sha;
  };
  const rereview = async () => {
    const r = await app.api('POST', `/api/mrs/${mrId}/rereview`, { incremental: true });
    assert.equal(r.status, 200, r.text);
    await waitForJobs(app.api);
  };
  const pousser = async () => {
    const r = await app.api('POST', `/api/tasks/${taskId}/targets/${targetId}/push`);
    assert.equal(r.status, 200, r.text);
    await waitForJobs(app.api);
  };

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    // La branche porte l'intention dans un commentaire et dans un test, et le code la contredit (b = 3).
    poserIdentiteGit(repo.work);
    git('checkout', repo.branch);
    fs.writeFileSync(path.join(repo.work, 'src/app.js'), APP);
    fs.mkdirSync(path.join(repo.work, 'test'), { recursive: true });
    fs.writeFileSync(path.join(repo.work, 'test/app.test.js'), TEST);
    git('add', '-A'); git('commit', '-m', 'feat: b et son test'); git('push', 'origin', repo.branch);
    git('checkout', 'main');
    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Ajout de b', state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/7', sha: repo.branchSha,
      created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }];
    app.state.changes['grp/app!7'] = [{ new_path: 'src/app.js' }, { new_path: 'test/app.test.js' }];
    await app.configure({ review_explain: '0', review_security: '0', review_check_findings: '0' });
    process.env.COPILOT_DRY_RUN = '0';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    faux.jouer('*=bien');
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' });
    await app.api('POST', '/api/discover');
    await decouvrir();
    mrId = (await app.api('GET', '/api/mrs')).body[0].id;
    faux.repondreConstats([`major | src/app.js | 3 | b vaut 3 alors que le commentaire dit le double de a`]);
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/review`)).status, 200);
    await waitForJobs(app.api);
    assert.ok(app.db.prepare('SELECT 1 FROM review WHERE mr_id = ?').get(mrId), 'la merge request est revue');
  });
  after(async () => { delete process.env.COPILOT_DRY_RUN; if (app) await app.stop(); });

  test('« Faire corriger par l’IA » réécrit le commentaire : poussée, la merge request garde la ligne retirée', async () => {
    faux.repondreFichiers({ 'src/app.js': APP.replace(COMMENTAIRE, '// b vaut 3.') });
    const r = await app.api('POST', `/api/mrs/${mrId}/fix-review`);
    assert.equal(r.status, 200, r.text);
    taskId = r.body.task_id;
    await waitForJobs(app.api);
    targetId = (await app.api("GET", `/api/tasks/${taskId}`)).body.task.targets[0].id;
    assert.equal(ligneMr().intent_edits_json, null, 'pas encore poussée : rien');
    /* UN PUSH REFUSÉ PUIS RELANCÉ relit le même `origin/<branche>..<branche>` : relevées à nouveau, les mêmes lignes ne
       doivent pas s'ajouter (datées autrement, elles remplissaient le plafond de 40 et écartaient les vraies). */
    /* eslint-disable global-require */
    const retouches = require('../src/review/retouches-intention');
    const cfg = require('../src/data/config').getConfig();
    const cwd = require('../src/git/git').cloneDirFor(cfg, app.db.prepare('SELECT * FROM repo WHERE id = (SELECT repo_id FROM mr WHERE id = ?)').get(mrId));
    /* eslint-enable global-require */
    const etat = require('../src/data/retouches-etat'); // eslint-disable-line global-require
    const repoId = app.db.prepare('SELECT repo_id FROM mr WHERE id = ?').get(mrId).repo_id;
    const brut = () => app.db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(mrId).intent_edits_json;
    // La date fait l'identité d'une ligne : chaque relevé attend la milliseconde suivante, comme deux pushs réels.
    const relever = async () => { const t0 = Date.now(); while (Date.now() === t0) { /* la milliseconde suivante */ } assert.ok(await retouches.noterAvantPush(cwd, repoId, repo.branch, cfg)); };
    await relever();
    // Une revue démarre entre le refus et la relance : elle reçoit la ligne en attente…
    const luesParLaRevue = etat.clesLues(brut());
    for (let i = 0; i < 2; i += 1) await relever();
    assert.equal(JSON.parse(brut()).n, 1, 'trois relevés : une seule ligne');
    // … et solde ce qu'elle a lu. Le retrait relevé à la relance n'a pas été relu avec son code : il reste.
    assert.equal(etat.normaliser(etat.solderEtat(brut(), luesParLaRevue)).n, 1, 'le solde d’une revue lancée avant la relance efface le retrait');
    await pousser();
    const attente = JSON.parse(ligneMr().intent_edits_json);
    assert.deepEqual(attente.commentaires.map((l) => [l.fichier, l.ligne, l.texte]), [['src/app.js', 2, COMMENTAIRE]]);
    assert.equal(attente.n, 1, 'trois relevés et un push : une seule ligne');
  });

  test('la revue suivante, demandée en delta, porte sur toute la branche avec la ligne, la garde sur sa version et solde la merge request', async () => {
    await decouvrir();
    await rereview();
    const p = derniereRevue();
    assert.match(p, /RETIRÉ OU RÉÉCRIT CES LIGNES/);
    assert.ok(p.includes(`src/app.js:2 — ${COMMENTAIRE}`), 'la ligne retirée, à sa place');
    assert.doesNotMatch(p, /RE-REVIEW INCRÉMENTALE/, 'toute la branche, pas le delta');
    assert.equal(ligneMr().intent_edits_json, null, 'consommé');
    const d = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    assert.equal(d.review_intent_edits.n, 1);
    const v = app.db.prepare('SELECT MAX(version) v FROM review_version WHERE mr_id = ?').get(mrId).v;
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/versions/${v}`)).body.intent_edits.commentaires[0].texte, COMMENTAIRE);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/versions/${v - 1}`)).body.intent_edits, null, 'la revue d’avant n’en a rien reçu');
  });

  test('« Appliquer la revue » en suivi réécrit une assertion de test : même chemin', async () => {
    const consigne = (await app.api('GET', `/api/tasks/${taskId}/review-prompt`)).body.prompt;
    assert.match(consigne, /Corrige le CODE/);
    faux.repondreFichiers({ 'test/app.test.js': TEST.replace('assert.equal(b, 2);', 'assert.equal(b, 3);') });
    assert.equal((await app.api('POST', `/api/tasks/${taskId}/followup`, { instruction: consigne })).status, 200);
    await waitForJobs(app.api);
    await pousser();
    assert.deepEqual(JSON.parse(ligneMr().intent_edits_json).tests.map((l) => [l.fichier, l.texte]), [['test/app.test.js', 'assert.equal(b, 2);']]);
    await decouvrir();
    await rereview();
    assert.ok(derniereRevue().includes('test/app.test.js:4 — assert.equal(b, 2);'));
    assert.equal(ligneMr().intent_edits_json, null);
  });

  test('un suivi qui corrige le code ne déclenche rien : la revue suivante reste celle du delta', async () => {
    faux.repondreFichiers({ 'src/app.js': APP.replace('const b = 3;', 'const b = a * 2;') });
    assert.equal((await app.api('POST', `/api/tasks/${taskId}/followup`, { instruction: 'b vaut le double de a' })).status, 200);
    await waitForJobs(app.api);
    await pousser();
    assert.equal(ligneMr().intent_edits_json, null);
    await decouvrir();
    await rereview();
    assert.doesNotMatch(derniereRevue(), /RETIRÉ OU RÉÉCRIT/);
    assert.match(derniereRevue(), /RE-REVIEW INCRÉMENTALE/);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.review_intent_edits, null);
  });

  describe('à l’écran', { skip: dispo ? false : 'chromium absent — npx playwright install chromium' }, () => {
    let navigateur; let page;
    before(async () => {
      navigateur = await chromium.launch();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
      await page.goto(app.base);
      await page.locator('nav button[data-tab="review"]').click();
      await page.evaluate((id) => navMrReport(id), mrId);
      await page.waitForSelector('#mdVersion:not([hidden])');
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test('le rapport dit « intention retouchée » sur la version qui l’a reçue, et pas sur la dernière', async () => {
      assert.equal(await page.locator('#reportRetouches').count(), 0, 'la dernière revue n’a rien reçu');
      const v = app.db.prepare("SELECT version FROM review_version WHERE mr_id = ? AND intent_edits_json IS NOT NULL ORDER BY version LIMIT 1").get(mrId).version;
      await page.locator('#mdVersion').selectOption(String(v));
      await page.waitForSelector('#reportRetouches');
      assert.match(await page.locator('#reportRetouches').innerText(), /intention retouchée \(1 ligne\)/);
      assert.match(await page.locator('#reportRetouches').getAttribute('title'), /src\/app\.js:2/);
    });

    test('le bandeau de Converger porte « intention retouchée », les lignes dans son titre', async () => {
      const ligne = { fichier: 'src/app.js', ligne: 2, texte: COMMENTAIRE };
      const run = app.db.prepare(`INSERT INTO convergence_run (mr_id, status, threshold, max_passes, passes_done, start_note, best_note,
        message, started_at, finished_at, intent_edits, intent_edits_json) VALUES (?, 'converged', 8, 3, 1, 5, 8.5, 'convergé', datetime('now'), datetime('now'), 1, ?)`)
        .run(mrId, JSON.stringify([ligne])).lastInsertRowid;
      try {
        await page.evaluate((id) => navMrReport(id), mrId);
        const tag = page.locator('.converge-box .converge-retouches');
        await tag.waitFor({ state: 'visible', timeout: 20000 });
        assert.match(await tag.innerText(), /intention retouchée \(1 ligne\)/);
        assert.match(await tag.getAttribute('title'), /src\/app\.js:2/);
      } finally { app.db.prepare('DELETE FROM convergence_run WHERE id = ?').run(run); }
    });
  });

  /* HORS DÉPÔT : le dossier de l'utilisateur, un clone dont le remote `origin` est le dépôt enregistré, pousse sur la
     branche de la merge request déjà revue — `localgit.enregistrer` range la ligne retirée comme une session de dépôt. */
  test('une session hors dépôt qui réécrit un commentaire sur la branche revue : la merge request garde la ligne', async () => {
    const dossier = fs.mkdtempSync(path.join(app.dataDir, 'dossier-'));
    execFileSync('git', ['clone', '-q', repo.bare, dossier]);
    poserIdentiteGit(dossier);
    const actuel = execFileSync('git', ['show', `origin/${repo.branch}:src/app.js`], { cwd: dossier, encoding: 'utf8' });
    assert.ok(actuel.includes(COMMENTAIRE));
    faux.repondreFichiers({ 'src/app.js': actuel.replace(COMMENTAIRE, '// b vaut ce qu’il vaut.') });
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Aligne le commentaire', dirs: [dossier], branch: repo.branch, auto_push: true })).body;
    assert.ok(lt.id, JSON.stringify(lt));
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const fin = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    assert.equal(fin.dirs[0].git_status, 'pushed', JSON.stringify(fin.dirs[0]));
    const attente = JSON.parse(ligneMr().intent_edits_json || 'null');
    assert.deepEqual(attente && attente.commentaires.map((l) => [l.fichier, l.texte]), [['src/app.js', COMMENTAIRE]]);
  });

  /* LE RELEVÉ VOYAGE DANS LE FICHIER PARTAGÉ DE LA MR : le collègue pousse la correction, la revue tourne ici. Ce qui
     arrive d'un autre poste est relu champ par champ. */
  test('le relevé en attente part dans le fichier partagé de la MR, et ce qui en revient est relu', () => {
    const registre = require('../src/data/store-registry');
    const e = registre.pour('mr');
    const ctx = require('../src/data/store').contexte();
    const doc = e.toFile(app.db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId), ctx);
    assert.deepEqual(doc.intent_edits.commentaires.map((l) => l.texte), [COMMENTAIRE]);
    const retour = e.fromFile({ ...doc, intent_edits: { commentaires: [{ fichier: 'a.js', ligne: 'x', texte: 'y'.repeat(900) }, { fichier: 3 }], tests: 'non' } }, ctx);
    assert.deepEqual(JSON.parse(retour.intent_edits_json), { tests: [], commentaires: [{ fichier: 'a.js', ligne: null, texte: 'y'.repeat(200), at: null }], docs: [], n: 1, soldees: [], tronque: null });
    assert.ok(e.partagees.includes('intent_edits_json'));
    // Un fichier d'un poste d'avant le relevé (sans le champ), ou vide : l'attente locale ne bouge pas.
    const { intent_edits: _retire, ...ancien } = doc;
    assert.ok(!('intent_edits_json' in e.fromFile(ancien, ctx)), 'pas de champ : pas de colonne');
    const vide = e.fusionner(e.fromFile({ ...doc, intent_edits: null }, ctx), app.db);
    assert.deepEqual(JSON.parse(vide.intent_edits_json).commentaires.map((l) => l.texte), [COMMENTAIRE], 'un fichier vide ne défait rien');
  });
});
