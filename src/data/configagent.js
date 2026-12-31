'use strict';
/* LA CONFIGURATION D'AGENT DE L'AUTEUR D'UNE BRANCHE N'EST PAS LA NÔTRE.
 *
 * Converger ou coder sur une branche poussée par quelqu'un d'autre, c'est lancer l'agent dans SON
 * clone : son `CLAUDE.md` devient une consigne, son `.claude/settings.json` des permissions et des
 * hooks — des commandes qui s'exécutent —, son `.mcp.json` des serveurs lancés au démarrage. Une
 * MR qui ajoute ces fichiers réécrit donc les règles de l'agent qui va la corriger, avec le mode
 * d'écriture que la convergence exige.
 *
 * On ne l'interdit pas — une MR peut légitimement faire évoluer le CLAUDE.md du projet —, on le
 * fait VOIR : si la branche touche ces fichiers par rapport à sa cible, l'agent ne part pas tant
 * que l'utilisateur n'a pas dit « j'ai vu, vas-y » pour CE contenu-là. L'accord est gardé sur ce
 * poste (`local_state`), lié à une empreinte du diff de ces fichiers : un nouveau push qui les
 * change encore redemande.
 */
const crypto = require('node:crypto');
const git = require('../git/git');
const { etat } = require('./localstate');

/* Tout dossier où `agent/skillscan.js` lit un skill ou un sous-agent de dépôt est ici (un test garde l'alignement) : son
   texte part dans la demande. Le dossier SEUL compte aussi : c'est alors un lien symbolique. Sans casse : `.Claude/` est `.claude/` sur macOS et Windows. */
const SENSIBLE = /(^|\/)(CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md|AGENTS\.override\.md|GEMINI\.md|\.mcp\.json)$|(^|\/)\.(claude|agents|codex|gemini|copilot)(\/|$)|^\.github($|\/(copilot-instructions\.md$|(instructions|agents|chatmodes|skills)(\/|$)))/i;
const KIND = 'config-agent';

/* Deux chemins que le DISQUE confond sont le même : APFS et NTFS ignorent la casse, APFS aussi la forme Unicode. */
const cle = (f) => String(f || '').normalize('NFC').toUpperCase().toLowerCase();
// `f` est `c`, en dessous, ou AU-DESSUS : un sous-module ou un lien changé au-dessus d'une cible en change le contenu.
const touche = (f, c) => c === '' || f === c || f.startsWith(`${c}/`) || c.startsWith(`${f}/`);

/* OÙ MÈNE UN LIEN, comme le disque le résout : composant par composant, chaque lien intermédiaire déplié AVANT le `..` qui le
   suit. Rend les chemins traversés et l'arrivée ('' = la racine), ou null si l'on ne peut pas le dire (absolu, hors du dépôt, boucle). */
async function resoudre(chemin, liens, lireLien) {
  const traverses = [];
  const pile = chemin.split('/').slice(0, -1);
  const file = [chemin.split('/').pop()];
  let n = 0;
  while (file.length) {
    const c = file.shift();
    if (c === '' || c === '.') continue;
    if (c === '..') { if (!pile.length) return null; pile.pop(); continue; }
    pile.push(c);
    const ici = cle(pile.join('/'));
    if (!liens.has(ici)) continue;
    n += 1;
    const vers = n > 40 ? null : await lireLien(liens.get(ici));
    if (!vers || /^\/|\\|\uFFFD|^[a-z]:/i.test(vers)) return null;
    traverses.push(ici);
    pile.pop();
    file.unshift(...vers.split('/'));
  }
  return [...traverses, cle(pile.join('/'))];
}

/* CE QUE DÉSIGNENT LES LIENS SYMBOLIQUES d'un dossier d'agent : `.agents/skills/x` lié à `outils/x` fait de `outils/x` de la
   configuration d'agent, sans que son chemin le dise. Un lien vers un lien est suivi. Un lien qu'on ne sait pas résoudre rend
   TOUT fichier changé sensible : mieux vaut demander une fois de trop. */
