'use strict';
/* LES ANCIENS CONSTATS, RELUS DANS LE CODE.
 *
 * Un constat de la passe d'avant que la nouvelle review ne signale plus n'est pas pour autant corrigé : elle a pu
 * l'oublier, ou le dire autrement. Git dit si le code a changé à cet endroit ; il ne dit pas si le défaut est
 * parti. On pose donc la question au CONTRÔLEUR (`controle-constats.js`), dans l'appel qu'il fait déjà : un appel
 * à lui seul seulement quand la passe n'a aucun constat à contrôler.
 *
 * L'IA PEUT ROUVRIR UN CONSTAT, JAMAIS LE RÉSOUDRE. « Toujours là » le garde persistant, « le même que le n° 2 »
 * rend le n° 2 persistant ; « corrigé » ne fait que confirmer ce que git a établi (`git/resolution.js`). Sans
 * réponse lisible, rien ne change. Bloquants et majeurs seulement. Ce module ne lance rien. */
const db = require('../db');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const { refermer } = require('../core/bloc');
const resolution = require('../git/resolution');
const rejets = require('./rejets');
const decisionsChantier = require('../notes/chantiers-decisions');
const { estConstatSecurite } = require('./securite');
const { cheminNet, START, END } = require('./controle-constats');

const GRAVES = new Set(['blocker', 'major']);
const VERDICTS = ['fixed', 'present', 'unsure'];
const rang = (f) => { const i = ['blocker', 'major', 'minor', 'info'].indexOf(f.severity); return i === -1 ? 9 : i; };
const MAX = 30;   // au-delà, les suivants gardent ce que git en dit
const uneLigne = (x, max) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, max);
const lieu = (f) => (f.file ? `${uneLigne(f.file, 300)}${f.line ? `:${f.line}` : ''}` : '—');

/* Retire les constats écartés, par (empreinte, fichier) : la même empreinte dans un autre fichier est un autre constat. */
const cleConstat = (f) => `${f.fingerprint}\u0000${f.file || ''}`;
function sansEcartes(findings, ecartes) {
  const ex = new Set(ecartes.map(cleConstat));
  return findings.filter((f) => !ex.has(cleConstat(f)));
}

/** Les constats encore suivis à la fin de la passe `version`, tels qu'enregistrés. */
function suivis(mrId, version) {
  return db.prepare(`SELECT fingerprint, file, line, severity, title, status, recheck, recheck_reason, rule_uid
    FROM finding WHERE mr_id = ? AND version = ? AND status != 'resolved'`).all(mrId, version);
}

/** Les constats de la passe d'avant, recalés sur le nouveau code et sans ceux qu'un humain a écartés. */
async function precedents({ cwd, mrId, prevV, newSha }) {
  if (!prevV) return [];
  let previous = suivis(mrId, prevV.version);
  /* UN CONSTAT ÉCARTÉ (rejeté à la main, ou par une décision du chantier) n'est pas « résolu » : il sort
     de la comparaison, sinon le bandeau le compterait corrigé alors que personne n'a touché au code. */
  try {
    previous = sansEcartes(previous, [...rejets.ecartes(mrId, previous), ...decisionsChantier.ecartes(mrId, previous)]);
  } catch { /* jamais au prix du suivi */ }
  // Après les écartés : ils sont retenus sous l'ancien chemin.
  return resolution.recaler({ cwd, previous, oldSha: prevV.reviewed_sha, newSha });
}

/** Ceux à faire relire : graves, absents de la nouvelle passe, dans un fichier que la MR touche encore. */
function aRelire(previous, current, fichiersMr) {
  const redits = new Set(current.map((f) => f.fingerprint));
  const dans = new Set([...(fichiersMr || [])].map(cheminNet));
  return previous.filter((f) => GRAVES.has(f.severity) && !redits.has(f.fingerprint) && (f.recheck !== 'fixed' || f.touche)   // confirmé, mais le code y a changé depuis : à relire
    && !estConstatSecurite(f)   // la passe sécurité, qui suit, dira elle-même ce qu'elle revoit
    && (!f.file || !dans.size || dans.has(cheminNet(f.file)))).slice(0, MAX);
}

/** Ce qu'on ajoute au prompt du contrôleur — ou tout son prompt, quand il n'a rien d'autre à contrôler. */
function prompt({ anciens, seuls, nonce, diffRel, linesRel }) {
  const liste = anciens.map((f, i) => `A${i + 1}. [${f.severity}] ${lieu(f)} — ${uneLigne(f.title, 300)}`).join('\n');
  const corps = t('review.old.prompt', { list: nonFiable(t('review.old.label'), liste), diff: diffRel, lines: linesRel });
  const bloc = seuls
    ? t('review.old.prompt-alone', { start: START(nonce), end: END(nonce) })
    : t('review.old.prompt-joined', { n: anciens.length });
  return `${corps}\n\n${bloc}`;
}

