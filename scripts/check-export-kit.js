#!/usr/bin/env node
'use strict';
/* LE KIT DE L'EXPORT EN CODE SE SUFFIT (export-pipeline.md § 7.4). `export-kit/` est copié tel quel dans un
   livrable qui tourne sans Mergerie ni dépendance : ce contrôle refuse ce qui y casserait, ou y trahirait sa
   provenance.
   — chaque fichier `.js` commence par 'use strict' et n'importe que `node:*` ou un fichier du kit qui existe ;
     au-delà de 600 lignes de code il avertit, de 1 200 il échoue ;
   — les textes fr et en ont les mêmes clés, et chaque `t('clé')` écrit en dur dans le kit en est une ;
   — les consignes, les gabarits de `.env` (leurs blocs `#@bloc`) et de README (leurs `{{…}}`) vont par paire fr/en ;
   — aucun fichier ne nomme l'outil d'où il vient ni une licence (le livrable appartient à qui l'exporte) ;
   — chaque type d'étape exportable a son `test/scenarios/<type>.js`, qui déclare un cas pour CHAQUE issue du
     catalogue (un cas qui la provoque, ou `impossible` avec sa raison), chaque cas hors de l'issue par défaut
     provoquant quelque chose (l'agent, la forge, Jira, le vérificateur, la réponse) ; et chaque étape du kit a son
     fichier. Le catalogue se lit derrière un MERGERIE_DATA_DIR jetable. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const KIT = path.join(ROOT, 'export-kit');
const TYPES = {
  codage: 'coder', review: 'relire', merge_request: 'merge-request', jira: 'jira', sortie: 'notifier',
  verification: 'verifier', diagnostic: 'diagnostic', tests: 'tests', approbation: 'approbation',
};
/* Les issues de chaque type, dans l'ordre du catalogue (la première est celle par défaut). */
function issuesDuCatalogue() {
  const avant = process.env.MERGERIE_DATA_DIR;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-kit-'));
  process.env.MERGERIE_DATA_DIR = dataDir;
  const log = console.log;
  try {
    console.log = () => {};   // les migrations d'une base neuve s'annoncent : pas dans la sortie d'un contrôle
    const catalogue = require('../src/jobs/pipeline/catalogue'); // eslint-disable-line global-require
    return Object.fromEntries(Object.keys(TYPES).map((type) => [type, (catalogue.issuesDe(type) || []).map((i) => i.cle)]));
  } finally {
    console.log = log;
    if (avant === undefined) delete process.env.MERGERIE_DATA_DIR; else process.env.MERGERIE_DATA_DIR = avant;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
const INTERDITS = [/mergerie/i, /licen[cs]e/i, /\bAGPL\b/];
const soucis = [];
const rel = (f) => path.relative(ROOT, f);

function tous(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tous(p)); else out.push(p);
  }
  return out;
}
const fichiers = tous(KIT);
const js = fichiers.filter((f) => f.endsWith('.js'));

