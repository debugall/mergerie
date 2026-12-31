'use strict';
/* L'ÉPREUVE DU VÉRIFICATEUR — la partie qui DÉCIDE, sans base ni disque : quelles lignes peuvent être cassées, ce
   que l'agent a proposé, ce qui en est joué, ce que chaque run veut dire, et le chiffre. Tout ce qui vient de la MR
   ou de l'agent arrive ici comme une donnée non fiable : on lit, on borne, on refuse — jamais on ne suit. */
const crypto = require('node:crypto');
const { neutraliser } = require('../core/nonfiable');
const { deltaImputable } = require('./verify');

const MAX_APRES = 300;
const MAX_LIGNES_LUES = 50;
const MAX_LU = 2000;
const PLAFOND_MIN_MS = 10 * 60 * 1000;
const FACTEUR_PLAFOND = 6;

const START = (nonce) => `<<<PROBE ${nonce}`;
const END = (nonce) => `PROBE ${nonce}>>>`;

/* L'empreinte d'une ligne pour la mémoire des lignes écartées : le fichier et le contenu normalisé (bords retirés,
   suites d'espaces réduites à un) — pas le numéro, qui bouge au moindre ajout au-dessus. */
function cleLigne(fichier, avant) {
  const norme = String(avant == null ? '' : avant).trim().replace(/\s+/g, ' ');
  return crypto.createHash('sha256').update(`${String(fichier || '')}\u0000${norme}`).digest('hex');
}

/* Une ligne d'un texte, sans sa fin de ligne ; `null` hors du fichier. */
function lireLigne(contenu, n) {
  if (contenu == null || !Number.isInteger(n) || n < 1) return null;
  const lignes = String(contenu).split('\n');
  // Un fichier qui finit par `\n` a une dernière « ligne » vide qui n'en est pas une.
  const total = lignes.length - (lignes[lignes.length - 1] === '' ? 1 : 0);
  if (n > total) return null;
  return lignes[n - 1].replace(/\r$/, '');
}

/* Remplace la ligne `n` par `apres`, en gardant SA fin de ligne (`\r\n` ou `\n`, ou aucune pour la dernière). */
function remplacerLigne(contenu, n, apres) {
  const lignes = String(contenu).split('\n');
  if (!Number.isInteger(n) || n < 1 || n > lignes.length) return null;
  const cr = /\r$/.test(lignes[n - 1]) ? '\r' : '';
  lignes[n - 1] = `${apres}${cr}`;
  return lignes.join('\n');
}

/**
 * Les lignes qu'une cassure peut viser : ajoutées ou modifiées par la MR (`old_line === null` dans
 * `lignesAncrables`), dans un fichier de code, non vides, hors des lignes écartées.
 * @param {Map<string, Map<number, { old_line: number|null }>>} ancrables
 * @param {{ classe: (f: string) => string, contenu: (f: string, n: number) => string|null, ecartees?: Set<string> }} o
 * @returns {Map<string, Set<number>>}
 */
function lignesCandidates(ancrables, { classe, contenu, ecartees = new Set() }) {
  const out = new Map();
  for (const [fichier, lignes] of ancrables || []) {
    if (classe(fichier) !== 'code') continue;
    for (const [n, info] of lignes) {
      if (!info || info.old_line !== null) continue;
      const texte = contenu(fichier, n);
      if (texte == null || !texte.trim()) continue;
      if (ecartees.has(cleLigne(fichier, texte))) continue;
      if (!out.has(fichier)) out.set(fichier, new Set());
      out.get(fichier).add(n);
    }
  }
  return out;
}

/* Un chemin relatif sûr : ni absolu, ni `..`, ni octet nul, ni barre oblique inverse en tête. */
const cheminSur = (f) => typeof f === 'string' && f.length > 0 && f.length <= 500 && !f.includes('\0')
  && !/^([/\\]|[A-Za-z]:)/.test(f) && !f.split(/[/\\]/).includes('..');

/**
 * La réponse de l'agent : son bloc à nonce, une ligne JSON par cassure. Rend `null` (rien de jouable : bloc absent,
 * nonce différent, bloc vide, aucune ligne lisible) ou `{ propositions, illisibles }`.
 */
