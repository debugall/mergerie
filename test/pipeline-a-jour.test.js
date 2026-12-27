'use strict';
/* « À JOUR ? » ET LE MODÈLE « BRANCHES À JOUR » — par l'API, sur de vrais dépôts.
 *
 * Chaque dépôt a SA paire de branches (sa base : la référence ; sa branche : celle à tenir à jour). Le nœud dit :
 * à jour, en retard mais fusionnable, ou en conflit — sans rien écrire. Le modèle enchaîne, dépôt par dépôt :
 * en retard → on demande → on merge (commit et push) ; conflit → un todo, UN SEUL par dépôt et par paire, quel que
 * soit le nombre de lancements ; refuser l'approbation ne merge rien et ne crée pas de todo.
 *
 * La vérité se lit dans les dépôts nus (ce qui a été poussé) et dans les todos, pas dans le texte d'un écran. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur, git } = require('./helpers/app');

describe('Pipelines — « À jour ? » et le modèle « Branches à jour »', () => {
  let app; let seq = 0;
  const d = {};   // les dépôts : { id, repo, projet, base, head }

  /* Un dépôt et sa paire. `prepare(work)` pose les branches dans le clone de travail, puis tout est poussé. */
  async function depot(nom, base, head, prepare) {
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `aj-${nom}-`)));
    const ecrire = (fichier, texte, message) => { fs.writeFileSync(path.join(repo.work, fichier), texte); git(repo.work, ['add', '-A']); git(repo.work, ['commit', '-qm', message]); };
    const branche = (b) => git(repo.work, ['checkout', '-q', '-B', b, 'main']);
    prepare({ ecrire, branche, sur: (b) => git(repo.work, ['checkout', '-q', b]) });
    git(repo.work, ['checkout', '-q', 'main']);
    git(repo.work, ['push', '-q', 'origin', '--all']);
    const projet = `grp/aj-${nom}`;
    const r = await app.api('POST', '/api/repos', { url: repo.url, project: projet });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    d[nom] = { id: r.body.id, repo, projet, base, head };
  }
  const tete = (x, b) => git(x.repo.bare, ['rev-parse', `refs/heads/${b}`]).trim();
  const ligne = (...noms) => ({ depots: noms.map((nom) => ({ repo_id: d[nom].id, base: d[nom].base, head: d[nom].head })) });

  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: extra.lig || 0, params, ...extra });
  const formDepots = [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }];
  async function creer(noeuds, fleches) {
    seq += 1;
    const r = await app.api('POST', '/api/pipelines', { name: `À jour ${seq}`, definition: { format: 1, formulaire: formDepots, noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function repos(id) {
    let v;
    await attendreServeur(async () => { v = await lire(id); return v.etat !== 'en_cours'; }, `le lancement ${id} s’arrête ou se termine`, 120000);
    return v;
  }
  const lancer = async (p, e) => { const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: e }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
  const de = (v, cle) => v.passages.filter((p) => p.cle === cle).pop();
  /* Les sous-lancements d'un Pour chaque, par nom de dépôt, une fois chacun arrêté ou terminé. */
  async function enfants(run, combien) {
    let lignes = [];
    await attendreServeur(async () => {
      lignes = app.db.prepare('SELECT id, item_json FROM pipeline_run WHERE parent_run_id = ? ORDER BY id').all(run);
      if (lignes.length !== combien) return false;
      for (const l of lignes) if ((await lire(l.id)).etat === 'en_cours') return false;
      return true;
    }, `les ${combien} sous-lancements s’arrêtent ou se terminent`, 180000);
    const out = {};
    for (const l of lignes) out[JSON.parse(l.item_json).nom] = await lire(l.id);
    return out;
  }
  // Ce qu'un sous-lancement a joué dans le CORPS du Pour chaque (après `depart` et `chaque`, qu'il rejoue en tête).
  const corps = (v) => v.passages.filter((x) => !['depart', 'chaque'].includes(x.cle)).map((x) => `${x.cle}:${x.issue}`);
  const todos = async () => { const b = (await app.api('GET', '/api/todos')).body; return b.todos || b; };

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure({ review_explain: '0' });
    // À jour : la branche suivie EST la référence.
    await depot('ok', 'main', 'suivie', ({ branche }) => { branche('suivie'); });
    // En retard, fusionnable : la référence a deux commits que la branche n'a pas ; la branche a le sien, ailleurs.
    await depot('retard', 'integration', 'livraison', ({ branche, ecrire }) => {
      branche('livraison'); ecrire('LIVRAISON.md', 'livré\n', 'livraison : sa note');
      branche('integration'); ecrire('UN.md', 'un\n', 'un'); ecrire('DEUX.md', 'deux\n', 'deux');
    });
    // En conflit : les deux côtés réécrivent la même ligne.
    await depot('conflit', 'stable', 'travail', ({ branche, ecrire }) => {
      branche('travail'); ecrire('README.md', '# côté travail\n', 'travail');
      branche('stable'); ecrire('README.md', '# côté stable\n', 'stable');
    });
    // Un second retard, qu'on refusera.
    await depot('refus', 'main', 'vieille', ({ branche, ecrire, sur }) => {
      branche('vieille'); sur('main'); ecrire('NEUF.md', 'neuf\n', 'main avance');
    });
  });

  after(async () => {
    if (d.moteur) d.moteur.stock.horloge.maintenant = () => new Date();
    if (app) await app.stop();
  });

  test('le nœud seul : à jour, en retard, conflit — la pire issue l’emporte, le périmètre sort réduit, rien n’est écrit', async () => {
    const p = await creer([n('etat', 'a_jour', 1)], [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'etat' }]);
    const avant = Object.values(d).map((x) => [tete(x, x.base), tete(x, x.head)]);

    const v1 = await repos(await lancer(p, ligne('ok')));
    assert.equal(de(v1, 'etat').issue, 'a_jour', JSON.stringify(de(v1, 'etat')));
    assert.equal(de(v1, 'etat').sorties.retard, 0);
    assert.equal(de(v1, 'etat').sorties.etat, '- grp/aj-ok : suivie est à jour par rapport à main.');

    const v2 = await repos(await lancer(p, ligne('ok', 'retard')));
    const s2 = de(v2, 'etat').sorties;
    assert.equal(de(v2, 'etat').issue, 'en_retard');
    assert.deepEqual(s2.perimetre.map((x) => [x.repo_id, x.base, x.head]), [[d.retard.id, 'integration', 'livraison']], 'seul le dépôt en retard sort');
    assert.equal(s2.etat, '- grp/aj-retard : livraison a 2 commit(s) de retard sur integration.');
    assert.equal(s2.branches, 'grp/aj-retard : integration → livraison');
    assert.equal(s2.retard, 1);

    const v3 = await repos(await lancer(p, ligne('ok', 'retard', 'conflit')));
    const s3 = de(v3, 'etat').sorties;
    assert.equal(de(v3, 'etat').issue, 'conflit');
    assert.deepEqual(s3.perimetre.map((x) => x.repo_id), [d.conflit.id]);
    assert.equal(s3.retard, 2);
    assert.equal(s3.etat, ['- grp/aj-conflit : travail a 1 commit(s) de retard sur stable. Le merge conflirait sur 1 fichier(s) : README.md.',
      '- grp/aj-retard : livraison a 2 commit(s) de retard sur integration.'].join('\n'));

    assert.deepEqual(Object.values(d).map((x) => [tete(x, x.base), tete(x, x.head)]), avant, 'aucune branche n’a bougé');
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM git_merge').get().n, 0, 'aucun merge n’a été ouvert');
  });

  test('les champs du nœud imposent la même paire à tous ; une branche introuvable → `échec`, sur « À toi »', async () => {
    const p = await creer([n('etat', 'a_jour', 1, { source: 'main', cible: 'main-bis' })], [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'etat' }]);
    const v = await repos(await lancer(p, ligne('ok')));
    assert.equal(v.etat, 'a_toi');
    assert.equal(de(v, 'etat').issue, 'echec');
    assert.match(de(v, 'etat').raison, /grp\/aj-ok.*origin\/main-bis/);
    // Une paire que le périmètre ne donne pas, et que le nœud ne donne pas non plus.
    const p2 = await creer([n('etat', 'a_jour', 1)], [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'etat' }]);
    const v2 = await repos(await lancer(p2, { depots: [{ repo_id: d.ok.id, head: 'suivie' }] }));
    assert.equal(de(v2, 'etat').issue, 'echec');
    assert.match(de(v2, 'etat').raison, /il faut une base et une branche/);
    // Les mêmes branches partout : `suivie` par rapport à `main`, imposées par le nœud.
    const p3 = await creer([n('etat', 'a_jour', 1, { source: 'main', cible: 'suivie' })], [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'etat' }]);
    const v3 = await repos(await lancer(p3, { depots: [{ repo_id: d.ok.id, base: 'peu-importe', head: 'peu-importe' }] }));
    assert.equal(de(v3, 'etat').issue, 'a_jour');
  });

  /* LE MODÈLE PART SEUL, à 9 h en semaine : on avance l'horloge du moteur d'un jour à chaque tour. Le lancement
     parent ne finit que lorsque chaque dépôt a fini — une approbation laissée ouverte ferait ignorer le créneau
     suivant (« si un lancement est déjà en cours : ignorer »). */
  const jour = (j) => new Date(2026, 10, 30 + j, 9, 1, 0, 0);   // lundi 30 novembre 2026, puis mardi, mercredi…
  async function tour(j) {
    const { declencheurs, stock, moteur } = d.moteur;
    stock.horloge.maintenant = () => jour(j);
    const partis = await declencheurs.tickHoraires(jour(j));
    await moteur.repos();
    assert.equal(partis.length, 1, `le créneau du jour ${j} lance le pipeline`);
    return partis[0];
  }
  const repondre = async (enfant, reponse) => assert.equal((await app.api('POST', `/api/pipeline-runs/${enfant.id}/nodes/accord/answer`, { reponse })).status, 200);
  const parentFini = (run) => attendreServeur(async () => !!app.db.prepare('SELECT finished_at FROM pipeline_run WHERE id = ?').get(run).finished_at, `le lancement ${run} est fini`, 120000);

  test('le modèle « Branches à jour », à heure fixe : approuvé → mergé et poussé ; conflit → un todo ; refusé → rien', async () => {
    // eslint-disable-next-line global-require
    d.moteur = require('../src/jobs/pipeline');
    const modeles = (await app.api('GET', '/api/pipeline-models')).body.modeles;
    assert.ok(modeles.some((m) => m.cle === 'branches-a-jour'));
    const cree = await app.api('POST', '/api/pipelines', { modele: 'branches-a-jour' });
    assert.equal(cree.status, 200, JSON.stringify(cree.body));
    assert.equal(cree.body.draft, true, 'un modèle naît en brouillon : ses dépôts sont à choisir');
    const p = cree.body;
    d.modele = p;
    // Les dépôts et LEUR paire se choisissent dans le déclencheur.
    const definition = p.definition;
    const depart = definition.noeuds.find((x) => x.type === 'declencheur.horaire');
    assert.equal(depart.params.horaire, 'weekly mon,tue,wed,thu,fri 09:00');
    depart.params.depots = ['ok', 'retard', 'conflit', 'refus'].map((nom) => ({ depot: `gitlab:${d[nom].projet}`, base: d[nom].base, head: d[nom].head }));
    let r = await app.api('PUT', `/api/pipelines/${p.uid}`, { definition });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    // L'éditeur le dit AVANT qu'on essaie d'armer : un avertissement sur le déclencheur, qui nomme le nœud.
    const rappel = r.body.validation.avertissements.find((x) => x.code === 'ecritures-non-cochees');
    assert.ok(rappel, JSON.stringify(r.body.validation.avertissements));
    assert.equal(rappel.cle, 'depart');
    assert.match(rappel.message, /\(Merge\).*Écritures autorisées/);
    // Il merge : armé sans « Écritures autorisées », il est refusé.
    r = await app.api('PUT', `/api/pipelines/${p.uid}`, { enabled: true });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'ECRITURES');
    depart.params.ecritures_autorisees = true;
    r = await app.api('PUT', `/api/pipelines/${p.uid}`, { definition, enabled: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.enabled, true);
    assert.equal(r.body.validation.avertissements.some((x) => x.code === 'ecritures-non-cochees'), false, 'cochée : le rappel part');
    d.moteur.donnees.ecrireTrigger(p.uid, { depuis: new Date(2026, 10, 30, 8, 0).toISOString() });

    const run = await tour(0);
    assert.equal(app.db.prepare('SELECT triggered_by FROM pipeline_run WHERE id = ?').get(run).triggered_by, 'horaire');
    const e = await enfants(run, 4);
    // À jour : le sous-lancement s'arrête là, sans rien demander.
    assert.equal(e['grp/aj-ok'].etat, 'termine');
    assert.deepEqual(corps(e['grp/aj-ok']), ['etat:a_jour']);
    // Conflit : un todo, qui nomme le dépôt et SA paire.
    assert.deepEqual(corps(e['grp/aj-conflit']), ['etat:conflit', 'todo:fait']);
    const titre = 'Mettre à jour grp/aj-conflit : stable → travail (conflit)';
    let liste = (await todos()).filter((x) => x.title === titre);
    assert.equal(liste.length, 1);
    assert.match(liste[0].note, /README\.md/);
    assert.equal(liste[0].status, 'open');
    // En retard : la question attend, avec ce qu'il y a à relire ; rien n'est encore mergé.
    for (const nom of ['grp/aj-retard', 'grp/aj-refus']) {
      assert.equal(e[nom].etat, 'a_toi', nom);
      assert.equal(e[nom].a_toi[0].code, 'approbation');
    }
    assert.match(e['grp/aj-retard'].a_toi[0].question.a_relire, /livraison a 2 commit\(s\) de retard sur integration/);
    const avantRetard = tete(d.retard, 'livraison');
    const avantRefus = tete(d.refus, 'vieille');

    // J'approuve le premier : sa base est mergée dans sa branche, commitée, poussée.
    assert.equal((await app.api('POST', `/api/pipeline-runs/${e['grp/aj-retard'].id}/nodes/accord/answer`, { reponse: 'continuer' })).status, 200);
    const fini = await repos(e['grp/aj-retard'].id);
    assert.equal(fini.etat, 'termine', JSON.stringify([fini.a_toi, fini.passages.map((x) => [x.cle, x.issue, x.raison])]));
    assert.notEqual(tete(d.retard, 'livraison'), avantRetard);
    assert.equal(git(d.retard.repo.bare, ['log', '-1', '--format=%s', 'livraison']).trim(), 'Merge integration → livraison');
    assert.deepEqual(git(d.retard.repo.bare, ['ls-tree', '--name-only', 'livraison']).split('\n').filter((f) => /^[A-Z]+\.md$/.test(f)).sort(), ['DEUX.md', 'LIVRAISON.md', 'README.md', 'UN.md']);
    assert.equal(de(fini, 'merge').sorties.perimetre[0].head, 'livraison');

    // Je refuse le second : ni merge, ni todo.
    assert.equal((await app.api('POST', `/api/pipeline-runs/${e['grp/aj-refus'].id}/nodes/accord/answer`, { reponse: 'refuser' })).status, 200);
    const refuse = await repos(e['grp/aj-refus'].id);
    assert.equal(refuse.etat, 'termine');
    assert.deepEqual(corps(refuse), ['etat:en_retard', 'accord:refuser']);
    assert.equal(tete(d.refus, 'vieille'), avantRefus);
    liste = await todos();
    assert.equal(liste.filter((x) => /aj-refus/.test(x.title)).length, 0);
    assert.equal(liste.filter((x) => /^Mettre à jour /.test(x.title)).length, 1);

    await parentFini(run);

    // Le lendemain : le dépôt mergé est à jour ; celui que j'ai refusé me repose la question.
    const run2 = await tour(1);
    const e2 = await enfants(run2, 4);
    assert.deepEqual(corps(e2['grp/aj-retard']), ['etat:a_jour']);
    assert.equal(e2['grp/aj-refus'].a_toi[0].code, 'approbation');
    // Tant que je n'ai pas répondu, le créneau suivant est ignoré : pas deux questions pour le même retard.
    const { declencheurs, stock } = d.moteur;
    stock.horloge.maintenant = () => jour(2);
    assert.deepEqual(await declencheurs.tickHoraires(jour(2)), []);
    await repondre(e2['grp/aj-refus'], 'refuser');
    await parentFini(run2);
  });

  test('rejoué, rejoué encore : toujours UN todo pour le dépôt en conflit ; coché entre-temps, il se rouvre', async () => {
    const titre = 'Mettre à jour grp/aj-conflit : stable → travail (conflit)';
    // En base : la liste servie par l'API ne montre pas forcément un todo coché.
    const miens = async () => app.db.prepare('SELECT id, status FROM todo WHERE title = ? AND archived_at IS NULL').all(titre);
    const unTour = async (j) => {
      const run = await tour(j);
      const e = await enfants(run, 4);
      assert.deepEqual(corps(e['grp/aj-conflit']), ['etat:conflit', 'todo:fait']);
      await repondre(e['grp/aj-refus'], 'refuser');
      await parentFini(run);
    };
    await unTour(3);
    await unTour(4);
    let liste = await miens();
    assert.equal(liste.length, 1, 'quatre matins, un todo');
    assert.equal((await app.api('PUT', `/api/todos/${liste[0].id}`, { status: 'done' })).status, 200);
    assert.equal((await miens())[0].status, 'done');
    await unTour(7);   // le lundi suivant
    liste = await miens();
    assert.equal(liste.length, 1);
    assert.equal(liste[0].status, 'open', 'le conflit est toujours là : le todo se rouvre, il ne se dédouble pas');
    // Sans la case, la Sortie « todo » garde son comportement : un todo par lancement.
    const p = await creer([n('todo', 'sortie', 1, { variante: 'todo', titre: 'Sans la case', texte: 'x' })], [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'todo' }]);
    await repos(await lancer(p, ligne('ok')));
    await repos(await lancer(p, ligne('ok')));
    assert.equal((await todos()).filter((x) => x.title === 'Sans la case').length, 2);
  });

  test('lancé à la main, le modèle à heure fixe garde les dépôts et les paires de son déclencheur', async () => {
    const titre = 'Mettre à jour grp/aj-conflit : stable → travail (conflit)';
    const avant = tete(d.refus, 'vieille');
    const run = await lancer(d.modele, {});
    assert.equal(app.db.prepare('SELECT triggered_by FROM pipeline_run WHERE id = ?').get(run).triggered_by, 'manual');
    const e = await enfants(run, 4);
    assert.deepEqual(corps(e['grp/aj-ok']), ['etat:a_jour']);
    assert.deepEqual(corps(e['grp/aj-retard']), ['etat:a_jour'], 'mergé le premier matin');
    assert.deepEqual(corps(e['grp/aj-conflit']), ['etat:conflit', 'todo:fait']);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM todo WHERE title = ? AND archived_at IS NULL').get(titre).n, 1, 'le todo des matins, pas un second');
    // La question est posée comme au créneau, sur la paire du déclencheur ; refusée, rien n'est mergé.
    assert.equal(e['grp/aj-refus'].a_toi[0].code, 'approbation');
    assert.match(e['grp/aj-refus'].a_toi[0].question.a_relire, /vieille a \d+ commit\(s\) de retard sur main/);
    await repondre(e['grp/aj-refus'], 'refuser');
    await parentFini(run);
    assert.equal(tete(d.refus, 'vieille'), avant);
  });

  /* Le périmètre d'un déclencheur « merge request » porte le NOM de la branche source. D'un fork, ce nom peut être
     celui d'une branche du dépôt : sans garde, le nœud mergerait — et pousserait — dans `origin/<nom>`. */
  test('périmètre né d’une merge request de fork, ou d’origine inconnue : ni « À jour ? » ni le merge ne lisent ses branches', async () => {
    /* eslint-disable global-require */
    const aJour = require('../src/jobs/pipeline/noeuds/a-jour');
    const noeudGit = require('../src/jobs/pipeline/noeuds/git');
    /* eslint-enable global-require */
    const x = d.refus;   // `vieille` est en retard sur sa base, sans conflit : mergeable si on laissait faire
    const mr = (iid, fork) => Number(app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, web_url, current_sha, status, updated_at, is_fork)
      VALUES (?, ?, ?, ?, ?, ?, 'abc123', 'to_review', ?, ?)`).run(x.id, iid, `MR ${iid}`, x.head, x.base, `https://forge.test/mr/${iid}`, new Date().toISOString(), fork).lastInsertRowid);
    const element = (iid, fork) => [{ repo_id: x.id, base: x.base, head: x.head, mr_iid: iid, mr_id: mr(iid, fork) }];
    const ctx = { journal() {} };
    const avant = tete(x, x.head);
    for (const [iid, fork] of [[901, 1], [902, null]]) {
      const perimetre = element(iid, fork);
      const lu = await aJour.demarrer(ctx, { perimetre }, {});
      assert.equal(lu.issue, 'echec', `is_fork = ${fork}`);
      assert.match(lu.raison, /fork/);
      const merge = await noeudGit.demarrer(ctx, { perimetre }, { variante: 'merge' });
      assert.equal(merge.ref_id, 0, 'aucun merge n’est démarré');
      assert.deepEqual(merge.state.merges.map((m) => [m.merge_id, /fork/.test(m.erreur)]), [[null, true]]);
    }
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM git_merge WHERE repo_id = ?').get(x.id).n, 0);
    assert.equal(tete(x, x.head), avant, 'rien n’a été poussé');
    // Origine locale CONNUE : les branches sont bien celles du dépôt.
    const local = await aJour.demarrer(ctx, { perimetre: element(903, 0) }, {});
    assert.equal(local.issue, 'en_retard', JSON.stringify(local));
    // Branches NOMMÉES dans le nœud : c'est un choix, plus une lecture du périmètre.
    const nomme = await aJour.demarrer(ctx, { perimetre: element(904, 1) }, { source: x.base, cible: x.head });
    assert.equal(nomme.issue, 'en_retard');
  });
});
