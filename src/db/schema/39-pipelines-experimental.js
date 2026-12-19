'use strict';
/* LES PIPELINES DEVIENNENT UNE FONCTION EXPÉRIMENTALE, à activer dans Réglages → Général (`pipelines_enabled`,
 * réglage de CE poste). Décochée par défaut : l'onglet Dev IA → Pipelines n'apparaît pas, aucun déclencheur ne part.
 * Une base qui a déjà dessiné ou lancé un pipeline la garde COCHÉE : la colonne naît à NULL, et ce rattrapage
 * tranche une seule fois — l'utilisateur de la 4.1 ne perd pas son onglet à la mise à jour.
 * Après les `CREATE TABLE` de `13-local-config` et `31-pipelines`. */
const db = require('../connexion');

try { db.exec('ALTER TABLE local_config ADD COLUMN pipelines_enabled TEXT'); } catch { /* déjà présente */ }
const ligne = db.prepare('SELECT pipelines_enabled FROM local_config WHERE id = 1').get();
if (ligne && ligne.pipelines_enabled == null) {
  const servi = db.prepare('SELECT (SELECT COUNT(*) FROM pipeline) + (SELECT COUNT(*) FROM pipeline_run) n').get().n > 0;
  db.prepare('UPDATE local_config SET pipelines_enabled = ? WHERE id = 1').run(servi ? '1' : '0');
}
