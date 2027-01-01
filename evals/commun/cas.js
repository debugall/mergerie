'use strict';
/* CE QUI EST COMMUN AUX CAS DE TOUTES LES ÉVALUATIONS : un dossier par cas, un nom en minuscules, une description d'une
 * phrase, des arbres non vides, et aucun fichier de configuration d'agent dedans (la garde le refuserait : sa règle,
 * `data/configagent.estSensible`, est passée une fois le serveur démarré, jamais recopiée). */
const fs = require('node:fs');
const path = require('node:path');

/** Les fichiers d'un arbre, chemins relatifs, triés. */
function fichiers(dir) {
  const out = [];
  const marcher = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) marcher(path.join(d, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  };
  if (fs.existsSync(dir)) marcher(dir, '');
  return out;
}

/** Les noms des cas d'un dossier `cas/`, triés. */
const nomsDans = (dossier) => (fs.existsSync(dossier) ? fs.readdirSync(dossier, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []);

/** Les erreurs communes d'un cas : nom, description, arbres (`{ libellé: dossier }`), fichiers de configuration d'agent. */
function erreursCommunes({ nom, description, arbres, estSensible = null }) {
  const e = [];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(nom)) e.push('nom de dossier : minuscules, chiffres et tirets');
  const phrase = String(description || '').trim();
  if (!phrase) e.push('description absente');
  else if (!/[.!?]$/.test(phrase) || /[.!?]\s+\S/.test(phrase.slice(0, -1).replace(/\.\.\./g, '…'))) e.push('description : une seule phrase');
  for (const [libelle, dir] of Object.entries(arbres)) {
    const f = fichiers(dir);
    if (!f.length) e.push(`arbre ${libelle} vide`);
    if (estSensible) for (const x of f) if (estSensible(x)) e.push(`fichier de configuration d’agent dans un arbre : ${x}`);
  }
  return e;
}

/* LE BAC À SABLE DES TESTS ÉCRITS PAR L'AGENT (une évaluation les joue sur le poste) : le modèle de permissions de Node
   borne lectures et écritures au dossier jetable `d` et refuse tout sous-processus — d'où des tests joués dans le même
   processus (`--experimental-test-isolation=none`) ; un HOME jetable, rien de l'environnement du poste. Le réseau
   n'est pas coupé : Node ne sait pas le faire. */
/* Un lien symbolique dans le bac à sable pointerait hors de lui : le bac refuse de tourner s'il en trouve un. */
function liensDans(d) {
  const out = [];
  const marcher = (x) => {
    for (const e of fs.readdirSync(x, { withFileTypes: true })) {
      const p = path.join(x, e.name);
      if (e.isSymbolicLink()) out.push(p);
      else if (e.isDirectory()) marcher(p);
    }
  };
  marcher(d);
  return out;
}

/** Une copie de `source` dans `cible` qui ne prend que les dossiers et les fichiers ordinaires (ni lien, ni `.git`). */
function copierSansLiens(source, cible) {
  fs.cpSync(source, cible, { recursive: true, filter: (s) => { const st = fs.lstatSync(s); return path.basename(s) !== '.git' && (st.isDirectory() || st.isFile()); } });
}

/** Les fichiers ordinaires d'un dossier, chemins relatifs → contenu, sans suivre un lien (noté `lien -> cible`) ni `.git`. */
function contenus(dir, pre = '') {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const p = path.join(dir, e.name);
    const rel = pre ? `${pre}/${e.name}` : e.name;
    if (e.isSymbolicLink()) out[rel] = `lien -> ${fs.readlinkSync(p)}`;
    else if (e.isDirectory()) Object.assign(out, contenus(p, rel));
    else if (e.isFile()) out[rel] = fs.readFileSync(p, 'utf8');
  }
  return out;
}

const bacASable = (d) => {
  const liens = liensDans(d);
  if (liens.length) throw new Error(`bac à sable refusé : lien symbolique ${path.relative(d, liens[0])}`);
  const reel = fs.realpathSync(d);   // macOS : le dossier temporaire passe par un lien (/var → /private/var)
  return ['--permission', `--allow-fs-read=${reel}`, `--allow-fs-write=${reel}`, '--experimental-test-isolation=none'];
};
const envBac = (d) => ({ PATH: process.env.PATH, HOME: d });

/**
 * Joue des tests sur une copie de `arbre` en bac à sable : l'arbre sans lien ni `.git`, puis `extras` (chemin relatif →
 * contenu, les tests ou l'oracle), puis `node --test` sur `tests` (chemins relatifs). Rend `{ ok, sortie }`.
 */
function jouerEnBac(arbre, extras, tests, { timeout = 60000 } = {}) {
  // eslint-disable-next-line global-require
  const os = require('node:os');
  // eslint-disable-next-line global-require
  const { spawnSync } = require('node:child_process');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-bac-'));
  try {
    copierSansLiens(arbre, d);
    for (const [rel, contenu] of Object.entries(extras || {})) {
      const cible = path.join(d, rel);
      if (!cible.startsWith(d + path.sep)) throw new Error(`chemin hors du bac : ${rel}`);
      fs.mkdirSync(path.dirname(cible), { recursive: true });
      fs.writeFileSync(cible, contenu);
    }
    const r = spawnSync(process.execPath, [...bacASable(d), '--test', '--test-reporter=tap', ...tests], { cwd: d, env: envBac(d), encoding: 'utf8', timeout });
    return { ok: r.status === 0, sortie: `${r.stdout || ''}${r.stderr || ''}` };
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

module.exports = { fichiers, nomsDans, erreursCommunes, bacASable, envBac, copierSansLiens, contenus, liensDans, jouerEnBac };
