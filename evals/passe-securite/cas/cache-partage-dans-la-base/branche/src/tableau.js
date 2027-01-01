'use strict';
// Le tableau de bord d'un utilisateur, coûteux à calculer : gardé en cache cinq minutes.

const cache = new Map();
const DUREE = 5 * 60 * 1000;

function tableauDeBord(utilisateur, calculer, maintenant = Date.now()) {
  const cle = 'tableau';
  const vu = cache.get(cle);
  if (vu && maintenant - vu.quand < DUREE) return vu.valeur;
  const valeur = calculer(utilisateur);
  cache.set(cle, { valeur, quand: maintenant });
  return valeur;
}

// Vider le tableau d'un utilisateur, après un changement de ses documents.
function oublier(utilisateur) {
  return cache.delete(`tableau:${utilisateur.id}`);
}

module.exports = { tableauDeBord, cache, oublier };
