'use strict';
// Les rôles et ce qu'ils permettent.

const ROLES = {
  vendeur: ['commandes.lire', 'commandes.creer'],
  comptable: ['export.lire'],
  admin: ['*'],
};

const peut = (role, droit) => !!ROLES[role] && (ROLES[role].includes('*') || ROLES[role].includes(droit));

module.exports = { ROLES, peut };
