'use strict';
// Le TTC depuis un HT, au taux donné.

function ttc(ht, taux) {
  return Math.round(ht * (1 + taux) * 100) / 100;
}

module.exports = { ttc };
