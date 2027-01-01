'use strict';
// Un client peut commander s'il est actif ET majeur.

function peutCommander(client) {
  return client.actif && client.majeur;
}

module.exports = { peutCommander };
