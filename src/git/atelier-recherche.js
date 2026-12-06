'use strict';
/* « Dépôt local » → Rechercher : le contenu de tous les fichiers du dossier — suivis et nouveaux non ignorés, comme
   l'onglet Fichiers —, par `git grep`, rapide sur un gros dépôt, binaires sautés (`-I`).

   Texte exact par défaut, ou expression régulière (étendue, `-E`) ; la casse ignorée sauf demande ; mot entier en
   option ; un filtre de chemins : `*.js`, `src/`, et `!test/` pour exclure (les motifs de git, d'où
   `GIT_LITERAL_PATHSPECS=0` pour cette commande seule). Bornée : MAX_PAR_FICHIER lignes par fichier (au-delà, le
   fichier le dit), MAX_LIGNES en tout, chaque ligne coupée à MAX_TEXTE caractères. Rien ne s'écrit. */

const A = require('./atelier');

const MAX_PAR_FICHIER = 50;
const MAX_LIGNES = 1000;
const MAX_TEXTE = 400;
const MAX_MOTIF = 500;

function pathspecs(chemin) {
  const specs = String(chemin || '').split(/[\s,]+/).filter(Boolean).slice(0, 20).map((p) => {
    const exclu = p.startsWith('!');
    const motif = (exclu ? p.slice(1) : p).replace(/^:+/, '');   // pas de « magie » de pathspec venue de l'écran
    if (!motif) return null;
    return exclu ? `:(exclude)${motif}` : motif;
  }).filter(Boolean);
  // Des exclusions seules : git veut un motif positif à soustraire.
  if (specs.length && specs.every((s) => s.startsWith(':(exclude)'))) specs.unshift('.');
  return specs;
}

async function chercher(rootId, name, { q, casse = false, mot = false, regex = false, chemin = '' } = {}) {
  const dir = A.dossier(rootId, name);
  const motif = String(q || '');
  if (!motif.trim()) throw A.erreur('err.atelier.search-empty');
  if (motif.length > MAX_MOTIF) throw A.erreur('err.atelier.search-too-long', { n: MAX_MOTIF });
  const args = ['grep', '--untracked', '--exclude-standard', '-I', '-n', '--null', '--no-color',
    '-m', String(MAX_PAR_FICHIER + 1), regex ? '-E' : '-F'];
  if (!casse) args.push('-i');
  if (mot) args.push('-w');
  args.push('-e', motif, '--', ...pathspecs(chemin));
  let r;
  try { r = await A.g(dir, args, { okCodes: [1], env: { GIT_LITERAL_PATHSPECS: '0' } }); }
  catch (e) { throw A.erreur(regex ? 'err.atelier.search-invalid' : 'err.atelier.search-failed', { raison: A.raison(e).replace(/^.*\(code \d+\)\s*:\s*/, '') }); }
  const fichiers = []; const par = new Map();
  let lignes = 0; let tronque = false;
  for (const l of r.stdout.split('\n')) {
    if (!l) continue;
    const [path, n, ...reste] = l.split('\0');
    if (!path || !n) continue;
    let f = par.get(path);
    if (!f) { f = { path, lignes: [], plus: false }; par.set(path, f); fichiers.push(f); }
    if (f.lignes.length >= MAX_PAR_FICHIER) { f.plus = true; continue; }
    if (lignes >= MAX_LIGNES) { tronque = true; continue; }
    const texte = reste.join('\0');
    f.lignes.push({ n: Number(n), texte: texte.length > MAX_TEXTE ? `${texte.slice(0, MAX_TEXTE)}…` : texte });
    lignes += 1;
  }
  return { q: motif, fichiers: fichiers.filter((f) => f.lignes.length), n_fichiers: fichiers.length, n_lignes: lignes, tronque };
}

module.exports = { chercher, pathspecs, MAX_PAR_FICHIER, MAX_LIGNES };
