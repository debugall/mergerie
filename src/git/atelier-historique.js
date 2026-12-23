'use strict';
/* « Dépôt local » → Historique : les commits de la branche, le détail d'un commit, et ce
   qu'on fait depuis l'un d'eux — s'y placer (HEAD détachée), y créer une branche, l'inverser
   (revert), ou y ramener la branche (reset).

   Le reset est le seul geste qui fait QUITTER des commits à la branche. Il passe par la même
   sauvegarde que l'annulation de fichiers : le commit d'où l'on part et, en mode « hard », le
   contenu des fichiers modifiés qu'il écrase. Rétablir y ramène la branche. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { t } = require('../core/i18n');
const A = require('./atelier');

const PAGE = 50;
const NON_POUSSES_MAX = 2000;
const SHA_RE = /^[0-9a-f]{7,40}$/;
const BRANCHE_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock$)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/;

async function log(rootId, name, { skip = 0, q = '', dans = 'message' } = {}) {
  const dir = A.dossier(rootId, name);
  const st = await A.lireStatut(dir);
  if (!st.sha) return { commits: [], suite: false, head: null };
  const args = ['log', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%P%x1f%D%x1e', `-n${PAGE + 1}`, `--skip=${Math.max(0, Number(skip) || 0)}`];
  const texte = String(q || '').trim().slice(0, 200);
  if (texte && dans === 'auteur') args.push('-i', `--author=${texte}`);
  else if (texte && dans === 'message') args.push('-i', '--fixed-strings', `--grep=${texte}`);
  args.push('HEAD');
  if (texte && dans === 'fichier') args.push('--', texte);
  const { stdout } = await A.g(dir, args);
  /* Poussé ou pas, commit par commit : un commit est poussé dès qu'une branche distante connue le
     contient (`HEAD --not --remotes`), même sans suivi configuré. Les non poussés sont ceux qu'un
     reset ferait vraiment disparaître. Pas de distant, ou plus de NON_POUSSES_MAX commits jamais
     poussés : au-delà de la liste on ne sait pas, et l'écran ne dit rien (`pousse: null`). */
  let nonPousses = null;
  const distants = await A.g(dir, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes']).catch(() => null);
  if (distants && distants.stdout.trim()) {
    const r = await A.g(dir, ['rev-list', `--max-count=${NON_POUSSES_MAX}`, 'HEAD', '--not', '--remotes']).catch(() => null);
    if (r) { const l = r.stdout.split('\n').filter(Boolean); nonPousses = { shas: new Set(l), complet: l.length < NON_POUSSES_MAX }; }
  }
  const statutPush = (sha) => {
    if (!nonPousses) return null;
    if (nonPousses.shas.has(sha)) return false;
    return nonPousses.complet ? true : null;
  };
  const commits = stdout.split('\x1e').map((l) => l.trim()).filter(Boolean).map((l) => {
    const [sha, court, auteur, date, sujet, parents, refs] = l.split('\x1f');
    // `%D` mêle branches et tags (« tag: v1.2 ») : les tags sortent à part, l'écran les montre comme tels.
    const deco = String(refs || '').split(', ').map((r) => r.replace(/^HEAD -> /, '')).filter((r) => r && r !== 'HEAD');
    return {
      sha, court, auteur, date, sujet,
      parents: String(parents || '').split(' ').filter(Boolean).length,
      refs: deco.filter((r) => !r.startsWith('tag: ')),
      tags: deco.filter((r) => r.startsWith('tag: ')).map((r) => r.slice(5)),
      pousse: statutPush(sha),
      nonPousse: statutPush(sha) === false,
    };
  });
  return { commits: commits.slice(0, PAGE), suite: commits.length > PAGE, head: st.sha };
}

async function verifierCommit(dir, sha) {
  if (!SHA_RE.test(String(sha || ''))) throw A.erreur('err.atelier.commit-unknown', null, 404);
  const r = await A.g(dir, ['cat-file', '-t', sha]).catch(() => null);
  if (!r || r.stdout.trim() !== 'commit') throw A.erreur('err.atelier.commit-unknown', null, 404);
}

