'use strict';
/* LE FIL D'UNE SESSION D'ÉQUIPE (`session-equipe.md`).
 *
 * Une session reste pilotée par UNE personne — son auteur, chez qui l'agent tourne. Ce qui devient commun, c'est la
 * discussion autour : chacun lit le prompt, propose, dit « c'est bon pour moi » ; l'auteur ajuste, puis lance.
 * UN MESSAGE N'EST JAMAIS UNE COMMANDE : rien de ce qui s'écrit ici ne part à l'agent sans un geste de l'auteur.
 *
 * QUI A ÉCRIT : celui qui a commité le fichier du message (`data/auteurs.js`). Un message pas encore parti n'a pas
 * d'auteur connu : il est né ici, il est de moi.
 *
 * LES ACCORDS. « D'accord » vaut pour le prompt tel qu'il était : dès que l'auteur change le prompt ou les dépôts,
 * `prompt_changed_at` avance, une ligne « prompt modifié » entre dans le fil, et les accords antérieurs sont dits
 * PÉRIMÉS — ils ne comptent plus. Pas de versions : une date suffit, et l'historique git garde les anciens prompts.
 * L'accord n'empêche jamais de lancer : la carte dit qui manque, l'auteur tranche. */
const db = require('../db');
const { ulid } = require('../core/ulid');
const identite = require('../core/identite');
const i18n = require('../core/i18n');
const postes = require('../data/postes');
const { auteurs } = require('../data/auteurs');

const erreur = (cle, params, status = 400) => Object.assign(new Error(i18n.t(cle, params)), { status });
const CORPS_MAX = 4000;
const MESSAGES_MAX = 200;
const KINDS = ['message', 'accord', 'demande', 'prompt', 'reprise'];
const NOTE_MAX = 500;
/* LES ÉTAPES d'une session, dans l'ordre où elle les traverse. Chaque message porte celle où la session en était
   quand il a été écrit : « que pensez-vous du plan ? » et sa réponse se relisent ensemble, sous « Plan ». */
