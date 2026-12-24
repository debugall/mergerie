'use strict';
/* L'ONGLET LIVE — un seul écran, qui passe tout seul, zone par zone, du direct à la veille.
 *
 * Ce qui est prouvé :
 *   — par l'API : `vivant` zone par zone (rien de récent → tout en veille ; un job fini il y a
 *     cinq secondes → agents en direct ; une minute plus tard → retour en veille ; une
 *     vérification qui tourne → bandeau en direct), le replay de la dernière journée active, la
 *     carte des dépôts, les fiches tirées de Jira SANS appel (ticket clos / merge request ouverte,
 *     tickets livrés), ce qui arrive (session récurrente) ;
 *   — à l'écran : la veille au chargement (noms des dépôts en clair, replay, fiches, compte à
 *     rebours, ruban des merges), puis la bascule AUTOMATIQUE d'une zone en direct quand
 *     l'activité arrive — sans aucun clic — pendant que les autres zones restent en veille, et
 *     son retour en veille quand l'activité vieillit.
 *
 * Les données sont posées en base (`app.db`) : un vrai job d'agent prendrait des minutes pour un
 * écran qui ne fait que lire. Les animations sont coupées (`reducedMotion`) : le test lit des
 * états, pas des images en mouvement. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels } = require('./helpers/app');
const seed = require('./helpers/stats-seed');

const { dispo } = navigateurDispo();
const S = 1000;

describe('Live — direct et veille, zone par zone', () => {
  let app; let db; let ids; let agentConverge; let multi;
  const ilYa = (ms) => new Date(Date.now() - ms).toISOString();
  /* « Vieilli » = il y a trois jours : plus rien de direct, et hors du replay d’hier à toute heure
     (deux jours moins une heure tombait dans « hier » passé 23 h). */
  const VIEUX = () => ilYa(3 * 24 * 3600 * S);
  // Hier à heure fixe : le replay doit retrouver la journée, quelle que soit l'heure du test.
  const hier = (h) => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(h, 0, 0, 0); return d.toISOString(); };

  before(async () => {
    app = await startApp();
    // Les pipelines sont expérimentaux : activés, pour que l'horaire armé (« Release du soir ») arrive dans « Ce qui arrive ».
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure();
    ({ db } = app);
    ids = await seed.creerDepots(app, ['grp/alpha', 'grp/beta']);
    const feed = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)');
    feed.run('mr_opened', 11, 'grp/alpha', 'Personne Secrète', 'Ouverture de la veille', hier(9));
    feed.run('mr_merged', 12, 'grp/alpha', 'Personne Secrète', 'Merge de la veille', hier(15));
    // Ticket clos chez Jira (tel que la base le connaît), merge request encore ouverte.
    const ouverte = seed.insererMr(db, ids['grp/beta'], 21, { titre: 'Encore ouverte', statut: 'to_review' });
    db.prepare("UPDATE mr SET ticket_jira_key = 'LIVE-7', ticket_jira_category = 'done' WHERE id = ?").run(ouverte);
    // Un ticket livré : sa merge request est mergée cette semaine.
    const livree = seed.insererMr(db, ids['grp/alpha'], 12, { titre: 'Merge de la veille', statut: 'done', merge: ilYa(20 * 3600 * S) });
    db.prepare("UPDATE mr SET ticket_jira_key = 'LIVE-3' WHERE id = ?").run(livree);
    // Deux verdicts sur grp/alpha : de quoi tracer la scène « taux de vert par dépôt » du bandeau.
    for (const verdict of ['verified_pass', 'verified_fail']) {
      db.prepare(`INSERT INTO verification (verifier_name, status, verdict, targets_json, started_at, finished_at, created_at)
        VALUES ('integ', 'done', ?, ?, ?, ?, ?)`).run(verdict, JSON.stringify([{ repo_id: ids['grp/alpha'], mr_id: null }]), VIEUX(), VIEUX(), VIEUX());
    }
    /* Une session récurrente : « ce qui arrive ». Son dernier créneau (lundi passé) est marqué tiré : sinon le
       planificateur, qui passe chaque minute, la lance pour de vrai au milieu du fichier — un job en erreur
       (forge factice) garde la zone des agents en direct. */
    db.prepare(`INSERT INTO recurrence (uid, label, kind, spec, payload_json, skip_unchanged, keep_last, paused, last_fired_at, created_at, updated_at)
      VALUES ('rec-live', 'Audit hebdomadaire', 'code', 'weekly mon 07:00', ?, 0, 4, 0, ?, ?, ?)`)
      .run(JSON.stringify({ kind: 'code', prompt: 'audit', targets: [{ repo_id: ids['grp/alpha'], branch: 'ai/audit', base_branch: 'main' }] }), ilYa(-S), ilYa(S), ilYa(S));
    // Deux merges la semaine d'avant : la tuile « Merges » descend d'un cran (1 contre 2).
    feed.run('mr_merged', 5, 'grp/beta', 'Personne Secrète', 'Merge d’il y a neuf jours', ilYa(9 * 24 * 3600 * S));
    feed.run('mr_merged', 6, 'grp/beta', 'Personne Secrète', 'Merge d’il y a dix jours', ilYa(10 * 24 * 3600 * S));
    /* Deux todos à échéance : la partagée montre son titre, la personnelle seulement sa priorité.
       Dans moins d'une heure : elles passent avant la récurrence du lundi à toute heure du test. */
    const todo = db.prepare(`INSERT INTO todo (title, priority, shared, due_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`);
    const dans = (ms) => new Date(Date.now() + ms).toISOString();
    todo.run('Relire le lot avant vendredi', 'normal', 1, dans(30 * 60 * 1000), ilYa(S), ilYa(S));
    todo.run('Appeler le notaire', 'high', 0, dans(50 * 60 * 1000), ilYa(S), ilYa(S));
    /* Un pipeline armé sur un horaire quotidien, cinq heures plus tard : son prochain créneau
       s'affiche. Son départ est daté de maintenant, le tick ne le fait donc pas partir. */
    const h = new Date(Date.now() + 5 * 3600 * 1000);
    const def = { noeuds: [{ cle: 'depart', type: 'declencheur.horaire', nom: 'Départ', x: 0, y: 0, params: { horaire: `daily ${h.getHours()}:${String(h.getMinutes()).padStart(2, '0')}` } }], liens: [] };
    db.prepare(`INSERT INTO pipeline (uid, name, definition_json, enabled, draft, trigger_json, created_at, updated_at) VALUES ('pl-live', 'Release du soir', ?, 1, 0, ?, ?, ?)`)
      .run(JSON.stringify(def), JSON.stringify({ depuis: new Date().toISOString() }), new Date().toISOString(), new Date().toISOString());
  });

  after(async () => { if (app) await app.stop(); });

  // Un job d'agent fini à `quand`, avec son journal : ce que la zone « agents » montre.
  function jobFini(quand, lignes) {
    const tache = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, jira_key, created_at, updated_at)
      VALUES (?, 'Cache des tarifs', 'ai/cache', 'main', 'committed', 'code', 'Cache des tarifs', 'LIVE-42', ?, ?)`).run(ids['grp/alpha'], quand, quand).lastInsertRowid;
    db.prepare("INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at) VALUES (?, ?, 'ai/cache', 'main', 'committed', ?)").run(tache, ids['grp/alpha'], quand);
    const job = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, target_kind, target_id)
      VALUES ('task', 'done', 1, 1, 'ok', ?, ?, 'task', ?)`).run(ilYa(5 * 60 * S), quand, tache).lastInsertRowid;
    for (const l of lignes) db.prepare('INSERT INTO job_log (job_id, mr_id, ts, text) VALUES (?, NULL, ?, ?)').run(job, quand, l);
    return job;
  }

  test('rien de récent : toutes les zones en veille', async () => {
    const r = await app.api('GET', '/api/live');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.vivant, { agents: false, verifs: false, mrs: false, activite: false });
    assert.equal(r.body.en_direct, false);
  });

  test('la veille : replay d’hier, carte des dépôts, fiches Jira sans appel, ce qui arrive', async () => {
    const r = await app.api('GET', '/api/live/veille?fresh=1');
    assert.equal(r.status, 200, r.text);
    const v = r.body;
    assert.equal(v.replay.jours, 1);
    assert.deepEqual(v.replay.evenements.map((e) => e.type), ['mr_opened', 'mr_merged'], 'dans l’ordre de la journée');
    assert.ok(!JSON.stringify(v).includes('Personne Secrète'), 'aucun nom de personne ne sort');
    assert.deepEqual(v.depots.map((d) => d.project).sort(), ['grp/alpha', 'grp/beta']);
    const alpha = v.depots.find((d) => d.project === 'grp/alpha');
    assert.equal(alpha.merges, 1);
    // Le dernier merge de chaque dépôt, pour le projecteur de la carte — même hors de la semaine.
    assert.deepEqual(alpha.dernier_merge && [alpha.dernier_merge.mr, alpha.dernier_merge.titre], ['!12', 'Merge de la veille']);
    const beta = v.depots.find((d) => d.project === 'grp/beta');
    assert.equal(beta.merges, 0);
    assert.equal(beta.dernier_merge.mr, '!5', 'neuf jours : hors de la semaine, mais c’est bien le dernier');
    // Les MR ouvertes en conflit d'un dépôt : le requin de l'aquarium.
    assert.equal(beta.conflits, 0);
    db.prepare("UPDATE mr SET has_conflicts = 1 WHERE repo_id = ? AND merged_at IS NULL").run(ids['grp/beta']);
    const frais = (await app.api('GET', '/api/live/veille?fresh=1')).body;
    assert.equal(frais.depots.find((d) => d.project === 'grp/beta').conflits, 1);
    db.prepare('UPDATE mr SET has_conflicts = 0 WHERE repo_id = ?').run(ids['grp/beta']);
    const fiche = (cle) => v.affiche.find((a) => a.cle === cle);
    assert.equal(fiche('reconcilier').tickets[0].key, 'LIVE-7');
    assert.deepEqual(fiche('livres').keys, ['LIVE-3']);
    const semaine = fiche('semaine');
    assert.equal(semaine.merges, 1);
    assert.equal(semaine.detail.merges.precedent, 2, 'la semaine d’avant, pour la tendance');
    assert.equal(semaine.detail.merges.jours.length, 7);
    assert.equal(semaine.detail.merges.jours.reduce((a, b) => a + b, 0), 1);
    const rdv = (type) => v.a_venir.filter((a) => a.type === type);
    assert.equal(rdv('recurrence')[0].titre, 'Audit hebdomadaire');
    assert.ok(Date.parse(rdv('recurrence')[0].at) > Date.now());
    // Les todos à échéance : le titre d'une todo partagée seulement.
    assert.deepEqual(rdv('todo').map((t) => [t.titre, t.priorite]), [['Relire le lot avant vendredi', 'normal'], [null, 'high']]);
    assert.ok(!JSON.stringify(v).includes('Appeler le notaire'), 'le titre d’une todo personnelle ne sort pas');
    // Le pipeline armé sur un horaire : son prochain créneau, dans cinq heures.
    const pl = rdv('pipeline')[0];
    assert.equal(pl.titre, 'Release du soir');
    assert.ok(Math.abs(Date.parse(pl.at) - (Date.now() + 5 * 3600 * 1000)) < 2 * 60 * 1000, pl.at);
    assert.equal(v.merges[0].mr, '!12');
    // La semaine heure par heure (heures UTC, le front les range en heures locales) et le circuit de la semaine.
    assert.ok(v.semaine_heures.every((h) => /T\d\d:00:00\.000Z$/.test(h.at) && h.n > 0), JSON.stringify(v.semaine_heures));
    assert.ok(v.semaine_heures.reduce((a, h) => a + h.n, 0) >= 2, 'au moins l’ouverture et le merge d’hier');
    assert.deepEqual(Object.keys(v.circuit), ['ouvertes', 'reviews', 'verifs', 'merges']);
    assert.equal(v.circuit.merges, 1);
  });

  test('un job fini il y a cinq secondes allume les agents ; une minute plus tard, la zone repasse en veille', async () => {
    const job = jobFini(ilYa(5 * S), ['Lecture du ticket', 'npm test — 48 verts']);
    let r = await app.api('GET', '/api/live');
    assert.equal(r.body.vivant.agents, true);
    assert.equal(r.body.vivant.verifs, false, 'zone par zone : le bandeau reste en veille');
    const a = r.body.agents.find((x) => x.job_id === job);
    assert.equal(a.statut, 'done');
    assert.equal(a.jira_key, 'LIVE-42');
    assert.deepEqual(a.projets, ['grp/alpha']);
    assert.deepEqual(a.lignes, ['Lecture du ticket', 'npm test — 48 verts']);
    // Une session de codage : son déroulé (la frise des cartes), pour que la tuile le coche ; pas de convergence.
    assert.deepEqual(a.deroule.map((e) => `${e.cle}:${e.etat}`), ['code:fait']);
    assert.equal(a.convergence, null);
    // Le fil d'activité le raconte aussi.
    assert.equal(r.body.vivant.activite, true);
    assert.ok(r.body.activite.some((e) => e.id === `job-${job}`));

    db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(ilYa(r.body.maintien_ms + 5 * S), job);
    r = await app.api('GET', '/api/live');
    assert.equal(r.body.vivant.agents, false, 'passé le maintien, la zone n’a plus rien de direct');
    db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(VIEUX(), job);
  });

  test('une vérification qui tourne met le bandeau en direct ; une merge request qui bouge, la zone des MR', async () => {
    const v = db.prepare(`INSERT INTO verification (verifier_name, status, targets_json, started_at, created_at)
      VALUES ('integ', 'running', ?, ?, ?)`).run(JSON.stringify([{ repo_id: ids['grp/beta'], mr_id: null }]), ilYa(S), ilYa(S)).lastInsertRowid;
    const f = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)')
      .run('mr_merged', 30, 'grp/beta', 'x', 'Mergée à l’instant', ilYa(2 * S)).lastInsertRowid;
    const r = await app.api('GET', '/api/live');
    assert.equal(r.body.vivant.verifs, true);
    assert.deepEqual(r.body.verifs[0].projets, ['grp/beta']);
    assert.equal(r.body.vivant.mrs, true);
    assert.deepEqual(r.body.mrs.map((m) => [m.mr, m.etape]), [['!30', 'merged']]);
    db.prepare("UPDATE verification SET status = 'done', verdict = 'verified_pass', finished_at = ? WHERE id = ?").run(VIEUX(), v);
    db.prepare('UPDATE feed SET at = ? WHERE id = ?').run(VIEUX(), f);
  });

  test('un agent qui converge : sa boucle (note visée, passes, notes de chaque review) et son déroulé', async () => {
    const quand = ilYa(3 * S);
    const tache = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, auto_push, converge_after, created_at, updated_at)
      VALUES (?, 'Paliers', 'ai/paliers', 'main', 'pushed', 'code', 'Remises par palier', 1, 1, ?, ?)`).run(ids['grp/beta'], ilYa(600 * S), quand).lastInsertRowid;
    db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, mr_iid, updated_at)
      VALUES (?, ?, 'ai/paliers', 'main', 'pushed', 'abc', 21, ?)`).run(tache, ids['grp/beta'], quand);
    const mr = db.prepare('SELECT id FROM mr WHERE repo_id = ? AND iid = 21').get(ids['grp/beta']).id;
    /* La boucle et le job partent au même instant : deux `ilYa()` séparés les décalaient de quelques ms sous charge,
       la boucle tombait avant le job et hors de sa fenêtre. */
    const debut = ilYa(300 * S);
    const run = db.prepare(`INSERT INTO convergence_run (mr_id, status, threshold, max_passes, passes_done, start_note, best_note, notes_json, started_at, finished_at)
      VALUES (?, 'converged', 8, 3, 1, 6.2, 8.1, '[6.2,8.1]', ?, ?)`).run(mr, debut, quand).lastInsertRowid;
    const job = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, target_kind, target_id)
      VALUES ('converge-session', 'done', 1, 1, 'ok', ?, ?, 'task', ?)`).run(debut, quand, tache).lastInsertRowid;
    const r = await app.api('GET', '/api/live');
    const a = r.body.agents.find((x) => x.job_id === job);
    assert.deepEqual(a.convergence, { seuil: 8, max: 3, passes: 1, phase: null, statut: 'converged', notes: [6.2, 8.1], meilleure: 8.1 });
    assert.ok(a.deroule.some((e) => e.cle === 'review' && e.etat === 'fait'), JSON.stringify(a.deroule));
    agentConverge = { job, tache, run };
    // L'écran s'ouvre au repos : le job vieillit, le test de la tuile le rajeunira.
    db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(VIEUX(), job);
  });

  /* UNE SESSION SUR TROIS DÉPÔTS, en plein travail : alpha est fait, beta tourne (le journal l'a ouvert il y a une
     minute), gamma attend son tour. Un vrai job prendrait des minutes : on l'inscrit dans les jobs actifs de la
     file, le temps du test, comme l'ordonnanceur le ferait. Quatre sessions passées de deux dépôts en dix minutes
     donnent la durée habituelle d'un dépôt : cinq minutes. */
  function sessionMulti() {
    const { active } = require('../src/jobs/file');
    const gamma = db.prepare("INSERT INTO repo (project, url, enabled, created_at) VALUES ('grp/gamma', 'https://gitlab.test/grp/gamma.git', 0, ?)").run(VIEUX()).lastInsertRowid;
    const J = 24 * 3600 * S;
    const passe = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at)
      VALUES ('task', 'done', 1, 1, 'ok', ?, ?)`);
    const sep = db.prepare('INSERT INTO job_log (job_id, mr_id, ts, text) VALUES (?, NULL, ?, ?)');
    for (const j of [20, 21, 22, 23]) {
      const id = passe.run(ilYa(j * J + 600 * S), ilYa(j * J)).lastInsertRowid;
      sep.run(id, ilYa(j * J + 600 * S), '──────── grp/x · ai/a ────────');
      sep.run(id, ilYa(j * J + 300 * S), '──────── grp/y · ai/a ────────');
    }
    const tache = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, created_at, updated_at)
      VALUES (?, 'Trois dépôts', 'ai/trois', 'main', 'running', 'code', 'Renommer le client partout', ?, ?)`).run(ids['grp/alpha'], VIEUX(), VIEUX()).lastInsertRowid;
    const cible = db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at)
      VALUES (?, ?, 'ai/trois', 'main', ?, ?, ?)`);
    const cibles = {
      alpha: cible.run(tache, ids['grp/alpha'], 'committed', 'abc', VIEUX()).lastInsertRowid,
      beta: cible.run(tache, ids['grp/beta'], 'running', null, VIEUX()).lastInsertRowid,
      gamma: cible.run(tache, gamma, 'new', null, VIEUX()).lastInsertRowid,
    };
    const job = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, target_kind, target_id)
      VALUES ('task', 'done', 1, 0, 'en cours', ?, ?, 'task', ?)`).run(ilYa(400 * S), VIEUX(), tache).lastInsertRowid;
    const debutBeta = ilYa(60 * S);
    sep.run(job, ilYa(400 * S), '──────── grp/alpha · ai/trois ────────');
    sep.run(job, ilYa(390 * S), 'Lecture du code');
    sep.run(job, debutBeta, '──────── grp/beta · ai/trois ────────');
    // Allumé : le job tourne (en base et dans la file) ; éteint : fini depuis longtemps, rien ne reste en direct.
    const allumer = () => {
      db.prepare("UPDATE job SET status = 'running', finished_at = NULL WHERE id = ?").run(job);
      active.set(job, { ctx: {}, entry: { jobId: job, kind: 'task', taskId: tache, action: 'run', opts: {} }, lane: 'main' });
    };
    const eteindre = () => {
      active.delete(job);
      db.prepare("UPDATE job SET status = 'done', finished_at = ? WHERE id = ?").run(VIEUX(), job);
    };
    return { job, tache, cibles, debutBeta, allumer, eteindre };
  }

  test('une session sur plusieurs dépôts : chacun son état, celui qui attend son tour et vers quelle heure', async () => {
    multi = sessionMulti();
    multi.allumer();
    try {
      const r = await app.api('GET', '/api/live');
      const a = r.body.agents.find((x) => x.job_id === multi.job);
      assert.equal(a.statut, 'running');
      assert.deepEqual(a.depots.map((d) => [d.projet, d.etat, d.rang ?? null]),
        [['grp/alpha', 'fait', null], ['grp/beta', 'en_cours', null], ['grp/gamma', 'attente', 1]]);
      const [, beta, gamma] = a.depots;
      assert.equal(beta.depuis, multi.debutBeta, 'le dépôt en cours depuis que le journal l’a ouvert');
      assert.equal(a.par_depot_s, 300, 'dix minutes pour deux dépôts : cinq par dépôt');
      assert.equal(Date.parse(gamma.prevu_at) - Date.parse(multi.debutBeta), 300 * S, 'gamma part quand beta aura fini');
      assert.equal(a.habituel_s, 900, 'trois dépôts dans ce job, cinq minutes chacun');
      assert.deepEqual(a.communes, []);
    } finally { multi.eteindre(); }

    // Fini : plus personne n'attend — gamma n'a pas été lancé, rien ne le date.
    db.prepare("UPDATE job SET status = 'done', finished_at = ? WHERE id = ?").run(ilYa(S), multi.job);
    const r = await app.api('GET', '/api/live');
    const a = r.body.agents.find((x) => x.job_id === multi.job);
    assert.deepEqual(a.depots.map((d) => d.etat), ['fait', 'en_cours', 'a_venir']);
    assert.ok(a.depots.every((d) => !d.prevu_at));
    db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(VIEUX(), multi.job);
  });

  test('une session commune n’a pas de tour : tous ses dépôts avancent ensemble', () => {
    const { suiviDepots } = require('../src/jobs/live');
    const wf = { etapes: [
      { cle: 'code', etat: 'en_cours' },
      { cle: 'commit', etat: 'a_venir', cible: 1 }, { cle: 'push', etat: 'a_venir', cible: 1 },
      { cle: 'commit', etat: 'a_venir', cible: 2 }, { cle: 'push', etat: 'a_venir', cible: 2 },
    ] };
    const cibles = [{ id: 1, nom: 'grp/a' }, { id: 2, nom: 'grp/b' }];
    const s1 = suiviDepots(wf, cibles, { tourne: true, commune: true, parDepotS: 300 });
    assert.deepEqual(s1.depots.map((d) => [d.etat, d.rang ?? null]), [['en_cours', null], ['en_cours', null]]);
    assert.deepEqual(s1.communes.map((e) => e.cle), ['code']);
    // Un seul dépôt : pas de lignes par dépôt, la tuile garde son déroulé.
    assert.equal(suiviDepots(wf, cibles.slice(0, 1), { tourne: true, commune: false }), null);
  });

  test('une session hors dépôt sur deux dossiers : une ligne par dossier', async () => {
    const lt = db.prepare("INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES ('Doc', 'done', ?, ?)").run(VIEUX(), VIEUX()).lastInsertRowid;
    const dir = db.prepare('INSERT INTO local_task_dir (task_id, path, dir_label, status, updated_at) VALUES (?, ?, ?, ?, ?)');
    dir.run(lt, '/tmp/doc-api', 'doc-api', 'done', VIEUX());
    dir.run(lt, '/tmp/doc-front', 'doc-front', 'error', VIEUX());
    const job = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, target_kind, target_id)
      VALUES ('local', 'error', 1, 1, 'ko', ?, ?, 'local', ?)`).run(ilYa(60 * S), ilYa(2 * S), lt).lastInsertRowid;
    const r = await app.api('GET', '/api/live');
    const a = r.body.agents.find((x) => x.job_id === job);
    assert.deepEqual(a.depots.map((d) => [d.projet, d.etat]), [['doc-api', 'fait'], ['doc-front', 'echec']]);
    db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(VIEUX(), job);
  });

  describe('l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur; let page;
    const erreurs = [];
    const etat = (zone) => page.locator(`#liveVue .live-zone[data-zone="${zone}"]`).getAttribute('data-etat');
    const attendreEtat = (zone, valeur) => page.waitForFunction(([z, v]) => {
      const el = document.querySelector(`#liveVue .live-zone[data-zone="${z}"]`);
      return el && el.dataset.etat === v;
    }, [zone, valeur], { timeout: 20000 });

    before(async () => {
      navigateur = await lancerNavigateur();
      const ctx = await navigateur.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
      page = await ctx.newPage();
      await afficherMenusOptionnels(page);
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.locator('#liveBtn').click();
      await page.waitForSelector('#liveCarte .live-noeud');
    });

    after(async () => { if (navigateur) await navigateur.close(); });

    test('au repos : les noms des dépôts en clair, le replay, les fiches, le compte à rebours, le ruban', async () => {
      assert.equal(await page.locator('#livePastilleTxt').textContent(), 'En veille');
      for (const z of ['verifs', 'agents', 'mrs', 'activite']) assert.equal(await etat(z), 'veille', z);
      const noms = await page.locator('#liveCarte .live-etiquette b').allTextContents();
      assert.deepEqual(noms.sort(), ['alpha', 'beta']);
      // Le replay rejoue hier ; sans mouvement, la tête est au bout et la légende dit le dernier événement.
      assert.equal(await page.locator('#liveReplayTitre').textContent(), 'Replay d’hier');
      assert.equal(await page.locator('#liveReplay .live-point-ev').count(), 2);
      // Une icône par type d'événement : la MR mergée porte celle du merge.
      assert.equal(await page.locator('#liveReplay .live-point-ev[data-type="mr_merged"] use').getAttribute('href'), '#i-merge');
      await page.waitForFunction(() => /!12 mergée — Merge de la veille/.test(document.querySelector('#liveReplayLegende').textContent));
      /* À l'affiche : une rangée de deux tuiles. La première page ouvre sur la semaine — les
         merges avec leur tendance face à la semaine d'avant et la courbe des sept jours. */
      assert.equal(await page.locator('#liveAffiche .live-tuile').count(), 2, 'une rangée : l’open space des agents occupe la moitié basse');
      const merges = page.locator('#liveAffiche .live-tuile', { hasText: 'Merges' });
      assert.equal(await merges.locator('.live-tuile-grand').textContent(), '1');
      assert.equal(await merges.locator('.live-tendance').textContent(), '▼ 1 vs sem. préc.');
      assert.equal(await merges.locator('.live-spark').count(), 1);
      assert.ok(await page.locator('#liveAffiche .live-pt').count() >= 2, 'plusieurs pages de tuiles');
      // Les tickets — Jira tel que la base le connaît — sont sur une page suivante.
      await page.evaluate(() => { liveVeilleEtat.fiche = 1; liveRendreFiche(); });
      await page.locator('#liveAffiche .live-tuile', { hasText: 'LIVE-7' }).waitFor();
      /* Ce qui arrive : la todo partagée en vedette, avec un compte à rebours à la seconde ; la
         frise des sept jours ; la todo personnelle dit sa priorité, jamais son titre. */
      assert.equal(await page.locator('#liveAVenir .live-vedette-titre').textContent(), 'Relire le lot avant vendredi');
      assert.match(await page.locator('#liveRebours').textContent(), /^00:[0-3]\d:\d\d$/);
      assert.ok(await page.locator('#liveAVenir .live-frise-rdv').count() >= 3);
      assert.equal(await page.locator('#liveAVenir .live-rdv.type-todo b').textContent(), 'Priorité haute');
      assert.ok(!(await page.locator('#liveVue').textContent()).includes('Appeler le notaire'));
      assert.match(await page.locator('#liveAVenir .live-rdv', { hasText: 'Release du soir' }).locator('.live-compte').textContent(), /^dans /);
      assert.match(await page.locator('#liveRuban').textContent(), /!12 grp\/alpha — Merge de la veille/);
      assert.ok(!(await page.locator('#liveVue').textContent()).includes('Personne Secrète'));
    });

    test('au survol, une bulle dit ce que montre l’élément — et l’écran attend qu’on l’ait lue', async () => {
      const bulle = page.locator('#liveInfo');
      // Le poisson d'un dépôt (survolé par son nom : lui nage) : le détail de son activité.
      await page.locator('#liveCarte .live-noeud[data-projet="grp/alpha"] .live-etiquette').hover();
      await bulle.waitFor({ state: 'visible' });
      assert.equal(await bulle.locator('.live-info-titre').textContent(), 'grp/alpha');
      const lignes = await bulle.locator('dt').allTextContents();
      const valeurs = await bulle.locator('dd').allTextContents();
      const ligne = (k) => valeurs[lignes.indexOf(k)];
      assert.equal(ligne('Merges'), '1');
      assert.equal(ligne('Activité sur 7 jours'), '3', 'un merge compte triple');
      // Les deux verdicts semés ont la même date : l'un ou l'autre, mais jamais « aucune ».
      assert.match(ligne('Dernière vérification'), /^(verte|rouge)$/);
      assert.match(await bulle.locator('.live-info-note').textContent(), /^Taille du poisson : activité de la semaine/);
      // Le « i » de l'aquarium : la légende de tout ce qu'il montre.
      await page.locator('#liveCarte .live-aqua-i').hover();
      await page.waitForFunction(() => document.querySelector('#liveInfo .live-info-titre').textContent === 'Lire l’aquarium');
      assert.deepEqual(await bulle.locator('dt').allTextContents(),
        ['Taille du poisson', 'Nage', 'Couleur', 'Petit banc qui le suit', 'Bulles qui montent', 'Requin qui tourne autour', 'Plongeur qui l’accompagne', 'Anneaux de sonar', 'Nom sous le poisson']);
      assert.match(await bulle.locator('dd').nth(5).textContent(), /en conflit/);
      assert.match(await bulle.getAttribute('class'), /is-large/);
      await page.mouse.move(2, 2);
      await bulle.waitFor({ state: 'hidden' });
      // Au clavier aussi : le « i » prend le focus et montre la légende.
      await page.locator('#liveCarte .live-aqua-i').focus();
      await bulle.waitFor({ state: 'visible' });
      await page.locator('#liveCarte .live-aqua-i').blur();
      await bulle.waitFor({ state: 'hidden' });
      // Une tuile : la semaine jour par jour, et la semaine d'avant.
      await page.locator('#liveAffiche .live-tuile', { hasText: 'Merges' }).hover();
      await page.waitForFunction(() => document.querySelector('#liveInfo .live-info-titre').textContent === 'Merges');
      assert.ok((await bulle.locator('dt').allTextContents()).includes('Semaine d’avant'));
      // Tant qu'on la lit, la page de tuiles ne tourne pas : dix secondes passent, la tuile reste.
      const page0 = await page.evaluate(() => liveVeilleEtat.fiche);
      await page.evaluate(() => { liveEtat.tic = Math.ceil((liveEtat.tic + 1) / LIVE_FICHE_S) * LIVE_FICHE_S - 1; });
      await page.waitForFunction((t) => liveEtat.tic > t, await page.evaluate(() => liveEtat.tic));
      assert.equal(await page.evaluate(() => liveVeilleEtat.fiche), page0);
      assert.ok(await bulle.isVisible());
      // La souris s'en va : la bulle aussi.
      await page.mouse.move(2, 2);
      await bulle.waitFor({ state: 'hidden' });
      // Le ruban : la date du merge.
      await page.locator('#liveRuban .live-ruban-item', { hasText: '!12' }).first().hover();
      await page.waitForFunction(() => document.querySelector('#liveInfo .live-info-titre').textContent === 'Merge de la veille');
      assert.ok((await bulle.locator('dt').allTextContents()).includes('Mergée le'));
      await page.mouse.move(2, 2);
    });

    test('l’aquarium : chaque détail d’un poisson est une donnée du dépôt', async () => {
      const d = await page.evaluate(() => liveEtat.veille.depots.find((x) => x.project === 'grp/alpha'));
      const poisson = (nom) => page.evaluate((n) => {
        const p = liveAquaEtat.poissons.get(n);
        return p && { ...p.spec, enBanc: p.banc.length, requin: !!p.requin && !p.requin.part };
      }, nom);
      const alpha = await poisson('grp/alpha');
      assert.equal(alpha.bulles, d.merges, 'une bulle par merge');
      assert.equal(alpha.enBanc, Math.min(d.mrs_ouvertes, 6), 'un petit poisson par MR ouverte');
      assert.equal(alpha.requin, false, 'aucun conflit : aucun requin');
      assert.equal(alpha.sante, d.sante, 'la couleur dit la vérification');
      /* Sa nage dit la fraîcheur de sa dernière activité. Le merge d'hier 15 h a moins de 24 h le matin, plus l'après-midi :
         le test lit laquelle des deux s'applique au lieu de supposer l'heure. */
      const frais = Date.now() - Date.parse(d.dernier_at) < 24 * 3600 * S;
      assert.equal(d.actif, frais);
      assert.equal(alpha.nage, frais ? 'vif' : 'tranquille', frais ? 'a bougé dans les 24 h : il nage vite' : 'a bougé cette semaine : il nage tranquillement');
      // Le plus actif est le plus gros, et le nom se pose sur son poisson (sa zone de survol a sa taille).
      const beta0 = await poisson('grp/beta');
      const actifs = await page.evaluate(() => Object.fromEntries(liveEtat.veille.depots.map((x) => [x.project, x.activite])));
      assert.ok(actifs['grp/alpha'] === actifs['grp/beta'] ? alpha.longueur === beta0.longueur
        : (actifs['grp/alpha'] > actifs['grp/beta']) === (alpha.longueur > beta0.longueur), `${alpha.longueur} / ${beta0.longueur}`);
      assert.equal(await page.locator('#liveCarte .live-noeud[data-projet="grp/alpha"] .live-bassin').evaluate((e) => e.offsetWidth), alpha.longueur);
      // Sa forme et son motif viennent de son nom : les mêmes d'une relecture à l'autre.
      await page.evaluate(() => liveRendreCarte(liveEtat.veille.depots));
      const encore = await poisson('grp/alpha');
      assert.deepEqual([encore.forme, encore.motif], [alpha.forme, alpha.motif]);
      // Et jamais celui d'un autre dépôt : douze dépôts dont les noms tombent tous sur des dessins pris, douze poissons distincts.
      const dessins = await page.evaluate(() => {
        const noms = Array.from({ length: 12 }, (_, k) => `grp/d${k}`);
        const specs = liveAquaDistinguer(noms.map((n) => ({ projet: n, forme: 0, motif: 0 })));
        const reel = [...liveAquaEtat.poissons.values()].map((p) => `${p.spec.forme}/${p.spec.motif}`);
        return { forces: new Set(specs.map((s) => `${s.forme}/${s.motif}`)).size, reel: new Set(reel).size, n: reel.length };
      });
      assert.equal(dessins.forces, 12, 'douze dépôts au même dessin tiré : douze dessins');
      assert.equal(dessins.reel, dessins.n, 'à l’écran, autant de dessins que de poissons');
      assert.ok(await page.evaluate(() => [...liveAquaEtat.poissons.values()].every((p) => p.spec.forme >= 0 && p.spec.forme < 4 && p.spec.motif >= 0 && p.spec.motif < 3)),
        'une forme et un motif qui existent');
      // Une MR en conflit, des MR à foison, un dépôt endormi et cassé : le requin, un banc plafonné, une nage lente.
      await page.evaluate(() => liveRendreCarte(liveEtat.veille.depots.map((x) => (x.project === 'grp/beta'
        ? { ...x, conflits: 1, mrs_ouvertes: 9, sante: 'ko', actif: false, dernier_at: '2020-01-01T00:00:00Z' } : x))));
      const beta = await poisson('grp/beta');
      assert.deepEqual([beta.requin, beta.enBanc, beta.sante, beta.nage], [true, 6, 'ko', 'calme']);
      assert.match(await page.locator('#liveCarte .live-noeud[data-projet="grp/beta"]').getAttribute('data-info'), /MR en conflit/);
      // Le conflit se lit aussi de loin, sur le dépôt : son nom en rouge, une seule pastille à la place de ses chiffres.
      const noeudBeta = page.locator('#liveCarte .live-noeud[data-projet="grp/beta"]');
      assert.match(await noeudBeta.getAttribute('class'), /is-conflit/);
      assert.deepEqual(await noeudBeta.locator('.live-stat').allTextContents(), ['⚠ 1 MR en conflit']);
      // Et le requin fonce sur lui de temps en temps : au contact, le poisson sursaute (frisson) et s'écarte.
      const charge = await page.evaluate(() => {
        const p = liveAquaEtat.poissons.get('grp/beta');
        p.requin.prochaine = 0; p.reaction = null;
        let chargee = false;
        for (let k = 0; k < 120 && !(p.reaction && p.reaction.genre === 'frisson'); k++) { liveAquaPas(1 / 30); chargee = chargee || !!p.requin.charge; }
        return { chargee, frisson: !!(p.reaction && p.reaction.genre === 'frisson'), suivante: p.requin.prochaine > liveAquaEtat.t };
      });
      assert.deepEqual(charge, { chargee: true, frisson: true, suivante: true });
      // Le conflit résolu : plus de requin (en mouvement, il quitte l'aquarium par le bord ; ici, sans mouvement, il n'est plus là).
      await page.evaluate(() => liveRendreCarte(liveEtat.veille.depots.map((x) => ({ ...x, conflits: 0 }))));
      assert.equal(await page.evaluate(() => liveAquaEtat.poissons.get('grp/beta').requin), null);
      await page.evaluate(() => liveRendreCarte(liveEtat.veille.depots));
      // Sous `reducedMotion`, rien ne tourne : une image, chaque poisson chez lui, son nom dessus.
      assert.equal(await page.evaluate(() => liveAquaEtat.raf), 0);
      const pose = await page.evaluate(() => {
        const p = liveAquaEtat.poissons.get('grp/alpha'); const c = liveAquaChezLui(p);
        const n = document.querySelector('#liveCarte .live-noeud[data-projet="grp/alpha"] .live-bassin').getBoundingClientRect();
        const k = liveAquaEtat.canvas.getBoundingClientRect();
        return { dx: Math.abs(p.x - c.x), dy: Math.abs(p.y - c.y), nx: Math.abs(n.left + n.width / 2 - k.left - p.x) };
      });
      assert.ok(pose.dx < 1 && pose.dy < 1, JSON.stringify(pose));
      assert.ok(pose.nx < 3, `le nom est sur son poisson : ${JSON.stringify(pose)}`);
    });

    test('en direct, l’aquarium reste en fond, atténué et sans texte, sous les tuiles des agents', async () => {
      const zone = '#liveVue .live-zone[data-zone="agents"]';
      const lire = () => page.evaluate((z) => {
        const st = (sel) => getComputedStyle(document.querySelector(`${z} ${sel}`));
        return {
          fond: Number(st('.live-face[data-face="veille"]').opacity),
          nom: st('#liveCarte .live-etiquette').visibility,
          i: st('#liveCarte .live-aqua-i').visibility,
          dessus: st('.live-face[data-face="direct"]').zIndex,
        };
      }, zone);
      // L'état est forcé ici : sous `reducedMotion`, aucune transition, le style se lit tout de suite.
      const e = await page.evaluate((z) => { const el = document.querySelector(z); const avant = el.dataset.etat; el.dataset.etat = 'direct'; return avant; }, zone);
      const direct = await lire();
      await page.evaluate(([z, v]) => { document.querySelector(z).dataset.etat = v; }, [zone, e]);
      assert.ok(direct.fond > 0 && direct.fond < 0.5, `atténué : ${direct.fond}`);
      assert.deepEqual([direct.nom, direct.i, direct.dessus], ['hidden', 'hidden', '1']);
      // L'activité n'a ni aquarium ni open space : sa face de veille disparaît toujours en direct.
      assert.equal(await page.evaluate(() => {
        const el = document.querySelector('#liveVue .live-zone[data-zone="activite"]'); const avant = el.dataset.etat; el.dataset.etat = 'direct';
        const o = getComputedStyle(el.querySelector('.live-face[data-face="veille"]')).opacity; el.dataset.etat = avant; return o;
      }), '0');
    });

    /* LE BANC A LA COULEUR DES NOTES : un petit poisson par MR ouverte, vert / orange / rouge selon la note de sa
       dernière review (les seuils des pastilles des Reviews), neutre sans note ; la plus mauvaise d'abord. */
    test('l’aquarium : le banc dit la note, l’âge et la MR prête ; un plongeur, une session de codage en cours', async () => {
      // Le serveur : la note de chaque MR ouverte, la plus mauvaise d'abord, les non notées à la fin.
      const v = (await app.api('GET', '/api/live/veille?fresh=1')).body;
      for (const d of v.depots) {
        assert.equal(d.banc_mrs.length, Math.min(d.mrs_ouvertes, 6), d.project);
        const notes = d.banc_mrs.map((m) => m.note);
        const notees = notes.filter((x) => x != null);
        assert.deepEqual(notes, [...notees].sort((a, b) => a - b).concat(notes.filter((x) => x == null)));
        for (const m of d.banc_mrs) assert.deepEqual(Object.keys(m).sort(), ['brouillon', 'conflit', 'depuis', 'note']);
      }
      /* Cinq MR : une mauvaise vieille de dix jours, une moyenne, une bonne en conflit, une bonne prête, une sans note. */
      await page.evaluate(() => {
        const il = (j) => new Date(Date.now() - j * 86400000).toISOString();
        const mr = (note, j, plus = {}) => ({ note, depuis: il(j), conflit: false, brouillon: false, ...plus });
        liveRendreCarte(liveEtat.veille.depots.map((d) => (d.project === 'grp/alpha'
          ? { ...d, sante: 'ok', mrs_ouvertes: 5, conflits: 0, banc_mrs: [mr(0.2, 10), mr(0.55, 1), mr(0.7, 1, { conflit: true }), mr(0.9, 1), mr(null, 1)] } : d)));
      });
      const banc = await page.evaluate(() => liveAquaEtat.poissons.get('grp/alpha').banc.map((b) => [b.ton, b.vieille, b.prete]));
      assert.deepEqual(banc, [['red', true, false], ['amber', false, false], ['green', false, false], ['green', false, true], ['neutre', false, false]],
        'la couleur de la note ; vieille passé 5 jours ; prête = verte, sans conflit ni brouillon, branche principale saine');
      // Dessinés de leur couleur : la teinte du premier est celle du rouge du thème, un peu baignée par l'eau.
      await page.waitForFunction(() => {
        const b = liveAquaEtat.poissons.get('grp/alpha').banc[0];
        return b.c && b.c[0] > b.c[1] + 40;
      });
      // La bulle du dépôt détaille le banc.
      await page.locator('#liveCarte .live-noeud[data-projet="grp/alpha"] .live-etiquette').hover();
      const bulle = page.locator('#liveInfo');
      await bulle.waitFor();
      await page.waitForFunction(() => document.querySelector('#liveInfo .live-info-titre').textContent === 'grp/alpha');
      const lignes = await bulle.locator('dd').allTextContents();
      assert.ok(lignes.includes('5 (2 vertes, 1 orange, 1 rouge, 1 sans note, 1 prête à merger, 1 ouverte depuis plus de 5 j)'), lignes.join(' | '));
      await page.mouse.move(2, 2);
      await bulle.waitFor({ state: 'hidden' });
      /* Le plongeur : une session de codage qui tourne sur grp/beta (les agents du direct) ; une review qui tourne sur
         grp/alpha n'en est pas une. La session finie, il repart. */
      // Posé et lu dans le même tour : la relecture du direct (toutes les 4 s) ne peut pas passer entre les deux.
      const plongeurs = (agents) => page.evaluate((ag) => {
        liveEtat.direct = { ...(liveEtat.direct || {}), agents: ag };
        liveAquaImage();   // ce que fait chaque relecture du direct
        const etat = (n) => { const q = liveAquaEtat.poissons.get(n).plongeur; return q ? (q.part ? 'part' : 'la') : 'absent'; };
        return { alpha: etat('grp/alpha'), beta: etat('grp/beta') };
      }, agents);
      assert.deepEqual(await plongeurs([
        { statut: 'running', bureau: 't1', projets: ['grp/beta'] },
        { statut: 'running', bureau: null, projets: ['grp/alpha'] },
      ]), { alpha: 'absent', beta: 'la' });
      const fini = await plongeurs([]);
      assert.equal(fini.alpha, 'absent');
      assert.ok(['part', 'absent'].includes(fini.beta), fini.beta);
      /* Le sonar : une vérification qui tourne sur grp/beta ; le poisson garde sa couleur. Finie et cassée : un éclair
         rouge, la santé « ko » tout de suite — et toujours après que la carte a été redessinée avec l'ancienne. */
      const sonar = (verifs, redessiner = false) => page.evaluate(({ vs, rd }) => {
        liveEtat.direct = { ...(liveEtat.direct || {}), verifs: vs };
        if (rd) liveRendreCarte(liveEtat.veille.depots.map((d) => (d.project === 'grp/beta' ? { ...d, sante: 'ok' } : d)));
        liveAquaImage();
        const f = liveAquaEtat.poissons.get('grp/beta');
        return { sonar: !!f.sonar, eclair: f.eclair ? (f.eclair.ok ? 'vert' : 'rouge') : null, sante: f.spec.sante, alpha: !!liveAquaEtat.poissons.get('grp/alpha').sonar };
      }, { vs: verifs, rd: redessiner });
      const avant = await sonar([{ id: 901, statut: 'running', verdict: null, projets: ['grp/beta'], finished_at: null }]);
      assert.deepEqual({ ...avant, sante: undefined }, { sonar: true, eclair: null, sante: undefined, alpha: false });
      const santeAvant = avant.sante;
      const fin = await sonar([{ id: 901, statut: 'done', verdict: 'verified_fail', projets: ['grp/beta'], finished_at: new Date().toISOString() }]);
      assert.deepEqual(fin, { sonar: false, eclair: 'rouge', sante: 'ko', alpha: false });
      assert.notEqual(santeAvant, undefined);
      const apres = await sonar([], true);
      assert.equal(apres.sante, 'ko', 'la carte redessinée avec une veille en retard garde le verdict');
      await page.evaluate(() => liveRendreCarte(liveEtat.veille.depots));
    });

    /* LES DÉPÔTS DE L'AQUARIUM, AU CHOIX : par défaut les onze plus actifs ; « Dépôts » ouvre la liste de tous les dépôts
       suivis, sa recherche masque des lignes sans rien décocher, onze au plus, « Par défaut » revient aux plus actifs —
       et rien n'est enregistré : un rechargement rend l'affichage par défaut. */
    test('l’aquarium : montrer ou masquer des dépôts parmi tous, sans rien enregistrer', async () => {
      const ctx = await navigateur.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
      const p = await ctx.newPage();
      const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await afficherMenusOptionnels(p);
      await p.goto(`${app.base}/#/live`);
      await p.waitForSelector('#liveCarte .live-noeud');
      const noeuds = () => p.locator('#liveCarte .live-noeud').evaluateAll((els) => els.map((e) => e.dataset.projet));
      // Le serveur rend TOUS les dépôts suivis, plus seulement les douze premiers.
      const suivis = (await app.api('GET', '/api/live/veille?fresh=1')).body.depots.map((d) => d.project).sort();
      assert.deepEqual(suivis, ['grp/alpha', 'grp/beta']);
      // Treize dépôts : onze plus actifs que alpha et beta, qui restent dehors par défaut.
      await p.evaluate(() => {
        const vrais = liveEtat.veille.depots.map((d) => ({ ...d, activite: 1 }));
        const faux = Array.from({ length: 11 }, (_, k) => ({ ...vrais[0], project: `grp/f${String(k + 1).padStart(2, '0')}`, activite: 100 - k, conflits: 0 }));
        liveRendreCarte([...faux, ...vrais]);
      });
      assert.equal((await noeuds()).length, 11);
      assert.ok(!(await noeuds()).includes('grp/alpha'));
      await p.locator('#liveCarte .live-carte-reste').click();   // « + 2 autres dépôts » ouvre aussi le panneau
      const panneau = p.locator('#liveAquaChoix');
      await panneau.waitFor();
      const ligne = (nom) => p.locator(`#liveAquaDepots .repo-multi-item:has(input[value="${nom}"])`);
      const caseDe = (nom) => p.locator(`#liveAquaDepots input[value="${nom}"]`);
      assert.equal(await p.locator('#liveAquaDepots input').count(), 13);
      assert.equal(await p.locator('#liveAquaDepots input:checked').count(), 11);
      assert.ok(await caseDe('grp/alpha').isDisabled(), 'aquarium plein : il faut en masquer un d’abord');
      // Masquer f01 : son poisson part, une place se libère.
      await caseDe('grp/f01').click();
      await p.waitForFunction(() => !document.querySelector('#liveCarte .live-noeud[data-projet="grp/f01"]'));
      await p.waitForFunction(() => !document.querySelector('#liveAquaDepots input[value="grp/alpha"]').disabled);
      // La recherche masque des lignes sans rien décocher.
      await p.locator('#liveAquaDepotsFilter').fill('alpha');
      await ligne('grp/f02').waitFor({ state: 'hidden' });
      assert.ok(await caseDe('grp/f02').isChecked());
      await caseDe('grp/alpha').click();
      await p.locator('#liveCarte .live-noeud[data-projet="grp/alpha"]').waitFor();
      await p.locator('#liveAquaDepotsFilter').fill('');
      await ligne('grp/f02').waitFor();
      assert.equal((await noeuds()).length, 11);
      assert.ok((await noeuds()).includes('grp/f02'), 'la recherche n’a rien décoché');
      // Une relecture du Live garde le choix, le panneau ouvert.
      await p.evaluate(() => liveRendreCarte(liveCarteEtat.tous));
      assert.ok((await noeuds()).includes('grp/alpha'));
      assert.ok(await panneau.isVisible());
      // « Par défaut » : les onze plus actifs reviennent.
      await p.locator('#liveAquaDefaut').click();
      await p.waitForFunction(() => document.querySelector('#liveCarte .live-noeud[data-projet="grp/f01"]')
        && !document.querySelector('#liveCarte .live-noeud[data-projet="grp/alpha"]'));
      // Échap referme le panneau — et lui seul : le Live reste ouvert.
      await p.keyboard.press('Escape');
      await panneau.waitFor({ state: 'hidden' });
      assert.ok(await p.locator('#liveVue').isVisible());
      // Avec les vrais dépôts : masquer alpha, recharger — il revient, rien n'était enregistré.
      await p.evaluate(() => liveRendreCarte(liveEtat.veille.depots));
      await p.locator('#liveCarte .live-aqua-choisir').click();
      await panneau.waitFor();
      await caseDe('grp/alpha').click();
      await p.waitForFunction(() => !document.querySelector('#liveCarte .live-noeud[data-projet="grp/alpha"]'));
      await p.reload();
      await p.locator('#liveCarte .live-noeud[data-projet="grp/alpha"]').waitFor();
      assert.deepEqual(errs, []);
      await ctx.close();
    });

    /* L'AQUARIUM EN PLEIN ÉCRAN : il couvre le Live, passe à vingt-quatre places, reste visible même quand des agents
       travaillent ; Échap le rend à sa zone (onze places) sans fermer le Live. */
    test('l’aquarium en plein écran : tout le Live, vingt-quatre dépôts, Échap pour revenir', async () => {
      const ctx = await navigateur.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
      const p = await ctx.newPage();
      const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await afficherMenusOptionnels(p);
      await p.goto(`${app.base}/#/live`);
      await p.waitForSelector('#liveCarte .live-noeud');
      const nbNoeuds = () => p.locator('#liveCarte .live-noeud').count();
      // Trente dépôts : onze dans la zone.
      await p.evaluate(() => {
        const modele = liveEtat.veille.depots[0];
        liveRendreCarte(Array.from({ length: 30 }, (_, k) => ({ ...modele, project: `grp/p${String(k + 1).padStart(2, '0')}`, activite: 100 - k, conflits: 0 })));
      });
      assert.equal(await nbNoeuds(), 11);
      await p.locator('#liveCarte .live-aqua-plein').click();
      const zone = p.locator('.live-zone[data-zone="agents"]');
      await p.waitForFunction(() => document.querySelectorAll('#liveCarte .live-noeud').length === 24);
      assert.equal(await p.locator('#liveCarte .live-carte-reste').textContent(), '+ 6 autres dépôts');
      // Il couvre la fenêtre.
      const boite = await zone.boundingBox();
      assert.deepEqual([boite.x, boite.y, boite.width, boite.height], [0, 0, 1440, 900]);
      // Des agents qui se mettent au travail ne le font pas passer au fond.
      await p.evaluate(() => { liveEtat.direct = { ...(liveEtat.direct || {}), vivant: { ...((liveEtat.direct || {}).vivant || {}), agents: true } }; liveBasculer(); });
      assert.equal(await zone.getAttribute('data-etat'), 'veille');
      // Les noms ne se chevauchent pas : vingt-quatre places distinctes.
      const places = await p.evaluate(() => new Set([...liveAquaEtat.poissons.values()].map((f) => `${Math.round(f.x / 40)}:${Math.round(f.y / 40)}`)).size);
      assert.equal(places, 24);
      // Le panneau de choix compte vingt-quatre places.
      await p.locator('#liveCarte .live-aqua-choisir').click();
      await p.waitForFunction(() => /24/.test(document.querySelector('#liveAquaChoixNote').textContent));
      // Échap : d'abord le panneau, puis le plein écran — le Live, lui, reste ouvert.
      await p.keyboard.press('Escape');
      await p.locator('#liveAquaChoix').waitFor({ state: 'hidden' });
      assert.equal(await nbNoeuds(), 24);
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => document.querySelectorAll('#liveCarte .live-noeud').length === 11);
      assert.equal(await zone.evaluate((z) => z.classList.contains('is-aqua-plein')), false);
      assert.ok(await p.locator('#liveVue').isVisible());
      assert.deepEqual(errs, []);
      await ctx.close();
    });

    test('l’écran tient dans 1280 × 800 : rien ne défile, aucun bloc ne déborde, À traiter cède des lignes et les compte', async () => {
      const ctx = await navigateur.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
      const p = await ctx.newPage();
      await afficherMenusOptionnels(p);
      await p.goto(`${app.base}/#/live`);
      await p.waitForSelector('#liveCarte .live-noeud');
      await p.locator('#liveAVenir .live-vedette').waitFor();
      // Une file longue, comme un vrai lundi : cinq MR montrées sur quinze.
      await p.evaluate(() => {
        const il = (j) => new Date(Date.now() - j * 86400000).toISOString();
        liveRendreATraiter({ total: 15, mrs: [1, 2, 3, 4, 5].map((k) => ({ project: 'grp/alpha', mr: `!${k}`, titre: `MR ${k}`, depuis: il(6.5 - k), note: null })) });
      });
      const etat = await p.evaluate(() => ({
        defile: document.querySelector('#liveVue').scrollHeight > innerHeight,
        debordent: [...document.querySelectorAll('#liveVue .live-corps')].filter((c) => c.scrollHeight > c.clientHeight + 1).map((c) => c.id),
        visibles: document.querySelectorAll('#liveATraiter .live-at:not([hidden]):not(.is-sortie)').length,
        reste: document.querySelector('#liveATraiter .live-at-reste').textContent,
      }));
      assert.equal(etat.defile, false, 'la page ne défile pas');
      assert.deepEqual(etat.debordent, []);
      assert.ok(etat.visibles >= 2, `au moins deux MR restent : ${etat.visibles}`);
      assert.equal(etat.reste, `+ ${15 - etat.visibles} autres, plus récentes`, 'le « + N autres » compte celles qui ont cédé leur place');
      // Plus de place (fenêtre agrandie) : les lignes reviennent.
      await p.setViewportSize({ width: 1600, height: 1100 });
      await p.waitForFunction((n) => document.querySelectorAll('#liveATraiter .live-at:not([hidden]):not(.is-sortie)').length > n, etat.visibles);
      // L'âge dit l'urgence : neutre sous deux jours, ambre de deux à cinq, rouge au-delà.
      const tons = await p.evaluate(() => [...document.querySelectorAll('#liveATraiter .live-at:not(.is-sortie) .live-at-age')].map((a) => a.className.replace('live-at-age', '').trim()));
      assert.deepEqual(tons, ['is-vieux', '', '', '', 'is-frais'], tons.join(','));   // 5,5 · 4,5 · 3,5 · 2,5 · 1,5 jours
      await ctx.close();
    });

    test('une zone qui passe en direct s’allume une fois — pas à l’ouverture de l’écran', async () => {
      const zone = page.locator('#liveVue .live-zone[data-zone="activite"]');
      assert.equal(await page.locator('#liveVue .live-zone.is-allume').count(), 0, 'rien à l’ouverture');
      await page.evaluate(() => {
        liveEtat.direct = { ...liveEtat.direct, vivant: { ...(liveEtat.direct.vivant || {}), activite: true } };
        liveBasculer();
      });
      assert.match(await zone.getAttribute('class'), /is-allume/);
      assert.equal(await zone.getAttribute('data-etat'), 'direct');
      // Déjà en direct : rien ne se rallume au tour suivant.
      await page.evaluate(() => { document.querySelector('#liveVue .live-zone[data-zone="activite"]').classList.remove('is-allume'); liveBasculer(); });
      assert.doesNotMatch(await zone.getAttribute('class'), /is-allume/);
      await page.evaluate(() => { liveEtat.direct = { ...liveEtat.direct, vivant: {} }; liveBasculer(); });
    });

    test('la carte : chiffres qui défilent ; rien ne s’ouvre tout seul, le survol éclaire un dépôt et ouvre sa bulle', async () => {
      const alpha = page.locator('#liveCarte .live-noeud[data-projet="grp/alpha"]');
      assert.deepEqual(await alpha.locator('.live-stat').allTextContents(), ['1 merge'], 'un seul chiffre : il reste');
      /* Sous le nom, les chiffres de la semaine — un à la fois, et le suivant vient tout seul. Les
         dépôts semés n'en ont qu'un chacun : grp/beta en reçoit un second, côté écran seulement. */
      /* Sans conflit (le cache de la veille peut garder celui que le test d'API a posé un instant) : un dépôt en conflit
         n'affiche plus que sa pastille. */
      await page.evaluate(() => liveRendreCarte(liveEtat.veille.depots.map((d) => (d.project === 'grp/beta' ? { ...d, sessions: 2, conflits: 0 } : d))));
      const beta = page.locator('#liveCarte .live-noeud[data-projet="grp/beta"]');
      const stats = await beta.locator('.live-stat').allTextContents();
      assert.ok(stats.length >= 2, stats.join(' | '));
      const premier = await beta.locator('.live-stat.is-vu').textContent();
      await page.waitForFunction((t) => document.querySelector('#liveCarte .live-noeud[data-projet="grp/beta"] .live-stat.is-vu').textContent !== t, premier, { timeout: 20000 });
      assert.equal(await beta.locator('.live-stat.is-vu').count(), 1);
      await page.evaluate(() => liveRendreCarte(liveEtat.veille.depots));
      // Aucun dépôt ne s'éclaire tout seul, aucune fiche ne s'ouvre : seulement au survol.
      await page.mouse.move(0, 0);
      await page.evaluate(() => { for (let k = 0; k < 20; k++) liveCarteSeconde(liveEtat.tic + k); });
      assert.equal(await page.locator('#liveCarte .live-noeud.is-projecteur').count(), 0);
      assert.equal(await page.locator('#liveCarte .live-carte.has-projecteur').count(), 0);
      await alpha.hover();
      await page.waitForFunction(() => document.querySelector('#liveCarte .live-noeud.is-projecteur')?.dataset.projet === 'grp/alpha');
      await page.waitForFunction(() => /Dernier merge\s*!12 Merge de la veille/.test(document.querySelector('#liveInfo')?.textContent || ''));
      await page.mouse.move(0, 0);
      await page.waitForFunction(() => !document.querySelector('#liveCarte .live-noeud.is-projecteur'));
    });

    test('l’aquarium nage et réagit au replay ; un dépôt qui change de rang nage vers sa place, et tout s’arrête Live fermé', async () => {
      // Sans `reducedMotion` : c'est précisément le mouvement qu'on prouve ici.
      const ctx = await navigateur.newContext({ viewport: { width: 1440, height: 900 } });
      const p = await ctx.newPage();
      const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await afficherMenusOptionnels(p);
      await p.goto(`${app.base}/#/live`);
      await p.waitForSelector('#liveCarte .live-noeud');
      await p.waitForFunction(() => liveCarteEtat.replay !== null);
      // La tête de lecture saute au bout de la journée : les deux événements de grp/alpha sont traversés.
      await p.evaluate(() => { liveScenes.debut = liveEtat.tic - LIVE_REPLAY_S; });
      await p.waitForFunction(() => {
        const n = document.querySelector('#liveCarte .live-noeud[data-projet="grp/alpha"]');
        return n && n.dataset.impulsions === '2';
      }, null, { timeout: 20000 });
      // La carte redessinée (chaque relève) : la toile neuve prend la taille de l'aquarium, les poissons leur place.
      const places = await p.evaluate(() => [...liveAquaEtat.poissons.values()].map((f) => Math.round(f.x)));
      await p.evaluate(() => liveRendreCarte(liveCarteEtat.depots));
      const toile = await p.evaluate(() => {
        const c = document.querySelector('#liveCarte .live-aqua-canvas');
        return { w: c.width, attendu: Math.round(c.clientWidth * liveAquaEtat.dpr), x: [...liveAquaEtat.poissons.values()].map((f) => Math.round(f.x)) };
      });
      assert.equal(toile.w, toile.attendu, 'pas une toile de 300 px agrandie');
      assert.ok(toile.x.every((x, k) => Math.abs(x - places[k]) < 60), 'chacun reste où il nageait');
      // grp/beta n'a rien eu hier : aucune réaction.
      assert.equal(await p.locator('#liveCarte .live-noeud[data-projet="grp/beta"]').getAttribute('data-impulsions'), null);
      // Le merge d'hier a fait bondir grp/alpha et lâcher des bulles de merge.
      assert.ok(await p.evaluate(() => liveAquaEtat.bulles.some((b) => b.merge)), 'des bulles de merge montent');
      // Ça nage : la position change d'une image à l'autre, et le nom suit.
      const ou = () => p.evaluate(() => {
        const q = liveAquaEtat.poissons.get('grp/alpha');
        return { x: q.x, y: q.y, nom: document.querySelector('#liveCarte .live-noeud[data-projet="grp/alpha"]').style.transform };
      });
      const a0 = await ou();
      await p.waitForFunction((x) => Math.abs(liveAquaEtat.poissons.get('grp/alpha').x - x) > 2, a0.x);
      assert.notEqual((await ou()).nom, a0.nom, 'le nom suit son poisson');
      // Un nouveau classement : chacun garde SON poisson (pas de saut), et nage vers sa nouvelle alvéole.
      const avant = await p.evaluate(() => Object.fromEntries([...liveAquaEtat.poissons].map(([k, q]) => [k, { x: q.x, y: q.y, rang: q.rang }])));
      await p.evaluate(() => liveRendreCarte([...liveEtat.veille.depots].reverse()));
      const apres = await p.evaluate(() => Object.fromEntries([...liveAquaEtat.poissons].map(([k, q]) => [k, { x: q.x, y: q.y, rang: q.rang }])));
      for (const k of Object.keys(avant)) {
        assert.notEqual(apres[k].rang, avant[k].rang, k);
        assert.ok(Math.hypot(apres[k].x - avant[k].x, apres[k].y - avant[k].y) < 20, `${k} ne saute pas`);
      }
      const vers = (k) => p.evaluate((n) => { const q = liveAquaEtat.poissons.get(n); const c = liveAquaChezLui(q); return Math.hypot(q.x - c.x, q.y - c.y); }, k);
      const loin = await vers('grp/alpha');
      await p.waitForFunction(([n, d]) => { const q = liveAquaEtat.poissons.get(n); const c = liveAquaChezLui(q); return Math.hypot(q.x - c.x, q.y - c.y) < d / 2; }, ['grp/alpha', loin], { timeout: 20000 });
      // Un poisson dont on lit la bulle s'arrête : son nom ne file pas sous la souris.
      await p.evaluate(() => liveInfoMontrer(document.querySelector('#liveCarte .live-noeud[data-projet="grp/beta"]')));
      await p.waitForFunction(() => { const q = liveAquaEtat.poissons.get('grp/beta'); return Math.hypot(q.vx, q.vy) < 1; }, null, { timeout: 20000 });
      await p.evaluate(() => liveInfoCacher());
      // Live fermé : la boucle s'arrête d'elle-même.
      await p.locator('#liveFermer').click();
      await p.waitForFunction(() => liveAquaEtat.raf === 0);
      assert.deepEqual(errs, []);
      await ctx.close();
    });

    test('le bandeau ne reboucle pas sur le replay : il passe aux graphiques des Statistiques, puis revient', async () => {
      const bandeau = page.locator('#liveVue .live-zone-bandeau');
      assert.equal(await bandeau.getAttribute('data-scene'), 'replay');
      /* Le replay dure une minute : on avance l'horloge de l'écran plutôt que de l'attendre — la
         seconde suivante constate que la scène a fait son temps. */
      await page.evaluate(() => { liveEtat.tic += LIVE_REPLAY_S + LIVE_PAUSE_REPLAY_S; });
      const scene = (nom) => page.waitForFunction((n) => document.querySelector('#liveVue .live-zone-bandeau').dataset.scene === n, nom);
      // L'entonnoir des merge requests : une à traiter, une traitée.
      await scene('entonnoir');
      assert.equal(await page.locator('#liveReplayTitre').textContent(), 'Où en sont les merge requests');
      assert.deepEqual(await page.locator('#liveReplay .live-etage').allTextContents().then((xs) => xs.map((x) => x.trim())),
        ['1à reviewer', '0à décider', '1traitées']);
      assert.equal(await page.locator('#liveReplay .live-scenes-pts .live-pt').count(), 5, 'un segment par scène : replay, entonnoir, taux de vert, la semaine, le circuit');
      assert.equal(await page.locator('#liveReplay .live-scenes-pts .live-pt.is-fait').count(), 1, 'le replay, passé, est plein');
      // Le segment de la scène en cours se remplit du temps qui passe.
      await page.waitForFunction(() => parseFloat(document.querySelector('#liveReplay .live-scenes-pts .live-pt.is-ici i').style.width) > 0);
      // Le taux de vert, en anneaux : grp/alpha a un vert sur deux.
      await page.evaluate(() => { liveEtat.tic += LIVE_SCENE_S; });
      await scene('vert');
      assert.equal(await page.locator('#liveReplayTitre').textContent(), 'Taux de vert des vérifications, par dépôt');
      const alpha = page.locator('#liveReplay .live-anneau', { hasText: 'alpha' });
      assert.equal(await alpha.locator('.live-anneau-v').textContent(), '50 %');
      // La semaine en points : un point par heure, allumé là où il s'est passé quelque chose.
      await page.evaluate(() => { liveEtat.tic += LIVE_SCENE_S; });
      await scene('semaine');
      assert.equal(await page.locator('#liveReplayTitre').textContent(), 'La semaine, heure par heure');
      assert.equal(await page.locator('#liveReplay .live-sem-p').count(), 7 * 24);
      assert.ok(await page.locator('#liveReplay .live-sem-p.is-actif').count() >= 1);
      assert.match(await page.locator('#liveReplay .live-sem-total').textContent(), /^\d+ événements sur sept jours$/);
      // Le circuit : quatre étapes reliées, et le merge d'hier au bout.
      await page.evaluate(() => { liveEtat.tic += LIVE_SCENE_S; });
      await scene('circuit');
      assert.equal(await page.locator('#liveReplay .live-circ-n').count(), 4);
      assert.match(await page.locator('#liveReplay .live-circ-n').last().textContent(), /1\s*merges/);
      await page.evaluate(() => { liveEtat.tic += LIVE_SCENE_S; });
      await page.waitForFunction(() => document.querySelector('#liveVue .live-zone-bandeau').dataset.scene === 'replay');
      assert.equal(await page.locator('#liveReplayTitre').textContent(), 'Replay d’hier');
    });

    test('la tuile d’un agent qui a convergé : l’anneau colore chaque review face à la note visée, le déroulé se coche', async () => {
      // Le job du test d'API vient de finir : on le rajeunit, la zone des agents passe en direct.
      db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(ilYa(S), agentConverge.job);
      const tuile = page.locator(`#liveAgents .live-agent[data-job="${agentConverge.job}"]`);
      await tuile.locator('.live-conv').waitFor();
      assert.match(await tuile.locator('.live-conv').getAttribute('class'), /is-converged is-atteint/);
      assert.equal(await tuile.locator('.live-conv-seg').count(), 4, 'une case par review permise : l’initiale et trois passes');
      assert.equal(await tuile.locator('.live-conv-seg.is-bas').count(), 1, '6,2 : sous la note visée');
      assert.equal(await tuile.locator('.live-conv-seg.is-ok').count(), 1, '8,1 : atteinte');
      assert.equal(await tuile.locator('.live-conv-centre b').textContent(), '8,1/10');
      const phases = tuile.locator('.live-deroule .live-ph');
      assert.ok((await phases.allTextContents()).includes('Convergence'));
      assert.equal(await tuile.locator('.live-ph.is-fait', { hasText: 'Convergence' }).locator('.live-coche').count(), 1);
      // Il vieillit : la zone repasse en veille.
      db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(VIEUX(), agentConverge.job);
      await attendreEtat('agents', 'veille');
    });

    test('une session sur plusieurs dépôts : une ligne par dépôt sur la tuile, celui qui attend dans « Ensuite »', async () => {
      multi.allumer();
      // La file a aussi un job qui attend : le serveur le dirait, on le lui fait dire.
      await page.route('**/api/live', async (route) => {
        const r = await route.fetch();
        const corps = await r.json();
        await route.fulfill({ response: r, json: { ...corps, en_file: [{ job_id: 999999, kind: 'task', titre: 'Audit des dépendances', projets: ['grp/alpha'] }] } });
      });
      try {
        const tuile = page.locator(`#liveAgents .live-agent[data-job="${multi.job}"]`);
        await tuile.locator('.live-dep').first().waitFor({ timeout: 20000 });
        assert.equal(await tuile.locator('.live-agent-projets').count(), 0, 'les lignes remplacent les pastilles de dépôts');
        assert.deepEqual(await tuile.locator('.live-dep b').allTextContents(), ['alpha', 'beta', 'gamma']);
        assert.equal(await tuile.locator('.live-dep.is-fait .live-coche').count(), 1);
        assert.match(await tuile.locator('.live-dep.is-en_cours .live-dep-etat').textContent(), /^Codage · \d+:\d\d$/);
        const attente = await tuile.locator('.live-dep.is-attente .live-dep-etat').textContent();
        assert.match(attente, /^en attente · 1er · vers \d\d:\d\d$/);
        assert.equal(await tuile.locator('.live-dep.is-attente .live-ph-ico').textContent(), '1');

        const suite = page.locator('#liveSuite');
        await suite.locator('.live-suite-l').first().waitFor();
        assert.equal(await suite.locator('.live-titre').textContent(), 'Ensuite');
        const gamma = suite.locator('.live-suite-l.type-depot');
        assert.equal(await gamma.locator('b').textContent(), 'gamma');
        assert.match(await gamma.textContent(), /dépôt suivant · 1er · après beta — Renommer le client partout/);
        assert.match(await gamma.locator('.live-compte').textContent(), /^(\d:\d\d|maintenant)$/);
        const file = suite.locator('.live-suite-l.type-file');
        assert.match(await file.textContent(), /Audit des dépendances/);
        assert.match(await file.textContent(), /en file · 1er/);
      } finally {
        await page.unroute('**/api/live');
        multi.eteindre();
      }
      // Le job s'est arrêté et a vieilli (eteindre) : plus rien n'attend, le bloc s'efface.
      await page.locator('#liveSuite').waitFor({ state: 'hidden', timeout: 20000 });
      await attendreEtat('agents', 'veille');
    });

    test('l’activité arrive : SA zone passe en direct toute seule, les autres restent en veille', async () => {
      const tache = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, created_at, updated_at)
        VALUES (?, 'Moteur', 'ai/moteur', 'main', 'committed', 'code', 'Accélérer le moteur', ?, ?)`).run(ids['grp/beta'], ilYa(S), ilYa(S)).lastInsertRowid;
      const job = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, target_kind, target_id)
        VALUES ('task', 'done', 1, 1, 'ok', ?, ?, 'task', ?)`).run(ilYa(90 * S), ilYa(S), tache).lastInsertRowid;
      db.prepare('INSERT INTO job_log (job_id, mr_id, ts, text) VALUES (?, NULL, ?, ?)').run(job, ilYa(S), 'Profilage terminé : 3× plus rapide');

      await attendreEtat('agents', 'direct');
      assert.equal(await page.locator('#livePastilleTxt').textContent(), 'En direct');
      // « À traiter » est un stock : la zone d'activité passe en direct, la file reste sous ses yeux.
      await attendreEtat('activite', 'direct');
      assert.ok(await page.locator('#liveATraiter .live-at[data-cle="grp/beta!21"]').isVisible());
      const tuile = page.locator(`#liveAgents .live-agent[data-job="${job}"]`);
      assert.match(await tuile.textContent(), /Accélérer le moteur/);
      assert.match(await tuile.locator('.live-log').textContent(), /Profilage terminé : 3× plus rapide/);
      assert.equal(await etat('verifs'), 'veille', 'aucune vérification : le bandeau garde son replay');
      // La face cachée sort de l'arbre d'accessibilité.
      assert.equal(await page.locator('#liveVue .live-zone[data-zone="agents"] .live-face[data-face="veille"]').getAttribute('aria-hidden'), 'true');

      // L'activité vieillit : les zones reviennent en veille, sans clic.
      db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(VIEUX(), job);
      await attendreEtat('agents', 'veille');
      await attendreEtat('activite', 'veille');
      assert.equal(await page.locator('#livePastilleTxt').textContent(), 'En veille');
    });

    test('à traiter : la file des MR ouvertes, sur les deux faces ; une MR qui arrive s’allume, une MR traitée s’efface', async () => {
      const r = await app.api('GET', '/api/live');
      assert.deepEqual(r.body.a_traiter, { total: 1, mrs: [{ project: 'grp/beta', mr: '!21', titre: 'Encore ouverte', depuis: r.body.a_traiter.mrs[0].depuis, note: null, brouillon: false, conflits: false }] });
      await attendreEtat('activite', 'veille');
      const file = page.locator('#liveATraiter');
      assert.equal(await file.locator('.live-at-total').textContent(), '1 merge request');
      assert.match(await file.locator('.live-at[data-cle="grp/beta!21"]').textContent(), /!21\s*Encore ouverte\s*beta/);
      // L'âge avance à la seconde, sans relire le serveur.
      const age = file.locator('.live-at[data-cle="grp/beta!21"] .live-at-age');
      const age0 = await age.textContent();
      await page.waitForFunction((t) => document.querySelector('#liveATraiter .live-at-age').textContent !== t, age0);

      // Une MR arrive, ouverte il y a deux jours et demi, déjà notée : elle passe devant, et s'allume.
      const nouvelle = seed.insererMr(db, ids['grp/alpha'], 77, { titre: 'Arrivée à l’instant', statut: 'to_review', cree: ilYa(60 * 3600 * S) });
      db.prepare("UPDATE mr SET has_conflicts = 1 WHERE id = ?").run(nouvelle);
      db.prepare('INSERT INTO review_version (mr_id, version, created_at, note_value) VALUES (?, 1, ?, ?)').run(nouvelle, ilYa(S), 0.55);
      const ligne = file.locator('.live-at[data-cle="grp/alpha!77"]');
      // L'éclat d'arrivée ne vaut qu'au premier rendu : on l'attend, on ne le relit pas après.
      await file.locator('.live-at.is-new[data-cle="grp/alpha!77"]').waitFor();
      assert.equal(await file.locator('.live-at-total').textContent(), '2 merge requests');
      assert.equal(await file.locator('.live-at').first().getAttribute('data-cle'), 'grp/alpha!77', 'la plus ancienne d’abord');
      assert.match(await ligne.textContent(), /conflits\s*5,5/);
      assert.match(await ligne.locator('.live-at-age').textContent(), /^2 j 1\d h$/);

      // Elle est traitée : elle s'efface à sa place, puis quitte la liste.
      db.prepare("UPDATE mr SET status = 'reviewed' WHERE id = ?").run(nouvelle);
      await file.locator('.live-at.is-sortie[data-cle="grp/alpha!77"]').waitFor();
      await ligne.waitFor({ state: 'detached', timeout: 20000 });
      assert.equal(await file.locator('.live-at-total').textContent(), '1 merge request');
      db.prepare('DELETE FROM review_version WHERE mr_id = ?').run(nouvelle);
      db.prepare('DELETE FROM mr WHERE id = ?').run(nouvelle);
    });

    test('un mode d’affichage, pas un onglet : bouton d’en-tête, Échap, et l’adresse #/live', async () => {
      assert.equal(await page.locator('nav button[data-tab="live"]').count(), 0, 'aucune entrée de menu');
      assert.equal(new URL(page.url()).hash, '#/live', 'ouvert, il porte son adresse');
      await page.keyboard.press('Escape');
      await page.locator('#liveVue').waitFor({ state: 'hidden' });
      assert.equal(new URL(page.url()).hash, '', 'fermé, l’adresse est rendue');
      // L'adresse seule l'ouvre : celle qu'on met en favori sur l'écran de l'équipe.
      await page.goto(`${app.base}/#/live`);
      await page.locator('#liveVue').waitFor({ state: 'visible' });
      await page.waitForSelector('#liveCarte .live-noeud');
      await page.locator('#liveFermer').click();
      await page.locator('#liveVue').waitFor({ state: 'hidden' });
    });

    /* Le bouton portait un voyant vert dès qu'un job tournait : il redisait, à un bouton d'écart, le compteur
       d'« Activité ». Le Live ouvre un écran, il n'annonce rien. */
    test('le bouton de l’en-tête n’a pas de voyant : un job qui tourne ne le change pas', async () => {
      await page.route('**/api/status', async (route) => {
        const r = await route.fetch();
        await route.fulfill({ response: r, json: { ...(await r.json()), running: true, tasksEnCours: 1 } });
      });
      // L'état relu est bien arrivé à l'écran : le compteur d'Activité le montre, lui.
      await page.locator('#activiteBtn.running').waitFor({ timeout: 20000 });
      assert.equal(await page.locator('#liveBtn.running, #liveBtn .live-btn-point').count(), 0);
      await page.unroute('**/api/status');
      await page.locator('#activiteBtn:not(.running)').waitFor({ timeout: 20000 });
    });

    /* Placé en dernier : ses reviews et sa merge request changeraient les scènes et fiches de veille
       que les tests précédents lisent. */
    test('le direct s’enrichit : fin estimée, verdicts précédents, courbe des notes, pouls du fil — et la bulle tient pendant les relectures', async () => {
      const J = 24 * 3600 * S;
      // Trois explications passées de 100, 120 et 140 s, puis une de 120 s finie à l'instant : médiane 120.
      const jobExpl = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at)
        VALUES ('explain', 'done', 1, 1, 'Explication du module', ?, ?)`);
      [[20, 100], [21, 120], [22, 140]].forEach(([j, d]) => jobExpl.run(ilYa(j * J + d * S), ilYa(j * J)));
      const expl = jobExpl.run(ilYa(125 * S), ilYa(5 * S)).lastInsertRowid;
      // Un vérificateur et ses trois passes (vert, rouge, vert ; 60, 90, 120 s), puis une passe en cours.
      const cible = JSON.stringify([{ repo_id: ids['grp/alpha'], mr_id: null }]);
      const verif = db.prepare(`INSERT INTO verification (verifier_name, status, verdict, targets_json, started_at, finished_at, created_at)
        VALUES ('e2e nuit', ?, ?, ?, ?, ?, ?)`);
      [['verified_pass', 60, 25], ['verified_fail', 90, 24], ['verified_pass', 120, 23]].forEach(([v, d, j]) =>
        verif.run('done', v, cible, ilYa(j * J + d * S), ilYa(j * J), ilYa(j * J)));
      const enCours = verif.run('running', null, cible, ilYa(30 * S), null, ilYa(30 * S)).lastInsertRowid;
      // Une merge request qui bouge, avec deux reviews passées : 6,2 puis 8,1.
      const mr = seed.insererMr(db, ids['grp/alpha'], 40, { titre: 'Refonte du panier', statut: 'done', cree: ilYa(4 * J) });
      [[1, 0.62, 3], [2, 0.81, 2]].forEach(([v, n, j]) => db.prepare(`INSERT INTO review_version (mr_id, version, note_value, kind, created_at)
        VALUES (?, ?, ?, 'review', ?)`).run(mr, v, n, ilYa(j * J)));
      const feed = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)');
      const ouverte = feed.run('mr_opened', 40, 'grp/alpha', 'x', 'Refonte du panier', ilYa(2 * S)).lastInsertRowid;
      const mergee = feed.run('mr_merged', 41, 'grp/beta', 'x', 'Mergée tout à l’heure', new Date().toISOString()).lastInsertRowid;

      // L'API d'abord : ce que le serveur a calculé.
      const r = await app.api('GET', '/api/live');
      assert.equal(r.body.agents.find((a) => a.job_id === expl).habituel_s, 120);
      const v = r.body.verifs.find((x) => x.id === enCours);
      assert.equal(v.habituel_s, 90);
      assert.deepEqual(v.historique, ['ok', 'ko', 'ok']);
      const m = r.body.mrs.find((x) => x.mr === '!40');
      assert.deepEqual(m.notes, [6.2, 8.1]);
      assert.ok(m.ouverte_at);
      // Aucune session ne l'a ouverte : une carte, pas de bureau dans l'open space des agents.
      assert.equal(m.agent, false);
      assert.ok(!r.body.open_space.bureaux.some((b) => b.mr && b.mr.numero === '!40'));
      assert.equal(r.body.pouls.minutes.length, 10);
      assert.ok(r.body.pouls.minutes[9] + r.body.pouls.minutes[8] >= 2, 'les événements de l’instant tombent dans les dernières minutes');
      assert.ok(r.body.pouls.jour.merges >= 1);

      // L'écran : chaque zone en direct, enrichie.
      // Les tests d'avant l'ont refermé : on le rouvre par son bouton.
      if (!(await page.locator('#liveVue').isVisible())) await page.locator('#liveBtn').click();
      await attendreEtat('agents', 'direct');
      await attendreEtat('verifs', 'direct');
      await page.waitForFunction(() => /, d’habitude 2:00$/.test(document.querySelector('#liveAgents .live-eta')?.textContent || ''));
      const carteVerif = page.locator('#liveVerifs .live-verif', { hasText: 'e2e nuit' });
      assert.equal(await carteVerif.locator('.live-histo i').count(), 4, 'trois passes et celle en cours');
      assert.equal(await carteVerif.locator('.live-histo i.is-actuelle.is-cours').count(), 1);
      await page.waitForFunction(() => [...document.querySelectorAll('#liveVerifs .live-eta')].some((e) => /^Fin estimée dans \d+:\d\d$/.test(e.textContent)));
      // La merge request qui bouge : sa carte prend la moitié haute de la zone, à la place d'« À l'affiche » ; l'open
      // space des agents garde la moitié basse.
      const bureauMr = page.locator('#liveMrs .live-mr', { hasText: '!40' });
      await bureauMr.waitFor();
      await bureauMr.locator('.live-mr-courbe svg').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#liveVue .live-zone[data-zone="mrs"]').getAttribute('data-mrs'), 'oui');
      assert.ok(!(await page.locator('#liveAffiche').isVisible()), 'À l’affiche cède sa place');
      assert.ok(await page.locator('#liveOs').isVisible(), 'l’open space reste');
      assert.equal(await bureauMr.locator('.live-mr-agent').count(), 0, 'pas la marque d’un agent');
      assert.equal(await page.locator('#liveActivite .live-pouls-b').count(), 10);

      // Le compteur du jour monte quand un merge tombe.
      const compteur = () => page.locator('#liveActivite .live-jour-c[data-cle="merges"] .live-jour-v').textContent().then(Number);
      const avant = await compteur();
      const encore = feed.run('mr_merged', 42, 'grp/beta', 'x', 'Encore une', new Date().toISOString()).lastInsertRowid;
      await page.waitForFunction((n) => {
        const c = document.querySelector('#liveActivite .live-jour-c[data-cle="merges"]');
        return c && Number(c.querySelector('.live-jour-v').textContent) === n && c.classList.contains('is-monte');
      }, avant + 1);

      // La bulle d'une vérification : son historique.
      const bulle = page.locator('#liveInfo');
      await carteVerif.hover();
      await page.waitForFunction(() => document.querySelector('#liveInfo .live-info-titre')?.textContent === 'e2e nuit');
      const dts = await bulle.locator('dt').allTextContents();
      assert.equal((await bulle.locator('dd').allTextContents())[dts.indexOf('Passes précédentes')], '2 vertes sur 3');
      // Celle d'une merge request tient pendant que le direct est relu.
      await bureauMr.hover();
      await page.waitForFunction(() => document.querySelector('#liveInfo .live-info-titre')?.textContent === '!40 Refonte du panier');
      assert.equal((await bulle.locator('dd').allTextContents())[(await bulle.locator('dt').allTextContents()).indexOf('Notes de review')], '6,2 → 8,1');
      await page.evaluate(() => { window.__lecture = liveEtat.direct; });
      await page.waitForFunction(() => liveEtat.direct !== window.__lecture, null, { timeout: 20000 });
      assert.ok(await bulle.isVisible(), 'la zone survolée ne s’est pas redessinée sous la souris');
      await page.mouse.move(2, 2);
      await bulle.waitFor({ state: 'hidden' });

      // Tout vieillit : retour en veille.
      db.prepare('UPDATE job SET finished_at = ? WHERE id = ?').run(VIEUX(), expl);
      db.prepare("UPDATE verification SET status = 'done', verdict = 'verified_pass', finished_at = ? WHERE id = ?").run(VIEUX(), enCours);
      for (const id of [ouverte, mergee, encore]) db.prepare('UPDATE feed SET at = ? WHERE id = ?').run(VIEUX(), id);
      await attendreEtat('agents', 'veille');
      await attendreEtat('verifs', 'veille');
    });

    test('aucune erreur dans la page', () => {
      assert.deepEqual(erreurs, []);
    });
  });
});
