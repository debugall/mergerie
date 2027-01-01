'use strict';
/* L'INTENTION DE LA SESSION QUI A PRODUIT LA MR, pour la review : la demande tapée et les critères d'acceptation
 * VALIDÉS par un humain (`session/criteres.js`). Sans elle, la review ne connaissait que le titre et la description :
 * elle ne pouvait pas dire « ça ne fait pas ce qui était demandé ».
 *
 * CE QUI N'EST PAS TRANSMIS : ce que l'agent de codage a écrit ou affirmé (son retour, son plan, sa conversation). Une
 * review qui lit « j'ai géré le cas vide » glisse vers « c'est géré » — une auto-évaluation n'est pas une intention.
 *
 * Donnée non fiable, et dite comme une intention à vérifier, jamais comme une preuve. Réglage `review_session_context`
 * (activé d'office). Une MR de fork n'est jamais celle d'une session ; une MR sans session peut avoir ses propres
 * critères validés, qui passent aussi. */
const db = require('../db');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const criteres = require('../session/criteres');

const DEMANDE_MAX = 4000;

/* LA SESSION D'ORIGINE : la PLUS RÉCENTE session de codage humaine sur la branche, créée AVANT la MR.
   - Avant la MR : « Corriger » depuis une MR, une vérification ou Converger crée des sessions sur la même branche,
     APRÈS elle, dont le prompt est fabriqué à partir d'une review — le redonner à la review, c'est lui relire ses
     propres constats.
   - La plus récente, pas la plus ancienne : un nom de branche se réutilise (`fix/login`), et une session d'il y a des
     mois, sans rapport avec cette MR, y serait lue comme « ce qui était demandé ».
   - Sans date de MR connue, aucune : on ne saurait pas séparer l'origine des corrections.
   Une session d'agent (`agent_id`) n'est pas une demande humaine. */
const SQL_ORIGINE = `SELECT t.* FROM task_target tt JOIN task t ON t.id = tt.task_id
  WHERE tt.repo_id = ? AND tt.branch = ? AND COALESCE(t.kind, 'code') = 'code' AND t.agent_id IS NULL AND t.created_at <= ?
  ORDER BY t.created_at DESC, t.id DESC LIMIT 1`;

/** La session qui a produit la MR, ou `null`. */
function sessionDe(mr) {
  if (!mr || !mr.source_branch || Number(mr.is_fork || 0) !== 0 || !mr.gitlab_created_at) return null;
  const quand = Date.parse(mr.gitlab_created_at);
  if (Number.isNaN(quand)) return null;
  return db.prepare(SQL_ORIGINE).get(mr.repo_id, mr.source_branch, new Date(quand).toISOString()) || null;
}

/** Le bloc à ajouter au prompt de la review ; '' sans session ni critères, ou réglage décoché. */
function bloc(mr, cfg = {}) {
  if (cfg.review_session_context === '0' || !mr) return '';
  const morceaux = [];
  const tache = sessionDe(mr);
  const demande = tache ? String(tache.prompt || '').trim() : '';
  if (demande) {
    const borne = demande.length > DEMANDE_MAX ? `${demande.slice(0, DEMANDE_MAX)}\n[…]` : demande;
    morceaux.push(`${t('review.intent.session')}\n${nonFiable('demande de la session', borne)}`);
  }
  try {
    // Les critères de la session d'origine (une correction venue après n'en a pas) ; sinon ceux de la MR elle-même.
    const porteur = tache && criteres.actif(tache) ? criteres.porteurTache(tache) : criteres.porteurPourMr(mr.id);
    const s = porteur ? criteres.validee(porteur) : null;
    const liste = s ? criteres.criteresDe(s.id) : [];
    if (liste.length) morceaux.push(`${t('review.intent.criteria')}\n${nonFiable('criteres valides', criteres.lignesCriteres(liste, []))}`);
  } catch { /* jamais au prix de la review */ }
  if (!morceaux.length) return '';
  return `\n\n${morceaux.join('\n\n')}\n\n${t('review.intent.session-rule')}`;
}

module.exports = { bloc, sessionDe };
