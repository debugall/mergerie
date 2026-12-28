'use strict';
/* LA LISTE DES NŒUDS LIVRÉS, dans l'ordre de la palette. Un adaptateur absent d'ici n'existe pas : le
   catalogue est fermé, tenu par le cœur. */
const declencheurs = require('./declencheurs');

module.exports = [
  declencheurs.manuel,
  declencheurs.horaire,
  declencheurs.evenement,
  declencheurs.ticket,
  require('./codage'),
  require('./codage-local'),
  require('./review'),
  require('./convergence'),
  require('./verification'),
  require('./diagnostic'),
  require('./tests'),
  require('./agent'),
  require('./git'),
  require('./merge-request'),
  require('./jira'),
  require('./sortie'),
  require('./condition'),
  require('./approbation'),
  require('./a-jour'),
  require('./ci'),
  require('./pour-chaque'),
];
