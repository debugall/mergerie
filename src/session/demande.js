'use strict';
/* « DEMANDER À UN COLLÈGUE » — passer la main à quelqu'un de précis.
 *
 * Une session arrêtée sur une question ou sur un plan à approuver attend QUELQU'UN, et jusque-là ce quelqu'un
 * n'avait pas de nom : partagée, elle attendait chez tout le monde, c'est-à-dire chez personne. L'auteur désigne
 * donc un collègue — un des postes du dépôt de données — avec un mot. La demande est écrite sur la session
 * (`asked_to`, `asked_by`, `asked_at`, `asked_note`) et voyage avec elle :
 *   — chez la personne désignée, la session est en tête de « ce qui m'attend », au nom du demandeur ;
 *   — chez l'auteur, elle attend toujours, et la carte dit à qui c'est demandé ;
 *   — chez les autres collègues, elle ne compte plus : ce n'est pas à eux qu'on l'a demandé.
 * Rien ne naît à côté — ni todo ni notification : c'est l'attente de la session, adressée.
 *
 * ELLE RÉPOND DANS LE FIL (`fil.js`), et l'auteur garde la main : la personne désignée écrit son avis, l'auteur répond
 * lui-même à l'agent dans SA session. Elle ne pouvait d'abord que reprendre la session — impossible avant un premier
 * push, et sur une autre branche. Dès qu'elle a écrit, pour elle c'est répondu (`repondue`).
 *
 * LA DEMANDE NE SURVIT PAS À L'ATTENTE. Dès que la session repart (réponse, plan approuvé, relance), elle est
 * effacée (`solder`, appelé par le calcul du statut). Et chez la personne désignée, l'avoir REPRISE sur son poste
 * la solde pour elle : la session d'origine reste en attente chez son auteur, elle n'y peut plus rien.
 *
 * Sessions sur dépôt seulement (codage, exploration) : une session hors dépôt ne quitte pas son poste. */
const db = require('../db');
const identite = require('../core/identite');
const i18n = require('../core/i18n');
const fil = require('./fil');

const erreur = (cle, params, status = 400) => Object.assign(new Error(i18n.t(cle, params)), { status });
const NOTE_MAX = 500;

const enAttente = (tache) => ['needs_input', 'planned'].includes(tache.status)
  || !!db.prepare("SELECT 1 FROM task_target WHERE task_id = ? AND status IN ('needs_input', 'planned')").get(tache.id);

/** Les collègues à qui l'on peut demander : les postes du dépôt de données, sans soi. */
const collegues = () => fil.collegues();

/**
 * La demande portée par une session, vue de CE poste — ou `null`.
 * `pour_moi` : c'est à moi qu'on demande. `de_moi` : c'est moi qui demande (ou la session n'est jamais partie).
 * `reprise` : je l'ai déjà reprise sur ce poste — pour moi, c'est répondu.
 */
function lire(tache) {
  if (!tache || !tache.asked_to) return null;
  const moi = identite.nom() || '';
  const pourMoi = !!moi && tache.asked_to === moi;
  return {
    a: tache.asked_to, par: tache.asked_by || null, note: tache.asked_note || '', at: tache.asked_at || null,
    pour_moi: pourMoi, de_moi: !tache.asked_by || tache.asked_by === moi,
    reprise: pourMoi && !!tache.uid && !!db.prepare('SELECT 1 FROM task WHERE resumed_from_uid = ? LIMIT 1').get(tache.uid),
    // La personne désignée a écrit dans le fil depuis la demande : pour elle c'est répondu, l'auteur a son avis.
    repondue: fil.aReponduDepuis(tache, tache.asked_to, tache.asked_at),
  };
}

/** Cette session compte-t-elle dans « ce qui m'attend » sur ce poste ? Sans demande : oui, comme avant. */
function meConcerne(tache) {
  // « Laisser la main » (`fil.laisserMain`) : l'auteur a dit que sa session n'attend plus personne.
  if (tache && tache.handed_to) return false;
  const d = lire(tache);
  if (!d) return true;
  if (d.pour_moi) return !d.reprise && !d.repondue;
  return d.de_moi;
}

function exiger(taskId) {
  const tache = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(taskId));
  if (!tache) throw erreur('err.session-introuvable', {}, 404);
  return tache;
}

/** Désigne un collègue. La session doit attendre (question ou plan) et le collègue être un poste de l'équipe. */
function poser(taskId, { a, note = '' } = {}) {
  const tache = exiger(taskId);
  const qui = String(a || '').trim();
  if (!['code', 'explore'].includes(tache.kind)) throw erreur('err.demande.genre');
  if (!enAttente(tache)) throw erreur('err.demande.pas-en-attente');
  if (!collegues().includes(qui)) throw erreur('err.demande.inconnu', { who: qui || '?' });
  const at = new Date().toISOString();
  const mot = String(note || '').trim().slice(0, NOTE_MAX);
  /* La demande ouvre la discussion si elle ne l'était pas, y fait entrer la personne désignée, et s'y inscrit :
     c'est là qu'elle répondra. */
  let participants = [];
  try { participants = JSON.parse(tache.participants_json || '[]'); } catch { participants = []; }
  if (!Array.isArray(participants)) participants = [];
  if (!participants.includes(qui)) participants.push(qui);
  db.prepare('UPDATE task SET asked_to = ?, asked_by = ?, asked_at = ?, asked_note = ?, discussion = 1, participants_json = ?, updated_at = ? WHERE id = ?')
    .run(qui, identite.nom() || null, at, mot || null, JSON.stringify(participants), at, tache.id);
  fil.inserer(tache.uid, { kind: 'demande', body: mot, cible: qui });
  return exiger(tache.id);
}

/** Retire la demande : la session attend de nouveau comme avant. */
function retirer(taskId) {
  const tache = exiger(taskId);
  if (!tache.asked_to) return tache;
  db.prepare('UPDATE task SET asked_to = NULL, asked_by = NULL, asked_at = NULL, asked_note = NULL, updated_at = ? WHERE id = ?')
    .run(new Date().toISOString(), tache.id);
  return exiger(tache.id);
}

/** La session vient de changer de statut : sortie de son attente, la demande n'a plus d'objet. */
function solder(taskId, statut) {
  if (['needs_input', 'planned'].includes(statut)) return;
  db.prepare('UPDATE task SET asked_to = NULL, asked_by = NULL, asked_at = NULL, asked_note = NULL, handed_to = NULL WHERE id = ? AND (asked_to IS NOT NULL OR handed_to IS NOT NULL)').run(taskId);
}

module.exports = { lire, meConcerne, collegues, poser, retirer, solder, enAttente };
