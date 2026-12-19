'use strict';
/* UN LANCEMENT DE PIPELINE, DE BOUT EN BOUT (lot 1) — par l'API, sur de vrais dépôts git, avec l'agent de test
   (dry-run), le faux GitLab et de vrais scripts de vérification. Les objets créés sont les objets habituels :
   une session dans Dev IA, une MR et son rapport dans Reviews, des vérifications avec leur verdict.
   Identifiants : A-RUN, A-ATOI, A-CTRL du catalogue de `pipeline/pipeline.md`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs, attendreServeur, git } = require('./helpers/app');

describe('Pipelines — un lancement de bout en bout', () => {
  let app; let repo; let repoId; let bin; let seq = 0;
  const projet = 'grp/pl-app';

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    await app.configure({ review_explain: '0' });
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'pl-app-')));
    app.state.mrs[projet] = app.state.mrs[projet] || [];
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-bin-'));
    /* Un script par vérificateur : il note le côté (base = le SHA de main), et échoue autant de fois que son
       fichier `fail-<nom>-<côté>` le demande. */
    const script = (nom) => {
      const p = path.join(bin, `${nom}.sh`);
      fs.writeFileSync(p, `#!/bin/sh
cur=$(git rev-parse HEAD)
if [ "$cur" = "${repo.mainSha}" ]; then cote=base; else cote=head; fi
echo "$cote" >> '${bin}/trace-${nom}'
f='${bin}/fail-${nom}-'$cote
n=$(cat "$f" 2>/dev/null || echo 0)
if [ "$n" -gt 0 ]; then echo $((n-1)) > "$f"; echo "not ok 1 - test_qui_casse"; exit 1; fi
exit 0
`, { mode: 0o755 });
      return p;
    };
    for (const nom of ['unitaires', 'lint']) {
      const r = await app.api('POST', '/api/verifiers', {
        name: nom, kind: 'commands', commands: [script(nom)], timeout_s: 60, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }],
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
  });
  after(async () => { if (app) await app.stop(); });

  const cotes = (nom) => { try { return fs.readFileSync(path.join(bin, `trace-${nom}`), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  const echouer = (nom, cote, n) => fs.writeFileSync(path.join(bin, `fail-${nom}-${cote}`), String(n));
  const vider = () => { for (const f of fs.readdirSync(bin)) if (/^(trace|fail)-/.test(f)) fs.unlinkSync(path.join(bin, f)); };
  const formDepots = [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }];
  const noeud = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: 0, params, ...extra });
  const depart = () => ({ cle: 'depart', type: 'declencheur.manuel', nom: 'Départ', col: 0, lig: 0, params: {} });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  const branche = () => { seq += 1; return `ai/pl-${seq}`; };
  const entrees = (head) => ({ depots: [{ repo_id: repoId, base: 'main', head }] });

  async function creer(noeuds, fleches, formulaire = formDepots) {
    seq += 1;
    const r = await app.api('POST', '/api/pipelines', { name: `Pipeline ${seq}`, definition: { format: 1, formulaire, noeuds: [depart(), ...noeuds], fleches } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function attendre(id, cond, quoi, ms = 120000) {
    let v;
    await attendreServeur(async () => { v = await lire(id); return cond(v); }, quoi, ms);
    return v;
  }
  const fini = (id) => attendre(id, (v) => v.etat === 'termine', 'le lancement se termine');
  const aToi = (id) => attendre(id, (v) => v.etat === 'a_toi', 'le lancement attend quelqu’un');
  const passage = (v, cle, tour) => v.passages.filter((p) => p.cle === cle && (!tour || p.tour === tour)).pop();
  const complet = () => [
    noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute un endpoint /health', push: true, mr: 'brouillon' }),
    noeud('review', 'review', 2),
    noeud('verif', 'verification', 3, { verificateurs: ['unitaires', 'lint'], cotes: 'base_puis_branche', essais: 2 }),
  ];
  const completFleches = () => fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'review'], ['review', 'fait', 'verif']);

  test('A-RUN-01 A-RUN-02 A-RUN-03 A-RUN-04 Manuel → Codage (MR brouillon) → Review → Vérification : les objets existent dans LEURS tables et leurs écrans', async () => {
    vider();
    const p = await creer(complet(), completFleches());
    assert.equal(p.draft, false, JSON.stringify(p.validation));
    const head = branche();
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(head) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const runId = r.body.id;
    // A-RUN-03 : pendant le lancement, les passages portent un état LU, la définition est figée.
    assert.equal(r.body.definition.noeuds.length, 4);
    assert.ok(['en_cours', 'en_file'].includes(passage(r.body, 'codage').etat), JSON.stringify(r.body.passages));
    assert.equal(passage(r.body, 'codage').issue, null);
    const v = await fini(runId);
    assert.equal(v.outcome, 'vert', JSON.stringify(v.passages.map((x) => [x.cle, x.issue, x.raison])));
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'codage:fait', 'review:fait', 'verif:vert']);

    // A-RUN-01 : la session, sa MR, le rapport, les vérifications — avec le lien vers le lancement.
    const task = app.db.prepare('SELECT * FROM task WHERE pipeline_run_id = ?').get(runId);
    assert.ok(task, 'la session porte `pipeline_run_id`');
    assert.equal(task.triggered_by, 'pipeline');
    assert.equal(task.verify_chain, null, 'une session de pipeline n’a pas de chaîne câblée');
    const tg = app.db.prepare('SELECT * FROM task_target WHERE task_id = ?').get(task.id);
    assert.equal(tg.branch, head);
    assert.equal(tg.status, 'pushed');
    assert.ok(tg.mr_iid, 'la MR est ouverte');
    const mr = app.db.prepare('SELECT * FROM mr WHERE repo_id = ? AND iid = ?').get(repoId, tg.mr_iid);
    assert.ok(mr, 'la MR est connue de Reviews tout de suite');
    assert.match(app.state.mrs[projet].find((m) => m.iid === tg.mr_iid).title, /^Draft: /, 'ouverte en brouillon sur la forge');
    assert.ok(app.db.prepare('SELECT 1 FROM review_version WHERE mr_id = ?').get(mr.id), 'le rapport est une `review_version`');
    const verifs = app.db.prepare('SELECT verifier_name, verdict, pipeline_run_id FROM verification WHERE pipeline_run_id = ? ORDER BY id').all(runId);
    assert.deepEqual(verifs.map((x) => `${x.verifier_name}:${x.verdict}`), ['unitaires:verified_pass', 'unitaires:verified_pass', 'lint:verified_pass', 'lint:verified_pass']);
    assert.deepEqual(cotes('unitaires'), ['base', 'head'], 'base puis branche');
    assert.deepEqual(cotes('lint'), ['base', 'head']);
    assert.ok(app.db.prepare('SELECT COUNT(*) n FROM job WHERE pipeline_run_id = ?').get(runId).n >= 6, 'chaque job porte le lancement');

    // Les sorties : le périmètre porte le commit et la MR ; la review, sa note.
    const pc = passage(v, 'codage');
    assert.equal(pc.sorties.session, task.id);
    assert.deepEqual(pc.sorties.perimetre.map((x) => [x.repo_id, x.head, !!x.head_sha, x.mr_iid]), [[repoId, head, true, tg.mr_iid]]);
    const pr = passage(v, 'review');
    assert.equal(typeof pr.sorties.note, 'number');
    assert.ok(pr.sorties.rapport.includes(projet));
    assert.equal(passage(v, 'verif').sorties.verdict.ok, true);

    // A-RUN-02 : les écrans habituels les rendent.
    const tasks = (await app.api('GET', '/api/tasks')).body;
    assert.ok((tasks.tasks || tasks).some((x) => x.id === task.id));
    assert.ok((await app.api('GET', '/api/mrs')).body.some((m) => m.id === mr.id));
    assert.equal((await app.api('GET', '/api/pipeline-origins')).body.sessions[task.id].run_id, runId);

    // A-RUN-04 : le journal dit le chemin suivi, dans l'ordre.
    const journal = (await app.api('GET', `/api/pipeline-runs/${runId}/log`)).body.lignes;
    const ordre = journal.map((l) => l.node_key).filter(Boolean).filter((c, i, t) => t.indexOf(c) === i);
    assert.deepEqual(ordre, ['depart', 'codage', 'review', 'verif']);
    assert.ok(journal.length >= 12);
  });

  test('A-RUN-05 A-RUN-06 Codage suite : un suivi dans la MÊME session, la MR se met à jour ; les variables sont résolues dans les prompts', async () => {
    vider();
    const p = await creer([
      noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Fais : {{depart.demande}}', push: true, mr: 'ouverte' }),
      noeud('review', 'review', 2),
      noeud('retours', 'codage', 3, { mode: 'suite', suite_de: 'codage', prompt: 'Corrige (note {{review.note}}) :\n{{review.rapport}}' }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'review'], ['review', 'fait', 'retours']),
    [...formDepots, { cle: 'demande', type: 'texte', libelle: 'Demande', obligatoire: true }]);
    const head = branche();
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: { ...entrees(head), demande: 'un endpoint /ping' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = await fini(r.body.id);
    assert.equal(v.outcome, 'vert', JSON.stringify(v.passages.map((x) => [x.cle, x.issue, x.raison])));
    const sessions = app.db.prepare('SELECT * FROM task WHERE pipeline_run_id = ?').all(r.body.id);
    assert.equal(sessions.length, 1, 'la suite est un suivi dans la même session, pas une nouvelle');
    assert.equal(passage(v, 'retours').ref_id, sessions[0].id);
    assert.equal(passage(v, 'retours').sorties.session, sessions[0].id);
    assert.equal(app.state.mrs[projet].filter((m) => m.source_branch === head).length, 1, 'pas de seconde MR');
    // A-RUN-06 : le prompt du Codage a reçu ce qui a été saisi ; la suite, le rapport et la note.
    assert.equal(sessions[0].prompt, 'Fais : un endpoint /ping');
    const suite = passage(v, 'retours').params.prompt;
    assert.match(suite, /^Corrige \(note [0-9.]+\) :/);
    assert.match(suite, /<<<DONNEE [0-9a-f]+ review\.rapport>>>/, 'le rapport injecté est balisé comme donnée');
    assert.ok(app.db.prepare("SELECT COUNT(*) n FROM agent_pass WHERE scope = 'task' AND task_id = ?").get(sessions[0].id).n >= 2, 'deux passes dans la session');
  });

  test('A-RUN-07 lancer un pipeline en brouillon : 400, erreurs par nœud', async () => {
    const p = await creer([noeud('verif', 'verification', 1, { verificateurs: [] })], fl(['depart', 'fait', 'verif']));
    assert.equal(p.draft, true);
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()) });
    assert.equal(r.status, 400);
    assert.ok(r.body.erreurs.some((e) => e.cle === 'verif' && e.champ === 'verificateurs'), JSON.stringify(r.body));
    // Un champ obligatoire du formulaire manque : le champ est désigné.
    const ok = await creer([noeud('ok', 'approbation', 1, { texte: 'ok ?' })], fl(['depart', 'fait', 'ok']));
    const sans = await app.api('POST', `/api/pipelines/${ok.uid}/runs`, { entrees: {} });
    assert.equal(sans.status, 400);
    assert.deepEqual(sans.body.champs, ['depots']);
  });

  test('A-RUN-08 A-RUN-09 A-RUN-10 A-RUN-11 ajuster avant de lancer : le lancement suit l’ajustement, le pipeline enregistré est inchangé ; nœud désactivé ; mêmes entrées refusées', async () => {
    const p = await creer([
      noeud('un', 'approbation', 1, { texte: 'premier ?' }),
      noeud('deux', 'approbation', 2, { texte: 'second ?' }),
    ], fl(['depart', 'fait', 'un'], ['un', 'continuer', 'deux']));
    const head = branche();
    // A-RUN-09 / A-RUN-11 : pour ce lancement seulement, le premier nœud est désactivé et le texte du second change.
    const ajuste = JSON.parse(JSON.stringify(p.definition));
    ajuste.noeuds.find((x) => x.cle === 'un').inactif = true;
    ajuste.noeuds.find((x) => x.cle === 'deux').params.texte = 'ajusté ?';
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(head), definition: ajuste, enregistrer: 'non' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = await aToi(r.body.id);
    assert.equal(v.adjusted, true);
    assert.equal(v.noeuds.un.etat, 'saute');
    assert.equal(v.a_toi[0].cle, 'deux');
    assert.equal(v.a_toi[0].question.texte, 'ajusté ?');
    const enregistre = (await app.api('GET', `/api/pipelines/${p.uid}`)).body;
    assert.equal(enregistre.definition.noeuds.find((x) => x.cle === 'deux').params.texte, 'second ?', 'le pipeline enregistré est inchangé');
    assert.equal(enregistre.version, p.version);
    // A-RUN-08 : les mêmes entrées, pendant que le premier tourne.
    const encore = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(head) });
    assert.equal(encore.status, 409);
    assert.equal(encore.body.code, 'DEJA_EN_COURS');
    assert.equal(encore.body.run_id, r.body.id);
    await app.api('POST', `/api/pipeline-runs/${r.body.id}/nodes/deux/answer`, { reponse: 'continuer' });
    await fini(r.body.id);
    // A-RUN-10 : enregistrer dans le pipeline ; comme nouveau pipeline.
    const dans = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()), definition: ajuste, enregistrer: 'pipeline' });
    assert.equal(dans.status, 200, JSON.stringify(dans.body));
    assert.equal(dans.body.adjusted, false);
    const apres = (await app.api('GET', `/api/pipelines/${p.uid}`)).body;
    assert.equal(apres.definition.noeuds.find((x) => x.cle === 'deux').params.texte, 'ajusté ?');
    assert.equal(apres.version, p.version + 1, 'une nouvelle version');
    const avant = (await app.api('GET', '/api/pipelines')).body.pipelines.length;
    const autre = JSON.parse(JSON.stringify(ajuste));
    autre.noeuds.find((x) => x.cle === 'deux').params.texte = 'encore autre ?';
    const nouveau = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()), definition: autre, enregistrer: 'nouveau', nom_nouveau: 'Né d’un lancement' });
    assert.equal(nouveau.status, 200, JSON.stringify(nouveau.body));
    const liste = (await app.api('GET', '/api/pipelines')).body.pipelines;
    assert.equal(liste.length, avant + 1, 'un second pipeline naît');
    assert.ok(liste.some((x) => x.name === 'Né d’un lancement'));
    for (const id of [dans.body.id, nouveau.body.id]) await app.api('POST', `/api/pipeline-runs/${id}/stop`);
  });

  test('A-RUN-12 Codage en erreur, issue `échec` sans flèche : lancement « à toi »', async () => {
    // Une branche de départ qui n'existe pas : la session échoue.
    const p = await creer([noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'code', push: true })], fl(['depart', 'fait', 'codage']));
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: { depots: [{ repo_id: repoId, base: 'nexiste-pas', head: branche() }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = await aToi(r.body.id);
    assert.equal(passage(v, 'codage').issue, 'echec');
    assert.equal(v.a_toi[0].code, 'echec');
    assert.ok(v.a_toi[0].raison.length > 0);
    assert.deepEqual(v.a_toi[0].actions, ['rejouer', 'passer']);
    await app.api('POST', `/api/pipeline-runs/${r.body.id}/stop`);
  });

  test('A-RUN-13 Vérification : `base cassée` ; `branche cassée`, avec les tests cassés', async () => {
    const def = () => creer([
      noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'code', push: true }),
      noeud('verif', 'verification', 2, { verificateurs: ['unitaires', 'lint'], cotes: 'base_puis_branche', essais: 2 }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'verif']));
    // Base rouge deux fois : `base cassée`, la branche de ce vérificateur n'est pas lancée, le suivant ne tourne pas.
    vider();
    echouer('unitaires', 'base', 2);
    let p = await def();
    let r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()) });
    let v = await aToi(r.body.id);
    assert.equal(passage(v, 'verif').issue, 'base_cassee');
    assert.deepEqual(cotes('unitaires'), ['base', 'base']);
    assert.deepEqual(cotes('lint'), [], 'premier rouge : les suivants ne tournent pas');
    assert.equal(passage(v, 'verif').sorties.verdict.verificateur, 'unitaires');
    await app.api('POST', `/api/pipeline-runs/${r.body.id}/stop`);
    // Branche rouge deux fois : `branche cassée`. Un rouge au premier essai seulement est compté vert.
    vider();
    echouer('unitaires', 'base', 1);   // rouge puis vert : compté vert
    echouer('unitaires', 'head', 2);
    p = await def();
    r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()) });
    v = await aToi(r.body.id);
    assert.equal(passage(v, 'verif').issue, 'branche_cassee');
    assert.deepEqual(cotes('unitaires'), ['base', 'base', 'head', 'head']);
    const verdict = passage(v, 'verif').sorties.verdict;
    assert.equal(verdict.ok, false);
    assert.equal(verdict.verdict, 'branche_cassee');
    assert.ok(verdict.verification_id > 0);
    assert.equal(v.a_toi[0].code, 'issue');
    await app.api('POST', `/api/pipeline-runs/${r.body.id}/stop`);
    vider();
  });

  test('A-RUN-14 deux lancements sur le même dépôt : leurs jobs se suivent, jamais deux dans le même clone', async () => {
    vider();
    const p = await creer([noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'code', push: true })], fl(['depart', 'fait', 'codage']));
    const [a, b] = await Promise.all([
      app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()) }),
      app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()) }),
    ]);
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    await fini(a.body.id); await fini(b.body.id);
    const jobs = app.db.prepare("SELECT id, started_at, finished_at FROM job WHERE kind = 'task' AND pipeline_run_id IN (?, ?) ORDER BY started_at").all(a.body.id, b.body.id);
    assert.equal(jobs.length, 2);
    assert.ok(jobs[0].finished_at <= jobs[1].started_at || jobs[1].finished_at <= jobs[0].started_at, 'les deux sessions ne se chevauchent pas');
  });

  test('A-RUN-15 A-CRUD-08 supprimer le pipeline : refusé pendant un lancement, permis après arrêt ; le lancement arrêté reste lisible jusque-là', async () => {
    const p = await creer([noeud('ok', 'approbation', 1, { texte: 'ok ?' })], fl(['depart', 'fait', 'ok']));
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()) });
    const refus = await app.api('DELETE', `/api/pipelines/${p.uid}`);
    assert.equal(refus.status, 409);
    assert.equal(refus.body.code, 'EN_COURS');
    assert.equal((await app.api('POST', `/api/pipeline-runs/${r.body.id}/stop`)).status, 200);
    // Le pipeline est modifié pendant que le lancement est arrêté : le lancement garde sa définition figée.
    const autre = JSON.parse(JSON.stringify(p.definition));
    autre.noeuds.find((x) => x.cle === 'ok').params.texte = 'modifié';
    assert.equal((await app.api('PUT', `/api/pipelines/${p.uid}`, { definition: autre, version: p.version })).status, 200);
    const v = await lire(r.body.id);
    assert.equal(v.etat, 'arrete');
    assert.equal(v.definition.noeuds.find((x) => x.cle === 'ok').params.texte, 'ok ?');
    const ok = await app.api('DELETE', `/api/pipelines/${p.uid}`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.lancements, 1);
    assert.equal((await app.api('GET', `/api/pipelines/${p.uid}`)).status, 404);
  });

  test('A-ATOI-04 A-CTRL-04 Approbation : `continuer` ; `refuser` ; agir sur un lancement terminé → 409', async () => {
    const p = await creer([
      noeud('ok', 'approbation', 1, { texte: 'on continue ?', a_relire: 'le rapport' }),
      noeud('oui', 'approbation', 2, { texte: 'suite ?' }),
    ], fl(['depart', 'fait', 'ok'], ['ok', 'continuer', 'oui']));
    const r1 = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: entrees(branche()) });
    let v = await aToi(r1.body.id);
    assert.deepEqual(v.a_toi[0].actions, ['continuer', 'refuser']);
    assert.deepEqual(v.a_toi[0].question, { texte: 'on continue ?', a_relire: 'le rapport' });
    assert.equal((await app.api('POST', `/api/pipeline-runs/${r1.body.id}/nodes/ok/answer`, { reponse: 'peut-être' })).status, 400);
    v = (await app.api('POST', `/api/pipeline-runs/${r1.body.id}/nodes/ok/answer`, { reponse: 'continuer', commentaire: 'vu' })).body;
    assert.equal(passage(v, 'ok').issue, 'continuer');
    assert.equal(passage(v, 'ok').sorties.commentaire, 'vu');
    assert.equal(v.a_toi[0].cle, 'oui', 'le nœud suivant attend à son tour');
    // Refuser : l'issue `refuser`, sans flèche — la branche finit, le lancement est terminé.
    v = (await app.api('POST', `/api/pipeline-runs/${r1.body.id}/nodes/oui/answer`, { reponse: 'refuser' })).body;
    assert.equal(passage(v, 'oui').issue, 'refuser');
    assert.equal(v.etat, 'termine');
    // A-CTRL-04 : stop, resume, answer sur un lancement terminé.
    for (const [methode, chemin, corps] of [['POST', 'stop'], ['POST', 'resume'], ['POST', 'nodes/ok/answer', { reponse: 'continuer' }], ['POST', 'nodes/ok/replay'], ['POST', 'nodes/ok/skip']]) {
      const x = await app.api(methode, `/api/pipeline-runs/${r1.body.id}/${chemin}`, corps);
      assert.equal(x.status, 409, chemin);
    }
    assert.equal((await app.api('GET', '/api/pipeline-runs/999999')).status, 404);
  });

  test('A-CTRL-01 A-CTRL-02 A-CTRL-03 arrêter pendant un job : seul CE job est arrêté ; reprendre : le nœud arrêté est « à toi », `replay` le relance', async () => {
    vider();
    // Un vérificateur lent : son job tourne quand on arrête.
    const lent = path.join(bin, 'lent.sh');
    fs.writeFileSync(lent, `#!/bin/sh\nif [ -f '${bin}/vite' ]; then exit 0; fi\nsleep 20\n`, { mode: 0o755 });
    const rv = await app.api('POST', '/api/verifiers', { name: 'lent', kind: 'commands', commands: [lent], timeout_s: 60, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }] });
    assert.equal(rv.status, 200, JSON.stringify(rv.body));
    const p = await creer([noeud('verif', 'verification', 1, { verificateurs: ['lent'], cotes: 'branche', essais: 1 })], fl(['depart', 'fait', 'verif']));
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: { depots: [{ repo_id: repoId, base: 'main', head: repo.branch }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await attendre(r.body.id, (v) => passage(v, 'verif') && passage(v, 'verif').etat === 'en_cours', 'la vérification tourne');
    // A-CTRL-02 : un autre job, hors pipeline, sur un autre dépôt.
    const autre = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'pl-autre-')));
    const autreId = (await app.api('POST', '/api/repos', { url: autre.url, project: 'grp/pl-autre' })).body.id;
    const t = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'hors pipeline', targets: [{ repo_id: autreId, branch: 'ai/hors-pipeline' }] })).body;
    await app.api('POST', `/api/tasks/${t.id}/run`);
    const stop = await app.api('POST', `/api/pipeline-runs/${r.body.id}/stop`);
    assert.ok([200, 409].includes(stop.status), JSON.stringify(stop.body));
    const v = await lire(r.body.id);
    assert.ok(['arrete', 'termine'].includes(v.etat));
    await waitForJobs(app.api);
    const hors = (await app.api('GET', `/api/tasks/${t.id}`)).body.task;
    assert.notEqual(hors.status, 'new', 'la session hors pipeline n’a pas été arrêtée');
    assert.equal(app.db.prepare('SELECT pipeline_run_id FROM task WHERE id = ?').get(t.id).pipeline_run_id, null);
    if (v.etat === 'arrete') {
      // A-CTRL-03 : reprendre, puis rejouer le nœud — cette fois le script finit vite.
      fs.writeFileSync(path.join(bin, 'vite'), '1');
      assert.equal((await app.api('POST', `/api/pipeline-runs/${r.body.id}/resume`)).status, 200);
      const rejoue = await app.api('POST', `/api/pipeline-runs/${r.body.id}/nodes/verif/replay`);
      assert.equal(rejoue.status, 200, JSON.stringify(rejoue.body));
      const f = await fini(r.body.id);
      assert.equal(passage(f, 'verif').issue, 'vert');
      assert.ok(f.passages.filter((x) => x.cle === 'verif').length >= 2, 'l’ancien passage reste lisible');
    }
  });
});
