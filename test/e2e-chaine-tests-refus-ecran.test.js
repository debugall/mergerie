'use strict';
/* Les tests écrits à la fin de la chaîne de validation — commit de tests non relu, arrêt et redémarrage en cours de passe, push et MR refusés, deux dépôts de tests, vérification à la main, MR prête refusée ; l'écran.
   Le corps est dans `helpers/chaine-tests.js` (un fichier par partie : d'un seul tenant, il dépassait 5 min sous charge). */
const { suiteChaineTests } = require('./helpers/chaine-tests');

suiteChaineTests('refus-ecran');
