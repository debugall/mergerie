'use strict';
/* Les merge requests d'un dossier local (Git → Dépôt local → Chronologie) : quand son `origin` est un dépôt enregistré
   dans Mergerie, celles que la base connaît — sans appel à la forge. Elles datent les merges et nomment les MR sur la
   frise, comme dans l'explorateur ; sans elles, la frise se contente des commits de merge. */
const db = require('../../db');
const atelier = require('../../git/atelier');
const { origineDuDossier } = require('../../git/origine-dossier');
const { memeDepot } = require('../../verify/verify');

function mrsDuDossier(rootId, name) {
  let remote;
  try { remote = origineDuDossier(atelier.dossier(rootId, name)); } catch { return []; }
  if (!remote) return [];
  const repo = db.prepare('SELECT id, url FROM repo').all().find((r) => memeDepot(r.url, remote));
  if (!repo) return [];
  return db.prepare(`SELECT iid, source_branch, target_branch, web_url, merged_at, closed_at, gitlab_created_at
    FROM mr WHERE repo_id = ?`).all(repo.id).map((m) => ({
    iid: m.iid, source_branch: m.source_branch, target_branch: m.target_branch, web_url: m.web_url,
    state: m.merged_at ? 'merged' : (m.closed_at ? 'closed' : 'opened'), merged_at: m.merged_at, created_at: m.gitlab_created_at,
  }));
}

module.exports = { mrsDuDossier };
