'use strict';
/* CE QUI M'ATTEND — une seule liste, quatre affichages.

   Supervision l'affiche en entier (colonne « À toi »), la pastille orange de Dev IA la compte, le brief en montre les
   plus urgentes avec un lien vers Supervision, le Live en fait une file. Avant, chacun calculait la sienne : une
   question comptait dans la pastille et manquait au brief, une session hors dépôt en erreur était dans Supervision et
   nulle part ailleurs. Une nouvelle sorte d'attente s'ajoute ICI (et son rendu), pas dans quatre écrans.

   Un item : `{ genre, source, id, titre, depuis, urgence, lien, detail }`.
   — `genre` : question (une session s'est arrêtée sur une question), plan (son plan attend ton approbation), chaine
     (sa chaîne de validation est arrêtée), erreur (une session en erreur que rien ne fait tourner), pipeline (un
     lancement de pipeline arrêté sur toi), avis (l'auteur d'une session d'équipe demande mon avis — `session/fil.js`) ;
   — `source` : code, local (hors dépôt), explore, ask (question libre), pipeline ;
   — `urgence` : 3 pour ce qui bloque sur une réponse (question, plan, pipeline), 2 une chaîne arrêtée, 1 une erreur ;
   — `lien` : l'adresse de l'objet (`#/sessions/<saveur>/<id>`), null pour un lancement de pipeline (il s'ouvre
     depuis Supervision).

   LES RÈGLES. Une question ou un plan attend QUEL QUE SOIT SON ÂGE : la session ne repartira pas seule. Une erreur ou
   une chaîne arrêtée n'attend que FENETRE_JOURS sans mouvement — au-delà, c'est de l'histoire. Ce qu'un job fait
   tourner (une relance, un diagnostic) n'attend pas : il avance. Lecture seule, aucun appel sortant, assez légère pour
   la pastille relue avec l'état de l'application. */
const { HORS_ASSISTANT } = require('../data/origine-session');
const db = require('../db');
const { jobEnCoursPour, jobLocalEnCoursPour } = require('./ordonnanceur');
const demande = require('../session/demande');
const fil = require('../session/fil');

const FENETRE_JOURS = 3;
const URGENCE = { avis: 4, question: 3, plan: 3, criteres: 3, pipeline: 3, chaine: 2, erreur: 1 };
const court = (v, n = 120) => String(v || '').split('\n')[0].trim().slice(0, n);

/* La règle d'une session sur dépôt (code) — partagée avec Supervision, qui range ses lignes par elle. */
function genreTache(t, { job = null, chaine = null, cibleQuestion = false } = {}) {
  if (t.status === 'needs_input') return 'question';
  if (t.status === 'planned') return 'plan';
  // « Critères d'abord » : la liste relevée attend sa validation — rien ne se planifie ni ne se code avant.
  if (t.status === 'criteria') return 'criteres';
  if (job) return null;
  if (cibleQuestion) return 'question';   // une cible arrêtée sur une question, le job fini
  if (t.status === 'error') return 'erreur';
  if (chaine === 'attention') return 'chaine';
  return null;
}
/* La règle d'une session hors dépôt : un dossier en erreur la rend « à toi », même si un autre attend son plan. */
function genreLocale(lt, { job = null, jobVal = null, chaine = null, dossierEnErreur = false } = {}) {
  if (lt.status === 'needs_input') return 'question';
  if (lt.status === 'planned') return 'plan';
  if (job) return null;
  if (lt.status === 'error' || dossierEnErreur) return 'erreur';
  if (chaine === 'attention' && !jobVal) return 'chaine';
  return null;
}

/* « DEMANDÉ À UN COLLÈGUE » (`session/demande.js`). Une session adressée à quelqu'un n'attend plus chez tout le
   monde : elle compte chez la personne désignée (en tête, au nom du demandeur) et chez son auteur, pas chez les
   autres. `avecDemande` pose sur l'item ce que l'écran en dit ; l'urgence 4 passe devant une question ordinaire. */
function avecDemande(it, tache) {
  const d = demande.lire(tache);
  if (!d) return it;
  return { ...it, urgence: d.pour_moi ? 4 : it.urgence, demande: { a: d.a, par: d.par, note: d.note, pour_moi: d.pour_moi } };
}

