'use strict';
/* LA DÉCISION SUR UNE MERGE REQUEST — « peut-on fusionner ? », et sinon pourquoi.
 *
 * UNE SEULE RÈGLE. « Prête à merger » se calculait deux fois, dans l'écran et dans le brief du matin, chacun
 * disant recopier l'autre « mot pour mot » : deux règles pour la même phrase finissent par ne plus compter la
 * même chose. La liste, son filtre, le détail et le brief lisent maintenant celle-ci.
 *
 * QUATRE VERDICTS, dans cet ordre de priorité :
 *   blocked    un FAIT empêche la fusion (conflit, vérificateur rouge, base ET branche rouges, constat bloquant ouvert,
 *              note sous le seuil, ticket qui n'est pas « en cours ») ;
 *   unknown    il manque une information pour conclure (pas de review, branche qui a bougé, pas de
 *              vérification fraîche, aucun vérificateur) ;
 *   undecided  rien ne bloque, tout est connu, il reste un jugement humain (constat grave incertain ou disparu
 *              sans correction vérifiée, contrôle des constats non abouti, convergence en attente) ;
 *   ready      rien de tout cela.
 * Une merge request close ou fusionnée n'a pas de verdict (`null`).
 *
 * LA NOTE N'EST PAS TOUCHÉE. Elle évalue le code produit ; le verdict répond à une autre question. Un
 * vérificateur rouge bloque le verdict et laisse la note telle quelle.
 *
 * `decider` et `etatConstat` sont PURS (aucune base, aucun texte : des codes, que l'écran traduit) ; le
 * chargement des faits est en dessous. Rien n'est groupé par personne. L'outil ne merge rien : il informe. */
const fs = require('fs');
const db = require('../db');
const { verificationsParMr } = require('../verify/verifs-mr');
const { resumeParMr } = require('../verify/epreuve-resume');
const { resumeParMr: criteresParMr } = require('../session/criteres-faits');
const jira = require('../integrations/jira');
const { extractNote } = require('./note');

const VERDICTS = ['blocked', 'unknown', 'undecided', 'ready'];
const ETATS = ['rejected', 'confirmed', 'fixed', 'refuted', 'disappeared', 'uncertain', 'open'];
const GRAVES = new Set(['blocker', 'major']);

/** L'état d'un constat, un seul, le premier qui vaut dans l'ordre de `ETATS`.
 *  @param {{status?: string, recheck?: string|null}} f  @param {{rejete?: boolean, controle?: string|null}} [ctx] */
function etatConstat(f, { rejete = false, controle = null } = {}) {
  if (rejete) return 'rejected';
  if (f && f.status === 'resolved') return f.recheck === 'fixed' ? 'confirmed' : 'fixed';   // git, puis une relecture du code
  if (controle === 'refuted') return 'refuted';
  if (f && f.status === 'disappeared') return 'disappeared';
  if (controle === 'uncertain') return 'uncertain';
  return 'open';
}

const seuilDe = (s) => (Number(s) > 0 ? Number(s) : 8);

/** Le verdict et ses raisons, à partir des faits. Pure.
 *  @param {object} f  voir `faitsParMr` pour la forme */
