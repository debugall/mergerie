'use strict';
// @ts-check
/* L'INSTALLATION DE MERGERIE LUI-MÊME, VUE DE LA POLITIQUE (revue RSSI, B4).
 *
 * Mergerie tourne sous le compte de l'utilisateur : installé par lui (npm, npx, un clone), son code lui appartient — il
 * peut le modifier, lancer une version antérieure ou une seconde copie. Rien ici ne l'en EMPÊCHE (une copie modifiée
 * retirerait aussi ce contrôle) : on le rend VISIBLE.
 *   - `installation-modifiable` : le compte courant peut écrire dans le dossier du code ou dans celui de Node ;
 *   - la version et l'empreinte SHA-256 du code partent dans l'état de conformité (audit, SIEM) : une copie non
 *     homologuée s'y voit, et une copie qui se tait se voit par son silence ;
 *   - `installation.version_min` et `installation.empreintes` (politique) : hors d'elles, un écart. Jamais un blocage
 *     (décision du 21 déc. 2026).
 * HORS POLITIQUE : rien — ni contrôle, ni calcul d'empreinte. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RACINE = path.join(__dirname, '..', '..');

/** Ce que le paquet publie (`files` de package.json) : c'est le code qui tourne. */
function entreesPubliees(racine = RACINE) {
  try { return JSON.parse(fs.readFileSync(path.join(racine, 'package.json'), 'utf8')).files || []; } catch { return []; }
}
function versionDe(racine = RACINE) {
  try { return String(JSON.parse(fs.readFileSync(path.join(racine, 'package.json'), 'utf8')).version || ''); } catch { return ''; }
}

/* LES DÉPENDANCES DE PRODUCTION (revue) : `express` ou `better-sqlite3` modifiés changent ce qui tourne autant que
   `src/`. Résolues comme Node les résout (en remontant les `node_modules`), étiquetées `nom@version` — l'empreinte ne
   dépend pas de la disposition (hissées ou non). Un module natif compilé sur le poste (`better-sqlite3`) en fait
   partie : l'empreinte vaut pour une plateforme, la DSI en liste une par plateforme déployée. */
function lirePaquet(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return null; } }
function resoudre(nom, depuis) {
  for (let d = depuis; ; d = path.dirname(d)) {
    const c = path.join(d, 'node_modules', nom);
    if (lirePaquet(c)) { try { return fs.realpathSync(c); } catch { return c; } }
    if (path.dirname(d) === d) return null;
  }
}
function dependances(racine = RACINE) {
  const vues = new Map();   // dossier réel → étiquette
  const file = [[racine, lirePaquet(racine) || {}]];
  while (file.length) {
    const [dir, pkg] = file.shift();
    for (const nom of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) })) {
      const d = resoudre(nom, dir);
      if (!d || vues.has(d)) continue;
      const p = lirePaquet(d) || {};
      vues.set(d, `node_modules/${nom}@${p.version || '?'}`);
      file.push([d, p]);
    }
  }
  return [...vues].map(([dir, etiquette]) => ({ dir, etiquette }));
}

/** Les fichiers et dossiers couverts : `{ fichiers: [{ rel, abs }], dossiers: [abs] }`, fichiers triés par `rel`. */
function inventaire(racine = RACINE) {
  const fichiersVus = [];
  const dossiers = [];
  const parcourir = (abs, rel, sauterNodeModules) => {
    let st;
    try { st = fs.lstatSync(abs); } catch { return; }
    if (st.isDirectory()) {
      dossiers.push(abs);
      for (const n of fs.readdirSync(abs).sort()) {
        if ((sauterNodeModules && n === 'node_modules') || n.startsWith('.')) continue;
        parcourir(path.join(abs, n), `${rel}/${n}`, sauterNodeModules);
      }
    } else if (st.isFile()) fichiersVus.push({ rel, abs });
  };
  dossiers.push(racine);
  for (const e of ['package.json', ...entreesPubliees(racine)]) parcourir(path.join(racine, e), e.split(path.sep).join('/'), true);
  // Une dépendance : son propre code, sans ses `node_modules` imbriqués (résolus et comptés à part).
  for (const { dir, etiquette } of dependances(racine)) parcourir(dir, etiquette, true);
  const uniques = new Map(fichiersVus.map((f) => [f.rel, f]));
  return { fichiers: [...uniques.values()].sort((x, y) => (x.rel < y.rel ? -1 : 1)), dossiers: [...new Set(dossiers)] };
}

