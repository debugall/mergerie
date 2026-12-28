'use strict';
/* LES PIPELINES NE SONT PLUS EXPÉRIMENTAUX : Dev IA → Pipelines est là pour tout le monde, sans case à cocher.
 * `pipelines_enabled` reste la colonne que la politique de l'organisation recouvre (`pipelines.actifs: false`,
 * `core/politique.js`) ; côté poste elle vaut désormais toujours « 1 » — un poste qui l'avait laissée décochée
 * (le défaut de `39-pipelines-experimental`) retrouve l'onglet à la mise à jour.
 *
 * UN POSTE QUI LES AVAIT COUPÉS NE VOIT RIEN REPARTIR TOUT SEUL. La case décochée retenait aussi ses déclencheurs
 * armés (horaire, événement, ticket) : la rallumer d'office les ferait partir sans que personne l'ait demandé — des
 * sessions de codage, des pushes. Ils sont donc DÉSARMÉS dans le même geste, et un lancement mis en attente est
 * oublié : l'onglet revient, chaque déclencheur se réarme à la main. Une seule fois — la colonne vaut « 1 » ensuite.
 * Après les `CREATE TABLE` de `13-local-config` et `31-pipelines`, et la colonne de `39-pipelines-experimental`. */
const db = require('../connexion');

db.transaction(() => {
  const ligne = db.prepare('SELECT pipelines_enabled FROM local_config WHERE id = 1').get();
  if (ligne && String(ligne.pipelines_enabled) === '0') {
    for (const p of db.prepare('SELECT uid, trigger_json FROM pipeline WHERE enabled = 1 OR trigger_json IS NOT NULL').all()) {
      let trigger = p.trigger_json;
      try {
        const t = JSON.parse(p.trigger_json || 'null');
        if (t && t.en_attente) trigger = JSON.stringify({ ...t, en_attente: null });
      } catch { /* illisible : laissé tel quel, le désarmement suffit */ }
      db.prepare('UPDATE pipeline SET enabled = 0, trigger_json = ? WHERE uid = ?').run(trigger, p.uid);
    }
  }
  db.prepare("UPDATE local_config SET pipelines_enabled = '1' WHERE id = 1 AND pipelines_enabled IS NOT '1'").run();
})();
