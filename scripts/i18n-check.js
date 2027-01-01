#!/usr/bin/env node
'use strict';
/* Garde-fous i18n (i18n.md §7). Quatre contrôles, exécutés par `npm run i18n:check`.
   Ils sont posés AVANT le gros de la migration, pour la guider au lieu de la constater.

   1. Parité      — toute clé de `fr` existe en `en`, et réciproquement — FICHIER PAR FICHIER
                    dès que le dictionnaire est découpé par famille (`public/i18n/`).
   1 bis. Rangement — une clé vit dans le fichier de sa famille (`task.*` dans `sessions.js`),
                    et une famille inconnue ne passe pas.
   2. Clés mortes — toute clé appelée dans le code existe au dictionnaire.
   3. Oublis      — littérales accentuées restées en dur hors dictionnaire.

   Le contrôle 3 est celui qui compte sur la durée : c'est lui qui empêche le
   français en dur de revenir au fil des développements suivants. Il est donc
   volontairement bruyant, avec une liste d'exemptions explicite et commentée. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
/* Le dictionnaire : découpé par famille (`public/i18n/index.js` l'assemble pour Node), ou le
   fichier unique d'avant le découpage — le contrôle lit l'un comme l'autre. */
const DECOUPE = fs.existsSync(path.join(ROOT, 'public/i18n/index.js'));
const DICT = require(path.join(ROOT, DECOUPE ? 'public/i18n/index.js' : 'public/i18n.js'));
/* LES DICTIONNAIRES DES PLUGINS EMBARQUÉS rejoignent celui du cœur : leurs clés sont appelées par
   leur front et par leur serveur, et le contrôle des clés mortes doit les connaître. Leur parité
   et leur préfixe sont contrôlés à part (scripts/check-plugins.js). */
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const pluginsEmbarques = fs.existsSync(PLUGINS_DIR) ? fs.readdirSync(PLUGINS_DIR).filter((d) => fs.existsSync(path.join(PLUGINS_DIR, d, 'plugin.json'))) : [];
for (const p of pluginsEmbarques) {
  let m; try { m = JSON.parse(fs.readFileSync(path.join(PLUGINS_DIR, p, 'plugin.json'), 'utf8')); } catch { continue; }
  for (const f of (m.ui && m.ui.i18n) || []) {
    try { const d = require(path.join(PLUGINS_DIR, p, f)); for (const l of Object.keys(d)) Object.assign(DICT[l] || (DICT[l] = {}), d[l]); } catch { /* signalé par check-plugins */ }
  }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let failures = 0;
const fail = (title, items) => {
  failures++;
  console.log(`\n❌ ${title} (${items.length})`);
  items.slice(0, 40).forEach((i) => console.log(`   ${i}`));
  if (items.length > 40) console.log(`   … et ${items.length - 40} autres`);
};
const ok = (title) => console.log(`✅ ${title}`);

/* ---------- 1. Parité des dictionnaires ---------- */
const langs = Object.keys(DICT).filter((l) => typeof DICT[l] === 'object');
const keysOf = (l) => Object.keys(DICT[l]);
const base = new Set(keysOf('fr'));
const parity = [];
for (const l of langs.filter((x) => x !== 'fr')) {
  for (const k of base) if (!(k in DICT[l])) parity.push(`manque en ${l} : ${k}`);
  for (const k of keysOf(l)) if (!base.has(k)) parity.push(`en trop en ${l} (absent de fr) : ${k}`);
}
// Un pluriel doit avoir la même forme dans toutes les langues.
for (const k of base) {
  for (const l of langs) {
    const a = DICT.fr[k]; const b = DICT[l] && DICT[l][k];
    if (b == null) continue;
    if ((typeof a === 'object') !== (typeof b === 'object')) parity.push(`forme pluriel incohérente entre fr et ${l} : ${k}`);
  }
}
parity.length ? fail('Parité des dictionnaires', parity) : ok(`Parité des dictionnaires (${base.size} clés × ${langs.length} langues)`);

/* ---------- 1 bis. Une clé vit dans le fichier de sa famille ----------
   Le dictionnaire est découpé par famille de préfixe (`task.*` dans `sessions.js`, `err.*` dans
   `erreurs.js`) : deux fonctionnalités qui ajoutent un libellé n'écrivent plus au même endroit,
   à condition que chacune écrive AU BON. Le tableau famille → fichier vit dans
   `public/i18n/index.js` ; une clé rangée ailleurs, ou d'une famille que le tableau ne connaît
   pas, est une erreur — avant le découpage, n'importe quel préfixe passait. La parité se
   vérifie aussi par fichier : le message nomme alors le fichier où la traduction manque. */
if (DECOUPE) {
  const { FAMILLES, FICHIERS } = require(path.join(ROOT, 'public/i18n/index.js'));
  const soucis = [];
  let total = 0;
  for (const fichier of FICHIERS) {
    const d = require(path.join(ROOT, 'public/i18n', fichier));
    for (const l of ['fr', 'en']) {
      for (const k of Object.keys(d[l] || {})) {
        const famille = k.split('.')[0];
        const attendu = FAMILLES[famille];
        if (!attendu) soucis.push(`public/i18n/${fichier}  ${k} — famille « ${famille} » inconnue du tableau d'i18n/index.js`);
        else if (attendu !== fichier) soucis.push(`public/i18n/${fichier}  ${k} — la famille « ${famille} » vit dans ${attendu}`);
      }
    }
    const fr = new Set(Object.keys(d.fr || {}));
    const en = new Set(Object.keys(d.en || {}));
    for (const k of fr) if (!en.has(k)) soucis.push(`public/i18n/${fichier}  ${k} — traduit en fr, pas en en`);
    for (const k of en) if (!fr.has(k)) soucis.push(`public/i18n/${fichier}  ${k} — en en sans son fr`);
    total += fr.size;
  }
  /* UNE CLÉ ÉCRITE DEUX FOIS dans un même bloc : l'objet littéral garde la seconde sans rien dire, et la première n'est
     plus qu'un texte mort qu'on croit affiché — ou deux écrans qui partagent la clé reçoivent le texte de l'autre (le
     toast « {branch} poussée. » affichait le « poussé » de l'historique). Lu dans le texte : `require` ne le voit plus. */
  for (const fichier of FICHIERS) {
    let langue = null; let vues = new Map();
    read(path.join('public/i18n', fichier)).split('\n').forEach((l, i) => {
      const bloc = /^\s{4}(fr|en):\s*\{/.exec(l);
      if (bloc) { langue = bloc[1]; vues = new Map(); return; }
      const m = langue && /^\s*"([^"]+)"\s*:/.exec(l);
      if (!m) return;
      if (vues.has(m[1])) soucis.push(`public/i18n/${fichier}:${i + 1}  ${m[1]} (${langue}) — déjà définie ligne ${vues.get(m[1])}, la seconde écrase la première`);
      else vues.set(m[1], i + 1);
    });
  }
  soucis.length
    ? fail('Rangement des clés par famille, et parité par fichier', soucis)
    : ok(`Chaque clé vit dans le fichier de sa famille, fr et en côte à côte (${FICHIERS.length} fichiers, ${total} clés × 2)`);
}

