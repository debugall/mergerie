'use strict';
/* LE LIEN RÈGLE → CONSTAT.
 *
 * Chaque règle part dans le prompt avec un repère, `[R12]` ; l'agent le remet à la fin du titre du constat qu'elle
 * motive (`git/resolution.parseFindings` le lit et l'ôte). Le repère est l'id LOCAL de la règle — stable d'une passe à
 * l'autre, même quand la session de review reprend — ; ce qu'on enregistre est son uid, le même sur tous les postes.
 *
 * C'est une DÉCLARATION de l'agent, pas une preuve : elle sert à voir quelle règle parle et laquelle se trompe, jamais à
 * écarter un constat. Une règle que la passe n'a pas reçue n'est pas crue. */
const db = require('../db');

const repere = (regle) => `[R${regle.id}]`;
/** L'uid de chaque règle envoyée, par son id : ce que `parseFindings` attend pour reconnaître un repère. */
const index = (regles) => new Map(regles.map((r) => [r.id, r.uid]));

/* Une seconde écriture du même constat (la réécriture après contrôle) a pu perdre le repère : on le reprend du premier. */
function heriter(findings, avant) {
  const par = new Map(avant.filter((f) => f.rule_uid).map((f) => [f.fingerprint, f.rule_uid]));
  return findings.map((f) => (f.rule_uid || !par.has(f.fingerprint) ? f : { ...f, rule_uid: par.get(f.fingerprint) }));
}

const liste = (json) => { try { const l = JSON.parse(json || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };

/** Ce que chaque règle a donné : reviews qui l'ont reçue, constats rattachés (un par MR et empreinte, les réfutés par le
 *  contrôle compris), et parmi eux les écartés — réfutés par le contrôle, ou rejetés à la main. */
function mesures() {
  const out = new Map();
  const de = (uid) => out.get(uid) || out.set(uid, { reviews: 0, constats: new Set(), ecartes: new Set() }).get(uid);
  for (const v of db.prepare('SELECT mr_id, rules_json, findings_check_detail FROM review_version WHERE rules_json IS NOT NULL AND COALESCE(compromised, 0) = 0').all()) {
    for (const uid of new Set(liste(v.rules_json))) de(String(uid)).reviews += 1;
    let items = [];
    try { items = (JSON.parse(v.findings_check_detail || '{}') || {}).items || []; } catch { items = []; }
    for (const i of Array.isArray(items) ? items : []) {
      if (!i || typeof i.rule !== 'string' || i.verdict !== 'refuted' || i.repris) continue;
      de(i.rule).constats.add(`${v.mr_id}|${i.fingerprint}`);
      de(i.rule).ecartes.add(`${v.mr_id}|${i.fingerprint}`);
    }
  }
  for (const f of db.prepare(`SELECT DISTINCT f.mr_id, f.fingerprint, f.rule_uid,
      EXISTS (SELECT 1 FROM finding_rejection r WHERE r.mr_id = f.mr_id AND r.fingerprint = f.fingerprint AND (r.file = '' OR COALESCE(f.file, '') = '' OR r.file = f.file)) AS rejete
      FROM finding f WHERE f.rule_uid IS NOT NULL`).all()) {
    de(f.rule_uid).constats.add(`${f.mr_id}|${f.fingerprint}`);
    if (f.rejete) de(f.rule_uid).ecartes.add(`${f.mr_id}|${f.fingerprint}`);
  }
  return new Map([...out].map(([uid, m]) => [uid, { reviews: m.reviews, findings: m.constats.size, dismissed: m.ecartes.size }]));
}

/** La règle d'un constat, pour l'écran : son nom et son texte ; `gone` quand elle a été supprimée depuis. */
function decrire() {
  const par = new Map(db.prepare('SELECT uid, id, label, content FROM review_rule').all().map((r) => [r.uid, r]));
  return (uid) => {
    if (!uid) return null;
    const r = par.get(uid);
    return r ? { id: r.id, label: r.label || '', content: r.content } : { gone: true };
  };
}

module.exports = { repere, index, heriter, mesures, decrire };
