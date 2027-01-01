'use strict';
/* LES NŒUDS DIAGNOSTIC ET TESTS, DE BOUT EN BOUT (lot 2) — et l'adaptation de la chaîne de validation qui les
   rend utilisables hors d'elle (`chaine-diagnostic.js`, `chaine-scenario.js`).
   Sur de vrais dépôts : l'application (la session y code) et un dépôt de tests séparé, suivi par le faux GitLab,
   avec les clones locaux de l'utilisateur. L'agent est le dry-run : il diagnostique la cause que l'échec rapporté
   lui souffle (`DRYRUN_CAUSE=…`, « branche » par défaut : il corrige), et écrit les tests que l'« attendu »
   demande (`DRYRUN_TESTS=…`, `DRYRUN_ROUGE=…`, `DRYRUN_COUVERT`).
   Identifiants : A-DIAG, A-TST, A-CHA, U-CHA, U-NOE-27 à 37 du catalogue de `pipeline/pipeline.md`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, waitForJobs, attendreServeur, poserIdentiteGit } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

describe('Pipelines — Diagnostic et Tests de bout en bout', () => {
  let app; let appR; let testsR; let repoId; let testsId; let sansCloneId; let cloneApp; let cloneTests; let bin; let seq = 0;

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    await app.configure({ review_explain: '0' });
    appR = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'dt-app-')));
    testsR = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'dt-tests-')));
    fs.mkdirSync(path.join(testsR.work, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(testsR.work, 'tests/existant.test.sh'), '#!/bin/sh\nexit 0\n');
    fs.mkdirSync(path.join(testsR.work, '.claude/skills/diag-verif'), { recursive: true });
    fs.writeFileSync(path.join(testsR.work, '.claude/skills/diag-verif/SKILL.md'),
      '---\nname: diag-verif\ndescription: Diagnostiquer un scénario rouge\n---\nMÉTHODE MAISON : relancer le scénario seul, puis lire ses captures.\n');
    g(testsR.work, 'add', '-A'); g(testsR.work, 'commit', '-qm', 'tests'); g(testsR.work, 'push', '-q', 'origin', 'main');
    app.state.mrs['grp/dt-app'] = []; app.state.mrs['grp/dt-tests'] = [];
    repoId = (await app.api('POST', '/api/repos', { url: appR.url, project: 'grp/dt-app' })).body.id;
    testsId = (await app.api('POST', '/api/repos', { url: testsR.url, project: 'grp/dt-tests' })).body.id;
    const sans = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'dt-sans-')));
    sansCloneId = (await app.api('POST', '/api/repos', { url: sans.url, project: 'grp/dt-sans-clone' })).body.id;
    // Les clones LOCAUX de l'utilisateur : l'application (lue en position) et le dépôt de tests (couvert en place).
    const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-racine-'));
    cloneApp = path.join(racine, 'app'); cloneTests = path.join(racine, 'tests');
    execFileSync('git', ['clone', '-q', appR.url, cloneApp], { stdio: 'pipe' });
    execFileSync('git', ['clone', '-q', testsR.url, cloneTests], { stdio: 'pipe' });
    poserIdentiteGit(cloneTests);
    assert.equal((await app.api('POST', '/api/local-roots', { path: racine })).status, 200);
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-bin-'));
    /* Un vérificateur : côté « head » quand le commit de la session est là (il porte PROJ_TASK_DRYRUN.md) ;
       `failhead-<nom>` le fait échouer N fois de ce côté, en soufflant la cause de `cause-<nom>` ; il joue
       `tests/` et rougit sur un fichier `ROUGE-…`. */
    const script = (nom, marqueur) => {
      const p = path.join(bin, `${nom}.sh`);
      fs.writeFileSync(p, `#!/bin/sh
if [ -f '${marqueur}' ]; then cote=head; else cote=base; fi
liste=$(ls tests 2>/dev/null | tr '\\n' ' ')
echo "$cote | $liste" >> '${bin}/trace-${nom}'
if [ "$cote" = head ]; then f='${bin}/failhead-${nom}'; n=$(cat "$f" 2>/dev/null || echo 0)
  if [ "$n" -gt 0 ]; then echo $((n-1)) > "$f"; cat '${bin}/cause-${nom}' 2>/dev/null; echo 'échec voulu'; exit 1; fi; fi
if echo "$liste" | grep -q ROUGE; then echo "test rouge : $liste"; exit 1; fi
exit 0
`, { mode: 0o755 });
      return p;
    };
    const creerV = async (nom, marqueur, repos, extra = {}) => {
      const r = await app.api('POST', '/api/verifiers', { name: nom, kind: 'commands', commands: [script(nom, marqueur)], timeout_s: 180, run_base: 0, repos, ...extra });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.id;
    };
    // Celui de l'application : dans son worktree. Celui des tests : en place dans le clone local du dépôt de tests.
    await creerV('pl-unit', 'PROJ_TASK_DRYRUN.md', [{ repo_id: repoId, mode: 'worktree' }]);
    await creerV('pl-e2e', `${cloneApp}/PROJ_TASK_DRYRUN.md`, [{ repo_id: testsId, mode: 'in_place', workdir: cloneTests, checkout_allowed: true }]);
    const vSans = await creerV('pl-sans-clone', 'PROJ_TASK_DRYRUN.md', [{ repo_id: repoId, mode: 'worktree' }]);
    assert.equal((await app.api('PUT', `/api/verifiers/${vSans}`, { test_repo: 'gitlab/grp/dt-sans-clone' })).status, 200);
    await app.api('PUT', '/api/config', { test_repo: 'gitlab/grp/dt-tests' });
  });
  after(async () => { if (app) await app.stop(); });

  const trace = (nom) => { try { return fs.readFileSync(path.join(bin, `trace-${nom}`), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  const cotes = (nom) => trace(nom).map((l) => l.split(' | ')[0]);
  const vider = () => { for (const f of fs.readdirSync(bin)) if (/^(trace|failhead|cause)-/.test(f)) fs.unlinkSync(path.join(bin, f)); };
  const echouer = (nom, n, cause) => { fs.writeFileSync(path.join(bin, `failhead-${nom}`), String(n)); if (cause) fs.writeFileSync(path.join(bin, `cause-${nom}`), `DRYRUN_CAUSE=${cause}\n`); };
  const surMain = (clone) => [g(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), g(clone, 'status', '--porcelain')];
  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: extra.lig || 0, params, ...extra });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  const branche = () => { seq += 1; return `ai/dt-${seq}`; };
  const entrees = (head) => ({ depots: [{ repo_id: repoId, base: 'main', head }] });
  async function creer(noeuds, fleches) {
    seq += 1;
    const definition = { format: 1, formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }], noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches };
    const r = await app.api('POST', '/api/pipelines', { name: `Diag-Tests ${seq}`, definition });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function repos(id, ms = 240000) {
    let v;
    await attendreServeur(async () => { v = await lire(id); return v.etat !== 'en_cours'; }, 'le lancement s’arrête ou se termine', ms);
    return v;
  }
  const lancer = async (p, e) => { const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: e }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
  const de = (v, cle) => v.passages.filter((p) => p.cle === cle);
  const session = (run) => app.db.prepare('SELECT * FROM task WHERE pipeline_run_id = ?').get(run);
  const passes = (taskId, motif) => app.db.prepare('SELECT prompt FROM agent_pass WHERE task_id = ? ORDER BY id').all(taskId).map((p) => p.prompt || '').filter((p) => !motif || motif.test(p));
  const DIAG = /<<<DIAGNOSTIC /;

  /* Codage → Vérification [nom] ; branche cassée → Diagnostic ; corrigé ↺ ×max → Vérification. */
  const avecDiagnostic = (verificateur, max, paramsDiag = { methode: 'integree' }) => creer([
    n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute /health', push: true }),
    n('verif', 'verification', 2, { verificateurs: [verificateur], cotes: 'base_puis_branche', essais: 2 }),
    n('diag', 'diagnostic', 3, paramsDiag, { lig: 1 }),
  ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'verif'], ['verif', 'branche_cassee', 'diag'], ['diag', 'corrige', 'verif', { max }]));

  test('A-DIAG-01 A-DIAG-04 Vérification rouge → Diagnostic `corrigé` ↺ → Vérification verte : la session a commité et poussé ; le dépôt de tests est un projet lié en lecture seule', async () => {
    vider();
    echouer('pl-e2e', 2);   // la branche casse deux fois : `branche cassée`
    const p = await avecDiagnostic('pl-e2e', 2, { methode: 'skill', skill: { name: 'diag-verif', depot: 'gitlab:grp/dt-tests' } });
    const head = branche();
    const run = await lancer(p, entrees(head));
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify(v.a_toi));
    assert.equal(v.outcome, 'vert');
    assert.deepEqual(v.passages.map((x) => `${x.cle}#${x.tour}:${x.issue}`), ['depart#1:fait', 'codage#1:fait', 'verif#1:branche_cassee', 'diag#1:corrige', 'verif#2:vert']);
    // La base, verte au premier tour, n'est pas rejouée ; la branche l'est sur le correctif.
    assert.deepEqual(cotes('pl-e2e'), ['base', 'head', 'head', 'head']);
    const t = session(run);
    const diag = de(v, 'diag')[0];
    assert.equal(diag.sorties.cause, 'branche');
    assert.equal(diag.ref_id, t.id, 'le diagnostic est un suivi dans la session qui a écrit le code');
    // La session a commité et poussé son correctif : le périmètre rendu porte le nouveau commit.
    const avant = de(v, 'codage')[0].sorties.perimetre[0].head_sha;
    const apres = diag.sorties.perimetre[0].head_sha;
    assert.ok(avant && apres && avant !== apres, 'un nouveau commit');
    assert.equal(g(appR.bare, 'rev-parse', head), apres, 'poussé sur la forge');
    // La consigne : l'échec, et la méthode du skill recopiée.
    const consignes = passes(t.id, DIAG);
    assert.equal(consignes.length, 1, 'un tour de diagnostic');
    assert.match(consignes[0], /MÉTHODE MAISON/);
    assert.match(consignes[0], /pl-e2e/);
    // A-DIAG-04
    assert.ok(app.db.prepare('SELECT 1 FROM task_context_repo WHERE task_id = ? AND repo_id = ?').get(t.id, testsId), 'le dépôt de tests est lié en lecture seule à la session');
    assert.deepEqual(surMain(cloneApp), ['main', ''], 'le clone local de l’application est remis');
    // U-CHA-06 : une session de pipeline n'a pas de chaîne câblée — elle n'a pas démarré à la fin de la session.
    assert.equal(t.verify_chain, null);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM verif_chaine WHERE task_id = ?').get(t.id).n, 0);
  });

  test('A-DIAG-02 U-NOE-27 U-NOE-28 U-NOE-30 Diagnostic `environnement`, non relié : « à toi » avec le diagnostic ; redemandé sur les mêmes commits : même issue sans nouvel appel ; session à chaîne câblée refusée', async () => {
    vider();
    echouer('pl-unit', 99, 'environnement');
    const p = await avecDiagnostic('pl-unit', 2);
    const run = await lancer(p, entrees(branche()));
    let v = await repos(run);
    assert.equal(v.etat, 'a_toi');
    const diag = de(v, 'diag')[0];
    assert.equal(diag.issue, 'environnement');
    assert.equal(diag.sorties.cause, 'environnement');
    assert.equal(v.a_toi[0].cle, 'diag');
    assert.equal(v.a_toi[0].code, 'issue');
    assert.ok(v.a_toi[0].raison.length > 10, 'le diagnostic est dit');
    const t = session(run);
    assert.equal(passes(t.id, DIAG).length, 1);
    assert.match(passes(t.id, DIAG)[0], /DRYRUN_CAUSE=environnement/, 'l’échec et son journal sont dans la consigne');
    assert.equal(de(v, 'verif').length, 1, 'rien n’est rejoué : une cause « environnement » ne se corrige pas en reposant la question');
    // U-NOE-28 : rejoué sur les mêmes commits → la même issue, sans appel d'IA.
    const r = await app.api('POST', `/api/pipeline-runs/${run}/nodes/diag/replay`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    v = await repos(run);
    assert.deepEqual(de(v, 'diag').map((x) => x.issue), ['environnement', 'environnement']);
    assert.equal(passes(t.id, DIAG).length, 1, 'aucun nouveau suivi');
    // U-NOE-30 : une chaîne câblée active sur la session → refus au démarrage (une session, un seul pilote).
    app.db.prepare('UPDATE task SET verify_chain = ? WHERE id = ?').run('[1]', t.id);
    const refus = await app.api('POST', `/api/pipeline-runs/${run}/nodes/diag/replay`);
    assert.equal(refus.status, 200);
    v = await repos(run);
    const atoi = v.a_toi.find((x) => x.cle === 'diag');
    assert.equal(atoi.code, 'erreur');
    assert.match(atoi.raison, new RegExp(String(t.id)));
    assert.equal(passes(t.id, DIAG).length, 1);
    app.db.prepare('UPDATE task SET verify_chain = NULL WHERE id = ?').run(t.id);
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    vider();
  });

  test('A-DIAG-03 Diagnostic qui ne corrige jamais, boucle `×2` : épuisée après deux tours', async () => {
    vider();
    echouer('pl-unit', 99);   // la branche reste rouge quoi que la session pousse
    const p = await avecDiagnostic('pl-unit', 2);
    const run = await lancer(p, entrees(branche()));
    const v = await repos(run, 400000);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].code, 'epuisee');
    assert.deepEqual(de(v, 'verif').map((x) => x.issue), ['branche_cassee', 'branche_cassee', 'branche_cassee']);
    assert.deepEqual(de(v, 'diag').map((x) => x.issue), ['corrige', 'corrige', 'corrige']);
    assert.deepEqual({ emprunts: v.fleches.f4.emprunts, max: v.fleches.f4.max }, { emprunts: 2, max: 2 });
    assert.equal(passes(session(run).id, DIAG).length, 3, 'un diagnostic par passage : le plafond est celui de la flèche');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    vider();
  });

  /* Codage → Vérification [pl-unit] → Tests ; écrits → Vérification des tests [pl-e2e] (périmètre + périmètre_tests) ;
     branche cassée ↺ ×2 → Tests ; vert → Merge request (prête) sur périmètre_tests. */
  const avecTests = (attendu, extraTests = {}) => creer([
    n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute /health', push: true, mr: 'ouverte' }),
    n('verif', 'verification', 2, { verificateurs: ['pl-unit'], cotes: 'branche', essais: 1 }),
    n('tests', 'tests', 3, { attendu, ...extraTests }),
    n('verif_tests', 'verification', 4, { verificateurs: ['pl-e2e'], cotes: 'branche', essais: 1 }, { entrees: { perimetre_tests: { de: 'tests', sortie: 'perimetre_tests' } } }),
    n('mr_tests', 'merge_request', 5, { variante: 'prete' }, { entrees: { perimetre: { de: 'tests', sortie: 'perimetre_tests' } } }),
  ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'verif'], ['verif', 'vert', 'tests'], ['tests', 'ecrits', 'verif_tests'],
    ['verif_tests', 'branche_cassee', 'tests', { max: 2 }], ['verif_tests', 'vert', 'mr_tests']));
  const mrTests = (b) => (app.state.mrs['grp/dt-tests'] || []).filter((m) => m.source_branch === b);

  test('A-TST-01 A-TST-06 U-NOE-31 U-NOE-37 Tests `écrits` → Vérification (périmètre + périmètre_tests) verte → MR prête : la MR de tests passe de brouillon à prête ; les clones reviennent où on les a trouvés', async () => {
    vider();
    const p = await avecTests('Un devis renvoie trois échéances. DRYRUN_TESTS=tests');
    const head = branche();
    const run = await lancer(p, entrees(head));
    const v = await repos(run, 400000);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'codage:fait', 'verif:vert', 'tests:ecrits', 'verif_tests:vert', 'mr_tests:fait']);
    const t = session(run);
    const tests = de(v, 'tests')[0];
    // U-NOE-37 : les sorties.
    assert.deepEqual(tests.sorties.perimetre.map((x) => x.repo_id), [repoId]);
    assert.deepEqual(tests.sorties.perimetre_tests.map((x) => [x.repo_id, x.head, !!x.head_sha, !!x.mr_iid]), [[testsId, head, true, true]]);
    assert.ok(tests.sorties.fichiers.some((f) => f.nom === 'grp/dt-tests' && f.ajoutes.length >= 1), JSON.stringify(tests.sorties.fichiers));
    assert.equal(tests.sorties.code_modifie, 0);
    // La consigne a reçu l'« attendu » du nœud, pas celui d'une chaîne câblée.
    assert.ok(passes(t.id, /Un devis renvoie trois échéances/).length >= 1);
    // La branche de tests est poussée, sa MR ouverte en brouillon puis passée prête.
    assert.ok(g(testsR.bare, 'branch', '--list', head).includes(head));
    const mrs = mrTests(head);
    assert.equal(mrs.length, 1);
    assert.equal(/^(Draft|WIP):/i.test(mrs[0].title), false, 'la MR de tests n’est plus un brouillon');
    // La vérification des tests a joué le dépôt de tests sur SA branche : elle voit le test écrit.
    assert.match(trace('pl-e2e').pop(), /^head \| .*\.test\./);
    // A-TST-06
    assert.deepEqual(surMain(cloneTests), ['main', '']);
    assert.deepEqual(surMain(cloneApp), ['main', '']);
  });

  test('A-TST-02 A-TST-03 Tests `couvert` : chemins contrôlés, attend un humain (rejeter avec raison, confirmer), aucune MR de tests', async () => {
    vider();
    const p = await avecTests('DRYRUN_COUVERT');
    const head = branche();
    const run = await lancer(p, entrees(head));
    // La parole de l'agent ne fait pas sortir le nœud : « à toi », couvert à confirmer.
    let v = await repos(run, 400000);
    const attente = () => (v.a_toi || []).find((a) => a.cle === 'tests' && a.code === 'couvert');
    assert.equal(v.etat, 'a_toi', JSON.stringify(v.a_toi));
    assert.ok(attente(), JSON.stringify(v.a_toi));
    assert.deepEqual(attente().actions, ['continuer', 'refuser']);
    const repondre = (corps) => app.api('POST', `/api/pipeline-runs/${run}/nodes/tests/answer`, corps);
    assert.equal((await repondre({ reponse: 'refuser', commentaire: '  ' })).status, 400, 'rejeter sans raison : refusé');
    // Rejeter avec une raison : l'écriture reprend avec elle (l'agent dry-run redit COUVERT, donc on revient ici).
    const t = session(run);
    assert.equal((await repondre({ reponse: 'refuser', commentaire: 'ce test ne passe pas par le calcul des échéances' })).status, 200);
    await attendreServeur(async () => passes(t.id, /ne passe pas par le calcul des échéances/).length > 0, 'la reprise reçoit la raison', 400000);
    await attendreServeur(async () => { v = await lire(run); return v.etat === 'a_toi' && !!attente(); }, 'de nouveau à confirmer', 400000);
    assert.equal((await repondre({ reponse: 'continuer' })).status, 200);
    v = await repos(run, 400000);
    const tests = de(v, 'tests')[0];
    assert.equal(tests.issue, 'couvert', JSON.stringify([tests.raison, v.a_toi]));
    assert.ok(tests.sorties.couvert_par.length > 0, 'les tests existants cités sont rendus');
    assert.equal(mrTests(head).length, 0, 'aucune MR de tests');
    assert.equal(v.etat, 'termine', 'sans flèche, `couvert` finit la branche');
    assert.deepEqual(surMain(cloneTests), ['main', '']);
  });

  test('A-TST-04 U-NOE-35 U-NOE-36 Tests → rouge → Tests (corrige) ↺ → vert : une seule MR brouillon sur les deux tours', async () => {
    vider();
    const p = await avecTests('DRYRUN_TESTS=tests DRYRUN_ROUGE=1');
    const head = branche();
    const run = await lancer(p, entrees(head));
    const v = await repos(run, 600000);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.tour, x.issue, x.raison])]));
    assert.deepEqual(v.passages.map((x) => `${x.cle}#${x.tour}:${x.issue}`),
      ['depart#1:fait', 'codage#1:fait', 'verif#1:vert', 'tests#1:ecrits', 'verif_tests#1:branche_cassee', 'tests#2:ecrits', 'verif_tests#2:vert', 'mr_tests#1:fait']);
    // U-NOE-35 : au second tour, la consigne porte le rouge à corriger.
    const t = session(run);
    assert.ok(passes(t.id).some((x) => /test rouge|ROUGE/.test(x)), 'les tests cassés sont dans la consigne de correction');
    // U-NOE-36 : mêmes dépôts, même branche, même MR.
    const [un, deux] = de(v, 'tests');
    assert.equal(un.sorties.perimetre_tests[0].head, head);
    assert.equal(deux.sorties.perimetre_tests[0].head, head);
    assert.equal(deux.sorties.perimetre_tests[0].mr_iid, un.sorties.perimetre_tests[0].mr_iid);
    assert.notEqual(deux.sorties.perimetre_tests[0].head_sha, un.sorties.perimetre_tests[0].head_sha, 'un nouveau commit de tests');
    assert.equal(mrTests(head).length, 1, 'une seule MR sur les deux tours');
    assert.deepEqual({ emprunts: v.fleches.f5.emprunts, max: v.fleches.f5.max }, { emprunts: 1, max: 2 });
    assert.deepEqual(surMain(cloneTests), ['main', '']);
  });

  test('A-TST-05 U-NOE-34 pas de clone local du dépôt de tests : `échec`, cause dite ; les clones sont où on les a trouvés', async () => {
    vider();
    const p = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true }),
      n('tests', 'tests', 2, { attendu: 'DRYRUN_TESTS=tests', verificateurs: ['pl-sans-clone'] }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'tests']));
    const run = await lancer(p, entrees(branche()));
    const v = await repos(run, 300000);
    const tests = de(v, 'tests')[0];
    assert.equal(tests.issue, 'echec');
    assert.match(tests.raison, /dt-sans-clone/);
    assert.equal(v.etat, 'a_toi');
    assert.deepEqual(surMain(cloneApp), ['main', '']);
    assert.deepEqual(surMain(cloneTests), ['main', '']);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM mr WHERE repo_id = ?').get(sansCloneId).n, 0);
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-CHA-02 une session de pipeline et une session classique en parallèle : chacune pilotée par son mécanisme', async () => {
    vider();
    const p = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'côté pipeline', push: true }),
      n('verif', 'verification', 2, { verificateurs: ['pl-unit'], cotes: 'branche', essais: 1 }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'verif']));
    const vUnit = app.db.prepare("SELECT id FROM verifier WHERE name = 'pl-unit'").get().id;
    const classique = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'côté classique', auto_push: true, verify_chain: [vUnit], targets: [{ repo_id: repoId, branch: branche() }] });
    assert.equal(classique.status, 200, JSON.stringify(classique.body));
    await app.api('POST', `/api/tasks/${classique.body.id}/run`);
    const run = await lancer(p, entrees(branche()));
    const v = await repos(run, 400000);
    assert.equal(v.etat, 'termine', JSON.stringify(v.a_toi));
    await attendreServeur(async () => { const c = (await app.api('GET', `/api/tasks/${classique.body.id}/chaine`)).body; return c && c.status && c.status !== 'running'; }, 'la chaîne câblée s’arrête', 240000);
    await waitForJobs(app.api);
    const chaine = (await app.api('GET', `/api/tasks/${classique.body.id}/chaine`)).body;
    assert.equal(chaine.status, 'passed', 'la chaîne câblée de la session classique a fait son travail');
    // Aucune interférence : la session classique n'appartient à aucun lancement, celle du pipeline n'a pas de chaîne.
    assert.equal(app.db.prepare('SELECT pipeline_run_id FROM task WHERE id = ?').get(classique.body.id).pipeline_run_id, null);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM verification WHERE chaine_id IS NOT NULL AND pipeline_run_id IS NOT NULL').get().n, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM verif_chaine WHERE task_id = ?').get(session(run).id).n, 0);
    assert.equal((await app.api('GET', '/api/pipeline-origins')).body.sessions[classique.body.id], undefined);
  });

  /* ---------- SANS CODAGE EN AMONT : la branche d'un autre développeur, une session porteuse ---------- */

  // Une branche déjà poussée par quelqu'un d'autre : elle porte le marqueur que les vérificateurs lisent côté « head ».
  const brancheDUnAutre = () => {
    seq += 1;
    const b = `dev/autre-${seq}`;
    g(appR.work, 'checkout', '-q', '-B', b, 'main');
    fs.writeFileSync(path.join(appR.work, 'PROJ_TASK_DRYRUN.md'), `# fonctionnalité ${b}\n`);
    g(appR.work, 'add', '-A'); g(appR.work, 'commit', '-qm', `feat: ${b}`); g(appR.work, 'push', '-q', 'origin', b);
    const sha = g(appR.work, 'rev-parse', 'HEAD');
    g(appR.work, 'checkout', '-q', 'main');
    return { b, sha };
  };
  const porteuse = (run) => app.db.prepare("SELECT * FROM task WHERE pipeline_run_id = ? AND triggered_by = 'pipeline-porteuse'").all(run);
  const sansDepotDeTests = async (fn) => {
    await app.api('PUT', '/api/config', { test_repo: '' });
    try { await fn(); } finally { await app.api('PUT', '/api/config', { test_repo: 'gitlab/grp/dt-tests' }); }
  };

  test('A-TST-07 dépôts + branche d’un autre, sans Codage → Vérification → Tests → Vérification des tests → MR de tests prête ; la branche du développeur n’est pas touchée', async () => {
    vider();
    const { b, sha } = brancheDUnAutre();
    const p = await creer([
      n('verif', 'verification', 1, { verificateurs: ['pl-unit'], cotes: 'branche', essais: 1 }),
      n('tests', 'tests', 2, { attendu: 'Un devis renvoie trois échéances. DRYRUN_TESTS=tests' }),
      n('verif_tests', 'verification', 3, { verificateurs: ['pl-e2e'], cotes: 'branche', essais: 1 }, { entrees: { perimetre_tests: { de: 'tests', sortie: 'perimetre_tests' } } }),
      n('mr_tests', 'merge_request', 4, { variante: 'prete' }, { entrees: { perimetre: { de: 'tests', sortie: 'perimetre_tests' } } }),
    ], fl(['depart', 'fait', 'verif'], ['verif', 'vert', 'tests'], ['tests', 'ecrits', 'verif_tests'], ['verif_tests', 'branche_cassee', 'tests', { max: 2 }], ['verif_tests', 'vert', 'mr_tests']));
    const run = await lancer(p, entrees(b));
    const v = await repos(run, 400000);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'verif:vert', 'tests:ecrits', 'verif_tests:vert', 'mr_tests:fait']);
    // Une session porteuse, née « poussée » sur le commit du développeur, sans passe de codage.
    const [t, ...autres] = porteuse(run);
    assert.ok(t && !autres.length, 'une seule session porteuse');
    assert.equal(de(v, 'tests')[0].ref_id, t.id);
    assert.equal(t.status, 'pushed');
    assert.equal(passes(t.id).length, 0, 'aucune passe d’agent dans la branche du développeur');
    // La branche du développeur : le même commit, sur la forge comme dans le périmètre rendu.
    assert.equal(g(appR.bare, 'rev-parse', b), sha);
    const tests = de(v, 'tests')[0];
    assert.deepEqual(tests.sorties.perimetre.map((x) => [x.repo_id, x.head, x.head_sha]), [[repoId, b, sha]]);
    // La MR de tests : sur une branche du même nom dans le dépôt de tests, prête.
    assert.deepEqual(tests.sorties.perimetre_tests.map((x) => [x.repo_id, x.head, !!x.mr_iid]), [[testsId, b, true]]);
    const mrs = mrTests(b);
    assert.equal(mrs.length, 1);
    assert.equal(/^(Draft|WIP):/i.test(mrs[0].title), false);
    assert.match(trace('pl-e2e').pop(), /^head \| .*\.test\./, 'les tests écrits ont été joués contre la branche du développeur');
    assert.deepEqual(surMain(cloneTests), ['main', '']);
    assert.deepEqual(surMain(cloneApp), ['main', '']);
  });

  test('A-TST-09 départ par la merge request d’un autre → Tests : la merge request de tests, la branche de la MR intacte', async () => {
    vider();
    const { b, sha } = brancheDUnAutre();
    const mrId = Number(app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, web_url, current_sha, status, updated_at)
      VALUES (?, ?, ?, ?, 'main', ?, ?, 'to_review', ?)`).run(repoId, 9000 + seq, `MR de ${b}`, b, `https://forge.test/mr/${seq}`, sha, new Date().toISOString()).lastInsertRowid);
    seq += 1;
    const definition = {
      format: 1, formulaire: [{ cle: 'mr', type: 'mr', libelle: 'Merge request', obligatoire: true }],
      noeuds: [n('depart', 'declencheur.manuel', 0), n('tests', 'tests', 1, { attendu: 'DRYRUN_TESTS=tests', verificateurs: ['pl-e2e'] })],
      fleches: fl(['depart', 'fait', 'tests']),
    };
    const cree = await app.api('POST', '/api/pipelines', { name: `Tests d’une MR ${seq}`, definition });
    assert.equal(cree.body.draft, false, JSON.stringify(cree.body.validation));
    const run = await lancer(cree.body, { mr: mrId });
    const v = await repos(run, 400000);
    const tests = de(v, 'tests')[0];
    assert.equal(tests.issue, 'ecrits', JSON.stringify([tests.raison, v.a_toi]));
    assert.equal(v.etat, 'termine');
    assert.deepEqual(tests.sorties.perimetre_tests.map((x) => [x.repo_id, x.head, !!x.mr_iid]), [[testsId, b, true]]);
    assert.equal(mrTests(b).length, 1, 'la merge request de tests est ouverte');
    assert.equal(g(appR.bare, 'rev-parse', b), sha, 'la branche de la merge request n’est pas touchée');
    assert.equal(porteuse(run).length, 1);
    assert.deepEqual(surMain(cloneTests), ['main', '']);
    assert.deepEqual(surMain(cloneApp), ['main', '']);
  });

  test('A-DIAG-05 sans Codage, dépôt de tests renseigné : le Diagnostic constate sans corriger — issue `branche`, « à toi », branche intacte', async () => {
    vider();
    echouer('pl-unit', 99);
    const { b, sha } = brancheDUnAutre();
    const p = await creer([
      n('verif', 'verification', 1, { verificateurs: ['pl-unit'], cotes: 'base_puis_branche', essais: 2 }),
      n('diag', 'diagnostic', 2, { methode: 'integree' }, { lig: 1 }),
    ], fl(['depart', 'fait', 'verif'], ['verif', 'branche_cassee', 'diag'], ['diag', 'corrige', 'verif', { max: 2 }]));
    const run = await lancer(p, entrees(b));
    const v = await repos(run, 400000);
    assert.equal(v.etat, 'a_toi', JSON.stringify(v.passages.map((x) => [x.cle, x.issue, x.raison])));
    const diag = de(v, 'diag')[0];
    assert.equal(diag.issue, 'branche');
    assert.equal(diag.sorties.cause, 'branche');
    assert.equal(v.a_toi[0].cle, 'diag');
    const [t] = porteuse(run);
    assert.equal(diag.ref_id, t.id);
    const consignes = passes(t.id, DIAG);
    assert.equal(consignes.length, 1);
    assert.match(consignes[0], /AUCUN fichier/);
    /* Le vérificateur ne couvre que l'application : le dépôt de tests DÉCLARÉ (celui du poste) est pourtant celui que la
       consigne nomme, et il est lié à la session — jamais l'application donnée pour le dépôt de tests. */
    assert.match(consignes[0], /dépôt de tests \(grp\/dt-tests\)/);
    assert.doesNotMatch(consignes[0], /dépôt de tests \(grp\/dt-app\)/);
    assert.ok(app.db.prepare('SELECT 1 FROM task_context_repo WHERE task_id = ? AND repo_id = ?').get(t.id, testsId), 'le dépôt de tests déclaré est lié');
    // La base a été jouée, la branche deux fois : la consigne le dit.
    assert.match(consignes[0], /2 fois sur ta branche : il est rouge à chaque fois, alors qu’il est vert sur la base/);
    assert.equal(g(appR.bare, 'rev-parse', b), sha, 'rien n’est poussé sur la branche du développeur');
    assert.equal(app.db.prepare('SELECT commit_sha FROM task_target WHERE task_id = ?').get(t.id).commit_sha, sha);
    assert.equal(de(v, 'verif').length, 1, 'rien n’est rejoué');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    vider();
  });

  test('A-DIAG-05 bis Vérification côté branche seule, un essai : la consigne ne dit pas la base verte', async () => {
    vider();
    echouer('pl-unit', 99);
    const { b } = brancheDUnAutre();
    const p = await creer([
      n('verif', 'verification', 1, { verificateurs: ['pl-unit'], cotes: 'branche', essais: 1 }),
      n('diag', 'diagnostic', 2, { methode: 'integree' }, { lig: 1 }),
    ], fl(['depart', 'fait', 'verif'], ['verif', 'branche_cassee', 'diag'], ['diag', 'corrige', 'verif', { max: 2 }]));
    const run = await lancer(p, entrees(b));
    const v = await repos(run, 400000);
    const diag = de(v, 'diag')[0];
    assert.ok(diag, JSON.stringify(v.passages.map((x) => [x.cle, x.issue, x.raison])));
    const [consigne] = passes(porteuse(run)[0].id, DIAG);
    assert.match(consigne, /sur ta branche : il est rouge\. La base n’a PAS été jouée/);
    assert.doesNotMatch(consigne, /vert sur la base/);
    assert.deepEqual(trace('pl-unit').map((l) => l.split(' ')[0]), ['head'], 'la base n’a pas été jouée');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    vider();
  });

  /* LA MATRICE DES DIAGNOSTICS : chaque conclusion, par chaque méthode (`scripts/couverture-issues.js`). Le montage
     d'A-DIAG-05 (la branche d'un autre : le diagnostic constate), la cause soufflée au dry-run par le journal du
     vérificateur — un mot hors liste donne `inconnu`. `échec` : la session elle-même tombe, ce que seul un agent
     réel fait — le faux agent scénarisé (`helpers/faux-agent.js`), en code de sortie 1. */
  const SKILL = { methode: 'skill', skill: { name: 'diag-verif', depot: 'gitlab:grp/dt-tests' } };
  const MATRICE_DIAG = [
    ['integree', 'base'], ['integree', 'instable'], ['integree', 'ovni', 'inconnu'], ['integree', 'echec'],
    ['skill', 'branche'], ['skill', 'base'], ['skill', 'environnement'], ['skill', 'instable'], ['skill', 'ovni', 'inconnu'], ['skill', 'echec'],
  ];
  for (const [methode, cause, attendue = cause] of MATRICE_DIAG) {
    test(`A-DIAG-07 Diagnostic ${methode} → \`${attendue}\` : l'issue, sa cause en sortie, « à toi » sans rien rejouer`, async () => {
      vider();
      let faux = null;
      if (cause === 'echec') {
        faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'diag-faux-')));
        faux.jouer('diagnostic=code-1,*=bien');
        process.env.COPILOT_DRY_RUN = '0';
        assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
        echouer('pl-unit', 99);
      } else echouer('pl-unit', 99, cause === 'branche' ? null : cause);
      try {
        const { b } = brancheDUnAutre();
        const p = await creer([
          n('verif', 'verification', 1, { verificateurs: ['pl-unit'], cotes: 'base_puis_branche', essais: 1 }),
          n('diag', 'diagnostic', 2, methode === 'skill' ? SKILL : { methode: 'integree' }, { lig: 1 }),
        ], fl(['depart', 'fait', 'verif'], ['verif', 'branche_cassee', 'diag'], ['diag', 'corrige', 'verif', { max: 1 }]));
        const run = await lancer(p, entrees(b));
        const v = await repos(run, 400000);
        const diag = de(v, 'diag')[0];
        assert.equal(diag.issue, attendue, JSON.stringify(v.passages.map((x) => [x.cle, x.issue, x.raison])));
        assert.equal(v.etat, 'a_toi');
        assert.equal(v.a_toi[0].cle, 'diag');
        assert.equal(de(v, 'verif').length, 1, 'rien n’est rejoué');
        if (attendue === 'echec') {
          assert.match(diag.raison, /quota dépassé \(erreur simulée\)/, 'la panne de l’agent est dite');
          assert.ok(faux.appels().some((a) => a.genre === 'diagnostic'), 'le diagnostic est passé par l’agent');
        } else {
          assert.equal(diag.sorties.cause, attendue);
          if (methode === 'skill') assert.match(passes(porteuse(run)[0].id, DIAG)[0], /MÉTHODE MAISON/, 'la méthode du skill est dans la consigne');
        }
        await app.api('POST', `/api/pipeline-runs/${run}/stop`);
      } finally {
        if (faux) {
          process.env.COPILOT_DRY_RUN = '1';
          await app.api('PUT', '/api/config', { agent_bin: '' });
        }
        vider();
      }
    });
  }

  /* Le faux agent scénarisé à la place du dry-run, le temps de `fn` : ce que seul un agent réel fait (ne rien écrire,
     tomber). Le dry-run et le binaire par défaut sont remis quoi qu'il arrive. */
  async function avecFauxAgent(scenario, fn) {
    const faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-')));
    faux.jouer(scenario);
    process.env.COPILOT_DRY_RUN = '0';
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    try { return await fn(faux); } finally {
      process.env.COPILOT_DRY_RUN = '1';
      await app.api('PUT', '/api/config', { agent_bin: '' });
    }
  }

  test('A-TST-10 Tests `rien` : l’agent n’écrit aucun test et n’en cite aucun — l’issue le dit, rien n’est poussé', async () => {
    vider();
    const { b, sha } = brancheDUnAutre();
    const p = await creer([
      n('verif', 'verification', 1, { verificateurs: ['pl-unit'], cotes: 'branche', essais: 1 }),
      n('tests', 'tests', 2, { attendu: 'Un devis renvoie trois échéances.' }),
    ], fl(['depart', 'fait', 'verif'], ['verif', 'vert', 'tests']));
    await avecFauxAgent('sans-commit', async (faux) => {
      const run = await lancer(p, entrees(b));
      const v = await repos(run, 400000);
      const tests = de(v, 'tests')[0];
      assert.equal(tests.issue, 'rien', JSON.stringify([tests.raison, v.a_toi]));
      assert.ok(tests.raison, 'la raison est dite');
      assert.ok(faux.appels().length >= 1, 'l’agent a été appelé');
      assert.equal(mrTests(b).length, 0, 'aucune merge request de tests');
      assert.equal(g(appR.bare, 'rev-parse', b), sha);
      assert.deepEqual(surMain(cloneTests), ['main', '']);
      await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    });
  });

  test('A-VER-01 Vérification `échec` côté base : un vérificateur qui ne peut pas tourner ne conclut rien — « à toi », sans diagnostic', async () => {
    vider();
    const r = await app.api('POST', '/api/verifiers', { name: 'pl-introuvable', kind: 'commands', commands: [path.join(bin, 'nexiste-pas.sh')], timeout_s: 60, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const p = await creer([
      n('verif', 'verification', 1, { verificateurs: ['pl-introuvable'], cotes: 'base_puis_branche', essais: 1 }),
      n('diag', 'diagnostic', 2, { methode: 'integree' }, { lig: 1 }),
    ], fl(['depart', 'fait', 'verif'], ['verif', 'branche_cassee', 'diag'], ['verif', 'base_cassee', 'diag']));
    const run = await lancer(p, entrees(branche()));
    const v = await repos(run, 400000);
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'verif:echec'], JSON.stringify(v.passages.map((x) => [x.cle, x.issue, x.raison])));
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].cle, 'verif');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    await app.api('DELETE', `/api/verifiers/${r.body.id}`);
  });

  test('A-TST-08 A-DIAG-06 sans Codage ni dépôt de tests renseigné : Tests écrit dans la branche reçue, Diagnostic la corrige — commités et poussés', async () => {
    await sansDepotDeTests(async () => {
      vider();
      const un = brancheDUnAutre();
      const p = await creer([n('tests', 'tests', 1, { attendu: 'Couvre la branche.', verificateurs: ['pl-unit'] })], fl(['depart', 'fait', 'tests']));
      const run = await lancer(p, entrees(un.b));
      const v = await repos(run, 400000);
      const tests = de(v, 'tests')[0];
      assert.equal(tests.issue, 'ecrits', JSON.stringify([tests.raison, v.a_toi]));
      assert.deepEqual(tests.sorties.perimetre_tests, []);
      const pousse = g(appR.bare, 'rev-parse', un.b);
      assert.notEqual(pousse, un.sha, 'un commit de tests sur la branche du développeur');
      assert.equal(g(appR.bare, 'rev-parse', `${un.b}~1`), un.sha, 'par-dessus son travail, sans le réécrire');
      assert.match(g(appR.bare, 'diff', '--name-only', un.sha, pousse), /^tests\//);
      assert.equal(tests.sorties.perimetre[0].head_sha, pousse);
      assert.equal(porteuse(run).length, 1);

      // Le Diagnostic, dans les mêmes conditions : il corrige, et la Vérification rejoue verte.
      vider();
      echouer('pl-unit', 2);
      const deux = brancheDUnAutre();
      const q = await creer([
        n('verif', 'verification', 1, { verificateurs: ['pl-unit'], cotes: 'base_puis_branche', essais: 2 }),
        n('diag', 'diagnostic', 2, { methode: 'integree' }, { lig: 1 }),
      ], fl(['depart', 'fait', 'verif'], ['verif', 'branche_cassee', 'diag'], ['diag', 'corrige', 'verif', { max: 2 }]));
      const run2 = await lancer(q, entrees(deux.b));
      const w = await repos(run2, 400000);
      assert.equal(w.etat, 'termine', JSON.stringify([w.a_toi, w.passages.map((x) => [x.cle, x.issue, x.raison])]));
      assert.deepEqual(w.passages.map((x) => `${x.cle}#${x.tour}:${x.issue}`), ['depart#1:fait', 'verif#1:branche_cassee', 'diag#1:corrige', 'verif#2:vert']);
      assert.equal(g(appR.bare, 'rev-parse', `${deux.b}~1`), deux.sha, 'le correctif est poussé par-dessus');
      assert.doesNotMatch(passes(porteuse(run2)[0].id, DIAG)[0], /AUCUN fichier/);
      vider();
    });
  });

  describe('U-CHA — l’adaptation du diagnostic et des tests de la chaîne', () => {
    let chaineDiag; let scenario; let task; let verifId;
    before(() => {
      // eslint-disable-next-line global-require
      chaineDiag = require('../src/jobs/chaine-diagnostic');
      // eslint-disable-next-line global-require
      scenario = require('../src/jobs/chaine-scenario');
      task = app.db.prepare("SELECT * FROM task WHERE pipeline_run_id IS NOT NULL AND status = 'pushed' ORDER BY id LIMIT 1").get();
      verifId = app.db.prepare("SELECT id FROM verification WHERE verdict = 'verified_fail' ORDER BY id LIMIT 1").get().id;
    });

    test('U-CHA-01 U-CHA-02 la consigne du diagnostic est la même, que le skill vienne de la session (la chaîne) ou d’un argument (le nœud)', () => {
      // Les données balisées portent un nonce tiré à chaque appel : on le neutralise pour comparer le reste.
      const norm = (c) => c.replace(/(DONNEE )[0-9a-f]{16}/g, '$1NONCE');
      const depots = [{ id: testsId, project: 'grp/dt-tests' }];
      const step = { verifier_name: 'pl-e2e' };
      const skill = { name: 'diag-verif', repo_id: testsId };
      // La chaîne : le skill est lu sur `task.verify_chain_skill`, rien n'est passé.
      const parLaChaine = chaineDiag.consigne({ ...task, verify_chain_skill: JSON.stringify(skill) }, step, verifId, depots);
      // Le nœud : la session n'a pas de skill, il est passé en argument.
      const parLeNoeud = chaineDiag.consigne({ ...task, verify_chain_skill: null }, step, verifId, depots, skill);
      assert.equal(norm(parLeNoeud), norm(parLaChaine), 'identiques au caractère près, à paramètres égaux');
      assert.match(parLaChaine, /MÉTHODE MAISON/);
      // Sans skill : la consigne intégrée — par défaut pour la chaîne (rien sur la session), `null` pour le nœud.
      const sansChaine = chaineDiag.consigne({ ...task, verify_chain_skill: null }, step, verifId, depots);
      const sansNoeud = chaineDiag.consigne({ ...task, verify_chain_skill: JSON.stringify(skill) }, step, verifId, depots, null);
      assert.equal(norm(sansNoeud), norm(sansChaine));
      assert.doesNotMatch(sansChaine, /MÉTHODE MAISON/);
      // Les invariants de la consigne : son sujet, le bloc attendu et son nonce dérivé de la session.
      const nonce = chaineDiag.nonceDiag(task.id);
      for (const c of [parLaChaine, sansChaine]) {
        assert.ok(c.includes(`<<<DIAGNOSTIC ${nonce}`) && c.includes(`DIAGNOSTIC ${nonce}>>>`));
        assert.ok(c.includes('cause: branche | base | environnement | instable'));
        assert.match(c.split('\n')[0], /pl-e2e/);
      }
    });

    test('U-CHA-03 U-CHA-04 les dépôts de tests : sans ids de vérificateurs, ceux de la session ; avec des ids, ceux de ces vérificateurs', async () => {
      const id = (nom) => app.db.prepare('SELECT id FROM verifier WHERE name = ?').get(nom).id;
      // La session n'a pas de chaîne : aucun vérificateur, donc aucun dépôt de tests.
      assert.deepEqual((await scenario.preparer(task, {})).depots, []);
      // Sa chaîne câblée, comme avant : le dépôt de tests commun.
      const avecChaine = { ...task, verify_chain: JSON.stringify([id('pl-unit')]) };
      assert.deepEqual((await scenario.preparer(avecChaine, {})).depots.map((d) => d.repo_id), [testsId]);
      // U-CHA-04 : des ids passés dans l'état — ils l'emportent sur la session.
      const r = await scenario.preparer(task, { verifier_ids: [id('pl-unit')] });
      assert.deepEqual(r.depots.map((d) => [d.repo_id, d.zone, d.branche]), [[testsId, 'tests', app.db.prepare('SELECT branch FROM task_target WHERE task_id = ?').get(task.id).branch]]);
      const sans = await scenario.preparer(avecChaine, { verifier_ids: [id('pl-sans-clone')] });
      assert.match(sans.erreur, /dt-sans-clone/, 'le vérificateur passé désigne SON dépôt de tests, pas celui de la chaîne');
    });

    test('U-CHA-05 les consignes des tests : l’« attendu » passé en argument ; absent, celui de la session', () => {
      const deLaSession = { ...task, verify_chain_scenario: JSON.stringify({ actif: true, attendu: 'ATTENDU DE LA SESSION', attendu_source: 'saisi' }) };
      const scen = { depots: [], positions: [] };
      assert.match(scenario.consigneSession(deLaSession, scen, { quoi: 'ecrire' }), /ATTENDU DE LA SESSION/);
      const passe = scenario.consigneSession(deLaSession, { ...scen, attendu_cfg: { actif: true, attendu: 'ATTENDU DU NŒUD', attendu_source: 'saisi' } }, { quoi: 'ecrire' });
      assert.match(passe, /ATTENDU DU NŒUD/);
      assert.doesNotMatch(passe, /ATTENDU DE LA SESSION/);
      // `null` passé : aucun attendu, même si la session en porte un.
      assert.doesNotMatch(scenario.consigneSession(deLaSession, { ...scen, attendu_cfg: null }, { quoi: 'ecrire' }), /ATTENDU DE LA SESSION/);
      // Rien dans l'état (la chaîne) : exactement la consigne d'avant.
      assert.equal(scenario.consigneSession(deLaSession, scen, { quoi: 'ecrire' }), scenario.consigneEcrire(deLaSession, scen));
    });
  });
});
