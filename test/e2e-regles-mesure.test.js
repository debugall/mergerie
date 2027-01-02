'use strict';
/* D'UNE RÈGLE DE REVIEW À SES CONSTATS, et l'essai à blanc d'une règle.
 *   - la règle part avec un repère ; le constat qui le porte lui est rattaché, l'empreinte n'en dépend pas ;
 *   - l'essai lit une merge request ouverte OU mergée, avec la règle telle qu'elle est à l'écran, et n'écrit rien.
 * L'agent est le faux agent, par le vrai chemin. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, poserIdentiteGit, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const { dispo } = navigateurDispo();
let app; let faux; let repoId; let regle; const mr = {};
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
const calme = () => attendreServeur(async () => { const { body } = await app.api('GET', '/api/status'); return !body.running && !body.queued; }, 'la file est vide', 90000);
const regles = async () => (await app.api('GET', '/api/rules')).body;
const constats = async () => (await app.api('GET', `/api/mrs/${mr.ouverte}/findings`)).body.findings;

before(async () => {
  app = await startApp();
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'regles-bare-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'regles-work-'));
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(work, 'init', '-q', '-b', 'main');
  poserIdentiteGit(work);
  git(work, 'remote', 'add', 'origin', bare);
  const ecrire = (f, c) => { fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true }); fs.writeFileSync(path.join(work, f), c); };
  const commit = (m) => { git(work, 'add', '-A'); git(work, 'commit', '-qm', m); return git(work, 'rev-parse', 'HEAD'); };
  ecrire('src/a.js', 'un\n');
  const base = commit('base');
  // !8 : mergée, sa branche supprimée — il ne reste que la ref que la forge garde.
  git(work, 'checkout', '-q', '-b', 'feat/mergee');
  ecrire('db/001.sql', 'DROP TABLE x;\n');
  const teteMergee = commit('migration');
  git(work, 'checkout', '-q', 'main');
  git(work, 'merge', '-q', '--no-ff', '-m', 'merge', 'feat/mergee');
  const merge = git(work, 'rev-parse', 'HEAD');
  git(work, 'checkout', '-q', '-b', 'feat/ouverte');
  ecrire('src/a.js', 'deux\n'); ecrire('src/b.js', 'deux\n');
  const tete = commit('tete');
  git(work, 'push', '-q', 'origin', 'main', 'feat/ouverte', `${teteMergee}:refs/merge-requests/8/head`);

  await app.configure({ review_explain: '0' });
  repoId = (await app.api('POST', '/api/repos', { project: 'grp/regles', url: bare })).body.id;
  app.state.projects = [{ id: 1, path_with_namespace: 'grp/regles', http_url_to_repo: bare }];
  const commun = { target_branch: 'main', created_at: new Date().toISOString(), author: { name: 'A' } };
  app.state.mrs['grp/regles'] = [
    { ...commun, iid: 7, title: 'Ouverte', state: 'opened', source_branch: 'feat/ouverte', web_url: 'http://x/7', sha: tete },
    { ...commun, iid: 8, title: 'Mergée', state: 'opened', source_branch: 'feat/mergee', web_url: 'http://x/8', sha: teteMergee, diff_refs: { base_sha: base, start_sha: base, head_sha: teteMergee } },
  ];
  await app.api('POST', '/api/discover');
  for (const m of (await app.api('GET', '/api/mrs')).body) mr[m.iid === 7 ? 'ouverte' : 'mergee'] = m.id;
  // Mergée, et la base n'a gardé AUCUN de ses SHA : l'essai doit les relire sur la forge.
  Object.assign(app.state.mrs['grp/regles'][1], { state: 'merged', merged_at: new Date().toISOString(), merge_commit_sha: merge });
  app.db.prepare("UPDATE mr SET merged_at = ?, closed_seen = 1, status = 'done', base_sha = NULL, head_sha = NULL, merge_commit_sha = NULL, changed_paths = NULL WHERE id = ?").run(new Date().toISOString(), mr.mergee);
  process.env.COPILOT_DRY_RUN = '0';
  faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
  assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
  faux.jouer('bien');
  await app.api('POST', '/api/rules', { label: 'valeurs nulles', content: 'Vérifie les valeurs nulles.', path_match: 'src/**' });
  regle = (await regles())[0];
});
after(async () => { if (app) await app.stop(); });

describe('le lien règle → constat', () => {
  const reviewer = async () => {
    assert.equal((await app.api('POST', `/api/mrs/${mr.ouverte}/review`)).status, 200);
    await calme();
    const m = app.db.prepare('SELECT last_error FROM mr WHERE id = ?').get(mr.ouverte);
    assert.equal(m.last_error, null);
  };

  test('le repère part dans le prompt ; le constat qui le porte est rattaché, sans repère dans son titre', async () => {
    assert.equal(regle.measure, null, 'rien avant la première review');
    faux.repondreConstats([`major | src/a.js | 1 | Valeur nulle non gérée [R${regle.id}]`, 'minor | src/b.js | 1 | Autre chose', 'minor | src/b.js | 1 | Règle inventée [R999]']);
    await reviewer();
    const appel = faux.appels().find((a) => a.genre === 'review');
    assert.ok(`${appel.prompt}${appel.fin}`.includes(`[R${regle.id}]`), 'la règle porte son repère');
    const par = Object.fromEntries((await constats()).map((f) => [f.title, f.rule]));
    assert.deepEqual(Object.keys(par).sort(), ['Autre chose', 'Règle inventée', 'Valeur nulle non gérée']);
    assert.equal(par['Valeur nulle non gérée'].label, 'valeurs nulles');
    assert.equal(par['Autre chose'], null);
    assert.equal(par['Règle inventée'], null, 'une règle que la passe n’a pas reçue n’est pas crue');
    assert.deepEqual((await regles())[0].measure, { reviews: 1, findings: 1, dismissed: 0 });
  });

  test('le même constat redit sans repère reste le même, et garde sa règle', async () => {
    faux.repondreConstats(['major | src/a.js | 1 | Valeur nulle non gérée']);
    await reviewer();
    const f = (await constats()).find((x) => x.title === 'Valeur nulle non gérée');
    assert.equal(f.status, 'persistent');
    assert.equal(f.rule.label, 'valeurs nulles');
    assert.deepEqual((await regles())[0].measure, { reviews: 2, findings: 1, dismissed: 0 }, 'deux reviews, un seul constat');
  });

  test('écartés : le constat rejeté à la main, et celui que le contrôle a réfuté', async () => {
    const f = (await constats()).find((x) => x.title === 'Valeur nulle non gérée');
    assert.equal((await app.api('POST', `/api/mrs/${mr.ouverte}/findings/reject`, { fingerprint: f.fingerprint, file: f.file, title: f.title, reason: 'voulu' })).status, 200);
    assert.deepEqual((await regles())[0].measure, { reviews: 2, findings: 1, dismissed: 1 });
    const v = app.db.prepare('SELECT id, findings_check_detail d FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(mr.ouverte);
    const d = JSON.parse(v.d);
    assert.equal(d.items[0].rule, undefined, 'le détail du contrôle ne cite que ce que l’agent a cité');
    d.items.push({ fingerprint: 'refute', file: 'src/a.js', line: 1, severity: 'minor', title: 'Réfuté', verdict: 'refuted', source: 'ia', raison: 'non', repris: false, rule: regle.uid });
    app.db.prepare('UPDATE review_version SET findings_check_detail = ? WHERE id = ?').run(JSON.stringify(d), v.id);
    assert.deepEqual((await regles())[0].measure, { reviews: 2, findings: 2, dismissed: 2 });
  });
});

describe('l’essai à blanc', () => {
  const essayer = async (corps) => {
    const r = await app.api('POST', '/api/rules/trial', corps);
    assert.equal(r.status, 200, r.text);
    await calme();
    return (await app.api('GET', `/api/rules/trial${corps.rule_id ? `?rule=${corps.rule_id}` : ''}`)).body;
  };
  const trace = () => JSON.stringify(['review', 'review_version', 'finding', 'mr', 'review_rule'].map((x) => app.db.prepare(`SELECT * FROM ${x} ORDER BY id`).all()));

  test('sur une merge request MERGÉE, branche supprimée et SHA inconnus : son diff est relu, rien n’est écrit', async () => {
    faux.oublier();
    faux.repondreEssai(['major | db/001.sql | 1 | Table supprimée sans retour arrière', 'minor | db/001.sql | 40 | Ligne inventée']);
    const avant = trace();
    const d = await essayer({ mr_id: mr.mergee, content: 'Une migration est réversible.', path_match: '**/*.sql' });
    assert.equal(d.job.status, 'done', d.job.message);
    assert.deepEqual(d.trial.result.fires, { branch: false, path: true });
    assert.deepEqual(d.trial.result.findings.map((f) => [f.title, !!f.wrong]), [['Table supprimée sans retour arrière', false], ['Ligne inventée', true]]);
    assert.equal(d.trial.mr.merged, true);
    assert.equal(trace(), avant, 'ni review, ni constat, ni merge request, ni règle modifiés');
    const appels = faux.appels();
    assert.deepEqual(appels.map((a) => a.genre), ['essai'], 'un seul appel');
    assert.ok(appels[0].prompt.includes('Une migration est réversible.'));
  });

  test('le contrôle d’intégrité, un bloc absent, une règle vide : un échec lisible, jamais « aucun constat »', async () => {
    for (const mode of ['sans-balise', 'tronque', 'mauvais-nonce', 'code-1', 'derive']) {
      faux.jouer(`essai=${mode}`);
      const d = await essayer({ rule_id: regle.id, mr_id: mr.ouverte, content: 'x' });
      assert.equal(d.job.status, 'error', mode);
      assert.equal(d.trial.result, null, mode);
    }
    faux.jouer('bien');
    assert.notEqual((await app.api('POST', '/api/rules/trial', { mr_id: mr.ouverte, content: '  ' })).status, 200);
    assert.notEqual((await app.api('POST', '/api/rules/trial', { mr_id: 99999, content: 'x' })).status, 200);
  });
});

describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let browser; let page; const erreurs = [];
  before(async () => {
    browser = await lancerNavigateur();
    page = await browser.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.addInitScript(() => localStorage.setItem('aidevtools_lang', 'fr'));
    await page.goto(app.base);
  });
  after(async () => { if (browser) await browser.close(); });

  test('la carte dit ce que la règle a donné ; le texte en cours d’édition s’essaie sur une merge request mergée', async () => {
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator('#tab-admin .subnav [data-sub="rules"]').click();
    const carte = page.locator(`#ruleList .repo-row[data-rule="${regle.id}"]`);
    await carte.waitFor();
    assert.match(await carte.locator('[data-rule-measure]').innerText(), /envoyée à 2 reviews · 2 constats rattachés · dont 2 écartés/);
    faux.repondreEssai(['major | db/001.sql | 1 | Trouvé par l’essai']);
    await carte.locator('[data-f="content"]').fill('Texte pas encore enregistré.');
    await carte.locator('[data-rtry]').click();
    await page.waitForSelector('#ruleTrialModal:not([hidden])');
    assert.equal(await page.locator('#ruleTrialRule').innerText(), 'Texte pas encore enregistré.');
    await page.locator('#ruleTrialMrBox .cb-search').fill('Mergée');
    await page.locator('#ruleTrialMrBox .combo-opt[data-v]').first().click();
    await page.locator('#ruleTrialGo').click();
    await page.waitForFunction(() => /Trouvé par l’essai/.test(document.querySelector('#ruleTrialResult').textContent), null, { timeout: 60000 });
    const texte = await page.locator('#ruleTrialResult').innerText();
    assert.match(texte, /1 constat/);
    assert.match(texte, /ne s’appliquerait pas à cette merge request/, 'src/** ne touche pas db/001.sql');
    assert.equal((await regles())[0].content, 'Vérifie les valeurs nulles.', 'essayer n’enregistre pas');
    await page.locator('#ruleTrialClose').click();
  });

  test('une règle pas encore ajoutée s’essaie depuis le formulaire', async () => {
    await page.locator('#ruleTry').click();
    assert.equal(await page.locator('#ruleTrialModal').isHidden(), true, 'sans texte, rien à essayer');
    await page.locator('#ruleForm [name="content"]').fill('Règle en projet.');
    await page.locator('#ruleTry').click();
    await page.waitForSelector('#ruleTrialModal:not([hidden])');
    assert.equal(await page.locator('#ruleTrialRule').innerText(), 'Règle en projet.');
    await page.locator('#ruleTrialClose').click();
    assert.equal((await regles()).length, 1);
  });

  test('le rapport nomme la règle sous le constat', async () => {
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('[data-seg="reviewed"]').click();
    await page.locator(`#reportList .card[data-id="${mr.ouverte}"] .title`).click();
    await page.waitForSelector('#findingsList .f-regle', { state: 'attached' });
    assert.match(await page.locator('#findingsList .f-regle').first().textContent(), /Règle : valeurs nulles/);
    assert.deepEqual(erreurs, []);
  });
});