function decider(f) {
  const counts = Object.fromEntries(ETATS.map((e) => [e, 0]));
  for (const c of f.findings || []) if (counts[c.etat] != null) counts[c.etat] += 1;
  const base = { blockers: [], unknowns: [], todo: [], info: [], counts, convergence: f.convergence || null, threshold: seuilDe(f.seuil) };
  if (f.closed) return { verdict: null, closed: f.merged ? 'merged' : 'closed', ...base };
  const { blockers, unknowns, todo, info } = base;
  const graves = (etat) => (f.findings || []).filter((c) => c.etat === etat && GRAVES.has(c.severity)).length;
  const deGravite = (etat, sev) => (f.findings || []).filter((c) => c.etat === etat && c.severity === sev).length;
  const legers = (etat) => (f.findings || []).filter((c) => c.etat === etat && !GRAVES.has(c.severity)).length;

  // --- ce qui bloque : des faits
  if (f.hasConflicts) blockers.push({ code: 'conflict' });
  /* UNE VÉRIFICATION PAR VÉRIFICATEUR (`verifs-mr`) : chacune compte. Un rouge frais bloque même si un autre
     vérificateur est passé vert après lui — « prête » exige que toutes soient fraîches et vertes. `verification`
     (une seule) reste lue : c'est la forme des faits d'avant, et celle des tests à un vérificateur. */
  const verifs = f.verifications || (f.verification ? [f.verification] : []);
  const qui = (v) => ({ verification: v.id, verifier: v.verifier_name || '' });
  for (const v of verifs) {
    if (v.stale) continue;
    if (v.verdict === 'verified_fail') blockers.push({ code: 'verifier-red', ...qui(v), n: v.failed_count || 0 });
    /* BASE ROUGE : la branche n'en est pas comptable. Si ELLE passe, rien ne bloque — elle est verte, et c'est la base
       qu'il faut réparer : on le dit (`info`) sans toucher au verdict. Si elle est rouge aussi, sans rien qui lui soit
       imputable, on ne peut pas la dire saine : la fusion attend que la base soit réparée. */
    if (v.verdict === 'broken_base' && !v.head_pass) blockers.push({ code: 'broken-base', ...qui(v) });
    if (v.verdict === 'broken_base' && v.head_pass) info.push({ code: 'base-red-branch-green', ...qui(v) });
  }
  const bloquants = (f.findings || []).filter((c) => c.etat === 'open' && c.severity === 'blocker').length;
  if (f.hasReview && bloquants) blockers.push({ code: 'blocker-open', n: bloquants });
  if (f.hasReview && f.note10 != null && f.note10 < base.threshold) blockers.push({ code: 'note-low', note: f.note10, seuil: base.threshold });
  if (f.ticketCategory && f.ticketCategory !== 'indeterminate') blockers.push({ code: 'ticket', category: f.ticketCategory, key: f.ticketKey || '', status: f.ticketStatus || '' });

  // --- ce qu'on ne sait pas
  if (!f.hasReview) unknowns.push({ code: 'no-review' });
  else {
    if (f.note10 == null) unknowns.push({ code: 'no-note' });
    if (f.reviewStale) unknowns.push({ code: 'review-stale' });
    if (f.compromised) unknowns.push({ code: 'compromised' });
  }
  if (!verifs.length) unknowns.push({ code: f.verifiable ? 'no-verification' : 'no-verifier' });
  for (const v of verifs) {
    if (v.stale) unknowns.push({ code: 'verification-stale', ...qui(v) });
    else if (v.verdict !== 'verified_pass' && v.verdict !== 'verified_fail' && v.verdict !== 'broken_base') unknowns.push({ code: 'verify-error', ...qui(v) });
  }

  // --- ce qui reste à décider : seuls les constats GRAVES changent le verdict
  if (f.hasReview) {
    // Le compte est rendu PAR GRAVITÉ : l'écran parle de « bloquant » et de « majeur », comme le rapport — pas de « grave ».
    const parGravite = (etat) => ({ n: graves(etat), blocker: deGravite(etat, 'blocker'), major: deGravite(etat, 'major') });
    if (graves('uncertain')) todo.push({ code: 'uncertain', ...parGravite('uncertain') });
    if (graves('disappeared')) todo.push({ code: 'disappeared', ...parGravite('disappeared') });
    if (f.findingsCheck === 'unverified') todo.push({ code: 'check-unverified' });
    if (legers('uncertain')) info.push({ code: 'minor-uncertain', n: legers('uncertain') });
    if (legers('disappeared')) info.push({ code: 'minor-disappeared', n: legers('disappeared') });
  }
  if (f.convergence && f.convergence.status === 'needs_input') todo.push({ code: 'converge-input' });
  /* Les brouillons de remarques sont propres à un poste : deux collègues verraient deux verdicts pour la
     même merge request. Ils se lisent ici, sans rien changer au verdict. */
  if (f.drafts) info.push({ code: 'drafts', n: f.drafts });
  /* L'ÉPREUVE DU VÉRIFICATEUR : « n cassures détectées sur m ». Une information, jamais dans `blockers`, `unknowns` ni
     `todo` — rien de ce qui vient d'un vérificateur ne modifie ni ne décolore la note. Le résumé n'arrive que frais,
     terminé et non vide (`epreuve-resume`). */
  if (f.probe && f.probe.total > 0) info.push({ code: 'probe', detected: f.probe.detected, total: f.probe.total, probe: f.probe.probe, verifier: f.probe.verifier || '' });
  /* LES CRITÈRES D'ACCEPTATION de la session d'origine (`session/criteres-faits`, `criteres-pur.pourDecision`) : verdict
     absent ou périmé → inconnue ; un critère ouvert → à décider ; tout tenu ou tranché → une information. JAMAIS
     `blockers` : un verdict de lecteur reste un jugement. */
  if (f.criteres && ['unknowns', 'todo', 'info'].includes(f.criteres.liste)) ({ unknowns, todo, info })[f.criteres.liste].push(f.criteres.item);

  const verdict = blockers.length ? 'blocked' : unknowns.length ? 'unknown' : todo.length ? 'undecided' : 'ready';
  return { verdict, ...base };
}

