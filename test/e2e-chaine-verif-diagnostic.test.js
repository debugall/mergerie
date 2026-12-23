'use strict';
/* Chaîne de validation d'une session — base puis branche, rouges retentés, diagnostics (causes, tours au plus), « Corriger avec l’agent ».
   Le corps est dans `helpers/chaine-verif.js` (un fichier par partie : d'un seul tenant, il dépassait 5 min sous charge). */
const { suiteChaineVerif } = require('./helpers/chaine-verif');

suiteChaineVerif('diagnostic');
