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
const { HORS_ASSISTANT } = require('../data/origine-session');
const db = require('../db');
const { runningJobs, queueCount, queuedJobs } = require('./file');
const recurrences = require('./recurrences');
const programmation = require('./programmation');
const pipelines = require('./pipeline/donnees');
const { declencheurDe } = require('./pipeline/declencheurs');
const horaire = require('../agent/horaire');
const workflow = require('./workflow');
const chaineVerif = require('./chaine-verif');
const { jobEnCoursPour, jobLocalEnCoursPour } = require('./ordonnanceur');
const attentes = require('./attentes');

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
   une à une — session de dépôt ou hors dépôt. Seulement ce qu'il faut pour les dessiner ; rien pour un job qui
   n'est pas une session de codage. Plusieurs dépôts : chaque étape garde sa cible, `suiviDepots` en fait une
   ligne par dépôt. */
const etapeCourte = (e) => ({
  cle: e.cle, etat: e.etat, ...(e.si ? { si: true } : {}), ...(e.n != null ? { n: e.n } : {}),
  ...(e.note != null ? { note: sur10Brut(e.note) } : {}), ...(e.seuil != null ? { seuil: e.seuil } : {}),
});
// Une note de review lue dans la frise : déjà sur 10, arrondie au dixième.
const sur10Brut = (n) => Math.round(n * 10) / 10;
function friseDuJob(j) {
  try {
    if (j.target_kind === 'task') {
      const t = db.prepare('SELECT * FROM task WHERE id = ?').get(j.target_id);
      if (!t || t.kind !== 'code') return null;
      const chaine = t.verify_chain ? chaineVerif.resume(t.id) : null;
      const cibles = db.prepare(`SELECT tt.id, r.project nom, r.project chemin FROM task_target tt JOIN repo r ON r.id = tt.repo_id
        WHERE tt.task_id = ? ORDER BY tt.id`).all(t.id);
      return { wf: workflow.frise(t, { chaine, job: jobEnCoursPour(t.id) }), cibles, commune: !!t.commune };
    }
    if (j.target_kind === 'local') {
      const lt = db.prepare('SELECT * FROM local_task WHERE id = ?').get(j.target_id);
      if (!lt) return null;
      const cibles = db.prepare("SELECT id, COALESCE(dir_label, path, '?') nom, path chemin FROM local_task_dir WHERE task_id = ? ORDER BY id").all(lt.id);
      return { wf: workflow.friseLocale(lt, { job: jobLocalEnCoursPour(lt.id) }), cibles, commune: !!lt.commune };
    }
  } catch { /* une frise illisible : la tuile reste sans déroulé */ }
  return null;
}

/* OÙ EN EST CHAQUE DÉPÔT d'une session à plusieurs dépôts. Les dépôts passent l'un après l'autre (le journal
   ouvre chacun par « ──────── dépôt · branche ») : celui que le journal a ouvert en dernier est EN COURS, ceux
   qui ont encore du travail ATTENDENT leur tour, numérotés dans l'ordre où ils viendront. Une session commune
   (un seul agent pour tous) n'a pas de tour : tant que sa passe commune tourne, tous les dépôts avancent.
   `par_depot_s` (la durée habituelle d'un dépôt) date l'arrivée de chacun ; sans historique, pas d'heure. */
