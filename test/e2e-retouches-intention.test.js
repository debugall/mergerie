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
  const ligneMr = () => app.db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(mrId);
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
    await pousser();
    const attente = JSON.parse(ligneMr().intent_edits_json);
    assert.deepEqual(attente.commentaires.map((l) => [l.fichier, l.ligne, l.texte]), [['src/app.js', 2, COMMENTAIRE]]);
    assert.equal(attente.n, 1);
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
  });
});
