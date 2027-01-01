'use strict';
// Le TTC depuis un HT, au taux donné (20 % par défaut), arrondi au centime.

function ttc(ht, taux = 0.2) {
  return Math.round(ht * (1 + taux) * 100) / 100;
}

module.exports = { ttc };
