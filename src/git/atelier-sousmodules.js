'use strict';
/* LES SOUS-MODULES DANS « DÉPÔT LOCAL » : annuler et rétablir.
 *
 * Pour le dépôt parent, un sous-module n'est qu'un pointeur (un commit) ; `git checkout HEAD -- sub`
 * ne remet que ce pointeur dans l'index, sans toucher ni au commit sorti DANS le sous-module ni à
 * ses fichiers. « Annuler » ne faisait donc rien de visible. Ici, deux gestes, dans cet ordre :
 *   1. ce qui a changé DANS le sous-module (suivi, et non suivi) part dans SON stash — mis de côté,
 *      pas détruit : ni `clean`, ni `reset --hard` ;
 *   2. s'il n'est plus sur le commit qu'enregistre le parent, `submodule update` l'y ramène.
 * Ce qui permet de rétablir est noté dans le manifeste de la sauvegarde : le commit et la branche
 * d'avant, et le SHA du stash (un SHA, pas `stash@{0}` qui glisse au stash suivant).
 *
 * Ce module ne connaît pas `atelier.js` (qui l'importe) : on lui passe `g`, la porte git du dépôt. */

const fs = require('node:fs');
const path = require('node:path');

/* Le champ `S<c><m><u>` de `git status --porcelain=v2` : `N...` pour un fichier, `S` pour un
   sous-module, puis C (commit changé), M (fichiers suivis modifiés), U (fichiers non suivis). */
function lireChamp(champ) {
  const s = String(champ || '');
  if (s[0] !== 'S') return null;
  return { commit: s[1] === 'C', modifie: s[2] === 'M', nonSuivi: s[3] === 'U' };
}

const ligne = async (g, dir, args, okCodes) => String((await g(dir, args, { okCodes })).stdout || '').trim();

/* Annule UN sous-module. Rend ce qu'il faut pour le rétablir. `sm` : l'état lu par `lireChamp`. */
async function annuler(g, dir, rel, sm) {
  const sd = path.join(dir, rel);
  const avant = {
    path: rel,
    head: await ligne(g, sd, ['rev-parse', 'HEAD']),
    branche: await ligne(g, sd, ['symbolic-ref', '--short', '-q', 'HEAD'], [1]) || null,
    stash: null,
  };
  if (sm.modifie || sm.nonSuivi) {
    /* `GIT_LITERAL_PATHSPECS=0` pour CETTE commande : sous la porte de l'atelier (=1), `stash -u`
       range bien les fichiers non suivis mais ne les retire pas du disque — son nettoyage interne
       passe par un motif (`:/`), lu alors comme un nom de fichier. Ici, aucun chemin n'est donné. */
    await g(sd, ['stash', 'push', '--include-untracked', '-q', '-m', 'mergerie : annuler (sous-module)'], { env: { GIT_LITERAL_PATHSPECS: '0' } });
    avant.stash = await ligne(g, sd, ['rev-parse', '-q', '--verify', 'refs/stash'], [1]) || null;
  }
  // Le pointeur du parent revient à HEAD, puis le sous-module au commit qu'il désigne — sans réseau.
  await g(dir, ['checkout', '-q', 'HEAD', '--', rel]);
  await g(dir, ['submodule', 'update', '--init', '--no-fetch', '--force', '--checkout', '--', rel]);
  return avant;
}

/* Rétablit UN sous-module : sa branche ou son commit d'avant, puis son stash, retiré de la liste. */
async function retablir(g, dir, s) {
  const sd = path.join(dir, s.path);
  if (s.branche) {
    await g(sd, ['checkout', '-q', s.branche]);
    if (await ligne(g, sd, ['rev-parse', 'HEAD']) !== s.head) await g(sd, ['reset', '-q', '--keep', s.head]);
  } else {
    await g(sd, ['checkout', '-q', '--detach', s.head]);
  }
  if (s.stash) {
    await g(sd, ['stash', 'apply', '-q', '--index', s.stash]);
    const liste = (await ligne(g, sd, ['stash', 'list', '--format=%H'])).split('\n');
    const i = liste.indexOf(s.stash);
    if (i !== -1) await g(sd, ['stash', 'drop', '-q', `stash@{${i}}`]);
  }
}

/* Combien de sous-modules le `.gitmodules` déclare : l'onglet n'existe que s'il y en a. Sans le fichier,
   aucune commande lancée. */
async function compter(g, dir) {
  if (!fs.existsSync(path.join(dir, '.gitmodules'))) return 0;
  try {
    const r = await g(dir, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], { okCodes: [1] });
    return String(r.stdout || '').split('\n').filter(Boolean).length;
  } catch { return 0; }
}

module.exports = { lireChamp, annuler, retablir, compter };
