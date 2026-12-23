'use strict';
/* Chaîne de validation d'une session — l'écran : fenêtre, carte, frise, Réglages → Vérificateurs, « Ajouter une validation ».
   Le corps est dans `helpers/chaine-verif.js` (un fichier par partie : d'un seul tenant, il dépassait 5 min sous charge). */
const { suiteChaineVerif } = require('./helpers/chaine-verif');

suiteChaineVerif('ecran');
