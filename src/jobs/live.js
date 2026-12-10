'use strict';
/* LE MODE LIVE : un écran qui paraît vivant en permanence, sans jamais rien inventer.

   Deux lectures, deux rythmes :
   — `direct()` : ce qui se passe MAINTENANT (agents au travail, merge requests qui bougent,
     vérifications, fil d'activité). Lue toutes les quelques secondes : elle ne lit que la base
     et la file en mémoire, jamais une forge ni Jira.
   — `veille()` : de quoi montrer quand rien ne tourne (replay de la dernière journée active,
     carte des dépôts, fiches « à l'affiche », ce qui arrive, derniers merges). Plus lourde,
     elle est mise en cache quelques minutes.

   LA BASCULE EST DÉCIDÉE ICI, zone par zone (`vivant`), et non par un interrupteur à l'écran :
   un mode « direct » choisi à la main serait vide dès que rien ne tourne. Une zone reste en
   direct `MAINTIEN_MS` après la fin de son activité — on voit le verdict final avant le retour
   en veille, et un job de trois secondes ne fait pas basculer l'écran deux fois.

   Aucun appel Jira : les tickets montrés sont ceux que Mergerie a déjà en base (clé liée à une
   merge request ou à une session). Aucun nom de personne, aucun coût : l'écran se voit de loin. */
const db = require('../db');
const { runningJobs, queueCount } = require('./file');
const recurrences = require('./recurrences');
const programmation = require('./programmation');
const pipelines = require('./pipeline/donnees');
const { declencheurDe } = require('./pipeline/declencheurs');
const horaire = require('../agent/horaire');
const workflow = require('./workflow');
const chaineVerif = require('./chaine-verif');
const { jobEnCoursPour } = require('./ordonnanceur');

const MAINTIEN_MS = 60 * 1000;            // une zone reste en direct une minute après la fin
const FENETRE_EVENEMENTS_MS = 10 * 60 * 1000;   // un événement « en direct » a moins de dix minutes
const LIGNES_JOURNAL = 6;
const CACHE_VEILLE_MS = 2 * 60 * 1000;
const JOUR_MS = 86400000;

const iso = (ms) => new Date(ms).toISOString();
const court = (v, n = 90) => String(v || '').split('\n')[0].trim().slice(0, n);
// `note_value` est normalisée sur [0,1].
const sur10 = (v) => (v == null ? null : Math.round(v * 100) / 10);
const lireJson = (s, defaut) => { try { return JSON.parse(s || '') || defaut; } catch { return defaut; } };

/* ---------- Ce qu'un job désigne ---------- */
const qMr = () => db.prepare('SELECT mr.id, mr.iid, mr.title, mr.ticket_jira_key, repo.project FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?');
function objetDuJob(j) {
  const mrId = j.target_kind === 'mr' ? j.target_id : (j.target_kind ? null : j.current_mr_id);
  if (mrId) {
    const m = qMr().get(mrId);
    if (m) return { titre: court(m.title), projets: [m.project], mr: `!${m.iid}`, jira_key: m.ticket_jira_key || null };
  }
  if (j.target_kind === 'task') {
    const t = db.prepare('SELECT label, prompt, jira_key FROM task WHERE id = ?').get(j.target_id);
    if (t) {
      const projets = db.prepare('SELECT r.project FROM task_target tt JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id').all(j.target_id).map((r) => r.project);
      return { titre: court(t.label || t.prompt), projets, mr: null, jira_key: t.jira_key || null };
    }
  }
  if (j.target_kind === 'local') {
    const l = db.prepare('SELECT label, prompt FROM local_task WHERE id = ?').get(j.target_id);
    if (l) return { titre: court(l.label || l.prompt), projets: [], mr: null, jira_key: null };
  }
  if (j.target_kind === 'verification') {
    const v = db.prepare('SELECT verifier_name, targets_json FROM verification WHERE id = ?').get(j.target_id);
    if (v) return { titre: court(v.verifier_name), projets: projetsDesCibles(v.targets_json), mr: null, jira_key: null };
  }
  return { titre: court(j.message), projets: [], mr: null, jira_key: null };
}

