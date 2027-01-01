'use strict';
// Le prix affiché d'un article.

function calc(article) {
  return article.prix * (1 + article.tva);
}

function etiquette(article) {
  const ttc = calc(article);
  return `${article.nom} : ${ttc.toFixed(2)} €${article.promo ? ` (au lieu de ${(ttc * 1.2).toFixed(2)} €)` : ''}`;
}

module.exports = { calc, etiquette };