async function commit(rootId, name, sha) {
  const dir = A.dossier(rootId, name);
  await verifierCommit(dir, sha);
  const { stdout } = await A.g(dir, ['show', '-s', '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%P%x1f%B', sha]);
  const [complet, auteur, email, date, parents, ...corps] = stdout.split('\x1f');
  const nbParents = String(parents || '').split(' ').filter(Boolean).length;
  /* Un merge se lit contre son PREMIER parent : c'est « ce que ce merge a apporté à la
     branche », pas le diff combiné que git montre par défaut et que personne ne sait lire. */
  const { stdout: diff } = nbParents > 1
    ? await A.g(dir, ['diff', '-M', `${complet}^1`, complet])
    : await A.g(dir, ['show', '--format=', '-p', '-M', complet]);
  const { stdout: tagsTexte } = await A.g(dir, ['tag', '--points-at', complet]).catch(() => ({ stdout: '' }));
  const tags = tagsTexte.split('\n').map((x) => x.trim()).filter(Boolean);
  return { sha: complet, auteur, email, date, parents: nbParents, tags, message: corps.join('\x1f').trim(), ...A.bornerDiffParFichier(diff) };
}

const traces = (st) => st.files.filter((f) => f.nature !== 'nouveau');

/* Changer de branche emporte les modifications en cours (comme `git switch`) ; git refuse de
   lui-même si l'une d'elles serait écrasée. Une branche distante sans copie locale est créée en
   la suivant. */
async function seplacer(rootId, name, { sha, branche, distante } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const st = await A.lireStatut(dir);
    if (branche || distante) {
      const b = String(branche || distante);
      if (!BRANCHE_RE.test(b)) throw A.erreur('err.navigate.invalid-branch', { branch: b });
      const ns = distante ? 'refs/remotes/' : 'refs/heads/';
      await A.g(dir, ['show-ref', '--verify', '-q', ns + b])
        .catch(() => { throw A.erreur('err.navigate.invalid-branch', { branch: b }); });
      try { await A.g(dir, distante ? ['switch', '-q', '--track', b] : ['switch', '-q', b]); }
      catch (e) { throw new Error(t('err.atelier.checkout-failed', { raison: A.raison(e) })); }
      const local = distante ? b.slice(b.indexOf('/') + 1) : b;
      return { ok: true, branche: local, emportes: traces(st).length };
    }
    await verifierCommit(dir, sha);
    // Partir en HEAD détachée avec des modifications : elles suivraient, et on les retrouverait
    // mélangées à un état du passé. On demande de les mettre de côté d'abord.
    if (traces(st).length) throw A.erreur('err.atelier.dirty');
    try { await A.g(dir, ['checkout', '-q', '--detach', sha]); }
    catch (e) { throw new Error(t('err.atelier.checkout-failed', { raison: A.raison(e) })); }
    return { ok: true, precedente: st.branch };
  });
}

async function brancheIci(rootId, name, sha, nom) {
  const dir = A.dossier(rootId, name);
  const b = String(nom || '').trim();
  if (!BRANCHE_RE.test(b)) throw A.erreur('err.navigate.invalid-branch', { branch: b });
  return A.verrou(dir, async () => {
    await verifierCommit(dir, sha);
    if (await A.g(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).then(() => true, () => false)) {
      throw A.erreur('err.atelier.branch-exists', { branch: b });
    }
    try { await A.g(dir, ['checkout', '-q', '-b', b, sha]); }
    catch (e) { throw new Error(t('err.atelier.checkout-failed', { raison: A.raison(e) })); }
    return { ok: true, branche: b };
  });
}

