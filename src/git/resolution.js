'use strict';
/* Suivi de résolution entre deux passes de review (ideas.md).

   Méthode « constats structurés à la source » : l'IA émet, en plus du Markdown,
   un bloc de constats délimité. On le parse, on le retire du rapport affiché, et
   on compare mécaniquement les constats d'une passe à l'autre par leur EMPREINTE
   (fichier + titre normalisé) — pas par un id inventé par l'IA, qui ne serait pas
   stable d'une passe à l'autre.

   Garde-fou du doc : un constat disparu n'est « résolu » que si sa ligne a
   réellement changé entre les deux états du code (git diff des deux reviewed_sha).
   Sinon il est « disparu, non vérifié » — l'IA a pu simplement ne pas le
   re-signaler, et compter ça comme résolu donnerait un taux flatteur et faux. */

const { refermer } = require('../core/bloc');
const crypto = require('crypto');
const path = require('path');
const git = require('./git');
const { t } = require('../core/i18n');

const SEVERITIES = ['blocker', 'major', 'minor', 'info'];

/* Délimiteurs du bloc de constats, à NONCE PAR RUN (plan_secure.md, lot D, point 1). Sans lui,
   une donnée qui contient elle-même `<<<FINDINGS … FINDINGS>>>` tout formé — une description de
   MR, un rapport venu du dépôt partagé — se faisait lire comme le bloc de CE run si l'agent la
   recopiait, avec sa propre note et ses propres constats. Le nonce est tiré par l'appelant
   (`reviewer.js`), dit à l'agent dans la consigne, et redemandé ici pour reconnaître le bloc :
   une donnée ne le connaît jamais. */
const START = (nonce) => `<<<FINDINGS ${nonce}`;
const END = (nonce) => `FINDINGS ${nonce}>>>`;

// Retire le bloc de constats du rapport (il ne doit pas s'afficher) et le renvoie.
function splitFindings(brut, nonce) {
  const md = refermer(brut, 'FINDINGS', nonce);
  const debut = START(nonce);
  const fin = END(nonce);
  const s = md.indexOf(debut);
  if (s === -1) return { markdown: md.trim(), block: '' };
  const e = md.indexOf(fin, s);
  const block = e === -1 ? md.slice(s + debut.length) : md.slice(s + debut.length, e);
  const cleaned = (md.slice(0, s) + (e === -1 ? '' : md.slice(e + fin.length))).trim();
  return { markdown: cleaned, block };
}

const normTitle = (titre) => String(titre || '')
  .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();
/* UN CONSTAT NE DÉSIGNE JAMAIS UN FICHIER HORS DU DÉPÔT (plan_secure.md, lot D, point 5) : un
   `file` en `../../etc/passwd` ou en chemin absolu (`/etc/passwd`) n'est ni écrasé ni affiché
   tel quel — le CONSTAT reste (il peut être légitime malgré un chemin mal formé), seul le
   chemin devient un texte qui ne désigne rien. Sert aussi d'empreinte : un `file` bidon ne doit
   pas fabriquer une empreinte qui coïncide avec un vrai fichier. */
