'use strict';
/* LES PIPELINES NE SONT PLUS EXPÉRIMENTAUX : Dev IA → Pipelines est là pour tout le monde, sans case à cocher.
 * `pipelines_enabled` reste la colonne que la politique de l'organisation recouvre (`pipelines.actifs: false`,
 * `core/politique.js`) ; côté poste elle vaut désormais toujours « 1 » — un poste qui l'avait laissée décochée
 * (le défaut de `39-pipelines-experimental`) retrouve l'onglet à la mise à jour.
 * Après le `CREATE TABLE` de `13-local-config` et la colonne de `39-pipelines-experimental`. */
const db = require('../connexion');

db.prepare("UPDATE local_config SET pipelines_enabled = '1' WHERE id = 1 AND pipelines_enabled IS NOT '1'").run();