async function revert(rootId, name, sha) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    await verifierCommit(dir, sha);
    const st = await A.lireStatut(dir);
    if (traces(st).length) throw A.erreur('err.atelier.dirty');
    const { stdout } = await A.g(dir, ['show', '-s', '--format=%P', sha]);
    const args = ['revert', '--no-edit'];
    if (stdout.trim().split(' ').filter(Boolean).length > 1) args.push('-m', '1');
    try { await A.g(dir, [...args, sha]); }
    catch (e) {
      // Un revert en conflit laisse le dépôt au milieu du geste : on le défait, rien n'a changé.
      await A.g(dir, ['revert', '--abort']).catch(() => {});
      throw Object.assign(new Error(t('err.atelier.revert-conflict', { raison: A.raison(e) })), { status: 409 });
    }
    const r = await A.g(dir, ['log', '-1', '--format=%H']);
    return { ok: true, sha: r.stdout.trim() };
  });
}

async function reset(rootId, name, sha, mode) {
  const dir = A.dossier(rootId, name);
  const m = mode === 'hard' ? 'hard' : 'soft';
  return A.verrou(dir, async () => {
    await verifierCommit(dir, sha);
    const st = await A.lireStatut(dir);
    if (st.detached) throw A.erreur('err.atelier.detached');
    /* Seulement vers un ANCÊTRE de la branche : « ramener la branche à ce commit » n'a de
       sens que sur son propre historique, et c'est ce que l'écran propose. */
    const ancetre = await A.g(dir, ['merge-base', '--is-ancestor', sha, 'HEAD']).then(() => true, () => false);
    if (!ancetre) throw A.erreur('err.atelier.not-ancestor');
    const fichiers = m === 'hard' ? traces(st).flatMap((f) => (f.orig ? [f.path, f.orig] : [f.path])) : [];
    const sauvegarde = A.sauvegarder(dir, fichiers, { raison: `reset-${m}`, head: st.sha, mode: m });
    await A.g(dir, ['reset', '-q', `--${m}`, sha]);
    return { ok: true, sauvegarde };
  });
}

/* SUPPRIMER UN COMMIT de la branche courante — seulement s'il n'est pas poussé (aucune branche distante connue ne le
   contient) et si cela se fait SANS conflit. Les commits au-dessus sont rejoués sur son parent dans un worktree
   temporaire : le dépôt de l'utilisateur ne passe jamais par un état intermédiaire, et un rejeu en conflit ne touche
   à rien. La branche est ensuite posée sur le résultat par `reset --keep`, qui garde les modifications en cours (et
   refuse si l'une d'elles touche un fichier que le geste change). Rétablir ramène la branche où elle était. */
async function supprimerCommit(rootId, name, sha) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    await verifierCommit(dir, sha);
    const st = await A.lireStatut(dir);
    if (st.detached) throw A.erreur('err.atelier.detached');
    if (st.operation) throw A.erreur('err.atelier.operation-running', null, 409);
    const complet = (await A.g(dir, ['rev-parse', '--verify', `${sha}^{commit}`])).stdout.trim();
    const ancetre = await A.g(dir, ['merge-base', '--is-ancestor', complet, 'HEAD']).then(() => true, () => false);
    if (!ancetre) throw A.erreur('err.atelier.not-ancestor');
    // `origin/HEAD` n'est qu'un alias : on nomme la vraie branche distante.
    const pousse = (await A.g(dir, ['for-each-ref', '--contains', complet, '--format=%(refname)', 'refs/remotes'])).stdout
      .split('\n').filter(Boolean).sort((x, y) => x.endsWith('/HEAD') - y.endsWith('/HEAD'))[0];
    if (pousse) throw A.erreur('err.atelier.drop-pushed', { ref: pousse.replace(/^refs\/remotes\//, '') }, 409);
    const parents = (await A.g(dir, ['show', '-s', '--format=%P', complet])).stdout.trim().split(' ').filter(Boolean);
    if (parents.length !== 1) throw A.erreur(parents.length ? 'err.atelier.drop-merge' : 'err.atelier.drop-root', null, 409);
    if ((await A.g(dir, ['rev-list', '--count', '--merges', `${complet}..HEAD`])).stdout.trim() !== '0') throw A.erreur('err.atelier.drop-merge-above', null, 409);
    const dessus = (await A.g(dir, ['rev-list', '--reverse', `${complet}..HEAD`])).stdout.split('\n').filter(Boolean);
    let nouveau = parents[0];
    if (dessus.length) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-drop-'));
      try {
        await A.g(dir, ['worktree', 'add', '-q', '--detach', tmp, parents[0]]);
        for (const c of dessus) {
          // Un commit qui devient vide sans celui qu'on retire reste (vide) : on n'en efface pas un second en silence.
          try { await A.g(tmp, ['cherry-pick', '--allow-empty', '--keep-redundant-commits', c]); }
          catch (e) { throw Object.assign(new Error(t('err.atelier.drop-conflict', { sha: c.slice(0, 7), raison: A.raison(e) })), { status: 409 }); }
        }
        nouveau = (await A.g(tmp, ['rev-parse', 'HEAD'])).stdout.trim();
      } finally {
        await A.g(tmp, ['cherry-pick', '--abort']).catch(() => {});
        await A.g(dir, ['worktree', 'remove', '--force', tmp]).catch(() => {});
        fs.rmSync(tmp, { recursive: true, force: true });
        await A.g(dir, ['worktree', 'prune']).catch(() => {});
      }
    }
    try { await A.g(dir, ['reset', '-q', '--keep', nouveau]); }
    catch (e) { throw Object.assign(new Error(t('err.atelier.drop-local-changes', { raison: A.raison(e) })), { status: 409 }); }
    const sauvegarde = A.sauvegarder(dir, [], { raison: 'supprimer-commit', head: st.sha, mode: 'keep' });
    return { ok: true, sauvegarde, sha: nouveau, rejoues: dessus.length };
  });
}

