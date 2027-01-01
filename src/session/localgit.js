'use strict';
/* GIT EN PLACE, POUR UNE SESSION HORS DÉPÔT — facultatif, et seulement quand un nom de branche a
   été donné. Sans lui, `localcoder` reste ce qu'il a toujours été : l'agent écrit dans le dossier,
   rien n'est commité.

   Avec lui, le dossier de l'utilisateur reçoit le même parcours qu'un clone de Mergerie : la
   branche est posée AVANT l'agent, le commit et le push viennent APRÈS. La différence tient en
   une phrase — c'est SON dossier, avec son travail dedans —, d'où deux gardes que `taskrunner`
   n'a pas :
   — un dossier SALE n'empêche rien : ce qui y traîne avant la passe (modifié, non suivi) est
     relevé avec son empreinte, et le commit le LAISSE de côté tant que l'agent n'y a pas touché
     (le commit fait `add -A` : sans cela un `.env` partirait dans l'historique) ;
   — on ne jette jamais rien (`ensureCleanWorktree` fait un `clean -fd`, ici il détruirait le
     travail de l'utilisateur).
   La merge request et la convergence ne sont pas ici : elles demandent la forge, et vivent dans
   `jobs/apres-local.js`. */
const fs = require('node:fs');
const path = require('node:path');
const git = require('../git/git');
const { getConfig } = require('../data/config');
const { t } = require('../core/i18n');
const db = require('../db');
const { origineDuDossier } = require('../git/origine-dossier');
const { memeDepot } = require('../verify/verify');
const retouchesIntention = require('../review/retouches-intention');

const sortie = async (cwd, args) => (await git.run('git', args, { cwd })).stdout.trim();

/* Les règles de `git check-ref-format`, sans lancer git : la route valide à la création, avant
   qu'une session ne parte avec un nom que le checkout refuserait. */
function brancheValide(nom) {
  const n = String(nom || '').trim();
  if (!n || n === '@' || n.startsWith('-') || n.startsWith('/') || n.endsWith('/') || n.endsWith('.')) return false;
  if (n.includes('..') || n.includes('//') || n.includes('@{') || n.endsWith('.lock')) return false;
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(n)) return false;
  return !n.split('/').some((s) => !s || s.startsWith('.') || s.endsWith('.lock'));
}

/* Empreinte du contenu d'un fichier, `absent` quand il n'existe plus (ou n'est pas un fichier). */
async function empreinte(cwd, chemin) {
  try {
    if (!fs.statSync(path.join(cwd, chemin)).isFile()) return 'absent';
    return await sortie(cwd, ['hash-object', '--', chemin]);
  } catch { return 'absent'; }
}

/* Les fichiers sales du dossier, avec une empreinte de leur contenu (`absent` s'ils sont supprimés) :
   de quoi reconnaître, après la passe, ceux que l'agent n'a pas touchés. */
async function releverSales(cwd) {
  const brut = (await git.run('git', ['status', '--porcelain', '-z', '-uall'], { cwd })).stdout;
  const chemins = [];
  const morceaux = brut.split('\0').filter(Boolean);
  for (let i = 0; i < morceaux.length; i++) {
    const m = morceaux[i];
    chemins.push(m.slice(3));
    if (m[0] === 'R' || m[0] === 'C') i += 1;   // le chemin d'origine suit
  }
  const sales = new Map();
  for (const c of chemins) sales.set(c, await empreinte(cwd, c));
  return sales;
}

async function estDepotGit(cwd) {
  try { return (await sortie(cwd, ['rev-parse', '--is-inside-work-tree'])) === 'true'; } catch { return false; }
}

/** La branche courante, ou `null` en HEAD détaché. */
async function brancheCourante(cwd) {
  const b = await sortie(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '');
  return b && b !== 'HEAD' ? b : null;
}

/**
 * Place la branche de la session dans le dossier, avant que l'agent n'y touche.
 * @returns {Promise<{ base: string|null, sales: Map<string,string> }>} `base` = la branche sur
 *   laquelle se trouvait le dossier (le point de départ de la MR), `null` quand il était déjà sur la
 *   branche de la session ; `sales` = ce qui traînait avant la passe, à passer à `enregistrer`.
 */
