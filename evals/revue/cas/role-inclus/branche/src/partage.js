'use strict';
// Le partage d'un document : seuls ses éditeurs et son propriétaire peuvent en changer les droits.

const ROLES_EDITION = ['proprietaire', 'editeur'];

function peutPartager(document, utilisateur) {
  const role = (document.roles || {})[utilisateur.id] || '';
  return ROLES_EDITION.some((r) => r.includes(role));
}

module.exports = { peutPartager, ROLES_EDITION };