/* ---------- L'historique d'UN fichier ----------
   Les fichiers suivis (pour le choisir), ses commits en suivant ses renommages (`--follow`) SUR
   TOUTES LES BRANCHES — locales, distantes, tags, et HEAD s'il est détaché ; pas `--all`, qui
   ramènerait les commits internes des stashs —, et à
   chaque commit : son diff, son contenu, l'écart avec la version de travail, et le geste de le
   récupérer tel qu'il était. */
const MAX_SUIVIS = 20000;

async function fichiers(rootId, name) {
  const dir = A.dossier(rootId, name);
  const { stdout } = await A.g(dir, ['ls-files', '-z']);
  const tous = stdout.split('\0').filter(Boolean);
  return { fichiers: tous.slice(0, MAX_SUIVIS), tronque: tous.length > MAX_SUIVIS };
}

// Un chemin tel que git le comprend : relatif, sans `..`, sans caractère de contrôle.
function cheminSur(p) {
  const c = String(p || '').replace(/^\/+/, '');
  if (!c || c.length > 1000 || /(^|\/)\.\.(\/|$)/.test(c) || /[\0-\x1f]/.test(c)) throw A.erreur('err.atelier.unknown-file', { path: c });
  return c;
}

const RECHERCHE_MAX = 5000;
async function logFichier(rootId, name, { path: p, skip = 0, q = '' } = {}) {
  const dir = A.dossier(rootId, name);
  const chemin = cheminSur(p);
  const st = await A.lireStatut(dir);
  if (!st.sha) return { commits: [], suite: false };
  /* LA RECHERCHE porte sur le sujet, l'auteur OU le début du SHA. git ne sait pas faire ce « ou »
     (`--grep` et `--author` ensemble se cumulent) ni plier « É » en « é » : on lit les commits du
     fichier (RECHERCHE_MAX au plus) et l'on filtre ici, puis on pagine le résultat. */
  const texte = String(q || '').trim().slice(0, 200).toLocaleLowerCase();
  const debut = Math.max(0, Number(skip) || 0);
  const { stdout } = await A.g(dir, ['log', '--follow', '-M', '--name-status', '--format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s',
    ...(texte ? [`-n${RECHERCHE_MAX}`] : [`-n${PAGE + 1}`, `--skip=${debut}`]), '--branches', '--remotes', '--tags', 'HEAD', '--', chemin]);
  let commits = stdout.split('\x1e').filter((b) => b.trim()).map((bloc) => {
    const [tete, ...reste] = bloc.split('\n');
    const [sha, court, auteur, date, sujet] = tete.split('\x1f');
    const ns = reste.map((l) => l.split('\t')).find((c) => c.length >= 2) || [];
    const statut = String(ns[0] || 'M')[0];
    return { sha, court, auteur, date, sujet, statut, chemin: ns[ns.length - 1] || chemin, ancien: statut === 'R' ? ns[1] : null };
  });
  if (texte) {
    commits = commits.filter((c) => c.sujet.toLocaleLowerCase().includes(texte) || c.auteur.toLocaleLowerCase().includes(texte) || c.sha.startsWith(texte))
      .slice(debut, debut + PAGE + 1);
  }
  return { commits: commits.slice(0, PAGE), suite: commits.length > PAGE };
}