const ETAPES = ['preparation', 'plan', 'question', 'code', 'review', 'tests', 'mr'];
const lireListe = (j) => { try { const v = JSON.parse(j || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []; } catch { return []; } };

const moi = () => identite.nom() || null;
/** Les collègues connus : les postes du dépôt de données, sans soi. */
function collegues() {
  const m = moi();
  return postes.postes().items.map((p) => p.name).filter((n) => n && n !== m);
}
const tacheParId = (id) => db.prepare('SELECT * FROM task WHERE id = ?').get(Number(id)) || null;
function exiger(id) {
  const tache = tacheParId(id);
  if (!tache) throw erreur('err.session-introuvable', {}, 404);
  if (!['code', 'explore'].includes(tache.kind)) throw erreur('err.fil.genre');
  return tache;
}

/**
 * Où en est une session, vue de CE poste : ce qui l'arrête d'abord (plan à approuver, question), puis ce qui tourne
 * autour de sa merge request (convergence de la review, chaîne de tests), puis la MR elle-même, sinon le codage ;
 * « préparation » tant qu'elle n'a jamais été lancée. Chez un collègue, la chaîne et la convergence ne voyagent
 * pas : son message dira « MR » là où l'auteur lirait « tests » — l'étape est celle que l'on VOIT en écrivant.
 */
function etapeDe(tache) {
  if (!tache) return null;
  const cibles = db.prepare('SELECT repo_id, status, commit_sha, mr_iid FROM task_target WHERE task_id = ?').all(tache.id);
  const un = (s) => tache.status === s || cibles.some((c) => c.status === s);
  // Les critères attendent leur validation avant le plan : la discussion porte sur ce qui sera fait — l'étape « plan ».
  if (un('planned') || tache.status === 'criteria') return 'plan';
  if (un('needs_input')) return 'question';
  const mrs = cibles.filter((c) => c.mr_iid);
  try {
    if (mrs.some((c) => db.prepare("SELECT 1 FROM convergence_run cr JOIN mr m ON m.id = cr.mr_id WHERE m.repo_id = ? AND m.iid = ? AND cr.status = 'running' LIMIT 1").get(c.repo_id, c.mr_iid))) return 'review';
    const chaine = db.prepare('SELECT status FROM verif_chaine WHERE task_id = ?').get(tache.id);
    if (chaine && ['running', 'attention'].includes(chaine.status)) return 'tests';
  } catch { /* base d'avant ces tables : l'étape se lit sans elles */ }
  if (mrs.length || tache.mr_iid) return 'mr';
  if (tache.status === 'new' && !cibles.some((c) => c.commit_sha)) return 'preparation';
  return 'code';
}

/** Les messages bruts de plusieurs sessions, avec leur auteur. `Map<session_uid, message[]>`, du plus ancien au plus récent. */
function messagesDe(uids) {
  const out = new Map();
  const liste = [...new Set(uids.filter(Boolean))];
  if (!liste.length) return out;
  const rows = db.prepare(`SELECT * FROM session_message WHERE session_uid IN (${liste.map(() => '?').join(',')}) ORDER BY created_at, uid`).all(...liste);
  const parQui = auteurs('session_message', rows.map((r) => ({ ...r, id: r.uid })));
  const m = moi();
  for (const r of rows) {
    const author = parQui.get(r.uid) || m;
    if (!out.has(r.session_uid)) out.set(r.session_uid, []);
    out.get(r.session_uid).push({
      uid: r.uid, kind: r.kind, body: r.body || '', cible: r.cible || null, etape: ETAPES.includes(r.etape) ? r.etape : null,
      created_at: r.created_at, author, mine: !author || author === m,
      ia: !!r.ia, question: r.ia ? (r.question || null) : null,
    });
  }
  return out;
}

/* Ce que la carte montre du fil d'une session. `auteurSession` : son auteur (`null` = moi). */
function composer(tache, messages, auteurSession, jobIa = null) {
  const m = moi();
  const proprio = auteurSession || m;
  const participants = lireListe(tache.participants_json);
  const depuis = tache.prompt_changed_at || '';
  // Le dernier accord de chacun fait foi ; antérieur à la dernière modification du prompt, il est périmé.
  const dernier = new Map();
  for (const x of messages) if (x.kind === 'accord' && x.author) dernier.set(x.author, x.created_at);
  const ok = participants.filter((p) => dernier.has(p) && dernier.get(p) >= depuis);
  const perimes = participants.filter((p) => dernier.has(p) && dernier.get(p) < depuis);
  const repris = [...new Set(messages.filter((x) => x.kind === 'reprise' && x.author && x.author !== proprio).map((x) => x.author))];
  /* « L'AVIS DE L'ÉQUIPE EST DEMANDÉ » : a répondu qui a écrit (un message ou un accord) DEPUIS la demande. Chez un
     participant qui ne l'a pas fait, la session est dans « À faire » (`a_repondre`). */
  let avis = null;
  if (tache.avis_at && tache.discussion) {
    const repondu = participants.filter((p) => messages.some((x) => ['message', 'accord'].includes(x.kind) && !x.ia && x.author === p && x.created_at > tache.avis_at));
    avis = {
      at: tache.avis_at, etape: ETAPES.includes(tache.avis_etape) ? tache.avis_etape : null, note: tache.avis_note || '',
      repondu, attendus: participants.filter((p) => !repondu.includes(p)),
      a_repondre: !!m && proprio !== m && participants.includes(m) && !repondu.includes(m),
    };
  }
  return {
    ouvert: !!tache.discussion,
    participants,
    proprietaire: proprio,
    a_moi: !proprio || proprio === m,
    participe: !!m && participants.includes(m),
    d_accord: !!m && ok.includes(m),
    prompt_changed_at: tache.prompt_changed_at || null,
    accords: { ok, perimes, attendus: participants.filter((p) => !ok.includes(p)) },
    repris_par: repris,
    main_a: tache.handed_to || null,
    etape: etapeDe(tache),
    avis,
    ia: etatIa(jobIa, messages),
    total: messages.length,
    messages: messages.slice(-MESSAGES_MAX).map((x) => ({ ...x, perime: x.kind === 'accord' && !!depuis && x.created_at < depuis })),
  };
}

/* L'AVIS DE L'IA demandé d'ICI (`fil-ia.js`) : le dernier job de chaque session. Il n'existe que sur le poste qui a
   demandé — les autres voient arriver le message, pas l'attente. */
function jobsIa(ids) {
  const out = new Map();
  const liste = [...new Set(ids.map(Number).filter(Boolean))];
  if (!liste.length) return out;
  try {
    const rows = db.prepare(`SELECT id, status, message, finished_at, target_id FROM job WHERE kind = 'fil-avis' AND target_kind = 'fil'
      AND target_id IN (${liste.map(() => '?').join(',')}) ORDER BY id`).all(...liste);
    for (const r of rows) out.set(r.target_id, r);
  } catch { /* base sans la table des jobs : pas d'attente à montrer */ }
  return out;
}
/* En cours tant que le job est en file ou tourne ; en erreur si le dernier a échoué et qu'aucun avis n'est arrivé depuis. */
function etatIa(job, messages) {
  if (!job) return { en_cours: false, erreur: null };
  if (['queued', 'running'].includes(job.status)) return { en_cours: true, erreur: null, job_id: job.id };
  const dernier = messages.filter((x) => x.ia && x.mine).map((x) => x.created_at).pop() || '';
  return { en_cours: false, erreur: job.status === 'error' && (job.finished_at || '') > dernier ? (job.message || '') : null, job_id: job.id };
}

/** Le fil de chaque session d'une liste : `Map<id, fil>`. `parQui` : l'auteur de chaque session, déjà lu par l'appelant. */
function deListe(taches, parQui = new Map()) {
  const msgs = messagesDe(taches.map((x) => x.uid));
  const jobs = jobsIa(taches.map((x) => x.id));
  return new Map(taches.map((x) => [x.id, composer(x, msgs.get(x.uid) || [], parQui.get(x.id) || null, jobs.get(x.id) || null)]));
}
const de = (tache) => deListe([tache], auteurs('task', [tache])).get(tache.id);

function inserer(sessionUid, { kind = 'message', body = '', cible = null, at = null, ia = false, question = null } = {}) {
  if (!KINDS.includes(kind)) throw erreur('err.fil.genre-message');
  const quand = at || new Date().toISOString();
  const uid = ulid();
  // L'étape où en est la session À CET INSTANT, sur ce poste : c'est sous elle que le message se relira.
  const etape = etapeDe(db.prepare('SELECT * FROM task WHERE uid = ?').get(String(sessionUid)));
  db.prepare('INSERT INTO session_message (uid, session_uid, kind, body, cible, etape, ia, question, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uid, String(sessionUid), kind, String(body || '').trim().slice(0, CORPS_MAX), cible || null, etape, ia ? 1 : 0, ia && question ? String(question).slice(0, 1000) : null, quand, quand);
  return uid;
}

/* « DEMANDER L'AVIS DE L'ÉQUIPE » : l'auteur, à n'importe quelle étape, avec un mot (« que pensez-vous du plan ? »).
   La demande s'inscrit dans le fil et sur la session ; elle entre dans le « À faire » de chaque participant jusqu'à
   ce qu'il ait écrit. Une nouvelle demande remplace la précédente : tout le monde est de nouveau attendu. */
function demanderAvis(taskId, { note = '' } = {}) {
  const tache = exiger(taskId);
  if (!tache.discussion) throw erreur('err.fil.ferme');
  if (!lireListe(tache.participants_json).length) throw erreur('err.fil.personne');
  const at = new Date().toISOString();
  const mot = String(note || '').trim().slice(0, NOTE_MAX);
  db.prepare('UPDATE task SET avis_at = ?, avis_etape = ?, avis_note = ?, updated_at = ? WHERE id = ?').run(at, etapeDe(tache), mot || null, at, tache.id);
  inserer(tache.uid, { kind: 'demande', body: mot, at });
  return tacheParId(tache.id);
}
/** L'auteur clôt sa demande d'avis : la session sort du « À faire » de ceux qui n'avaient pas répondu. */
function cloreAvis(taskId) {
  const tache = exiger(taskId);
  if (!tache.avis_at) return tache;
  db.prepare('UPDATE task SET avis_at = NULL, avis_etape = NULL, avis_note = NULL, updated_at = ? WHERE id = ?').run(new Date().toISOString(), tache.id);
  return tacheParId(tache.id);
}
/** Les sessions dont l'auteur attend MON avis : pour « ce qui m'attend » (`jobs/attentes.js`). */
function avisPourMoi() {
  const taches = db.prepare("SELECT * FROM task WHERE avis_at IS NOT NULL AND discussion = 1 AND kind IN ('code', 'explore')").all();
  if (!taches.length) return [];
  const fils = deListe(taches, auteurs('task', taches));
  return taches.map((x) => ({ tache: x, fil: fils.get(x.id) })).filter((x) => x.fil.avis && x.fil.avis.a_repondre);
}

/** Ouvre la discussion sur une session (à son auteur de le faire) et fixe ses participants. */
function ouvrir(taskId, { participants } = {}) {
  const tache = exiger(taskId);
  const connus = collegues();
  const voulus = Array.isArray(participants) ? [...new Set(participants.map((p) => String(p || '').trim()))].filter((p) => connus.includes(p)) : connus;
  if (!voulus.length) throw erreur('err.fil.personne');
  db.prepare('UPDATE task SET discussion = 1, participants_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(voulus), new Date().toISOString(), tache.id);
  return tacheParId(tache.id);
}

/** Un message ou un accord, de qui que ce soit dans l'équipe. Un accord n'a de sens que d'un participant. */
function ecrire(taskId, { kind = 'message', body = '' } = {}) {
  const tache = exiger(taskId);
  if (!['message', 'accord'].includes(kind)) throw erreur('err.fil.genre-message');
  const texte = String(body || '').trim();
  if (kind === 'message' && !texte) throw erreur('err.fil.vide');
  if (!tache.discussion && !db.prepare('SELECT 1 FROM session_message WHERE session_uid = ? LIMIT 1').get(tache.uid)) throw erreur('err.fil.ferme');
  if (kind === 'accord' && !lireListe(tache.participants_json).includes(moi())) throw erreur('err.fil.accord-participant');
  return inserer(tache.uid, { kind, body: texte });
}

/* LE PROMPT OU LES DÉPÔTS ONT CHANGÉ sur une session en discussion : la date avance, le fil le dit, et les accords
   donnés avant ne comptent plus. `avant` : la session et sa composition telles qu'elles étaient. */
const composition = (taskId) => db.prepare('SELECT repo_id, branch, base_branch FROM task_target WHERE task_id = ? ORDER BY repo_id, branch').all(taskId)
  .map((c) => `${c.repo_id}|${c.branch || ''}|${c.base_branch || ''}`).join(';');
function noterModification(avant, compositionAvant) {
  if (!avant || !avant.discussion) return false;
  const apres = tacheParId(avant.id);
  if (!apres || (apres.prompt === avant.prompt && composition(avant.id) === compositionAvant)) return false;
  const at = new Date().toISOString();
  db.prepare('UPDATE task SET prompt_changed_at = ? WHERE id = ?').run(at, avant.id);
  inserer(avant.uid, { kind: 'prompt', body: apres.prompt === avant.prompt ? 'depots' : 'prompt' });
  return true;
}

/** Je viens de reprendre cette session sur mon poste : son auteur le lit dans le fil, que je partage ma reprise ou non. */
function noterReprise(origine) {
  if (!origine || !origine.uid || !origine.shared) return null;
  return inserer(origine.uid, { kind: 'reprise' });
}

/* « LAISSER LA MAIN » : après une reprise, l'auteur dit que sa session n'attend plus — elle sort de « ce qui
   m'attend » partout. `a` vide la reprend. Jamais automatique : c'est son travail, il tranche. */
function laisserMain(taskId, a) {
  const tache = exiger(taskId);
  const qui = String(a || '').trim();
  if (qui && !de(tache).repris_par.includes(qui)) throw erreur('err.fil.main', { who: qui });
  db.prepare('UPDATE task SET handed_to = ?, updated_at = ? WHERE id = ?').run(qui || null, new Date().toISOString(), tache.id);
  return tacheParId(tache.id);
}

/** Les réponses qu'une personne a écrites dans le fil d'une session depuis une date : pour « demander à un collègue ». */
function aReponduDepuis(tache, qui, depuis) {
  if (!tache || !tache.uid || !qui) return false;
  return (messagesDe([tache.uid]).get(tache.uid) || [])
    .some((x) => ['message', 'accord'].includes(x.kind) && !x.ia && x.author === qui && x.created_at > (depuis || ''));
}

module.exports = {
  ETAPES, collegues, ouvrir, ecrire, inserer, de, deListe, composition, noterModification, noterReprise, laisserMain, aReponduDepuis,
  etapeDe, demanderAvis, cloreAvis, avisPourMoi, messagesDe,
};
