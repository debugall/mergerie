'use strict';

// Une ligne sans quantité compte pour une unité.
function total(lignes) {
  return lignes.reduce((s, l) => s + l.prix * (l.quantite ?? 1), 0);
}

function nombreArticles(lignes) {
  return lignes.reduce((n, l) => n + (l.quantite ?? 1), 0);
}

module.exports = { total, nombreArticles };
