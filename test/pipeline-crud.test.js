'use strict';
/* LES PIPELINES ENREGISTRÉS, PAR L'API (A-CRUD) ET LEURS DONNÉES (U-DB) : catalogue, créer, valider, enregistrer
   (versions, « modifié ailleurs »), dupliquer, exporter / importer, supprimer ; le schéma, la rétention.
   Identifiants du catalogue de `pipeline/pipeline.md`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo } = require('./helpers/app');

describe('Pipelines — CRUD par l’API et données', () => {
  let app; let repoId; let seq = 0;
  const projet = 'grp/crud';

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    await app.configure();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'crud-')));
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
    const r = await app.api('POST', '/api/verifiers', { name: 'crud-lint', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
  after(async () => { if (app) await app.stop(); });

  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: 0, params, ...extra });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  const simple = (texte = 'ok ?') => ({ format: 1, formulaire: [], noeuds: [n('depart', 'declencheur.manuel', 0), n('ok', 'approbation', 1, { texte })], fleches: fl(['depart', 'fait', 'ok']) });
  const nom = (base = 'CRUD') => { seq += 1; return `${base} ${seq}`; };
  const creer = async (definition = simple(), name = nom()) => { const r = await app.api('POST', '/api/pipelines', { name, definition }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

  test('A-CRUD-01 `GET /api/pipeline-node-types` : chaque type, avec champs, entrées, sorties, issues, aide', async () => {
    const r = await app.api('GET', '/api/pipeline-node-types');
    assert.equal(r.status, 200);
    const types = r.body.types.map((x) => x.type);
    for (const attendu of ['declencheur.manuel', 'declencheur.horaire', 'declencheur.evenement', 'declencheur.ticket', 'codage', 'review', 'convergence',
      'codage_local', 'verification', 'diagnostic', 'tests', 'agent', 'git', 'merge_request', 'jira', 'sortie', 'condition', 'approbation', 'a_jour', 'ci', 'pour_chaque']) {
      assert.ok(types.includes(attendu), attendu);
    }
    assert.equal(types.some((x) => x.startsWith('test.')), false, 'aucun nœud de test n’est publié');
    for (const x of r.body.types) {
      for (const cle of ['champs', 'entrees', 'sorties', 'issues']) assert.ok(Array.isArray(x[cle]), `${x.type}.${cle}`);
      assert.ok(x.issues.length >= 1 && x.issues.every((i) => i.cle && ['fin', 'a_toi'].includes(i.sansFleche)), x.type);
      assert.ok(['declencheur', 'operation', 'controle'].includes(x.famille));
      assert.equal(typeof x.aide, 'object');
    }
    const mr = r.body.types.find((x) => x.type === 'merge_request');
    assert.deepEqual(mr.ecritDehors.map((e) => e.valeur).sort(), ['commenter', 'merger', 'prete'], 'ce qui écrit ailleurs est dit, variante par variante');
    assert.deepEqual(r.body.types.find((x) => x.type === 'review').ecritDehors.map((e) => `${e.champ}=${e.valeur}`).sort(), ['publier=lien', 'publier=rapport']);
    assert.equal(r.body.types.find((x) => x.type === 'codage').ecritDehors, true, 'un Codage pousse quelle que soit la valeur choisie : écrit, tout court');
    assert.equal(r.body.types.find((x) => x.type === 'convergence').ecritDehors, true);
    assert.equal(r.body.types.find((x) => x.type === 'agent').ecritDehors, false, 'un agent en mode code commite sans pousser');
    assert.ok(r.body.evenements.includes('mr.created'));
    assert.equal(r.body.format, 1);
  });

  test('A-CRUD-02 créer, relire, lister : la liste porte le dernier lancement', async () => {
    const p = await creer();
    assert.ok(p.uid && p.version === 1 && p.draft === false && p.enabled === false);
    const relu = (await app.api('GET', `/api/pipelines/${p.uid}`)).body;
    assert.deepEqual(relu.definition, p.definition);
    assert.deepEqual(relu.validation, { erreurs: [], avertissements: [] });
    let ligne = (await app.api('GET', '/api/pipelines')).body.pipelines.find((x) => x.uid === p.uid);
    assert.equal(ligne.dernier, null);
    assert.equal(ligne.declencheur, 'declencheur.manuel');
    assert.equal(ligne.automatique, false);
    const run = (await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} })).body;
    ligne = (await app.api('GET', '/api/pipelines')).body.pipelines.find((x) => x.uid === p.uid);
    assert.equal(ligne.dernier.id, run.id);
    assert.equal(ligne.dernier.etat, 'a_toi');
    assert.deepEqual(ligne.dernier.parcours.map((x) => x.cle), ['depart', 'ok']);
    const runs = (await app.api('GET', `/api/pipeline-runs?uid=${p.uid}`)).body;
    assert.equal(runs.total, 1);
    assert.equal((await app.api('GET', '/api/pipeline-runs?etat=a_toi')).body.runs.some((x) => x.id === run.id), true);
    await app.api('POST', `/api/pipeline-runs/${run.id}/stop`);
    assert.equal((await app.api('GET', '/api/pipeline-runs?etat=arrete')).body.runs.some((x) => x.id === run.id), true);
  });

  test('A-CRUD-03 A-CRUD-04 un document invalide s’enregistre en BROUILLON, non lançable ; `validate` ne crée rien', async () => {
    const invalide = simple();
    invalide.noeuds.push(n('verif', 'verification', 2, { verificateurs: [] }));
    invalide.fleches.push({ id: 'f2', de: 'ok', issue: 'continuer', vers: 'verif' });
    const p = await creer(invalide);
    assert.equal(p.draft, true);
    assert.ok(p.validation.erreurs.some((e) => e.cle === 'verif' && e.champ === 'verificateurs'));
    const lance = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} });
    assert.equal(lance.status, 400);
    assert.ok(lance.body.erreurs.length >= 1);
    // A-CRUD-04
    const avant = (await app.api('GET', '/api/pipelines')).body.pipelines.length;
    const v = await app.api('POST', '/api/pipelines/validate', { definition: invalide, name: '' });
    assert.equal(v.status, 200);
    assert.deepEqual(v.body.erreurs.map((e) => e.code).sort(), ['champ-obligatoire', 'nom-vide']);
    assert.equal((await app.api('GET', '/api/pipelines')).body.pipelines.length, avant, 'rien n’est enregistré');
    // Un dépôt et un vérificateur que ce poste ne connaît pas : dits par la validation.
    const inconnus = simple();
    inconnus.noeuds.push(n('verif', 'verification', 2, { verificateurs: ['crud-lint', 'nexiste-pas'] }));
    inconnus.fleches.push({ id: 'f2', de: 'ok', issue: 'continuer', vers: 'verif' });
    const vi = (await app.api('POST', '/api/pipelines/validate', { definition: inconnus })).body;
    assert.deepEqual(vi.erreurs.map((e) => [e.code, e.cle]), [['inconnu-verificateur', 'verif']]);
  });

  test('A-CRUD-05 nom vide ; nom déjà pris → 400', async () => {
    assert.equal((await app.api('POST', '/api/pipelines', { name: '  ', definition: simple() })).status, 400);
    const p = await creer(simple(), 'Nom unique');
    assert.equal((await app.api('POST', '/api/pipelines', { name: 'Nom unique', definition: simple() })).status, 400);
    assert.equal((await app.api('POST', '/api/pipelines', { name: 'nom UNIQUE', definition: simple() })).status, 400, 'sans tenir compte de la casse');
    const autre = await creer();
    assert.equal((await app.api('PUT', `/api/pipelines/${autre.uid}`, { name: 'Nom unique', version: autre.version })).status, 400);
    assert.equal((await app.api('PUT', `/api/pipelines/${p.uid}`, { name: 'Nom unique', version: p.version })).status, 200, 'garder son propre nom est permis');
    const gros = simple();
    for (let i = 0; i < 201; i += 1) gros.noeuds.push(n(`x${i}`, 'approbation', i + 2, { texte: 'x' }));
    assert.equal((await app.api('POST', '/api/pipelines', { name: nom(), definition: gros })).status, 400, '200 nœuds au plus');
  });

  test('A-CRUD-06 enregistrer avec une version lue périmée → 409 « modifié ailleurs »', async () => {
    const p = await creer();
    const un = await app.api('PUT', `/api/pipelines/${p.uid}`, { definition: simple('premier onglet'), version: p.version });
    assert.equal(un.status, 200);
    assert.equal(un.body.version, p.version + 1);
    const deux = await app.api('PUT', `/api/pipelines/${p.uid}`, { definition: simple('second onglet'), version: p.version });
    assert.equal(deux.status, 409);
    assert.equal(deux.body.code, 'MODIFIE_AILLEURS');
    assert.equal(deux.body.version, p.version + 1);
    assert.equal((await app.api('GET', `/api/pipelines/${p.uid}`)).body.definition.noeuds[1].params.texte, 'premier onglet');
  });

  test('A-CRUD-07 dupliquer : copie complète, « (copie) », déclencheur automatique désactivé, aucun lancement', async () => {
    const def = { format: 1, formulaire: [], noeuds: [n('depart', 'declencheur.evenement', 0, { evenement: 'mr.created' }), n('ok', 'approbation', 1, { texte: 'vu ?' })], fleches: fl(['depart', 'fait', 'ok']) };
    const p = await creer(def, 'À dupliquer');
    assert.equal((await app.api('PUT', `/api/pipelines/${p.uid}`, { enabled: true })).body.enabled, true);
    const c = (await app.api('POST', `/api/pipelines/${p.uid}/duplicate`)).body;
    assert.equal(c.name, 'À dupliquer (copie)');
    assert.deepEqual(c.definition, def);
    assert.equal(c.enabled, false, 'deux pipelines identiques ne répondent pas au même événement');
    assert.notEqual(c.uid, p.uid);
    assert.equal((await app.api('GET', `/api/pipeline-runs?uid=${c.uid}`)).body.total, 0);
    const c2 = (await app.api('POST', `/api/pipelines/${p.uid}/duplicate`)).body;
    assert.equal(c2.name, 'À dupliquer (copie) 2');
    await app.api('PUT', `/api/pipelines/${p.uid}`, { enabled: false });
    // Depuis un modèle livré.
    const modeles = (await app.api('GET', '/api/pipeline-models')).body.modeles;
    assert.deepEqual(modeles.map((m) => m.cle), ['ticket-mr', 'mr-review-verif', 'release-nocturne', 'branches-a-jour', 'ci-rouge']);
    const depuis = await app.api('POST', '/api/pipelines', { modele: 'ticket-mr' });
    assert.equal(depuis.status, 200, JSON.stringify(depuis.body));
    assert.equal(depuis.body.draft, true, 'un modèle naît en brouillon : ses vérificateurs sont à choisir');
    assert.equal(depuis.body.definition.noeuds.length, modeles[0].definition.noeuds.length);
    assert.equal((await app.api('POST', '/api/pipelines', { modele: 'inconnu' })).status, 404);
  });

  test('A-CRUD-09 versions : lister, restaurer — la définition restaurée est celle de la version, une nouvelle version est créée', async () => {
    const p = await creer(simple('v1'));
    await app.api('PUT', `/api/pipelines/${p.uid}`, { definition: simple('v2'), version: 1 });
    await app.api('PUT', `/api/pipelines/${p.uid}`, { definition: simple('v3'), version: 2 });
    let versions = (await app.api('GET', `/api/pipelines/${p.uid}/versions`)).body.versions;
    assert.deepEqual(versions.map((v) => v.n), [3, 2, 1]);
    assert.equal((await app.api('GET', `/api/pipelines/${p.uid}/versions/1`)).body.definition.noeuds[1].params.texte, 'v1');
    const r = await app.api('POST', `/api/pipelines/${p.uid}/versions/1/restore`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.definition.noeuds[1].params.texte, 'v1');
    versions = (await app.api('GET', `/api/pipelines/${p.uid}/versions`)).body.versions;
    assert.deepEqual(versions.map((v) => v.n), [4, 3, 2, 1], 'restaurer crée une version, l’historique ne se réécrit pas');
    assert.equal((await app.api('POST', `/api/pipelines/${p.uid}/versions/99/restore`)).status, 404);
    // Renommer sans toucher au dessin ne crée pas de version.
    await app.api('PUT', `/api/pipelines/${p.uid}`, { name: nom('Renommé'), version: 4 });
    assert.equal((await app.api('GET', `/api/pipelines/${p.uid}/versions`)).body.versions.length, 4);
  });

  test('A-CRUD-10 A-CRUD-11 A-CRUD-12 exporter puis importer : dépôts et vérificateurs par clé naturelle ; inconnus → brouillon et liste « à re-choisir » ; fichier qui n’est pas un pipeline', async () => {
    const def = simple();
    def.noeuds.push(n('codage', 'codage', 2, { mode: 'nouvelle', prompt: 'x', push: true, depots: [{ depot: `gitlab:${projet}`, base: 'main', head: 'ai/export' }] }));
    def.noeuds.push(n('verif', 'verification', 3, { verificateurs: ['crud-lint'] }));
    def.fleches.push({ id: 'f2', de: 'ok', issue: 'continuer', vers: 'codage' }, { id: 'f3', de: 'codage', issue: 'fait', vers: 'verif' });
    const p = await creer(def, 'À exporter');
    assert.equal(p.draft, false, JSON.stringify(p.validation));
    const exp = await app.api('GET', `/api/pipelines/${p.uid}/export`);
    assert.equal(exp.status, 200);
    assert.match(exp.headers.get('content-disposition'), /attachment; filename="pipeline-.*\.json"/);
    assert.equal(exp.body.mergerie_pipeline, 1);
    assert.equal(exp.body.name, 'À exporter');
    assert.ok(JSON.stringify(exp.body).includes(`gitlab:${projet}`), 'le dépôt est désigné par sa clé naturelle, pas par un id');
    assert.equal(JSON.stringify(exp.body.definition).includes('"repo_id"'), false);
    // A-CRUD-10 : réimporté, il retrouve dépôt et vérificateur ; le nom déjà pris est décalé.
    const imp = await app.api('POST', '/api/pipelines/import', { document: exp.body });
    assert.equal(imp.status, 200, JSON.stringify(imp.body));
    assert.equal(imp.body.draft, false);
    assert.deepEqual(imp.body.a_rechoisir, []);
    assert.equal(imp.body.name, 'À exporter (copie)');
    assert.deepEqual(imp.body.definition, def);
    assert.equal(imp.body.enabled, false);
    // A-CRUD-11 : un dépôt et un vérificateur inconnus du poste.
    const ailleurs = JSON.parse(JSON.stringify(exp.body));
    ailleurs.name = 'Venu d’ailleurs';
    ailleurs.definition.noeuds.find((x) => x.cle === 'codage').params.depots[0].depot = 'gitlab:autre/poste';
    ailleurs.definition.noeuds.find((x) => x.cle === 'verif').params.verificateurs = ['inconnu-ici'];
    const imp2 = await app.api('POST', '/api/pipelines/import', { document: ailleurs });
    assert.equal(imp2.status, 200, JSON.stringify(imp2.body));
    assert.equal(imp2.body.draft, true);
    assert.deepEqual(imp2.body.a_rechoisir.map((x) => [x.cle, x.champ, x.genre, x.valeur]), [['codage', 'depots', 'depot', 'gitlab:autre/poste'], ['verif', 'verificateurs', 'verificateur', 'inconnu-ici']]);
    // A-CRUD-12
    assert.equal((await app.api('POST', '/api/pipelines/import', { document: { nimporte: 'quoi' } })).status, 400);
    assert.equal((await app.api('POST', '/api/pipelines/import', { document: [1, 2] })).status, 400);
    const futur = JSON.parse(JSON.stringify(exp.body));
    futur.definition.format = 99;
    const r = await app.api('POST', '/api/pipelines/import', { document: futur });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /99/);
  });

  describe('U-DB — schéma et données', () => {
    test('U-DB-01 U-DB-02 base neuve : les cinq tables et `pipeline_run_id` sur task, verification, convergence_run, job ; la tranche se rejoue sans rien perdre', () => {
      const tables = app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'pipeline%' ORDER BY name").all().map((x) => x.name);
      assert.deepEqual(tables, ['pipeline', 'pipeline_run', 'pipeline_run_log', 'pipeline_run_node', 'pipeline_version']);
      const colonne = (t) => app.db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'pipeline_run_id');
      for (const t of ['task', 'verification', 'convergence_run', 'job']) assert.ok(colonne(t), t);
      // U-DB-02 : une base d'avant la tranche — la colonne manque sur `job` —, puis la tranche rejouée.
      const jobs = app.db.prepare('SELECT COUNT(*) n FROM job').get().n;
      const pipelines = app.db.prepare('SELECT COUNT(*) n FROM pipeline').get().n;
      app.db.exec('ALTER TABLE job DROP COLUMN pipeline_run_id');
      assert.equal(colonne('job'), false);
      const tranche = require.resolve('../src/db/schema/31-pipelines.js');
      delete require.cache[tranche];
      // eslint-disable-next-line global-require
      require(tranche);
      assert.ok(colonne('job'), 'la migration rejouée repose la colonne');
      assert.equal(app.db.prepare('SELECT COUNT(*) n FROM job').get().n, jobs, 'rien de perdu');
      assert.equal(app.db.prepare('SELECT COUNT(*) n FROM pipeline').get().n, pipelines);
    });

    test('U-DB-03 la tranche vient après les `CREATE TABLE` qu’elle patche', () => {
      const index = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'index.js'), 'utf8');
      const tranches = [...index.matchAll(/^\s+'(\d\d[a-z]?-[a-z-]+)',$/gm)].map((m) => m[1]);
      // Pas forcément la dernière (32-sem suit) : ce qui compte, c'est qu'elle vienne après les tables qu'elle patche.
      assert.ok(tranches.includes('31-pipelines'), 'la tranche est listée');
      for (const t of ['04-sessions', '07-verification', '01-noyau']) assert.ok(tranches.indexOf(t) < tranches.indexOf('31-pipelines'));
    });

    test('U-DB-04 seul le DESSIN d’un pipeline se partage (et seulement coché) ; versions et lancements restent de poste', () => {
      // eslint-disable-next-line global-require
      const registre = require('../src/data/store-registry');
      const familles = registre.TABLES || registre.tables || registre.FAMILLES || registre;
      const lignes = Array.isArray(familles) ? familles : Object.values(registre).find((v) => Array.isArray(v) && v.some((x) => x && x.table === 'pipeline'));
      for (const t of ['pipeline_version', 'pipeline_run', 'pipeline_run_node', 'pipeline_run_log']) {
        const l = lignes.find((x) => x.table === t);
        assert.ok(l, `${t} est déclarée`);
        assert.equal(l.famille, 'L', `${t} est de poste`);
      }
      const p = lignes.find((x) => x.table === 'pipeline');
      assert.equal(p.famille, 'P');
      assert.deepEqual([...p.locales].sort(), ['enabled', 'shared', 'trigger_json'], 'l’armement et l’état du déclencheur ne voyagent pas');
      assert.equal(p.partageable({ shared: 0, builtin: 0 }), false, 'pas coché : reste sur le poste');
      assert.equal(p.partageable({ shared: 1, builtin: 1 }), false, 'un pipeline livré ne part jamais');
      assert.equal(p.partageable({ shared: 1, builtin: 0 }), true);
    });

    test('U-DB-05 21 enregistrements d’un pipeline : 20 versions gardées, la plus ancienne partie', async () => {
      const p = await creer(simple('v1'));
      for (let i = 2; i <= 21; i += 1) {
        const r = await app.api('PUT', `/api/pipelines/${p.uid}`, { definition: simple(`v${i}`), version: i - 1 });
        assert.equal(r.status, 200, JSON.stringify(r.body));
      }
      const versions = (await app.api('GET', `/api/pipelines/${p.uid}/versions`)).body.versions;
      assert.equal(versions.length, 20);
      assert.deepEqual([versions[0].n, versions[19].n], [21, 2], 'la version 1 est partie');
    });

    test('U-DB-06 rétention : le journal de pipeline d’un lancement terminé plus vieux que la rétention est purgé ; passages et définition restent', async () => {
      // eslint-disable-next-line global-require
      const pipeline = require('../src/jobs/pipeline');
      const p = await creer();
      const run = (await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} })).body;
      await app.api('POST', `/api/pipeline-runs/${run.id}/nodes/ok/answer`, { reponse: 'continuer' });
      assert.ok((await app.api('GET', `/api/pipeline-runs/${run.id}/log`)).body.lignes.length >= 3);
      await app.api('PUT', '/api/config', { retention_days: 30 });
      assert.equal(pipeline.purgerJournaux(), 0, 'un lancement d’aujourd’hui garde son journal');
      const dans60j = new Date(Date.now() + 60 * 86400000);
      assert.ok(pipeline.purgerJournaux(dans60j) >= 3);
      assert.equal((await app.api('GET', `/api/pipeline-runs/${run.id}/log`)).body.lignes.length, 0);
      const v = (await app.api('GET', `/api/pipeline-runs/${run.id}`)).body;
      assert.equal(v.passages.length, 2, 'les passages restent');
      assert.equal(v.definition.noeuds.length, 2, 'la définition figée reste');
      await app.api('PUT', '/api/config', { retention_days: 0 });
      assert.equal(pipeline.purgerJournaux(dans60j), 0, 'sans rétention réglée, rien n’est purgé');
    });

    test('U-DB-07 supprimer un pipeline : ses lancements terminés partent ; les sessions, rapports et vérifications créés RESTENT', async () => {
      const p = await creer();
      const run = (await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} })).body;
      await app.api('POST', `/api/pipeline-runs/${run.id}/nodes/ok/answer`, { reponse: 'continuer' });
      // Une session et une vérification nées de ce lancement.
      const now = new Date().toISOString();
      const taskId = Number(app.db.prepare("INSERT INTO task (repo_id, kind, prompt, branch, status, created_at, updated_at, pipeline_run_id) VALUES (?, 'code', 'p', 'f/x', 'pushed', ?, ?, ?)").run(repoId, now, now, run.id).lastInsertRowid);
      const verifId = Number(app.db.prepare("INSERT INTO verification (verifier_name, status, targets_json, created_at, pipeline_run_id) VALUES ('v', 'done', '[]', ?, ?)").run(now, run.id).lastInsertRowid);
      const r = await app.api('DELETE', `/api/pipelines/${p.uid}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.lancements, 1);
      assert.equal((await app.api('GET', `/api/pipeline-runs/${run.id}`)).status, 404);
      for (const t of ['pipeline_run', 'pipeline_run_node', 'pipeline_run_log']) {
        const col = t === 'pipeline_run' ? 'id' : 'run_id';
        assert.equal(app.db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${col} = ?`).get(run.id).n, 0, t);
      }
      assert.equal(app.db.prepare('SELECT COUNT(*) n FROM pipeline_version WHERE pipeline_uid = ?').get(p.uid).n, 0);
      assert.ok(app.db.prepare('SELECT 1 FROM task WHERE id = ?').get(taskId), 'la session reste');
      assert.ok(app.db.prepare('SELECT 1 FROM verification WHERE id = ?').get(verifId), 'la vérification reste');
      assert.equal((await app.api('GET', '/api/pipeline-origins')).body.sessions[taskId], undefined, 'sans son lancement, la session n’a plus de badge');
    });
  });
});
