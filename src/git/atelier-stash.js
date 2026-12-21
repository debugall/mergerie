'use strict';
/* « Dépôt local » → Stash : mettre de côté, relire, réappliquer, supprimer.

   Un stash se désigne par son SHA, jamais par `stash@{n}` : la position bouge dès qu'on en
   crée ou en retire un, et un clic préparé sur l'écran d'avant viserait le voisin. La position
   n'est recalculée qu'au moment du geste.

   Réappliquer sur un dépôt modifié peut tomber en conflit. Git laisse alors un état à moitié
   appliqué ; on le défait aussitôt (seuls les fichiers que le stash vient de toucher, qui
   étaient propres avant lui — sinon git aurait refusé d'emblée) et on le DIT, stash intact. */

const { t } = require('../core/i18n');
const A = require('./atelier');

const SHA_RE = /^[0-9a-f]{40}$/;

async function lister(dir) {
  const { stdout } = await A.g(dir, ['stash', 'list', '--format=%H%x1f%gs%x1f%aI%x1f%P%x1e']);
  return stdout.split('\x1e').map((l) => l.trim()).filter(Boolean).map((l, index) => {
    const [sha, gs, date, parents] = l.split('\x1f');
    /* « On develop: mon message » (message donné) ou « WIP on develop: 1a2b3c4 sujet ». */
    const m = /^(WIP on|On) ([^:]+): ([\s\S]*)$/.exec(gs || '');
    return {
      sha, index, date,
      branche: m ? m[2] : null,
      message: m ? (m[1] === 'On' ? m[3] : '') : gs,
      auto: m ? m[3] : gs,
      nonSuivis: String(parents || '').split(' ').filter(Boolean).length >= 3,
    };
  });
}

async function liste(rootId, name) {
  return { stashs: await lister(A.dossier(rootId, name)) };
}

async function trouver(dir, sha) {
  if (!SHA_RE.test(String(sha || ''))) throw A.erreur('err.atelier.stash-unknown', null, 404);
  const s = (await lister(dir)).find((x) => x.sha === sha);
  if (!s) throw A.erreur('err.atelier.stash-unknown', null, 404);
  return s;
}

// Le contenu d'un stash : ses modifications de fichiers suivis, puis ses fichiers jamais suivis.
async function detail(rootId, name, sha) {
  const dir = A.dossier(rootId, name);
  const s = await trouver(dir, sha);
  let { stdout: diff } = await A.g(dir, ['diff', '-M', `${sha}^1`, sha]);
  if (s.nonSuivis) diff += (await A.g(dir, ['show', '--format=', '-p', `${sha}^3`])).stdout;
  return { ...s, ...A.bornerDiffParFichier(diff) };
}

async function creer(rootId, name, { message = '', paths = [], nonSuivis = false } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const st = await A.lireStatut(dir);
    if (!st.sha) throw A.erreur('err.atelier.no-commit');
    const avant = (await lister(dir)).length;
    const args = ['stash', 'push'];
    let choisis = [];
    if (Array.isArray(paths) && paths.length) {
      choisis = A.choisir(st, paths);
      /* Un fichier jamais suivi qu'on a coché ne part dans le stash qu'avec `-u` : sans lui,
         git l'ignorerait sans rien dire et on le croirait mis de côté. */
      if (choisis.some((f) => f.nature === 'nouveau')) nonSuivis = true;
    }
    if (nonSuivis) args.push('--include-untracked');
    const msg = String(message || '').trim();
    if (msg) args.push('-m', msg);
    if (choisis.length) args.push('--', ...choisis.flatMap((f) => (f.orig ? [f.path, f.orig] : [f.path])));
    try { await A.g(dir, args); }
    catch (e) { throw new Error(t('err.atelier.stash-failed', { raison: A.raison(e) })); }
    if ((await lister(dir)).length === avant) throw A.erreur('err.atelier.stash-nothing');
    return { ok: true };
  });
}

async function appliquer(rootId, name, sha, { retirer = false } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const s = await trouver(dir, sha);
    const avant = await A.lireStatut(dir);
    const dejaLa = new Set(avant.files.map((f) => f.path));
    const ref = `stash@{${s.index}}`;
    try {
      await A.g(dir, ['stash', retirer ? 'pop' : 'apply', ref]);
      return { ok: true };
    } catch (e) {
      const apres = await A.lireStatut(dir);
      const conflits = apres.files.filter((f) => f.nature === 'conflit').map((f) => f.path);
      if (!conflits.length) throw new Error(t('err.atelier.stash-apply-failed', { raison: A.raison(e) }));
      /* En conflit, le stash reste appliqué, conflits compris : ils se résolvent dans l'outil à
         trois volets. git n'en garde aucune trace d'opération ; notre marque permet de TERMINER
         (retirer le stash si c'était un « pop ») ou d'ABANDONNER — défaire ce qu'il a touché, et
         seulement ça : `avant` liste le travail qui était là avant lui. */
      await A.poserMarqueStash(dir, { sha: s.sha, message: s.message || s.auto || '', retirer, avant: [...dejaLa] });
      return { ok: true, conflits };
    }
  });
}

async function supprimer(rootId, name, sha) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const s = await trouver(dir, sha);
    await A.g(dir, ['stash', 'drop', '-q', `stash@{${s.index}}`]);
    return { ok: true };
  });
}

module.exports = { liste, detail, creer, appliquer, supprimer };
