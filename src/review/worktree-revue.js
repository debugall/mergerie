'use strict';
/* LE CODE QUE LA REVIEW LIT EST CELUI DE LA MERGE REQUEST.
 *
 * Le diff se calcule par refs (`origin/cible...origin/source`, ou les SHA d'une MR mergée) : le clone
 * partagé n'a jamais besoin d'être sorti sur la tête de la MR, et il ne l'était pas — il reste où
 * l'a laissé le dernier usage (branche par défaut, branche d'une convergence, d'une session). Or
 * l'agent de review ouvre les fichiers pour le contexte : il lisait donc une AUTRE version que celle
 * du diff, et pouvait signaler un manque qui n'existe que dans cette autre version.
 *
 * Sortir le clone partagé sur la tête de la MR n'est pas possible sans risque : une session de codage
 * ou une convergence peut y travailler au même moment. La review travaille donc dans un WORKTREE
 * DÉTACHÉ, au commit relu, à un chemin STABLE par merge request — la reprise de la session de review
 * (`local_session.session_cwd`) compare ce chemin — et retiré à la fin du run : rien ne s'accumule. */

const fs = require('fs');
const path = require('path');
const { execFileSync: execFile } = require('child_process');
const git = require('../git/git');
const { DATA_DIR, ensureDir, slugify } = require('../core/paths');
const { t } = require('../core/i18n');

const RACINE = path.join(DATA_DIR, 'review-worktrees');

const cheminPour = (repo, mr) => path.join(RACINE, `${slugify(repo.project)}__${mr.iid}`);

/* LE MÉNAGE PASSE AUSSI APRÈS UN « STOP » : `git.run` refuse toute commande une fois le job arrêté,
   et le clone garderait alors l'enregistrement d'un worktree disparu. On appelle donc git en direct,
   borné. */
function gitDirect(clone, args) {
  execFile('git', args, { cwd: clone, timeout: 30000, stdio: 'ignore' });
}
async function retirer(clone, dir) {
  try { gitDirect(clone, ['worktree', 'remove', '--force', dir]); } catch { /* on insiste ci-dessous */ }
  try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* le ménage n'échoue jamais un run */ }
  try { gitDirect(clone, ['worktree', 'prune']); } catch { /* idem */ }
}

/* Le commit relu : le premier `ref` qui se résout en commit dans le clone. */
async function resoudre(clone, refs) {
  for (const ref of refs) {
    if (!ref) continue;
    try {
      const sha = String((await git.run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: clone })).stdout || '').trim();
      if (sha) return sha;
    } catch { /* ref suivante */ }
  }
  return null;
}

/* Pose le worktree de la review au commit relu et rend son chemin, ou `null` (commit introuvable,
   `worktree add` refusé) : l'appelant retombe alors sur le clone partagé, et le journal le dit. */
async function poser(clone, repo, mr, refs, onLog = () => {}) {
  const sha = await resoudre(clone, refs);
  if (!sha) { onLog(t('log.review.worktree-none')); return null; }
  const dir = cheminPour(repo, mr);
  ensureDir(RACINE);
  if (fs.existsSync(dir)) await retirer(clone, dir);
  try {
    await git.run('git', ['worktree', 'add', '--detach', dir, sha], { cwd: clone, onLog });
  } catch (e) {
    onLog(t('log.review.worktree-failed', { message: String(e.message).split('\n')[0] }));
    await retirer(clone, dir);
    return null;
  }
  onLog(t('log.review.worktree', { sha: sha.slice(0, 8) }));
  return { dir, sha };
}

/* Worktrees restés d'un run interrompu (arrêt brutal du serveur) : ramassés au démarrage. Le clone
   oubliera leur enregistrement au prochain `worktree prune`. */
function gc() {
  if (!fs.existsSync(RACINE)) return 0;
  let n = 0;
  for (const nom of fs.readdirSync(RACINE)) {
    try { fs.rmSync(path.join(RACINE, nom), { recursive: true, force: true }); n += 1; } catch { /* au prochain démarrage */ }
  }
  return n;
}

module.exports = { RACINE, cheminPour, poser, retirer, gc };