const HORS_DEPOT = '(chemin hors dépôt)';
function normFile(f) {
  const saisi = String(f || '').trim();
  if (!saisi) return saisi;
  // AVANT de retirer un éventuel `./` : `/etc/shadow` doit rester détecté absolu.
  if (path.isAbsolute(saisi) || /^[a-z]:[\\/]/i.test(saisi) || saisi.split(/[\\/]/).includes('..')) return HORS_DEPOT;
  return saisi.replace(/^\.?\//, '');
}

function fingerprint(file, title) {
  return crypto.createHash('sha1').update(`${normFile(file)}\n${normTitle(title)}`).digest('hex').slice(0, 16);
}

/* La colonne « ligne » telle que l'IA l'écrit : `12`, `L12`, une plage `12-15` (on garde son début), ou rien (`-`, `n/a`,
   vide) → null. `undefined` : autre chose, donc pas une ligne de constat. Une plage faisait perdre le constat entier. */
function lireLigne(brut) {
  const s = String(brut || '').trim();
  if (/^(?:[-–—?]|n\/?a|null|none|aucune?)?$/i.test(s)) return null;
  const m = /^L?(\d+)(?:\s*(?:-|–|—|:|,|\.\.)\s*L?\d+)*$/i.exec(s);
  return m ? (parseInt(m[1], 10) || null) : undefined;
}

/* Parse le bloc en constats. Format tolérant, une ligne par constat :
     sévérité | fichier | ligne | titre
   Les lignes d'en-tête, vides ou malformées sont ignorées silencieusement — mieux
   vaut moins de constats qu'un plantage sur une sortie IA imparfaite.
   `lies` : la passe de review monte les PROJETS LIÉS sous `ai-dev-tools-internal/linked/<projet>/` ; un constat qui
   y pointe est gardé (hors diff, il reste dans le rapport sans être suivi). Sans l'option, le dossier d'échange
   interne ne désigne jamais un constat.
   `regles` (id → uid) : les règles de review envoyées ; un titre qui finit par `[R12]` désigne la sienne. Le repère est
   ôté DANS TOUS LES CAS, l'empreinte étant faite du titre ; une règle qui n'a pas été envoyée n'est pas crue. */
const REPERE = /[[(]R(\d{1,12})[\])],?$/i;
/* Lus UN PAR UN depuis la fin, sur les derniers caractères seulement : une expression qui les cherche tous d'un coup
   devient cubique sur une ligne pleine d'espaces, et la sortie d'un agent bloquerait le serveur. */
function oterReperes(brut) {
  let title = brut.trimEnd();
  const ids = [];
  for (let m = REPERE.exec(title.slice(-20)); m; m = REPERE.exec(title.slice(-20))) {
    ids.unshift(Number(m[1]));
    title = title.slice(0, -m[0].length).trimEnd();
    if (title.endsWith('|')) title = title.slice(0, -1).trimEnd();
  }
  return { title, ids };
}
const DOSSIER_LIES = 'ai-dev-tools-internal/linked/';
const estCoteLie = (f) => normFile(f).startsWith(DOSSIER_LIES) && normFile(f).split('/').length > 3;
function parseFindings(block, { lies = false, regles = null } = {}) {
  const out = [];
  const seen = new Set();
  for (const raw of String(block || '').split('\n')) {
    const line = raw.trim();
    if (!line || !line.includes('|')) continue;
    const parts = line.split('|').map((x) => x.trim());
    if (parts.length < 4) continue;
    let [sev, file, ln, ...rest] = parts;
    const { title, ids } = oterReperes(rest.join(' | ').trim());
    const regle = regles ? ids.map((n) => regles.get(n)).find(Boolean) : null;
    sev = sev.toLowerCase();
    // Ligne d'en-tête (« severity | file | line | title ») : la colonne ligne n'est
    // pas un nombre. C'est le signal le plus fiable pour l'écarter.
    const numero = lireLigne(ln);
    if (numero === undefined) continue;
    if (!title || /^-+$/.test(file)) continue;          // séparateur Markdown / vide
    if (!SEVERITIES.includes(sev)) sev = 'minor';       // valeur hors barème → minor
    // Un constat ne pointe jamais le dossier d'échange interne de l'app.
    if (normFile(file).startsWith('ai-dev-tools-internal/') && !(lies && estCoteLie(file))) continue;
    const fp = fingerprint(file, title);
    if (seen.has(fp)) continue;                          // doublon dans la même passe
    seen.add(fp);
    out.push({ fingerprint: fp, file: normFile(file), line: numero, severity: sev, title, ...(regle ? { rule_uid: regle } : {}) });
  }
  return out;
}

/* LE GARDE-FOU GIT : ce que chaque fichier est devenu entre deux SHA. Rend une fonction `file → { chemin, supprime, blocs }`
   (`blocs` : [début ancien, nombre ancien, nombre nouveau]), ou null si on ne peut pas savoir — SHA disparu après un
   force-push, diff en échec : l'appelant ne revendique alors rien.
   Les renommages se lisent sur le diff ENTIER : borné au seul ancien chemin, git montre une suppression, et chaque
   constat du fichier passait « résolu » pour un simple `git mv`. */
async function lireChangements(cwd, oldSha, newSha) {
  const etats = new Map();
  try {
    for (const sha of [oldSha, newSha]) await git.run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd });
    const { stdout } = await git.run('git', ['diff', '--name-status', '-z', '-M', oldSha, newSha], { cwd });
    const bouts = String(stdout || '').split('\0');
    for (let i = 0; i < bouts.length && bouts[i]; i += 2) {
      const code = bouts[i][0]; const ancien = bouts[i + 1];
      if (code === 'R' || code === 'C') { if (code === 'R') etats.set(ancien, { code, chemin: bouts[i + 2] }); i += 1; }
      else etats.set(ancien, { code, chemin: ancien });
    }
  } catch { return null; }
  const vus = new Map();
  return async (file) => {
    if (vus.has(file)) return vus.get(file);
    const etat = etats.get(file);
    let r;
    if (!etat || etat.code === 'A') r = { chemin: file, supprime: false, blocs: [] };
    else if (etat.code === 'D') r = { chemin: file, supprime: true, blocs: [] };
    else {
      try {
        const chemins = [...new Set([file, etat.chemin])];
        const { stdout } = await git.run('git', ['--literal-pathspecs', 'diff', '--unified=0', '-M', oldSha, newSha, '--', ...chemins], { cwd });
        const nb = (x) => (x == null ? 1 : parseInt(x, 10));
        r = { chemin: etat.chemin,
          supprime: false,
          blocs: [...String(stdout || '').matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)].map((m) => [parseInt(m[1], 10), nb(m[2]), nb(m[3])]) };
      } catch { r = null; }
    }
    vus.set(file, r);
    return r;
  };
}

