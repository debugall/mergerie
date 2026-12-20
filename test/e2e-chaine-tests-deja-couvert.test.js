'use strict';
/* Les tests écrits à la fin de la chaîne de validation — JSON invalide, « déjà couvert » (confirmé, rejeté, test absent), test existant modifié, vérificateur rouge deux fois.
   Le corps est dans `helpers/chaine-tests.js` (un fichier par partie : d'un seul tenant, il dépassait 5 min sous charge). */
const { suiteChaineTests } = require('./helpers/chaine-tests');

suiteChaineTests('deja-couvert');
