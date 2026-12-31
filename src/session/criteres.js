'use strict';
/* LES CRITÈRES D'UNE SESSION, CÔTÉ BASE : versions, saisie, validation, décisions humaines, et le bloc que reçoivent
 * les prompts. La forme et le contrôle vivent dans `criteres-pur.js` ; le relevé dans `criteres-releve.js` ; la
 * lecture finale dans `criteres-lecture.js`.
 *
 * UNE LISTE PAR SESSION, PAS PAR DÉPÔT : `criteria_set.task_id`. Un critère nomme son dépôt (`repo_id`) quand la
 * session en a plusieurs ; sans dépôt, il vaut pour tous. La passe de relevé se range dans `agent_pass` avec le
 * genre `criteria`, à l'unité 0 de la session (les unités 1… sont ses projets) : elle n'entre ni dans la transcription
 * d'un projet ni dans ses passes.
 *
 * LE GEL. Une version validée ne change plus : la modifier crée une version suivante, en brouillon, à revalider ; la
 * version validée reste celle qui compte jusque-là. Seul un humain valide (une route, jamais un agent). La session qui
 * code reçoit la liste et ne peut pas la modifier. */

const db = require('../db');
const identite = require('../core/identite');
const { nonFiable } = require('../core/nonfiable');
const { t } = require('../core/i18n');
const pur = require('./criteres-pur');

const erreur = (code, status = 409, params = {}) => Object.assign(new Error(t(`err.crit.${code}`, params)), { code: `crit-${code}`, status });

const parse = (j, defaut) => { try { return j ? JSON.parse(j) : defaut; } catch { return defaut; } };

/** La session vise-t-elle des critères ? Codage seulement : exploration et hors dépôt n'en ont pas. */
const actif = (task) => !!(task && task.criteria_first && (task.kind || 'code') === 'code');

function versions(taskId) {
  return db.prepare('SELECT * FROM criteria_set WHERE task_id = ? ORDER BY version').all(taskId);
}
function lireVersion(setId) {
  const s = db.prepare('SELECT * FROM criteria_set WHERE id = ?').get(Number(setId));
  return s || null;
}
function criteresDe(setId) {
  return db.prepare('SELECT * FROM criterion WHERE set_id = ? ORDER BY position').all(setId)
    .map((c) => ({ ...c, hypothesis: c.hypothesis ? 1 : 0 }));
}
/** La version validée en cours, ou `null`. */
function validee(taskId) {
  return db.prepare("SELECT * FROM criteria_set WHERE task_id = ? AND status = 'validated' ORDER BY version DESC LIMIT 1").get(taskId) || null;
}
/** Le brouillon en cours (le dernier), ou `null`. */
function brouillon(taskId) {
  return db.prepare("SELECT * FROM criteria_set WHERE task_id = ? AND status = 'draft' ORDER BY version DESC LIMIT 1").get(taskId) || null;
}
/* Tous les identifiants déjà pris dans la session, toutes versions : un critère ajouté n'en reprend jamais un. */
const idsPris = (taskId) => db.prepare('SELECT DISTINCT c.cid FROM criterion c JOIN criteria_set s ON s.id = c.set_id WHERE s.task_id = ?')
  .all(taskId).map((r) => r.cid);

