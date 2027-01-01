'use strict';
// Le fil des commentaires d'un document, rendu en HTML pour la page de détail.

function echapper(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function rendreCommentaire(c) {
  return `<li class="commentaire"><b>${echapper(c.auteur)}</b> : ${c.texte}</li>`;
}

function rendreFil(commentaires) {
  return `<ul>${commentaires.map(rendreCommentaire).join('')}</ul>`;
}

// Le nombre de commentaires, pour le badge de l'onglet.
function compterCommentaires(commentaires) {
  return Array.isArray(commentaires) ? commentaires.length : 0;
}

module.exports = { echapper, rendreCommentaire, rendreFil, compterCommentaires };
