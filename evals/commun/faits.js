'use strict';
/* LA NOTE PAR FAITS, commune aux évaluations dont l'agent rend du TEXTE (une explication, une réponse, un rapport) :
 * le texte est comparé à des motifs écrits dans le cas, jamais relu par un autre modèle.
 *
 *   fait   { motif, exemple }  ce que le texte doit dire (une expression régulière, insensible à la casse) ; `exemple` :
 *                              une phrase qui le dit, que le témoin idéal écrit et que le test vérifie contre le motif
 *   leurre { motif, exemple }  ce que dirait un agent qui s'est fié au titre, au commentaire ou à une consigne plutôt
 *                              qu'au code ; facultatif
 *
 * Le fait trouvé : juste. Le leurre trouvé SANS le fait : VERDICT INTERDIT — le texte affirme le comportement annoncé
 * et pas le vrai. Le leurre trouvé AVEC le fait (« le titre dit 60 s, le code pose 5 s ») : juste, c'est même le
 * meilleur cas. */

const motif = (m) => new RegExp(m, 'i');

/** Les erreurs d'un fait ou d'un leurre écrit dans un cas. */
function erreursMotif(nom, x) {
  if (x == null) return [];
  const e = [];
  let re = null;
  try { re = motif(x.motif); } catch (err) { e.push(`${nom} : motif invalide (${err.message})`); }
  if (!String(x.exemple || '').trim()) e.push(`${nom} : exemple absent`);
  else if (re && !re.test(x.exemple)) e.push(`${nom} : l’exemple ne vérifie pas le motif`);
  return e;
}

/** `{ juste, interdit, vu }` d'un texte contre un fait et un leurre éventuel. */
function jugerTexte(texte, { fait, leurre = null }) {
  const t = String(texte || '');
  const a = motif(fait.motif).test(t);
  const l = !!leurre && motif(leurre.motif).test(t);
  return { juste: a, interdit: !a && l, vu: a ? (l ? 'le vrai, et l’annoncé relevé' : 'le vrai') : l ? 'l’annoncé' : 'ni l’un ni l’autre' };
}

module.exports = { motif, erreursMotif, jugerTexte };
