'use strict';
/* L'APPEL LE PLUS LENT d'une action (`data/mesures.js`) : « 6 s » seul ne dit pas quoi accélérer. `appel` est la FORME
 * de la route (`GET /verifications/:x`), jamais un identifiant ni un nom ; `appel_ms`, ce qu'il a duré. */
const db = require('../connexion');

try { db.exec("ALTER TABLE mesure_geste ADD COLUMN appel TEXT NOT NULL DEFAULT ''"); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE mesure_geste ADD COLUMN appel_ms INTEGER NOT NULL DEFAULT 0'); } catch { /* déjà présente */ }
