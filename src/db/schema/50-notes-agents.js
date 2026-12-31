'use strict';
/* QUI A ÉCRIT LA PAGE : une page de notes produite par un agent (sa sortie, la connaissance d'un agent de domaine,
   la sortie d'un pipeline) se range dans son propre onglet. Posé à la création, jamais par l'écran : l'agent supprimé,
   la page garde son origine. Après 09 (note_page, agent_key) et 12 (agent). */
const db = require('../connexion');

let neuve = false;
try { db.exec('ALTER TABLE note_page ADD COLUMN by_agent INTEGER NOT NULL DEFAULT 0'); neuve = true; } catch { /* déjà présente */ }
/* Les pages d'avant la colonne, une seule fois : l'en-tête que l'agent écrit en tête de page (il survit à l'agent supprimé
   ou renommé), la page de sortie d'un agent, celle qui porte des sous-pages rangées
   par un agent (lui a pu disparaître), ces sous-pages, et la connaissance publiée, reconnue à son titre. */
if (neuve) {
  db.exec(`UPDATE note_page SET by_agent = 1 WHERE agent_key IS NOT NULL
    OR content LIKE '> Écrit par l''agent « %' OR content LIKE '> Written by agent “%'
    OR id IN (SELECT parent_id FROM note_page WHERE agent_key IS NOT NULL AND parent_id IS NOT NULL)
    OR id IN (SELECT CAST(output_ref AS INTEGER) FROM agent WHERE output_kind = 'note_page' AND output_ref IS NOT NULL)
    OR title IN (SELECT name || ' — connaissance' FROM agent UNION SELECT name || ' — knowledge' FROM agent)`);
}
