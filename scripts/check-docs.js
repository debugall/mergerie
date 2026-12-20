#!/usr/bin/env node
'use strict';
/* Contrôle statique de la documentation — le guide existe en DEUX langues.
 *
 * Un guide traduit dérive silencieusement : on ajoute une section au guide français
 * en écrivant la fonctionnalité, et la version anglaise reste en arrière sans que
 * rien ne le signale. Six mois plus tard on ne sait plus ce qui manque, et le seul
 * moyen de le savoir est de relire onze cents lignes dans les deux langues.
 *
 * On ne compare pas le TEXTE — c'est une traduction, pas une copie. On compare la
 * STRUCTURE : même nombre de titres, mêmes niveaux, dans le même ordre. Une section
 * ajoutée d'un seul côté déplace tout ce qui suit et se voit immédiatement.
 *
 * On vérifie aussi les ANCRES des liens internes vers les guides : un
 * `#vérification-objective` qui ne correspond à aucun titre mène à un haut de page
 * silencieux — le lecteur croit avoir cliqué à côté.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GUIDES = ['docs/guide.fr.md', 'docs/guide.en.md'];

// Déclarés AVANT le premier contrôle : il compte ses échecs dans `failures`.
let failures = 0;
const fail = (title, items) => {
  failures++;
  console.log(`\n❌ ${title} (${items.length})`);
  items.forEach((i) => console.log(`   ${i}`));
};
const ok = (msg) => console.log(`✅ ${msg}`);

/* LA DOCUMENTATION DES PLUGINS EXISTE EN DEUX LANGUES, page pour page : `docs/plugins/X.md` et
   `docs/plugins/en/X.md`. Une page ajoutée d'un seul côté est un trou dans l'autre langue. Une page
   volontairement en français seulement serait nommée ici, pour que l'exception soit dite. */
const PLUGINS_FR_SEULEMENT = [];
{
  const dir = path.join(ROOT, 'docs', 'plugins');
  if (fs.existsSync(dir)) {
    const fr = fs.readdirSync(dir).filter((x) => x.endsWith('.md') && !PLUGINS_FR_SEULEMENT.includes(x)).sort();
    const en = fs.existsSync(path.join(dir, 'en')) ? fs.readdirSync(path.join(dir, 'en')).filter((x) => x.endsWith('.md')).sort() : [];
    const soucis = [...fr.filter((x) => !en.includes(x)).map((x) => `docs/plugins/en/${x}  manque — la page existe en français`),
      ...en.filter((x) => !fr.includes(x)).map((x) => `docs/plugins/${x}  manque — la page existe en anglais`)];
    if (soucis.length) { failures++; console.log(`\n❌ Documentation des plugins : fr et en page pour page (${soucis.length})`); soucis.forEach((x) => console.log(`   ${x}`)); }
    else console.log(`✅ Documentation des plugins : ${fr.length} pages, en français et en anglais`);
  }
}

const lire = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* Les titres, avec leur niveau et leur ligne. Les blocs de code sont ignorés :
   un `# commentaire` dans un exemple shell n'est pas un titre. */
