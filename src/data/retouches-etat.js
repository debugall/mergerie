'use strict';
/* L'ÉTAT PARTAGEABLE DU RELEVÉ D'INTENTION D'UNE MERGE REQUEST (`mr.intent_edits_json`, `review/retouches-intention.js`).

   Deux postes l'écrivent : celui qui pousse une correction ajoute des lignes, celui qui fait la revue les solde. Un
   effacement (`NULL`) ne se fusionne pas — un fichier venu d'un poste plus ancien, ou écrit avant mon push, remettait à
   rien ce que la revue suivante devait recevoir. Un solde PAR DATE non plus : l'horloge d'un autre poste (ou un fichier
   partagé retouché) pouvait solder d'avance des lignes qu'aucune revue n'avait lues. D'où un solde PAR IDENTITÉ :
   - chaque ligne porte `at`, l'instant où elle a été relevée ; avec son fichier, son numéro et son texte, il fait son
     IDENTITÉ (`cle`) — la même ligne retirée à nouveau plus tard est une autre ligne ;
   - solder ajoute à `soldees` les clés des lignes que la revue a REÇUES, et seulement elles ; une ligne relevée pendant
     la revue, ou arrivée d'un autre poste après, reste pour la suivante ;
   - deux états se fusionnent par l'union des lignes et l'union des soldes : dans n'importe quel ordre, sur n'importe
     quel poste, le résultat est le même. Aucune date n'est comparée à une autre pour décider de ce qui tombe.
   Borné : 40 lignes, les plus ANCIENNES (ce que la première correction a retiré compte autant), quel que soit leur
   genre ; au-delà, `tronque` le dit à la revue, jusqu'à ce qu'une revue l'ait lu. 200 clés soldées au plus : une clé
   oubliée ne peut que faire relire une ligne déjà lue — du bruit, jamais un silence.
   Pur, sans base : le registre du partage et le relevé s'en servent tous les deux. */
const crypto = require('node:crypto');

const GENRES = ['tests', 'commentaires', 'docs'];
const MAX_LIGNES = 40;
const MAX_SOLDEES = 200;
const instant = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
const cle = (l) => `${l.fichier}\u0000${l.ligne}\u0000${l.texte}\u0000${l.at || ''}`;
const jeton = (t) => `tronque:${t}`;

/** Un état relu champ par champ (objet ou JSON, d'ici ou d'un autre poste), ou null s'il n'y a ni ligne ni solde. */
function normaliser(v) {
  let o = v;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch { return null; } }
  if (!o || typeof o !== 'object') return null;
  const soldees = [...new Set((Array.isArray(o.soldees) ? o.soldees : []).filter((k) => typeof k === 'string').map((k) => k.slice(0, 1000)))].slice(-MAX_SOLDEES);
  const dejaLues = new Set(soldees);
  const vues = new Set();
  const toutes = [];
  for (const g of GENRES) {
    for (const l of Array.isArray(o[g]) ? o[g] : []) {
      if (!l || typeof l.fichier !== 'string' || typeof l.texte !== 'string') continue;
      const ligne = Number(l.ligne);
      const x = { fichier: l.fichier.slice(0, 500), ligne: Number.isInteger(ligne) && ligne > 0 ? ligne : null, texte: l.texte.slice(0, 200), at: instant(l.at) };
      const k = cle(x);
      if (dejaLues.has(k) || vues.has(k)) continue;
      vues.add(k); toutes.push({ g, x, k });
    }
  }
  /* Les plus anciennes d'abord ; une date à venir (horloge d'un autre poste) compte pour « maintenant », sans changer
     l'identité de la ligne ; à date égale, la clé départage — le même ordre sur tous les postes. */
  const maintenant = new Date().toISOString();
  const rang = (e) => (e.x.at ? (e.x.at > maintenant ? maintenant : e.x.at) : '');
  toutes.sort((a, b) => (rang(a) < rang(b) ? -1 : rang(a) > rang(b) ? 1 : a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  const gardees = toutes.slice(0, MAX_LIGNES);
  const ecartees = toutes.slice(MAX_LIGNES).map((e) => e.k).sort();
  let tronque = typeof o.tronque === 'string' && o.tronque ? o.tronque.slice(0, 64) : null;
  if (tronque && dejaLues.has(jeton(tronque))) tronque = null;
  // Un identifiant tiré de ce qui a été écarté : le même sur deux postes qui écartent la même chose.
  if (ecartees.length) {
    const neuf = crypto.createHash('sha256').update(ecartees.join('\u0001')).digest('hex').slice(0, 16);
    if (!dejaLues.has(jeton(neuf)) && (!tronque || neuf > tronque)) tronque = neuf;
  }
  const out = { tests: [], commentaires: [], docs: [], n: gardees.length, soldees, tronque };
  for (const e of gardees) out[e.g].push(e.x);
  return out.n || soldees.length || tronque ? out : null;
}

/** Deux états en un : union des lignes, union des soldes, le plus grand identifiant de troncature non soldé. */
function fusionnerEtats(a, b) {
  const x = normaliser(a); const y = normaliser(b);
  if (!x) return y;
  if (!y) return x;
  const out = { soldees: [...x.soldees, ...y.soldees.filter((k) => !x.soldees.includes(k))] };
  for (const g of GENRES) out[g] = [...x[g], ...y[g]];
  const soldes = new Set(out.soldees);
  out.tronque = [x.tronque, y.tronque].filter((t) => t && !soldes.has(jeton(t))).sort().pop() || null;
  return normaliser(out);
}

/** Ce qu'une revue qui lit cet état doit solder : la clé de chaque ligne reçue, et la troncature qu'elle a vue. */
function clesLues(v) {
  const e = normaliser(v);
  if (!e) return [];
  return [...GENRES.flatMap((g) => e[g].map(cle)), ...(e.tronque ? [jeton(e.tronque)] : [])];
}

/** Solder : ces clés rejoignent `soldees`, et les lignes qu'elles désignent tombent. Rien d'autre ne bouge. */
function solderEtat(v, cles) {
  const e = normaliser(v) || { tests: [], commentaires: [], docs: [], soldees: [], tronque: null };
  const lues = (cles || []).filter((k) => typeof k === 'string' && !e.soldees.includes(k));
  if (!lues.length) return normaliser(e);
  return normaliser({ ...e, soldees: [...e.soldees, ...lues] });
}

module.exports = { MAX_LIGNES, normaliser, fusionnerEtats, clesLues, solderEtat };