let nomsDepots = null;
function nomDepot(id) {
  if (!nomsDepots) nomsDepots = new Map(db.prepare('SELECT id, project FROM repo').all().map((r) => [r.id, r.project]));
  return nomsDepots.get(id) || null;
}
function projetsDesCibles(json) {
  const cibles = lireJson(json, []);
  return [...new Set(cibles.map((c) => c.project || nomDepot(c.repo_id)).filter(Boolean))];
}

/* ---------- Les événements datés : le fil d'activité et le replay les partagent ---------- */
function evenements(depuis, jusqua, limite = 300) {
  const out = [];
  for (const f of db.prepare(`SELECT id, type, mr_iid, project, title, at FROM feed
    WHERE at >= ? AND at < ? ORDER BY at DESC LIMIT ?`).all(depuis, jusqua, limite)) {
    out.push({ id: `feed-${f.id}`, at: f.at, type: f.type, project: f.project, mr: f.mr_iid ? `!${f.mr_iid}` : null, titre: court(f.title) });
  }
  for (const r of db.prepare(`SELECT rv.id, rv.created_at, rv.note_value, rv.kind, mr.iid, mr.title, repo.project
    FROM review_version rv JOIN mr ON mr.id = rv.mr_id JOIN repo ON repo.id = mr.repo_id
    WHERE rv.created_at >= ? AND rv.created_at < ? ORDER BY rv.created_at DESC LIMIT ?`).all(depuis, jusqua, limite)) {
    out.push({ id: `review-${r.id}`, at: r.created_at, type: 'review', project: r.project, mr: `!${r.iid}`, titre: court(r.title), note: sur10(r.note_value) });
  }
  for (const v of db.prepare(`SELECT id, verifier_name, verdict, targets_json, finished_at FROM verification
    WHERE finished_at >= ? AND finished_at < ? ORDER BY finished_at DESC LIMIT ?`).all(depuis, jusqua, limite)) {
    const projets = projetsDesCibles(v.targets_json);
    out.push({ id: `verif-${v.id}`, at: v.finished_at, type: 'verification', project: projets[0] || null, titre: court(v.verifier_name), verdict: v.verdict || null });
  }
  /* Les jobs d'agent terminés. Les reviews ont déjà leur événement (la version écrite) : on ne
     les compte pas deux fois. */
  for (const j of db.prepare(`SELECT * FROM job WHERE finished_at >= ? AND finished_at < ?
    AND kind NOT IN ('review', 'rereview', 'verify') ORDER BY finished_at DESC LIMIT ?`).all(depuis, jusqua, limite)) {
    const o = objetDuJob(j);
    out.push({ id: `job-${j.id}`, at: j.finished_at, type: 'job', kind: j.kind, statut: j.status, project: o.projets[0] || null, titre: o.titre, jira_key: o.jira_key });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limite);
}

/* ---------- Le direct ---------- */

/* LE DÉROULÉ D'UN AGENT DE CODAGE : les étapes de sa session (la frise des cartes), pour que sa tuile les coche
   une à une. Seulement ce qu'il faut pour les dessiner ; rien pour un job qui n'est pas une session de codage. */
function derouleDuJob(j) {
  if (j.target_kind !== 'task') return null;
  const t = db.prepare('SELECT * FROM task WHERE id = ?').get(j.target_id);
  if (!t || t.kind !== 'code') return null;
  try {
    const chaine = t.verify_chain ? chaineVerif.resume(t.id) : null;
    const wf = workflow.frise(t, { chaine, job: jobEnCoursPour(t.id) });
    return wf.etapes.map((e) => ({ cle: e.cle, etat: e.etat, ...(e.si ? { si: true } : {}), ...(e.n != null ? { n: e.n } : {}) }));
  } catch { return null; }
}

/* LA BOUCLE DE CONVERGENCE qu'un agent fait tourner (ou vient de finir) : la note visée, les passes permises et
   faites, l'étape en cours et la note de chaque review — de quoi dessiner l'anneau de la tuile. */