function titres(texte) {
  const out = [];
  let dansCode = false;
  texte.split('\n').forEach((ligne, i) => {
    if (/^\s*```/.test(ligne)) { dansCode = !dansCode; return; }
    if (dansCode) return;
    const m = /^(#{1,6})\s+(.*)$/.exec(ligne);
    if (m) out.push({ niveau: m[1].length, texte: m[2].trim(), ligne: i + 1 });
  });
  return out;
}

// ---------------------------------------------------------------- structure
const structures = GUIDES.map((g) => ({ g, t: titres(lire(g)) }));
const [fr, en] = structures;

if (fr.t.length !== en.t.length) {
  fail('Les deux guides n’ont pas le même nombre de titres — une section manque d’un côté', [
    `${fr.g} : ${fr.t.length} titres`,
    `${en.g} : ${en.t.length} titres`,
    ...ecarts(fr, en),
  ]);
} else {
  const divergences = [];
  fr.t.forEach((a, i) => {
    const b = en.t[i];
    if (a.niveau !== b.niveau) {
      divergences.push(`titre n°${i + 1} : niveau ${a.niveau} « ${a.texte} » (${fr.g}:${a.ligne}) `
        + `vs niveau ${b.niveau} « ${b.texte} » (${en.g}:${b.ligne})`);
    }
  });
  if (divergences.length) fail('Les niveaux de titres divergent entre les deux guides', divergences);
  else ok(`Guides FR/EN alignés : ${fr.t.length} titres, mêmes niveaux, même ordre`);
}

/* Quand les comptes diffèrent, dire OÙ ça décroche : la première paire de titres dont
   le niveau ne correspond plus. Annoncer « 36 contre 34 » sans le point de rupture
   oblige à comparer les deux listes à la main. */
function ecarts(a, b) {
  const n = Math.min(a.t.length, b.t.length);
  for (let i = 0; i < n; i += 1) {
    if (a.t[i].niveau !== b.t[i].niveau) {
      return [`divergence à partir du titre n°${i + 1} : « ${a.t[i].texte} » (${a.g}:${a.t[i].ligne})`
        + ` / « ${b.t[i].texte} » (${b.g}:${b.t[i].ligne})`];
    }
  }
  const trop = a.t.length > b.t.length ? a : b;
  return [`en trop dans ${trop.g} : « ${trop.t[n] ? trop.t[n].texte : '?'} »`];
}

// ------------------------------------------------------------------ ancres
/* GitHub fabrique l'ancre d'un titre en minusculant, en retirant la ponctuation et en
   remplaçant les espaces par des tirets. Les accents et les emojis sont conservés. */
const ancre = (titre) => titre
  .toLowerCase()
  .replace(/[`*_]/g, '')
  .replace(/[^\p{L}\p{N}\p{M}\s-]/gu, '')
  .trim()
  .replace(/\s+/g, '-');

const ancresDe = (rel) => new Set(titres(lire(rel)).map((t) => ancre(t.texte)));
const cache = new Map(GUIDES.map((g) => [g, ancresDe(g)]));

const SOURCES = ['README.md', 'README.fr.md', ...GUIDES];
const cassees = [];
for (const src of SOURCES) {
  const texte = lire(src);
  const depuis = path.dirname(src);
  for (const m of texte.matchAll(/\]\(([^)\s]*guide\.(?:fr|en)\.md)#([^)\s]+)\)/g)) {
    const cible = path.relative(ROOT, path.resolve(ROOT, depuis, m[1])).split(path.sep).join('/');
    const connues = cache.get(cible);
    if (!connues) { cassees.push(`${src} → ${m[1]} : fichier inconnu`); continue; }
    const a = decodeURIComponent(m[2]);
    if (!connues.has(a)) cassees.push(`${src} → ${cible}#${a} : aucun titre ne donne cette ancre`);
  }
}
if (cassees.length) fail('Ancres de liens vers un guide qui ne mènent nulle part', cassees);
else ok('Liens ancrés vers les guides : toutes les ancres existent');

/* ---------- sections attendues ----------
   La comparaison de STRUCTURE ci-dessus voit une section manquante d'UN côté ; elle ne voit pas
   une fonctionnalité livrée sans être documentée NULLE PART — les deux guides restent alors
   parfaitement alignés, et parfaitement muets. On nomme donc les sections dont l'absence est un
   oubli, avec le fichier qui prouve que la fonctionnalité existe. */
const ATTENDUES = [
  { fichier: 'src/verify/verify.js', fr: 'Vérification objective', en: 'Objective verification' },
];
const manquantes = [];
for (const sec of ATTENDUES) {
  if (!fs.existsSync(path.join(ROOT, sec.fichier))) continue;
  for (const [rel, titre] of [[GUIDES[0], sec.fr], [GUIDES[1], sec.en]]) {
    if (!titres(lire(rel)).some((t) => t.texte.includes(titre))) {
      manquantes.push(`${rel} : aucune section « ${titre} » alors que ${sec.fichier} existe`);
    }
  }
}
manquantes.length
  ? fail('Fonctionnalité livrée, guide muet', manquantes)
  : ok(`Les sections attendues existent dans les deux guides (${ATTENDUES.length})`);

/* ---------- aucun plugin existant nommé ----------
   Le cœur présente une CAPACITÉ d'extension, pas un catalogue (secu_action_plan.md, P3.2). On cherche des FORMES
   précises, jamais les mots seuls : « liens » est un mot courant, « docker » désigne aussi un vérificateur qui lance
   `docker compose`, et « un job Jenkins » peut décrire un usage générique — les chercher seuls ne donnerait que des
   fausses alertes. Une vraie fausse alerte se règle par une exception nommée ci-dessous, avec sa raison, jamais en
   élargissant le périmètre exclu.
   Périmètre : ce qu'un lecteur ou un utilisateur voit. Exclus d'office, parce qu'ils DOIVENT encore les nommer :
   `sdk/` (le contrat déclare `jenkins.job.*`, API publique), les pages générées depuis lui (`EVENTS.md`, `API.md`),
   `src/db/schema/` (la migration des données doit rester rejouable), `test/`, et les commentaires de code. */
const NOMS_DE_PLUGINS = [
  /\b(?:docker|jenkins|link|monitor|kibana)-mergerie\b/i,
  /\bjenkins-teams-notify\b/i,
  /gitlab\.com\/amady\/[\w.-]*(?:-mergerie|teams-notify)/i,
  /\bplugins? (?:Docker|Jenkins|Liens|Links|Kibana|Monitor)\b/i,
  /\b(?:Docker|Jenkins|Liens|Links|Kibana|Monitor) plugins?\b/i,
  /^#{2,6}\s+(?:Docker|Jenkins|Liens|Links)\s*$/i,
  /\bJENKINS_CA_CERT\b/,
];
const EXCEPTIONS_NOMS = [];   // { fichier, motif: /…/, raison: '…' }
const GENERES = new Set(['docs/plugins/EVENTS.md', 'docs/plugins/API.md', 'docs/plugins/en/EVENTS.md', 'docs/plugins/en/API.md']);
function fichiersSous(rel, ext) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) return fichiersSous(r, ext);
    return ext.some((x) => e.name.endsWith(x)) ? [r] : [];
  });
}
const PERIMETRE_NOMS = [
  'README.md', 'README.fr.md', 'SECURITY.md', ...GUIDES, 'scripts/demo-seed.js',
  ...fichiersSous('docs/plugins', ['.md']).filter((f) => !GENERES.has(f)),
  ...fichiersSous('public/i18n', ['.js']), ...fichiersSous('public/html', ['.html']),
].filter((f) => fs.existsSync(path.join(ROOT, f)));
const nommes = [];
for (const rel of PERIMETRE_NOMS) {
  const code = /\.(js|html)$/.test(rel);
  let dansCommentaire = false;
  lire(rel).split('\n').forEach((ligne, i) => {
    if (code) {
      // Les commentaires de code sont hors périmètre : ni lecteur ni utilisateur ne les voit.
      if (dansCommentaire) { if (/\*\/|-->/.test(ligne)) dansCommentaire = false; return; }
      if (/^\s*(\/\/|\*)/.test(ligne)) return;
      if (/^\s*(\/\*|<!--)/.test(ligne)) { if (!/\*\/|-->/.test(ligne)) dansCommentaire = true; return; }
    }
    for (const motif of NOMS_DE_PLUGINS) {
      if (!motif.test(ligne)) continue;
      if (EXCEPTIONS_NOMS.some((x) => x.fichier === rel && x.motif.test(ligne))) continue;
      nommes.push(`${rel}:${i + 1}  ${ligne.trim().slice(0, 100)}`);
    }
  });
}
nommes.length
  ? fail('Un plugin existant est nommé — le cœur présente les plugins, il n’en cite aucun', nommes)
  : ok(`Aucun plugin existant nommé (${PERIMETRE_NOMS.length} fichiers lus)`);

/* Chaîne d'approvisionnement (revue RSSI n°2, P1.5) : chaque action d'un workflow est épinglée par SHA de commit —
   une étiquette (`@v4`) se déplace, un SHA non. `docs/admin/CHAINE-APPROVISIONNEMENT.md` l'affirme. */
{
  const dossier = path.join(__dirname, '..', '.github', 'workflows');
  const libres = [];
  for (const f of fs.existsSync(dossier) ? fs.readdirSync(dossier).filter((x) => /\.ya?ml$/.test(x)) : []) {
    fs.readFileSync(path.join(dossier, f), 'utf8').split('\n').forEach((l, i) => {
      const m = /^\s*-?\s*uses:\s*([^\s#]+)/.exec(l);
      if (m && !m[1].startsWith('./') && !/@[0-9a-f]{40}$/.test(m[1])) libres.push(`.github/workflows/${f}:${i + 1}  ${m[1]}`);
    });
  }
  libres.length ? fail('Action de workflow non épinglée par SHA de commit', libres) : ok('Actions des workflows épinglées par SHA');
}

if (failures) {
  console.log(`\n${failures} contrôle(s) en échec.`);
  process.exit(1);
}
console.log('\nDocumentation : rien à signaler.');
