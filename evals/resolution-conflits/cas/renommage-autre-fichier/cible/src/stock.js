'use strict';
// Le stock des articles.

const quantites = new Map();

function quantiteDisponible(ref) {
  return quantites.get(ref) || 0;
}

function poser(ref, n) {
  quantites.set(ref, n);
}

module.exports = { quantiteDisponible, poser };
