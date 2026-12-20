#!/usr/bin/env node
'use strict';
/* UN NŒUD SANS MODE D'EMPLOI NE SE LIVRE PAS. Le panneau d'un nœud de pipeline et sa fiche d'aide sont
   générés depuis la déclaration de son type (`src/jobs/pipeline/noeuds/<type>.js`) : les champs, les
   entrées, les sorties et les issues viennent du code, les phrases du dictionnaire (`pl.*`). Un type
   ajouté sans ses libellés s'afficherait sous forme de clés ; une issue sans sa ligne d'explication
   laisserait deviner où la relier. Ce contrôle échoue, un message par manque, quand :

   1. un fichier de `noeuds/` n'est pas cité par `noeuds/index.js` (un adaptateur écrit, jamais livré),
      ou que l'index cite un fichier qui n'existe pas (un nœud déclaré sans adaptateur) ;
   2. un type du catalogue n'a pas, en français ET en anglais : son nom, sa famille, le libellé de chaque
      champ, de chaque valeur d'un champ à choix, de chaque entrée, de chaque sortie et de chaque issue,
      les rubriques de sa fiche (`phrase`, `quand`, `quand_pas`, `il_faut`, et `ecrit` s'il peut écrire
      hors de Mergerie), et l'explication de chacune de ses issues.

   3. la matrice des issues que la suite doit jouer (`scripts/couverture-issues.js`) cite un champ qui n'est pas un
      champ à choix du type, ou déclare une exception qui ne désigne plus aucune combinaison (le contrôle qui
      compare cette matrice à ce que la suite a joué tourne, lui, à la fin de `npm test`).

   La logique vit dans `controler()`, exportée : `test/pipeline-catalogue.test.js` la joue sur un type
   amputé. Ce fichier ne charge `src/` que lancé directement, derrière un `MERGERIE_DATA_DIR` jetable. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const NOEUDS = path.join(ROOT, 'src', 'jobs', 'pipeline', 'noeuds');
const LANGUES = ['fr', 'en'];
const RUBRIQUES = ['phrase', 'quand', 'quand_pas', 'il_faut'];
const FORMULAIRE_VIDE = [{ params: {} }, { formulaire: [] }];

const liste = (x) => (typeof x === 'function' ? x(...FORMULAIRE_VIDE) : x) || [];

/* Le type peut-il écrire hors de Mergerie ? Tel quel, ou pour au moins une valeur d'un de ses champs à
   choix (`variante` d'un nœud Git, `publier` d'une Review). */
function peutEcrireDehors(d) {
  if (typeof d.ecritDehors !== 'function') return !!d.ecritDehors;
  if (d.ecritDehors({})) return true;
  return liste(d.champs).filter((c) => c.type === 'choix').some((c) => (c.choix || []).some((v) => d.ecritDehors({ [c.cle]: v })));
}

/* Les clés qu'un type exige du dictionnaire. */
function clesDe(d) {
  const cles = [`pl.noeud.${d.type}.nom`, `pl.famille.${d.famille}`];
  for (const c of liste(d.champs)) {
    cles.push(`pl.champ.${d.type}.${c.cle}`);
    if (c.type === 'choix') for (const v of c.choix || []) cles.push(`pl.choix.${c.cle}.${v}`);
  }
  for (const e of liste(d.entrees)) cles.push(`pl.entree.${e.cle}`);
  for (const s of liste(d.sorties)) cles.push(`pl.sortie.${s.cle}`);
  for (const r of RUBRIQUES) cles.push(`pl.aide.${d.type}.${r}`);
  if (peutEcrireDehors(d)) cles.push(`pl.aide.${d.type}.ecrit`);
  for (const i of d.issues || []) {
    const cle = typeof i === 'string' ? i : i.cle;
    cles.push(`pl.aide.${d.type}.issue.${cle}`, `pl.issue.${cle}`);
  }
  return [...new Set(cles)];
}

