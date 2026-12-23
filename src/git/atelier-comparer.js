'use strict';
/* « Dépôt local » → Comparer : la copie de travail (ou HEAD) face à une autre branche, locale ou distante, ou à un
   tag — le « Compare with Branch… » d'IntelliJ. La liste des fichiers qui diffèrent, puis, pour un fichier, ses deux
   versions côte à côte. LECTURE SEULE : rien ici n'écrit dans le dépôt.

   SENS : « ma version » à gauche, « la leur » à droite. git compare `<réf> → moi` : un `+` est à moi, un `-` à eux ;
   un fichier « ajouté » n'existe que chez moi, un « supprimé » que chez eux.

   La référence arrive par son NOM COMPLET (`refs/heads/…`, `refs/remotes/…`, `refs/tags/…`) et doit figurer dans la
   liste que le serveur relit lui-même : un nom forgé (`--output=…`, `HEAD@{…}`) n'atteint jamais git. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('./atelier');

const BORNE_REFS = 500;
const MAX_FICHIERS = 1000;
// Le diff d'un fichier porte le fichier ENTIER en contexte : la vue côte à côte le montre tout, aligné.
const CONTEXTE_ENTIER = '-U1000000';

const ESPACES = [['refs/heads/', 'locale'], ['refs/remotes/', 'distante'], ['refs/tags/', 'tag']];

async function listerRefs(dir) {
  const lire = async (ns, tri) => (await A.g(dir, ['for-each-ref', `--sort=${tri}`, `--count=${BORNE_REFS}`, '--format=%(refname)', ns]))
    .stdout.split('\n').filter((r) => r && !r.endsWith('/HEAD'));
  return {
    locales: await lire('refs/heads', '-committerdate'),
    distantes: await lire('refs/remotes', '-committerdate'),
    tags: await lire('refs/tags', '-creatordate'),
  };
}

/** Les références à comparer : branches locales, distantes, tags — les plus récentes d'abord, bornées. */
async function refs(rootId, name) {
  const dir = A.dossier(rootId, name);
  const r = await listerRefs(dir);
  const court = (ref) => ref.replace(/^refs\/(heads|remotes|tags)\//, '');
  const st = await A.lireStatut(dir);
  return {
    branche: st.branch || null,
    refs: [...r.locales, ...r.distantes, ...r.tags].map((ref) => ({ ref, nom: court(ref), genre: ESPACES.find(([p]) => ref.startsWith(p))[1] })),
  };
}

// La référence demandée, retrouvée dans la liste du serveur, puis résolue en commit.
async function resoudre(dir, ref) {
  const voulu = String(ref || '');
  const r = await listerRefs(dir);
  if (![...r.locales, ...r.distantes, ...r.tags].includes(voulu)) throw A.erreur('err.atelier.cmp-ref-unknown', { ref: voulu }, 404);
  const res = await A.g(dir, ['rev-parse', '--verify', '-q', `${voulu}^{commit}`]).catch(() => null);
  if (!res) throw A.erreur('err.atelier.cmp-ref-unknown', { ref: voulu }, 404);
  return res.stdout.trim();
}

const NATURE = { A: 'ajoute', D: 'supprime', M: 'modifie', T: 'modifie', R: 'renomme', C: 'ajoute' };

/* La liste des fichiers qui diffèrent. `cote` : `travail` (le disque, modifications non commitées comprises — et les
   fichiers jamais suivis non ignorés) ou `head` (le dernier commit). */
async function comparer(rootId, name, { ref, cote = 'travail' } = {}) {
  const dir = A.dossier(rootId, name);
  const sha = await resoudre(dir, ref);
  const travail = cote !== 'head';
  const st = await A.lireStatut(dir);
  if (!travail && !st.sha) return { sha, fichiers: [], tronque: false };
  const { stdout } = await A.g(dir, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', sha, ...(travail ? [] : ['HEAD']), '--']);
  const champs = stdout.split('\0');
  const fichiers = [];
  for (let i = 0; i < champs.length && champs[i];) {
    const statut = champs[i][0];
    if (statut === 'R' || statut === 'C') {
      fichiers.push({ path: champs[i + 2], orig: statut === 'R' ? champs[i + 1] : null, nature: NATURE[statut] });
      i += 3;
    } else {
      fichiers.push({ path: champs[i + 1], orig: null, nature: NATURE[statut] || 'modifie' });
      i += 2;
    }
  }
  if (travail) {
    // Les jamais suivis : à moi seul, sauf s'ils existent chez eux (même chemin) — alors « modifié ».
    const nouveaux = (await A.g(dir, ['ls-files', '-o', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean);
    if (nouveaux.length) {
      const chezEux = new Set((await A.g(dir, ['ls-tree', '-r', '-z', '--name-only', sha])).stdout.split('\0').filter(Boolean));
      const deja = new Set(fichiers.map((f) => f.path));
      for (const p of nouveaux) {
        if (deja.has(p)) continue;
        fichiers.push({ path: p, orig: null, nature: chezEux.has(p) ? 'modifie' : 'ajoute', non_suivi: true });
      }
    }
  }
  fichiers.sort((a, b) => a.path.localeCompare(b.path));
  return { sha, fichiers: fichiers.slice(0, MAX_FICHIERS), tronque: fichiers.length > MAX_FICHIERS };
}

/* Le diff d'un fichier, contexte entier, prêt à être posé en deux colonnes. Le chemin doit figurer dans la liste
   relue par le serveur. Un fichier jamais suivi n'a pas de diff git contre un commit : il passe par `--no-index`,
   contre la version de la référence extraite dans un fichier temporaire (ou `/dev/null`). */
async function diff(rootId, name, { ref, cote = 'travail', path: chemin } = {}) {
  const dir = A.dossier(rootId, name);
  const liste = await comparer(rootId, name, { ref, cote });
  const f = liste.fichiers.find((x) => x.path === String(chemin || ''));
  if (!f) throw A.erreur('err.atelier.unknown-file', { path: String(chemin || '') }, 409);
  const sha = liste.sha;
  let sortie;
  if (f.non_suivi) {
    const abs = A.dansLeDepot(dir, f.path);
    if (fs.statSync(abs).size > A.DIFF_MAX) return { ...f, diff: '', trop_gros: true, binaire: false };
    let leur = '/dev/null';
    let tmp = null;
    if (f.nature === 'modifie') {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-cmp-'));
      leur = path.join(tmp, 'leur');
      fs.writeFileSync(leur, (await A.g(dir, ['cat-file', 'blob', `${sha}:${f.path}`])).stdout);
    }
    try {
      ({ stdout: sortie } = await A.g(dir, ['diff', '--no-index', '--no-ext-diff', CONTEXTE_ENTIER, '--', leur, f.path], { okCodes: [1] }));
    } finally { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); }
  } else {
    const chemins = f.orig ? [f.orig, f.path] : [f.path];
    ({ stdout: sortie } = await A.g(dir, ['diff', '-M', '--no-ext-diff', CONTEXTE_ENTIER, sha, ...(cote === 'head' ? ['HEAD'] : []), '--', ...chemins]));
  }
  const borne = A.bornerDiff(sortie);
  return { ...f, sha, ...borne, sous_module: /^[-+]Subproject commit /m.test(sortie) };
}

module.exports = { refs, comparer, diff };
