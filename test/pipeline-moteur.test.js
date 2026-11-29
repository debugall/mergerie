'use strict';
/* LE MOTEUR DE PIPELINES, EN LIGNE DROITE (lot 1) — avec des nœuds de test dont on décide l'état à la main
   (`helpers/pipeline-noeuds.js`). Ni serveur, ni agent, ni forge : une base jetable et `avancer`.
   Chaque test porte l'identifiant de son cas dans le catalogue de `pipeline/pipeline.md` (U-MOT-…). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { baseJetable, installer } = require('./helpers/pipeline-noeuds');

describe('Moteur de pipelines — ligne droite', () => {
  let dir; let n; let db; let moteur; let actions; let stock; let donnees; let file;
  const droite = [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'fait', 'c']];
  const trois = () => n.creer([['a'], ['b'], ['c']], droite);
  const issues = (run) => n.passages(run).map((p) => `${p.cle}:${p.issue}`).join(' ');
  let depotId;

  before(() => {
    dir = baseJetable();
    n = installer();
    ({ moteur, actions, stock, donnees } = n.pipeline);
    // eslint-disable-next-line global-require
    db = require('../src/db');
    // eslint-disable-next-line global-require
    file = require('../src/jobs/file');
    depotId = db.prepare("INSERT INTO repo (project, url, enabled, created_at, forge) VALUES ('grp/app', 'https://exemple.invalid/grp/app.git', 1, ?, 'gitlab')").run(new Date().toISOString()).lastInsertRowid;
  });
  after(async () => {
    await moteur.repos();
    stock.horloge.maintenant = () => new Date();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
  });

  test('U-MOT-01 ligne droite de trois nœuds : trois passages dans l’ordre, lancement terminé', async () => {
    n.vider();
    const { uid } = trois();
    for (const c of ['a', 'b', 'c']) n.programmer(c, { issue: 'fait' });
    const run = await n.lancer(uid);
    assert.equal(issues(run), 'depart:fait a:fait b:fait c:fait');
    const v = n.vue(run);
    assert.equal(v.etat, 'termine');
    assert.equal(v.outcome, 'vert');
    assert.ok(v.finished_at);
  });

  test('U-MOT-02 `demarrer` est appelé une fois par passage, avec les entrées résolues, gardées dans le passage', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b', 'test.etape', { texte: 'reçu : {{a.valeur}}' }]], [['depart', 'fait', 'a'], ['a', 'fait', 'b']]);
    n.programmer('a', { issue: 'fait', sorties: { valeur: 'A' } });
    const run = await n.lancer(uid);
    const appelsB = n.appels.demarrer.filter((x) => x.cle === 'b');
    assert.equal(appelsB.length, 1);
    assert.equal(appelsB[0].params.texte, 'reçu : A');
    assert.equal(n.passages(run, 'b')[0].params.texte, 'reçu : A', 'inputs_json garde les entrées résolues');
    assert.equal(n.appels.demarrer.filter((x) => x.cle === 'a').length, 1);
  });

  test('U-MOT-03 un passage actif n’a ni issue ni sorties ; terminé, ils sont figés', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    const run = await n.lancer(uid);
    let p = n.passages(run, 'a')[0];
    assert.equal(p.issue, null);
    assert.equal(p.sorties, null);
    n.finir('a', 'fait', { valeur: 'v1' });
    await n.avancer(run);
    p = n.passages(run, 'a')[0];
    assert.equal(p.issue, 'fait');
    assert.equal(p.sorties.valeur, 'v1');
    // L'objet change ensuite (la session relancée trois jours plus tard) : le passage ne se réécrit pas.
    n.finir('a', 'echec', { valeur: 'v2' });
    await n.avancer(run);
    p = n.passages(run, 'a')[0];
    assert.equal(p.issue, 'fait');
    assert.equal(p.sorties.valeur, 'v1');
  });

  test('U-MOT-04 `avancer` deux fois de suite : aucun passage en double, aucun `demarrer` de plus', async () => {
    n.vider();
    const { uid } = trois();
    const run = await n.lancer(uid);
    await n.avancer(run);
    await n.avancer(run);
    assert.equal(issues(run), 'depart:fait a:null');
    assert.equal(n.appels.demarrer.length, 1);
  });

  test('U-MOT-05 deux `avancer` en même temps sur le même lancement : sérialisées, un seul passage par nœud', async () => {
    n.vider();
    const { uid } = trois();
    n.programmer('a', { issue: 'fait' });
    const run = actions.lancer(uid, {});
    await Promise.all([moteur.avancer(run), moteur.avancer(run), moteur.avancer(run)]);
    await moteur.repos();
    assert.equal(issues(run), 'depart:fait a:fait b:null');
    assert.equal(n.appels.demarrer.filter((x) => x.cle === 'b').length, 1);
  });

  test('U-MOT-06 dix nœuds instantanés à la suite sont résolus en un seul appel', async () => {
    n.vider();
    const cles = Array.from({ length: 10 }, (_, i) => `n${i}`);
    const fleches = cles.map((c, i) => [i ? cles[i - 1] : 'depart', 'fait', c]);
    const { uid } = n.creer(cles.map((c) => [c]), fleches);
    for (const c of cles) n.programmer(c, { issue: 'fait' });
    const run = actions.lancer(uid, {});
    await moteur.avancer(run);
    assert.equal(n.passages(run).length, 11);
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-07 une issue sans flèche déclarée « fin » : la branche s’arrête, lancement terminé', async () => {
    n.vider();
    const { uid } = trois();
    n.programmer('a', { issue: 'autre' });
    const run = await n.lancer(uid);
    assert.equal(issues(run), 'depart:fait a:autre');
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-08 une issue `échec` sans flèche : lancement « à toi », raison = le nœud', async () => {
    n.vider();
    const { uid } = trois();
    n.programmer('a', { issue: 'echec' });
    const run = await n.lancer(uid);
    const v = n.vue(run);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi.length, 1);
    assert.equal(v.a_toi[0].cle, 'a');
    assert.equal(v.a_toi[0].code, 'echec');
    assert.deepEqual(v.a_toi[0].actions, ['rejouer', 'passer']);
    assert.equal(v.finished_at, null);
  });

  test('U-MOT-09 une issue `échec` reliée : la flèche est suivie ; à la fin « terminé avec des échecs suivis »', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'echec', 'b']]);
    n.programmer('a', { issue: 'echec' });
    n.programmer('b', { issue: 'fait' });
    const run = await n.lancer(uid);
    assert.equal(issues(run), 'depart:fait a:echec b:fait');
    const v = n.vue(run);
    assert.equal(v.etat, 'termine');
    assert.equal(v.outcome, 'avec_echecs');
  });

  test('U-MOT-10 `demarrer` lève : passage « à toi » avec le message, aucune exception ne sort du moteur', async () => {
    n.vider();
    const { uid } = trois();
    n.programmer('a', { leve: 'dépôt disparu' });
    const run = await n.lancer(uid);
    const v = n.vue(run);
    assert.equal(v.etat, 'a_toi');
    assert.match(v.a_toi[0].raison, /dépôt disparu/);
    assert.equal(n.passages(run, 'a')[0].issue, null);
  });

  test('U-MOT-11 passage écrit sans référence (panne entre les deux écritures) : « à toi : démarrage interrompu », `demarrer` n’est pas rappelé', async () => {
    n.vider();
    const { uid } = trois();
    n.programmer('a', { issue: 'fait' });
    const run = await n.lancer(uid);          // b est actif, avec sa référence
    // On simule la panne : un passage de `c` écrit, sans référence, comme si le serveur était tombé avant `demarrer`.
    stock.creerPassage({ runId: run, cle: 'c', tour: 1, entrees: {}, params: {}, via: [] });
    const avant = n.appels.demarrer.length;
    await n.avancer(run);
    const v = n.vue(run);
    const atoi = v.a_toi.find((x) => x.cle === 'c');
    assert.ok(atoi, 'le passage sans référence attend quelqu’un');
    assert.equal(atoi.code, 'erreur');
    assert.equal(n.appels.demarrer.length, avant, '`demarrer` n’est pas rappelé');
    assert.deepEqual(atoi.actions, ['rejouer', 'passer']);
  });

  test('U-MOT-12 l’état d’un lancement se déduit : en cours, à toi, terminé, arrêté', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    const run = await n.lancer(uid);
    assert.equal(n.vue(run).etat, 'en_cours');
    n.poser('a', { etat: 'a_toi', raison: 'question' });
    await n.avancer(run);
    assert.equal(n.vue(run).etat, 'a_toi');
    await actions.arreter(run);
    assert.equal(n.vue(run).etat, 'arrete');
    await actions.reprendre(run);
    n.finir('a');
    await n.avancer(run);
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-13 arrêter : `arreter` sur chaque passage actif, `stopped_at` posé, plus aucune flèche suivie', async () => {
    n.vider();
    const { uid } = trois();
    const run = await n.lancer(uid);
    await actions.arreter(run);
    assert.deepEqual(n.appels.arreter.map((x) => x.cle), ['a']);
    assert.ok(stock.lireRun(run).stopped_at);
    n.finir('a');
    await n.avancer(run);
    assert.equal(issues(run), 'depart:fait a:null', 'rien n’avance sur un lancement arrêté');
    await assert.rejects(() => actions.arreter(run), (e) => e.status === 409);
  });

  test('U-MOT-14 arrêter quand le job est déjà fini : accepté, pas d’erreur', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    const run = await n.lancer(uid);
    const type = n.pipeline.catalogue.declaration('test.etape');
    const origine = type.arreter;
    type.arreter = () => { const e = new Error('rien à arrêter'); e.code = 'BUSY'; throw e; };
    try { await actions.arreter(run); } finally { type.arreter = origine; }
    assert.equal(n.vue(run).etat, 'arrete');
  });

  test('U-MOT-15 reprendre après un arrêt : `stopped_at` effacé, le passage arrêté est « à toi : arrêté »', async () => {
    n.vider();
    const { uid } = trois();
    const run = await n.lancer(uid);
    await actions.arreter(run);
    n.poser('a', { etat: 'a_toi', raison: 'arrêté', code: 'arrete', actions: ['rejouer', 'passer'] });
    await actions.reprendre(run);
    const v = n.vue(run);
    assert.equal(stock.lireRun(run).stopped_at, null);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].code, 'arrete');
    await assert.rejects(() => actions.reprendre(run), (e) => e.status === 409, 'reprendre ce qui n’est pas arrêté est refusé');
  });

  test('U-MOT-16 rejouer un nœud : nouveau passage tour + 1, entrées recalculées, l’aval est rejoué, les anciens passages restent', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b', 'test.etape', { texte: '{{a.valeur}}' }]], [['depart', 'fait', 'a'], ['a', 'fait', 'b']]);
    let tourA = 0;
    n.programmer('a', () => { tourA += 1; return { issue: 'fait', sorties: { valeur: `A${tourA}` } }; });
    n.programmer('b', { issue: 'echec' });
    const run = await n.lancer(uid);
    assert.equal(n.vue(run).etat, 'a_toi');
    n.programmer('b', { issue: 'fait' });
    await actions.rejouer(run, 'a');
    await moteur.repos();
    assert.equal(issues(run), 'depart:fait a:fait b:echec a:fait b:fait');
    const pa = n.passages(run, 'a');
    assert.deepEqual(pa.map((p) => p.tour), [1, 2]);
    assert.equal(n.passages(run, 'b')[1].params.texte, 'A2', 'l’aval lit les sorties fraîches');
    assert.equal(n.vue(run).etat, 'termine');
    await assert.rejects(() => actions.rejouer(run, 'a'), (e) => e.status === 409, 'un lancement terminé ne se rejoue plus');
  });

  test('U-MOT-17 passer un nœud en échec : première issue suivie, sorties absentes', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b']]);
    n.programmer('a', { issue: 'echec', sorties: { valeur: 'ne doit pas rester' } });
    n.programmer('b', { issue: 'fait' });
    const run = await n.lancer(uid);
    await actions.passer(run, 'a');
    await moteur.repos();
    const a = n.passages(run, 'a')[0];
    assert.equal(a.issue, 'fait');
    assert.equal(a.statut, 'saute');
    assert.equal(a.sorties.valeur, undefined);
    assert.equal(issues(run), 'depart:fait a:fait b:fait');
  });

  test('U-MOT-18 répondre à un nœud « à toi » : l’adaptateur reçoit la réponse, le lancement repart', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b']]);
    n.programmer('b', { issue: 'fait' });
    const run = await n.lancer(uid);
    n.poser('a', { etat: 'a_toi', raison: 'une question' });
    await n.avancer(run);
    await actions.repondre(run, 'a', { texte: 'ma réponse' });
    await moteur.repos();
    assert.deepEqual(n.appels.repondre, [{ cle: 'a', reponse: { texte: 'ma réponse' } }]);
    assert.equal(n.passages(run, 'a')[0].sorties.valeur, 'ma réponse');
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-19 l’objet d’un passage actif a disparu : « à toi : l’objet n’existe plus »', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    const run = await n.lancer(uid);
    n.poser('a', { etat: 'a_toi', raison: 'l’objet de ce nœud n’existe plus', code: 'disparu', actions: ['rejouer'] });
    await n.avancer(run);
    const v = n.vue(run);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].code, 'disparu');
    assert.deepEqual(v.a_toi[0].actions, ['rejouer']);
  });

  test('U-MOT-20 le périmètre par défaut d’un nœud est celui du nœud d’où vient la flèche', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b']],
      { formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }] });
    n.programmer('a', { issue: 'fait' });
    const run = await n.lancer(uid, { depots: [{ repo_id: depotId, base: 'main', head: 'feature/x' }] });
    const attendu = [{ repo_id: Number(depotId), base: 'main', head: 'feature/x', head_sha: null }];
    assert.deepEqual(n.passages(run, 'a')[0].entrees.perimetre, attendu);
    assert.deepEqual(n.passages(run, 'b')[0].entrees.perimetre, attendu, 'il traverse un nœud qui n’en rend pas');
  });

  test('U-MOT-21 nœud désactivé : sauté, première issue suivie, le périmètre traverse', async () => {
    n.vider();
    const { uid } = n.creer([['a', 'test.etape', {}, { inactif: true }], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b']],
      { formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: false }] });
    n.programmer('b', { issue: 'fait' });
    const run = await n.lancer(uid, { depots: [{ repo_id: depotId, base: 'main', head: 'feature/y' }] });
    const a = n.passages(run, 'a')[0];
    assert.equal(a.statut, 'saute');
    assert.equal(a.issue, 'fait');
    assert.equal(n.appels.demarrer.filter((x) => x.cle === 'a').length, 0, 'un nœud sauté ne démarre pas');
    assert.equal(n.passages(run, 'b')[0].entrees.perimetre[0].head, 'feature/y');
    assert.equal(n.vue(run).noeuds.a.etat, 'saute');
  });

  test('U-MOT-22 délai maximal dépassé (horloge injectée) : `arreter` appelé, issue `échec`, raison « délai dépassé »', async () => {
    n.vider();
    const { uid } = n.creer([['a', 'test.etape', {}, { delai_min: 5 }]], [['depart', 'fait', 'a']]);
    const t0 = Date.now();
    stock.horloge.maintenant = () => new Date(t0);
    const run = await n.lancer(uid);
    stock.horloge.maintenant = () => new Date(t0 + 4 * 60000);
    await n.avancer(run);
    assert.equal(n.passages(run, 'a')[0].issue, null, 'sous le délai : rien');
    stock.horloge.maintenant = () => new Date(t0 + 6 * 60000);
    await n.avancer(run);
    stock.horloge.maintenant = () => new Date();
    const a = n.passages(run, 'a')[0];
    assert.equal(a.issue, 'echec');
    assert.ok(a.sorties.raison, 'la raison du dépassement est gardée');
    assert.deepEqual(n.appels.arreter.map((x) => x.cle), ['a']);
  });

  test('U-MOT-23 `jobFini` : un passage actif porte ce job → `avancer` planifiée pour ce lancement seulement', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    const autre = n.creer([['a']], [['depart', 'fait', 'a']]);
    const jobId = Number(db.prepare("INSERT INTO job (kind, status, total, done_count, message, started_at) VALUES ('task', 'done', 1, 1, '', ?)").run(new Date().toISOString()).lastInsertRowid);
    n.programmer('a', (ctx) => (ctx.run.pipeline_uid === uid ? { jobs: [jobId] } : {}));
    const run = await n.lancer(uid);
    const run2 = await n.lancer(autre.uid);
    assert.equal(db.prepare('SELECT pipeline_run_id FROM job WHERE id = ?').get(jobId).pipeline_run_id, run);
    n.finir('a');
    assert.deepEqual(moteur.jobFini(jobId), [run]);
    await moteur.repos();
    assert.equal(n.vue(run).etat, 'termine');
    assert.ok(run2 !== run);
  });

  test('U-MOT-24 `jobFini` sans aucun lancement actif : aucune écriture, aucune erreur', async () => {
    const jobId = Number(db.prepare("INSERT INTO job (kind, status, total, done_count, message, started_at) VALUES ('task', 'done', 1, 1, '', ?)").run(new Date().toISOString()).lastInsertRowid);
    const avant = db.prepare('SELECT COUNT(*) n FROM pipeline_run_log').get().n;
    assert.deepEqual(moteur.jobFini(jobId), []);
    assert.deepEqual(moteur.jobFini(987654321), []);
    await moteur.repos();
    assert.equal(db.prepare('SELECT COUNT(*) n FROM pipeline_run_log').get().n, avant);
  });

  test('U-MOT-25 le moteur lève dans `jobFini` : la file ne voit rien', () => {
    const leve = () => { throw new Error('moteur défaillant'); };
    file.surFinDeJob(leve);
    assert.doesNotThrow(() => file.notifierFinDeJob(1));
    assert.doesNotThrow(() => moteur.jobFini({ pas: 'un id' }));
  });

  test('U-MOT-26 `tick` : un nœud a changé d’état sans job (réponse donnée ailleurs) → rattrapé au tick', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    const run = await n.lancer(uid);
    n.finir('a');
    assert.equal(n.passages(run, 'a')[0].issue, null);
    await moteur.tick();
    assert.equal(n.passages(run, 'a')[0].issue, 'fait');
  });

  test('U-MOT-27 au démarrage du serveur, chaque lancement non terminé est réévalué une fois', async () => {
    n.vider();
    const un = n.creer([['a']], [['depart', 'fait', 'a']]);
    const deux = n.creer([['a']], [['depart', 'fait', 'a']]);
    const r1 = await n.lancer(un.uid);
    const r2 = await n.lancer(deux.uid);
    n.finir('a');
    const avant = n.appels.etat.length;
    await moteur.demarrage();
    assert.equal(n.vue(r1).etat, 'termine');
    assert.equal(n.vue(r2).etat, 'termine');
    assert.ok(n.appels.etat.length > avant);
  });

  test('U-MOT-28 le journal de pipeline : entrées résolues, objet créé, issue, flèche suivie', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b']],
      { formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }] });
    const run = await n.lancer(uid, { depots: [{ repo_id: depotId, base: 'main', head: 'feature/journal' }] });
    n.finir('a');
    await n.avancer(run);
    const lignes = db.prepare('SELECT node_key, tour, texte FROM pipeline_run_log WHERE run_id = ? ORDER BY id').all(run);
    const deA = lignes.filter((l) => l.node_key === 'a').map((l) => l.texte);
    assert.ok(deA.length >= 4, `une ligne par étape du nœud (${deA.length})`);
    assert.ok(deA.some((x) => x.includes('feature/journal')), 'les entrées résolues sont dites');
    assert.ok(lignes.every((l) => l.texte.length > 0));
    // L'ordre : le départ, puis `a` démarre, se termine, sa flèche est suivie, puis `b` démarre.
    const ordre = lignes.map((l) => l.node_key);
    assert.ok(ordre.indexOf('a') < ordre.indexOf('b'));
  });

  test('U-MOT-29 la définition est figée au lancement : modifier ou supprimer le pipeline ne change pas un lancement en cours', async () => {
    n.vider();
    const { uid, definition } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b']]);
    const run = await n.lancer(uid);
    // On retire `b` du pipeline enregistré.
    const sansB = { ...definition, noeuds: definition.noeuds.filter((x) => x.cle !== 'b'), fleches: definition.fleches.filter((f) => f.vers !== 'b') };
    donnees.enregistrer(uid, { definition: sansB });
    n.programmer('b', { issue: 'fait' });
    n.finir('a');
    await n.avancer(run);
    assert.equal(issues(run), 'depart:fait a:fait b:fait', 'le lancement suit la définition de son départ');
    assert.equal(n.vue(run).definition.noeuds.length, 3);
  });

  test('U-MOT-30 même pipeline, mêmes entrées, un lancement déjà en cours : refus, avec l’id de celui qui tourne', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    const run = await n.lancer(uid);
    assert.throws(() => actions.lancer(uid, {}), (e) => e.status === 409 && e.code === 'DEJA_EN_COURS' && e.extra.run_id === run);
    n.finir('a');
    await n.avancer(run);
    const suivant = await n.lancer(uid);
    assert.ok(suivant > run, 'terminé, le même lancement repart');
  });

  test('U-MOT-31 nœud en plusieurs temps : `etat` dit « suite », le moteur appelle `poursuivre`, un seul passage', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a']]);
    n.programmer('a', { state: { temps: 0 } });
    n.poser('a', (p) => ((p.state && p.state.temps >= 2) ? { etat: 'fini', issue: 'fait', sorties: { valeur: `temps ${p.state.temps}` } } : { etat: 'suite' }));
    const run = await n.lancer(uid);
    const pa = n.passages(run, 'a');
    assert.equal(pa.length, 1);
    assert.equal(pa[0].state.temps, 2);
    assert.equal(pa[0].sorties.valeur, 'temps 2');
    assert.equal(n.appels.poursuivre.length, 2);
  });
});
