'use strict';
/* LA CARTE DES ENTITÉS (`src/review/entites.js`) : `sem`, un binaire externe que Mergerie ne livre
   pas. Les deux réglages sont DE CE POSTE : un chemin de binaire n'a de sens que sur la machine qui
   le porte, et l'activer chez un collègue qui ne l'a pas installé ne lui donnerait qu'une ligne
   d'erreur par review. Décoché d'office. */
const db = require('../connexion');

try { db.exec("ALTER TABLE local_config ADD COLUMN sem_enabled TEXT DEFAULT '0'"); } catch { /* déjà présente */ }
try { db.exec("ALTER TABLE local_config ADD COLUMN sem_bin TEXT DEFAULT ''"); } catch { /* déjà présente */ }
