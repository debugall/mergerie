'use strict';
/* L'ÉPREUVE DU VÉRIFICATEUR, de bout en bout, sur un vrai dépôt et un vrai vérificateur qui écrit du TAP :
 *   - éligibilité : désactivée, pas de vérification verte, tests anonymes, puis possible ;
 *   - le déroulé : le faux agent propose une cassure par ligne qu'il sait casser, le témoin passe, chaque cassure
 *     est jouée dans un worktree jetable, deux sont vues par un test nommé, une ne l'est pas → « 2 sur 3 » ;
 *   - le clone n'a pas bougé, le worktree est parti ;
 *   - la décision porte une information `probe`, son verdict ne change pas ;
 *   - écarter une ligne non détectée (raison obligatoire) change le chiffre, l'annuler le rétablit ;
 *   - ce qu'un vrai agent fait mal : bloc tronqué, code 1, écriture dans le dépôt lu, proposition sur un test ;
 *   - un témoin rouge rend l'épreuve « non concluante » sans jouer de cassure ;
 *   - un arrêt pendant le déroulé remet tout en place ;
 *   - sous politique, `epreuve: false` l'interdit. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, poserIdentiteGit, attendreServeur } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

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

/* Le « framework de test » du dépôt : deux tests nommés sur `prix`, aucun sur `remise`. `ROUGE` (fichier marqueur)
   rend le témoin rouge ; `LENT` fait durer chaque run. */
const TAP = (marqueurs) => `
const fs = require('fs');
const path = require('path');
if (fs.existsSync(${JSON.stringify(path.join(marqueurs, 'LENT'))})) { const f = Date.now() + 1500; while (Date.now() < f) {} }
/* LIEN : le code du dépôt remplace le fichier cassé par un lien symbolique vers un fichier hors du dépôt (chemin
   dans le marqueur) — ce que la remise ne doit jamais suivre. Le témoin, lui, relève le contenu d'origine. */
const lien = ${JSON.stringify(path.join(marqueurs, 'LIEN'))};
if (fs.existsSync(lien)) {
  const ref = ${JSON.stringify(path.join(marqueurs, 'ref.txt'))};
  const f = path.resolve('src/prix.js');
  const cur = fs.readFileSync(f, 'utf8');
  if (!fs.existsSync(ref)) fs.writeFileSync(ref, cur);
  else if (cur !== fs.readFileSync(ref, 'utf8')) { fs.unlinkSync(f); fs.symlinkSync(fs.readFileSync(lien, 'utf8'), f); }
}
/* RACINE : pendant une cassure, le code du dépôt range le worktree ailleurs et pose à sa place un lien vers un dossier
   hors du dépôt (chemin dans le marqueur) qui porte son propre src/prix.js. */
const racine = ${JSON.stringify(path.join(marqueurs, 'RACINE'))};
if (fs.existsSync(racine)) {
  const ref = ${JSON.stringify(path.join(marqueurs, 'ref.txt'))};
  const cur = fs.readFileSync(path.resolve('src/prix.js'), 'utf8');
  if (!fs.existsSync(ref)) fs.writeFileSync(ref, cur);
  else if (cur !== fs.readFileSync(ref, 'utf8')) {
    const ici = process.cwd();
    fs.renameSync(ici, ici + '.range');
    fs.symlinkSync(fs.readFileSync(racine, 'utf8'), ici);
  }
}
/* FICHIER : comme \`node --test\`, un fichier de test qui ne se charge plus est rapporté comme UN test rouge au nom du
   fichier — aucun test nommé n'a tourné. */
let m;
try { m = require(path.resolve('src/prix.js')); } catch (e) {
  m = {};
  if (fs.existsSync(${JSON.stringify(path.join(marqueurs, 'FICHIER'))})) {
    console.log('TAP version 13'); console.log('1..1'); console.log('not ok 1 - test/prix.test.js'); process.exit(1);
  }
}
const rouge = fs.existsSync(${JSON.stringify(path.join(marqueurs, 'ROUGE'))});
const cas = [
  ['prix de 10 vaut 9', () => m.prix(10) === 9],
  ['prix de 1 vaut 10', () => m.prix(1) === 10],
  ['environnement prêt', () => !rouge],
];
console.log('TAP version 13');
console.log('1..' + cas.length);
let ko = 0;
cas.forEach(([nom, f], i) => { let ok = false; try { ok = f(); } catch {} if (!ok) ko++; console.log((ok ? 'ok ' : 'not ok ') + (i + 1) + ' - ' + nom); });
process.exit(ko ? 1 : 0);
`;