/* ------------------------------------------------------------------ les faits, lus en base */

const lireJson = (j, defaut) => { try { return j ? JSON.parse(j) : defaut; } catch { return defaut; } };

/* LE DÉTAIL DU CONTRÔLE EST UNE DONNÉE NON FIABLE : il vient d'un agent, et voyage par le dépôt d'équipe. On n'en
   garde que la forme attendue — un objet, un verdict connu, des chaînes bornées, une ligne entière positive, une
   gravité de la liste — avant de le compter ou de l'afficher. */
const VERDICTS_CONTROLE = ['confirmed', 'refuted', 'uncertain'];
const SEVERITES = ['blocker', 'major', 'minor', 'info'];
const chaine = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
function itemsControle(json) {
  if (json == null || json === '') return { items: [], lisible: true };   // passe d'avant le détail, ou sans contrôle
  const d = lireJson(json, null);
  if (!d || typeof d !== 'object' || !Array.isArray(d.items)) return { items: [], lisible: false };
  const bons = d.items.filter((i) => i && typeof i === 'object' && VERDICTS_CONTROLE.includes(i.verdict) && typeof i.fingerprint === 'string' && i.fingerprint);
  const items = bons.slice(0, 500).map((i) => ({
    fingerprint: chaine(i.fingerprint, 200), file: chaine(i.file, 500) || null,
    line: Number.isInteger(i.line) && i.line > 0 ? i.line : null,
    severity: SEVERITES.includes(i.severity) ? i.severity : 'minor', title: chaine(i.title, 500),
    verdict: i.verdict, raison: chaine(i.raison, 2000), hors_diff: i.hors_diff === true,
  }));
  // Une entrée écartée ou tronquée : on ne sait plus ce que le contrôle avait dit de tous les constats.
  return { items, lisible: bons.length === d.items.length && bons.length <= 500 };
}

/** Les constats suivis de la dernière passe qui en porte, avec leur état — ce que la liste du rapport montre.
 *  Les constats RÉFUTÉS par le contrôle sont sortis du rapport : ils reviennent ici depuis le détail du
 *  contrôle, pour être comptés et nommés. Les constats hors diff sont à part (`outside`) : une information. */
