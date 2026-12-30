'use strict';
/* LECTURE SEULE, PROUVÉE APRÈS COUP (plan_secure.md, lot A, point 5).
 *
 * `--restricted`, `Write`/`Edit` interdits : c'est ce que les FLAGS du CLI promettent. Ça ne
 * dit rien de Copilot, qui n'a pas d'équivalent vérifié, ni d'un CLI qui aurait un bug, ni d'un
 * outil qu'on aurait oublié d'interdire. La preuve, ici, n'est pas demandée à l'agent : on relève
 * l'état du dépôt avant le run, et on le compare à ce qu'il est après.
 *
 * QUATRE CHOSES, parce que `git status --porcelain` ne voit que le suivi Git normal :
 *   — HEAD (rev-parse) : un commit ne devrait jamais bouger pendant une lecture ;
 *   — le statut (status --porcelain) : fichiers modifiés, créés, supprimés, dans l'INDEX ou pas ;
 *   — `.git/config` : hors du suivi Git — un remote ou un alias ajouté là n'apparaît dans AUCUN
 *     `git status` ;
 *   — `.git/hooks` : hors du suivi Git aussi — un hook planté ici ne s'exécute pas sous les
 *     commandes DURCIES de Mergerie (`git.durcissement()` vide `core.hooksPath`), mais tournerait
 *     à la prochaine commande git lancée par l'utilisateur ou un autre outil, sans rapport avec
 *     ce run.
 *
 * `--git-common-dir` (pas `--git-dir`) pour `config`/`hooks` : dans un WORKTREE, ils sont
 * PARTAGÉS avec le dépôt principal — c'est `--git-dir` qui varie d'un worktree à l'autre.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { run } = require('./git');

async function sortieOuNull(cmd, args, cwd) {
  try { return (await run(cmd, args, { cwd })).stdout; } catch { return null; }
}

async function dossierGit(cwd, commun) {
  const sortie = await sortieOuNull('git', ['rev-parse', commun ? '--git-common-dir' : '--git-dir'], cwd);
  if (sortie == null) return null;
  const rel = sortie.trim();
  return path.isAbsolute(rel) ? rel : path.resolve(cwd, rel);
}

/* Empreinte d'un fichier hors suivi Git (`.git/config`) : absent → une valeur constante
   distincte de « illisible », pour qu'un fichier qui apparaît ou disparaît compte comme un
   changement au même titre qu'un contenu différent. */
function empreinteFichier(chemin) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(chemin)).digest('hex');
  } catch { return 'absent'; }
}

/* Empreinte d'un DOSSIER hors suivi Git (`.git/hooks`) : noms ET contenus, triés — un hook
   renommé ou son contenu changé doit se voir, l'ordre du système de fichiers ne doit pas. */
function empreinteDossier(chemin) {
  let noms;
  try { noms = fs.readdirSync(chemin).sort(); } catch { return 'absent'; }
  const h = crypto.createHash('sha256');
  for (const nom of noms) {
    h.update(nom);
    h.update(empreinteFichier(path.join(chemin, nom)));
  }
  return h.digest('hex');
}

/** L'état du dépôt à cet instant — à appeler avant ET après un run en lecture seule. */
async function empreindre(cwd) {
  const [head, statut] = await Promise.all([
    sortieOuNull('git', ['rev-parse', 'HEAD'], cwd),
    sortieOuNull('git', ['status', '--porcelain'], cwd),
  ]);
  const commun = await dossierGit(cwd, true);
  return {
    head: head == null ? null : head.trim(),
    statut: statut == null ? null : statut.trim(),
    config: commun ? empreinteFichier(path.join(commun, 'config')) : 'introuvable',
    hooks: commun ? empreinteDossier(path.join(commun, 'hooks')) : 'introuvable',
  };
}

/** `null` si rien n'a bougé, sinon la liste des champs qui ont changé (pour le journal).
 *  Pas de dépôt AVANT le run (hors dépôt, dossier qui n'est pas un clone) : rien à comparer,
 *  jamais un « compromis ». Mais un dépôt LISIBLE avant et illisible après (`.git` supprimé,
 *  par exemple) EST un changement — on ne l'efface pas en traitant l'échec comme une absence
 *  de preuve des deux côtés. */
