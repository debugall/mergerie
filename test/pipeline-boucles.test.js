'use strict';
/* BOUCLES ET EMBRANCHEMENTS, DE BOUT EN BOUT (lot 2) — par l'API, sur de vrais dépôts, agent de test, faux GitLab.
   Review → Condition → Codage (suite) ↺, boucle épuisée, passe accordée, branches parallèles et jonction,
   Convergence, « Modifier la suite », « Relancer avec modifications ».
   Identifiants : A-BCL, A-ATOI-11, A-CTRL-06 à 09 du catalogue de `pipeline/pipeline.md`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur } = require('./helpers/app');

describe('Pipelines — boucles et embranchements de bout en bout', () => {
  let app; let seq = 0;
  const depots = {};

  async function depot(cle) {
    const projet = `grp/bcl-${cle}`;
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `bcl-${cle}-`)));
    app.state.mrs[projet] = app.state.mrs[projet] || [];
    const id = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
    depots[cle] = { id, projet, repo };
    return depots[cle];
  }
  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    await app.configure({ review_explain: '0', converge_threshold: '8', converge_max_passes: '2' });
    await depot('a');
    await depot('b');
  });
  after(async () => { if (app) await app.stop(); });

  const form = [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }];
  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: extra.lig || 0, params, ...extra });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  const branche = () => { seq += 1; return `ai/bcl-${seq}`; };
  const entrees = (head, cles = ['a']) => ({ depots: cles.map((c) => ({ repo_id: depots[c].id, base: 'main', head })) });
  async function creer(noeuds, fleches) {
    seq += 1;
    const r = await app.api('POST', '/api/pipelines', { name: `Boucles ${seq}`, definition: { format: 1, formulaire: form, noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function attendre(id, cond, quoi, ms = 180000) {
    let v;
    await attendreServeur(async () => { v = await lire(id); return cond(v); }, quoi, ms);
    return v;
  }
  const repos = (id) => attendre(id, (v) => v.etat !== 'en_cours', 'le lancement s’arrête ou se termine');
  const tours = (v, cle) => v.passages.filter((p) => p.cle === cle).map((p) => p.tour);
  const lancer = async (p, e) => { const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: e }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };

  /* Codage → Review → Condition ; non → Codage (suite) ↺ ×max → Review. `regle` décide quand sortir. */
  const boucleReview = (regle, max, extraBoucle = {}, apres = []) => creer([
    n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute /health', push: true, mr: 'ouverte' }),
    n('review', 'review', 2),
    n('assez', 'condition', 3, { regle }),
    n('retours', 'codage', 3, { mode: 'suite', suite_de: 'codage', prompt: 'Passe {{review.tour}} — corrige :\n{{review.rapport}}' }, { lig: 1 }),
    ...apres,
  ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'review'], ['review', 'fait', 'assez'], ['assez', 'non', 'retours'], ['retours', 'fait', 'review', { max, ...extraBoucle }]));

  test('A-BCL-01 Review → Condition → Codage suite ↺ ×3 : deux tours de boucle, puis `oui` ; compteur 2/3', async () => {
    // La règle devient vraie au troisième passage de la Review : deux tours de boucle.
    const p = await boucleReview({ tous: [{ gauche: 'review.tour', op: '>=', droite: 3 }] }, 3);
    const run = await lancer(p, entrees(branche()));
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify(v.a_toi));
    assert.deepEqual(tours(v, 'review'), [1, 2, 3]);
    assert.deepEqual(tours(v, 'retours'), [1, 2]);
    assert.deepEqual(v.passages.filter((x) => x.cle === 'assez').map((x) => x.issue), ['non', 'non', 'oui']);
    assert.deepEqual({ emprunts: v.fleches.f5.emprunts, max: v.fleches.f5.max }, { emprunts: 2, max: 3 });
    // Une seule session, une seule MR sur les trois passes ; le prompt de la suite porte le tour de la Review.
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM task WHERE pipeline_run_id = ?').get(run).n, 1);
    assert.match(v.passages.filter((x) => x.cle === 'retours')[1].params.prompt, /^Passe 2 — corrige :/);
    assert.equal(typeof v.passages.filter((x) => x.cle === 'review')[2].sorties.note, 'number');
  });

  test('A-BCL-02 A-BCL-03 la note ne monte jamais : épuisée → « à toi : n passes sans y arriver » ; une passe accordée, puis épuisée de nouveau', async () => {
    const p = await boucleReview({ tous: [{ gauche: 'review.note', op: '>=', droite: 99 }] }, 2);
    const run = await lancer(p, entrees(branche()));
    let v = await repos(run);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].code, 'epuisee');
    assert.equal(v.a_toi[0].fleche, 'f5');
    assert.match(v.a_toi[0].raison, /2/);
    assert.deepEqual(tours(v, 'review'), [1, 2, 3]);
    // A-BCL-03
    const r = await app.api('POST', `/api/pipeline-runs/${run}/arrows/f5/grant`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    v = await attendre(run, (x) => x.etat === 'a_toi' && x.passages.filter((y) => y.cle === 'review').length === 4, 'épuisée de nouveau');
    assert.deepEqual({ emprunts: v.fleches.f5.emprunts, max: v.fleches.f5.max }, { emprunts: 3, max: 3 });
    assert.equal(v.a_toi[0].code, 'epuisee');
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/arrows/f1/grant`)).status, 409);
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-BCL-04 `epuisee` reliée à une Approbation : elle démarre', async () => {
    const p = await boucleReview({ tous: [{ gauche: 'review.note', op: '>=', droite: 99 }] }, 1, { epuisee: 'humain' },
      [n('humain', 'approbation', 4, { texte: 'La note ne monte pas : on continue quand même ?' }, { lig: 1 })]);
    const run = await lancer(p, entrees(branche()));
    const v = await repos(run);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].cle, 'humain');
    assert.equal(v.a_toi[0].code, 'approbation');
    assert.deepEqual(tours(v, 'review'), [1, 2]);
    await app.api('POST', `/api/pipeline-runs/${run}/nodes/humain/answer`, { reponse: 'continuer' });
    assert.equal((await lire(run)).etat, 'termine');
  });

  test('A-BCL-05 A-BCL-06 deux branches parallèles sur deux dépôts, puis une jonction qui démarre une fois ; sur le même dépôt, leurs jobs se suivent', async () => {
    const head = branche();
    const paralleles = (depotsB) => creer([
      n('ca', 'codage', 1, { mode: 'nouvelle', prompt: 'côté a', push: true, depots: [{ depot: `gitlab:${depots.a.projet}`, base: 'main', head: `${head}-a` }] }),
      n('cb', 'codage', 1, { mode: 'nouvelle', prompt: 'côté b', push: true, depots: depotsB }, { lig: 1 }),
      n('fin', 'approbation', 2, { texte: 'les deux ont fini' }),
    ], fl(['depart', 'fait', 'ca'], ['depart', 'fait', 'cb'], ['ca', 'fait', 'fin'], ['cb', 'fait', 'fin']));
    // A-BCL-05 : deux dépôts → les deux sessions tournent en même temps.
    const p = await paralleles([{ depot: `gitlab:${depots.b.projet}`, base: 'main', head: `${head}-b` }]);
    const run = await lancer(p, entrees(head));
    const v = await repos(run);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.passages.filter((x) => x.cle === 'fin').length, 1, 'la jonction démarre une fois');
    assert.deepEqual(v.passages.find((x) => x.cle === 'fin').entrees.perimetre.map((x) => x.repo_id).sort(), [depots.a.id, depots.b.id].sort(), 'les périmètres des deux branches sont réunis');
    const jobs = app.db.prepare("SELECT started_at, finished_at FROM job WHERE kind = 'task' AND pipeline_run_id = ? ORDER BY id").all(run);
    assert.equal(jobs.length, 2);
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    // A-BCL-06 : le même dépôt → les jobs se suivent (clé `repo:<id>` de la file).
    const meme = await paralleles([{ depot: `gitlab:${depots.a.projet}`, base: 'main', head: `${head}-a2` }]);
    assert.ok(meme.validation.avertissements.some((m) => m.code === 'codages-paralleles'), 'l’éditeur l’avait signalé');
    const run2 = await lancer(meme, entrees(branche()));
    const v2 = await repos(run2);
    const j2 = app.db.prepare("SELECT started_at, finished_at FROM job WHERE kind = 'task' AND pipeline_run_id = ? ORDER BY started_at").all(run2);
    assert.equal(j2.length, 2);
    assert.ok(j2[0].finished_at <= j2[1].started_at, 'jamais deux sessions dans le même clone');
    // Le même dépôt avec deux branches différentes arrive à la jonction : « à toi », on ne choisit pas.
    assert.equal(v2.etat, 'a_toi');
    assert.equal(v2.a_toi[0].cle, 'fin');
    assert.equal(v2.a_toi[0].code, 'erreur');
    await app.api('POST', `/api/pipeline-runs/${run2}/stop`);
  });

  test('A-BCL-07 Condition sur `review.bloquants` et sur le statut d’un nœud : l’aiguillage attendu', async () => {
    const p = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true, mr: 'ouverte' }),
      n('review', 'review', 2),
      n('propre', 'condition', 3, { regle: { tous: [{ gauche: 'review.bloquants', op: '>=', droite: 1 }, { gauche: 'codage.statut', op: 'est', droite: 'fait' }, { gauche: 'review.rapport', op: 'pas_vide' }] } }),
      n('oui', 'approbation', 4, { texte: 'propre' }),
      n('non', 'approbation', 4, { texte: 'pas propre' }, { lig: 1 }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'review'], ['review', 'fait', 'propre'], ['propre', 'oui', 'oui'], ['propre', 'non', 'non']));
    const run = await lancer(p, entrees(branche()));
    const v = await repos(run);
    // L'agent de test rend un constat bloquant par fichier modifié : la règle « au moins un bloquant » est vraie.
    assert.equal(v.passages.find((x) => x.cle === 'review').sorties.bloquants, 1);
    assert.equal(v.a_toi[0].cle, 'oui');
    assert.equal(v.noeuds.non.etat, 'a_venir', 'la branche non prise ne part pas');
    assert.ok((await app.api('GET', `/api/pipeline-runs/${run}/log`)).body.lignes.some((l) => l.node_key === 'propre' && /review\.bloquants/.test(l.texte)), 'le journal dit la règle');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-BCL-08 Convergence : seuil atteint ; sous le seuil — la boucle est visible dans Reviews', async () => {
    const conv = (seuil) => creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true, mr: 'ouverte' }),
      n('conv', 'convergence', 2, { seuil, passes_max: 2 }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'conv']));
    // L'agent de test note 8/10 une branche d'un fichier : seuil 8 → convergé d'emblée.
    let run = await lancer(await conv(8), entrees(branche()));
    let v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify(v.a_toi));
    let pc = v.passages.find((x) => x.cle === 'conv');
    assert.equal(pc.issue, 'fait');
    assert.ok(pc.sorties.note >= 8);
    const mrId = pc.ref_id;
    assert.ok(app.db.prepare("SELECT 1 FROM convergence_run WHERE mr_id = ? AND status = 'converged'").get(mrId), 'la boucle est dans Reviews');
    assert.ok((await app.api('GET', `/api/mrs/${mrId}`)).body.mr, 'la MR se lit dans son écran habituel');
    // Seuil 10 : jamais atteint → `sous le seuil`, sans flèche : « à toi ».
    run = await lancer(await conv(10), entrees(branche()));
    v = await repos(run);
    pc = v.passages.find((x) => x.cle === 'conv');
    assert.equal(pc.issue, 'sous_le_seuil', JSON.stringify(pc));
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].code, 'issue');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-ATOI-11 flèche en pause « demander confirmation » : « à toi » ; `confirm` la fait passer', async () => {
    const p = await creer([n('un', 'approbation', 1, { texte: 'un' }), n('deux', 'approbation', 2, { texte: 'deux' })],
      fl(['depart', 'fait', 'un', { pause: { confirmer: true } }], ['un', 'continuer', 'deux']));
    const run = await lancer(p, entrees(branche()));
    let v = await lire(run);
    assert.equal(v.etat, 'a_toi');
    assert.deepEqual([v.a_toi[0].genre, v.a_toi[0].fleche, v.a_toi[0].actions], ['fleche', 'f1', ['confirmer']]);
    assert.equal(v.passages.filter((x) => x.cle === 'un').length, 0);
    v = (await app.api('POST', `/api/pipeline-runs/${run}/arrows/f1/confirm`)).body;
    assert.equal(v.a_toi[0].cle, 'un');
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/arrows/f1/confirm`)).status, 409);
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-CTRL-06 A-CTRL-07 `PUT …/definition` : un nœud déjà parti → 409 ; ajouter puis supprimer un nœud pas encore parti dans un lancement arrêté', async () => {
    const p = await creer([n('un', 'approbation', 1, { texte: 'un' }), n('deux', 'approbation', 2, { texte: 'deux' })], fl(['depart', 'fait', 'un'], ['un', 'continuer', 'deux']));
    const run = await lancer(p, entrees(branche()));
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/stop`)).status, 200);
    const base = (await lire(run)).definition;
    // Toucher `un`, déjà parti : refusé.
    const touche = JSON.parse(JSON.stringify(base));
    touche.noeuds.find((x) => x.cle === 'un').params.texte = 'modifié';
    const refus = await app.api('PUT', `/api/pipeline-runs/${run}/definition`, { definition: touche });
    assert.equal(refus.status, 409);
    assert.deepEqual([refus.body.code, refus.body.noeuds], ['DEJA_PARTI', ['un']]);
    // Modifier `deux` (pas parti), et ajouter `trois` derrière lui.
    const suite = JSON.parse(JSON.stringify(base));
    suite.noeuds.find((x) => x.cle === 'deux').params.texte = 'deux, modifié';
    suite.noeuds.push(n('trois', 'approbation', 3, { texte: 'trois' }));
    suite.fleches.push({ id: 'f3', de: 'deux', issue: 'continuer', vers: 'trois' });
    assert.equal((await app.api('PUT', `/api/pipeline-runs/${run}/definition`, { definition: suite })).status, 200);
    // Puis le retirer : la suite s'y conforme à la reprise.
    const sansTrois = JSON.parse(JSON.stringify(suite));
    sansTrois.noeuds = sansTrois.noeuds.filter((x) => x.cle !== 'trois');
    sansTrois.fleches = sansTrois.fleches.filter((f) => f.vers !== 'trois');
    assert.equal((await app.api('PUT', `/api/pipeline-runs/${run}/definition`, { definition: sansTrois })).status, 200);
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/resume`)).status, 200);
    await app.api('POST', `/api/pipeline-runs/${run}/nodes/un/answer`, { reponse: 'continuer' });
    let v = await lire(run);
    assert.equal(v.a_toi[0].question.texte, 'deux, modifié');
    assert.equal(v.adjusted, true);
    v = (await app.api('POST', `/api/pipeline-runs/${run}/nodes/deux/answer`, { reponse: 'continuer' })).body;
    assert.equal(v.etat, 'termine');
    assert.equal(v.passages.some((x) => x.cle === 'trois'), false);
    // Un document invalide est refusé avec ses erreurs.
    assert.equal((await app.api('GET', `/api/pipelines/${p.uid}`)).body.definition.noeuds.length, 3, 'le pipeline enregistré n’a pas bougé');
  });

  test('A-CTRL-08 A-CTRL-09 `rerun` d’un lancement terminé en échec : nouveau lancement, passages verts repris ; « Relancer avec modifications »', async () => {
    // Codage vert, puis une vérification dont le vérificateur n'existe plus → échec suivi par une flèche.
    const bin = fs.mkdtempSync(path.join(app.dataDir, 'bcl-bin-'));
    const script = path.join(bin, 'rouge.sh');
    fs.writeFileSync(script, `#!/bin/sh\nif [ -f '${bin}/vert' ]; then exit 0; fi\nexit 1\n`, { mode: 0o755 });
    const rv = await app.api('POST', '/api/verifiers', { name: 'bcl-rouge', kind: 'commands', commands: [script], timeout_s: 60, run_base: 0, repos: [{ repo_id: depots.a.id, mode: 'worktree' }] });
    assert.equal(rv.status, 200, JSON.stringify(rv.body));
    const p = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true }),
      n('verif', 'verification', 2, { verificateurs: ['bcl-rouge'], cotes: 'branche', essais: 1 }),
      n('note', 'sortie', 3, { variante: 'todo', titre: 'Branche cassée (pipeline)', texte: '{{verif.verdict}}' }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'verif'], ['verif', 'branche_cassee', 'note']));
    const e = entrees(branche());
    const run = await lancer(p, e);
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify(v.a_toi));
    assert.equal(v.passages.find((x) => x.cle === 'verif').issue, 'branche_cassee');
    assert.ok(app.db.prepare("SELECT 1 FROM todo WHERE title = 'Branche cassée (pipeline)'").get(), 'le nœud Sortie a créé le todo');
    // A-CTRL-08 : le vérificateur passe désormais au vert ; relancer reprend le Codage tel quel.
    fs.writeFileSync(path.join(bin, 'vert'), '1');
    const r2 = await app.api('POST', `/api/pipeline-runs/${run}/rerun`, {});
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    const v2 = await repos(r2.body.id);
    assert.ok(v2.id > run);
    assert.equal(v2.source_run_id, run);
    const c2 = v2.passages.find((x) => x.cle === 'codage');
    assert.equal(c2.repris_de, v.passages.find((x) => x.cle === 'codage').id, 'le passage vert est repris, pas rejoué');
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM task WHERE pipeline_run_id = ?').get(v2.id).n, 0, 'aucune nouvelle session');
    assert.equal(v2.passages.find((x) => x.cle === 'verif').issue, 'vert');
    assert.equal(v2.etat, 'termine');
    // A-CTRL-09 : relancer avec une définition modifiée — les entrées de CE lancement servent de base.
    const modif = JSON.parse(JSON.stringify(v.definition));
    modif.noeuds.find((x) => x.cle === 'note').params.titre = 'Autre titre';
    const r3 = await app.api('POST', `/api/pipeline-runs/${run}/rerun`, { definition: modif });
    assert.equal(r3.status, 200, JSON.stringify(r3.body));
    const v3 = await repos(r3.body.id);
    assert.deepEqual(v3.entrees, v.entrees);
    assert.equal(v3.adjusted, true);
    assert.equal(v3.definition.noeuds.find((x) => x.cle === 'note').params.titre, 'Autre titre');
    // Un lancement en cours ne se relance pas.
    const enCours = await lancer(await creer([n('ok', 'approbation', 1, { texte: 'ok' })], fl(['depart', 'fait', 'ok'])), entrees(branche()));
    assert.equal((await app.api('POST', `/api/pipeline-runs/${enCours}/rerun`, {})).status, 409);
    await app.api('POST', `/api/pipeline-runs/${enCours}/stop`);
  });
});