const ACTIF = new Set(['en_cours', 'en_file', 'a_toi', 'echec']);
const SEPARATEUR = '──────── ';
function suiviDepots(wf, cibles, { tourne, commune, journal = [], parDepotS = null, maintenant = Date.now() }) {
  if (!wf || cibles.length < 2) return null;
  // Le dépôt ouvert en dernier par le journal, et quand.
  let courant = null; let debutCourant = null;
  for (const l of journal) {
    if (!l.text.startsWith(SEPARATEUR)) continue;
    const c = cibles.find((x) => l.text.startsWith(`${SEPARATEUR}${x.nom} `) || (x.chemin && l.text.startsWith(`${SEPARATEUR}${x.chemin} `)));
    if (c) { courant = c.id; debutCourant = l.ts; }
  }
  const communeTourne = commune && wf.etapes.some((e) => e.cible == null && e.etat === 'en_cours');
  const depots = cibles.map((c) => {
    const etapes = wf.etapes.filter((e) => e.cible === c.id);
    const utiles = etapes.filter((e) => !e.si);
    let etat;
    if (utiles.some((e) => e.etat === 'echec')) etat = 'echec';
    else if (utiles.some((e) => e.etat === 'a_toi')) etat = 'a_toi';
    else if (utiles.length && utiles.every((e) => e.etat === 'saute')) etat = 'saute';
    else if (utiles.every((e) => e.etat === 'fait' || e.etat === 'saute')) etat = 'fait';
    else if (!tourne) etat = utiles.some((e) => ACTIF.has(e.etat)) ? 'en_cours' : 'a_venir';
    else if (commune) etat = communeTourne || utiles.some((e) => e.etat === 'en_cours') ? 'en_cours' : 'attente';
    else if (courant != null) etat = c.id === courant ? 'en_cours' : 'attente';
    else etat = utiles.some((e) => e.etat === 'en_cours') ? 'en_cours' : 'attente';
    return { cible: c.id, projet: c.nom, etat, etapes: etapes.map(etapeCourte) };
  });
  // Sans dépôt ouvert par le journal (une boucle de convergence), le premier qui a une étape en cours.
  const ici = depots.findIndex((d) => d.etat === 'en_cours');
  // Le tour de chacun : ceux qui suivent le dépôt en cours, puis ceux d'avant, dans l'ordre de la session.
  const ordre = ici < 0 ? depots : [...depots.slice(ici + 1), ...depots.slice(0, ici)];
  const debut = debutCourant ? Date.parse(debutCourant) : null;
  // Le dépôt en cours finit à son début + la durée habituelle — maintenant s'il l'a déjà dépassée.
  const finCourant = parDepotS && debut != null ? Math.max(maintenant, debut + parDepotS * 1000) : null;
  let rang = 0;
  for (const d of ordre) {
    if (d.etat !== 'attente') continue;
    rang += 1;
    d.rang = rang;
    if (finCourant != null) d.prevu_at = iso(finCourant + (rang - 1) * parDepotS * 1000);
  }
  const ouvert = depots[ici];
  if (ouvert && debutCourant) ouvert.depuis = debutCourant;
  return {
    depots,
    // Les étapes de l'ensemble : la passe commune, la chaîne de vérification, « validée ».
    communes: wf.etapes.filter((e) => e.cible == null).map(etapeCourte),
    // Combien de dépôts ce job aura traités : ceux déjà ouverts par le journal, plus ceux qui attendent.
    a_traiter: new Set(journal.filter((l) => l.text.startsWith(SEPARATEUR)).map((l) => l.text)).size + rang,
  };
}

/* LA DURÉE HABITUELLE D'UN DÉPÔT : les sessions passées du même genre, chacune divisée par le nombre de dépôts que
   son journal a ouverts — une session de quatre dépôts ne se compare pas à une session d'un seul. */
function habituelParDepot(kind) {
  const lignes = db.prepare(`SELECT j.started_at, j.finished_at,
      (SELECT COUNT(*) FROM job_log l WHERE l.job_id = j.id AND l.text LIKE '${SEPARATEUR}%') n
    FROM job j WHERE j.kind = ? AND j.finished_at IS NOT NULL AND j.started_at IS NOT NULL
    AND j.status NOT IN ('error', 'stopped', 'interrupted') ORDER BY j.finished_at DESC LIMIT 30`).all(kind);
  return mediane(lignes.map((l) => {
    const d = (Date.parse(l.finished_at) - Date.parse(l.started_at)) / Math.max(1, l.n);
    return { started_at: l.started_at, finished_at: new Date(Date.parse(l.started_at) + d).toISOString() };
  }));
}

/* LA BOUCLE DE CONVERGENCE qu'un agent fait tourner (ou vient de finir) : la note visée, les passes permises et
   faites, l'étape en cours et la note de chaque review — de quoi dessiner l'anneau de la tuile. Plusieurs dépôts :
   la boucle du dépôt en cours (`cible`) d'abord, puis celle qui tourne, puis la dernière ; `projet` dit le sien. */
