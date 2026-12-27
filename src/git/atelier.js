'use strict';
/* « DÉPÔT LOCAL » (Git → Dépôt local) : un petit client git sur UN projet d'un répertoire local —
   ce qui a changé, le diff de chaque fichier, annuler, indexer, commiter, pousser. Le stash et
   l'historique vivent à côté (`atelier-stash.js`, `atelier-historique.js`) et passent par les
   mêmes portes que celles-ci : `dossier`, `g`, `verrou`, `sauvegarder`.

   ⚠ Ces dépôts sont ceux de l'utilisateur, avec son travail en cours dedans (même règle que
   `localrepos.js`). Tout geste qui JETTE quelque chose — annuler un fichier, ramener la branche
   à un commit — commence par en faire une SAUVEGARDE hors du dépôt, qu'on peut rétablir. Le
   reflog ne couvre ni un fichier jamais commité ni une modification jamais indexée.

   Les chemins de fichiers qu'envoie l'écran ne servent jamais tels quels : ils doivent figurer
   dans le `git status` que le serveur relit lui-même. C'est ce qui empêche un `../` de faire
   supprimer un fichier hors du dépôt. */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const git = require('./git');
const localrepos = require('./localrepos');
const sousModules = require('./atelier-sousmodules');
const { DATA_DIR } = require('../core/paths');
const { t } = require('../core/i18n');

const isDemo = () => process.env.MERGERIE_DEMO === '1';
const MAX_FICHIERS = 1000;
const DIFF_MAX = 512 * 1024;
const SAUVEGARDES = () => path.join(DATA_DIR, 'atelier-sauvegardes');
const SAUVEGARDES_GARDEES = 100;
// L'arbre vide de git : la référence d'un dépôt qui n'a encore aucun commit.
const ARBRE_VIDE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const erreur = (cle, vars, status) => Object.assign(new Error(t(cle, vars)), status ? { status } : {});

/* Le dossier d'un projet. En démo, la machine de l'utilisateur n'existe pas : les projets du
   répertoire fictif ont une VRAIE copie de travail semée dans le dossier de données
   (`demo-seed.js`, `<data>/poste/<projet>`), pour que l'écran se manipule pour de bon. */
function dossier(rootId, name) {
  const nm = String(name || '').trim();
  let dir;
  if (isDemo()) {
    if (!/^[\w.-]+$/.test(nm) || nm === '.' || nm === '..') throw erreur('err.local-project.invalid-name', { name: nm });
    dir = path.join(DATA_DIR, 'poste', nm);
    if (!fs.existsSync(path.join(dir, '.git'))) throw erreur('err.atelier.demo-absent', { name: nm });
    return dir;
  }
  dir = localrepos.projectDir(rootId, nm);
  if (!localrepos.isGitRepo(dir)) throw erreur('err.local-project.not-git', { name: nm });
  return dir;
}

/* Git dans le dossier de l'utilisateur, par la porte durcie de `git.run` (ni hook, ni diff
   externe), SANS le jeton de la forge : `GIT_CONFIG_COUNT=0` neutralise les en-têtes que
   `envGit` pose pour nos propres clones. Ses remotes s'authentifient par ses moyens à lui.
   `GIT_LITERAL_PATHSPECS` : un fichier nommé `[a].js` ou `*.log` est un NOM, pas un motif —
   sans lui, annuler ce fichier-là annulerait aussi tous ceux que le motif attrape. */
const ENV_ATELIER = { GIT_CONFIG_COUNT: '0', GIT_LITERAL_PATHSPECS: '1' };
/* SSH SANS INVITE, MAIS AVEC LA CLÉ DU DÉPÔT. `BatchMode=yes` : jamais de question qu'on ne verrait pas. On le
   posait par `GIT_SSH_COMMAND='ssh -o BatchMode=yes'` — or cette variable REMPLACE le `core.sshCommand` du dépôt
   (`ssh -i ~/.ssh/cle_du_projet`, la façon courante d'avoir une clé par dépôt) : le push partait avec la clé par
   défaut et le serveur répondait « Could not read from remote repository », alors que le même push passait dans
   le terminal et l'éditeur. On PROLONGE donc la commande que git aurait utilisée, au lieu de la remplacer. Lue
   seulement pour les commandes qui joignent un distant : un `git config` de plus par `status` se paierait. */
const RESEAU = new Set(['push', 'fetch', 'pull', 'ls-remote', 'clone', 'submodule', 'remote']);
/* MAIS PAS N'IMPORTE QUELLE COMMANDE. Le `.git/config` d'un dossier n'est pas forcément écrit par son propriétaire
   (une archive décompressée, un dossier copié) : c'est pour cela que `git.run` coupe déjà hooks et pilotes de diff.
   Une valeur posée au niveau global ou système est celle de l'utilisateur : prise telle quelle. Une valeur du
   DÉPÔT n'est acceptée que sous sa forme utile — `ssh` avec une clé (`-i`), un port (`-p`), `IdentitiesOnly`,
   `-4`/`-6` — et reconstruite entre apostrophes ; tout le reste (`ProxyCommand`, un autre programme, un caractère du
   shell) est ignoré, et l'échec qui suit le dit. */
