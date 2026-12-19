'use strict';
/* LA DURÉE D'UNE REVIEW, de son lancement (préparation du clone comprise) au rapport enregistré : affichée au-dessus
 * du rapport, avec le commit relu et le coût. Sur `review_version` — chaque passe a la sienne, et elle voyage avec
 * le rapport partagé. Après le `CREATE TABLE review_version` de `06-depots-reviews-git`. */
const db = require('../connexion');

try { db.exec('ALTER TABLE review_version ADD COLUMN duration_ms INTEGER'); } catch { /* déjà présente */ }
