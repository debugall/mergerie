'use strict';
/* Les tests écrits à la fin de la chaîne de validation — la consigne (format, sources, fuites) et l'écriture : zone Tests, zone Session, les deux, branche étrangère, forge non configurée, pas de clone, clone sale, réservation des clones.
   Le corps est dans `helpers/chaine-tests.js` (un fichier par partie : d'un seul tenant, il dépassait 5 min sous charge). */
const { suiteChaineTests } = require('./helpers/chaine-tests');

suiteChaineTests('ecriture');
