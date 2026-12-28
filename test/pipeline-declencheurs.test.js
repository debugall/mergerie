'use strict';
/* CE QUI FAIT PARTIR UN PIPELINE TOUT SEUL (lot 3) : horaire, événement, ticket ; plafonds, anti-emballement,
   écritures à cocher, Simuler, budget Jira. Le serveur en processus (faux GitLab pour les têtes de branches),
   des nœuds de test pour le corps des pipelines, l'horloge injectée.
   Identifiants : U-DEC et A-DEC du catalogue de `pipeline/pipeline.md`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo } = require('./helpers/app');
const { installer } = require('./helpers/pipeline-noeuds');

describe('Pipelines — déclencheurs automatiques et garde-fous', () => {
  let app; let n; let pipeline; let declencheurs; let donnees; let stock; let moteur; let events;
  let repoId; let autreId; let seq = 0;
  const projet = 'grp/decl';

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    await app.configure();
    n = installer();
    pipeline = n.pipeline;
    ({ declencheurs, donnees, stock, moteur } = pipeline);
    // eslint-disable-next-line global-require
    events = require('../src/core/events');
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'decl-')));
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
    const autre = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'decl2-')));
    autreId = (await app.api('POST', '/api/repos', { url: autre.url, project: 'grp/hors-filtre' })).body.id;
    app.state.branches[projet] = [{ name: 'develop', default: true, commit: { id: 'sha-develop-1' } }];
  });
  after(async () => {
    stock.horloge.maintenant = () => new Date();
    delete process.env.MERGERIE_DEMO;
    if (app) await app.stop();
  });

  const nd = (cle, type, col, params = {}) => ({ cle, type, nom: cle, col, lig: 0, params });
  /* Un pipeline : son déclencheur, puis un nœud de test `a` (instantané sauf si on le dit). */
  async function creer(typeDepart, paramsDepart, { armer = true, corps = [nd('a', 'test.etape', 1)], fleches = [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'a' }] } = {}) {
    seq += 1;
    const definition = { format: 1, formulaire: [], noeuds: [nd('depart', typeDepart, 0, paramsDepart), ...corps], fleches };
    const r = await app.api('POST', '/api/pipelines', { name: `Déclenché ${seq}`, definition });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    if (armer) {
      const a = await app.api('PUT', `/api/pipelines/${r.body.uid}`, { enabled: true });
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(a.body.enabled, true);
    }
    return r.body.uid;
  }
  const runs = (uid) => app.db.prepare('SELECT * FROM pipeline_run WHERE pipeline_uid = ? ORDER BY id').all(uid);
  const journal = (uid) => declencheurs.lireJournal(uid).map((l) => l.texte);
  const depotsDecl = () => [{ depot: `gitlab:${projet}`, base: 'develop', head: 'develop' }];
  const le = (h, m, jours = 0) => { const d = new Date(2026, 10, 30 + jours, h, m, 0, 0); return d; };   // un lundi
  const horloge = (d) => { stock.horloge.maintenant = () => new Date(d.getTime()); };
  const depuis = (uid, d) => donnees.ecrireTrigger(uid, { depuis: d.toISOString() });
  async function emettre(nom, payload) { await events.emit(nom, payload); await moteur.repos(); }
  const instantane = () => { n.vider(); n.programmer('a', { issue: 'fait' }); };

  test('U-DEC-01 A-DEC-03 Horaire : créneau dû (horloge injectée) → un lancement, pas deux ; le créneau est marqué avant', async () => {
    instantane();
    const uid = await creer('declencheur.horaire', { horaire: 'daily 07:00', depots: depotsDecl() });
    depuis(uid, le(6, 0));
    horloge(le(6, 59));
    assert.deepEqual(await declencheurs.tickHoraires(stock.horloge.maintenant()), [], 'avant l’heure, rien');
    horloge(le(7, 1));
    const partis = await declencheurs.tickHoraires(stock.horloge.maintenant());
    await moteur.repos();
    assert.equal(partis.length, 1);
    const r = runs(uid);
    assert.equal(r.length, 1);
    assert.equal(r[0].triggered_by, 'horaire');
    assert.ok(donnees.parUid(uid).trigger.dernier_creneau, 'le créneau est marqué');
    // Le périmètre fixe du déclencheur est la sortie du départ.
    assert.deepEqual(n.passages(r[0].id, 'a')[0].entrees.perimetre.map((p) => [p.repo_id, p.head]), [[repoId, 'develop']]);
    horloge(le(7, 2));
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    assert.equal(runs(uid).length, 1, 'un lancement par créneau');
    horloge(le(7, 1, 1));
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    await moteur.repos();
    assert.equal(runs(uid).length, 2, 'le lendemain, le créneau suivant');
  });

  test('U-DEC-02 Horaire : créneau manqué pendant un arrêt → pas de rattrapage', async () => {
    instantane();
    const uid = await creer('declencheur.horaire', { horaire: 'daily 07:00', depots: depotsDecl() });
    depuis(uid, le(6, 0));
    horloge(le(9, 30));   // le serveur redémarre deux heures et demie après le créneau
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    assert.equal(runs(uid).length, 0);
    assert.equal(journal(uid).length, 1, 'le créneau manqué est dit dans le journal du déclencheur');
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    assert.equal(journal(uid).length, 1, 'et une seule fois');
  });

  test('U-DEC-03 Horaire « sauter si rien n’a bougé » : têtes inchangées → sauté ; forge injoignable → lancé', async () => {
    instantane();
    const uid = await creer('declencheur.horaire', { horaire: 'daily 07:00', depots: depotsDecl(), sauter_si_inchange: true });
    depuis(uid, le(6, 0));
    horloge(le(7, 0));
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    await moteur.repos();
    assert.equal(runs(uid).length, 1, 'la première fois, il part');
    assert.deepEqual(donnees.parUid(uid).trigger.tetes, { [repoId]: 'sha-develop-1' });
    horloge(le(7, 0, 1));
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    assert.equal(runs(uid).length, 1, 'rien n’a bougé : sauté');
    app.state.branches[projet] = [{ name: 'develop', default: true, commit: { id: 'sha-develop-2' } }];
    horloge(le(7, 0, 2));
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    await moteur.repos();
    assert.equal(runs(uid).length, 2, 'un commit est arrivé : lancé');
    // La forge ne répond plus : « on ne sait pas » ne vaut pas « rien n'a bougé ».
    const sauve = app.state.branches[projet];
    delete app.state.branches[projet];
    horloge(le(7, 0, 3));
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    await moteur.repos();
    app.state.branches[projet] = sauve;
    assert.equal(runs(uid).length, 3);
  });

  test('Horaire « sauter si rien n’a bougé » : un dépôt à DEUX branches est relancé quand sa base bouge', async () => {
    instantane();
    const sauve = app.state.branches[projet];
    const poser = (develop, main) => { app.state.branches[projet] = [{ name: 'develop', default: true, commit: { id: develop } }, { name: 'main', commit: { id: main } }]; };
    poser('sha-d-1', 'sha-m-1');
    try {
      const uid = await creer('declencheur.horaire', { horaire: 'daily 07:00', depots: [{ depot: `gitlab:${projet}`, base: 'main', head: 'develop' }], sauter_si_inchange: true });
      depuis(uid, le(6, 0));
      horloge(le(7, 0));
      await declencheurs.tickHoraires(stock.horloge.maintenant());
      await moteur.repos();
      assert.equal(runs(uid).length, 1);
      assert.deepEqual(donnees.parUid(uid).trigger.tetes, { [repoId]: 'sha-d-1+sha-m-1' }, 'la branche, puis sa base');
      horloge(le(7, 0, 1));
      await declencheurs.tickHoraires(stock.horloge.maintenant());
      assert.equal(runs(uid).length, 1, 'aucune des deux n’a bougé : sauté');
      // Seule la BASE avance : c'est le cas « ma branche vient de prendre du retard ».
      poser('sha-d-1', 'sha-m-2');
      horloge(le(7, 0, 2));
      await declencheurs.tickHoraires(stock.horloge.maintenant());
      await moteur.repos();
      assert.equal(runs(uid).length, 2, 'la base a bougé : lancé');
    } finally { app.state.branches[projet] = sauve; }
  });

  test('U-DEC-04 Horaire : pipeline modifié ou réactivé → repart de maintenant', async () => {
    instantane();
    const uid = await creer('declencheur.horaire', { horaire: 'daily 07:00', depots: depotsDecl() });
    // Désarmé puis réarmé à l'instant réel : le créneau de ce matin, déjà passé, n'est pas dû.
    await app.api('PUT', `/api/pipelines/${uid}`, { enabled: false });
    const avant = Date.now();
    await app.api('PUT', `/api/pipelines/${uid}`, { enabled: true });
    assert.ok(Date.parse(donnees.parUid(uid).trigger.depuis) >= avant - 1000);
    horloge(new Date(Date.now() + 1000));
    await declencheurs.tickHoraires(stock.horloge.maintenant());
    assert.equal(runs(uid).length, 0);
    // Modifié : `depuis` est reposé aussi.
    const p = (await app.api('GET', `/api/pipelines/${uid}`)).body;
    const def = JSON.parse(JSON.stringify(p.definition));
    def.noeuds[0].params.horaire = 'daily 08:00';
    const t0 = Date.now();
    const r = await app.api('PUT', `/api/pipelines/${uid}`, { definition: def, version: p.version });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Date.parse(donnees.parUid(uid).trigger.depuis) >= t0 - 1000);
  });

  test('U-DEC-05 U-DEC-06 A-DEC-01 A-DEC-02 Événement : filtre par dépôt, branche cible, `ok=false` ; `mr.created` → périmètre avec MR, `verify.finished` → périmètre de ses cibles', async () => {
    instantane();
    const now = new Date().toISOString();
    const mr = (repo, iid, cible) => Number(app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, web_url, current_sha, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'abc123', 'to_review', ?)`).run(repo, iid, `MR ${iid}`, `feature/mr-${iid}`, cible, `https://forge.test/mr/${iid}`, now).lastInsertRowid);
    const filtre = await creer('declencheur.evenement', { evenement: 'mr.created', depots: [{ depot: `gitlab:${projet}` }], branche_cible: 'develop' });
    const tout = await creer('declencheur.evenement', { evenement: 'mr.created', max_par_jour: 50, simultanes: 5 });
    // A-DEC-01 : une MR du dépôt filtré, vers la branche visée.
    const m1 = mr(repoId, 101, 'develop');
    await emettre('mr.created', { mr_id: m1, iid: 101, project: projet, title: 'MR 101' });
    assert.equal(runs(filtre).length, 1);
    const p = n.passages(runs(filtre)[0].id, 'a')[0].entrees.perimetre;
    assert.deepEqual(p, [{ repo_id: repoId, base: 'develop', head: 'feature/mr-101', head_sha: 'abc123', mr_iid: 101, mr_url: 'https://forge.test/mr/101', mr_id: m1 }]);
    assert.equal(stock.passages(runs(filtre)[0].id)[0].sorties.titre, 'MR 101', 'le payload se lit en variables');
    // A-DEC-02 : un dépôt hors filtre ; une autre branche cible.
    await emettre('mr.created', { mr_id: mr(autreId, 102, 'develop'), iid: 102, project: 'grp/hors-filtre', title: 'MR 102' });
    await emettre('mr.created', { mr_id: mr(repoId, 103, 'main'), iid: 103, project: projet, title: 'MR 103' });
    assert.equal(runs(filtre).length, 1, 'ni l’autre dépôt, ni l’autre branche cible');
    assert.equal(runs(tout).length, 3, 'sans filtre, les trois partent');
    // U-DEC-06 / `ok=false` : `verify.finished`, seulement en échec ; le périmètre vient des cibles.
    const rouge = await creer('declencheur.evenement', { evenement: 'verify.finished', seulement_en_echec: true });
    const verif = (verdict) => Number(app.db.prepare("INSERT INTO verification (verifier_name, status, verdict, targets_json, created_at) VALUES ('v', 'done', ?, ?, ?)")
      .run(verdict, JSON.stringify([{ repo_id: repoId, branch: 'feature/v', head_sha: 'origin/feature/v' }]), now).lastInsertRowid);
    await emettre('verify.finished', { verification_id: verif('verified_pass'), verdict: 'verified_pass' });
    assert.equal(runs(rouge).length, 0, 'un vert ne déclenche pas');
    await emettre('verify.finished', { verification_id: verif('verified_fail'), verdict: 'verified_fail' });
    assert.equal(runs(rouge).length, 1);
    assert.deepEqual(n.passages(runs(rouge)[0].id, 'a')[0].entrees.perimetre, [{ repo_id: repoId, base: null, head: 'feature/v', head_sha: null }]);
  });

  test('U-DEC-07 un événement émis par un plugin (`jenkins.job.finished`) : le déclencheur l’écoute, le payload est en variables', async () => {
    instantane();
    const uid = await creer('declencheur.evenement', { evenement: 'jenkins.job.finished', seulement_en_echec: true },
      { corps: [nd('a', 'test.etape', 1, { texte: 'Console rouge : {{depart.chemin}} → {{depart.resultat}} ({{depart.url}})' })] });
    await emettre('jenkins.job.finished', { source: 'jenkins', path: 'equipe/build', number: 12, result: 'SUCCESS', ok: true, url: 'https://ci.test/12' });
    assert.equal(runs(uid).length, 0, 'un build vert ne déclenche pas');
    await emettre('jenkins.job.finished', { source: 'jenkins', path: 'equipe/build', number: 13, result: 'FAILURE', ok: false, url: 'https://ci.test/13' });
    assert.equal(runs(uid).length, 1);
    assert.equal(n.passages(runs(uid)[0].id, 'a')[0].params.texte, 'Console rouge : equipe/build → FAILURE (https://ci.test/13)');
  });

  /* PIPELINES COUPÉS (la politique de l'organisation recouvre `pipelines_enabled` à « 0 » ; ici la colonne est
     posée telle quelle) : un déclencheur pourtant armé ne lance rien — ni sur un événement, ni sur un ticket.
     Rallumés, le même événement le fait partir. */
  test('pipelines coupés : un déclencheur armé ne part pas ; rallumés, il repart', async () => {
    instantane();
    const uid = await creer('declencheur.evenement', { evenement: 'test.coupe', simultanes: 5 });
    const ticket = await creer('declencheur.ticket', { statut: 'Coupé', depots: depotsDecl(), simultanes: 5 });
    app.db.prepare("UPDATE local_config SET pipelines_enabled = '0' WHERE id = 1").run();
    try {
      await emettre('test.coupe', { n: 1 });
      assert.equal(runs(uid).length, 0, 'coupés : l’événement ne lance rien');
      assert.deepEqual(declencheurs.ticketChange({ key: 'PROJ-9', summary: 'x' }, { statut: 'Coupé' }), []);
      assert.equal(runs(ticket).length, 0, 'ni un ticket');
    } finally {
      app.db.prepare("UPDATE local_config SET pipelines_enabled = '1' WHERE id = 1").run();
    }
    await emettre('test.coupe', { n: 2 });
    assert.equal(runs(uid).length, 1, 'rallumés : il part');
    assert.equal(declencheurs.ticketChange({ key: 'PROJ-9', summary: 'x' }, { statut: 'Coupé' }).length, 1, 'le ticket aussi');
  });

  test('U-DEC-08 U-DEC-09 A-DEC-04 plafond par jour → refus écrit dans le journal ; simultanés : « mettre en attente » (un seul, le dernier) / « ignorer »', async () => {
    instantane();
    const jour = await creer('declencheur.evenement', { evenement: 'test.plafond', max_par_jour: 2, simultanes: 5 });
    for (let i = 1; i <= 3; i += 1) await emettre('test.plafond', { path: `p${i}` });
    assert.equal(runs(jour).length, 2);
    assert.equal(journal(jour).length, 3, 'deux lancements et un refus');
    // Simultanés : le premier lancement reste en cours ; les suivants attendent ou sont ignorés.
    n.vider();
    const attend = await creer('declencheur.evenement', { evenement: 'test.simul', simultanes: 1, si_occupe: 'attendre' });
    const ignore = await creer('declencheur.evenement', { evenement: 'test.simul', simultanes: 1, si_occupe: 'ignorer' });
    for (const p of ['un', 'deux', 'trois']) await emettre('test.simul', { path: p });
    assert.equal(runs(attend).length, 1);
    assert.equal(runs(ignore).length, 1);
    assert.equal(donnees.parUid(attend).trigger.en_attente.sorties.chemin, 'trois', 'un seul en attente : le dernier');
    assert.equal(donnees.parUid(ignore).trigger.en_attente, undefined);
    assert.equal(journal(attend).length, 3);
    assert.equal(journal(ignore).length, 3);
    // Le premier finit : celui qui attendait part au tick.
    n.finir('a');
    for (const uid of [attend, ignore]) await n.avancer(runs(uid)[0].id);
    n.etats.delete('a');
    const partis = declencheurs.viderAttente();
    await moteur.repos();
    assert.equal(partis.length, 1);
    assert.equal(runs(attend).length, 2);
    assert.equal(stock.passages(runs(attend)[1].id)[0].sorties.chemin, 'trois');
    assert.equal(donnees.parUid(attend).trigger.en_attente, null);
    assert.equal(runs(ignore).length, 1);
    const log = await app.api('GET', `/api/pipelines/${attend}/trigger-log`);
    assert.equal(log.status, 200);
    assert.ok(log.body.lignes.length >= 4, 'visible dans le journal du déclencheur');
    for (const uid of [attend, ignore]) for (const r of runs(uid)) await app.api('POST', `/api/pipeline-runs/${r.id}/stop`);
  });

  test('U-DEC-10 U-DEC-11 A-DEC-08 déclencheur désactivé ; mode démo → rien ne part ; un pipeline dupliqué a son déclencheur désactivé', async () => {
    instantane();
    const eteint = await creer('declencheur.evenement', { evenement: 'test.eteint' }, { armer: false });
    await emettre('test.eteint', { path: 'x' });
    assert.equal(runs(eteint).length, 0);
    const arme = await creer('declencheur.evenement', { evenement: 'test.demo' });
    const horaire = await creer('declencheur.horaire', { horaire: 'daily 07:00', depots: depotsDecl() });
    depuis(horaire, le(6, 0));
    process.env.MERGERIE_DEMO = '1';
    try {
      await emettre('test.demo', { path: 'x' });
      horloge(le(7, 1));
      await declencheurs.tickHoraires(stock.horloge.maintenant());
      assert.deepEqual(declencheurs.ticketChange({ key: 'ABC-1' }, { coche: true }), []);
    } finally { delete process.env.MERGERIE_DEMO; }
    assert.equal(runs(arme).length, 0, 'en démo, aucun déclencheur ne part');
    assert.equal(runs(horaire).length, 0);
    // U-DEC-11
    const copie = (await app.api('POST', `/api/pipelines/${arme}/duplicate`)).body;
    assert.equal(copie.enabled, false);
    await emettre('test.demo', { path: 'y' });
    assert.equal(runs(arme).length, 1);
    assert.equal(runs(copie.uid).length, 0);
    // Un déclencheur manuel ne s'arme pas.
    const manuel = await creer('declencheur.manuel', {}, { armer: false });
    assert.equal((await app.api('PUT', `/api/pipelines/${manuel}`, { enabled: true })).status, 400);
  });

  /* « MR MERGÉE » (`mr.merged`) : émis une fois, à la transition de la date de merge (`data/mr-merge.js`), par le
     rafraîchissement comme par les boutons « Merger ». Le périmètre est la BRANCHE CIBLE au commit de merge — la
     source est souvent supprimée. Un merge de plus de 24 h ne déclenche rien. */
  test('MR mergée : un lancement sur la branche cible au commit de merge, une seule fois ; un vieux merge ne déclenche rien', async () => {
    instantane();
    const uid = await creer('declencheur.evenement', { evenement: 'mr.merged', branche_cible: 'develop', simultanes: 5 });
    const { noterMerge } = require('../src/data/mr-merge');
    const now = new Date().toISOString();
    const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const mr = (iid, cible) => Number(app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, web_url, current_sha, merge_commit_sha, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'abc123', ?, 'to_review', ?)`).run(repoId, iid, `MR ${iid}`, `feature/m-${iid}`, cible, `https://forge.test/mr/${iid}`, sha, now).lastInsertRowid);

    // `noterMerge` rend la promesse de l'émission : on attend que les abonnés aient été servis, pas une durée.
    const merge = async (id, quand) => { const e = noterMerge(id, quand); if (e) await e; await moteur.repos(); return !!e; };
    const m1 = mr(301, 'develop');
    assert.equal(await merge(m1, now), true);
    assert.equal(runs(uid).length, 1);
    // Le passage du départ porte ce que le déclencheur a transmis (le nœud suivant joue ensuite, à son rythme).
    assert.deepEqual(stock.passages(runs(uid)[0].id)[0].sorties.perimetre,
      [{ repo_id: repoId, base: 'develop', head: 'develop', head_sha: sha, mr_iid: 301, mr_url: 'https://forge.test/mr/301', mr_id: m1 }]);

    assert.equal(await merge(m1, now), false, 'une seconde fois : la date est déjà là, rien ne part');
    assert.equal(runs(uid).length, 1);

    assert.equal(await merge(mr(302, 'main'), now), true, 'l’événement part…');
    assert.equal(runs(uid).length, 1, '…mais la branche cible filtrée n’est pas la bonne');

    const vieux = mr(303, 'develop');
    assert.equal(await merge(vieux, new Date(Date.now() - 30 * 3600 * 1000).toISOString()), false, 'un merge de 30 h : pas d’événement');
    assert.equal(runs(uid).length, 1);
    assert.ok(app.db.prepare('SELECT merged_at FROM mr WHERE id = ?').get(vieux).merged_at, 'la date, elle, est posée');
  });

  /* « TAG CRÉÉ » (`tag.created`), dans la même idée : vu au rafraîchissement (`notes/tags.js`), lu sur la forge
     SEULEMENT tant que quelqu'un écoute — les pipelines ne s'abonnent que si un déclencheur armé le cite. La première
     lecture d'un dépôt pose la référence sans rien lancer ; un tag annoté de plus de 24 h ne part pas. */
  test('Tag créé : la première lecture ne lance rien, un nouveau tag lance une fois au commit tagué ; personne à l’écoute, aucun appel', async () => {
    instantane();
    const tags = require('../src/notes/tags');
    const { getConfig } = require('../src/data/config');
    const repo = app.db.prepare('SELECT * FROM repo WHERE id = ?').get(repoId);
    const lire = async () => { const r = await tags.depot(getConfig(), repo); await r.emis; await moteur.repos(); return r.partis.map((x) => x.name); };
    declencheurs.rafraichirAbonnements();
    assert.equal(tags.ecoute(), false, 'aucun pipeline ne cite tag.created : personne n’écoute');
    assert.equal((await tags.tour(getConfig())).depots, 0, 'et la découverte ne lit pas les tags');

    const uid = await creer('declencheur.evenement', { evenement: 'tag.created', depots: depotsDecl(), simultanes: 5 });
    declencheurs.rafraichirAbonnements();
    assert.equal(tags.ecoute(), true);
    const sha = 'b1c2d3e4f5a60718293a4b5c6d7e8f9012345678';
    const tag = (name, extra = {}) => ({ name, target: `tagobj-${name}`, message: '', commit: { id: sha, committed_date: new Date().toISOString() }, ...extra });
    app.state.tags[projet] = [tag('v1.0.0')];
    assert.deepEqual(await lire(), [], 'première lecture : la référence, rien ne part');
    assert.equal(runs(uid).length, 0);

    app.state.tags[projet].push(tag('v1.1.0'));
    assert.deepEqual(await lire(), ['v1.1.0']);
    assert.equal(runs(uid).length, 1);
    assert.deepEqual(stock.passages(runs(uid)[0].id)[0].sorties.perimetre,
      [{ repo_id: repoId, base: null, head: 'v1.1.0', head_sha: sha, tag: 'v1.1.0' }]);
    assert.equal(stock.passages(runs(uid)[0].id)[0].sorties.titre, 'v1.1.0');
    assert.deepEqual(await lire(), [], 'déjà vu : rien');

    app.state.tags[projet].push(tag('v0.9.0-ancien', { message: 'vieux', created_at: new Date(Date.now() - 30 * 3600 * 1000).toISOString() }));
    assert.deepEqual(await lire(), [], 'un tag annoté de 30 h : rien');
    assert.equal(runs(uid).length, 1);

    assert.equal((await app.api('PUT', `/api/pipelines/${uid}`, { enabled: false })).status, 200);
    declencheurs.rafraichirAbonnements();
    assert.equal(tags.ecoute(), false, 'le pipeline désarmé : on se désabonne, le cœur arrête de guetter');
  });

  test('U-DEC-12 U-DEC-13 Ticket : passage dans le statut visé → un lancement, autre statut → rien ; trois tickets cochés → trois lancements', async () => {
    instantane();
    const uid = await creer('declencheur.ticket', { statut: 'En cours', depots: depotsDecl(), simultanes: 5 },
      { corps: [nd('a', 'test.etape', 1, { texte: '{{depart.ticket.key}} — {{depart.ticket.summary}}' })] });
    assert.deepEqual(declencheurs.ticketChange({ key: 'abc-1', summary: 'Un ticket' }, { statut: 'À faire' }), []);
    assert.equal(runs(uid).length, 0);
    const partis = declencheurs.ticketChange({ key: 'abc-1', summary: 'Un ticket' }, { statut: 'en cours' });
    await moteur.repos();
    assert.equal(partis.length, 1);
    assert.equal(runs(uid)[0].triggered_by, 'ticket');
    assert.equal(n.passages(runs(uid)[0].id, 'a')[0].params.texte, 'ABC-1 — Un ticket');
    assert.deepEqual(n.passages(runs(uid)[0].id, 'a')[0].entrees.perimetre.map((p) => p.repo_id), [repoId]);
    // U-DEC-13 : cochés dans « Mes tickets ».
    const r = await app.api('POST', `/api/pipelines/${uid}/tickets`, { tickets: [{ key: 'ABC-2', summary: 'deux' }, { key: 'ABC-3', summary: 'trois' }, 'abc-4'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await moteur.repos();
    assert.equal(r.body.runs.length, 3);
    assert.equal(runs(uid).length, 4);
    assert.deepEqual(runs(uid).slice(1).map((x) => stock.passages(x.id)[0].sorties.ticket.key), ['ABC-2', 'ABC-3', 'ABC-4']);
    const manuel = await creer('declencheur.manuel', {}, { armer: false });
    assert.equal((await app.api('POST', `/api/pipelines/${manuel}/tickets`, { tickets: ['ABC-9'] })).status, 400);
  });

  test('U-DEC-14 U-DEC-15 A-DEC-07 Simuler : ce que chaque nœud ferait, écritures dehors signalées, AUCUNE ligne créée ; budget Jira : un appel par nœud', async () => {
    const corps = [
      nd('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true, mr: 'brouillon' }),
      nd('verif', 'verification', 2, { verificateurs: [] }),
      nd('mr', 'merge_request', 3, { variante: 'merger' }),
      nd('lire', 'jira', 4, { variante: 'lire', cle_ticket: 'ABC-1' }),
      nd('statut', 'jira', 5, { variante: 'statut', cle_ticket: 'ABC-1', statut: 'En review' }),
      nd('dire', 'jira', 6, { variante: 'commenter', cle_ticket: 'ABC-1', texte: 'fait' }),
    ];
    const fleches = ['codage', 'verif', 'mr', 'lire', 'statut', 'dire'].map((c, i, t) => ({ id: `f${i + 1}`, de: i ? t[i - 1] : 'depart', issue: i === 2 ? 'vert' : 'fait', vers: c }));
    seq += 1;
    const definition = { format: 1, formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }], noeuds: [nd('depart', 'declencheur.manuel', 0), ...corps], fleches };
    const p = (await app.api('POST', '/api/pipelines', { name: `À simuler ${seq}`, definition })).body;
    const compter = () => ['pipeline_run', 'pipeline_run_node', 'task', 'verification', 'mr'].map((t) => app.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n);
    const avant = compter();
    const r = await app.api('POST', `/api/pipelines/${p.uid}/simulate`, { entrees: { depots: [{ repo_id: repoId, base: 'main', head: 'ai/sim' }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(compter(), avant, 'aucune session, MR ni vérification créée');
    assert.deepEqual(r.body.etapes.map((e) => e.cle), ['depart', 'codage', 'verif', 'mr', 'lire', 'statut', 'dire']);
    assert.deepEqual(r.body.ecritures, ['codage', 'mr', 'statut', 'dire'], 'ce qui écrit sur la forge (le Codage pousse) et dans Jira est signalé');
    assert.deepEqual(r.body.depots, [{ projet, base: 'main', head: 'ai/sim' }]);
    assert.ok(r.body.etapes.every((e) => typeof e.fait === 'string' && e.fait.length > 0));
    // U-DEC-15 : lire = 2 (le ticket, ses commentaires), statut = 2 (les transitions, puis le passage), commenter = 1.
    assert.equal(r.body.budget_jira, 5);
    assert.equal(p.budget_jira, 5, 'annoncé à l’enregistrement');
    assert.deepEqual(p.ecritures, ['codage', 'mr', 'statut', 'dire']);
  });

  test('A-DEC-05 U-MOT-51 un lancement dont un nœud émet l’événement écouté ne se relance pas lui-même', async () => {
    instantane();
    const uid = await creer('declencheur.evenement', { evenement: 'session.finished', simultanes: 5 });
    const now = new Date().toISOString();
    await emettre('session.finished', { kind: 'task', id: 987001, action: 'run', status: 'done' });
    assert.equal(runs(uid).length, 1, 'une session quelconque le déclenche');
    // Une session née de CE lancement finit : ignorée, et c'est écrit.
    const taskId = Number(app.db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, status, created_at, updated_at, pipeline_run_id)
      VALUES (?, 'code', 'p', 'f/x', 'pushed', ?, ?, ?)`).run(repoId, now, now, runs(uid)[0].id).lastInsertRowid);
    const avant = journal(uid).length;
    await emettre('session.finished', { kind: 'task', id: taskId, action: 'run', status: 'done' });
    assert.equal(runs(uid).length, 1);
    assert.equal(journal(uid).length, avant + 1);
  });

  test('A-DEC-06 écriture dehors dans un pipeline déclenché tout seul, non cochée : refus à l’activation', async () => {
    const corps = [nd('c', 'test.ecrit', 1)];
    const uid = await creer('declencheur.evenement', { evenement: 'test.ecrit' }, { armer: false, corps, fleches: [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'c' }] });
    const refus = await app.api('PUT', `/api/pipelines/${uid}`, { enabled: true });
    assert.equal(refus.status, 400);
    assert.equal(refus.body.code, 'ECRITURES');
    assert.deepEqual(refus.body.noeuds, ['c']);
    assert.equal(donnees.parUid(uid).enabled, false);
    // Coché dans les paramètres du déclencheur : l'activation passe.
    const p = (await app.api('GET', `/api/pipelines/${uid}`)).body;
    const def = JSON.parse(JSON.stringify(p.definition));
    def.noeuds[0].params.ecritures_autorisees = true;
    assert.equal((await app.api('PUT', `/api/pipelines/${uid}`, { definition: def, version: p.version })).status, 200);
    assert.equal((await app.api('PUT', `/api/pipelines/${uid}`, { enabled: true })).body.enabled, true);
    /* Ce qui POUSSE compte comme une écriture : une Convergence sous `mr.created` pousserait ses correctifs sur
       la branche de la MR de n'importe quel collègue — refusée tant que la case n'est pas cochée. */
    const conv = await creer('declencheur.evenement', { evenement: 'mr.created' }, { armer: false, corps: [nd('conv', 'convergence', 1)], fleches: [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'conv' }] });
    const refusConv = await app.api('PUT', `/api/pipelines/${conv}`, { enabled: true });
    assert.equal(refusConv.status, 400, JSON.stringify(refusConv.body));
    assert.equal(refusConv.body.code, 'ECRITURES');
    assert.deepEqual(refusConv.body.noeuds, ['conv']);
    assert.equal(donnees.parUid(conv).enabled, false);
    // On décoche alors qu'il est armé : il est désarmé plutôt que laissé partir.
    const p2 = (await app.api('GET', `/api/pipelines/${uid}`)).body;
    const def2 = JSON.parse(JSON.stringify(p2.definition));
    def2.noeuds[0].params.ecritures_autorisees = false;
    const r = await app.api('PUT', `/api/pipelines/${uid}`, { definition: def2, version: p2.version });
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, false);
  });
});
