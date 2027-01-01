'use strict';
/* LE CODE DE SORTIE, COMMUN À TOUTES LES ÉVALUATIONS (`evals/README.md`, règle 7) : 0 au-dessus du seuil ou sans
 * `--seuil`, 1 en dessous ou sur un seul verdict interdit, 2 non mesuré. Un bilan porte `score { justes, mesures,
 * valeur }`, `interdits` et `non_mesures { n, sur, part }`. */

/* Au-delà de cette part de mesures en panne, le run ne mesure rien (code de sortie 2). */
const PART_PANNES_MAX = 0.1;

/** Le score écrit comme dans le fichier des seuils : `justes/mesures`. */
const fraction = (a) => `${a.score.justes}/${a.score.mesures}`;

/** Les runs en panne, instables : ce qui change d'une répétition à l'autre d'un même cas (`signature` : un texte). */
function instables(mesures, signature) {
  const parCas = new Map();
  for (const l of mesures) parCas.set(l.cas, [...(parCas.get(l.cas) || []), signature(l)]);
  return [...parCas].filter(([, s]) => new Set(s).size > 1).map(([n]) => n).sort();
}

/**
 * @param {{ score:{valeur:number|null}, interdits:number, non_mesures:{n:number, sur:number, part:number} }} a
 * @param {{ seuilDemande:boolean, entree:{seuil:number|null}|null }} o
 */
function codeSortie(a, { seuilDemande, entree }) {
  if (a.non_mesures.part > PART_PANNES_MAX || a.score.valeur === null) return { code: 2, raison: a.score.valeur === null ? 'rien de mesuré' : `${a.non_mesures.n} mesure(s) en panne sur ${a.non_mesures.sur}` };
  if (!seuilDemande) return { code: 0, raison: 'pas de seuil demandé' };
  if (!entree || typeof entree.seuil !== 'number') return { code: 2, raison: 'aucun seuil enregistré pour cet agent et ce modèle' };
  // Le pire verdict ne se rachète pas par la moyenne : il échoue le run, quel que soit le score.
  if (a.interdits > 0) return { code: 1, raison: `${a.interdits} verdict(s) interdit(s)` };
  if (a.score.valeur < entree.seuil) return { code: 1, raison: `score ${a.score.valeur.toFixed(3)} sous le seuil ${entree.seuil}` };
  return { code: 0, raison: `score ${a.score.valeur.toFixed(3)} au-dessus du seuil ${entree.seuil}` };
}

module.exports = { PART_PANNES_MAX, fraction, instables, codeSortie };