/** Les chemins relatifs couverts, triés. */
const fichiers = (racine = RACINE) => inventaire(racine).fichiers.map((f) => f.rel);

const ecrivable = (p) => { try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; } };

/** L'empreinte du code et de ses dépendances : SHA-256 de « chemin NUL sha256(contenu) » ligne à ligne, et ce que le
    compte courant peut modifier — CHAQUE dossier et fichier couvert, plus Node (revue : pas seulement la racine). */
async function calculerEmpreinte(racine = RACINE, node = process.execPath) {
  const h = crypto.createHash('sha256');
  const inv = inventaire(racine);
  const modifiable = [];
  for (const f of inv.fichiers) {
    const contenu = await fs.promises.readFile(f.abs);
    h.update(`${f.rel}\0${crypto.createHash('sha256').update(contenu).digest('hex')}\n`);
    if (ecrivable(f.abs)) modifiable.push(f.abs);
  }
  for (const d of [...inv.dossiers, path.dirname(node), node]) if (ecrivable(d)) modifiable.push(d);
  return { empreinte: h.digest('hex'), fichiers: inv.fichiers.length, modifiable };
}

/** Avant le calcul complet : la racine, son `src/`, le dossier de Node (rapide). */
function modifiables(racine = RACINE, node = process.execPath) {
  return [racine, path.join(racine, 'src'), path.dirname(node)].filter(ecrivable);
}

/** `a < b` en version x.y.z (le suffixe de pré-version ignoré). */
function versionInferieure(a, b) {
  const n = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map((x) => Number(x) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
}

let calcul = null;   // { empreinte, fichiers, racine }
let enCours = null;

/** Calcule l'empreinte une fois par processus (sous politique seulement : l'appelant le vérifie). */
function calculer() {
  if (calcul) return Promise.resolve(calcul);
  if (!enCours) {
    enCours = calculerEmpreinte(RACINE).then((r) => { calcul = { ...r, racine: RACINE }; return calcul; })
      .finally(() => { enCours = null; });
  }
  return enCours;
}

const politique = () => require('./politique');   // eslint-disable-line global-require

/** L'état envoyé au SIEM : version, racine, empreinte (null tant qu'elle n'est pas calculée), dossiers modifiables. */
function etat() {
  if (!politique().appliquee()) return null;
  const mod = calcul ? calcul.modifiable : modifiables();
  // Les 20 premiers chemins suffisent au SIEM ; le nombre dit le reste.
  return { version: versionDe(), racine: RACINE, node: process.version, empreinte: calcul ? calcul.empreinte : null, fichiers: calcul ? calcul.fichiers : null, modifiable: mod.slice(0, 20), modifiables: mod.length };
}

/** Les écarts : jamais hors politique, jamais un blocage. */
function ecarts({ racine = RACINE, node = process.execPath, version = versionDe(racine), empreinte = calcul ? calcul.empreinte : null,
  modifiable = calcul && racine === RACINE ? calcul.modifiable : modifiables(racine, node) } = {}) {
  if (!politique().appliquee()) return [];
  const out = [];
  if (modifiable.length) out.push('installation-modifiable');
  const min = politique().parametre('installation', 'version_min');
  if (min && versionInferieure(version, min)) out.push('installation-version');
  const admises = politique().parametre('installation', 'empreintes');
  if (Array.isArray(admises) && empreinte && !admises.map((x) => String(x).toLowerCase()).includes(empreinte)) out.push('installation-empreinte');
  return out;
}

module.exports = { RACINE, fichiers, dependances, calculerEmpreinte, modifiables, versionInferieure, calculer, etat, ecarts };
