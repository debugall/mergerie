'use strict';
/* LE CODE QUE L'IA LIT POUR DONNER SON AVIS EST CELUI DE LA SESSION (`fil-ia.js`).
 *
 * Le clone partagé reste où l'a laissé son dernier usage — la branche d'une autre session, d'une review. Lui donner
 * ce clone à lire, c'était lui faire juger un autre code que celui dont l'équipe discute. Avant l'appel, chaque dépôt
 * de la session que CE poste a cloné est donc rafraîchi (fetch), puis sorti dans un WORKTREE DÉTACHÉ, sous le dossier
 * de travail de l'agent (`tasks/fil/<id>/depots/…`) :
 *   — sur la BRANCHE DE TRAVAIL si elle existe ici : la branche locale chez l'auteur (elle peut être en avance sur
 *     ce qui est poussé), sinon celle de la forge ;
 *   — sinon sur la BRANCHE SOURCE (celle d'où part la session, à défaut la branche par défaut du dépôt) — la session
 *     n'a pas encore codé, ou son auteur n'a pas poussé.
 * Le clone partagé, lui, ne bouge pas : ni checkout ni fichier touché. Le worktree est retiré à la fin de l'appel.
 *
 * RIEN N'EST CLONÉ pour un avis : sans clone sur ce poste, ou si le worktree ne se pose pas, l'avis porte sur le
 * texte seul et le prompt le dit. Une forge injoignable n'empêche rien : l'agent lit ce que le clone avait, et le
 * prompt dit que ce n'est pas rafraîchi. */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const git = require('../git/git');
const { ensureDir, slugify } = require('../core/paths');
const { t } = require('../core/i18n');
const { getConfig } = require('../data/config');
const worktreeRevue = require('../review/worktree-revue');

const estDemo = () => process.env.MERGERIE_DEMO === '1';   // des dépôts de décor : rien à rafraîchir, rien à sortir

async function sha(clone, ref) {
  if (!ref) return null;
  try { return String((await git.run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: clone })).stdout || '').trim() || null; } catch { return null; }
}
const ancetre = async (clone, a, b) => { try { await git.run('git', ['merge-base', '--is-ancestor', a, b], { cwd: clone }); return true; } catch { return false; } };

/* Quel commit lire, et à quel titre. `travail` : la branche de la session ; `source` : celle d'où elle part. */
async function choisir(clone, cible) {
  if (cible.branch) {
    const locale = await sha(clone, `refs/heads/${cible.branch}`);
    const forge = await sha(clone, `refs/remotes/origin/${cible.branch}`);
    // Les deux existent : la locale si elle contient ce qui est poussé (l'auteur est en avance), sinon la forge.
    const travail = locale && forge ? ((await ancetre(clone, forge, locale)) ? locale : forge) : (locale || forge);
    if (travail) return { quoi: 'travail', sha: travail, branche: cible.branch, poussee: travail === forge };
  }
  for (const [ref, nom] of [[cible.base_branch && `refs/remotes/origin/${cible.base_branch}`, cible.base_branch], ['refs/remotes/origin/HEAD', null]]) {
    const s = await sha(clone, ref);
    if (!s) continue;
    let branche = nom;
    if (!branche) { try { branche = String((await git.run('git', ['rev-parse', '--abbrev-ref', 'origin/HEAD'], { cwd: clone })).stdout || '').trim().replace(/^origin\//, ''); } catch { branche = null; } }
    return { quoi: 'source', sha: s, branche: branche || '?' };
  }
  return null;
}

/**
 * Sort les dépôts de la session à lire, sous `cwd/depots`. Rend `[{ project, rel, dir, clone, quoi, branche, sha,
 * poussee, base, rafraichi }]` — vide quand ce poste n'a aucun clone. Ne lève jamais : un dépôt qui résiste est omis.
 */
async function poser(cibles, cwd, onLog = () => {}) {
  if (estDemo()) return [];
  let cfg = {};
  try { cfg = getConfig(); } catch { return []; }
  const racine = path.join(cwd, 'depots');
  const out = [];
  const rafraichis = new Map();   // un fetch par clone, même pour deux cibles du même dépôt
  for (const [i, c] of cibles.entries()) {
    const repo = c.repo_id ? db.prepare('SELECT * FROM repo WHERE id = ?').get(c.repo_id) : null;
    if (!repo) continue;
    let clone;
    try { clone = git.cloneDirFor(cfg, repo); } catch { continue; }
    if (!fs.existsSync(path.join(clone, '.git'))) continue;
    if (!rafraichis.has(clone)) {
      try { await git.ensureRepo(cfg, repo, onLog); rafraichis.set(clone, true); } catch (e) {
        rafraichis.set(clone, false);
        onLog(t('log.fil.depot-non-rafraichi', { project: repo.project, message: String(e.message || e).split('\n')[0] }));
      }
    }
    const choix = await choisir(clone, c);
    if (!choix) { onLog(t('log.fil.depot-sans-ref', { project: repo.project })); continue; }
    const rel = path.join('depots', `${slugify(repo.project)}${cibles.length > 1 ? `__${i + 1}` : ''}`);
    const dir = path.join(cwd, rel);
    ensureDir(racine);
    if (fs.existsSync(dir)) await worktreeRevue.retirer(clone, dir);
    try {
      await git.run('git', ['worktree', 'add', '--detach', dir, choix.sha], { cwd: clone, onLog });
    } catch (e) {
      onLog(t('log.fil.depot-echec', { project: repo.project, message: String(e.message || e).split('\n')[0] }));
      await worktreeRevue.retirer(clone, dir);
      continue;
    }
    // La base du diff, quand on lit la branche de travail : ce qu'elle change se voit par `git diff <base>...HEAD`.
    const base = choix.quoi === 'travail' && c.base_branch && (await sha(clone, `refs/remotes/origin/${c.base_branch}`)) ? `origin/${c.base_branch}` : null;
    onLog(t(`log.fil.depot-${choix.quoi}`, { project: repo.project, branch: choix.branche, sha: choix.sha.slice(0, 8) }));
    out.push({ project: repo.project, rel, dir, clone, ...choix, base, rafraichi: rafraichis.get(clone) });
  }
  return out;
}

/** Retire ce que `poser` a sorti — même après un arrêt du job. */
async function retirer(depots, cwd) {
  for (const d of depots || []) await worktreeRevue.retirer(d.clone, d.dir);
  try { fs.rmSync(path.join(cwd, 'depots'), { recursive: true, force: true }); } catch { /* au prochain avis */ }
}

module.exports = { poser, retirer, choisir };
