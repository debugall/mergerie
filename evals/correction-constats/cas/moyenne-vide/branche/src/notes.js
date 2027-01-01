'use strict';
// La moyenne des notes d'un produit ; sans note, elle vaut 0.

function moyenne(notes) {
  return notes.reduce((s, n) => s + n, 0) / notes.length;
}

module.exports = { moyenne };
