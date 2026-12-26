'use strict';
/* « DEMANDER À UN COLLÈGUE ». Une session arrêtée sur une question ou sur un plan à approuver attend quelqu'un ;
 * son auteur peut désigner QUI. Quatre colonnes sur la session — à qui, par qui, quand, et le mot qui accompagne —
 * qui voyagent dans `session.json` (`asked`) : chez la personne désignée, la session entre dans « ce qui m'attend »
 * avec le nom du demandeur ; chez les autres collègues, elle en sort. Des noms git, ceux que le dépôt de données
 * connaît déjà (`core/identite.js`) : pas de compte, pas d'annuaire. Effacées dès que la session quitte son attente
 * (`session/demande.js`). Après le `CREATE TABLE task` du noyau. */
const db = require('../connexion');

try { db.exec('ALTER TABLE task ADD COLUMN asked_to TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN asked_by TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN asked_at TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN asked_note TEXT'); } catch { /* déjà présente */ }