function lireProposition(texte, nonce) {
  const s = String(texte || '');
  const debut = s.lastIndexOf(START(nonce));
  if (debut === -1) return null;
  const fin = s.indexOf(END(nonce), debut);
  if (fin === -1) return null;
  const lignes = s.slice(debut + START(nonce).length, fin).split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lignes.length) return null;
  const propositions = [];
  let illisibles = 0;
  for (const brut of lignes.slice(0, MAX_LIGNES_LUES)) {
    let o;
    try { o = JSON.parse(brut); } catch { illisibles += 1; continue; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) { illisibles += 1; continue; }
    const regle = o.rule == null ? '' : o.rule;
    if (!cheminSur(o.file) || !Number.isInteger(o.line) || o.line < 1
      || typeof o.before !== 'string' || o.before.length > MAX_LU
      || typeof o.after !== 'string' || o.after.length > MAX_LU
      || typeof regle !== 'string') { illisibles += 1; continue; }
    propositions.push({ file: o.file, line: o.line, before: o.before, after: o.after, rule: neutraliser(regle.slice(0, 200)) });
  }
  if (!propositions.length) return null;
  return { propositions, illisibles };
}

/**
 * Le contrôle mécanique : une proposition n'est jouée que si tout tient.
 * @param {{ file: string, line: number, before: string, after: string, rule: string }[]} propositions
 * `fichiers` : tous les fichiers du diff (par défaut, ceux qui ont une ligne candidate).
 * @param {{ candidates: Map<string, Set<number>>, fichiers?: Set<string>, contenu: (f: string, n: number) => string|null,
 *   classe: (f: string) => string, ecartees?: Set<string>, plafond: number, maxApres?: number }} ctx
 */
function controlerPropositions(propositions, ctx) {
  const maxApres = ctx.maxApres || MAX_APRES;
  const ecartees = ctx.ecartees || new Set();
  const acceptees = [];
  const refusees = [];
  const prises = new Set();
  const fichiersDuDiff = ctx.fichiers || new Set(ctx.candidates.keys());
  for (const p of propositions || []) {
    const refus = (raison) => refusees.push({ ...p, raison });
    const avant = String(p.before).replace(/\r$/, '');
    const apres = String(p.after);
    if (!fichiersDuDiff.has(p.file)) { refus('fichier-hors-diff'); continue; }
    const classe = ctx.classe(p.file);
    if (classe === 'test') { refus('fichier-test'); continue; }
    if (classe === 'neutre') { refus('fichier-neutre'); continue; }
    if (ecartees.has(cleLigne(p.file, avant))) { refus('deja-ecartee'); continue; }
    if (!ctx.candidates.has(p.file) || !ctx.candidates.get(p.file).has(p.line)) { refus('ligne-hors-diff'); continue; }
    const reel = ctx.contenu(p.file, p.line);
    if (reel == null || reel !== avant) { refus('avant-different'); continue; }
    if (/[\r\n]/.test(apres)) { refus('apres-multiligne'); continue; }
    if (apres === avant) { refus('apres-identique'); continue; }
    if (apres.replace(/\s+/g, '') === avant.replace(/\s+/g, '')) { refus('apres-espaces'); continue; }
    if (apres.length > maxApres) { refus('apres-trop-long'); continue; }
    const cle = `${p.file}\u0000${p.line}`;
    if (prises.has(cle)) { refus('doublon-ligne'); continue; }
    if (acceptees.length >= ctx.plafond) { refus('plafond'); continue; }
    prises.add(cle);
    acceptees.push({ ...p, before: avant, after: apres });
  }
  return { acceptees, refusees };
}

/**
 * Les trois listes d'une épreuve, tirées des commandes du vérificateur sans le modifier : `montage` (jusqu'à la
 * dernière commande de dépôt comprise, joué au témoin), `depot` (les seules commandes de dépôt, à chaque cassure),
 * `demontage` (les « une fois » après la dernière commande de dépôt, joué une fois à la fin). `auMilieu` : les
 * « une fois » placées entre deux commandes de dépôt, jouées au témoin seulement.
 */
