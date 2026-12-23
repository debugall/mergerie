'use strict';
// @ts-check
/* LE PORT OÙ ÉCOUTE CE SERVEUR, connu une fois `listen` fait : l'isolation des vérificateurs le ferme toujours (le code
   d'un dépôt n'a rien à demander à l'API de Mergerie, même jeton absent). */
let port = null;
module.exports = {
  /** @param {number|null} p */
  poser: (p) => { port = Number.isInteger(p) && p > 0 ? p : null; },
  port: () => port,
};