function constatsDe(mrId, version = null) {
  const id = Number(mrId);
  const v = version || (db.prepare('SELECT MAX(version) v FROM finding WHERE mr_id = ?').get(id) || {}).v
    || (db.prepare('SELECT MAX(version) v FROM review_version WHERE mr_id = ?').get(id) || {}).v;
  if (!v) return { version: null, findings: [], outside: [], check: null };
  const rv = db.prepare('SELECT findings_check, findings_check_detail FROM review_version WHERE mr_id = ? AND version = ?').get(id, v) || {};
  /* UN DÉTAIL PRÉSENT MAIS ILLISIBLE NE VAUT PAS « CONTRÔLÉ » : un verdict « incertain » ou « réfuté » a pu s'y
     perdre. Le contrôle est alors tenu pour non abouti — la merge request est au mieux « à décider ». */
  const { items, lisible } = itemsControle(rv.findings_check_detail);
  const controle = new Map(items.map((i) => [i.fingerprint, i]));
  const rejets = db.prepare('SELECT fingerprint, file FROM finding_rejection WHERE mr_id = ?').all(id);
  const rejete = (f) => rejets.some((x) => x.fingerprint === f.fingerprint && (!x.file || !f.file || x.file === f.file));
  const rows = db.prepare('SELECT fingerprint, file, line, severity, title, status, recheck, recheck_reason, rule_uid FROM finding WHERE mr_id = ? AND version = ?').all(id, v);
  const vus = new Set(rows.map((r) => r.fingerprint));
  const findings = rows.map((r) => {
    const c = controle.get(r.fingerprint);
    return { ...r, etat: etatConstat(r, { rejete: rejete(r), controle: c ? c.verdict : null }), raison: r.recheck_reason || (c && c.raison) || '' };
  });
  for (const i of items) {
    if (i.verdict !== 'refuted' || vus.has(i.fingerprint)) continue;
    findings.push({ fingerprint: i.fingerprint, file: i.file || null, line: i.line || null, severity: i.severity || 'minor', title: i.title || '', status: null, etat: 'refuted', raison: i.raison || '', rule_uid: typeof i.rule === 'string' ? i.rule : null });
  }
  const outside = items.filter((i) => i.hors_diff && i.verdict !== 'refuted')
    .map((i) => ({ fingerprint: i.fingerprint, file: i.file || null, line: i.line || null, severity: i.severity || 'minor', title: i.title || '' }));
  return { version: v, findings, outside, check: lisible ? (rv.findings_check || null) : 'unverified' };
}

/** Les faits d'une liste de merge requests (toutes, sans argument), prêts pour `decider`.
 *  @param {{ mrIds?: number[], statuts?: string[], seuil?: number }} [o]  @returns {Map<number, object>} */