function convergenceDuJob(j, cible = null) {
  let mrs = [];
  let depuis = '';
  if (j.target_kind === 'mr' && j.kind === 'converge') mrs = [{ id: j.target_id, cible: null, project: null }];
  else if (j.target_kind === 'task') {
    const t = db.prepare('SELECT created_at FROM task WHERE id = ?').get(j.target_id);
    depuis = (t && t.created_at) || '';
    mrs = db.prepare(`SELECT mr.id, tt.id cible, r.project FROM task_target tt JOIN repo r ON r.id = tt.repo_id
      JOIN mr ON mr.repo_id = tt.repo_id AND mr.iid = tt.mr_iid WHERE tt.task_id = ?`).all(j.target_id);
  }
  if (!mrs.length) return null;
  const debut = j.started_at && j.started_at > depuis ? j.started_at : depuis;
  const prefere = (mrs.find((m) => m.cible != null && m.cible === cible) || {}).id || 0;
  const run = db.prepare(`SELECT * FROM convergence_run WHERE mr_id IN (${mrs.map(() => '?').join(',')}) AND started_at >= ?
    ORDER BY (mr_id = ?) DESC, (status = 'running') DESC, id DESC LIMIT 1`).get(...mrs.map((m) => m.id), debut || '', prefere);
  if (!run) return null;
  const notes = lireJson(run.notes_json, null) || (run.start_note == null ? [] : [run.start_note]);
  return {
    seuil: run.threshold, max: run.max_passes, passes: run.passes_done || 0, phase: run.phase || null,
    statut: run.status, notes: notes.map((n) => (n == null ? null : Math.round(n * 10) / 10)),
    meilleure: run.best_note == null ? null : Math.round(run.best_note * 10) / 10,
    ...(mrs.length > 1 ? { projet: (mrs.find((m) => m.id === run.mr_id) || {}).project || null } : {}),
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
  const parDepot = new Map();
  const parDepotJob = (kind) => { if (!parDepot.has(kind)) parDepot.set(kind, habituelParDepot(kind)); return parDepot.get(kind); };
  const separateurs = db.prepare(`SELECT ts, text FROM job_log WHERE job_id = ? AND text LIKE '${SEPARATEUR}%' ORDER BY id`);
  const agents = [...enCours, ...finis].filter((j) => !vus.has(j.id) && vus.add(j.id)).slice(0, 6).map((j) => {
    const tourne = !j.finished_at;
    const f = friseDuJob(j);
    const parDepotS = f && f.cibles.length > 1 ? parDepotJob(j.kind) : null;
    const suivi = f ? suiviDepots(f.wf, f.cibles, { tourne, commune: f.commune, journal: separateurs.all(j.id), parDepotS, maintenant }) : null;
    const ouvert = suivi && suivi.depots.find((d) => d.etat === 'en_cours');
    return {
      job_id: j.id, kind: j.kind, statut: tourne ? 'running' : j.status,
      // Son bureau dans l'open space (même clé que `bureaux()`), quand ce job fait tourner une session : les deux se
      // désignent l'un l'autre au survol.
      bureau: PREFIXE_BUREAU[j.target_kind] && j.target_id ? `${PREFIXE_BUREAU[j.target_kind]}${j.target_id}` : null,
      started_at: j.started_at, finished_at: j.finished_at || null,
      total: j.total || 0, fait: j.done_count || 0,
      // Plusieurs dépôts : la durée habituelle d'UN dépôt, fois ceux que ce job traite.
      habituel_s: parDepotS && suivi && suivi.a_traiter ? parDepotS * suivi.a_traiter : habituelJob(j.kind),
      ...objetDuJob(j),
      lignes: lignes.all(j.id, LIGNES_JOURNAL).reverse().map((l) => court(l.text, 160)).filter(Boolean),
      deroule: f ? f.wf.etapes.map(etapeCourte) : null,
      depots: suivi ? suivi.depots : null,
      communes: suivi ? suivi.communes : null,
      par_depot_s: parDepotS,
      convergence: convergenceDuJob(j, ouvert ? ouvert.cible : null),
    };
  });

  /* En cours : pas celles dont le job est fini. Une ligne restée « en file » alors que son job a été arrêté (annulée,
     chaîne retirée, base d'avant ce garde-fou) ne tourne pas : le direct ne la montre pas tourner. */
  const verifs = db.prepare(`SELECT id, verifier_name, status, verdict, targets_json, started_at, finished_at FROM verification v
    WHERE (status IN ('queued', 'running') AND NOT EXISTS (SELECT 1 FROM job j WHERE j.target_kind = 'verification'
      AND j.target_id = v.id AND j.status NOT IN ('queued', 'running'))) OR finished_at >= ? ORDER BY id DESC LIMIT 8`).all(ilYa(MAINTIEN_MS))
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
      session: sessionDeLaMr(m.project, m.mr),
      notes: lignes.filter((l) => l.note_value != null).slice(-8).map((l) => sur10(l.note_value)),
      ouverte_at: (lignes[0] && lignes[0].gitlab_created_at) || null,
    };
  });
  return {
    now: iso(maintenant),
    vivant,
    en_direct: Object.values(vivant).some(Boolean),
    file: queueCount(),
    // Ce qui attend son tour dans la file : « Ce qui arrive » le montre, dans l'ordre où ça partira.
    en_file: queuedJobs().slice(0, 4).map((j) => ({ job_id: j.id, kind: j.kind, ...objetDuJob(j) })),
    agents,
    verifs,
    mrs: listeMrs.map(({ session, ...m }) => ({ ...m, agent: !!session })),
    pouls: pouls(maintenant),
    a_traiter: aTraiter(),
    /* CE QUI T'ATTEND : la liste de `attentes.js` (la même que Supervision, la pastille de Dev IA et le brief), les
       plus urgentes et le total. Ni titre ni détail : un libellé de session est du texte libre, l'écran se voit de loin. */
    attentes: attentesDuLive(),
    open_space: bureaux(maintenant, listeMrs),
    activite: activite.slice(0, 14),
    maintien_ms: MAINTIEN_MS,
  };
}

