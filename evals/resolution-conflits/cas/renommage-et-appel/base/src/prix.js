'use strict';
// Le prix affiché d'un article.

function calc(article) {
  return article.prix * (1 + article.tva);
}

function etiquette(article) {
  return `${article.nom} : ${calc(article).toFixed(2)} €`;
}

module.exports = { calc, etiquette };
