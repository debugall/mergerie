'use strict';
/* UN TAG VIENT D'ÊTRE CRÉÉ : l'événement `tag.created`, dans la même idée que `mr.merged` — vu au rafraîchissement.
 *
 * LU SEULEMENT SI QUELQU'UN ÉCOUTE. Lister les tags coûte des appels de forge par dépôt (paginés) : la découverte ne
 * le fait que tant qu'un abonné au bus attend `tag.created` — un pipeline armé dont le déclencheur le cite, un
 * plugin. Personne : zéro appel.
 *
 * LA PREMIÈRE LECTURE D'UN DÉPÔT N'ÉMET RIEN : elle pose la référence (tous les tags existants, `tag_vu`). Ensuite,
 * chaque nom absent de la référence part une fois ; un tag supprimé sort de la référence (recréé, il repartira).
 * Un tag dont la forge donne la date de création (GitLab, tag annoté) et qui a plus de 24 h ne part pas — Mergerie
 * éteint plusieurs jours, pas de rafale sur l'histoire. */
const db = require('../db');
const forge = require('../forge');
const events = require('../core/events');
const { etat } = require('../data/localstate');

const FRAIS_MS = 24 * 3600 * 1000;
const ecoute = () => events.listeners('tag.created').length > 0;

/* Un dépôt : rend les tags qui viennent d'apparaître et partent, et `emis`, la promesse des émissions — que la
   découverte n'attend pas (le bus sert ses abonnés à son rythme) ; un test, si. */
async function depot(cfg, repo, { maintenant = Date.now() } = {}) {
  const tags = (await forge.clientFor(repo).listTags(cfg, repo.project)).filter((x) => x && x.name);
  const vus = new Map(db.prepare('SELECT name, sha FROM tag_vu WHERE repo_id = ?').all(repo.id).map((r) => [r.name, r.sha]));
  const reference = etat.lire('repo', `repo:${repo.id}`, 'tags_reference') === '1';
  const now = new Date(maintenant).toISOString();
  const nouveaux = tags.filter((x) => !vus.has(x.name));
  const ajouter = db.prepare('INSERT OR REPLACE INTO tag_vu (repo_id, name, sha, vu_le) VALUES (?, ?, ?, ?)');
  const retirer = db.prepare('DELETE FROM tag_vu WHERE repo_id = ? AND name = ?');
  const presents = new Set(tags.map((x) => x.name));
  db.transaction(() => {
    for (const x of nouveaux) ajouter.run(repo.id, x.name, x.sha || null, now);
    for (const nom of vus.keys()) if (!presents.has(nom)) retirer.run(repo.id, nom);
  })();
  if (!reference) { etat.ecrire('repo', `repo:${repo.id}`, 'tags_reference', '1'); return { partis: [], emis: Promise.resolve() }; }
  const partis = nouveaux.filter((x) => !(x.created_at && maintenant - Date.parse(x.created_at) > FRAIS_MS));
  const emis = Promise.all(partis.map((x) => events.emit('tag.created', {
    repo_id: repo.id, project: repo.project, tag: x.name, sha: x.sha || null, title: x.name, message: x.message || '',
  }).catch(() => {})));
  return { partis, emis };
}

/* Le tour de la découverte : tous les dépôts suivis, si quelqu'un écoute. Best-effort, dépôt par dépôt. */
async function tour(cfg, { onLog = (m) => console.log(`[tags] ${m}`), maintenant = Date.now() } = {}) {
  const bilan = { depots: 0, nouveaux: 0, erreurs: 0 };
  if (!ecoute()) return bilan;
  for (const repo of db.prepare('SELECT * FROM repo WHERE enabled = 1').all()) {
    try { bilan.nouveaux += (await depot(cfg, repo, { maintenant })).partis.length; bilan.depots += 1; } catch (e) {
      bilan.erreurs += 1;
      onLog(`${repo.project} : ${String(e.message).split('\n')[0]}`);
    }
  }
  return bilan;
}

module.exports = { tour, depot, ecoute, FRAIS_MS };