function sshDuDepot(valeur) {
  const v = String(valeur || '').trim();
  if (!/^[\w./~@:+=, -]+$/.test(v)) return null;
  const mots = v.split(/\s+/);
  if (mots.shift() !== 'ssh') return null;
  const out = ['ssh'];
  while (mots.length) {
    const m = mots.shift();
    if (m === '-4' || m === '-6') out.push(m);
    else if (m === '-i' && mots.length && !mots[0].startsWith('-')) out.push('-i', `'${mots.shift()}'`);
    else if (m === '-p' && /^\d{1,5}$/.test(mots[0] || '')) out.push('-p', mots.shift());
    else if (m === '-o' && /^IdentitiesOnly=(yes|no)$/i.test(mots[0] || '')) out.push('-o', mots.shift());
    else return null;
  }
  return out.join(' ');
}
async function commandeSsh(dir, env) {
  let sortie = '';
  /* `-z` : portée et valeur séparées par un octet NUL, qu'une valeur ne peut pas contenir. En texte, une valeur du
     dépôt écrite sur deux lignes (« x », puis « global<tab>commande ») se faisait passer pour une valeur globale. */
  try { sortie = (await git.run('git', ['config', '-z', '--show-scope', '--get', 'core.sshCommand'], { cwd: dir, okCodes: [0, 1], env })).stdout; } catch { sortie = ''; }
  const [portee, valeur = ''] = String(sortie).split('\0');
  if (!portee) return { commande: 'ssh', ignoree: false };
  if (portee === 'global' || portee === 'system') return { commande: valeur.trim() || 'ssh', ignoree: false };
  const sure = /[\r\n\t]/.test(valeur) ? null : sshDuDepot(valeur);
  return { commande: sure || 'ssh', ignoree: !sure };
}
async function g(dir, args, opts = {}) {
  const env = { ...ENV_ATELIER, ...(opts.env || {}) };
  let ignoree = false;
  if (!process.env.GIT_SSH_COMMAND) {
    let commande = 'ssh';
    if (args.some((a) => RESEAU.has(String(a)))) ({ commande, ignoree } = await commandeSsh(dir, env));
    env.GIT_SSH_COMMAND = `${commande} -o BatchMode=yes`;
  }
  try { return await git.run('git', args, { cwd: dir, okCodes: opts.okCodes, env }); } catch (e) {
    // La commande du dépôt a été écartée : si le distant refuse, c'est la première chose à savoir.
    if (ignoree && e && e.message) e.message = `${e.message}\n${t('err.atelier.ssh-ignoree')}`;
    throw e;
  }
}
/* Les dernières lignes utiles d'une erreur git, sans la commande que `git.run` met en tête. CINQ, pas trois : un
   refus ssh tient en quatre lignes et la cause est la première (« Permission denied (publickey) ») — à trois, il
   ne restait que la phrase générique de git, qui ne dit pas quoi corriger ; la cinquième est notre note quand la
   commande ssh du dépôt a été écartée. */
const raison = (e) => String((e && e.message) || e).split('\n').map((l) => l.trim())
  .filter((l) => l && !/^(hint|astuce)\s*:/i.test(l)).slice(-5).join(' ').slice(0, 600);

/* Une opération à la fois PAR DÉPÔT : deux clics rapprochés lanceraient deux git sur le même
   index, et le second échouerait sur `index.lock` avec un message incompréhensible. */
const files = new Map();
function verrou(dir, fn) {
  const avant = files.get(dir) || Promise.resolve();
  const suite = avant.catch(() => {}).then(fn);
  files.set(dir, suite);
  suite.finally(() => { if (files.get(dir) === suite) files.delete(dir); }).catch(() => {});
  return suite;
}

/* ---------- État ---------- */

function nature(x, y) {
  if (x === 'R' || y === 'R') return 'renomme';
  if (x === 'A') return 'ajoute';            // avant « supprimé » : ajouté puis effacé n'est pas dans HEAD
  if (x === 'D' || y === 'D') return 'supprime';
  return 'modifie';
}

async function lireStatut(dir) {
  const { stdout } = await g(dir, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
    { env: { GIT_OPTIONAL_LOCKS: '0' } });
  const out = { branch: null, detached: false, sha: null, upstream: null, ahead: 0, behind: 0, files: [], tronque: false };
  const champs = stdout.split('\0');
  for (let i = 0; i < champs.length; i++) {
    const l = champs[i];
    if (!l) continue;
    if (l.startsWith('# ')) {
      const [, cle, ...reste] = l.split(' ');
      const v = reste.join(' ');
      if (cle === 'branch.oid') out.sha = v === '(initial)' ? null : v;
      else if (cle === 'branch.head') { out.detached = v === '(detached)'; out.branch = out.detached ? null : v; }
      else if (cle === 'branch.upstream') out.upstream = v;
      else if (cle === 'branch.ab') { const m = /\+(\d+) -(\d+)/.exec(v); if (m) { out.ahead = +m[1]; out.behind = +m[2]; } }
      continue;
    }
    const p = l.split(' ');
    let f = null;
    if (l[0] === '1') f = { path: p.slice(8).join(' '), x: p[1][0], y: p[1][1] };
    else if (l[0] === '2') { f = { path: p.slice(9).join(' '), x: p[1][0], y: p[1][1], orig: champs[i + 1] }; i += 1; }
    else if (l[0] === 'u') f = { path: p.slice(10).join(' '), x: p[1][0], y: p[1][1], nature: 'conflit' };
    else if (l[0] === '?') f = { path: l.slice(2), x: '?', y: '?', nature: 'nouveau' };
    if (!f) continue;
    // Un sous-module : le champ `S<c><m><u>` dit ce qui a changé dedans (`atelier-sousmodules.js`).
    if (l[0] === '1' || l[0] === '2') { const sm = sousModules.lireChamp(p[2]); if (sm) f.sousModule = sm; }
    if (out.files.length >= MAX_FICHIERS) { out.tronque = true; continue; }
    f.nature = f.nature || nature(f.x, f.y);
    f.indexe = f.nature !== 'nouveau' && f.nature !== 'conflit' && f.x !== '.';
    f.nonIndexe = f.nature === 'nouveau' || f.nature === 'conflit' || f.y !== '.';
    out.files.push(f);
  }
  return out;
}

