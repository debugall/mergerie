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

/** Les fichiers du code, chemins relatifs triés (sans `node_modules` ni fichier caché). */
function fichiers(racine = RACINE) {
  const out = [];
  const parcourir = (rel) => {
    let st;
    try { st = fs.lstatSync(path.join(racine, rel)); } catch { return; }
    if (st.isDirectory()) {
      for (const n of fs.readdirSync(path.join(racine, rel)).sort()) {
        if (n === 'node_modules' || n.startsWith('.')) continue;
        parcourir(path.join(rel, n));
      }
    } else if (st.isFile()) out.push(rel.split(path.sep).join('/'));
  };
  for (const e of ['package.json', ...entreesPubliees(racine)]) parcourir(e);
  return [...new Set(out)].sort();
}

/** L'empreinte du code : SHA-256 de « chemin NUL sha256(contenu) » ligne à ligne. Asynchrone, par morceaux. */
async function calculerEmpreinte(racine = RACINE) {
  const h = crypto.createHash('sha256');
  const liste = fichiers(racine);
  for (let i = 0; i < liste.length; i++) {
    const f = liste[i];
    const contenu = await fs.promises.readFile(path.join(racine, f));
    h.update(`${f}\0${crypto.createHash('sha256').update(contenu).digest('hex')}\n`);
  }
  return { empreinte: h.digest('hex'), fichiers: liste.length };
}

/** Les dossiers que le compte courant peut modifier : celui du code, son `src/`, celui de Node. */
function modifiables(racine = RACINE, node = process.execPath) {
  return [racine, path.join(racine, 'src'), path.dirname(node)].filter((d) => {
    try { fs.accessSync(d, fs.constants.W_OK); return true; } catch { return false; }
  });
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
  return { version: versionDe(), racine: RACINE, node: process.version, empreinte: calcul ? calcul.empreinte : null, fichiers: calcul ? calcul.fichiers : null, modifiable: modifiables() };
}

/** Les écarts : jamais hors politique, jamais un blocage. */
function ecarts({ racine = RACINE, node = process.execPath, version = versionDe(racine), empreinte = calcul ? calcul.empreinte : null } = {}) {
  if (!politique().appliquee()) return [];
  const out = [];
  if (modifiables(racine, node).length) out.push('installation-modifiable');
  const min = politique().parametre('installation', 'version_min');
  if (min && versionInferieure(version, min)) out.push('installation-version');
  const admises = politique().parametre('installation', 'empreintes');
  if (Array.isArray(admises) && empreinte && !admises.map((x) => String(x).toLowerCase()).includes(empreinte)) out.push('installation-empreinte');
  return out;
}

module.exports = { RACINE, fichiers, calculerEmpreinte, modifiables, versionInferieure, calculer, etat, ecarts };