async function preparer(cwd, branch, onLog = () => {}, { depart = null } = {}) {
  if (!(await estDepotGit(cwd))) throw new Error(t('err.local.git-not-repo', { path: cwd }));
  const courante = await brancheCourante(cwd);
  const sales = await releverSales(cwd);
  if (courante === branch) return { base: null, sales };
  if (sales.size) onLog(t('log.local.git-dirty-kept', { n: sales.size }));
  if (await git.refExists(cwd, `refs/heads/${branch}`)) await git.checkoutBranch(cwd, branch, onLog);
  else if (await git.refExists(cwd, `origin/${branch}`)) await git.createBranchFrom(cwd, branch, `origin/${branch}`, onLog);
  else if (depart) {
    git.assertSha(depart);
    /* UN REJEU : la branche neuve part du commit d'où l'originale était partie. Un commit absent du dossier ne
       se remplace pas par HEAD en silence — on comparerait deux codes différents. */
    const present = await git.run('git', ['cat-file', '-e', `${depart}^{commit}`], { cwd }).then(() => true, () => false);
    if (!present) throw new Error(t('err.task.replay-sha-missing', { sha: String(depart).slice(0, 10) }));
    onLog(t('log.task.branch-replay', { branch, sha: String(depart).slice(0, 10) }));
    await git.run('git', ['checkout', '-b', branch, depart], { cwd, onLog });
  } else await git.run('git', ['checkout', '-b', branch], { cwd, onLog });
  return { base: courante, sales };
}

/** Le commit où se trouve le dossier, `null` hors dépôt git : le point de départ qu'un rejeu reprendra. */
async function headSiGit(cwd) {
  if (!(await estDepotGit(cwd))) return null;
  return sortie(cwd, ['rev-parse', 'HEAD']).catch(() => null);
}

/* LE GARDE-FOU DE L'INTENTION, pour un dossier hors dépôt : son remote `origin` dit quel dépôt enregistré il est ; s'il
   pousse sur la branche d'une MR déjà revue, ce que ses commits retirent de commentaires, de tests ou de documentation
   attend la revue suivante (`review/retouches-intention.js`). Un remote inconnu : rien, comme pour l'ouverture de la MR. */
async function noterRetouches(cwd, branch, onLog) {
  try {
    const remote = origineDuDossier(cwd);
    if (!remote) return;
    const repo = db.prepare('SELECT id, url FROM repo').all().find((r) => memeDepot(r.url, remote));
    if (!repo) return;
    const r = await retouchesIntention.noterAvantPush(cwd, repo.id, branch, getConfig());
    if (r) onLog(t('log.task.retouches', { n: r.n, count: r.n }));
  } catch { /* jamais au prix du push */ }
}

/**
 * Commit (et push) de ce que l'agent a écrit. Rien à commiter n'est pas une erreur : l'agent a pu
 * répondre au lieu de coder — le retour de la passe le dit déjà.
 * @returns {Promise<{ committed: boolean, sha: string, pushed: boolean }>}
 */
async function enregistrer(cwd, { branch, message, push, sales }, onLog = () => {}) {
  onLog(`commit : ${message}`);
  let committed;
  if (sales && sales.size) {
    await git.run('git', ['add', '-A'], { cwd, onLog });
    const intacts = [];
    for (const [c, h] of sales) if (await empreinte(cwd, c) === h) intacts.push(c);
    for (const c of intacts) await git.run('git', ['reset', '-q', '--', c], { cwd }).catch(() => {});
    const reste = await sortie(cwd, ['diff', '--cached', '--name-only']);
    if (reste) { await git.run('git', ['commit', '-m', message], { cwd, onLog }); committed = true; } else committed = false;
  } else {
    committed = await git.commitAll(cwd, message, onLog);
  }
  const sha = await git.headSha(cwd);
  let pushed = false;
  /* Pousser une branche sans commit de plus que `origin/<branche>` n'a pas de sens ; mais une
     relance après un push refusé n'a rien à commiter ET quelque chose à pousser : on regarde. */
  if (push && (committed || await git.nonPousses(cwd, branch) || !(await git.refExists(cwd, `origin/${branch}`)))) {
    onLog(`push : git push -u origin ${branch}`);
    await noterRetouches(cwd, branch, onLog);
    await git.pushBranch(cwd, branch, onLog, git.secretsOf(getConfig()));
    pushed = true;
    onLog(t('log.task.pushed'));
  } else if (!push) {
    onLog(t('log.task.commit-ready'));
  }
  return { committed, sha, pushed };
}

module.exports = { brancheValide, estDepotGit, brancheCourante, preparer, enregistrer, headSiGit };