function convergenceDuJob(j) {
  let mrs = [];
  let depuis = '';
  if (j.target_kind === 'mr' && j.kind === 'converge') mrs = [j.target_id];
  else if (j.target_kind === 'task') {
    const t = db.prepare('SELECT created_at FROM task WHERE id = ?').get(j.target_id);
    depuis = (t && t.created_at) || '';
    mrs = db.prepare(`SELECT mr.id FROM task_target tt JOIN repo r ON r.id = tt.repo_id
      JOIN mr ON mr.repo_id = tt.repo_id AND mr.iid = tt.mr_iid WHERE tt.task_id = ?`).all(j.target_id).map((m) => m.id);
  }
  if (!mrs.length) return null;
  const debut = j.started_at && j.started_at > depuis ? j.started_at : depuis;
  const run = db.prepare(`SELECT * FROM convergence_run WHERE mr_id IN (${mrs.map(() => '?').join(',')}) AND started_at >= ?
    ORDER BY (status = 'running') DESC, id DESC LIMIT 1`).get(...mrs, debut || '');
  if (!run) return null;
  const notes = lireJson(run.notes_json, null) || (run.start_note == null ? [] : [run.start_note]);
  return {
    seuil: run.threshold, max: run.max_passes, passes: run.passes_done || 0, phase: run.phase || null,
    statut: run.status, notes: notes.map((n) => (n == null ? null : Math.round(n * 10) / 10)),
    meilleure: run.best_note == null ? null : Math.round(run.best_note * 10) / 10,
  };
}

/* LA SEMAINE HEURE PAR HEURE : le nombre d'événements de chaque heure des sept derniers jours, l'heure donnée par
   son début (UTC). Le front les range en jours et en heures LOCALES — le serveur ne connaît pas le fuseau de l'écran. */
function semaineHeures(maintenant) {
  const parHeure = new Map();
  for (const e of evenements(iso(maintenant - 7 * JOUR_MS), iso(maintenant + 1000), 5000)) {
    const h = new Date(e.at); h.setUTCMinutes(0, 0, 0);
    const k = h.toISOString();
    parHeure.set(k, (parHeure.get(k) || 0) + 1);
  }
  return [...parHeure].map(([at, n]) => ({ at, n })).sort((a, b) => a.at.localeCompare(b.at));
}

/* LE CIRCUIT DE LA SEMAINE : ce qui est entré (MR ouvertes), relu (reviews), vérifié, mergé — les quatre étapes
   que l'écran relie par des flux, plus ou moins nourris selon le volume. */
function circuit(maintenant) {
  const semaine = iso(maintenant - 7 * JOUR_MS);
  const n = (sql) => db.prepare(sql).get(semaine).n;
  return {
    ouvertes: n("SELECT COUNT(*) n FROM feed WHERE type = 'mr_opened' AND at >= ?"),
    reviews: n('SELECT COUNT(*) n FROM review_version WHERE created_at >= ?'),
    verifs: n('SELECT COUNT(*) n FROM verification WHERE finished_at >= ?'),
    merges: n("SELECT COUNT(*) n FROM feed WHERE type = 'mr_merged' AND at >= ?"),
  };
}

/* LA DURÉE HABITUELLE : médiane des trente dernières exécutions réussies du même genre. Un job en
   cours s'y compare (« fin estimée », « plus long que d'habitude ») — une estimation honnête, qui
   ne prétend rien quand l'historique manque (moins de trois exécutions : rien). */
function mediane(lignes) {
  const d = lignes.map((l) => (Date.parse(l.finished_at) - Date.parse(l.started_at)) / 1000)
    .filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (d.length < 3) return null;
  const m = Math.floor(d.length / 2);
  return Math.round(d.length % 2 ? d[m] : (d[m - 1] + d[m]) / 2);
}

/* LE POULS DU FIL : les événements des dix dernières minutes, minute par minute (la dernière case
   est la minute en cours), et les compteurs du jour depuis minuit. */
