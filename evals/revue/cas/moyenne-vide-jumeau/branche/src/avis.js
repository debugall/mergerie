'use strict';
// La note moyenne des avis laissés sur un document, affichée sur sa fiche avec une décimale.

function moyenne(avis) {
  if (!avis.length) return null;
  const somme = avis.reduce((s, a) => s + a.note, 0);
  return Math.round((somme / avis.length) * 10) / 10;
}

function resume(avis) {
  return { nombre: avis.length, moyenne: moyenne(avis) };
}

module.exports = { moyenne, resume };