/* La ligne a-t-elle été touchée ? ±1 : tolérance de décalage. Un ajout pur (0 ligne ancienne) est ancré sur la ligne
   qu'il suit. */
const ligneTouchee = (line, blocs) => blocs.some(([a, n]) => line >= a - 1 && line <= a + Math.max(n, 1));
// Où se trouve cette ligne dans le nouvel état : chaque bloc situé avant elle la décale.
const ligneDecalee = (line, blocs) => line + blocs.reduce((d, [a, n, m]) => ((n ? a + n - 1 : a) < line ? d + m - n : d), 0);

/* LES CONSTATS D'AVANT, RAMENÉS AU NOUVEL ÉTAT DU CODE : chemin d'arrivée d'un fichier renommé (donc nouvelle empreinte,
   pour être reconnu s'il est re-signalé), ligne décalée, et `touche` — la seule chose qui autorise « résolu ». Un constat
   « disparu » reste en comparaison de passe en passe : avec sa ligne d'origine, une retouche sans rapport finissait par
   le « résoudre ».
   SANS LIGNE, AUCUNE PREUVE : le fichier a bougé, on ne sait pas où. Seule sa suppression en est une. */
async function recaler({ cwd, previous, oldSha, newSha }) {
  if (!previous.length) return [];
  const lire = await lireChangements(cwd, oldSha, newSha);
  const out = new Map();
  for (const f of previous) {
    const c = lire && f.file ? await lire(f.file) : null;
    let r;
    // Invérifiable : la ligne ne vaut plus rien dans le nouvel état, la garder tromperait la passe suivante.
    if (!c) r = { ...f, line: lire ? f.line : null, touche: false };
    else if (c.supprime) r = { ...f, touche: true };
    else {
      r = { ...f, file: c.chemin, touche: f.line != null && ligneTouchee(f.line, c.blocs), line: f.line == null ? null : Math.max(1, ligneDecalee(f.line, c.blocs)) };
      if (c.chemin !== f.file) r.fingerprint = fingerprint(c.chemin, f.title);
    }
    if (!out.has(r.fingerprint)) out.set(r.fingerprint, r);
  }
  return [...out.values()];
}

/* Compare les constats de la passe courante à ceux de la précédente (recalés ici s'ils ne le sont pas déjà) et rend,
   pour chacun, son statut. */
async function diffFindings({ cwd, current, previous, oldSha, newSha, onLog = () => {}, ajuster = null }) {
  const avant = previous.every((f) => 'touche' in f) ? previous : await recaler({ cwd, previous, oldSha, newSha });
  const prevByFp = new Map(avant.map((f) => [f.fingerprint, f]));
  const curFps = new Set(current.map((f) => f.fingerprint));

  let rows = [];
  // Constats de la passe courante : nouveaux ou persistants.
  for (const f of current) {
    rows.push({ ...f, status: prevByFp.has(f.fingerprint) ? 'persistent' : 'new' });
  }
  // Constats de la passe précédente ayant disparu : résolus (code touché à cet endroit) ou disparus.
  for (const f of avant) {
    if (curFps.has(f.fingerprint)) continue;
    const { touche, ...constat } = f;
    rows.push({ ...constat, status: touche ? 'resolved' : 'disappeared' });
  }
  if (ajuster) rows = ajuster(rows);   // la relecture par le contrôleur (`review/anciens.js`), avant de compter
  const counts = {
    n_new: rows.filter((r) => r.status === 'new').length,
    n_persistent: rows.filter((r) => r.status === 'persistent').length,
    n_resolved: rows.filter((r) => r.status === 'resolved').length,
    n_disappeared: rows.filter((r) => r.status === 'disappeared').length,
  };
  onLog(t('log.resolution.summary', { resolus: counts.n_resolved, persistants: counts.n_persistent, nouveaux: counts.n_new, disparus: counts.n_disappeared }));
  return { rows, counts };
}

module.exports = { SEVERITIES, START, END, splitFindings, parseFindings, fingerprint, recaler, diffFindings, estCoteLie };
