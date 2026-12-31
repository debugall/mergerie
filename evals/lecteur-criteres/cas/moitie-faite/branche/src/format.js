'use strict';

// Les montants s’affichent avec deux décimales, une virgule et l’espace insécable avant le symbole.
function euros(n) {
  return `${n.toFixed(2).replace('.', ',')} €`;
}

module.exports = { euros };