const item = (genre, source, id, titre, depuis, detail = '') => ({
  genre, source, id, titre: court(titre), depuis: depuis || null, urgence: URGENCE[genre] || 0, detail: court(detail, 300),
  lien: source === 'pipeline' ? null : `#/sessions/${source}/${id}`,
});

function sessionsSurDepot(depuis) {
  const lignes = db.prepare(`SELECT t.id, t.uid, t.status, t.label, t.prompt, t.last_error, t.updated_at, t.asked_to, t.asked_by, t.asked_at, t.asked_note, t.handed_to,
      CASE WHEN t.verify_chain IS NOT NULL THEN (SELECT v.status FROM verif_chaine v WHERE v.task_id = t.id LIMIT 1) END chaine,
      EXISTS (SELECT 1 FROM task_target tt WHERE tt.task_id = t.id AND tt.status = 'needs_input') cible_question
    FROM task t WHERE t.kind = 'code' AND t.local_task_id IS NULL
      /* Les candidats par des index (statut, cible, date) — un OR sur toute la table la parcourait à chaque
         relecture de la pastille ; le tri fin se fait en JS, par les mêmes règles que Supervision. */
      AND t.id IN (SELECT id FROM task WHERE status IN ('needs_input', 'planned', 'criteria')
        UNION SELECT task_id FROM task_target WHERE status = 'needs_input'
        UNION SELECT id FROM task WHERE updated_at >= ?)
      AND (t.status IN ('needs_input', 'planned', 'criteria')
        OR EXISTS (SELECT 1 FROM task_target tt WHERE tt.task_id = t.id AND tt.status = 'needs_input')
        OR (t.updated_at >= ? AND (t.status = 'error' OR (t.verify_chain IS NOT NULL
          AND EXISTS (SELECT 1 FROM verif_chaine v WHERE v.task_id = t.id AND v.status = 'attention')))))`).all(depuis, depuis);
  const out = [];
  for (const t of lignes) {
    const g = genreTache(t, { job: jobEnCoursPour(t.id), chaine: t.chaine, cibleQuestion: !!t.cible_question });
    if (g && demande.meConcerne(t)) out.push(avecDemande(item(g, 'code', t.id, t.label || t.prompt, t.updated_at, g === 'erreur' ? t.last_error : ''), t));
  }
  return out;
}

function sessionsHorsDepot(depuis) {
  const lignes = db.prepare(`SELECT lt.id, lt.status, lt.label, lt.prompt, lt.last_error, lt.updated_at,
      EXISTS (SELECT 1 FROM local_task_dir d WHERE d.task_id = lt.id AND d.status = 'error') dossier_erreur,
      (SELECT v.id FROM task v WHERE v.local_task_id = lt.id ORDER BY v.id DESC LIMIT 1) val,
      CASE WHEN lt.verify_chain IS NOT NULL THEN (SELECT c.status FROM task v JOIN verif_chaine c ON c.task_id = v.id WHERE v.local_task_id = lt.id ORDER BY v.id DESC LIMIT 1) END chaine
    FROM local_task lt WHERE lt.id IN (SELECT id FROM local_task WHERE status IN ('needs_input', 'planned')
        UNION SELECT id FROM local_task WHERE updated_at >= ?)
      AND ${HORS_ASSISTANT('lt')}
      AND (lt.status IN ('needs_input', 'planned')
      OR (lt.updated_at >= ? AND (lt.status = 'error'
        OR EXISTS (SELECT 1 FROM local_task_dir d WHERE d.task_id = lt.id AND d.status = 'error')
        OR (lt.verify_chain IS NOT NULL AND EXISTS (SELECT 1 FROM task v JOIN verif_chaine c ON c.task_id = v.id
          WHERE v.local_task_id = lt.id AND c.status = 'attention')))))`).all(depuis, depuis);
  const out = [];
  for (const lt of lignes) {
    const g = genreLocale(lt, {
      job: jobLocalEnCoursPour(lt.id), jobVal: lt.val ? jobEnCoursPour(lt.val) : null, chaine: lt.chaine, dossierEnErreur: !!lt.dossier_erreur,
    });
    if (g) out.push(item(g, 'local', lt.id, lt.label || lt.prompt, lt.updated_at, g === 'erreur' ? lt.last_error : ''));
  }
  return out;
}