// Lignes ajoutées / retirées par fichier, depuis le dernier commit (indexé ou non, confondus).
async function compterLignes(dir, st) {
  const parChemin = new Map(st.files.map((f) => [f.path, f]));
  try {
    const { stdout } = await g(dir, ['diff', '--numstat', '-z', '-M', st.sha ? 'HEAD' : ARBRE_VIDE]);
    const c = stdout.split('\0');
    for (let i = 0; i < c.length; i++) {
      const m = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(c[i]);
      if (!m) continue;
      let chemin = m[3];
      if (!chemin) { chemin = c[i + 2]; i += 2; }      // renommage : « a\td\t\0ancien\0nouveau »
      const f = parChemin.get(chemin);
      if (!f) continue;
      if (m[1] === '-') f.binaire = true;
      else { f.plus = +m[1]; f.moins = +m[2]; }
    }
  } catch { /* les compteurs sont un confort */ }
  // Un fichier jamais suivi n'apparaît pas dans `git diff` : on compte ses lignes à la main.
  for (const f of st.files) {
    if (f.nature !== 'nouveau') continue;
    try {
      const abs = path.join(dir, f.path);
      const taille = fs.statSync(abs).size;
      if (taille > DIFF_MAX) { f.plus = null; continue; }
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) { f.binaire = true; continue; }
      const s = buf.toString('utf8');
      f.plus = s ? s.split('\n').length - (s.endsWith('\n') ? 1 : 0) : 0;
      f.moins = 0;
    } catch { /* fichier disparu entre-temps */ }
  }
}

async function nbStashs(dir) {
  try { const { stdout } = await g(dir, ['stash', 'list', '--format=%H']); return stdout.split('\n').filter(Boolean).length; }
  catch { return 0; }
}

/* Les branches où l'on peut se placer : les locales, puis les distantes qui n'ont pas encore de
   copie locale (s'y placer la crée, en la suivant). Bornées : un dépôt actif en a des centaines. */
async function brancheS(dir) {
  const refs = async (ns) => (await g(dir, ['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', '--count=500', ns]))
    .stdout.split('\n').filter(Boolean);
  const branches = await refs('refs/heads');
  const locales = new Set(branches);
  const distantes = (await refs('refs/remotes'))
    .filter((r) => r.includes('/') && !r.endsWith('/HEAD') && !locales.has(r.slice(r.indexOf('/') + 1)));
  return { branches, distantes };
}

async function etat(rootId, name) {
  const dir = dossier(rootId, name);
  const st = await lireStatut(dir);
  await compterLignes(dir, st);
  st.stashs = await nbStashs(dir);
  st.sousModules = await sousModules.compter(g, dir);
  st.remote = await aUnRemote(dir);
  st.origin = await aOrigin(dir);
  st.web = await lienForge(dir, st.origin ? 'origin' : st.remote);
  Object.assign(st, await brancheS(dir));
  // Le commit du suivi distant : un push forcé confirmé à l'écran porte celui-ci, et rien d'autre (`pousser`).
  st.upstreamSha = st.upstream ? await g(dir, ['rev-parse', '--verify', '-q', '@{u}']).then((r) => r.stdout.trim(), () => null) : null;
  /* HEAD détachée (après « Se placer sur ce commit ») : l'écran propose d'en sortir, vers la
     branche d'où l'on venait d'abord. */
  if (st.detached) {
    const prec = await g(dir, ['rev-parse', '--abbrev-ref', '@{-1}']).catch(() => null);
    st.precedente = prec ? prec.stdout.trim() || null : null;
  }
  st.operation = await operation(dir, st);
  st.sauvegardes = sauvegardesDe(dir);
  st.path = dir;
  return st;
}

/* Le RÉSUMÉ d'un dépôt ouvert, pour sa pastille (onglet de dépôt, bouton de l'en-tête) : le statut
   seul, sans compter les lignes ni lister stash et sauvegardes — il se relit toutes les 30 s pour
   chaque dépôt ouvert. Une erreur (dossier déplacé, plus un dépôt) se rend sur la ligne, pas en
   exception : un dépôt disparu ne doit pas éteindre les pastilles des autres. */
async function resumes(depots) {
  const out = [];
  for (const dp of (Array.isArray(depots) ? depots : []).slice(0, 200)) {
    const ligne = { root_id: Number(dp.root_id), name: String(dp.name || '') };
    try {
      const dir = dossier(ligne.root_id, ligne.name);
      const st = await lireStatut(dir);
      const op = await operation(dir, st);
      Object.assign(ligne, {
        branch: st.branch, detached: st.detached, sha: st.sha ? st.sha.slice(0, 7) : null,
        ahead: st.ahead, behind: st.behind, upstream: !!st.upstream,
        fichiers: st.files.length, conflits: st.files.filter((f) => f.nature === 'conflit').length,
        operation: op ? op.type : null,
      });
    } catch (e) { ligne.error = String(e.message).split('\n')[0].slice(0, 200); }
    out.push(ligne);
  }
  return out;
}

/* ---------- Opération en cours ----------
   Un merge, un rebase, un cherry-pick ou un revert arrêtés sur des conflits — lancés d'ici ou
   d'un terminal, git le dit par ses fichiers d'état. Un stash appliqué avec conflits n'en laisse
   aucun : c'est l'écran qui pose sa marque (`MARQUE_STASH`) pour pouvoir le terminer ou le défaire.
   Les noms disent QUI est à gauche (« ours ») et à droite (« theirs ») : pendant un rebase, la
   gauche est la branche d'arrivée et la droite le commit qu'on rejoue — l'inverse d'un merge. */
const MARQUE_STASH = 'mergerie-stash.json';

async function dossierGit(dir) {
  const { stdout } = await g(dir, ['rev-parse', '--absolute-git-dir']);
  return stdout.trim();
}
const lireTexte = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return null; } };

async function lireMarqueStash(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(await dossierGit(dir), MARQUE_STASH), 'utf8')); } catch { return null; }
}
async function poserMarqueStash(dir, marque) {
  const f = path.join(await dossierGit(dir), MARQUE_STASH);
  if (marque) fs.writeFileSync(f, JSON.stringify(marque));
  else fs.rmSync(f, { force: true });
}

