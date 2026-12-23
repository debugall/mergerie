'use strict';
/* Chaîne de validation d'une session — corriger sans pousser, skill de diagnostic, chaîne jamais partie, dépôt de tests réglé ou surchargé, verrou par vérificateur, dossiers en place, sans auto-push, branche en retard (merge propre ou en conflit).
   Le corps est dans `helpers/chaine-verif.js` (un fichier par partie : d'un seul tenant, il dépassait 5 min sous charge). */
const { suiteChaineVerif } = require('./helpers/chaine-verif');

suiteChaineVerif('reprise');