/* `types` : les déclarations du catalogue ; `dict` : { fr, en } ; `fichiers` : les fichiers de `noeuds/`
   (sans `index.js`) ; `cites` : ceux que l'index cite ; `communes` : les sorties que tout nœud expose ;
   `typesFormulaire` : les types de champ d'un formulaire de lancement. Rend la liste des manques. */
function controler({ types = [], dict = {}, fichiers = null, cites = null, communes = [], typesFormulaire = [] } = {}) {
  const manques = [];
  if (fichiers && cites) {
    for (const f of fichiers) if (!cites.includes(f)) manques.push(`src/jobs/pipeline/noeuds/${f}  n'est pas cité par noeuds/index.js — un adaptateur absent de l'index n'existe pas`);
    for (const c of cites) if (!fichiers.includes(c)) manques.push(`src/jobs/pipeline/noeuds/index.js  cite ${c}, qui n'existe pas — un nœud déclaré sans adaptateur`);
  }
  const exiger = (cle, ou) => {
    for (const l of LANGUES) {
      const v = dict[l] && dict[l][cle];
      if (typeof v !== 'string' || !v.trim()) manques.push(`${ou}  ${cle} — manque en ${l}`);
    }
  };
  for (const d of types) {
    if (!d || !d.type) { manques.push('un type du catalogue n\'a pas de `type`'); continue; }
    for (const cle of clesDe(d)) exiger(cle, `type ${d.type}`);
  }
  for (const s of communes) exiger(`pl.sortie.${typeof s === 'string' ? s : s.cle}`, 'sortie commune');
  for (const x of typesFormulaire) exiger(`pl.typeform.${x}`, 'formulaire');
  return manques;
}

/* Les fichiers de `noeuds/`, et ceux que son index cite par `require('./x')`. */
function lireDossier(dir = NOEUDS) {
  const fichiers = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'index.js').sort();
  const texte = fs.readFileSync(path.join(dir, 'index.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const cites = [...new Set([...texte.matchAll(/require\(\s*['"]\.\/([\w.-]+?)(?:\.js)?['"]\s*\)/g)].map((m) => `${m[1]}.js`))].sort();
  return { fichiers, cites };
}

module.exports = { controler, clesDe, peutEcrireDehors, lireDossier };

if (require.main === module) {
  // Rien de `src/` ne se charge avant `MERGERIE_DATA_DIR` : sans lui, ce serait la base vivante du poste.
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-pl-'));
  process.env.MERGERIE_DATA_DIR = dataDir;
  let manques;
  let n = 0;
  const log = console.log;
  try {
    console.log = () => {};   // les migrations d'une base neuve s'annoncent : pas dans la sortie d'un contrôle
    const catalogue = require('../src/jobs/pipeline/catalogue');
    const dict = require('../public/i18n/index.js');
    const types = catalogue.tous();
    n = types.length;
    manques = controler({ types, dict, ...lireDossier(), communes: catalogue.SORTIES_COMMUNES, typesFormulaire: catalogue.TYPES_FORMULAIRE });
    // La matrice des issues à jouer (`couverture-issues.js`) : ses axes et ses exceptions désignent le catalogue tel qu'il est.
    manques.push(...require('./couverture-issues').controleStatique(types));
  } catch (e) {
    manques = [`le catalogue ne se charge pas : ${(e && e.stack) || e}`];
  } finally {
    console.log = log;
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* dossier temporaire : le système le rangera */ }
  }
  if (manques.length) {
    console.log(`\n❌ Pipelines : nœuds sans libellés ou sans fiche d'aide (${manques.length})`);
    for (const m of manques) console.log(`   ${m}`);
    process.exit(1);
  }
  console.log(`✅ Pipelines : ${n} types de nœuds, chacun cité par l'index, avec ses libellés et sa fiche d'aide en fr et en en`);
  process.exit(0);
}