function ecrireCriteres(setId, criteres) {
  db.prepare('DELETE FROM criterion WHERE set_id = ?').run(setId);
  const ins = db.prepare(`INSERT INTO criterion (set_id, cid, position, statement, origin, hypothesis, proof_mode, verifier_id, repo_id)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  criteres.forEach((c, i) => {
    const k = pur.canonique(c);
    ins.run(setId, k.cid, i + 1, k.statement, k.origin, k.hypothesis, k.proof_mode, k.verifier_id, k.repo_id);
  });
}

/**
 * Une nouvelle version en BROUILLON, rendue par le relevé ou saisie. Les brouillons précédents sont remplacés : une
 * ancienne version n'est plus validable. La version validée, elle, reste en place jusqu'à la suivante.
 */
function nouvelleVersion(task, { criteres = [], passN = null, questions = null, passError = null, feedback = null } = {}) {
  return db.transaction(() => {
    db.prepare("UPDATE criteria_set SET status = 'replaced' WHERE task_id = ? AND status = 'draft'").run(task.id);
    const v = (db.prepare('SELECT MAX(version) v FROM criteria_set WHERE task_id = ?').get(task.id).v || 0) + 1;
    const info = db.prepare(`INSERT INTO criteria_set (task_id, version, status, demand_hash, pass_n, questions_json, feedback, jira_key, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(task.id, v, 'draft', pur.empreinteDemande(task), passN,
      questions ? JSON.stringify(questions) : null, passError ? `error:${passError}` : (feedback || null), task.jira_key || null, new Date().toISOString());
    const id = Number(info.lastInsertRowid);
    ecrireCriteres(id, criteres);
    return id;
  })();
}

/**
 * La saisie d'un humain sur une version. Un brouillon se corrige en place ; une version validée (ou remplacée) donne
 * une NOUVELLE version en brouillon — la validée reste en vigueur, et ses verdicts restent les siens.
 * @returns {number} l'id de la version qui porte la saisie
 */
function modifier(task, setId, liste) {
  const s = lireVersion(setId);
  if (!s || s.task_id !== task.id) throw erreur('introuvable', 404);
  const { criteres, erreur: e } = pur.normaliserSaisie(liste, { deja: idsPris(task.id) });
  if (e) throw erreur(`saisie-${e}`, 400, { max: pur.MAX_CRITERES });
  verifierChoix(task, criteres);
  if (s.status === 'draft') {
    const dernier = brouillon(task.id);
    if (!dernier || dernier.id !== s.id) throw erreur('version-remplacee');
    db.transaction(() => {
      ecrireCriteres(s.id, criteres);
      db.prepare('UPDATE criteria_set SET questions_json = NULL WHERE id = ?').run(s.id);
    })();
    return s.id;
  }
  return nouvelleVersion(task, { criteres, feedback: null });
}

/* Le vérificateur choisi existe et est approuvé ; le dépôt nommé est un projet de la session. Aucune commande d'agent
   n'est jamais exécutée : une preuve par exécution passe par un vérificateur DÉCLARÉ sur ce poste. */
function verifierChoix(task, criteres) {
  const depots = new Set(db.prepare('SELECT repo_id FROM task_target WHERE task_id = ?').all(task.id).map((r) => r.repo_id));
  for (const c of criteres) {
    if (c.repo_id && !depots.has(c.repo_id)) throw erreur('depot-hors-session', 400);
    if (c.proof_mode !== 'verificateur') continue;
    const v = db.prepare('SELECT * FROM verifier WHERE id = ?').get(c.verifier_id);
    if (!v) throw erreur('verificateur-inconnu', 400);
    if (!verificateurApprouve(v)) throw erreur('verificateur-non-approuve', 400, { name: v.name });
  }
}
/* « Approuvé sur le poste » : la même règle que pour le lancer (l'empreinte des commandes approuvées). */
const verificateurApprouve = (v) => require('../data/approbation').verificateurApprouve(v.id);

/**
 * VALIDER : la version devient la liste gelée de la session, avec son empreinte, son auteur et sa date. Seule la
 * DERNIÈRE version en brouillon se valide, et seulement si elle porte au moins un critère.
 */
function valider(task, setId) {
  const s = lireVersion(setId);
  if (!s || s.task_id !== task.id) throw erreur('introuvable', 404);
  if (s.status !== 'draft') throw erreur('pas-brouillon');
  const dernier = brouillon(task.id);
  if (!dernier || dernier.id !== s.id) throw erreur('version-remplacee');
  const criteres = criteresDe(s.id);
  if (!criteres.length) throw erreur('liste-vide');
  verifierChoix(task, criteres.map(pur.canonique));
  db.transaction(() => {
    db.prepare("UPDATE criteria_set SET status = 'replaced' WHERE task_id = ? AND status = 'validated'").run(task.id);
    db.prepare("UPDATE criteria_set SET status = 'validated', list_hash = ?, validated_by = ?, validated_at = ? WHERE id = ?")
      .run(pur.empreinteListe(criteres), identite.nom() || null, new Date().toISOString(), s.id);
  })();
  return lireVersion(s.id);
}