describe('Épreuve du vérificateur — de bout en bout', () => {
  let pol; let app; let politique; let faux;
  let distant; let repoId; let mrId; let bin; let marqueurs; let clones;
  let tapVerifier;

  const probeApi = () => app.api('GET', `/api/mrs/${mrId}/probe`);
  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 90000);
  async function verifier(verifierId) {
    const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: verifierId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.id || (r.body.verification && r.body.verification.id);
    let v = null;
    await attendreServeur(async () => {
      v = (await app.api('GET', `/api/verifications/${id}`)).body;
      return v && (v.status === 'done' || v.status === 'error');
    }, 'la vérification se termine', 90000);
    await calme();
    return v;
  }
  async function eprouver(body = {}) {
    const r = await app.api('POST', `/api/mrs/${mrId}/probe`, body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.probe.id;
    let v = null;
    await attendreServeur(async () => {
      v = (await app.api('GET', `/api/probes/${id}`)).body;
      return v && !['queued', 'running'].includes(v.probe.status);
    }, 'l’épreuve se termine', 120000);
    await calme();
    return v;
  }
  const cloneDir = () => fs.readdirSync(clones).map((d) => path.join(clones, d)).find((d) => fs.existsSync(path.join(d, '.git')));
  const etatClone = () => { const d = cloneDir(); return { head: git(d, 'rev-parse', 'HEAD'), status: git(d, 'status', '--porcelain'), wt: git(d, 'worktree', 'list').split('\n').length }; };

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    /* eslint-enable global-require */
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-bin-'));
    marqueurs = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-marq-'));
    fs.writeFileSync(path.join(bin, 'tap.js'), TAP(marqueurs));

    distant = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-remote-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'README.md'), '# app\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    git(distant, 'checkout', '-q', '-b', 'feature/prix');
    fs.mkdirSync(path.join(distant, 'src'));
    fs.mkdirSync(path.join(distant, 'test'));
    fs.writeFileSync(path.join(distant, 'src', 'prix.js'), PRIX);
    fs.writeFileSync(path.join(distant, 'test', 'prix.test.js'), "require('../src/prix');\n");
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'prix');
    const head = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');

    clones = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-clones-'));
    faux = creerFauxAgent(fs.mkdtempSync(path.join(os.tmpdir(), 'ep-agent-')));
    process.env.COPILOT_DRY_RUN = '0';
    await app.configure({ clone_path: clones, agent_bin: faux.bin });
    faux.jouer('bien');
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: distant })).body.id;
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/app', http_url_to_repo: distant }];
    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Prix dégressifs', state: 'opened', source_branch: 'feature/prix', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/7', sha: head, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    await calme();
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 7).id;
  });

  after(async () => {
    pol.retirer();
    try { politique.relire(); } catch { /* déjà relue */ }
    try { await calme(); } catch { /* on coupe quand même */ }
    process.env.COPILOT_DRY_RUN = '1';
    await app.stop();
  });

  test('éligibilité : désactivée, puis pas de vérification verte, puis tests anonymes', async () => {
    let r = await probeApi();
    assert.equal(r.body.ok, false);
    assert.equal(r.body.raison, 'desactivee');
    const refus = await app.api('POST', `/api/mrs/${mrId}/probe`, {});
    assert.equal(refus.status, 409);
    assert.equal(refus.body.code, 'desactivee');

    await app.api('PUT', '/api/config', { probe_enabled: '1', probe_max: 4 });
    assert.equal((await app.api('GET', '/api/config')).body.probe_enabled, '1');
    r = await probeApi();
    assert.equal(r.body.raison, 'aucun-verificateur');

    // Un vérificateur qui ne nomme pas ses tests : vert, mais l'épreuve ne saurait pas qui a vu quoi.
    const anonyme = (await app.api('POST', '/api/verifiers', {
      name: 'anonyme', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: false, repos: [{ repo_id: repoId, mode: 'worktree' }],
    })).body;
    r = await probeApi();
    assert.equal(r.body.raison, 'pas-verte');
    const v = await verifier(anonyme.id);
    assert.equal(v.verdict, 'verified_pass');
    r = await probeApi();
    assert.equal(r.body.raison, 'tests-anonymes');
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.probe.ok, false);
    assert.equal((await app.api('DELETE', `/api/verifiers/${anonyme.id}`)).status, 200);
  });

  test('le déroulé : 2 cassures sur 3 vues par un test nommé, le clone intact, le worktree parti', async () => {
    tapVerifier = (await app.api('POST', '/api/verifiers', {
      name: 'tap', kind: 'commands', commands: [`node ${path.join(bin, 'tap.js')}`], timeout_s: 60, run_base: false,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    })).body;
    const v = await verifier(tapVerifier.id);
    assert.equal(v.verdict, 'verified_pass', JSON.stringify(v.head_run || v));
    const el = await probeApi();
    assert.equal(el.body.ok, true, JSON.stringify(el.body));
    assert.equal(el.body.verifiers.find((x) => x.id === tapVerifier.id).raison, null);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.probe.ok, true);
    const avantDecision = (await app.api('GET', `/api/mrs/${mrId}`)).body.decision;
    const avant = etatClone();

    const p = await eprouver({ verifier_id: tapVerifier.id });
    assert.equal(p.probe.status, 'done', JSON.stringify(p.probe));
    assert.equal(p.total, 3);
    assert.equal(p.detected, 2);
    const parLigne = Object.fromEntries(p.items.map((i) => [i.line, i]));
    assert.equal(parLigne[2].outcome, 'detected');
    assert.deepEqual(parLigne[2].failed_tests, ['prix de 10 vaut 9']);
    assert.equal(parLigne[3].outcome, 'detected');
    assert.equal(parLigne[6].outcome, 'undetected');
    assert.equal(parLigne[6].file, 'src/prix.js');
    assert.equal(p.probe.control.status, 'pass');

    // Le clone : même HEAD, même état, plus de worktree que le principal.
    assert.deepEqual(etatClone(), avant);
    assert.ok(!fs.existsSync(path.join(cloneDir(), 'src', 'prix.js')) || fs.readFileSync(path.join(cloneDir(), 'src', 'prix.js'), 'utf8') === PRIX);
    // L'agent a lu dans un worktree de revue, en lecture : son prompt citait les lignes candidates, pas le test.
    const appel = faux.appels().filter((a) => a.genre === 'epreuve').pop();
    assert.ok(appel, 'le faux agent a été appelé pour l’épreuve');
    assert.match(appel.prompt, /- CAND src\/prix\.js:2 :: {3}if \(q >= 10\) return 9;/);
    assert.doesNotMatch(appel.prompt, /- CAND test\//);

    // La décision : une information `probe`, et le même verdict qu'avant.
    const apres = (await app.api('GET', `/api/mrs/${mrId}`)).body.decision;
    assert.equal(apres.verdict, avantDecision.verdict);
    const info = apres.info.find((x) => x.code === 'probe');
    assert.deepEqual({ detected: info.detected, total: info.total, verifier: info.verifier }, { detected: 2, total: 3, verifier: 'tap' });
    for (const l of ['blockers', 'unknowns', 'todo']) assert.ok(!(apres[l] || []).some((x) => x.code === 'probe'), l);
    // Le détail de la MR donne la dernière épreuve.
    assert.equal((await probeApi()).body.last.detected, 2);
  });

  test('un vérificateur partagé : 400 vérifications plus récentes d’autres MR n’éteignent pas le bouton', async () => {
    const db = require('../src/db'); // eslint-disable-line global-require
    const autre = JSON.stringify([{ repo_id: repoId, mr_id: mrId + 1000, head_sha: 'f'.repeat(40) }]);
    const ins = db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, created_at)
      VALUES (?, 'tap', 'done', 'verified_pass', ?, ?)`);
    const ids = [];
    for (let i = 0; i < 400; i += 1) ids.push(ins.run(tapVerifier.id, autre, new Date().toISOString()).lastInsertRowid);
    try {
      const r = await probeApi();
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_verification_verifier'").get());
    } finally {
      db.prepare(`DELETE FROM verification WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
    }
  });

  test('écarter une ligne non détectée : raison obligatoire, le chiffre change, l’annulation le rétablit', async () => {
    const dernier = (await probeApi()).body.last;
    const p = (await app.api('GET', `/api/probes/${dernier.id}`)).body;
    const nd = p.items.find((i) => i.outcome === 'undetected');
    const sans = await app.api('POST', `/api/probes/items/${nd.id}/dismiss`, { reason: '  ' });
    assert.equal(sans.status, 400);
    assert.equal(sans.body.code, 'reason-required');
    const det = p.items.find((i) => i.outcome === 'detected');
    assert.equal((await app.api('POST', `/api/probes/items/${det.id}/dismiss`, { reason: 'x' })).status, 409);

    const ok = await app.api('POST', `/api/probes/items/${nd.id}/dismiss`, { reason: 'code promo retiré en janvier' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    let v = (await app.api('GET', `/api/probes/${dernier.id}`)).body;
    assert.deepEqual([v.detected, v.total], [2, 2]);
    assert.equal(v.items.find((i) => i.id === nd.id).dismissal.reason, 'code promo retiré en janvier');
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.decision.info.find((x) => x.code === 'probe').total, 2);

    const del = await app.api('DELETE', `/api/probes/dismissals/${ok.body.id}`);
    assert.equal(del.status, 200);
    v = (await app.api('GET', `/api/probes/${dernier.id}`)).body;
    assert.deepEqual([v.detected, v.total], [2, 3]);
    assert.equal((await app.api('DELETE', `/api/probes/dismissals/${ok.body.id}`)).status, 404);
  });

  test('une ligne écartée n’est plus proposée à l’épreuve suivante', async () => {
    const dernier = (await probeApi()).body.last;
    const nd = (await app.api('GET', `/api/probes/${dernier.id}`)).body.items.find((i) => i.outcome === 'undetected');
    const ec = (await app.api('POST', `/api/probes/items/${nd.id}/dismiss`, { reason: 'sans objet' })).body;
    faux.oublier();
    const p = await eprouver({ verifier_id: tapVerifier.id });
    assert.equal(p.probe.status, 'done');
    assert.ok(!p.items.some((i) => i.line === 6), 'la ligne écartée n’est plus jouée');
    assert.deepEqual([p.detected, p.total], [2, 2]);
    const appel = faux.appels().filter((a) => a.genre === 'epreuve').pop();
    assert.doesNotMatch(appel.prompt, /- CAND src\/prix\.js:6 /);
    await app.api('DELETE', `/api/probes/dismissals/${ec.id}`);
  });

  test('ce qu’un vrai agent fait mal : tronqué, code 1, écriture dans le dépôt lu, proposition sur un test', async () => {
    const avant = etatClone();
    faux.jouer('epreuve=tronque');
    let p = await eprouver({ verifier_id: tapVerifier.id });
    assert.equal(p.probe.status, 'error');
    assert.equal(p.probe.error, 'agent-vide');
    assert.equal(p.items.length, 0);

    faux.jouer('epreuve=code-1');
    p = await eprouver({ verifier_id: tapVerifier.id });
    assert.equal(p.probe.status, 'error');
    assert.equal(p.probe.error, 'agent-echec');

    faux.jouer('epreuve=derive');
    p = await eprouver({ verifier_id: tapVerifier.id });
    assert.equal(p.probe.status, 'error');
    assert.equal(p.probe.error, 'agent-derive');
    assert.equal(p.items.length, 0, 'rien n’est joué après une dérive');

    faux.jouer('epreuve=hors-diff');
    p = await eprouver({ verifier_id: tapVerifier.id });
    assert.equal(p.probe.status, 'done');
    const refusee = p.items.find((i) => i.outcome === 'refused');
    assert.equal(refusee.reason, 'fichier-test');
    assert.equal(refusee.file, 'test/prix.test.js');
    assert.deepEqual([p.detected, p.total], [2, 3], 'une refusée ne compte pas');
    faux.jouer('bien');
    assert.deepEqual(etatClone(), avant);
  });

  test('un témoin rouge : « non concluante », aucune cassure jouée', async () => {
    fs.writeFileSync(path.join(marqueurs, 'ROUGE'), '');
    try {
      const p = await eprouver({ verifier_id: tapVerifier.id });
      assert.equal(p.probe.status, 'inconclusive');
      assert.equal(p.probe.control.status, 'fail');
      assert.ok(p.items.length > 0 && p.items.every((i) => i.outcome === 'skipped'), JSON.stringify(p.items.map((i) => i.outcome)));
      assert.equal(p.total, 0);
      // Le résumé de la décision garde la dernière épreuve TERMINÉE (`done`), pas celle-ci.
      assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.decision.info.find((x) => x.code === 'probe').total, 3);
    } finally { fs.rmSync(path.join(marqueurs, 'ROUGE'), { force: true }); }
  });

  test('une cassure qui ne compile pas n’est jamais « détectée » : le rouge au nom du fichier est inconnu du témoin', async () => {
    fs.writeFileSync(path.join(marqueurs, 'FICHIER'), '');
    faux.jouer('epreuve=syntaxe');
    try {
      const p = await eprouver({ verifier_id: tapVerifier.id });
      assert.equal(p.probe.status, 'done', JSON.stringify(p.probe));
      // Chaque ligne candidate reçoit sa cassure ; au-delà du plafond, refusées (`plafond`) — les jouées sont toutes invalides.
      const jouees = p.items.filter((i) => i.outcome !== 'refused');
      assert.ok(jouees.length > 0, JSON.stringify(p.items));
      for (const it of jouees) {
        assert.equal(it.outcome, 'invalid', JSON.stringify(it));
        assert.equal(it.reason, 'unknown-test');
        assert.deepEqual(it.failed_tests, []);
      }
      assert.deepEqual([p.detected, p.total], [0, 0]);
    } finally {
      faux.jouer('bien');
      fs.rmSync(path.join(marqueurs, 'FICHIER'), { force: true });
    }
  });

  test('un arrêt pendant le déroulé : arrêtée (ou déjà finie), le clone et le worktree remis', async () => {
    const avant = etatClone();
    fs.writeFileSync(path.join(marqueurs, 'LENT'), '');
    try {
      const r = await app.api('POST', `/api/mrs/${mrId}/probe`, { verifier_id: tapVerifier.id });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const id = r.body.probe.id;
      await attendreServeur(async () => {
        const v = (await app.api('GET', `/api/probes/${id}`)).body;
        return v.probe.control || !['queued', 'running'].includes(v.probe.status);
      }, 'le témoin a tourné', 90000);
      const stop = await app.api('POST', `/api/jobs/${r.body.job_id}/stop`);
      assert.ok([200, 409].includes(stop.status), String(stop.status));
      let v = null;
      await attendreServeur(async () => {
        v = (await app.api('GET', `/api/probes/${id}`)).body;
        return !['queued', 'running'].includes(v.probe.status);
      }, 'l’épreuve s’arrête', 90000);
      await calme();
      assert.ok(['stopped', 'done'].includes(v.probe.status), v.probe.status);
      assert.ok(!v.items.some((i) => i.outcome === 'pending'));
      assert.deepEqual(etatClone(), avant);
    } finally { fs.rmSync(path.join(marqueurs, 'LENT'), { force: true }); }
  });

  test('un lien symbolique posé par les commandes pendant une cassure n’est jamais suivi par la remise', async () => {
    const avant = etatClone();
    const victime = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ep-victime-')), 'bashrc');
    fs.writeFileSync(victime, 'export PS1=intact\n');
    fs.writeFileSync(path.join(marqueurs, 'LIEN'), victime);
    try {
      const p = await eprouver({ verifier_id: tapVerifier.id });
      assert.equal(p.probe.status, 'error');
      assert.equal(p.probe.error, 'restore');
      assert.equal(fs.readFileSync(victime, 'utf8'), 'export PS1=intact\n', 'le fichier visé par le lien est intact');
      assert.ok(!p.items.some((i) => i.outcome === 'pending'));
      assert.deepEqual(etatClone(), avant);
    } finally {
      fs.rmSync(path.join(marqueurs, 'LIEN'), { force: true });
      fs.rmSync(path.join(marqueurs, 'ref.txt'), { force: true });
    }
  });

  test('un worktree remplacé par un lien pendant une cassure : la remise n’écrit rien au bout du lien', async () => {
    const victime = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-victime-dir-'));
    fs.mkdirSync(path.join(victime, 'src'));
    fs.writeFileSync(path.join(victime, 'src', 'prix.js'), 'fichier du poste\n');
    fs.writeFileSync(path.join(marqueurs, 'RACINE'), victime);
    try {
      const p = await eprouver({ verifier_id: tapVerifier.id });
      assert.equal(p.probe.status, 'error');
      assert.equal(fs.readFileSync(path.join(victime, 'src', 'prix.js'), 'utf8'), 'fichier du poste\n', 'rien n’est écrit au bout du lien');
      assert.ok(!p.items.some((i) => i.outcome === 'pending'));
    } finally {
      fs.rmSync(path.join(marqueurs, 'RACINE'), { force: true });
      fs.rmSync(path.join(marqueurs, 'ref.txt'), { force: true });
      // Le worktree rangé par le « code du dépôt » : retiré, et le clone oublie son enregistrement.
      // eslint-disable-next-line global-require
      const WORKTREES_DIR = path.join(require('../src/core/paths').DATA_DIR, 'worktrees');
      for (const d of fs.readdirSync(WORKTREES_DIR)) if (d.endsWith('.range')) fs.rmSync(path.join(WORKTREES_DIR, d), { recursive: true, force: true });
      git(cloneDir(), 'worktree', 'prune');
    }
  });

  test('sous politique, `epreuve: false` l’interdit, quel que soit le réglage du poste', async () => {
    pol.poser({ verificateurs: { epreuve: false } });
    politique.relire();
    try {
      const r = await probeApi();
      assert.equal(r.body.ok, false);
      assert.equal(r.body.raison, 'desactivee');
      const refus = await app.api('POST', `/api/mrs/${mrId}/probe`, { verifier_id: tapVerifier.id });
      assert.equal(refus.status, 409);
      assert.equal((await app.api('GET', `/api/config`)).body.probe_enabled, '0');
    } finally { pol.retirer(); politique.relire(); }
    assert.equal((await probeApi()).body.ok, true);
  });

  test('`epreuve_en_place: false` ne coupe pas l’épreuve en mode worktree', async () => {
    pol.poser({ verificateurs: { epreuve_en_place: false } });
    politique.relire();
    try {
      assert.equal((await probeApi()).body.ok, true);
      assert.equal((await app.api('GET', `/api/config`)).body.probe_in_place_enabled, '0');
    } finally { pol.retirer(); politique.relire(); }
  });
});
