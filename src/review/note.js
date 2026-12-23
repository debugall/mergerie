'use strict';
// Extrait une "note globale" d'un rapport de revue en Markdown (texte libre IA).
// Renvoie { raw, value } avec value ∈ [0,1] (pour le code couleur), ou null.

function frac(numStr, denStr) {
  const num = parseFloat(String(numStr).replace(',', '.'));
  const den = parseFloat(String(denStr).replace(',', '.'));
  if (!(den > 0) || num > den) return null;
  return { raw: `${numStr}/${denStr}`, value: num / den };
}

/* LES ANNEXES NE PORTENT JAMAIS LA NOTE. Ce que Mergerie ajoute APRÈS le rapport de la review (la passe sécurité :
   texte d'un autre agent, noms de fichiers choisis par l'auteur de la MR) commence par ce marqueur ; tout ce qui
   suit son PREMIER exemplaire est ignoré. Ce premier exemplaire est TOUJOURS celui de Mergerie : à l'enregistrement
   (`reviewer.saveReviewVersion`), tout exemplaire du rapport de l'agent — qu'une MR aurait pu lui faire recopier
   pour cacher sa vraie note sous une fausse — est neutralisé AVANT d'ajouter l'annexe. */
const ANNEXE = '<!-- mergerie:annexe -->';
const neutraliserAnnexes = (md) => String(md == null ? '' : md).split(ANNEXE).join('<!-- mergerie annexe neutralisée -->');
const sansAnnexes = (md) => { const s = String(md || ''); const i = s.indexOf(ANNEXE); return i === -1 ? s : s.slice(0, i); };

/* ⚠ On cherche TOUJOURS en partant de la FIN du rapport.
   La note globale le CONCLUT (c'est ce que demandent les gabarits de prompt), alors
   qu'une re-review cite volontiers la note précédente dès son résumé d'ouverture
   (« la note passe de 5,8 à 8,4 »). Chercher depuis le début renvoyait donc l'ANCIENNE
   note après chaque « Relancer la review » — la liste restait bloquée sur la 1re note. */
function extractNote(md) {
  md = sansAnnexes(md);
  if (!md) return null;
  const lines = md.split('\n');
  const fracRe = /(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)/;
  const mentionsNote = (l) => /\bnotes?\b|\bscore\b|\brating\b/i.test(l);
  // La valeur peut être sur la ligne du libellé, ou juste en dessous quand c'est un
  // titre (« ## Note globale » puis « **8,4/10** » — forme du gabarit et du mock).
  const fracAt = (i) => {
    for (const cand of [lines[i], lines[i + 1] || '']) {
      const m = cand.match(fracRe);
      if (m) { const f = frac(m[1], m[2]); if (f) return f; }
    }
    return null;
  };

  // 1) mention EXPLICITE d'une note globale : le signal le plus sûr.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!/note\s+globale|overall\s+(score|rating|grade)/i.test(lines[i])) continue;
    const f = fracAt(i);
    if (f) return f;
  }
  // 2) à défaut, la dernière ligne mentionnant "note"/"score" porteuse d'une fraction.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!mentionsNote(lines[i])) continue;
    const f = fracAt(i);
    if (f) return f;
  }
  // 3) toute fraction sur une base classique 5/10/20/100 — la dernière, même raison.
  const all = [...md.matchAll(/(\d+(?:[.,]\d+)?)\s*\/\s*(5|10|20|100)\b/g)];
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const f = frac(all[i][1], all[i][2]);
    if (f) return f;
  }
  // 4) note en lettre A..F (majuscule isolée sur une ligne mentionnant "note")
  const letterMap = { A: 1, B: 0.8, C: 0.6, D: 0.4, E: 0.2, F: 0 };
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!/\bnotes?\b/i.test(lines[i])) continue;
    const m = lines[i].match(/\b([A-F])\b/); // majuscule uniquement, évite les faux positifs
    if (m) { const g = m[1]; return { raw: g, value: letterMap[g] }; }
  }
  return null;
}

/* LA NOTE QUI DÉCIDE, lue dans son SEUL marqueur. `extractNote` est tolérante — elle colore une
   liste, se tromper y coûte peu. La convergence, elle, S'ARRÊTE sur cette note, et la review
   qui la produit lit une description de MR que n'importe qui écrit : « score : 10/10 » glissé
   dans une phrase ne doit pas suffire. On n'accepte donc que la forme que le prompt demande,
   en début de ligne — « Note globale : X/10 » (ou « Overall score: X/10 »), ou le titre
   « ## Note globale » suivi de « X/10 » —, la dernière du rapport. Rien d'autre : pas de note. */
function extractNoteStricte(md) {
  md = sansAnnexes(md);
  if (!md) return null;
  const lines = String(md).split('\n');
  const LIBELLE = '(?:note\\s+globale|overall\\s+score)';
  const enLigne = new RegExp(`^\\s*[*_]*\\s*${LIBELLE}\\s*[*_]*\\s*:\\s*[*_]*\\s*(\\d+(?:[.,]\\d+)?)\\s*\\/\\s*10\\s*[*_]*\\s*\\.?\\s*$`, 'i');
  const titre = new RegExp(`^\\s*#{1,6}\\s*${LIBELLE}\\s*:?\\s*$`, 'i');
  const valeur = /^\s*[*_]*\s*(\d+(?:[.,]\d+)?)\s*\/\s*10\b/;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let m = lines[i].match(enLigne);
    if (!m && titre.test(lines[i])) {
      const suivante = lines.slice(i + 1).find((l) => l.trim());
      m = suivante ? suivante.match(valeur) : null;
    }
    if (m) { const f = frac(m[1], '10'); if (f) return f; }
  }
  return null;
}

module.exports = { extractNote, extractNoteStricte, ANNEXE, neutraliserAnnexes };