/* L'OPEN SPACE DES AGENTS : la moitié basse de la zone des merge requests. Un bureau par session d'agent, dans un dépôt
   ou hors dépôt — et rien d'autre : la merge request d'un collègue a sa carte (la moitié haute, quand elle bouge), pas
   de bureau. Lu avec le direct (toutes les 4 s). Ce que fait le personnage EST un état :
   — de sa session : il écrit (`code`), lève la main parce qu'il attend une réponse ou la validation de son plan
     (`question`), boit un café pendant que son travail attend (`pause`), fête un merge (`merge`), a une lampe rouge
     (`erreur`) ; une session finie laisse une chaise vide (`parti`) ;
   — de SA merge request quand elle bouge (même dépôt, même numéro, d'après les cibles `task_target`) : elle vient
     d'être ouverte (`ouverte`), est relue (`relit`), a sa note (`note`), est mergée (`merge`) ou fermée (`fermee`) —
     sauf s'il écrit encore. Sa carte, en haut, porte alors la marque d'un agent (`agent` sur la MR).
   Une exploration (`task.kind = 'explore'`) ne modifie rien : elle explore (`explore`) puis a répondu (`repondu`) ; une
   question libre (table `question`, ni dépôt ni dossier) réfléchit (`reflechit`) puis a répondu. `saveur` dit laquelle :
   `code`, `explore`, `local` (hors dépôt) ou `ask` (question libre).
   Une session hors dépôt est nommée par ses DOSSIERS (`dossiers`) : le nom de chacun (`dir_label`, sinon le dernier
   segment du chemin) — jamais le chemin entier, qui porte souvent le nom de la personne (`/Users/…`), ni le libellé
   de la session, texte libre.
   Ce qui bouge (session qui écrit, sa MR qui bouge) passe d'abord, puis ce qui attend quelqu'un. Aucun texte de
   consigne, aucun nom de personne. Les sessions en cours ou qui attendent restent quel que soit leur âge ; les autres,
   vingt-quatre heures — sauf celle dont la MR bouge, montrée quel que soit son âge. */