async function ciblesDesLiens(cwd, head) {
  const { stdout } = await git.run('git', ['ls-tree', '-r', '-z', head], { cwd });
  const trouves = String(stdout || '').split('\0').map((l) => l.match(/^120000 blob (\S+)\t([^]+)$/)).filter(Boolean);
  const liens = new Map(trouves.map((l) => [cle(l[2]), l[1]]));
  const tout = () => true;
  if (liens.size !== trouves.length) return tout;   // deux liens que le disque confond : lequel gagne ?
  const lus = new Map();
  const lireLien = async (sha) => {
    if (!lus.has(sha)) lus.set(sha, String((await git.run('git', ['cat-file', 'blob', sha], { cwd })).stdout || ''));
    return lus.get(sha);
  };
  const cibles = new Set();
  const vise = (f) => [...cibles].some((c) => touche(f, c));
  let reste = trouves.map((l) => l[2]);
  for (let encore = true; encore;) {
    encore = false;
    const suivants = [];
    for (const l of reste) {
      if (!estSensible(l) && !vise(cle(l))) { suivants.push(l); continue; }
      const mene = await resoudre(l, liens, lireLien);
      if (!mene) return tout;
      mene.forEach((c) => cibles.add(c));
      encore = true;
    }
    reste = suivants;
  }
  return (f) => vise(cle(f));
}

// Un nom que l'UTF-8 ne sait pas rendre (`\uFFFD`) ne se compare à rien : sensible.
const estSensible = (chemin) => String(chemin || '').includes('\uFFFD') || SENSIBLE.test(String(chemin || '')) || SENSIBLE.test(cle(chemin));

/**
 * Les fichiers de configuration d'agent que `head` change par rapport à `base`, et l'empreinte de
 * ce changement. `{ fichiers: [], empreinte: null }` quand il n'y en a pas. Sans ancêtre commun (branche orpheline) ou sans
 * base, on compare autrement plutôt que de laisser passer ; si rien ne répond, l'erreur remonte et l'agent ne part pas.
 */
async function examiner(cwd, base, head) {
  /* UN SEUL APPEL rend les noms ET les identifiants complets des contenus (modes, blobs, sous-modules). L'empreinte vient d'eux,
     jamais du texte du diff : un `.gitattributes` de la branche peut y masquer un contenu. `-z` : sans lui, git met entre
     guillemets un nom accentué. `--ignore-submodules=none` : le `.gitmodules` de la branche ne cache pas un sous-module déplacé. */
  const comparer = async (...revs) => {
    const { stdout } = await git.run('git', ['diff', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none', '-z', ...revs, '--'], { cwd });
    const m = String(stdout || '').split('\0');
    const l = [];
    for (let i = 0; i + 1 < m.length; i += 2) l.push({ meta: m[i], f: m[i + 1] });
    return l;
  };
  // Base introuvable : tout ce que la branche contient est nouveau pour nous.
  const inventaire = async () => String((await git.run('git', ['ls-tree', '-r', '-z', head], { cwd })).stdout || '').split('\0')
    .filter(Boolean).map((l) => ({ meta: l.slice(0, l.indexOf('\t')), f: l.slice(l.indexOf('\t') + 1) }));
  const changes = await comparer(`${base}...${head}`).catch(() => comparer(base, head)).catch(inventaire);
  if (!changes.length) return { fichiers: [], empreinte: null };
  let parLien = () => true;   // liste des liens illisible : on demande
  try { parLien = await ciblesDesLiens(cwd, head); } catch { /* reste « tout est sensible » */ }
  const vus = changes.filter((c) => estSensible(c.f) || parLien(c.f));
  if (!vus.length) return { fichiers: [], empreinte: null };
  const empreinte = crypto.createHash('sha256').update(vus.map((c) => `${c.meta}\0${c.f}\0`).join('')).digest('hex').slice(0, 32);
  return { fichiers: vus.map((c) => c.f), empreinte };
}

const ref = (repo, branche) => `${repo.uid || repo.id}:${branche}`;
const accepte = (repo, branche, empreinte) => !!empreinte && etat.lire(KIND, ref(repo, branche), 'empreinte') === empreinte;
const accepter = (repo, branche, empreinte) => { if (empreinte) etat.ecrire(KIND, ref(repo, branche), 'empreinte', String(empreinte)); };

/** Une erreur qui porte de quoi reconnaître le cas et le résoudre à l'écran. */
function erreur(message, examen) {
  const e = new Error(message);
  e.code = 'CONFIG_AGENT';
  e.fichiers = examen.fichiers;
  e.empreinte = examen.empreinte;
  return e;
}

module.exports = { SENSIBLE, estSensible, examiner, accepte, accepter, erreur };
