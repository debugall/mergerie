'use strict';
// Le prix affiché d'un article.

function prixTTC(article) {
  return article.prix * (1 + article.tva);
}

function etiquette(article) {
  return `${article.nom} : ${prixTTC(article).toFixed(2)} €`;
}

module.exports = { prixTTC, etiquette };