// Une branche qui pointe sur ce commit, sinon son SHA court.
async function nomDuCommit(dir, sha) {
  const r = await g(dir, ['for-each-ref', '--format=%(refname:short)', '--points-at', sha, 'refs/heads', 'refs/remotes']).catch(() => null);
  const nom = r && r.stdout.split('\n').filter((l) => l && !l.endsWith('/HEAD'))[0];
  return nom || String(sha).slice(0, 7);
}
async function resumeDe(dir, ref) {
  const r = await g(dir, ['log', '-1', '--format=%h %s', ref]).catch(() => null);
  return r ? r.stdout.trim().slice(0, 120) : null;
}

/* Les opérations qui finissent par UN commit de l'index entier, comme le `git commit` du terminal après la
   résolution : son message vient de MERGE_MSG. La liste des conflits (`# Conflicts:`) RESTE dans le message, comme
   le fait PhpStorm (`--cleanup=whitespace`) : l'historique dit quels fichiers ont été résolus à la main. */
const OPS_A_COMMIT = new Set(['merge', 'cherry-pick', 'revert']);
// Un message qui n'a que des lignes `#` n'a pas de sujet : refusé, comme un message vide.
const sansCommentaires = (m) => String(m || '').split('\n').filter((l) => !l.startsWith('#')).join('\n').trim();

/* Termine l'opération par son commit : `git commit` (le message du champ, sinon celui de MERGE_MSG), lignes `#`
   gardées. Un cherry-pick ou un revert de PLUSIEURS commits continue ensuite avec la suite de sa séquence —
   `--continue` seul aurait refait le commit en retirant les lignes `#`, quel que soit le réglage. */
async function commitOperation(dir, op, message) {
  const env = { GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };
  await g(dir, ['commit', '-q', '--cleanup=whitespace', ...(typeof message === 'string' ? ['-m', message] : ['--no-edit'])], { env });
  if (op.type !== 'merge' && fs.existsSync(path.join(await dossierGit(dir), 'sequencer'))) await g(dir, [op.type, '--continue'], { env });
}

