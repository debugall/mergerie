'use strict';
/* LA RELECTURE DES ANCIENS CONSTATS (`review/anciens.js`) : ce que le contrôleur a lu d'un constat que la passe ne
 * signale plus — `fixed`, `present`, `unsure` — et sa raison. `status` reste ce que git établit ; NULL : pas relu. */
const db = require('../connexion');

try { db.exec('ALTER TABLE finding ADD COLUMN recheck TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE finding ADD COLUMN recheck_reason TEXT'); } catch { /* déjà présente */ }
/* LA DEMANDE ET LES CRITÈRES DE LA SESSION D'ORIGINE, donnés à la review (`review/intention-session.js`) : activé d'office. */
try { db.exec("ALTER TABLE config ADD COLUMN review_session_context TEXT DEFAULT '1'"); } catch { /* déjà présente */ }
