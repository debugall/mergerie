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
const sansFinDeLigne = (x) => String(x).replace(/[\r\n]+$/, '');
const existe = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
/* Le test de git (`is_git_directory`) : un `HEAD` VALIDE (lien vers `refs/…`, `ref: refs/…` ou un identifiant), et
   `objects` + `refs` accessibles dans le dossier COMMUN (celui que désigne `commondir`, sinon lui-même). */
function communDe(d) {
  try { return path.resolve(d, sansFinDeLigne(fs.readFileSync(path.join(d, 'commondir'), 'utf8'))); } catch (e) { if (e.code === 'ENOENT') return d; throw e; }
}
function teteValide(d) {
  const p = path.join(d, 'HEAD');
  try {
    if (fs.lstatSync(p).isSymbolicLink() && fs.readlinkSync(p).startsWith('refs/')) return true;
    const t = fs.readFileSync(p, 'utf8');
    return /^ref:\s*refs\//.test(t) || /^(?:[0-9a-f]{64}|[0-9a-f]{40})/i.test(t);
  } catch { return false; }
}
function estDossierGit(d) {
  if (!teteValide(d)) return false;
  try {
    const c = communDe(d);
    fs.accessSync(path.join(c, 'objects'), fs.constants.X_OK);
    fs.accessSync(path.join(c, 'refs'), fs.constants.X_OK);
    return true;
  } catch { return false; }
}
/* EN PLUS de la découverte, et sans en dépendre : à CHAQUE niveau jusqu'à la racine, tout `.git` et tout dossier
   portant un `HEAD` est relevé (nature, cible, contenu d'un fichier `.git`, validité, config, hooks). Si notre lecture
   s'écarte un jour de celle de git, un leurre qui devient dépôt — ou l'inverse — change quand même ce relevé.
   Le CONTENU de `HEAD` n'y entre pas : l'utilisateur change de branche en travaillant. */
function releveDesNiveaux(depart, dejaReleve = null) {
  const h = crypto.createHash('sha256');
  const candidat = (d) => {
    let c = d;
    try { c = communDe(d); } catch { c = `illisible:${d}`; }
    // Le dépôt retenu par la découverte a déjà ses champs (`config`, `hooks`) : ici on ne garde que sa présence.
    if (c === dejaReleve) return [d, teteValide(d), estDossierGit(d), c].join('|');
    return [d, teteValide(d), estDossierGit(d), c, empreinteFichier(path.join(c, 'config')), empreinteDossier(path.join(c, 'hooks')),
      empreinteFichier(path.join(d, 'config.worktree')), empreinteFichier(path.join(d, 'commondir'))].join('|');
  };
  for (let dossier = depart; ;) {
    const point = path.join(dossier, '.git');
    if (existe(point)) {
      let nature = 'illisible'; let reel = ''; let brut = '';
      try {
        const st = fs.statSync(point);
        reel = fs.realpathSync(point);
        nature = st.isDirectory() ? 'dossier' : st.isFile() ? 'fichier' : 'autre';
        if (st.isFile()) {
          const contenu = fs.readFileSync(point);
          brut = crypto.createHash('sha256').update(contenu).digest('hex');
          const t = contenu.toString('utf8');
          if (t.startsWith('gitdir: ')) h.update(`cible\0${candidat(path.resolve(dossier, sansFinDeLigne(t.slice(8))))}\0`);
        } else if (st.isDirectory()) h.update(`dans\0${candidat(point)}\0`);
      } catch { nature = 'illisible'; }
      h.update(`point\0${point}\0${nature}\0${reel}\0${brut}\0`);
    }
    if (existe(path.join(dossier, 'HEAD'))) h.update(`nu\0${candidat(dossier)}\0`);
    const parent = path.dirname(dossier);
    if (parent === dossier) return h.digest('hex');
    dossier = parent;
  }
}
function dossiersGitParFichiers(cwd) {
  /* LA DÉCOUVERTE DE GIT, refaite en lisant des fichiers : on part du chemin RÉEL du dossier, et à chaque niveau on
     regarde `.git` (fichier `gitdir: …` ou dossier git valide), puis si le dossier EST lui-même un dossier git (dépôt
     nu), puis on remonte. Tout ce qui s'écarte de ce que git accepterait est « irrésolu », jamais « rien à relever ».
     `traces` : les `.git` rencontrés qui ne sont pas des dépôts — git les ignore, mais leur apparition se voit. */
  let dossier;
  try { dossier = fs.realpathSync(cwd); } catch { return { irresolu: `cwd:${cwd}` }; }
  const depart = dossier;
  const traces = [];
  const commun = (propre) => {
    try { return path.resolve(propre, sansFinDeLigne(fs.readFileSync(path.join(propre, 'commondir'), 'utf8'))); } catch { return propre; }
  };
  for (;;) {
    const point = path.join(dossier, '.git');
    if (existe(point)) {
      let st;
      try { st = fs.statSync(point); } catch { return { irresolu: point }; }   // lien cassé, entrée illisible
      let reel;
      try { reel = fs.realpathSync(point); } catch { return { irresolu: point }; }
      if (st.isFile()) {
        let brut;
        try { brut = fs.readFileSync(point); } catch { return { irresolu: point }; }
        const texte = brut.toString('utf8');
        // Comme git : le fichier COMMENCE par « gitdir: », seule la fin de ligne est retirée.
        if (!texte.startsWith('gitdir: ')) return { irresolu: point };
        const cible = sansFinDeLigne(texte.slice('gitdir: '.length));
        if (!cible || /[\r\n]/.test(cible)) return { irresolu: point };
        const propre = path.resolve(dossier, cible);
        if (!estDossierGit(propre)) return { irresolu: point };
        return { depart, point, reel, propre, commun: commun(propre), brut: crypto.createHash('sha256').update(brut).digest('hex'), traces };
      }
      if (st.isDirectory() && estDossierGit(point)) return { depart, point, reel, propre: point, commun: commun(point), brut: '', traces };
      traces.push(point);   // pas un dépôt pour git : on le note et on continue vers le parent
    }
    if (estDossierGit(dossier)) return { depart, point: dossier, reel: dossier, propre: dossier, commun: commun(dossier), brut: 'nu', traces };
    const parent = path.dirname(dossier);
    if (parent === dossier) return { depart, aucun: true, traces };
    dossier = parent;
  }
}
function empreindreDossierVivant(cwd) {
  const g = dossiersGitParFichiers(cwd);
  const rien = { config: 'introuvable', hooks: 'introuvable', configWorktree: 'introuvable' };
  /* `depot` : OÙ est le dépôt — le chemin réel du projet, l'entrée trouvée, ce qu'elle désigne, le contenu brut d'un
     fichier `.git`, les `.git` invalides croisés. Un dépôt apparu plus près (nu compris), un lien redirigé, un
     `gitdir:` réécrit changent cette valeur. Un cas irrésolu n'a pas d'empreinte CONSTANTE : il ne se compare égal à rien. */
  if (g.irresolu) return { depot: `irresolu:${g.irresolu}:${Date.now()}:${Math.random()}`, ...rien };
  if (g.aucun) return { depot: `aucun|${g.depart}|${g.traces.join(',')}|${releveDesNiveaux(g.depart)}`, ...rien };
  return {
    depot: [g.depart, g.point, g.reel, g.propre, g.commun, g.brut, g.traces.join(','), releveDesNiveaux(g.depart, g.commun)].join('|'),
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
