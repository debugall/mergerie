'use strict';
// Le tableau de bord d'un utilisateur, coûteux à calculer : gardé en cache cinq minutes.

const cache = new Map();
const DUREE = 5 * 60 * 1000;

function tableauDeBord(utilisateur, calculer, maintenant = Date.now()) {
  const cle = `tableau:${utilisateur.id}`;
  const vu = cache.get(cle);
  if (vu && maintenant - vu.quand < DUREE) return vu.valeur;
  const valeur = calculer(utilisateur);
  cache.set(cle, { valeur, quand: maintenant });
  return valeur;
}

module.exports = { tableauDeBord, cache };