/** Les réponses d'un humain aux questions du relevé, rangées sur la version qui les a posées. */
function repondre(task, setId, reponses) {
  const s = lireVersion(setId);
  if (!s || s.task_id !== task.id || s.status !== 'draft') throw erreur('introuvable', 404);
  const qs = parse(s.questions_json, []);
  if (!qs.length) throw erreur('pas-de-questions');
  const parId = new Map((Array.isArray(reponses) ? reponses : []).map((r) => [String(r && r.id), String((r && r.answer) || '').trim()]));
  const maj = qs.map((q) => ({ ...q, answer: parId.get(String(q.id)) || q.answer || null }));
  if (!maj.some((q) => q.answer)) throw erreur('reponse-requise', 400);
  db.prepare('UPDATE criteria_set SET questions_json = ? WHERE id = ?').run(JSON.stringify(maj), s.id);
  return maj;
}

/* ------------------------------------------------------------------ les têtes */

/**
 * Les têtes COURANTES des projets de la session : le commit courant de la MR ouverte de la branche (la forge fait foi,
 * un collègue a pu pousser), sinon le dernier commit que la session a produit. `sha: null` : rien encore.
 */
function tetesCourantes(taskId) {
  const mrSha = db.prepare(`SELECT current_sha FROM mr WHERE repo_id = ? AND source_branch = ? AND current_sha IS NOT NULL
    AND COALESCE(is_fork, 0) = 0 AND COALESCE(closed_seen, 0) = 0 AND merged_at IS NULL ORDER BY id DESC LIMIT 1`);
  return db.prepare('SELECT tt.id, tt.repo_id, tt.branch, tt.base_branch, tt.commit_sha, tt.status, r.project FROM task_target tt JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id')
    .all(taskId).map((tg) => {
      const m = tg.branch ? mrSha.get(tg.repo_id, tg.branch) : null;
      return { target_id: tg.id, repo_id: tg.repo_id, project: tg.project, branch: tg.branch, base_branch: tg.base_branch, sha: (m && m.current_sha) || tg.commit_sha || null, status: tg.status };
    });
}
const tetesCourtes = (tetes) => tetes.map((x) => ({ repo_id: x.repo_id, branch: x.branch, sha: x.sha }));

/* ------------------------------------------------------------------ les décisions */

/**
 * TRANCHER un critère : tenu, non tenu ou abandonné, avec une raison. Vaut pour la version validée en cours et les
 * têtes de cet instant : un nouveau commit la remet en question.
 */