/* Les explorations et les questions libres : elles ne modifient rien, seule une question ou un plan les arrête. */
function lecturesSeules() {
  const explorations = db.prepare(`SELECT id, uid, status, label, prompt, updated_at, asked_to, asked_by, asked_at, asked_note, handed_to FROM task WHERE kind = 'explore'
    AND status IN ('needs_input', 'planned')`).all().filter((t) => demande.meConcerne(t))
    .map((t) => avecDemande(item(t.status === 'planned' ? 'plan' : 'question', 'explore', t.id, t.label || t.prompt, t.updated_at), t));
  let questions = [];
  try {
    questions = db.prepare("SELECT id, prompt, updated_at FROM question WHERE status = 'needs_input'").all()
      .map((q) => item('question', 'ask', q.id, q.prompt, q.updated_at));
  } catch { /* base d'avant les questions libres */ }
  return [...explorations, ...questions];
}

/* « L'AVIS DE L'ÉQUIPE EST DEMANDÉ » (`fil.demanderAvis`) : la session d'un collègue où je suis participant et où je
   n'ai pas encore écrit depuis sa demande — QUEL QUE SOIT son état (elle peut tourner, être mergée). L'item dit qui
   demande, sur quelle étape, avec quel mot. Il passe devant ce que la session aurait montré autrement (sa question,
   son plan) : c'est à moi qu'on parle. */
function avisDemandes() {
  return fil.avisPourMoi().map(({ tache, fil: f }) => ({
    ...item('avis', tache.kind === 'explore' ? 'explore' : 'code', tache.id, tache.label || tache.prompt, f.avis.at, f.avis.note),
    avis: { par: f.proprietaire, etape: f.avis.etape, note: f.avis.note },
  }));
}

/* Les lancements de pipeline arrêtés sur quelqu'un : un item par point d'arrêt, comme Supervision les montre. */
function pipelines() {
  // eslint-disable-next-line global-require
  if (!require('./pipeline/actif').actif()) return [];   // coupés par la politique : l'écran n'existe pas
  /* Le calcul d'un lancement (`vue`) relit ses nœuds : on ne le paie que s'il y a un lancement ouvert — le cas
     courant, aucun, coûte une requête sur un index. */
  try {
    if (!db.prepare('SELECT 1 FROM pipeline_run WHERE parent_run_id IS NULL AND finished_at IS NULL AND stopped_at IS NULL LIMIT 1').get()) return [];
  } catch { return []; }
  let runs = [];
  // eslint-disable-next-line global-require
  try { runs = require('./pipeline/actions').lister({ etat: 'a_toi', limite: 200 }).runs; } catch { return []; }
  return runs.flatMap((r) => (r.a_toi || []).map((a, i) => ({
    ...item('pipeline', 'pipeline', r.id, `${r.pipeline_name}${a.nom ? ` · ${a.nom}` : ''}`, r.started_at, a.raison),
    point: i,
  })));
}

/** Toute la liste, la plus urgente d'abord, puis celle qui attend depuis le plus longtemps. */
function lister({ maintenant = new Date() } = {}) {
  const depuis = new Date(maintenant.getTime() - FENETRE_JOURS * 86400000).toISOString();
  const avis = avisDemandes();
  // Une session dont on me demande l'avis ne compte qu'UNE fois, à ce titre.
  const dejaLa = new Set(avis.map((x) => `${x.source}:${x.id}`));
  const items = [...avis, ...[...sessionsSurDepot(depuis), ...lecturesSeules()].filter((x) => !dejaLa.has(`${x.source}:${x.id}`)),
    ...sessionsHorsDepot(depuis), ...pipelines()];
  items.sort((a, b) => (b.urgence - a.urgence) || String(a.depuis || '').localeCompare(String(b.depuis || '')));
  return { total: items.length, items };
}
const compter = (opts) => lister(opts).total;
/** Les `n` plus urgentes et le total : le brief et le Live. */
function extrait(n = 5, opts) {
  const { total, items } = lister(opts);
  return { total, items: items.slice(0, n) };
}

module.exports = { lister, compter, extrait, lecturesSeules, avisDemandes, genreTache, genreLocale, FENETRE_JOURS, URGENCE };