const BUREAUX_MAX = 6;
const PREFIXE_BUREAU = { task: 't', local: 'l', ask: 'q' };   // la clé d'un bureau, d'après la cible de son job   // au-delà, des personnages trop petits pour être lus de loin : le résumé compte tout
const ORDRE_BUREAU = { code: 0, explore: 0, reflechit: 0, relit: 0, ouverte: 0, note: 0, question: 1, erreur: 2, merge: 3, fermee: 4, pause: 4, repondu: 5, parti: 6 };
const ETAT_DE_L_ETAPE = { opened: 'ouverte', reviewing: 'relit', reviewed: 'note', merged: 'merge', closed: 'fermee' };
const LIT_SEULEMENT = { explore: 'explore', ask: 'reflechit' };   // ce qui répond sans rien modifier
function etatBureau(t) {
  if (t.status === 'running') return LIT_SEULEMENT[t.saveur] || 'code';
  if (t.status === 'needs_input' || t.status === 'planned' || t.status === 'criteria') return 'question';
  if (t.status === 'error') return 'erreur';
  if (LIT_SEULEMENT[t.saveur]) return t.status === 'done' ? 'repondu' : 'parti';
  if (t.mr_merged === 1) return 'merge';
  if (t.status === 'pushed' || t.status === 'committed') return 'pause';
  return 'parti';
}
// Mergée : la merge request d'une de ses cibles (`task_target`) ou, pour les plus anciennes, celle de la session.
const SQL_SESSION = `SELECT task.id, task.status, COALESCE(task.kind, 'code') saveur, MAX(COALESCE(task.mr_merged, 0),
    COALESCE((SELECT MAX(tt.mr_merged) FROM task_target tt WHERE tt.task_id = task.id), 0)) mr_merged, task.updated_at, repo.project FROM task
  JOIN repo ON repo.id = task.repo_id`;
