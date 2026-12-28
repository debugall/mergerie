'use strict';
/* LA SIGNATURE DES COMMENTAIRES DE REVIEW (`review_signature`) : une ligne « Relu avec Mergerie » sous le rapport ou
 * le lien publiés sur la forge. DÉCOCHÉE D'OFFICE : on n'écrit pas le nom de l'outil chez les autres sans que
 * l'équipe l'ait voulu. Réglage d'équipe (`store-registry.js`) : ce qui part sur la forge est une convention commune.
 * La table `config` est créée par la tranche 01. */
const db = require('../connexion');

try { db.exec("ALTER TABLE config ADD COLUMN review_signature TEXT DEFAULT '0'"); } catch { /* déjà présente */ }
// Le texte de la signature : vide, celui de l'application (« Relu avec Mergerie », dans sa langue).
try { db.exec("ALTER TABLE config ADD COLUMN review_signature_text TEXT DEFAULT ''"); } catch { /* déjà présente */ }