// 1. 'use strict', et des require qui restent dans le kit.
for (const f of js) {
  const texte = fs.readFileSync(f, 'utf8');
  if (!/^(#![^\n]*\n)?'use strict';/.test(texte)) soucis.push(`${rel(f)}  ne commence pas par 'use strict'`);
  texte.split('\n').forEach((l, i) => {
    for (const m of l.matchAll(/require\((['"])([^'"]+)\1\)/g)) {
      const cible = m[2];
      if (cible.startsWith('node:')) continue;
      if (!cible.startsWith('.')) { soucis.push(`${rel(f)}:${i + 1}  require('${cible}') — seuls node:* et les fichiers du kit`); continue; }
      const abs = path.resolve(path.dirname(f), cible);
      if (!abs.startsWith(`${KIT}${path.sep}`)) { soucis.push(`${rel(f)}:${i + 1}  require('${cible}') sort du kit`); continue; }
      // lib/textes.json et lib/forge.js → forge-<forge>.js sont écrits à l'export ; test/chemins.test.js aussi.
      const generes = [path.join(KIT, 'lib', 'textes.json'), path.join(KIT, 'test', 'chemins.test')];
      if (generes.some((g) => abs === g || abs === `${g}.js`)) continue;
      if (![abs, `${abs}.js`, `${abs}.json`, path.join(abs, 'index.js')].some((c) => fs.existsSync(c))) soucis.push(`${rel(f)}:${i + 1}  require('${cible}') — ne mène nulle part`);
    }
  });
}

// 1 bis. La taille : la règle de check-server.js, commentaires non comptés (600 avertit, 1 200 échoue, sans exception).
const avertis = [];
for (const f of js) {
  const n = fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l)).length;
  if (n > 1200) soucis.push(`${rel(f)}  ${n} lignes de code — à découper (seuil 1200)`);
  else if (n > 600) avertis.push(`${rel(f)}  ${n} lignes de code`);
}

// 2. Les textes.
const textes = (l) => JSON.parse(fs.readFileSync(path.join(KIT, 'textes', `${l}.json`), 'utf8'));
const fr = textes('fr');
const en = textes('en');
for (const k of Object.keys(fr)) if (!(k in en)) soucis.push(`export-kit/textes/en.json  clé absente : ${k}`);
for (const k of Object.keys(en)) if (!(k in fr)) soucis.push(`export-kit/textes/fr.json  clé absente : ${k}`);
for (const [l, d] of [['fr', fr], ['en', en]]) for (const [k, v] of Object.entries(d)) if (typeof v !== 'string' || !v.trim()) soucis.push(`export-kit/textes/${l}.json  ${k} vide`);
for (const f of js) {
  fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
    for (const m of l.matchAll(/\bt\('([a-z][\w.-]*)'/g)) if (!(m[1] in fr)) soucis.push(`${rel(f)}:${i + 1}  t('${m[1]}') — absente des textes`);
  });
}

// 3. Les paires fr/en.
const liste = (d) => (fs.existsSync(d) ? fs.readdirSync(d).sort() : []);
if (liste(path.join(KIT, 'regles', 'fr')).join() !== liste(path.join(KIT, 'regles', 'en')).join()) soucis.push('export-kit/regles  fr/ et en/ n\'ont pas les mêmes fichiers');
const blocs = (f) => (fs.readFileSync(f, 'utf8').match(/^#@bloc \S+/gm) || []).join();
if (blocs(path.join(KIT, 'gabarits', 'env.fr.txt')) !== blocs(path.join(KIT, 'gabarits', 'env.en.txt'))) soucis.push('export-kit/gabarits  env.fr.txt et env.en.txt n\'ont pas les mêmes blocs');
const trous = (f) => [...new Set(fs.readFileSync(f, 'utf8').match(/\{\{[A-Z_]+\}\}/g) || [])].sort().join();
if (trous(path.join(KIT, 'gabarits', 'README.fr.md')) !== trous(path.join(KIT, 'gabarits', 'README.en.md'))) soucis.push('export-kit/gabarits  README.fr.md et README.en.md n\'ont pas les mêmes {{…}}');

// 4. Rien ne dit d'où il vient.
for (const f of fichiers) {
  if (path.basename(f) === 'README.md' && path.dirname(f) === KIT) continue; // les notes du mainteneur, jamais copiées
  const texte = fs.readFileSync(f, 'utf8');
  for (const re of INTERDITS) if (re.test(texte)) soucis.push(`${rel(f)}  contient « ${texte.match(re)[0]} »`);
}

// 5. Une étape et un scénario par type exportable, un cas par issue du catalogue.
const ISSUES = issuesDuCatalogue();
for (const [type, etape] of Object.entries(TYPES)) {
  if (!fs.existsSync(path.join(KIT, 'etapes', `${etape}.js`))) soucis.push(`export-kit/etapes/${etape}.js  absent (type ${type})`);
  const sc = path.join(KIT, 'test', 'scenarios', `${type}.js`);
  if (!fs.existsSync(sc)) { soucis.push(`export-kit/test/scenarios/${type}.js  absent`); continue; }
  const s = require(sc); // eslint-disable-line global-require, import/no-dynamic-require
  if (s.type !== type) soucis.push(`${rel(sc)}  type « ${s.type} » au lieu de « ${type} »`);
  const issues = ISSUES[type] || [];
  if (!issues.length) soucis.push(`src/jobs/pipeline/catalogue.js  le type ${type} n'a pas d'issue`);
  for (const issue of issues) if (!(s.cas || []).some((c) => c.issue === issue)) soucis.push(`${rel(sc)}  aucun cas pour l'issue ${issue} (un cas « impossible » dit pourquoi)`);
  for (const c of s.cas || []) {
    if (!issues.includes(c.issue)) soucis.push(`${rel(sc)}  le cas « ${c.nom} » vise l'issue ${c.issue}, inconnue du catalogue`);
    if (c.issue !== issues[0] && !c.impossible && !c.agent && !c.forge && !c.jira && !c.verif && !c.reponse) soucis.push(`${rel(sc)}  le cas « ${c.nom} » ne provoque rien`);
  }
}

if (avertis.length) {
  console.log(`⚠️  Fichiers du kit au-delà de 600 lignes de code (${avertis.length})`);
  for (const a of avertis) console.log(`   ${a}`);
}
if (soucis.length) {
  console.log(`❌ Kit de l'export en code (${soucis.length})`);
  for (const s of soucis) console.log(`   ${s}`);
  console.log('\nContrôles du kit : ÉCHEC');
  process.exit(1);
}
console.log(`✅ Le kit se suffit : ${js.length} fichiers .js, ${Object.keys(fr).length} textes fr/en, ${Object.keys(TYPES).length} types d'étape avec leur scénario`);
console.log('\nContrôles du kit : OK');