async function operation(dir, st) {
  const gd = await dossierGit(dir);
  const existe = (n) => fs.existsSync(path.join(gd, n));
  const ici = st.branch || String(st.sha || '').slice(0, 7);
  let op = null;
  if (existe('rebase-merge') || existe('rebase-apply')) {
    const rd = existe('rebase-merge') ? 'rebase-merge' : 'rebase-apply';
    const onto = lireTexte(path.join(gd, rd, 'onto'));
    const branche = (lireTexte(path.join(gd, rd, 'head-name')) || '').replace(/^refs\/heads\//, '');
    op = { type: 'rebase', branche, ours: onto ? await nomDuCommit(dir, onto) : '?', theirs: (await resumeDe(dir, 'REBASE_HEAD')) || branche };
  } else if (existe('MERGE_HEAD')) {
    const m = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(lireTexte(path.join(gd, 'MERGE_MSG')) || '');
    const sha = (lireTexte(path.join(gd, 'MERGE_HEAD')) || '').split('\n')[0];
    op = { type: 'merge', ours: ici, theirs: m ? m[1] : await nomDuCommit(dir, sha) };
  } else if (existe('CHERRY_PICK_HEAD')) {
    op = { type: 'cherry-pick', ours: ici, theirs: await resumeDe(dir, 'CHERRY_PICK_HEAD') };
  } else if (existe('REVERT_HEAD')) {
    op = { type: 'revert', ours: ici, theirs: await resumeDe(dir, 'REVERT_HEAD') };
  } else {
    const m = await lireMarqueStash(dir);
    if (m) op = { type: 'stash', ours: ici, theirs: m.message || 'stash', retirer: !!m.retirer };
  }
  /* Le message que `git commit` proposerait, tel que git l'a préparé (`.git/MERGE_MSG`) : le sujet, puis la liste
     des fichiers en conflit EN COMMENTAIRE (`# Conflicts:`). L'écran le met dans le champ du commit. */
  if (op && OPS_A_COMMIT.has(op.type)) op.message = lireTexte(path.join(gd, 'MERGE_MSG')) || '';
  const conflits = st.files.filter((f) => f.nature === 'conflit').length;
  if (!op && conflits) op = { type: 'inconnue', ours: ici, theirs: null };
  if (op) op.conflits = conflits;
  return op;
}

// « Actualiser depuis origin » ne parle qu'à `origin`, pas au premier remote venu.
async function aOrigin(dir) {
  try { return (await g(dir, ['remote'])).stdout.split('\n').map((s) => s.trim()).includes('origin'); }
  catch { return false; }
}

/* LA PAGE DU DÉPÔT SUR SA FORGE, déduite de l'adresse du remote — `git@hôte:groupe/projet.git`,
   `ssh://git@hôte:2222/groupe/projet.git` ou `https://jeton@hôte/groupe/projet.git` donnent tous
   `https://hôte/groupe/projet`. Jamais les identifiants d'une URL ; rien pour un remote local (chemin, `file:`)
   ou une adresse qu'on ne sait pas lire. `forge` (github / gitlab, à l'hôte) sert à viser la branche. */
function pageWeb(url) {
  const s = String(url || '').trim();
  let hote = ''; let chemin = ''; let schema = 'https';
  const m = /^(https?):\/\/(?:[^@/]*@)?([^/:]+)(:\d+)?\/(.+)$/i.exec(s);
  const ssh = /^ssh:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(s);
  const scp = /^(?:[^@/:]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(s);
  if (m) { schema = m[1].toLowerCase(); hote = m[2] + (m[3] || ''); chemin = m[4]; }
  else if (ssh) { hote = ssh[1]; chemin = ssh[2]; }
  else if (scp && !/^[A-Za-z]$/.test(scp[1])) { hote = scp[1]; chemin = scp[2]; }   // `C:\…` n'est pas un hôte
  chemin = chemin.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(hote) || !/^[\w.~-]+(\/[\w.~-]+)*$/.test(chemin)
    || chemin.split('/').some((x) => /^\.+$/.test(x))) return null;
  const nom = hote.toLowerCase().replace(/:\d+$/, '');
  const forge = nom === 'github.com' || nom.startsWith('github.') ? 'github' : nom.includes('gitlab') ? 'gitlab' : null;
  return { url: `${schema}://${hote.toLowerCase()}/${chemin}`, forge };
}

async function lienForge(dir, remote) {
  if (!remote) return null;
  try { return pageWeb((await g(dir, ['remote', 'get-url', remote])).stdout); } catch { return null; }
}

async function aUnRemote(dir) {
  try { const { stdout } = await g(dir, ['remote']); return stdout.split('\n').filter(Boolean)[0] || null; }
  catch { return null; }
}

/* Les fichiers DEMANDÉS, relus dans le statut. Un chemin absent du statut est refusé : soit
   l'écran est en retard (le fichier a été commité ailleurs), soit on tente de nous faire
   toucher autre chose que le travail en cours. */
function choisir(st, paths) {
  const liste = Array.isArray(paths) ? [...new Set(paths.map(String))] : [];
  if (!liste.length) throw erreur('err.atelier.no-file');
  const parChemin = new Map(st.files.map((f) => [f.path, f]));
  return liste.map((p) => {
    const f = parChemin.get(p);
    if (!f) throw erreur('err.atelier.unknown-file', { path: p }, 409);
    return f;
  });
}

// Un chemin RELATIF au dépôt, résolu, et qui y reste.
function dansLeDepot(dir, rel) {
  const abs = path.resolve(dir, rel);
  if (abs !== dir && !abs.startsWith(dir + path.sep)) throw erreur('err.atelier.unknown-file', { path: rel });
  return abs;
}

/* ---------- Diff d'un fichier ---------- */

function bornerDiff(diff) {
  const binaire = /^Binary files .* differ$/m.test(diff) || /^GIT binary patch$/m.test(diff);
  if (diff.length > DIFF_MAX) return { diff: '', trop_gros: true, binaire };
  return { diff, trop_gros: false, binaire };
}

/* LE DIFF D'UN COMMIT OU D'UN STASH, borné FICHIER PAR FICHIER. Au-delà de DIFF_MAX en tout, on ne jette plus tout :
   les fichiers passent dans l'ordre tant que le budget tient ; un fichier qui ne tient plus garde son en-tête (son
   nom, son renommage, ses modes) et part dans `omis` — l'écran le liste, « diff trop gros pour ce fichier ». */
function bornerDiffParFichier(diff) {
  const binaire = /^Binary files .* differ$/m.test(diff) || /^GIT binary patch$/m.test(diff);
  if (diff.length <= DIFF_MAX) return { diff, trop_gros: false, binaire, omis: [] };
  let reste = DIFF_MAX;
  const garde = []; const omis = [];
  for (const part of diff.split(/(?=^diff --git )/m)) {
    const m = /^diff --git a\/.+? b\/(.+)$/m.exec(part);
    if (!m) continue;
    if (part.length <= reste) { garde.push(part); reste -= part.length; continue; }
    const i = part.search(/^(@@|GIT binary patch|Binary files )/m);
    garde.push(`${(i < 0 ? part : part.slice(0, i)).replace(/\s+$/, '')}\n`);
    omis.push(m[1]);
  }
  return { diff: garde.join(''), trop_gros: false, binaire, omis };
}

async function diffFichier(rootId, name, chemin) {
  const dir = dossier(rootId, name);
  const st = await lireStatut(dir);
  const [f] = choisir(st, [chemin]);
  let diff;
  if (f.nature === 'nouveau') {
    const abs = dansLeDepot(dir, f.path);
    if (fs.statSync(abs).size > DIFF_MAX) return { path: f.path, nature: f.nature, diff: '', trop_gros: true, binaire: false };
    ({ stdout: diff } = await g(dir, ['diff', '--no-index', '--', '/dev/null', f.path], { okCodes: [1] }));
  } else {
    const chemins = f.orig ? [f.orig, f.path] : [f.path];
    ({ stdout: diff } = await g(dir, ['diff', '-M', st.sha ? 'HEAD' : ARBRE_VIDE, '--', ...chemins]));
  }
  return { path: f.path, orig: f.orig || null, nature: f.nature, ...bornerDiff(diff) };
}

/* ---------- Sauvegardes ----------
   Un dossier par geste, sous le dossier de données : le contenu des fichiers AVANT le geste,
   et, pour un retour de branche, le commit d'où l'on partait. Le rétablissement recopie, il
   ne rejoue pas un patch : un fichier binaire ou jamais suivi revient à l'identique. L'index
   (ce qui était indexé ou non) n'est pas restitué — tout revient « modifié, non indexé ». */

function idSauvegarde() { return `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`; }

function sauvegarder(dir, chemins, { raison: motif, head = null, mode = null } = {}) {
  const id = idSauvegarde();
  const base = path.join(SAUVEGARDES(), id);
  fs.mkdirSync(path.join(base, 'fichiers'), { recursive: true });
  const fichiers = [];
  for (const rel of [...new Set(chemins)]) {
    const abs = dansLeDepot(dir, rel);
    let existait = false;
    try {
      if (fs.lstatSync(abs).isFile()) {
        const cible = path.join(base, 'fichiers', rel);
        fs.mkdirSync(path.dirname(cible), { recursive: true });
        fs.copyFileSync(abs, cible);
        existait = true;
      }
    } catch { /* absent : rétablir le fera disparaître de nouveau */ }
    fichiers.push({ path: rel, existait });
  }
  const manifeste = { id, dir, at: new Date().toISOString(), raison: motif, head, mode, fichiers, retabli: null };
  fs.writeFileSync(path.join(base, 'manifeste.json'), JSON.stringify(manifeste, null, 2));
  elaguer();
  return { id, at: manifeste.at, raison: motif, n: fichiers.length, head };
}

/* Un geste qui LAISSE le fichier dans les modifications (récupérer une version, résoudre un
   conflit) note l'empreinte de ce qu'il a écrit : rétablir reste permis tant que le fichier n'a
   pas bougé depuis — c'est le geste lui-même qu'on défait, pas un travail venu après. */
const empreinte = (abs) => { try { return crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex'); } catch { return null; } };
function noterApres(dir, id) {
  const f = path.join(SAUVEGARDES(), id, 'manifeste.json');
  const m = JSON.parse(fs.readFileSync(f, 'utf8'));
  m.apres = Object.fromEntries(m.fichiers.map((x) => [x.path, empreinte(dansLeDepot(dir, x.path))]));
  fs.writeFileSync(f, JSON.stringify(m, null, 2));
}

// Ce qu'il faut pour rétablir les sous-modules annulés, au manifeste de la sauvegarde.
function noterSousModules(id, sms) {
  const f = path.join(SAUVEGARDES(), id, 'manifeste.json');
  const m = JSON.parse(fs.readFileSync(f, 'utf8'));
  m.sousModules = sms;
  fs.writeFileSync(f, JSON.stringify(m, null, 2));
}

function lireManifestes() {
  let ids = [];
  try { ids = fs.readdirSync(SAUVEGARDES()); } catch { return []; }
  const out = [];
  for (const id of ids) {
    try { out.push(JSON.parse(fs.readFileSync(path.join(SAUVEGARDES(), id, 'manifeste.json'), 'utf8'))); }
    catch { /* dossier incomplet */ }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function elaguer() {
  for (const m of lireManifestes().slice(SAUVEGARDES_GARDEES)) {
    try { fs.rmSync(path.join(SAUVEGARDES(), m.id), { recursive: true, force: true }); } catch { /* tant pis */ }
  }
}

function sauvegardesDe(dir) {
  return lireManifestes().filter((m) => m.dir === dir && !m.retabli).slice(0, 10)
    .map((m) => ({ id: m.id, at: m.at, raison: m.raison, n: m.fichiers.length, head: m.head, mode: m.mode, fichiers: m.fichiers.slice(0, 20).map((f) => f.path) }));
}

async function retablir(rootId, name, id) {
  const dir = dossier(rootId, name);
  return verrou(dir, async () => {
    const m = lireManifestes().find((x) => x.id === String(id));
    if (!m || m.dir !== dir) throw erreur('err.atelier.backup-unknown', null, 404);
    if (m.retabli) throw erreur('err.atelier.backup-used');
    const st = await lireStatut(dir);
    /* Recopier par-dessus un fichier retravaillé depuis le geste jetterait ce nouveau travail :
       on refuse, en nommant les fichiers. */
    const touches = new Set(st.files.map((f) => f.path));
    const intact = (f) => m.apres && m.apres[f.path] !== undefined && m.apres[f.path] === empreinte(dansLeDepot(dir, f.path));
    const pris = m.fichiers.filter((f) => touches.has(f.path) && !intact(f)).map((f) => f.path)
      .concat((m.sousModules || []).filter((x) => touches.has(x.path)).map((x) => x.path));   // retravaillé depuis
    if (pris.length) throw erreur('err.atelier.backup-conflict', { files: pris.slice(0, 5).join(', ') }, 409);
    if (m.head) {
      if (m.mode === 'hard' && st.files.some((f) => f.nature !== 'nouveau')) throw erreur('err.atelier.dirty');
      // `keep` (un commit supprimé) : la branche revient, les modifications en cours restent — ou git refuse.
      await g(dir, ['reset', '-q', m.mode === 'soft' ? '--soft' : m.mode === 'keep' ? '--keep' : '--hard', m.head]);
    }
    for (const sm of m.sousModules || []) await sousModules.retablir(g, dir, sm);
    for (const f of m.fichiers) {
      const abs = dansLeDepot(dir, f.path);
      if (f.existait) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.copyFileSync(path.join(SAUVEGARDES(), m.id, 'fichiers', f.path), abs);
      } else {
        fs.rmSync(abs, { force: true });
      }
    }
    // Le geste avait indexé ces fichiers (récupérer, résoudre) : ils reviennent non indexés, comme le reste.
    if (m.apres && st.sha) await g(dir, ['reset', '-q', '--', ...m.fichiers.map((f) => f.path)]).catch(() => {});
    m.retabli = new Date().toISOString();
    fs.writeFileSync(path.join(SAUVEGARDES(), m.id, 'manifeste.json'), JSON.stringify(m, null, 2));
    return { ok: true, n: m.fichiers.length + (m.sousModules || []).length };
  });
}

/* ---------- Annuler des fichiers ---------- */

// Remonte les dossiers devenus vides après la suppression d'un fichier jamais suivi.
function nettoyerDossiers(dir, abs) {
  let d = path.dirname(abs);
  while (d.startsWith(dir + path.sep)) {
    try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; }
    d = path.dirname(d);
  }
}

async function annuler(rootId, name, paths) {
  const dir = dossier(rootId, name);
  return verrou(dir, async () => {
    const st = await lireStatut(dir);
    const choisis = choisir(st, paths);
    /* Un sous-module MODIFIÉ ne se recopie pas comme un fichier : son travail part dans son propre
       stash, noté au manifeste pour rétablir. Ajouté ou retiré, c'est un pointeur comme un autre. */
    const estSm = (f) => f.sousModule && f.nature === 'modifie';
    const fichiers = choisis.filter((f) => !estSm(f));
    const sauvegarde = sauvegarder(dir, fichiers.flatMap((f) => (f.orig ? [f.path, f.orig] : [f.path])), { raison: 'annuler' });
    const sms = [];
    for (const f of choisis.filter(estSm)) sms.push(await sousModules.annuler(g, dir, f.path, f.sousModule));
    if (sms.length) noterSousModules(sauvegarde.id, sms);
    const depuisHead = [];
    for (const f of fichiers) {
      if (f.nature === 'nouveau') {
        const abs = dansLeDepot(dir, f.path);
        fs.rmSync(abs, { force: true });
        nettoyerDossiers(dir, abs);
      } else if (f.nature === 'ajoute' || f.x === 'R') {
        // Absent du dernier commit sous ce nom : on le retire de l'index, puis du disque.
        await g(dir, ['rm', '-q', '--cached', '-f', '--', f.path]);
        const abs = dansLeDepot(dir, f.path);
        fs.rmSync(abs, { force: true });
        nettoyerDossiers(dir, abs);
        if (f.orig) depuisHead.push(f.orig);
      } else {
        depuisHead.push(f.path);
        if (f.orig) depuisHead.push(f.orig);
      }
    }
    if (depuisHead.length && st.sha) await g(dir, ['checkout', '-q', 'HEAD', '--', ...depuisHead]);
    return { ok: true, n: choisis.length, sauvegarde };
  });
}

/* ---------- Indexer, commiter, pousser, tirer ---------- */

async function indexer(rootId, name, paths, { retirer = false } = {}) {
  const dir = dossier(rootId, name);
  return verrou(dir, async () => {
    const st = await lireStatut(dir);
    const choisis = choisir(st, paths).flatMap((f) => (f.orig ? [f.path, f.orig] : [f.path]));
    if (retirer) await g(dir, st.sha ? ['reset', '-q', '--', ...choisis] : ['rm', '-q', '--cached', '-r', '--', ...choisis]);
    else await g(dir, ['add', '-A', '--', ...choisis]);
    return { ok: true };
  });
}

/* `paths` (l'écran l'envoie toujours) : le commit porte EXACTEMENT ces fichiers, dans leur état sur le disque —
   indexés au passage (`add -A`, suppressions et fichiers neufs compris), puis `commit --only`. Ce qui était
   indexé sans être choisi reste indexé, hors du commit. Sans `paths` (un client d'API) : ce qui est indexé. */
async function commiter(rootId, name, message, paths) {
  const dir = dossier(rootId, name);
  const msg = String(message || '').trim();
  if (!msg) throw erreur('err.atelier.message-required');
  return verrou(dir, async () => {
    const st = await lireStatut(dir);
    if (st.files.some((f) => f.nature === 'conflit')) throw erreur('err.atelier.conflicts');
    let args = ['commit', '-q', '-m', msg];
    const op = await operation(dir, st);
    /* EN PLEIN MERGE (cherry-pick, revert), conflits résolus : le commit porte TOUT l'index, comme `git commit` au
       terminal — git refuse un commit partiel ici, et les cases cochées n'ont pas de sens. La liste des conflits
       reste dans le message, comme PhpStorm. */
    if (op && OPS_A_COMMIT.has(op.type)) {
      if (!sansCommentaires(msg)) throw erreur('err.atelier.message-required');
      try { await commitOperation(dir, op, msg); }
      catch (e) {
        const n = (await lireStatut(dir)).files.filter((f) => f.nature === 'conflit').length;
        if (!n) throw new Error(t('err.atelier.commit-failed', { raison: raison(e) }));
      }
      const { stdout: dernier } = await g(dir, ['log', '-1', '--format=%H%x1f%s']);
      const [sha0, sujet0] = dernier.trim().split('\x1f');
      return { ok: true, sha: sha0, sujet: sujet0 };
    } else if (paths !== undefined) {
      const chemins = choisir(st, paths).flatMap((f) => (f.orig ? [f.path, f.orig] : [f.path]));
      await g(dir, ['add', '-A', '--', ...chemins]);
      args = [...args, '--only', '--', ...chemins];
    } else if (!st.files.some((f) => f.indexe)) throw erreur('err.atelier.nothing-staged');
    try { await g(dir, args); }
    catch (e) { throw new Error(t('err.atelier.commit-failed', { raison: raison(e) })); }
    const { stdout } = await g(dir, ['log', '-1', '--format=%H%x1f%s']);
    const [sha, sujet] = stdout.trim().split('\x1f');
    return { ok: true, sha, sujet };
  });
}

/* OÙ UN PUSH FORCÉ IRAIT : le distant et la branche suivis par la branche courante (config `branch.<b>.remote` /
   `.merge`), le commit que l'on croit y trouver (le suivi distant, `@{u}`) — c'est la LEASE : si le distant a bougé
   depuis le dernier fetch, git refuse —, et `defaut` quand c'est la branche par défaut du distant, qu'on ne force
   jamais d'ici. FERMÉ PAR DÉFAUT : c'est le DISTANT qui fait foi (`ls-remote --symref`), son `<distant>/HEAD` local
   pouvant être périmé ; on refuse si l'un OU l'autre désigne la branche, et un distant illisible rend `defaut: null`
   (inconnu), refusé aussi. `null` sans branche suivie. */
async function cibleForcee(dir, branche) {
  const conf = async (cle) => ((await g(dir, ['config', '--get', `branch.${branche}.${cle}`]).catch(() => null)) || { stdout: '' }).stdout.trim();
  const remote = await conf('remote');
  const merge = await conf('merge');
  if (!remote || remote === '.' || !merge.startsWith('refs/heads/')) return null;
  const suivi = `refs/remotes/${remote}/${merge.slice('refs/heads/'.length)}`;
  const lease = await g(dir, ['rev-parse', '--verify', '-q', suivi]).then((r) => r.stdout.trim(), () => null);
  const nom = `${remote}/${merge.slice('refs/heads/'.length)}`;
  const local = await g(dir, ['symbolic-ref', '-q', `refs/remotes/${remote}/HEAD`]).then((r) => r.stdout.trim(), () => '');
  const r = await g(dir, ['ls-remote', '--symref', '--', remote, 'HEAD']).catch(() => null);
  const m = r && /^ref:\s+(refs\/heads\/\S+)\s+HEAD$/m.exec(r.stdout);
  const defaut = local === suivi || (m ? m[1] === merge : null);
  return { remote, merge, lease, nom, defaut: defaut === true ? true : m ? false : null };
}

/* LE PUSH FORCÉ, sous le verrou de l'appelant : `--force-with-lease` sur le commit attendu — jamais `--force` —, et
   jamais sur la branche par défaut du distant. */
async function pousserForceSansVerrou(dir, branche, cible = null) {
  const c = cible || await cibleForcee(dir, branche);
  if (!c) throw erreur('err.atelier.no-upstream');
  if (c.defaut) throw erreur('err.atelier.force-default', { ref: c.nom }, 409);
  if (c.defaut === null) throw erreur('err.atelier.force-default-unknown', { ref: c.nom }, 409);
  const bail = c.lease ? `--force-with-lease=${c.merge}:${c.lease}` : `--force-with-lease=${c.merge}`;
  try {
    const r = await g(dir, ['push', bail, '--', c.remote, `HEAD:${c.merge}`]);
    return { ok: true, force: true, cible: c.nom, sortie: (r.stderr || r.stdout || '').trim().slice(0, 2000) };
  } catch (e) { throw Object.assign(new Error(t('err.atelier.force-failed', { ref: c.nom, raison: raison(e) })), { status: 409 }); }
}

/* `forcer` porte ce que l'écran a montré dans sa confirmation : la branche distante (`cible`) et son commit (`lease`).
   Si l'une ou l'autre a changé depuis (autre suivi, actualisation entre-temps), refusé : l'utilisateur n'a pas confirmé
   CE push-là. La lease est alors exactement le commit confirmé. */
async function pousser(rootId, name, { forcer = false, cible = null, lease = null } = {}) {
  const dir = dossier(rootId, name);
  return verrou(dir, async () => {
    const st = await lireStatut(dir);
    if (st.detached || !st.branch) throw erreur('err.atelier.detached');
    if (forcer) {
      const c = await cibleForcee(dir, st.branch);
      if (!c) throw erreur('err.atelier.no-upstream');
      if (!cible || !lease || c.nom !== String(cible) || c.lease !== String(lease)) throw erreur('err.atelier.force-changed', { ref: c.nom }, 409);
      return pousserForceSansVerrou(dir, st.branch, c);
    }
    const remote = await aUnRemote(dir);
    if (!remote) throw erreur('err.atelier.no-remote');
    const args = st.upstream ? ['push'] : ['push', '-u', remote, st.branch];
    try {
      const r = await g(dir, args);
      return { ok: true, sortie: (r.stderr || r.stdout || '').trim().slice(0, 2000), nouvelle: !st.upstream };
    } catch (e) { throw new Error(t('err.atelier.push-failed', { raison: raison(e) })); }
  });
}

/* TIRER. Par défaut l'avance rapide seule : rien n'est fusionné ni réécrit. Une branche qui a DIVERGÉ (des commits
   ici que l'amont n'a pas, et l'inverse) se tire en le disant : `rebase` rejoue les commits locaux par-dessus l'amont
   (jamais poussés, par définition : les réécrire ne gêne personne), `merge` fait un commit de merge. Comme
   « Merger… », refusé sur un arbre suivi modifié ; un conflit s'arrête et passe à l'outil de résolution (l'opération
   en cours). Avant de bouger, le commit d'où l'on part est gardé : « Rétablir » y ramène la branche. */
const SANS_EDITEUR = { GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };
async function tirer(rootId, name, { mode = 'ff' } = {}) {
  if (!['ff', 'rebase', 'merge'].includes(mode)) throw erreur('err.atelier.pull-mode');
  const dir = dossier(rootId, name);
  return verrou(dir, async () => {
    const st = await lireStatut(dir);
    if (!st.upstream) throw erreur('err.atelier.no-upstream');
    if (mode === 'ff') {
      try {
        const r = await g(dir, ['pull', '--ff-only', '--no-rebase']);
        return { ok: true, resultat: 'avance-rapide', sortie: (r.stdout || r.stderr || '').trim().slice(0, 2000) };
      } catch (e) {
        // Le fetch du pull a pu révéler la divergence : on la dit, avec les deux portes, plutôt que l'erreur de git.
        const apres = await lireStatut(dir).catch(() => st);
        if (apres.ahead && apres.behind) {
          throw erreur('err.atelier.pull-diverged', { ahead: apres.ahead, behind: apres.behind, upstream: apres.upstream }, 409);
        }
        throw new Error(t('err.atelier.pull-failed', { raison: raison(e) }));
      }
    }
    if (st.detached || !st.branch) throw erreur('err.atelier.detached');
    if (await operation(dir, st)) throw erreur('err.atelier.operation-running', null, 409);
    if (st.files.some((f) => f.nature !== 'nouveau')) throw erreur('err.atelier.dirty');
    const sauvegarde = sauvegarder(dir, [], { raison: `tirer-${mode}`, head: st.sha, mode: 'hard' });
    const args = mode === 'rebase' ? ['pull', '--rebase', '--no-autostash'] : ['pull', '--no-rebase', '--no-ff', '--no-edit'];
    try { await g(dir, args, { env: SANS_EDITEUR }); }
    catch (e) {
      const apres = await lireStatut(dir);
      const conflits = apres.files.filter((f) => f.nature === 'conflit').map((f) => f.path);
      if (conflits.length) return { ok: true, resultat: 'conflits', mode, conflits, sauvegarde };
      throw new Error(t('err.atelier.pull-failed-mode', { raison: raison(e) }));
    }
    const { stdout } = await g(dir, ['rev-parse', 'HEAD']);
    return { ok: true, resultat: stdout.trim() === st.sha ? 'a-jour' : mode, sauvegarde };
  });
}

module.exports = {
  dossier, g, verrou, lireStatut, choisir, dansLeDepot, sauvegarder, raison, erreur, bornerDiff, bornerDiffParFichier, nettoyerDossiers,
  etat, resumes, diffFichier, pageWeb, annuler, retablir, indexer, commiter, pousser, tirer, cibleForcee, pousserForceSansVerrou,
  operation, lireMarqueStash, poserMarqueStash, noterApres, DIFF_MAX, ARBRE_VIDE, OPS_A_COMMIT, sansCommentaires, commitOperation,
};
