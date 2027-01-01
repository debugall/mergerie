'use strict';
/* L'ÉTAT PARTAGEABLE DU RELEVÉ D'INTENTION D'UNE MERGE REQUEST (`mr.intent_edits_json`, `review/retouches-intention.js`).

   Deux postes l'écrivent : celui qui pousse une correction ajoute des lignes, celui qui fait la revue les solde. Un
   effacement (`NULL`) ne se fusionne pas — un fichier venu d'un poste plus ancien, ou écrit avant mon push, remettait à
   rien ce que la revue suivante devait recevoir, et le garde-fou se taisait. D'où :
   - chaque ligne porte `at`, l'instant où elle a été relevée ;
   - solder n'efface pas : il pose `solde`, l'instant où une revue a LU le relevé ; une ligne relevée avant tombe, une
     ligne relevée pendant ou après la revue reste pour la suivante ;
   - deux états se fusionnent par l'union des lignes et le plus récent des `solde` — dans n'importe quel ordre, sur
     n'importe quel poste, le résultat est le même.
   Une ligne sans `at` (relevée avant ce format) tombe dès qu'un solde existe. Les horloges des postes ne sont pas
   synchronisées : une ligne relevée chez un collègue quelques secondes avant une revue ici, et arrivée après elle, peut
   tomber sans avoir été lue — la fenêtre d'une synchro, contre un effacement qui perdait tout.
   Pur, sans base : le registre du partage et le relevé s'en servent tous les deux. */

const GENRES = ['tests', 'commentaires', 'docs'];
const MAX_LIGNES = 40;
const instant = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

/** Un état relu champ par champ (objet ou JSON, d'ici ou d'un autre poste), ou null s'il n'y a ni ligne ni solde. */
function normaliser(v) {
  let o = v;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch { return null; } }
  if (!o || typeof o !== 'object') return null;
  const solde = instant(o.solde);
  const out = { tests: [], commentaires: [], docs: [], n: 0, solde };
  for (const g of GENRES) {
    for (const l of Array.isArray(o[g]) ? o[g] : []) {
      if (out.n >= MAX_LIGNES || !l || typeof l.fichier !== 'string' || typeof l.texte !== 'string') continue;
      const at = instant(l.at);
      if (solde && (!at || at <= solde)) continue;
      const ligne = Number(l.ligne);
      out[g].push({ fichier: l.fichier.slice(0, 500), ligne: Number.isInteger(ligne) && ligne > 0 ? ligne : null, texte: l.texte.slice(0, 200), at });
      out.n += 1;
    }
  }
  return out.n || solde ? out : null;
}

/** Deux états en un : union des lignes (une ligne vue deux fois garde son `at` le plus récent), solde le plus récent. */
function fusionnerEtats(a, b) {
  const x = normaliser(a); const y = normaliser(b);
  if (!x) return y;
  if (!y) return x;
  const solde = [x.solde, y.solde].filter(Boolean).sort().pop() || null;
  const out = { tests: [], commentaires: [], docs: [], solde };
  for (const g of GENRES) {
    const parCle = new Map();
    for (const l of [...x[g], ...y[g]]) {
      const cle = `${l.fichier}\u0000${l.ligne}\u0000${l.texte}`;
      const deja = parCle.get(cle);
      if (!deja || (l.at && (!deja.at || l.at > deja.at))) parCle.set(cle, l);
    }
    out[g] = [...parCle.values()];
  }
  return normaliser(out);
}

module.exports = { MAX_LIGNES, normaliser, fusionnerEtats };