function pouls(maintenant) {
  const minutes = new Array(10).fill(0);
  for (const e of evenements(iso(maintenant - FENETRE_EVENEMENTS_MS), iso(maintenant + 1000), 300)) {
    const age = maintenant - Date.parse(e.at);
    if (age >= 0 && age < FENETRE_EVENEMENTS_MS) minutes[9 - Math.floor(age / 60000)] += 1;
  }
  const minuit = new Date(maintenant); minuit.setHours(0, 0, 0, 0);
  const m = minuit.toISOString();
  const n = (sql) => db.prepare(sql).get(m).n;
  return {
    minutes,
    jour: {
      merges: n("SELECT COUNT(*) n FROM feed WHERE type = 'mr_merged' AND at >= ?"),
      reviews: n('SELECT COUNT(*) n FROM review_version WHERE created_at >= ?'),
      verifs: n('SELECT COUNT(*) n FROM verification WHERE finished_at >= ?'),
    },
  };
}

function direct({ maintenant = Date.now() } = {}) {
  nomsDepots = null;
  const ilYa = (ms) => iso(maintenant - ms);
  const lignes = db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT ?');

  // Les agents : ce qui tourne, puis ce qui vient de finir (pour montrer le verdict).
  const enCours = runningJobs().filter((j) => j.kind !== 'verify');
  const finis = db.prepare(`SELECT * FROM job WHERE finished_at >= ? AND kind != 'verify'
    ORDER BY finished_at DESC LIMIT 6`).all(ilYa(MAINTIEN_MS));
  const vus = new Set();
  const habituels = new Map();
  const habituelJob = (kind) => {
    if (!habituels.has(kind)) {
      habituels.set(kind, mediane(db.prepare(`SELECT started_at, finished_at FROM job WHERE kind = ? AND finished_at IS NOT NULL
        AND started_at IS NOT NULL AND status NOT IN ('error', 'stopped', 'interrupted') ORDER BY finished_at DESC LIMIT 30`).all(kind)));
    }
    return habituels.get(kind);
  };
  const agents = [...enCours, ...finis].filter((j) => !vus.has(j.id) && vus.add(j.id)).slice(0, 6).map((j) => ({
    job_id: j.id, kind: j.kind, statut: j.finished_at ? j.status : 'running',
    started_at: j.started_at, finished_at: j.finished_at || null,
    total: j.total || 0, fait: j.done_count || 0,
    habituel_s: habituelJob(j.kind),
    ...objetDuJob(j),
    lignes: lignes.all(j.id, LIGNES_JOURNAL).reverse().map((l) => court(l.text, 160)).filter(Boolean),
    deroule: derouleDuJob(j),
    convergence: convergenceDuJob(j),
  }));

  const verifs = db.prepare(`SELECT id, verifier_name, status, verdict, targets_json, started_at, finished_at FROM verification
    WHERE status IN ('queued', 'running') OR finished_at >= ? ORDER BY id DESC LIMIT 8`).all(ilYa(MAINTIEN_MS))
    .map((v) => {
      /* Le même vérificateur, ses dernières passes avant celle-ci : sa durée habituelle et ses
         cinq derniers verdicts, du plus ancien au plus récent. */
      const avant = db.prepare(`SELECT verdict, started_at, finished_at FROM verification WHERE verifier_name = ? AND id < ?
        AND status = 'done' AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 30`).all(v.verifier_name, v.id);
      return {
        id: v.id, nom: court(v.verifier_name), statut: v.status, verdict: v.verdict || null,
        projets: projetsDesCibles(v.targets_json), started_at: v.started_at, finished_at: v.finished_at,
        habituel_s: mediane(avant),
        historique: avant.slice(0, 5).reverse().map((a) => (a.verdict === 'verified_pass' ? 'ok' : 'ko')),
      };
    });

  // Le fil : les dix dernières minutes.
  const activite = evenements(ilYa(FENETRE_EVENEMENTS_MS), iso(maintenant + 1000), 30);

  /* Les merge requests qui bougent : celles dont un événement est récent, et celles qu'un agent
     relit en ce moment. Une ligne par merge request, à son étape la plus récente. */
  const mrs = new Map();
  for (const e of activite) {
    if (!e.mr || !e.project) continue;
    const cle = `${e.project}${e.mr}`;
    if (!mrs.has(cle)) mrs.set(cle, { project: e.project, mr: e.mr, titre: e.titre, etape: e.type === 'review' ? 'reviewed' : e.type.replace(/^mr_/, ''), note: e.note ?? null, at: e.at });
  }
  for (const a of agents) {
    if (!a.mr || a.statut !== 'running' || !['review', 'rereview'].includes(a.kind)) continue;
    const cle = `${a.projets[0]}${a.mr}`;
    mrs.set(cle, { project: a.projets[0], mr: a.mr, titre: a.titre, etape: 'reviewing', note: null, at: a.started_at });
  }

  const vivant = {
    agents: agents.length > 0,
    verifs: verifs.length > 0,
    mrs: mrs.size > 0,
    activite: activite.length > 0,
  };
  /* Chaque merge request montrée : ses notes de review dans l'ordre (la mini-courbe) et sa date
     d'ouverture. L'étape est datée par l'événement qui l'y a mise (`at`). */
  const notesMr = db.prepare(`SELECT rv.note_value, mr.gitlab_created_at FROM mr JOIN repo ON repo.id = mr.repo_id
    LEFT JOIN review_version rv ON rv.mr_id = mr.id WHERE repo.project = ? AND mr.iid = ? ORDER BY rv.created_at`);
  const listeMrs = [...mrs.values()].slice(0, 6).map((m) => {
    const lignes = notesMr.all(m.project, Number(String(m.mr).replace('!', '')));
    return {
      ...m,
      notes: lignes.filter((l) => l.note_value != null).slice(-8).map((l) => sur10(l.note_value)),
      ouverte_at: (lignes[0] && lignes[0].gitlab_created_at) || null,
    };
  });
  return {
    now: iso(maintenant),
    vivant,
    en_direct: Object.values(vivant).some(Boolean),
    file: queueCount(),
    agents,
    verifs,
    mrs: listeMrs,
    pouls: pouls(maintenant),
    a_traiter: aTraiter(),
    activite: activite.slice(0, 14),
    maintien_ms: MAINTIEN_MS,
  };
}