function faitsParMr({ mrIds = null, statuts = null, seuil = 8 } = {}) {
  const tous = db.prepare('SELECT * FROM mr').all();
  const mrs = tous.filter((m) => (!mrIds || mrIds.includes(m.id)) && (!statuts || statuts.includes(m.status)));
  const shaParMr = Object.fromEntries(tous.map((m) => [m.id, m.current_sha]));
  const verifs = verificationsParMr(mrIds || (statuts ? mrs.map((m) => m.id) : null), shaParMr);
  let epreuves = new Map();
  try { epreuves = resumeParMr(mrIds, shaParMr); } catch { epreuves = new Map(); }
  // Les critères de la session d'origine : la même lecture que l'écran de la session (une seule définition).
  let critMr = new Map();
  try { critMr = criteresParMr(mrs.filter((m) => !m.merged_at && !m.closed_seen)); } catch { critMr = new Map(); }
  const couverts = new Set([
    ...db.prepare('SELECT DISTINCT repo_id FROM verifier_repo').all().map((r) => r.repo_id),
    ...db.prepare('SELECT DISTINCT m.repo_id FROM verifier_group vg JOIN repo_group_member m ON m.group_id = vg.group_id').all().map((r) => r.repo_id),
  ]);
  /* LA NOTE QUE L'ÉCRAN AFFICHE : celle du rapport (`extractNote`, comme la liste), `review.note_value` à défaut.
     Une phrase « note 7 sous le seuil » à côté d'un 9,1 affiché ne se défendrait pas. */
  const lire = (p) => { try { return p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; } catch { return null; } };
  const voulus = new Set(mrs.map((m) => m.id));
  const notes = new Map();
  for (const r of db.prepare('SELECT mr_id, md_path, note_value FROM review').all()) {
    if (!voulus.has(r.mr_id)) continue;
    const n = extractNote(lire(r.md_path));
    notes.set(r.mr_id, n && n.value != null ? n.value : r.note_value);
  }
  const dernieres = new Map(db.prepare(`SELECT rv.mr_id, rv.compromised FROM review_version rv
    WHERE rv.version = (SELECT MAX(v2.version) FROM review_version v2 WHERE v2.mr_id = rv.mr_id)`).all().map((r) => [r.mr_id, r]));
  const brouillons = new Map(db.prepare('SELECT mr_id, COUNT(*) n FROM mr_comment_draft GROUP BY mr_id').all().map((r) => [r.mr_id, r.n]));
  const convergences = new Map();
  for (const c of db.prepare('SELECT id, mr_id, status, passes_done, max_passes, threshold, best_note, best_version, message FROM convergence_run ORDER BY id').all()) convergences.set(c.mr_id, c);
  const surveilles = new Map(db.prepare('SELECT key, status, status_category FROM jira_watch').all().map((w) => [String(w.key).toUpperCase(), w]));
  const out = new Map();
  for (const m of mrs) {
    /* La clé du ticket et son état : la règle de la liste (`/api/mrs`) — la surveillance, rafraîchie, prime sur
       l'état rangé à la découverte ; une clé dont la lecture a échoué ne compte pas. */
    const cle = m.ticket_jira_key ? (m.ticket_jira_error ? null : m.ticket_jira_key) : jira.ticketKey(m.title, m.source_branch);
    const w = surveilles.get(String(cle || '').toUpperCase());
    const aReview = notes.has(m.id);
    const note = notes.get(m.id);
    /* Des constats illisibles ne rendent jamais une merge request « prête » : le contrôle est alors tenu pour non
       abouti, ce qui laisse le verdict à « à décider » au mieux. Une MR ne fait pas tomber la liste des autres. */
    let c = { findings: [], outside: [], check: null };
    if (aReview) { try { c = constatsDe(m.id); } catch { c = { findings: [], outside: [], check: 'unverified' }; } }
    out.set(m.id, {
      closed: !!m.closed_seen, merged: !!m.merged_at, status: m.status,
      hasReview: aReview, note10: note == null ? null : Math.round(note * 100) / 10, seuil,
      reviewStale: !!(m.reviewed_sha && m.current_sha && m.reviewed_sha !== m.current_sha),
      compromised: !!(dernieres.get(m.id) || {}).compromised,
      hasConflicts: !!m.has_conflicts,
      ticketKey: cle || '', ticketCategory: (w && w.status_category) || m.ticket_jira_category || null, ticketStatus: (w && w.status) || m.ticket_jira_status || '',
      verifiable: couverts.has(m.repo_id), verifications: verifs.get(m.id) || [],
      findings: c.findings, outside: c.outside, findingsCheck: c.check,
      convergence: convergences.get(m.id) || null, drafts: brouillons.get(m.id) || 0,
      probe: epreuves.get(m.id) || null,
      criteres: critMr.get(m.id) || null,
    });
  }
  return out;
}

/** La décision de chaque merge request demandée. @returns {Map<number, object>} */
function pourMrs(o = {}) {
  const out = new Map();
  for (const [id, f] of faitsParMr(o)) out.set(id, { ...decider(f), outside: f.outside.length });
  return out;
}

/** Combien de merge requests de la file sont prêtes — le nombre du brief du matin. */
function nombrePretes(seuil) {
  const s = seuilDe(seuil);
  let n = 0;
  for (const f of faitsParMr({ seuil: s, statuts: ['to_review', 'reviewed'] }).values()) if (decider(f).verdict === 'ready') n += 1;
  return n;
}

module.exports = { VERDICTS, ETATS, etatConstat, decider, constatsDe, faitsParMr, pourMrs, nombrePretes };