/* ---------- 2. Clés utilisées mais absentes ---------- */
/* Tout le front, pas seulement `app.js` : chaque écran vit dans ses propres fichiers et appelle
   `t()` comme les autres. Restreint à `app.js`, ce contrôle ne voyait pas une clé manquante
   appelée depuis un de ces fichiers — c'est-à-dire un libellé qui s'afficherait sous forme de
   clé à l'écran. `public/` se parcourt RÉCURSIVEMENT (`js/ecrans/…`, `html/…`), hors `vendor/`
   et `images/` : un `tr('…')` dans un sous-dossier compterait sinon pour orphelin. */
/* `src/` se parcourt RÉCURSIVEMENT : un module déplacé dans un sous-dossier (réorganisation de src/ par couches)
   appelle `t()` comme avant, et une clé qu'il serait seul à utiliser ne doit pas passer
   pour orpheline — ni une clé qu'il appelle sans qu'elle existe passer inaperçue. */
function tousLes(dir, exts, out = [], exclure = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (exclure.includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) tousLes(p, exts, out, exclure);
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');
const SOURCES = [
  ...tousLes(path.join(ROOT, 'public'), ['.js', '.html'], [], ['vendor', 'images']).map(rel),
  ...tousLes(path.join(ROOT, 'src'), ['.js']).map(rel),
  ...(fs.existsSync(PLUGINS_DIR) ? tousLes(PLUGINS_DIR, ['.js', '.html'], [], ['node_modules']).map(rel) : []),
];
const used = new Set();
// Les commentaires sont retirés AVANT extraction : un exemple de code cité dans un
// commentaire n'est pas un appel réel, et le compter produit un faux positif
// (rencontré pour de vrai avec `tr('git.state.' + state)` donné en contre-exemple).
const stripForKeys = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  .replace(/<!--[\s\S]*?-->/g, '');
for (const p of SOURCES) {
  const c = stripForKeys(read(p));
  // tr('clé') / t('clé') côté code, data-i18n[-title|-placeholder|-tip|-aria|-html]="clé" côté HTML
  for (const m of c.matchAll(/\b(?:tr|t)\(\s*['"]([\w.-]+)['"]/g)) used.add(m[1]);
  for (const m of c.matchAll(/data-i18n(?:-\w+)?=["']([\w.-]+)["']/g)) used.add(m[1]);
}
const missing = [...used].filter((k) => !base.has(k)).sort();
missing.length ? fail('Clés utilisées mais absentes du dictionnaire', missing) : ok(`Clés utilisées toutes définies (${used.size} appels distincts)`);

// Informatif : clés définies jamais appelées. N'échoue pas — une clé peut être
// construite dynamiquement (err.${code}) — mais signale les oublis de nettoyage.
const unusedKeys = [...base].filter((k) => !used.has(k)).sort();
if (unusedKeys.length) console.log(`\nℹ️  ${unusedKeys.length} clés définies mais jamais appelées littéralement (peut être normal si construites dynamiquement)`);

/* ---------- 2 bis. Entités HTML dans des valeurs rendues en textContent ----------
   applyStaticI18n écrit du `textContent` pour data-i18n : une entité HTML y serait
   affichée LITTÉRALEMENT (« AI&nbsp;DEV » au lieu de « AI DEV »). Seul data-i18n-html,
   qui passe par innerHTML, peut en contenir. Ce contrôle est né d'un vrai bug. */
const htmlKeys = new Set();
for (const p of SOURCES) {
  for (const m of read(p).matchAll(/data-i18n-html=["']([\w.-]+)["']/g)) htmlKeys.add(m[1]);
}
const entities = [];
for (const l of langs) {
  for (const [k, v] of Object.entries(DICT[l])) {
    if (htmlKeys.has(k)) continue;                       // légitime en innerHTML
    const s = typeof v === 'object' ? `${v.one} ${v.other}` : String(v);
    if (/&[a-zA-Z]+;|&#\d+;/.test(s)) entities.push(`${l} :: ${k} → ${s.slice(0, 60)}`);
  }
}
entities.length
  ? fail('Entités HTML dans des valeurs rendues en texte (seraient affichées littéralement)', entities)
  : ok('Aucune entité HTML piégée dans une valeur texte');

/* ---------- 3. Chaînes françaises restées en dur ---------- */
// Heuristique : une littérale contenant une lettre accentuée hors commentaire.
// Les exemptions sont NOMMÉES : chacune doit se justifier, sinon on masque des bugs.
const EXEMPT = [
  /^public\/i18n(-runtime)?\.js$/,   // le dictionnaire lui-même, évidemment…
  /^public\/i18n\/.*\.js$/,          // …découpé par famille, et son assemblage
  /^public\/runtime\/i18n-runtime\.js$/,
  // --- Dictionnaires bilingues : un i18n.js de plus, fr et en côte à côte, pas du français en dur.
  /^src\/agent\/defaults\.js$/,      // textes des agents livrés (DEFAULTS.fr / DEFAULTS.en) : des PROMPTS, la langue
  //                                    choisie décide lequel des deux jeux est semé
  /^src\/core\/prompts\.js$/,        // prompts livrés (review, contrôle, explication…), fr et en
  // --- Code qui tourne sans le réglage de langue.
  /^src\/db\/schema\//,              // schéma SQL (commentaires `--`), semis et migrations : s'exécutent pendant que
  //                                    la table `config` — donc la langue — est en train d'être créée
  /^src\/agent\/git-garde\.js$/,     // enveloppe de git lancée par l'agent, hors du serveur : ni base ni dictionnaire
  /^src\/plugins\/(worker|garde-require)\.js$/,   // fil du plugin tiers : erreurs pour qui ÉCRIT le plugin
  // --- Sondes techniques : un texte figé envoyé à l'agent, dont seule la réponse (un marqueur) est lue.
  /^src\/agent\/(aisession|preuve-copilot|sandboxtest)\.js$/,
  // --- Documentation tenue dans le code, jamais affichée.
  /^src\/data\/store-registry\.js$/, // champ `note` de chaque famille : pourquoi elle est partagée ou locale
  /^src\/data\/categories\.js$/,     // `contenu` / `retention` du catalogue : repris à la main dans docs/admin
  // --- Jeu de données de la démo : du CONTENU (titres de MR, tickets, rapports), BILINGUE sur place —
  //     `L('français', 'English')` de `src/demo/langue.js`, les deux versions côte à côte comme dans un
  //     dictionnaire. Le semis (`scripts/demo-seed.js`) suit la même convention.
  /^src\/demo\//,
  /^src\/jobs\/pipeline\/demo\.js$/,
  /^plugins\/[^/]+\/test\//,
  /^plugins\/[^/]+\/ui\/i18n\.js$/,   // le dictionnaire d'un plugin : fr et en côte à côte, comme celui du cœur
];
/* Exemptions À LA LIGNE : le fichier est traduit, cette ligne-là ne peut pas l'être. Chacune dit pourquoi. */
const EXEMPT_LIGNES = [
  // Reconnaissance de textes DANS LES DEUX LANGUES (ce que l'agent, Jira ou un journal ont écrit).
  [/^src\/agent\/knowledge\.js$/, /\/\^##\\s\+\(/],
  [/^src\/agent\/knowledge-skill\.js$/, /const RE_NOTES = /],
  [/^src\/session\/taskrunner\.js$/, /positionné dans\|checked out in/],
  [/^src\/review\/securite\.js$/, /const PREFIXES = /],
  [/^src\/integrations\/jira\.js$/, /const NOMS_TEAM = /],
  [/^public\/js\/transverse\/jobs\/journal\.js$/, /ERREUR\|ERROR/],
  // Marqueurs ÉCRITS (base, rapport, journal d'audit) puis relus tels quels : les traduire casserait la relecture.
  [/^src\/core\/sortie\.js$/, /const INDETERMINE = /],
  [/^src\/git\/resolution\.js$/, /const HORS_DEPOT = /],
  [/^src\/review\/note\.js$/, /mergerie annexe neutralisée/],
  // Refus de démarrage dits dans les deux langues à la fois : la politique tombe avant tout réglage.
  [/^src\/server\.js$/, /✗ your organization's policy/],
];
const exempteLigne = (p, line) => EXEMPT_LIGNES.some(([f, l]) => f.test(p) && l.test(line));
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  .replace(/<!--[\s\S]*?-->/g, '');
const ACCENT = /[àâäçéèêëîïôöùûüÀÂÄÇÉÈÊËÎÏÔÖÙÛÜœ]/;
const hard = [];
for (const p of SOURCES) {
  if (EXEMPT.some((re) => re.test(p))) continue;
  const c = stripComments(read(p));
  const lines = c.split('\n');
  lines.forEach((line, i) => {
    if (!ACCENT.test(line)) return;
    // Une ligne PORTEUSE d'un data-i18n garde légitimement son texte français :
    // c'est le contenu affiché avant que le JS ne traduise (pas de flash de clés).
    if (/data-i18n/.test(line)) return;
    if (exempteLigne(p, line)) return;
    // Idem pour un appel tr()/t() : le français restant hors de l'appel est du code.
    if (/\b(?:tr|t)\(/.test(line) && !ACCENT.test(line.replace(/\b(?:tr|t)\('[^']*'[^)]*\)/g, ''))) return;
    hard.push(`${p}:${i + 1}  ${line.trim().slice(0, 100)}`);
  });
}
/* BLOQUANT. La migration est finie : une ligne nouvelle est un libellé qu'un écran anglais affichera en français.
   Elle va au dictionnaire (`public/i18n/<famille>.js`), ou dans une exemption ci-dessus, avec sa raison. */
hard.length ? fail('Chaînes françaises en dur (hors dictionnaire)', hard) : ok('Aucune chaîne française en dur');

console.log('');
if (failures) { console.log(`${failures} contrôle(s) en échec.`); process.exit(1); }
console.log('Contrôles i18n : OK');
