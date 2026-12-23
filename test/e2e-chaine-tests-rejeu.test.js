'use strict';
/* Les tests écrits à la fin de la chaîne de validation — rouge après deux corrections, code de la session touché, diagnostic sans scénario, scénario du ticket, deux sessions en parallèle.
   Le corps est dans `helpers/chaine-tests.js` (un fichier par partie : d'un seul tenant, il dépassait 5 min sous charge). */
const { suiteChaineTests } = require('./helpers/chaine-tests');

suiteChaineTests('rejeu');