/* ---------- La veille ---------- */

/* LE REPLAY : la dernière journée qui a eu de l'activité, hier d'abord, en remontant au plus
   une semaine. « Hier » vide un lundi matin rendrait la zone muette : on rejoue vendredi. */
function replay(maintenant) {
  const minuit = new Date(maintenant); minuit.setHours(0, 0, 0, 0);
  for (let i = 1; i <= 7; i += 1) {
    const debut = new Date(minuit); debut.setDate(debut.getDate() - i);
    const fin = new Date(debut); fin.setDate(fin.getDate() + 1);
    const evs = evenements(debut.toISOString(), fin.toISOString(), 120);
    if (evs.length) return { jour: debut.toISOString(), jours: i, evenements: evs.reverse() };
  }
  return { jour: null, jours: 0, evenements: [] };
}

/* LA FILE « À TRAITER » : les merge requests ouvertes que personne n'a encore traitées, de la plus
   ancienne à la plus récente — un stock, pas un événement, donc montré sur les deux faces de la
   zone. Lue avec le direct (toutes les 4 s) : une MR qui arrive ou qui part se voit tout de suite.
   Ni auteur ni relecteur : l'écran se voit de loin. */
const A_TRAITER_MAX = 5;
function aTraiter() {
  const ouvertes = `FROM mr JOIN repo ON repo.id = mr.repo_id WHERE repo.enabled = 1 AND mr.status = 'to_review'
    AND mr.merged_at IS NULL AND mr.closed_at IS NULL`;
  const { n } = db.prepare(`SELECT COUNT(*) n ${ouvertes}`).get();
  const mrs = db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.is_draft, mr.has_conflicts, repo.project,
      COALESCE(mr.gitlab_created_at, mr.updated_at) depuis,
      (SELECT rv.note_value FROM review_version rv WHERE rv.mr_id = mr.id ORDER BY rv.created_at DESC LIMIT 1) note
    ${ouvertes} ORDER BY depuis IS NULL, depuis, mr.id LIMIT ?`).all(A_TRAITER_MAX)
    .map((m) => ({
      project: m.project, mr: `!${m.iid}`, titre: court(m.title), depuis: m.depuis || null,
      note: sur10(m.note), brouillon: !!m.is_draft, conflits: m.has_conflicts === 1,
    }));
  return { total: n, mrs };
}

/* LA CARTE DES DÉPÔTS : l'activité de la semaine par dépôt suivi, et la santé de sa branche
   principale lue dans le dernier verdict de vérification qui le touche. */
function depots(maintenant) {
  const semaine = iso(maintenant - 7 * JOUR_MS);
  const jour = iso(maintenant - JOUR_MS);
  const parNom = new Map();
  for (const r of db.prepare('SELECT id, project FROM repo WHERE enabled = 1').all()) {
    parNom.set(r.project, { project: r.project, mrs_ouvertes: 0, merges: 0, reviews: 0, sessions: 0, notes: [], dernier_at: null, sante: null, dernier_merge: null });
  }
  const touche = (nom, at) => {
    const d = parNom.get(nom);
    if (d && at && (!d.dernier_at || at > d.dernier_at)) d.dernier_at = at;
    return d;
  };
  for (const r of db.prepare(`SELECT repo.project, COUNT(*) n FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.status IN ('to_review', 'reviewed') AND mr.merged_at IS NULL AND mr.closed_at IS NULL GROUP BY repo.project`).all()) {
    const d = parNom.get(r.project); if (d) d.mrs_ouvertes = r.n;
  }
  for (const f of db.prepare("SELECT project, at FROM feed WHERE type = 'mr_merged' AND at >= ?").all(semaine)) {
    const d = touche(f.project, f.at); if (d) d.merges += 1;
  }
  for (const r of db.prepare(`SELECT repo.project, rv.created_at, rv.note_value FROM review_version rv
    JOIN mr ON mr.id = rv.mr_id JOIN repo ON repo.id = mr.repo_id WHERE rv.created_at >= ?`).all(semaine)) {
    const d = touche(r.project, r.created_at);
    if (d) { d.reviews += 1; if (r.note_value != null) d.notes.push(r.note_value); }
  }
  for (const s of db.prepare(`SELECT r.project, t.updated_at FROM task t JOIN task_target tt ON tt.task_id = t.id
    JOIN repo r ON r.id = tt.repo_id WHERE t.updated_at >= ?`).all(semaine)) {
    const d = touche(s.project, s.updated_at); if (d) d.sessions += 1;
  }
  /* Le dernier merge de chaque dépôt, même plus vieux que la semaine : le projecteur de la carte
     le montre. SQLite rend les colonnes de la ligne qui porte le MAX. */
  for (const f of db.prepare(`SELECT project, mr_iid, title, MAX(at) at FROM feed WHERE type = 'mr_merged' GROUP BY project`).all()) {
    const d = parNom.get(f.project);
    if (d) d.dernier_merge = { mr: f.mr_iid ? `!${f.mr_iid}` : null, titre: court(f.title), at: f.at };
  }
  // Le DERNIER verdict par dépôt : les vérifications du plus récent au plus ancien.
  for (const v of db.prepare(`SELECT verdict, targets_json, finished_at FROM verification
    WHERE verdict IS NOT NULL ORDER BY COALESCE(finished_at, created_at) DESC LIMIT 400`).all()) {
    for (const nom of projetsDesCibles(v.targets_json)) {
      const d = parNom.get(nom);
      if (d && d.sante == null) d.sante = v.verdict === 'verified_pass' ? 'ok' : 'ko';
    }
  }
  return [...parNom.values()].map(({ notes, ...d }) => ({
    ...d,
    activite: d.merges * 3 + d.reviews * 2 + d.sessions + d.mrs_ouvertes,
    note: notes.length ? Math.round((notes.reduce((a, b) => a + b, 0) / notes.length) * 100) / 10 : null,
    actif: !!(d.dernier_at && d.dernier_at >= jour),
  })).sort((a, b) => b.activite - a.activite || a.project.localeCompare(b.project)).slice(0, 12);
}

/* « À L'AFFICHE » : des fiches tirées de ce que Mergerie sait déjà. Le front y ajoute celles de
   `/api/stats` (constats récurrents, temps de cycle, tendance des notes) : chaque fiche absente
   faute de donnée est simplement omise — une fiche « 0 » n'apprend rien. */
function affiche(maintenant) {
  const semaine = iso(maintenant - 7 * JOUR_MS);
  const out = [];
  /* La semaine, jour par jour (sept cases, la dernière = les dernières 24 h), et la semaine
     d'avant pour la tendance : de quoi tracer une courbe et une flèche sous chaque chiffre. */
  const avant = iso(maintenant - 14 * JOUR_MS);
  const dates = {
    merges: db.prepare("SELECT at FROM feed WHERE type = 'mr_merged' AND at >= ?").all(avant).map((r) => r.at),
    reviews: db.prepare('SELECT created_at at FROM review_version WHERE created_at >= ?').all(avant).map((r) => r.at),
    sessions: [...db.prepare('SELECT created_at at FROM task WHERE created_at >= ?').all(avant),
      ...db.prepare('SELECT created_at at FROM local_task WHERE created_at >= ?').all(avant)].map((r) => r.at),
  };
  const semaineDe = (liste) => {
    const jours = [0, 0, 0, 0, 0, 0, 0];
    let precedent = 0;
    for (const at of liste) {
      const age = maintenant - Date.parse(at);
      if (age < 0 || Number.isNaN(age)) continue;
      if (age < 7 * JOUR_MS) jours[6 - Math.floor(age / JOUR_MS)] += 1;
      else if (age < 14 * JOUR_MS) precedent += 1;
    }
    return { n: jours.reduce((a, b) => a + b, 0), precedent, jours };
  };
  const chiffres = { merges: semaineDe(dates.merges), reviews: semaineDe(dates.reviews), sessions: semaineDe(dates.sessions) };
  const { merges, reviews, sessions } = { merges: chiffres.merges.n, reviews: chiffres.reviews.n, sessions: chiffres.sessions.n };
  if (merges || reviews || sessions) out.push({ cle: 'semaine', merges, reviews, sessions, detail: chiffres });

  const meilleure = db.prepare(`SELECT rv.note_value, mr.iid, mr.title, repo.project FROM review_version rv
    JOIN mr ON mr.id = rv.mr_id JOIN repo ON repo.id = mr.repo_id
    WHERE rv.created_at >= ? AND rv.note_value IS NOT NULL ORDER BY rv.note_value DESC, rv.created_at DESC LIMIT 1`).get(semaine);
  if (meilleure) out.push({ cle: 'meilleure', note: sur10(meilleure.note_value), project: meilleure.project, mr: `!${meilleure.iid}`, titre: court(meilleure.title) });

  // La plus faible des merge requests encore à traiter : celle qui demande une reprise.
  const faible = db.prepare(`SELECT review.note_value, mr.iid, mr.title, mr.gitlab_created_at, repo.project FROM review
    JOIN mr ON mr.id = review.mr_id JOIN repo ON repo.id = mr.repo_id
    WHERE mr.status = 'reviewed' AND review.note_value IS NOT NULL AND review.note_value < 0.7
    ORDER BY review.note_value ASC LIMIT 1`).get();
  if (faible) out.push({ cle: 'a_reprendre', note: sur10(faible.note_value), project: faible.project, mr: `!${faible.iid}`, titre: court(faible.title), depuis: faible.gitlab_created_at });

  // Jira, SANS APPEL : l'état du ticket tel que la dernière lecture l'a laissé en base.
  const reconcilier = db.prepare(`SELECT mr.ticket_jira_key k, mr.iid, repo.project FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.ticket_jira_key IS NOT NULL AND mr.ticket_jira_category = 'done'
    AND mr.status IN ('to_review', 'reviewed') AND mr.merged_at IS NULL AND mr.closed_at IS NULL
    ORDER BY mr.updated_at DESC LIMIT 3`).all();
  if (reconcilier.length) out.push({ cle: 'reconcilier', tickets: reconcilier.map((r) => ({ key: r.k, project: r.project, mr: `!${r.iid}` })) });

  const livres = db.prepare(`SELECT DISTINCT mr.ticket_jira_key k FROM mr
    WHERE mr.ticket_jira_key IS NOT NULL AND mr.merged_at >= ? ORDER BY mr.merged_at DESC`).all(semaine).map((r) => r.k);
  if (livres.length) out.push({ cle: 'livres', n: livres.length, keys: livres.slice(0, 5) });

  // Le ticket derrière les sessions de la semaine : ceux qui occupent les agents.
  const tickets = db.prepare(`SELECT jira_key k, COUNT(*) n FROM task WHERE jira_key IS NOT NULL AND created_at >= ?
    GROUP BY jira_key ORDER BY n DESC, MAX(created_at) DESC LIMIT 1`).get(semaine);
  if (tickets && tickets.n > 1) out.push({ cle: 'ticket_actif', key: tickets.k, n: tickets.n });
  return out;
}

/* CE QUI ARRIVE : les rendez-vous déjà connus de Mergerie, dans l'ordre. La prochaine
   découverte des merge requests est ajoutée par la route (elle vit dans la couche app). */
function aVenir(maintenant) {
  const out = [];
  for (const r of recurrences.lister()) {
    if (r.next_at && !r.paused) out.push({ type: 'recurrence', at: r.next_at, titre: court(r.label), projets: r.projects.map((p) => p.project).filter(Boolean) });
  }
  for (const p of programmation.lister()) {
    if (Date.parse(p.at) < maintenant) continue;
    const s = db.prepare(`SELECT label, prompt FROM ${p.kind} WHERE uid = ?`).get(p.uid);
    if (s) out.push({ type: p.quoi === 'run' ? 'programmation' : 'relance', at: p.at, titre: court(s.label || s.prompt) });
  }
  // Les pipelines armés sur un horaire : leur prochain créneau.
  for (const p of pipelines.tous()) {
    if (!p.enabled || p.draft) continue;
    const d = declencheurDe(p);
    if (!d || d.type !== 'declencheur.horaire') continue;
    const spec = horaire.parse(d.params.horaire);
    const prochain = spec ? horaire.creneauSuivant(spec, new Date(maintenant)) : null;
    if (prochain) out.push({ type: 'pipeline', at: prochain.toISOString(), titre: court(p.name) });
  }
  /* Les todos à échéance. Une todo est souvent personnelle et l'écran se voit de loin : seul le
     titre d'une todo PARTAGÉE s'affiche, les autres disent leur priorité. */
  const todos = db.prepare(`SELECT title, priority, shared, due_at FROM todo
    WHERE due_at IS NOT NULL AND due_at > ? AND done_at IS NULL AND archived_at IS NULL AND status != 'done'
    ORDER BY due_at LIMIT 6`).all(iso(maintenant));
  for (const t of todos) out.push({ type: 'todo', at: t.due_at, titre: t.shared ? court(t.title) : null, priorite: t.priority || 'normal' });
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(0, 12);
}

function derniersMerges(maintenant) {
  return db.prepare(`SELECT mr_iid, project, title, at FROM feed WHERE type = 'mr_merged' AND at >= ?
    ORDER BY at DESC LIMIT 14`).all(iso(maintenant - 14 * JOUR_MS))
    .map((f) => ({ project: f.project, mr: f.mr_iid ? `!${f.mr_iid}` : null, titre: court(f.title, 70), at: f.at }));
}

let cache = null;
function veille({ maintenant = Date.now(), frais = false } = {}) {
  if (!frais && cache && maintenant - cache.a < CACHE_VEILLE_MS) return cache.valeur;
  nomsDepots = null;
  const valeur = {
    calcule_a: iso(maintenant),
    replay: replay(maintenant),
    depots: depots(maintenant),
    affiche: affiche(maintenant),
    a_venir: aVenir(maintenant),
    merges: derniersMerges(maintenant),
    semaine_heures: semaineHeures(maintenant),
    circuit: circuit(maintenant),
  };
  cache = { a: maintenant, valeur };
  return valeur;
}

module.exports = { direct, veille, evenements, MAINTIEN_MS, FENETRE_EVENEMENTS_MS };