function trancher(task, cid, decision, raison) {
  const s = validee(task.id);
  if (!s) throw erreur('pas-validee');
  if (!pur.DECISIONS.includes(decision)) throw erreur('decision-inconnue', 400);
  const texte = String(raison || '').trim();
  if (!texte) throw erreur('raison-requise', 400);
  if (!criteresDe(s.id).some((c) => c.cid === cid)) throw erreur('critere-inconnu', 404);
  const tetes = tetesCourtes(tetesCourantes(task.id));
  db.prepare('INSERT INTO criterion_decision (set_id, cid, heads_json, decision, reason, author, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(s.id, cid, JSON.stringify(tetes), decision, texte.slice(0, 4000), identite.nom() || null, new Date().toISOString());
}
function decisionsDe(setId) {
  return db.prepare('SELECT * FROM criterion_decision WHERE set_id = ? ORDER BY id').all(setId)
    .map((d) => ({ ...d, heads: parse(d.heads_json, []) }));
}

/* ------------------------------------------------------------------ les prompts */

/* Une ligne par critère, dans l'enveloppe des données non fiables : un humain a relu le SENS des critères, pas
   forcément chaque caractère d'un texte qui vient d'un ticket. */
function lignesCriteres(criteres, depots) {
  const nom = new Map((depots || []).map((d) => [d.repo_id || d.id, d.project]));
  return criteres.map((c) => `- ${c.cid} [${c.proof_mode}]${c.repo_id && nom.get(c.repo_id) ? ` (${nom.get(c.repo_id)})` : ''} ${c.statement}`
    + `${c.origin ? ` — « ${c.origin} »` : ''}`).join('\n');
}

/**
 * Le bloc des critères VALIDÉS, ajouté aux prompts du plan, du codage et de l'étape Tests ; '' sans critères. La
 * session qui code ne peut pas modifier la liste : un critère impossible ou contradictoire se dit par une question.
 * @param {any} task
 * @param {{ pour?: 'code'|'plan'|'tests' }} [opts]
 */
function blocPrompt(task, { pour = 'code' } = {}) {
  if (!actif(task)) return '';
  const s = validee(task.id);
  if (!s) return '';
  const criteres = criteresDe(s.id);
  if (!criteres.length) return '';
  const depots = tetesCourantes(task.id);
  return `\n\n${t(`task.crit.prompt.${pour}`)}\n${nonFiable('criteres', lignesCriteres(criteres, depots))}`;
}

/* ------------------------------------------------------------------ l'état, pour l'écran */

function versionPourEcran(s) {
  if (!s) return null;
  const err = s.feedback && s.feedback.startsWith('error:') ? s.feedback.slice(6) : null;
  return {
    id: s.id, version: s.version, status: s.status, list_hash: s.list_hash, validated_by: s.validated_by, validated_at: s.validated_at,
    created_at: s.created_at, pass_n: s.pass_n, questions: parse(s.questions_json, null), pass_error: err,
    feedback: err ? null : s.feedback, jira_comment_id: s.jira_comment_id, jira_verdict_comment_id: s.jira_verdict_comment_id,
    criteres: criteresDe(s.id),
  };
}

/**
 * Ce que l'écran de la session montre : la version en cours (brouillon ou validée), la validée, les versions, et si la
 * demande a changé depuis la validation (Mergerie le signale et propose un nouveau relevé ; il ne le lance pas seul).
 */
function etat(task) {
  const toutes = versions(task.id);
  const v = validee(task.id);
  const b = brouillon(task.id);
  return {
    actif: actif(task),
    validee: versionPourEcran(v),
    brouillon: versionPourEcran(b),
    versions: toutes.map((s) => ({ id: s.id, version: s.version, status: s.status, validated_at: s.validated_at })),
    demande_changee: !!(v && v.demand_hash !== pur.empreinteDemande(task)),
    max: pur.MAX_CRITERES,
  };
}

/** Le résumé d'une ligne de session : `null` (pas de critères), « à valider », ou « validés ». */
function resumeLigne(task) {
  if (!actif(task)) return null;
  const v = validee(task.id);
  const b = brouillon(task.id);
  if (b && (!v || b.version > v.version)) return { etat: 'a_valider', set_id: b.id, n: db.prepare('SELECT COUNT(*) n FROM criterion WHERE set_id = ?').get(b.id).n, questions: !!b.questions_json, validee: !!v };
  if (v) return { etat: 'valides', set_id: v.id, n: db.prepare('SELECT COUNT(*) n FROM criterion WHERE set_id = ?').get(v.id).n };
  return { etat: 'a_relever' };
}

/* Le relevé est-il à faire avant toute autre passe ? Oui tant qu'aucune version n'est validée ; une version validée
   survit à une relance tant que la demande n'a pas changé — et même après : le changement se SIGNALE. */
function aRelever(task) {
  return actif(task) && !validee(task.id);
}

module.exports = {
  actif, versions, lireVersion, criteresDe, validee, brouillon, idsPris, nouvelleVersion, modifier, valider, repondre,
  tetesCourantes, tetesCourtes, trancher, decisionsDe, lignesCriteres, blocPrompt, etat, resumeLigne, aRelever, erreur, parse,
  versionPourEcran,
};
