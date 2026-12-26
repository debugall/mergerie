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
 * LA DEMANDE NE SURVIT PAS À L'ATTENTE. Dès que la session repart (réponse, plan approuvé, relance), elle est
 * effacée (`solder`, appelé par le calcul du statut). Et chez la personne désignée, l'avoir REPRISE sur son poste
 * la solde pour elle : la session d'origine reste en attente chez son auteur, elle n'y peut plus rien.
 *
 * Sessions sur dépôt seulement (codage, exploration) : une session hors dépôt ne quitte pas son poste. */
const db = require('../db');
const identite = require('../core/identite');
const postes = require('../data/postes');
const i18n = require('../core/i18n');

const erreur = (cle, params, status = 400) => Object.assign(new Error(i18n.t(cle, params)), { status });
const NOTE_MAX = 500;

const enAttente = (tache) => ['needs_input', 'planned'].includes(tache.status)
  || !!db.prepare("SELECT 1 FROM task_target WHERE task_id = ? AND status IN ('needs_input', 'planned')").get(tache.id);

/** Les collègues à qui l'on peut demander : les postes du dépôt de données, sans soi. */
function collegues() {
  const moi = identite.nom();
  return postes.postes().items.map((p) => p.name).filter((n) => n && n !== moi);
}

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
  };
}

/** Cette session compte-t-elle dans « ce qui m'attend » sur ce poste ? Sans demande : oui, comme avant. */
function meConcerne(tache) {
  const d = lire(tache);
  if (!d) return true;
  if (d.pour_moi) return !d.reprise;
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
  db.prepare('UPDATE task SET asked_to = ?, asked_by = ?, asked_at = ?, asked_note = ?, updated_at = ? WHERE id = ?')
    .run(qui, identite.nom() || null, at, String(note || '').trim().slice(0, NOTE_MAX) || null, at, tache.id);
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
  db.prepare('UPDATE task SET asked_to = NULL, asked_by = NULL, asked_at = NULL, asked_note = NULL WHERE id = ? AND asked_to IS NOT NULL').run(taskId);
}

module.exports = { lire, meConcerne, collegues, poser, retirer, solder, enAttente };
