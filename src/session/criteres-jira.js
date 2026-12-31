'use strict';
/* LES CRITÈRES SUR LE TICKET JIRA : deux gestes proposés, jamais automatiques.
 *  - à la validation : « Publier les critères sur le ticket » — celui qui a écrit la demande les lit avant qu'une ligne
 *    soit codée. Une nouvelle version validée MET À JOUR le même commentaire, elle n'en ajoute pas un second ;
 *  - après le verdict : le résultat, en trois lignes, dans un second commentaire, mis à jour de la même façon.
 * Le texte entre comme du TEXTE LITTÉRAL (`textToAdf`, sans Markdown interprété) : un critère vient d'un ticket que
 * n'importe qui a pu écrire. Chaque geste coûte UN appel (deux si le commentaire a disparu côté Jira) : l'écran
 * l'annonce avant le clic (budget Jira). Rien ne touche au ticket lui-même (description, champs, statut). */

const db = require('../db');
const jira = require('../integrations/jira');
const { getConfig } = require('../data/config');
const { t } = require('../core/i18n');
const criteres = require('./criteres');
const faits = require('./criteres-faits');

/** La clé du ticket : celle que porte la session (sinon son libellé ou sa branche) ; celle de la MR (sinon sa branche). */
function cleDe(x) {
  const p = criteres.P(x);
  if (p.kind === 'mr') {
    if (p.mr.ticket_jira_key) return String(p.mr.ticket_jira_key).toUpperCase();
    return jira.ticketKey(p.mr.title || '', p.mr.source_branch || '') || null;
  }
  const task = p.task;
  if (task.jira_key) return String(task.jira_key).toUpperCase();
  const tg = db.prepare('SELECT branch FROM task_target WHERE task_id = ? ORDER BY id LIMIT 1').get(task.id);
  return jira.ticketKey(task.label || task.prompt || '', tg ? tg.branch : '') || null;
}

/* L'id du commentaire déjà posé pour ce porteur, toutes versions confondues (le plus récent). */
function commentaireExistant(p, colonne) {
  const r = db.prepare(`SELECT ${colonne} c FROM criteria_set WHERE ${criteres.col(p)} = ? AND ${colonne} IS NOT NULL ORDER BY version DESC LIMIT 1`).get(p.id);
  return r ? r.c : null;
}

function texteCriteres(x, s) {
  const p = criteres.P(x);
  const liste = criteres.criteresDe(s.id);
  const depots = criteres.tetesCourantes(p);
  return [
    t('task.crit.jira.titre', { version: s.version, who: s.validated_by || '—', at: String(s.validated_at || '').slice(0, 10) }),
    '',
    criteres.lignesCriteres(liste, depots),
  ].join('\n');
}

function texteVerdict(porteur) {
  const b = faits.bilanSession(criteres.P(porteur));
  if (!b || !b.lecture || b.lecture.statut !== 'done') throw criteres.erreur('pas-de-verdict');
  const x = b.bilan;
  const ouverts = x.lignes.filter((l) => l.ouvert || l.final === 'not_held').map((l) => l.cid);
  const sha = (b.lecture.heads || []).map((h) => String(h.sha || '').slice(0, 8)).join(', ');
  return [
    t('task.crit.jira.verdict-1', { held: x.tenus, total: x.total, proven: x.prouves, probed: x.eprouves }),
    ouverts.length ? t('task.crit.jira.verdict-2', { ids: ouverts.join(', ') }) : t('task.crit.jira.verdict-2-aucun'),
    t('task.crit.jira.verdict-3', { sha, at: String(b.lecture.finished_at || '').slice(0, 16).replace('T', ' ') }),
    // La consigne a pu orienter le verdict : qui le lit sur le ticket doit la voir.
    ...(b.lecture.consigne ? [t('task.crit.jira.verdict-consigne', { consigne: b.lecture.consigne })] : []),
  ].join('\n');
}

/** Ce que l'écran annonce : la clé, si Jira est configuré, ce qui est déjà publié, et le coût du geste. */
/* `demo` : le mode démo, passé par la route (le métier ne lit pas le mode démo lui-même) — aucun appel ne part. */
function etat(x, { demo = false } = {}) {
  const p = criteres.P(x);
  const cle = cleDe(p);
  const s = criteres.validee(p);
  let configure = false;
  try { configure = demo || jira.isConfigured(getConfig()); } catch { configure = false; }
  return {
    key: cle,
    configured: configure,
    criteres_publies: !!(s && s.jira_comment_id),
    criteres_commentaire: !!commentaireExistant(p, 'jira_comment_id'),
    verdict_commentaire: !!commentaireExistant(p, 'jira_verdict_comment_id'),
    appels: 1,
  };
}

/**
 * Publie (ou met à jour) un commentaire. `quoi` : `criteres` ou `verdict`.
 * @returns {Promise<{ key:string, comment_id:string, mis_a_jour:boolean, appels:number }>}
 */
async function publier(x, quoi, { demo = false } = {}) {
  const p = criteres.P(x);
  const s = criteres.validee(p);
  if (!s) throw criteres.erreur('pas-validee');
  const cle = cleDe(p);
  if (!cle) throw criteres.erreur('sans-ticket');
  const colonne = quoi === 'verdict' ? 'jira_verdict_comment_id' : 'jira_comment_id';
  const texte = quoi === 'verdict' ? texteVerdict(p) : texteCriteres(p, s);
  const avant = commentaireExistant(p, colonne);
  let id;
  let appels = 1;
  if (demo) id = avant || `demo-${p.kind}${p.id}-${quoi}`;
  else {
    const cfg = getConfig();
    if (!jira.isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
    try {
      id = avant ? (await jira.updateComment(cfg, cle, avant, texte)).id : (await jira.addComment(cfg, cle, texte)).id;
    } catch (e) {
      if (!avant || e.code !== 'JIRA_COMMENT_GONE') throw e;
      appels = 2;
      id = (await jira.addComment(cfg, cle, texte)).id;
    }
  }
  db.prepare(`UPDATE criteria_set SET ${colonne} = ?, jira_key = ? WHERE id = ?`).run(String(id), cle, s.id);
  return { key: cle, comment_id: String(id), mis_a_jour: !!avant, appels };
}

module.exports = { cleDe, etat, publier, texteCriteres, texteVerdict };
