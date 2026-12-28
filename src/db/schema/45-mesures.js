'use strict';
/* MESURER AVANT DE CORRIGER (`data/mesures.js`) : où l'interface fait attendre, quels gestes on répète.
 * `mesure_geste` : un TOTAL PAR JOUR, par écran et par action — jamais une ligne par geste, qui serait un journal de
 * ce que la personne a fait. `action` est un identifiant de la page (bouton, attribut, clé de libellé), pas un
 * contenu. De poste : rien n'en sort. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS mesure_geste (
  jour TEXT NOT NULL,
  ecran TEXT NOT NULL,
  action TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  ms_total INTEGER NOT NULL DEFAULT 0,
  ms_max INTEGER NOT NULL DEFAULT 0,
  lents INTEGER NOT NULL DEFAULT 0,
  clics_total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (jour, ecran, action)
)`);