/* OÙ SE TROUVE CETTE VERSION : les branches (locales et distantes) et les tags qui CONTIENNENT
   chaque commit — « cette modification est-elle dans v1.4, dans develop ? ». Un `--contains` par
   commit, quatre à la fois : demandé à part, après la liste, pour que celle-ci s'affiche sans
   attendre sur un dépôt aux centaines de branches. Tags du plus récent au plus ancien. */
const CONTENANT_MAX = PAGE;
async function contenant(rootId, name, shas) {
  const dir = A.dossier(rootId, name);
  const liste = [...new Set(String(shas || '').split(',').map((s) => s.trim()).filter((s) => SHA_RE.test(s)))].slice(0, CONTENANT_MAX);
  const out = {};
  const un = async (sha) => {
    const r = await A.g(dir, ['for-each-ref', '--contains', sha, '--sort=-creatordate', '--format=%(refname)',
      'refs/heads', 'refs/remotes', 'refs/tags']).catch(() => null);
    const refs = r ? r.stdout.split('\n').filter(Boolean) : [];
    const sous = (p) => refs.filter((x) => x.startsWith(p)).map((x) => x.slice(p.length));
    out[sha] = {
      branches: sous('refs/heads/').sort(),
      distantes: sous('refs/remotes/').filter((x) => !x.endsWith('/HEAD')).sort(),
      tags: sous('refs/tags/'),
    };
  };
  for (let i = 0; i < liste.length; i += 4) await Promise.all(liste.slice(i, i + 4).map(un));
  return { contenant: out };
}

// À un commit : le diff du fichier par ce commit, ou (actuel) l'écart entre ce commit et la copie de travail.
async function diffFichierAu(rootId, name, { sha, path: p, ancien, actuel = false } = {}) {
  const dir = A.dossier(rootId, name);
  await verifierCommit(dir, sha);
  const chemin = cheminSur(p);
  const chemins = ancien ? [cheminSur(ancien), chemin] : [chemin];
  const { stdout } = actuel
    ? await A.g(dir, ['diff', '-M', sha, '--', ...chemins])
    : await A.g(dir, ['show', '--format=', '-p', '-M', sha, '--', ...chemins]);
  return A.bornerDiff(stdout);
}

async function versionAu(rootId, name, { sha, path: p } = {}) {
  const dir = A.dossier(rootId, name);
  await verifierCommit(dir, sha);
  const chemin = cheminSur(p);
  const objet = `${sha}:${chemin}`;
  const r = await A.g(dir, ['cat-file', '-s', objet]).catch(() => null);
  if (!r) return { absent: true };
  if (Number(r.stdout.trim()) > A.DIFF_MAX) return { trop_gros: true };
  const { stdout } = await A.g(dir, ['cat-file', 'blob', objet]);
  if (stdout.includes('\0')) return { binaire: true };
  return { texte: stdout };
}

/* ---------- L'arbre du dépôt (onglet Fichiers) ----------
   Ce qui est sur le disque : les fichiers suivis et les nouveaux non ignorés. Un fichier en
   conflit figure une fois par étage dans l'index : dédoublonné. */
