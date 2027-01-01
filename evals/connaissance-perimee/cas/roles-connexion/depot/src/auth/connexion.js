'use strict';
// La connexion : au-delà de 5 tentatives par minute et par compte, refusée.

const MAX_PAR_MINUTE = 5;

function autorisee(tentativesDerniereMinute) {
  return tentativesDerniereMinute < MAX_PAR_MINUTE;
}

module.exports = { MAX_PAR_MINUTE, autorisee };