// La session d'agent qui a ouvert une merge request : une de ses cibles, ou la session elle-même pour les plus anciennes.
function sessionDeLaMr(project, mr) {
  const iid = Number(String(mr).replace('!', ''));
  if (!project || !iid) return null;
  const t = db.prepare(`SELECT task.id FROM task JOIN repo ON repo.id = task.repo_id
    WHERE COALESCE(task.hidden, 0) = 0 AND ((repo.project = ? AND task.mr_iid = ?) OR task.id IN (SELECT tt.task_id FROM task_target tt
      JOIN repo r ON r.id = tt.repo_id WHERE r.project = ? AND tt.mr_iid = ?)) ORDER BY task.id DESC LIMIT 1`).get(project, iid, project, iid);
  return t ? t.id : null;
}
function bureaux(maintenant, mrs = []) {
  const jour = iso(maintenant - JOUR_MS);
  const attente = "status IN ('running', 'needs_input', 'planned', 'criteria')";
  const depot = db.prepare(`${SQL_SESSION} WHERE COALESCE(task.hidden, 0) = 0 AND (task.${attente} OR task.updated_at >= ?)
    ORDER BY task.updated_at DESC LIMIT 40`).all(jour);
  const hors = db.prepare(`SELECT id, status, 'local' saveur, NULL mr_merged, updated_at, NULL project FROM local_task
    WHERE COALESCE(hidden, 0) = 0 AND ${HORS_ASSISTANT()} AND (${attente} OR updated_at >= ?) ORDER BY updated_at DESC LIMIT 40`).all(jour);
  const questions = db.prepare(`SELECT id, status, 'ask' saveur, NULL mr_merged, updated_at, NULL project FROM question
    WHERE COALESCE(hidden, 0) = 0 AND (${attente} OR updated_at >= ?) ORDER BY updated_at DESC LIMIT 40`).all(jour);
  const session = (t, cle) => ({ cle, saveur: t.saveur, etat: etatBureau(t), projet: t.project, depuis: t.updated_at || null, mr: null, bouge: t.status === 'running' });
  const dossiersDe = db.prepare('SELECT dir_label, path FROM local_task_dir WHERE task_id = ? ORDER BY id');
  const nomDossier = (d) => String(d.dir_label || String(d.path || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '').trim();
  const horsDepot = (t) => ({ ...session(t, `l${t.id}`), dossiers: dossiersDe.all(t.id).map(nomDossier).filter(Boolean) });
  const parCle = new Map([...depot.map((t) => session(t, `t${t.id}`)), ...hors.map(horsDepot), ...questions.map((q) => session(q, `q${q.id}`))].map((b) => [b.cle, b]));
  const uneSession = db.prepare(`${SQL_SESSION} WHERE task.id = ?`);
  for (const m of mrs) {
    const etat = ETAT_DE_L_ETAPE[m.etape];
    if (!etat || !m.session) continue;   // la MR d'un collègue : sa carte seulement
    const cle = `t${m.session}`;
    const b = parCle.get(cle) || session(uneSession.get(m.session), cle);
    const mr = { numero: m.mr, titre: m.titre, note: m.note ?? null, notes: m.notes || [], etape: m.etape, at: m.at || null };
    // Une session qui écrit encore garde son geste : sa MR se lit dans sa bulle.
    parCle.set(cle, { ...b, etat: b.etat === 'code' ? 'code' : etat, mr, bouge: true, depuis: m.at || b.depuis });
  }
  const tous = [...parCle.values()];
  tous.sort((a, b) => (b.bouge - a.bouge) || ORDRE_BUREAU[a.etat] - ORDRE_BUREAU[b.etat] || String(b.depuis).localeCompare(String(a.depuis)));
  const etats = {};
  tous.forEach((t) => { etats[t.etat] = (etats[t.etat] || 0) + 1; });
  return { total: tous.length, etats, bureaux: tous.slice(0, BUREAUX_MAX) };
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
const LIVE_ATTENTES = 3;
function attentesDuLive() {
  const { total, items } = attentes.extrait(LIVE_ATTENTES);
  return { total, items: items.map(({ genre, source, id, depuis }) => ({ genre, source, id, depuis })) };
}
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
    parNom.set(r.project, { project: r.project, mrs_ouvertes: 0, banc_mrs: [], conflits: 0, merges: 0, reviews: 0, sessions: 0, notes: [], dernier_at: null, sante: null, dernier_merge: null });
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
  /* LE BANC DE L'AQUARIUM, une MR ouverte par petit poisson : sa note (dernière review, 0 à 1 ; `null` sans review),
     depuis quand elle est ouverte, son conflit, son brouillon. La plus mauvaise note d'abord, les non notées ensuite —
     six au plus, comme le banc. Le front en tire la couleur, la MR qui traîne et celle qui est prête. */
  for (const r of db.prepare(`SELECT repo.project, mr.has_conflicts, mr.is_draft, COALESCE(mr.gitlab_created_at, mr.updated_at) depuis,
      (SELECT rv.note_value FROM review_version rv WHERE rv.mr_id = mr.id ORDER BY rv.created_at DESC LIMIT 1) note
    FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.status IN ('to_review', 'reviewed') AND mr.merged_at IS NULL AND mr.closed_at IS NULL`).all()) {
    const d = parNom.get(r.project);
    if (d) d.banc_mrs.push({ note: r.note == null ? null : r.note, depuis: r.depuis || null, conflit: r.has_conflicts === 1, brouillon: !!r.is_draft });
  }
  for (const d of parNom.values()) {
    d.banc_mrs = d.banc_mrs.sort((a, b) => (a.note == null) - (b.note == null) || a.note - b.note).slice(0, 6);
  }
  // Les MR ouvertes en conflit : le requin qui rôde autour du poisson de l'aquarium.
  for (const r of db.prepare(`SELECT repo.project, COUNT(*) n FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.has_conflicts = 1 AND mr.merged_at IS NULL AND mr.closed_at IS NULL AND mr.status IN ('to_review', 'reviewed') GROUP BY repo.project`).all()) {
    const d = parNom.get(r.project); if (d) d.conflits = r.n;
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
  })).sort((a, b) => b.activite - a.activite || a.project.localeCompare(b.project));   // TOUS : l'aquarium en montre onze, au choix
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
  for (const p of (require('./pipeline/actif').actif() ? pipelines.tous() : [])) {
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

module.exports = { direct, veille, evenements, suiviDepots, MAINTIEN_MS, FENETRE_EVENEMENTS_MS };
