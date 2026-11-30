'use strict';
/* RÉCUPÉRER DANS UNE BRANCHE LES MODIFICATIONS D'UNE AUTRE — sans conflit, ou pas du tout.
 *
 * Le geste de la chronologie (Git → Explorateur) : aligner une branche de fonctionnalité sur
 * `main` avant de continuer. Deux temps, et le second n'existe que si le premier est propre :
 *
 * 1. VÉRIFIER, sans rien toucher : `git merge-tree --write-tree` rejoue le merge en mémoire, dans
 *    le clone partagé, sans worktree ni index — ni la branche ni le clone ne bougent. Il dit s'il
 *    y a quelque chose à récupérer, et quels fichiers seraient en conflit.
 * 2. RÉCUPÉRER : le merge de l'onglet Git → Merge (`gitmerge`), dans son worktree détaché, commité
 *    avec son message par défaut puis poussé — sans forçage. En cas de conflit, on ne résout RIEN
 *    ici : c'est précisément le cas qu'on veut regarder à la main, dans Git → Merge.
 */

const db = require('../db');
const git = require('./git');
const gitgraph = require('./gitgraph');
const gitmerge = require('./gitmerge');
const { t } = require('../core/i18n');

function repoDe(id) {
  const r = db.prepare('SELECT * FROM repo WHERE id = ?').get(Number(id));
  if (!r) throw new Error(t('err.depot-introuvable'));
  return r;
}

async function sortie(cwd, args, opts = {}) {
  return (await git.run('git', args, { cwd, ...opts })).stdout.trim();
}

/** { etat: 'a_jour' | 'propre' | 'conflit' | 'sans_ancetre', commits, conflits: [chemin] } */
async function verifier(cfg, { repo_id: repoId, source, target }, onLog = () => {}) {
  if (!source || !target) throw new Error(t('err.merge.branches-required'));
  if (source === target) throw new Error(t('err.merge.same-branch'));
  const repo = repoDe(repoId);
  const clone = await git.ensureRepo(cfg, repo, onLog);
  await gitgraph.fetchRepo(clone, onLog);   // l'état de la forge, pas celui du dernier passage
  for (const ref of [`origin/${target}`, `origin/${source}`]) {
    if (!await git.refExists(clone, ref)) throw new Error(t('err.merge.ref-missing', { ref }));
  }
  const commits = Number(await sortie(clone, ['rev-list', '--count', `origin/${target}..origin/${source}`])) || 0;
  if (!commits) return { etat: 'a_jour', commits: 0, conflits: [] };
  const base = await sortie(clone, ['merge-base', `origin/${target}`, `origin/${source}`], { okCodes: [1] });
  if (!base) return { etat: 'sans_ancetre', commits, conflits: [] };
  /* Code 0 : fusion propre. Code 1 : conflits — la sortie donne l'arbre, puis un chemin par
     ligne (`--name-only`), sans les messages d'information (`--no-messages`). */
  const r = await git.run('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages',
    `origin/${target}`, `origin/${source}`], { cwd: clone, okCodes: [1] });
  if (r.code === 0) return { etat: 'propre', commits, conflits: [] };
  const conflits = [...new Set(r.stdout.split('\n').slice(1).map((l) => l.trim()).filter(Boolean))];
  return { etat: 'conflit', commits, conflits };
}

/** Vérifie à nouveau (la forge a pu bouger depuis), puis merge, commite et pousse — si propre. */
async function recuperer(cfg, { repo_id: repoId, source, target }, onLog = () => {}) {
  const v = await verifier(cfg, { repo_id: repoId, source, target }, onLog);
  if (v.etat !== 'propre') return v;
  let m = await gitmerge.demarrer(cfg, { repo_id: repoId, source, target }, onLog);
  /* Conflit apparu entre la vérification et le merge : on le laisse ouvert dans Git → Merge,
     où il se résout à la main — exactement ce qu'on aurait fait. */
  if (m.status === 'conflict') return { etat: 'conflit', commits: v.commits, conflits: m.conflits, merge_id: m.id };
  m = await gitmerge.commiter(m.id, m.message, onLog);
  m = await gitmerge.pousser(cfg, m.id, onLog);
  return { etat: 'recupere', commits: v.commits, conflits: [], merge_id: m.id, commit_sha: m.commit_sha };
}

module.exports = { verifier, recuperer };