/** Les réponses `A1 | fixed | raison` du bloc ; `A1 | same 2 | …` : le constat n° 2 de la nouvelle passe dit la même
 *  chose (`meme` = son empreinte). Illisible, en double ou hors liste : ignoré. `null` sans bloc. */
function lire(texte, nonce, anciens, aControler = []) {
  const s = refermer(texte, 'VERDICTS', nonce);
  const debut = s.lastIndexOf(START(nonce));
  const fin = debut === -1 ? -1 : s.indexOf(END(nonce), debut);
  if (fin === -1) return null;
  const out = new Map();
  for (const brut of s.slice(debut + START(nonce).length, fin).split('\n')) {
    const parts = brut.split('|').map((x) => x.trim());
    const num = /^#?A(\d+)$/i.exec(parts[0]);
    const f = num && anciens[Number(num[1]) - 1];
    if (!f || parts.length < 2 || out.has(f.fingerprint)) continue;
    const dit = parts[1].toLowerCase();
    const raison = uneLigne(parts.slice(2).join(' | '), 400);
    const m = /^same\s+#?(\d+)$/.exec(dit);
    const double = m && aControler[Number(m[1]) - 1];
    if (double) out.set(f.fingerprint, { verdict: 'same', meme: double.fingerprint, raison });
    else if (VERDICTS.includes(dit)) out.set(f.fingerprint, { verdict: dit, raison });
  }
  return out;
}

const avec = (anciens, relus, verdict) => anciens.filter((f) => (relus.get(f.fingerprint) || {}).verdict === verdict);

/** La consigne de réécriture : remettre au rapport ce qui est toujours là. Vide s'il n'y a rien à remettre. */
function promptRevision(anciens, relus) {
  const la = avec(anciens, relus, 'present');
  if (!la.length) return '';
  const lignes = la.map((f) => `- [${f.severity}] ${lieu(f)} — ${uneLigne(f.title, 300)} : ${relus.get(f.fingerprint).raison}`).join('\n');
  return `\n\n${t('review.old.revision', { list: nonFiable(t('review.old.label'), lignes) })}`;
}

/** La partie « constats des reviews précédentes » de la section de contrôle. `controle.section` en retire les fractions. */
function section(anciens, relus) {
  const out = [];
  for (const [verdict, titre] of [['present', 'review.old.section.present'], ['fixed', 'review.old.section.fixed'], ['same', 'review.old.section.same'], ['unsure', 'review.old.section.unsure']]) {
    const l = avec(anciens, relus, verdict);
    if (!l.length) continue;
    out.push('', `**${t(titre)}**`, '');
    for (const f of l) {
      const raison = relus.get(f.fingerprint).raison;
      out.push(`- ${f.file ? `\`${lieu(f)}\` — ` : ''}${uneLigne(f.title, 300)}${raison ? ` — _${raison}_` : ''}`);
    }
  }
  return out;
}

/** Pose les réponses sur les lignes du suivi (`resolution.diffFindings`, avant ses comptes). */
function appliquer(rows, relus) {
  /* Une confirmation d'avant ne vaut que tant que le code n'a pas changé là (sinon git vient de dire « résolu » sur un
     code que personne n'a relu) ; « toujours là » ou « ne sait pas » ne valaient que pour leur passe. */
  const reprise = (r) => (r.recheck && (r.recheck !== 'fixed' || r.status === 'resolved') ? { ...r, recheck: null, recheck_reason: null } : r);
  if (!relus || !relus.size) return rows.map(reprise);
  const courants = new Map(rows.filter((r) => r.status === 'new' || r.status === 'persistent').map((r) => [r.fingerprint, r]));
  const doubles = new Set();
  const out = [];
  for (const r of rows) {
    const v = courants.has(r.fingerprint) ? null : relus.get(r.fingerprint);
    if (!v) { out.push(reprise(r)); continue; }
    /* Dit autrement : le nouveau constat EST l'ancien. Si la réécriture l'a retiré ou renommé, on ne sait plus : git
       décide. MAIS UN BLOQUANT NE SORT PAS DERRIÈRE UN MINEUR : moins grave, ou dans un autre fichier, le nouveau ne le
       remplace pas — l'ancien reste ouvert à côté, puisque le contrôleur dit le défaut toujours là. */
    if (v.verdict === 'same') {
      const n = courants.get(v.meme);
      if (!n) { out.push(reprise(r)); continue; }
      if (rang(n) <= rang(r) && cheminNet(n.file) === cheminNet(r.file)) { doubles.add(v.meme); continue; }
      out.push({ ...r, status: 'persistent', recheck: 'present', recheck_reason: v.raison || null });
      continue;
    }
    out.push({ ...r, status: v.verdict === 'present' ? 'persistent' : r.status, recheck: v.verdict, recheck_reason: v.raison || null });
  }
  return out.map((r) => (doubles.has(r.fingerprint) && r.status === 'new' ? { ...r, status: 'persistent' } : r));
}

module.exports = { VERDICTS, sansEcartes, suivis, precedents, aRelire, prompt, lire, promptRevision, section, appliquer };