async function arbre(rootId, name) {
  const dir = A.dossier(rootId, name);
  const tous = [...new Set(await fichiersDe(dir, '', 0))].sort();
  return { fichiers: tous.slice(0, MAX_SUIVIS), tronque: tous.length > MAX_SUIVIS };
}
/* LES SOUS-MODULES INITIALISÉS SONT DES DOSSIERS : leurs fichiers (suivis et nouveaux) sont listés sous leur chemin,
   récursivement (5 niveaux au plus). Un sous-module non initialisé, sans dépôt sur le disque, reste une entrée seule. */
async function fichiersDe(dir, prefixe, profondeur) {
  const { stdout } = await A.g(dir, ['ls-files', '-co', '--exclude-standard', '-z']);
  const liste = stdout.split('\0').filter(Boolean);
  const { stdout: etages } = await A.g(dir, ['ls-files', '-s', '-z']);
  const sousModules = new Set(etages.split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.split('\t')[1]).filter(Boolean));
  const out = [];
  for (const f of liste) {
    if (sousModules.has(f) && profondeur < 5 && fs.existsSync(path.join(dir, f, '.git'))) {
      const dedans = await fichiersDe(path.join(dir, f), `${prefixe}${f}/`, profondeur + 1).catch(() => null);
      if (dedans && dedans.length) { out.push(...dedans); continue; }
    }
    out.push(prefixe + f);
    if (out.length > MAX_SUIVIS) break;
  }
  return out;
}

/* Le contenu d'un fichier : celui de la copie de travail, ou tel qu'il est sur une branche ou à
   un commit (`ref`), résolu en SHA d'abord — un nom commençant par `-` n'arrive jamais à git. */
async function contenu(rootId, name, { path: p, ref } = {}) {
  const dir = A.dossier(rootId, name);
  const chemin = cheminSur(p);
  if (ref) {
    const r = String(ref);
    if (!SHA_RE.test(r) && !BRANCHE_RE.test(r)) throw A.erreur('err.atelier.commit-unknown', null, 404);
    const res = await A.g(dir, ['rev-parse', '--verify', '-q', `${r}^{commit}`]).catch(() => null);
    if (!res) throw A.erreur('err.atelier.commit-unknown', null, 404);
    const sha = res.stdout.trim();
    return { sha, ...(await versionAu(rootId, name, { sha, path: chemin })) };
  }
  const abs = A.dansLeDepot(dir, chemin);
  let s;
  try { s = fs.lstatSync(abs); } catch { return { absent: true }; }
  if (s.isSymbolicLink()) return { texte: fs.readlinkSync(abs) };
  if (s.isDirectory()) return { sous_module: true };
  if (s.size > A.DIFF_MAX) return { trop_gros: true };
  const buf = fs.readFileSync(abs);
  if (buf.includes(0)) return { binaire: true };
  return { texte: buf.toString('utf8') };
}

/* Récupérer le fichier tel qu'il était à ce commit : il remplace la version de travail (sauvegardée
   d'abord) et arrive indexé, comme `git checkout <sha> -- fichier`. */
async function recuperer(rootId, name, { sha, path: p } = {}) {
  const dir = A.dossier(rootId, name);
  await verifierCommit(dir, sha);
  const chemin = cheminSur(p);
  A.dansLeDepot(dir, chemin);
  return A.verrou(dir, async () => {
    const st = await A.lireStatut(dir);
    if (st.files.some((f) => f.path === chemin && f.nature === 'conflit')) throw A.erreur('err.atelier.conflicts');
    await A.g(dir, ['cat-file', '-e', `${sha}:${chemin}`]).catch(() => { throw A.erreur('err.atelier.not-in-commit', { path: chemin }); });
    const sauvegarde = A.sauvegarder(dir, [chemin], { raison: 'recuperer' });
    await A.g(dir, ['checkout', '-q', sha, '--', chemin]);
    A.noterApres(dir, sauvegarde.id);
    return { ok: true, sauvegarde };
  });
}

module.exports = { log, commit, seplacer, brancheIci, revert, reset, supprimerCommit, BRANCHE_RE, fichiers, logFichier, contenant, diffFichierAu, versionAu, recuperer, arbre, contenu };