function decouperCommandes(commandes) {
  const liste = (commandes || []).filter((c) => c && c.command);
  let derniere = -1;
  liste.forEach((c, i) => { if (c.scope !== 'global') derniere = i; });
  const premiere = liste.findIndex((c) => c.scope !== 'global');
  return {
    montage: derniere === -1 ? liste.slice() : liste.slice(0, derniere + 1),
    depot: liste.filter((c) => c.scope !== 'global'),
    demontage: derniere === -1 ? [] : liste.slice(derniere + 1),
    auMilieu: premiere === -1 ? [] : liste.slice(premiere, derniere + 1).filter((c) => c.scope === 'global'),
  };
}

/**
 * Ce que dit un run avec la cassure. `resultat` : ce que rend `lancerCommandes` (`{ erreur }` ou `{ run }`).
 * `extra` : `{ arrete, delai }` — l'appelant sait si le job a été arrêté ou si le délai a coupé le run.
 * Dans le doute, `invalid` : un chiffre sous-estimé vaut mieux qu'un chiffre contestable.
 *
 * UNE DÉTECTION, C'EST UN TEST QUE LE TÉMOIN A VU VERT SOUS LE MÊME NOM (`temoin.passed`). Une cassure qui ne compile
 * pas fait tomber le chargement d'un fichier de test, et le runner rapporte un « test » au nom du fichier : aucun test
 * n'a rien vu. Un rouge sous un nom inconnu du témoin est donc `invalid` (`unknown-test`), jamais une détection.
 */
function classerCassure(temoin, resultat, instables = [], extra = {}) {
  if (extra.arrete) return { outcome: 'invalid', reason: 'stopped', failed: [] };
  if (!resultat || resultat.erreur || !resultat.run) return { outcome: 'invalid', reason: extra.delai ? 'timeout' : 'crash', failed: [] };
  const run = resultat.run;
  if (run.status === 'pass') return { outcome: 'undetected', reason: null, failed: [] };
  if (!['tap', 'junit', 'mixte'].includes(run.detail_source)) return { outcome: 'invalid', reason: 'no-named-test', failed: [] };
  const flaky = new Set((instables || []).map((x) => (typeof x === 'string' ? x : x && x.test)).filter(Boolean));
  const vusVerts = new Set((temoin && temoin.passed) || []);
  const nouveaux = deltaImputable(temoin, run).filter((f) => f && f.test);
  const connus = nouveaux.filter((f) => vusVerts.has(f.test));
  const tenus = connus.filter((f) => !flaky.has(f.test));
  if (tenus.length) return { outcome: 'detected', reason: null, failed: tenus.map((f) => f.test).slice(0, 20) };
  if (connus.length) return { outcome: 'invalid', reason: 'flaky-only', failed: [] };
  if (nouveaux.length) return { outcome: 'invalid', reason: 'unknown-test', failed: [] };
  return { outcome: 'invalid', reason: 'no-named-test', failed: [] };
}

/* Le chiffre : détectées sur (détectées + non détectées), moins les non détectées dont la ligne est écartée. Les
   invalides, refusées et non jouées n'y entrent jamais. */
function chiffre(items, ecartees = new Set()) {
  let detectees = 0;
  let total = 0;
  for (const it of items || []) {
    if (it.outcome === 'detected') { detectees += 1; total += 1; } else if (it.outcome === 'undetected' && !ecartees.has(it.line_key)) total += 1;
  }
  return { detectees, total };
}

/* L'estimation avant lancement : la durée du run de tête de la vérification de référence × (cassures + témoin), et
   le plafond de durée totale (6 × cette durée, au moins 10 min). */
function estimer(dureeMs, max) {
  const d = Math.max(0, Number(dureeMs) || 0);
  return { estimation_ms: d * (Math.max(1, Number(max) || 1) + 1), plafond_ms: Math.max(PLAFOND_MIN_MS, FACTEUR_PLAFOND * d) };
}

module.exports = {
  MAX_APRES, START, END, cleLigne, lireLigne, remplacerLigne, lignesCandidates, lireProposition, controlerPropositions,
  decouperCommandes, classerCassure, chiffre, estimer,
};
