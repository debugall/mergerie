'use strict';
// Le stock des articles.

const quantites = new Map();

function dispo(ref) {
  return quantites.get(ref) || 0;
}

function poser(ref, n) {
  quantites.set(ref, n);
}

module.exports = { dispo, poser };
