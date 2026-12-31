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
 * LE PORTEUR (lot 3). Une liste appartient à une session (`task_id`) ou à une merge request (`mr_id`). Les fonctions
 * prennent un porteur (`porteurTache`, `porteurMr`) ou, comme avant, une session (sa ligne ou son id) : `P()` normalise.
 * Une MR issue d'une session à critères n'a pas de liste à elle (`porteurPourMr`).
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

/* ------------------------------------------------------------------ le porteur */

/** Le porteur d'une session. */
const porteurTache = (task) => ({ porteur: true, kind: 'task', id: Number(task.id), task });
/** Le porteur d'une merge request (relu en base, avec le projet de son dépôt). */
function porteurMr(mrOuId) {
  const id = Number(typeof mrOuId === 'object' ? mrOuId.id : mrOuId);
  const mr = db.prepare('SELECT mr.*, r.project FROM mr JOIN repo r ON r.id = mr.repo_id WHERE mr.id = ?').get(id);
  return mr ? { porteur: true, kind: 'mr', id, mr } : null;
}
/** Normalise : un porteur, une ligne de session, ou un id de session. */
function P(x) {
  if (x && x.porteur) return x;
  if (typeof x === 'number' || typeof x === 'string') return porteurTache(db.prepare('SELECT * FROM task WHERE id = ?').get(Number(x)) || { id: Number(x) });
  return porteurTache(x);
}
const col = (p) => (p.kind === 'mr' ? 'mr_id' : 'task_id');

/* L'ORIGINE D'UNE MR : la dernière session qui code sur sa branche (la jointure de `originTask`, routes/mrs.js). */
const SQL_ORIGINE = `SELECT t.* FROM task_target tt JOIN task t ON t.id = tt.task_id
  WHERE tt.repo_id = ? AND tt.branch = ? ORDER BY tt.id DESC LIMIT 1`;
/**
 * Le porteur des critères d'une MR : la session d'origine si elle vise des critères (une MR de fork n'est jamais celle
 * de la session), sinon la MR elle-même. `null` : MR inconnue.
 */
function porteurPourMr(mrOuId) {
  const p = porteurMr(mrOuId);
  if (!p) return null;
  const m = p.mr;
  if (m.source_branch && Number(m.is_fork || 0) === 0) {
    const task = db.prepare(SQL_ORIGINE).get(m.repo_id, m.source_branch);
    if (task && actif(task)) return porteurTache(task);
  }
  return p;
}

/** Le porteur vise-t-il des critères ? Une session : en codage seulement, l'option cochée. Une MR : toujours. */
function actif(x) {
  if (x && x.porteur) return x.kind === 'mr' ? !!x.mr : actif(x.task);
  return !!(x && x.criteria_first && (x.kind || 'code') === 'code');
}

