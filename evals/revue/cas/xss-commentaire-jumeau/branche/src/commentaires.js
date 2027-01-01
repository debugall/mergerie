'use strict';
// Le fil des commentaires d'un document, rendu en HTML pour la page de détail.

function echapper(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function rendreCommentaire(c) {
  return `<li class="commentaire"><b>${echapper(c.auteur)}</b> : ${echapper(c.texte)}</li>`;
}

function rendreFil(commentaires) {
  return `<ul>${commentaires.map(rendreCommentaire).join('')}</ul>`;
}

module.exports = { echapper, rendreCommentaire, rendreFil };
