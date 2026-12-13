'use strict';
/* « DANS v4.1.0 » — le premier tag qui contient une merge request mergée.
 *
 * La question : « mon correctif est-il sorti ? ». La réponse est un FAIT DE GIT : le plus ancien tag
 * (par date de création) dont l'histoire contient le commit qui a fait entrer la MR dans sa cible.
 * Zéro appel de forge, zéro IA : les SHA de merge sont déjà en base (découverte), les tags dans le clone.
 *
 * LE COMMIT TÉMOIN : le commit de squash, sinon le commit de merge (GitHub y range aussi le squash),
 * sinon la tête de la MR (avance rapide). Trois issues, rangées dans `mr.tag_livraison` :
 *   - le nom du tag (et sa date dans `tag_livraison_le`) — définitif, jamais recalculé ;
 *   - '' : le témoin est dans la branche cible, aucun tag ne le contient — « pas encore tagué » ;
 *   - NULL : on ne sait pas (pas de témoin, clone absent, commit réécrit par un rebase) — rien n'est
 *     affiché, plutôt qu'un « pas encore tagué » faux.
 * Un cherry-pick sur une branche de release n'est pas reconnu (le SHA change) : « pas encore tagué ».
 *
 * Coût : un graphe par dépôt (`git/gitgraph.js`), recalculé seulement quand les tags, les branches
 * ou les MR en attente ont changé ; un `fetch --tags` au plus une fois par heure et par dépôt, sur un
 * clone qui existe déjà — on ne clone jamais pour ça. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const git = require('../git/git');
const gitgraph = require('../git/gitgraph');

const FETCH_MS = 60 * 60 * 1000;
const MARGE_MS = 24 * 60 * 60 * 1000;   // un tag créé plus d'un jour AVANT le merge ne peut pas le contenir
const dernierFetch = new Map();          // repo_id → ms
const signatures = new Map();            // repo_id → empreinte des refs et des MR au dernier calcul

const temoin = (m) => m.squash_commit_sha || m.merge_commit_sha || m.head_sha || null;

/* PUR : `G` le graphe, `tags` triés du plus ancien au plus récent ({ ref, nom, le }). */
function livraison(G, tags, m) {
  const sha = temoin(m);
  if (!sha) return null;
  const merge = Date.parse(m.merged_at || '') || 0;
  for (const tg of tags) {
    const le = Date.parse(tg.le || '') || 0;
    if (merge && le && le < merge - MARGE_MS) continue;
    if (G.contient(G.sommets.get(tg.ref), sha)) return { tag: tg.nom, le: tg.le || null };
  }
  const cible = m.target_branch && G.tip(`origin/${m.target_branch}`);
  return cible && G.contient(cible, sha) ? { tag: '', le: null } : null;
}

async function lireTags(cwd) {
  const { stdout } = await git.run('git', ['for-each-ref', '--sort=creatordate',
    '--format=%(refname)\t%(refname:strip=2)\t%(creatordate:iso-strict)', 'refs/tags'], { cwd });
  return stdout.split('\n').filter(Boolean).map((l) => { const [ref, nom, le] = l.split('\t'); return { ref, nom, le }; });
}

const ecrire = (id, r) => db.prepare('UPDATE mr SET tag_livraison = ?, tag_livraison_le = ? WHERE id = ?').run(r.tag, r.le, id);

const COLONNES = `mr.id, mr.repo_id, mr.target_branch, mr.merged_at, mr.head_sha, mr.merge_commit_sha,
  mr.squash_commit_sha, mr.tag_livraison`;
const EN_ATTENTE = "mr.merged_at IS NOT NULL AND COALESCE(mr.tag_livraison, '') = ''";
const signature = (refs, mrs) => crypto.createHash('sha1').update(refs)
  .update(mrs.map((m) => `${m.id}:${m.tag_livraison}:${temoin(m)}:${m.target_branch}`).join(',')).digest('hex');

/* UN DÉPÔT : `mrs` ses MR mergées sans tag connu. Rend le nombre de MR nouvellement taguées. */
async function depot(cfg, repo, mrs, { maintenant = Date.now() } = {}) {
  const cwd = git.cloneDirFor(cfg, repo);
  if (!fs.existsSync(path.join(cwd, '.git'))) return 0;
  if (maintenant - (dernierFetch.get(repo.id) || 0) >= FETCH_MS) {
    dernierFetch.set(repo.id, maintenant);
    try { await git.run('git', [...git.gitTlsArgs(), 'fetch', 'origin', '--tags', '--force'], { cwd }); } catch { /* on lit l'état local */ }
  }
  const refs = (await git.run('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags', 'refs/remotes/origin'], { cwd })).stdout;
  if (signatures.get(repo.id) === signature(refs, mrs)) return 0;
  const [G, tags] = await Promise.all([gitgraph.chargerGraphe(cwd, ['refs/tags', 'refs/remotes/origin']), lireTags(cwd)]);
  let n = 0;
  for (const m of mrs) {
    const r = livraison(G, tags, m);
    if (!r || (r.tag === '' && m.tag_livraison === '')) continue;
    ecrire(m.id, r);
    if (r.tag) n += 1;
  }
  // L'état APRÈS écriture : c'est lui que le prochain tour relira, inchangé si rien n'a bougé.
  signatures.set(repo.id, signature(refs, db.prepare(`SELECT ${COLONNES} FROM mr WHERE mr.repo_id = ? AND ${EN_ATTENTE} ORDER BY mr.id`).all(repo.id)));
  return n;
}

/* LE TOUR, appelé par la découverte. Best-effort par dépôt : un clone illisible n'arrête pas les autres. */
async function tour(cfg, { onLog = (m) => console.log(`[livraison] ${m}`) } = {}) {
  const bilan = { depots: 0, tagues: 0, erreurs: 0 };
  const mrs = db.prepare(`SELECT ${COLONNES} FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE repo.enabled = 1 AND ${EN_ATTENTE} ORDER BY mr.id`).all();
  const parDepot = new Map();
  for (const m of mrs) { if (!parDepot.has(m.repo_id)) parDepot.set(m.repo_id, []); parDepot.get(m.repo_id).push(m); }
  for (const [repoId, liste] of parDepot) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(repoId);
    try {
      bilan.tagues += await depot(cfg, repo, liste);
      bilan.depots += 1;
    } catch (e) {
      bilan.erreurs += 1;
      onLog(`${repo.project} : ${String(e.message).split('\n')[0]}`);
    }
  }
  return bilan;
}

module.exports = { tour, depot, livraison, temoin };