function comparer(avant, apres) {
  if (!avant || avant.head == null) return null;
  if (!apres) return ['head', 'statut', 'config', 'hooks'];
  const changes = ['head', 'statut', 'config', 'hooks'].filter((c) => avant[c] !== apres[c]);
  return changes.length ? changes : null;
}

/* UN DOSSIER DE TRAVAIL DE L'UTILISATEUR ouvert en lecture à un agent (dépôt local lu par un plan) : il y travaille
   peut-être pendant le run, donc `head` et `statut` ne prouvent rien. Ce que LUI ne change pas en codant — la
   configuration du dépôt et ses hooks — est ce qu'un agent détourné y planterait : c'est cela qu'on relève.

   SANS LANCER GIT : ce dépôt n'est pas un clone de Mergerie, et APRÈS le run sa configuration est justement ce dont
   on doute — un `git status` y exécuterait un `core.fsmonitor` planté. Le dossier git se trouve en lisant des
   fichiers : `.git` est un dossier, ou un fichier `gitdir: …` (worktree, sous-module) dont `commondir` désigne le
   dépôt principal, où vivent `config` et `hooks`. `config.worktree` est propre au worktree.
   Limite connue : un `core.hooksPath` ou un `include.path` DÉJÀ posés par l'utilisateur pointent hors de `.git` ; ce
   qu'ils désignent n'est pas relevé (un changement de ces réglages, lui, l'est : il est dans `config`). */
function dossiersGitParFichiers(cwd) {
  /* Comme git : on REMONTE jusqu'au premier `.git` (un projet peut être un sous-dossier d'un dépôt), et on SUIT un
     lien symbolique. `point` est l'entrée trouvée ; `propre` reste null quand elle existe mais ne se résout pas. */
  let dossier = path.resolve(cwd);
  for (;;) {
    const point = path.join(dossier, '.git');
    let st = null;
    try { st = fs.statSync(point); } catch { st = fs.existsSync(point) || estLien(point) ? 'illisible' : null; }
    if (st) {
      let propre = null;
      if (st !== 'illisible' && st.isDirectory()) propre = point;
      else if (st !== 'illisible' && st.isFile()) {
        try {
          const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(point, 'utf8'));
          if (m) propre = path.resolve(dossier, m[1].trim());
        } catch { /* illisible : `propre` reste null */ }
      }
      let reel = null;
      try { reel = fs.realpathSync(point); } catch { /* lien cassé */ }
      if (!propre) return { point, reel, propre: null, commun: null };
      let commun = propre;
      try { commun = path.resolve(propre, fs.readFileSync(path.join(propre, 'commondir'), 'utf8').trim()); } catch { /* dépôt simple */ }
      return { point, reel, propre, commun };
    }
    const parent = path.dirname(dossier);
    if (parent === dossier) return null;
    dossier = parent;
  }
}
function estLien(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } }
function empreindreDossierVivant(cwd) {
  const g = dossiersGitParFichiers(cwd);
  if (!g) return { depot: 'aucun', config: 'introuvable', hooks: 'introuvable', configWorktree: 'introuvable' };
  /* `depot` : OÙ est le dépôt (l'entrée `.git` et ce qu'elle désigne vraiment) — un `.git` apparu plus près, un
     lien redirigé ou un `gitdir:` réécrit changent cette valeur même si les fichiers relevés se ressemblent.
     Une entrée qui ne se résout pas n'a pas d'empreinte CONSTANTE : elle ne se compare égale à rien. */
  if (!g.propre) return { depot: `irresolu:${g.point}:${Date.now()}:${Math.random()}`, config: 'introuvable', hooks: 'introuvable', configWorktree: 'introuvable' };
  return {
    depot: `${g.point}|${g.reel}|${g.propre}|${g.commun}`,
    config: empreinteFichier(path.join(g.commun, 'config')),
    hooks: empreinteDossier(path.join(g.commun, 'hooks')),
    configWorktree: empreinteFichier(path.join(g.propre, 'config.worktree')),
  };
}
/** `null` si rien n'a bougé, sinon les champs changés. Un `.git` apparu pendant le run compte. */
function comparerDossierVivant(avant, apres) {
  if (!avant) return null;   // jamais relevé : ce dossier n'a pas été ouvert à l'agent
  const changes = ['depot', 'config', 'hooks', 'configWorktree'].filter((c) => !apres || avant[c] !== apres[c]);
  return changes.length ? changes : null;
}

module.exports = { empreindre, comparer, empreindreDossierVivant, comparerDossierVivant };
