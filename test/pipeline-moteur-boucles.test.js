'use strict';
/* LE MOTEUR DE PIPELINES : embranchements, jonctions, boucles, pauses, relance, « Pour chaque » (lots 2 à 4)
   — avec des nœuds de test dont on décide l'état à la main. Identifiants : U-MOT-32 à U-MOT-54. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { baseJetable, installer } = require('./helpers/pipeline-noeuds');

describe('Moteur de pipelines — embranchements et boucles', () => {
  let dir; let n; let db; let moteur; let actions; let stock; let declencheurs;
  let depotA; let depotB; let depotC;
  const issues = (run) => n.passages(run).map((p) => `${p.cle}:${p.issue}`).join(' ');
  const tours = (run, cle) => n.passages(run, cle).map((p) => p.tour);
  const formDepots = { formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: false }] };

  before(() => {
    dir = baseJetable();
    n = installer();
    ({ moteur, actions, stock, declencheurs } = n.pipeline);
    // eslint-disable-next-line global-require
    db = require('../src/db');
    const depot = (projet) => Number(db.prepare("INSERT INTO repo (project, url, enabled, created_at, forge) VALUES (?, ?, 1, ?, 'gitlab')")
      .run(projet, `https://exemple.invalid/${projet}.git`, new Date().toISOString()).lastInsertRowid);
    depotA = depot('grp/a'); depotB = depot('grp/b'); depotC = depot('grp/c');
  });
  after(async () => {
    await moteur.repos();
    stock.horloge.maintenant = () => new Date();
    moteur.reglages.maxPassages = moteur.MAX_PASSAGES;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
  });

  test('U-MOT-32 deux flèches depuis la même issue : deux nœuds démarrés ensemble', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b'], ['c']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['a', 'fait', 'c']]);
    n.programmer('a', { issue: 'fait' });
    const run = await n.lancer(uid);
    assert.equal(issues(run), 'depart:fait a:fait b:null c:null');
    assert.equal(n.vue(run).etat, 'en_cours');
  });

  test('U-MOT-33 jonction : deux branches arrivent sur un nœud, il attend la seconde et démarre une fois', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b'], ['c'], ['j']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['a', 'fait', 'c'], ['b', 'fait', 'j'], ['c', 'fait', 'j']]);
    n.programmer('a', { issue: 'fait' });
    const run = await n.lancer(uid);
    n.finir('b');
    await n.avancer(run);
    assert.equal(n.passages(run, 'j').length, 0, 'la jonction attend la branche encore active');
    assert.equal(n.vue(run).noeuds.j.attend, true);
    n.finir('c');
    await n.avancer(run);
    assert.equal(n.passages(run, 'j').length, 1);
    assert.equal(n.passages(run, 'j')[0].via.length, 2, 'les deux flèches l’ont activé');
  });

  test('U-MOT-34 jonction : une des deux branches n’est pas prise (Condition) → pas d’attente', async () => {
    n.vider();
    const { uid } = n.creer(
      [['a'], ['si', 'condition', { regle: { tous: [{ gauche: 'a.note', op: '>=', droite: 8 }] } }], ['b'], ['c'], ['j']],
      [['depart', 'fait', 'a'], ['a', 'fait', 'si'], ['si', 'oui', 'b'], ['si', 'non', 'c'], ['b', 'fait', 'j'], ['c', 'fait', 'j']],
    );
    n.programmer('a', { issue: 'fait', sorties: { note: 9 } });
    n.programmer('b', { issue: 'fait' });
    n.programmer('j', { issue: 'fait' });
    const run = await n.lancer(uid);
    assert.equal(issues(run), 'depart:fait a:fait si:oui b:fait j:fait');
    assert.equal(n.vue(run).noeuds.c.etat, 'a_venir');
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-35 jonction : une branche est « à toi » → le nœud attend, le lancement est « à toi »', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b'], ['c'], ['j']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['a', 'fait', 'c'], ['b', 'fait', 'j'], ['c', 'fait', 'j']]);
    n.programmer('a', { issue: 'fait' });
    n.programmer('b', { issue: 'fait' });
    n.programmer('c', { issue: 'echec' });
    const run = await n.lancer(uid);
    assert.equal(n.passages(run, 'j').length, 0);
    assert.equal(n.vue(run).etat, 'a_toi');
    // On passe la branche en échec : sa première issue est suivie, la jonction démarre.
    n.programmer('j', { issue: 'fait' });
    await actions.passer(run, 'c');
    await moteur.repos();
    assert.equal(n.passages(run, 'j').length, 1);
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-36 les périmètres de deux branches sont réunis par dépôt ; le même dépôt avec deux `head` → « à toi »', async () => {
    n.vider();
    const fleches = [['depart', 'fait', 'a'], ['depart', 'fait', 'b'], ['a', 'fait', 'j'], ['b', 'fait', 'j']];
    const { uid } = n.creer([['a'], ['b'], ['j']], fleches);
    n.programmer('a', { issue: 'fait', sorties: { perimetre: [{ repo_id: depotA, base: 'main', head: 'f/a', head_sha: 'a1' }] } });
    n.programmer('b', { issue: 'fait', sorties: { perimetre: [{ repo_id: depotB, base: 'main', head: 'f/b', head_sha: 'b1' }] } });
    const run = await n.lancer(uid);
    assert.deepEqual(n.passages(run, 'j')[0].entrees.perimetre.map((p) => p.repo_id).sort(), [depotA, depotB].sort());
    // Le même dépôt, deux branches différentes : on ne choisit pas à la place de l'utilisateur.
    const deux = n.creer([['a'], ['b'], ['j']], fleches);
    n.programmer('b', { issue: 'fait', sorties: { perimetre: [{ repo_id: depotA, base: 'main', head: 'f/autre', head_sha: 'x' }] } });
    const run2 = await n.lancer(deux.uid);
    const v = n.vue(run2);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].cle, 'j');
    assert.equal(n.appels.demarrer.filter((x) => x.cle === 'j' && x.runId === run2).length, 0);
  });

  test('U-MOT-37 boucle ×3 : le nœud visé passe aux tours 1 à 4 ; compteur 3/3', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'echec', 'a', { max: 3 }]]);
    n.programmer('a', { issue: 'fait' });
    n.programmer('b', { issue: 'echec' });
    const run = await n.lancer(uid);
    assert.deepEqual(tours(run, 'a'), [1, 2, 3, 4]);
    assert.deepEqual(tours(run, 'b'), [1, 2, 3, 4]);
    const v = n.vue(run);
    assert.deepEqual({ emprunts: v.fleches.f3.emprunts, max: v.fleches.f3.max }, { emprunts: 3, max: 3 });
  });

  test('U-MOT-38 compteur épuisé, `epuisee` reliée : ce nœud démarre', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b'], ['plan_b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'echec', 'a', { max: 1, epuisee: 'plan_b' }]]);
    n.programmer('a', { issue: 'fait' });
    n.programmer('b', { issue: 'echec' });
    n.programmer('plan_b', { issue: 'fait' });
    const run = await n.lancer(uid);
    assert.deepEqual(tours(run, 'a'), [1, 2]);
    assert.equal(n.passages(run, 'plan_b').length, 1);
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-39 compteur épuisé, non relié : « à toi : n passes sans y arriver »', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'echec', 'a', { max: 2 }]]);
    n.programmer('a', { issue: 'fait' });
    n.programmer('b', { issue: 'echec' });
    const run = await n.lancer(uid);
    const v = n.vue(run);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].code, 'epuisee');
    assert.equal(v.a_toi[0].fleche, 'f3');
    assert.deepEqual(v.a_toi[0].actions, ['accorder']);
  });

  test('U-MOT-40 accorder une passe : le compteur admet un passage de plus, pour ce lancement seulement', async () => {
    n.vider();
    const { uid, definition } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'echec', 'a', { max: 1 }]]);
    n.programmer('a', { issue: 'fait' });
    n.programmer('b', { issue: 'echec' });
    const run = await n.lancer(uid);
    assert.deepEqual(tours(run, 'a'), [1, 2]);
    await actions.accorder(run, 'f3');
    await moteur.repos();
    assert.deepEqual(tours(run, 'a'), [1, 2, 3]);
    const v = n.vue(run);
    assert.equal(v.fleches.f3.max, 2);
    assert.equal(v.a_toi[0].code, 'epuisee', 'épuisée de nouveau');
    assert.equal(definition.fleches[2].max, 1, 'le pipeline enregistré garde son nombre');
    assert.equal(v.definition.fleches[2].max, 1);
    await assert.rejects(() => actions.accorder(run, 'f1'), (e) => e.status === 409);
  });

  test('U-MOT-41 flèche d’un nœud vers lui-même, ×2 : rejoué deux fois, puis épuisée', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a'], ['a', 'echec', 'a', { max: 2 }]]);
    n.programmer('a', { issue: 'echec' });
    const run = await n.lancer(uid);
    assert.deepEqual(tours(run, 'a'), [1, 2, 3]);
    assert.equal(n.vue(run).a_toi[0].code, 'epuisee');
  });

  test('U-MOT-42 deux boucles imbriquées : compteurs indépendants, par flèche', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b'], ['c']],
      [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'fait', 'c'], ['c', 'echec', 'b', { max: 2 }], ['c', 'autre', 'a', { max: 1 }]]);
    n.programmer('a', { issue: 'fait' });
    n.programmer('b', { issue: 'fait' });
    // c : deux fois `échec` (boucle intérieure), puis `autre` (boucle extérieure), puis `fait`.
    const suite = ['echec', 'echec', 'autre', 'fait'];
    n.programmer('c', (ctx) => ({ issue: suite[ctx.tour - 1] || 'fait' }));
    const run = await n.lancer(uid);
    const v = n.vue(run);
    assert.equal(v.fleches.f4.emprunts, 2);
    assert.equal(v.fleches.f5.emprunts, 1);
    assert.deepEqual(tours(run, 'c'), [1, 2, 3, 4]);
    assert.deepEqual(tours(run, 'a'), [1, 2]);
    assert.equal(v.etat, 'termine');
  });

  test('U-MOT-43 la boucle rejoue tout l’aval avec les sorties fraîches', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b', 'test.etape', { texte: 'vu {{a.valeur}} au tour {{a.tour}}' }]],
      [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'echec', 'a', { max: 2 }]]);
    n.programmer('a', (ctx) => ({ issue: 'fait', sorties: { valeur: `A${ctx.tour}` } }));
    n.programmer('b', (ctx) => ({ issue: ctx.tour < 3 ? 'echec' : 'fait' }));
    const run = await n.lancer(uid);
    assert.deepEqual(n.passages(run, 'b').map((p) => p.params.texte), ['vu A1 au tour 1', 'vu A2 au tour 2', 'vu A3 au tour 3']);
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-44 l’état interne d’un nœud au tour 2 retrouve celui du tour 1', async () => {
    n.vider();
    const { uid } = n.creer([['a']], [['depart', 'fait', 'a'], ['a', 'echec', 'a', { max: 2 }]]);
    n.programmer('a', (ctx) => {
      const avant = ctx.etatPrecedent() || { n: 0, branche: null };
      return { issue: ctx.tour < 3 ? 'echec' : 'fait', state: { n: avant.n + 1, branche: avant.branche || 'tests/session-1' } };
    });
    const run = await n.lancer(uid);
    assert.deepEqual(n.passages(run, 'a').map((p) => p.state), [
      { n: 1, branche: 'tests/session-1' }, { n: 2, branche: 'tests/session-1' }, { n: 3, branche: 'tests/session-1' },
    ]);
  });

  test('U-MOT-45 flèche en pause `minutes` (horloge injectée) : suivie à l’échéance, par le tick ; pas avant', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b', { pause: { minutes: 10 } }]]);
    n.programmer('a', { issue: 'fait' });
    const t0 = Date.now();
    stock.horloge.maintenant = () => new Date(t0);
    const run = await n.lancer(uid);
    assert.equal(n.passages(run, 'b').length, 0);
    assert.equal(n.vue(run).etat, 'en_cours', 'une pause n’est pas un « à toi »');
    stock.horloge.maintenant = () => new Date(t0 + 9 * 60000);
    await moteur.tick();
    assert.equal(n.passages(run, 'b').length, 0, 'pas avant l’échéance');
    stock.horloge.maintenant = () => new Date(t0 + 11 * 60000);
    await moteur.tick();
    stock.horloge.maintenant = () => new Date();
    assert.equal(n.passages(run, 'b').length, 1);
  });

  test('U-MOT-46 flèche en pause `confirmer` : « à toi » sur la flèche ; confirmée, elle est suivie', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b', { pause: { confirmer: true } }]]);
    n.programmer('a', { issue: 'fait' });
    const run = await n.lancer(uid);
    const v = n.vue(run);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].genre, 'fleche');
    assert.equal(v.a_toi[0].fleche, 'f2');
    assert.equal(n.passages(run, 'b').length, 0);
    await actions.confirmer(run, 'f2');
    await moteur.repos();
    assert.equal(n.passages(run, 'b').length, 1);
    await assert.rejects(() => actions.confirmer(run, 'f2'), (e) => e.status === 409);
  });

  test('U-MOT-47 flèche désactivée : jamais suivie ; son issue se comporte comme sans flèche', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b', { inactive: true }]]);
    n.programmer('a', { issue: 'fait' });
    const run = await n.lancer(uid);
    assert.equal(n.passages(run, 'b').length, 0);
    assert.equal(n.vue(run).etat, 'termine');
    // Sur une issue « à toi » : l'issue attend quelqu'un, comme sans flèche.
    const deux = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'echec', 'b', { inactive: true }]]);
    n.programmer('a', { issue: 'echec' });
    const run2 = await n.lancer(deux.uid);
    assert.equal(n.vue(run2).etat, 'a_toi');
  });

  test('U-MOT-48 plafond global de passages : « à toi », plus rien ne démarre', async () => {
    n.vider();
    moteur.reglages.maxPassages = 6;
    try {
      const { uid } = n.creer([['a'], ['b']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'echec', 'a', { max: 20 }]]);
      n.programmer('a', { issue: 'fait' });
      n.programmer('b', { issue: 'echec' });
      const run = await n.lancer(uid);
      const v = n.vue(run);
      assert.equal(n.passages(run).length, 6);
      assert.equal(v.etat, 'a_toi');
      assert.equal(v.a_toi.some((x) => x.code === 'plafond'), true);
      const avant = n.appels.demarrer.length;
      await n.avancer(run);
      assert.equal(n.appels.demarrer.length, avant);
    } finally { moteur.reglages.maxPassages = moteur.MAX_PASSAGES; }
  });

  test('U-MOT-49 modifier la suite : un nœud déjà parti est refusé ; un nœud pas encore parti est accepté, la suite suit le nouveau dessin', async () => {
    n.vider();
    const { uid, definition } = n.creer([['a'], ['b', 'test.etape', { texte: 'avant' }]], [['depart', 'fait', 'a'], ['a', 'fait', 'b']]);
    const run = await n.lancer(uid);
    const touche = JSON.parse(JSON.stringify(definition));
    touche.noeuds.find((x) => x.cle === 'a').params = { texte: 'modifié' };
    await assert.rejects(() => actions.modifierSuite(run, touche), (e) => e.status === 409 && e.code === 'DEJA_PARTI');
    // b n'est pas parti : son texte change, et un nœud `c` s'ajoute derrière lui.
    const suite = JSON.parse(JSON.stringify(definition));
    suite.noeuds.find((x) => x.cle === 'b').params = { texte: 'après' };
    suite.noeuds.push({ cle: 'c', type: 'test.etape', nom: 'c', col: 3, lig: 0, params: {} });
    suite.fleches.push({ id: 'f3', de: 'b', issue: 'fait', vers: 'c' });
    await actions.modifierSuite(run, suite);
    n.programmer('b', { issue: 'fait' });
    n.programmer('c', { issue: 'fait' });
    n.finir('a');
    await n.avancer(run);
    assert.equal(issues(run), 'depart:fait a:fait b:fait c:fait');
    assert.equal(n.passages(run, 'b')[0].params.texte, 'après');
    assert.equal(n.vue(run).adjusted, true);
    assert.equal(n.pipeline.donnees.parUid(uid).definition.noeuds.length, 3, 'le pipeline enregistré ne bouge pas');
  });

  test('U-MOT-50 relancer un lancement terminé en échec : nouveau lancement, passages verts repris si leurs entrées n’ont pas bougé, rejoués sinon', async () => {
    n.vider();
    const { uid } = n.creer([['a'], ['b'], ['c']], [['depart', 'fait', 'a'], ['a', 'fait', 'b'], ['b', 'echec', 'c']], formDepots);
    n.programmer('a', { issue: 'fait', sorties: { valeur: 'A' } });
    n.programmer('b', { issue: 'echec' });
    n.programmer('c', { issue: 'fait' });
    const entrees = { depots: [{ repo_id: depotA, base: 'main', head: 'f/relance' }] };
    const run = await n.lancer(uid, entrees);
    assert.equal(n.vue(run).outcome, 'avec_echecs');
    n.programmer('b', { issue: 'fait' });
    const avant = n.appels.demarrer.length;
    const run2 = actions.relancer(run);
    await n.avancer(run2);
    assert.ok(run2 > run);
    assert.equal(n.vue(run2).source_run_id, run);
    const a2 = n.passages(run2, 'a')[0];
    assert.equal(a2.repris_de, n.passages(run, 'a')[0].id, 'le passage vert est repris');
    assert.equal(a2.sorties.valeur, 'A');
    assert.deepEqual(n.appels.demarrer.slice(avant).map((x) => x.cle), ['b'], 'seul ce qui n’était pas vert est rejoué');
    assert.equal(n.vue(run2).etat, 'termine');
    // Les entrées ont changé (une autre branche) : le vert d'avant ne vaut plus, tout est rejoué.
    const avant3 = n.appels.demarrer.length;
    const run3 = actions.relancer(run, { entrees: { depots: [{ repo_id: depotA, base: 'main', head: 'f/autre' }] } });
    await n.avancer(run3);
    assert.deepEqual(n.appels.demarrer.slice(avant3).map((x) => x.cle), ['a', 'b']);
    const enCours = await n.lancer(n.creer([['z']], [['depart', 'fait', 'z']]).uid);
    assert.throws(() => actions.relancer(enCours), (e) => e.status === 409, 'un lancement en cours ne se relance pas');
  });

  test('U-MOT-51 un lancement ne déclenche pas son propre pipeline : l’événement produit par lui est reconnu', async () => {
    n.vider();
    const un = n.creer([['a']], [['depart', 'fait', 'a']]);
    const autre = n.creer([['a']], [['depart', 'fait', 'a']]);
    const run = await n.lancer(un.uid);
    const now = new Date().toISOString();
    const taskId = Number(db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, status, created_at, updated_at, pipeline_run_id)
      VALUES (?, 'code', 'p', 'f/x', 'pushed', ?, ?, ?)`).run(depotA, now, now, run).lastInsertRowid);
    assert.equal(declencheurs.produitPar(un.uid, 'session.finished', { kind: 'task', id: taskId }), true);
    assert.equal(declencheurs.produitPar(autre.uid, 'session.finished', { kind: 'task', id: taskId }), false);
    const verifId = Number(db.prepare(`INSERT INTO verification (verifier_name, status, targets_json, created_at, pipeline_run_id)
      VALUES ('v', 'done', '[]', ?, ?)`).run(now, run).lastInsertRowid);
    assert.equal(declencheurs.produitPar(un.uid, 'verify.finished', { verification_id: verifId }), true);
    assert.equal(declencheurs.produitPar(autre.uid, 'verify.finished', { verification_id: verifId }), false);
  });

  const pourChaque = (ordre) => n.creer(
    [['chacun', 'pour_chaque', { liste: 'depots', ordre }], ['x'], ['apres']],
    [['depart', 'fait', 'chacun'], ['chacun', 'chaque', 'x'], ['chacun', 'fait', 'apres']], formDepots,
  );
  const troisDepots = () => ({ depots: [depotA, depotB, depotC].map((id) => ({ repo_id: id, base: 'main', head: 'f/chaque' })) });
  const enfantsDe = (run) => db.prepare('SELECT id, item_json, parent_node_key, finished_at, outcome FROM pipeline_run WHERE parent_run_id = ? ORDER BY id').all(run);

  test('U-MOT-52 Pour chaque sur trois éléments : trois sous-lancements, `fait` quand tous ont fini', async () => {
    n.vider();
    const { uid } = pourChaque('parallele');
    n.programmer('apres', { issue: 'fait' });
    const run = await n.lancer(uid, troisDepots());
    await moteur.repos();
    const enfants = enfantsDe(run);
    assert.equal(enfants.length, 3);
    assert.deepEqual(enfants.map((e) => e.parent_node_key), ['chacun', 'chacun', 'chacun']);
    assert.deepEqual(enfants.map((e) => JSON.parse(e.item_json).nom), ['grp/a', 'grp/b', 'grp/c']);
    // Chaque sous-lancement joue le corps sur SON dépôt.
    for (const [i, e] of enfants.entries()) {
      const x = n.passages(e.id, 'x')[0];
      assert.equal(x.entrees.perimetre.length, 1);
      assert.equal(x.entrees.perimetre[0].repo_id, [depotA, depotB, depotC][i]);
    }
    assert.equal(n.passages(run, 'apres').length, 0, 'la suite attend que tous aient fini');
    n.finir('x');
    for (const e of enfants) await n.avancer(e.id);
    await n.avancer(run);
    assert.equal(n.passages(run, 'chacun')[0].issue, 'fait');
    assert.equal(n.passages(run, 'apres').length, 1);
    assert.equal(n.vue(run).etat, 'termine');
  });

  test('U-MOT-53 Pour chaque : un élément en échec → les autres finissent ; issue `échec`, la liste des éléments en échec en sortie', async () => {
    n.vider();
    const { uid } = n.creer(
      [['chacun', 'pour_chaque', { liste: 'depots', ordre: 'parallele' }], ['x'], ['secours']],
      [['depart', 'fait', 'chacun'], ['chacun', 'chaque', 'x'], ['x', 'echec', 'secours']], formDepots,
    );
    // Le dépôt B échoue (son échec est suivi par une flèche : le sous-lancement finit « avec échecs »).
    n.programmer('x', (ctx, entrees) => ({ issue: entrees.perimetre[0].repo_id === depotB ? 'echec' : 'fait' }));
    n.programmer('secours', { issue: 'fait' });
    const run = await n.lancer(uid, troisDepots());
    await moteur.repos();
    await n.avancer(run);
    const p = n.passages(run, 'chacun')[0];
    assert.equal(p.issue, 'echec');
    assert.deepEqual(p.sorties.en_echec, ['grp/b']);
    assert.deepEqual(enfantsDe(run).map((e) => e.outcome), ['vert', 'avec_echecs', 'vert']);
  });

  test('U-MOT-54 Pour chaque en série / en parallèle : ordre respecté / démarrés ensemble', async () => {
    n.vider();
    const serie = pourChaque('serie');
    // Le corps finit tout de suite sur le dépôt A, et reste en cours sur les autres.
    n.programmer('x', (ctx, entrees) => (entrees.perimetre[0].repo_id === depotA ? { issue: 'fait' } : {}));
    const run = await n.lancer(serie.uid, troisDepots());
    await moteur.repos();
    assert.deepEqual(enfantsDe(run).map((e) => JSON.parse(e.item_json).nom), ['grp/a', 'grp/b'], 'le suivant part quand le précédent a fini — et pas le troisième');
    assert.ok(enfantsDe(run)[0].finished_at);
    assert.equal(enfantsDe(run)[1].finished_at, null);
    n.finir('x');
    await n.avancer(enfantsDe(run)[1].id);
    await n.avancer(run);
    await moteur.repos();
    assert.equal(enfantsDe(run).length, 3);
    n.vider();
    const parallele = pourChaque('parallele');
    const run2 = await n.lancer(parallele.uid, troisDepots());
    await moteur.repos();
    assert.equal(enfantsDe(run2).length, 3, 'en parallèle, tous partent ensemble');
  });
});