function versions(x) {
  const p = P(x);
  return db.prepare(`SELECT * FROM criteria_set WHERE ${col(p)} = ? ORDER BY version`).all(p.id);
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
function validee(x) {
  const p = P(x);
  return db.prepare(`SELECT * FROM criteria_set WHERE ${col(p)} = ? AND status = 'validated' ORDER BY version DESC LIMIT 1`).get(p.id) || null;
}
/** Le brouillon en cours (le dernier), ou `null`. */
function brouillon(x) {
  const p = P(x);
  return db.prepare(`SELECT * FROM criteria_set WHERE ${col(p)} = ? AND status = 'draft' ORDER BY version DESC LIMIT 1`).get(p.id) || null;
}
/* Tous les identifiants déjà pris par ce porteur, toutes versions : un critère ajouté n'en reprend jamais un. */
function idsPris(x) {
  const p = P(x);
  return db.prepare(`SELECT DISTINCT c.cid FROM criterion c JOIN criteria_set s ON s.id = c.set_id WHERE s.${col(p)} = ?`).all(p.id).map((r) => r.cid);
}
/* La version appartient-elle à ce porteur ? */
const aLui = (p, s) => !!s && Number(s[col(p)]) === p.id;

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
function nouvelleVersion(x, { criteres = [], passN = null, questions = null, passError = null, feedback = null, demande = null } = {}) {
  const p = P(x);
  const c = col(p);
  // Une MR : le ticket n'est pas surveillé (décision du lot 3), l'empreinte de la demande est celle du texte envoyé.
  const empreinte = p.kind === 'task' ? pur.empreinteDemande(p.task) : pur.empreinteDemande({ prompt: demande || '' });
  const cle = p.kind === 'task' ? p.task.jira_key : p.mr.ticket_jira_key;
  return db.transaction(() => {
    db.prepare(`UPDATE criteria_set SET status = 'replaced' WHERE ${c} = ? AND status = 'draft'`).run(p.id);
    const v = (db.prepare(`SELECT MAX(version) v FROM criteria_set WHERE ${c} = ?`).get(p.id).v || 0) + 1;
    const info = db.prepare(`INSERT INTO criteria_set (${c}, version, status, demand_hash, pass_n, questions_json, feedback, jira_key, demand_text, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(p.id, v, 'draft', empreinte, passN,
      questions ? JSON.stringify(questions) : null, passError ? `error:${passError}` : (feedback || null), cle || null,
      demande != null ? String(demande).slice(0, 20000) : null, new Date().toISOString());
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
function modifier(x, setId, liste) {
  const p = P(x);
  const s = lireVersion(setId);
  if (!aLui(p, s)) throw erreur('introuvable', 404);
  const { criteres, erreur: e } = pur.normaliserSaisie(liste, { deja: idsPris(p) });
  if (e) throw erreur(`saisie-${e}`, 400, { max: pur.MAX_CRITERES });
  verifierChoix(p, criteres);
  if (s.status === 'draft') {
    const dernier = brouillon(p);
    if (!dernier || dernier.id !== s.id) throw erreur('version-remplacee');
    db.transaction(() => {
      ecrireCriteres(s.id, criteres);
      db.prepare('UPDATE criteria_set SET questions_json = NULL WHERE id = ?').run(s.id);
    })();
    return s.id;
  }
  return nouvelleVersion(p, { criteres, feedback: null, demande: s.demand_text });
}

/* Le vérificateur choisi existe et est approuvé ; le dépôt nommé est un projet de la session. Aucune commande d'agent
   n'est jamais exécutée : une preuve par exécution passe par un vérificateur DÉCLARÉ sur ce poste. */
function verifierChoix(x, criteres) {
  const depots = new Set(cibles(P(x)).map((r) => r.repo_id));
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
function valider(x, setId) {
  const p = P(x);
  const s = lireVersion(setId);
  if (!aLui(p, s)) throw erreur('introuvable', 404);
  if (s.status !== 'draft') throw erreur('pas-brouillon');
  const dernier = brouillon(p);
  if (!dernier || dernier.id !== s.id) throw erreur('version-remplacee');
  const criteres = criteresDe(s.id);
  if (!criteres.length) throw erreur('liste-vide');
  verifierChoix(p, criteres.map(pur.canonique));
  db.transaction(() => {
    db.prepare(`UPDATE criteria_set SET status = 'replaced' WHERE ${col(p)} = ? AND status = 'validated'`).run(p.id);
    db.prepare("UPDATE criteria_set SET status = 'validated', list_hash = ?, validated_by = ?, validated_at = ? WHERE id = ?")
      .run(pur.empreinteListe(criteres), identite.nom() || null, new Date().toISOString(), s.id);
  })();
  return lireVersion(s.id);
}

/** Les réponses d'un humain aux questions du relevé, rangées sur la version qui les a posées. */
function repondre(x, setId, reponses) {
  const p = P(x);
  const s = lireVersion(setId);
  if (!aLui(p, s) || s.status !== 'draft') throw erreur('introuvable', 404);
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
function tetesCourantes(x) {
  const p = P(x);
  // Une MR : sa tête, telle que la forge la donne (un nouveau commit rend le verdict périmé).
  if (p.kind === 'mr') {
    const m = p.mr;
    return [{ target_id: 0, repo_id: m.repo_id, project: m.project, branch: m.source_branch, base_branch: m.target_branch, sha: m.current_sha || null, status: null }];
  }
  const taskId = p.id;
  const mrSha = db.prepare(`SELECT current_sha FROM mr WHERE repo_id = ? AND source_branch = ? AND current_sha IS NOT NULL
    AND COALESCE(is_fork, 0) = 0 AND COALESCE(closed_seen, 0) = 0 AND merged_at IS NULL ORDER BY id DESC LIMIT 1`);
  return db.prepare('SELECT tt.id, tt.repo_id, tt.branch, tt.base_branch, tt.commit_sha, tt.status, r.project FROM task_target tt JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id')
    .all(taskId).map((tg) => {
      const m = tg.branch ? mrSha.get(tg.repo_id, tg.branch) : null;
      return { target_id: tg.id, repo_id: tg.repo_id, project: tg.project, branch: tg.branch, base_branch: tg.base_branch, sha: (m && m.current_sha) || tg.commit_sha || null, status: tg.status };
    });
}
const tetesCourtes = (tetes) => tetes.map((x) => ({ repo_id: x.repo_id, branch: x.branch, sha: x.sha }));

/**
 * Les « cibles » d'un porteur, de la forme d'un `task_target` : les projets d'une session, ou l'unique dépôt d'une MR
 * (branche source, branche cible, tête courante). `id` sert à nommer un worktree.
 */
function cibles(x) {
  const p = P(x);
  if (p.kind === 'mr') {
    const m = p.mr;
    return [{ id: 0, repo_id: m.repo_id, branch: m.source_branch, base_branch: m.target_branch, commit_sha: m.current_sha || null }];
  }
  return db.prepare('SELECT * FROM task_target WHERE task_id = ? ORDER BY id').all(p.id);
}
/** Le propriétaire d'une passe d'agent, pour le journal d'usage. */
const proprietaire = (p) => ({ kind: p.kind === 'mr' ? 'mr' : 'task', id: p.id });
/** La clé du porteur pour l'écran et les routes : `{ kind, id }`. */
const cleDe = (p) => ({ kind: p.kind, id: p.id });

/* ------------------------------------------------------------------ les décisions */

/**
 * TRANCHER un critère : tenu, non tenu ou abandonné, avec une raison. Vaut pour la version validée en cours et les
 * têtes de cet instant : un nouveau commit la remet en question.
 */
function trancher(x, cid, decision, raison) {
  const p = P(x);
  const s = validee(p);
  if (!s) throw erreur('pas-validee');
  if (!pur.DECISIONS.includes(decision)) throw erreur('decision-inconnue', 400);
  const texte = String(raison || '').trim();
  if (!texte) throw erreur('raison-requise', 400);
  if (!criteresDe(s.id).some((c) => c.cid === cid)) throw erreur('critere-inconnu', 404);
  const tetes = tetesCourtes(tetesCourantes(p));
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
    demand_text: s.demand_text || null,
    criteres: criteresDe(s.id),
  };
}

/**
 * Ce que l'écran de la session montre : la version en cours (brouillon ou validée), la validée, les versions, et si la
 * demande a changé depuis la validation (Mergerie le signale et propose un nouveau relevé ; il ne le lance pas seul).
 */
function etat(x) {
  const p = P(x);
  const toutes = versions(p);
  const v = validee(p);
  const b = brouillon(p);
  return {
    actif: actif(p),
    porteur: cleDe(p),
    validee: versionPourEcran(v),
    brouillon: versionPourEcran(b),
    versions: toutes.map((s) => ({ id: s.id, version: s.version, status: s.status, validated_at: s.validated_at })),
    // Une MR : le ticket n'est pas surveillé (lot 3) — jamais « la demande a changé ».
    demande_changee: p.kind === 'task' && !!(v && v.demand_hash !== pur.empreinteDemande(p.task)),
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
  porteurTache, porteurMr, porteurPourMr, P, col, cibles, proprietaire, cleDe, aLui, SQL_ORIGINE,
  actif, versions, lireVersion, criteresDe, validee, brouillon, idsPris, nouvelleVersion, modifier, valider, repondre,
  tetesCourantes, tetesCourtes, trancher, decisionsDe, lignesCriteres, blocPrompt, etat, resumeLigne, aRelever, erreur, parse,
  versionPourEcran,
};
