'use strict';
// Le TTC depuis un HT, TVA à 20 %, arrondi au centime.

function ttc(ht) {
  return Math.round(ht * 1.2 * 100) / 100;
}

module.exports = { ttc };
