#!/usr/bin/env node
'use strict';
/* CHAQUE ISSUE DE CHAQUE NŒUD EST JOUÉE PAR LA SUITE — avec chacune de ses variantes. Une issue que
   personne n'a jamais vu sortir (une Review en `échec`, un Diagnostic qui conclut `base`) est un chemin
   du moteur, de l'écran et des flèches qui n'a jamais tourné : c'est là que les bugs attendaient.

   LA MATRICE vient du catalogue : pour chaque type, ses issues, croisées avec les valeurs de son champ
   principal (`AXES` : la variante d'un nœud Git, la publication d'une Review…). Un paramètre absent vaut
   le défaut du champ. Une combinaison qui ne peut pas sortir (une Vérification « base cassée » quand la
   base n'est pas jouée) est déclarée dans `EXCEPTIONS`, avec sa raison — jamais tolérée en silence.

   LA PREUVE est la trace de la suite (`test/helpers/trace-issues.js`, préchargé par `scripts/test.js`) :
   les issues que des passages ont réellement prises. Deux contrôles :
     - `npm test` (suite complète) échoue sur toute combinaison jamais empruntée ;
     - `npm run check` (`check-pipelines.js`, statique, sans suite) échoue sur un axe qui n'est pas un champ
       à choix du type, et sur une exception qui ne désigne aucune combinaison de la matrice (périmée).

   Usage : `node scripts/couverture-issues.js <trace.ndjson>` — la liste des manques, code 1 s'il y en a.
   Ne charge `src/` que lancé directement, derrière un `MERGERIE_DATA_DIR` jetable. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* Le champ à choix dont chaque valeur est un chemin à part (types absents : leurs issues seules). */
const AXES = {
  codage: 'mode',
  review: 'publier',
  verification: 'cotes',
  diagnostic: 'methode',
  agent: 'mode',
  git: 'variante',
  merge_request: 'variante',
  jira: 'variante',
  sortie: 'variante',
  pour_chaque: 'liste',
};

/* `type|issue|valeur` (valeur vide pour un type sans axe) → pourquoi la suite ne peut pas la jouer. */
const EXCEPTIONS = {
  'verification|base_cassee|branche': 'la base n’est pas jouée quand seuls les côtés « branche » sont demandés : rien ne peut la dire cassée',
  'sortie|echec|notifier': 'une notification s’ajoute à une file en mémoire (`core/notify.js`) : aucune écriture qui puisse échouer',
};

const cle = (type, issue, valeur) => `${type}|${issue}|${valeur == null ? '' : valeur}`;
const issuesDe = (d) => (d.issues || []).map((i) => (typeof i === 'string' ? i : i.cle));
const champs = (d) => (typeof d.champs === 'function' ? d.champs({ params: {} }, { formulaire: [] }) : d.champs) || [];
const axeDe = (d) => (AXES[d.type] ? champs(d).find((c) => c.cle === AXES[d.type]) : null);

/* Les combinaisons à jouer : `[{ cle, type, issue, valeur }]`. `types` : les déclarations du catalogue. */
function combinaisons(types) {
  const out = [];
  for (const d of types) {
    if (!d || !d.type || d.test || d.plugin) continue;
    const axe = axeDe(d);
    const valeurs = axe ? axe.choix || [] : [null];
    for (const issue of issuesDe(d)) for (const v of valeurs) out.push({ cle: cle(d.type, issue, v), type: d.type, issue, valeur: v });
  }
  return out;
}

/* La valeur d'axe d'un passage tracé : son paramètre, ou le défaut du champ. */
function valeurDe(d, params) {
  const axe = axeDe(d);
  if (!axe) return null;
  const v = (params || {})[axe.cle];
  return v === undefined || v === null || v === '' ? (axe.defaut === undefined ? null : axe.defaut) : v;
}

/* Les combinaisons empruntées, lues dans le texte de la trace. */
function vues(types, trace) {
  const parType = new Map(types.map((d) => [d.type, d]));
  const out = new Set();
  for (const ligne of String(trace || '').split('\n')) {
    if (!ligne.trim()) continue;
    let x;
    try { x = JSON.parse(ligne); } catch { continue; }
    const d = parType.get(x.type);
    if (d) out.add(cle(x.type, x.issue, valeurDe(d, x.params)));
  }
  return out;
}

/* Le contrôle de la suite : les combinaisons jamais empruntées, hors exceptions déclarées. */
function manques(types, vu) {
  return combinaisons(types).filter((c) => !vu.has(c.cle) && !EXCEPTIONS[c.cle]).map((c) => c.cle);
}

/* Le contrôle statique : un axe qui n'est pas un champ à choix du type, une exception qui ne désigne rien. */
function controleStatique(types) {
  const erreurs = [];
  const parType = new Map(types.map((d) => [d.type, d]));
  for (const [type, champ] of Object.entries(AXES)) {
    const d = parType.get(type);
    if (!d) { erreurs.push(`scripts/couverture-issues.js  AXES.${type} : aucun type « ${type} » au catalogue`); continue; }
    const c = axeDe(d);
    if (!c || c.type !== 'choix') erreurs.push(`scripts/couverture-issues.js  AXES.${type} = « ${champ} » : pas un champ à choix du type`);
  }
  const toutes = new Set(combinaisons(types).map((c) => c.cle));
  for (const [k, raison] of Object.entries(EXCEPTIONS)) {
    if (!toutes.has(k)) erreurs.push(`scripts/couverture-issues.js  exception « ${k} » : aucune combinaison de ce nom (périmée ?)`);
    if (!String(raison || '').trim()) erreurs.push(`scripts/couverture-issues.js  exception « ${k} » : sans raison`);
  }
  return erreurs;
}

/* Le catalogue, chargé derrière une base jetable : jamais `data/`. */
function catalogueJetable() {
  if (!process.env.MERGERIE_DATA_DIR) process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-couv-'));
  const log = console.log;
  console.log = () => {};   // les migrations d'une base neuve s'annoncent : pas dans la sortie d'un contrôle
  // eslint-disable-next-line global-require
  try { return require('../src/jobs/pipeline').catalogue.tous(); } finally { console.log = log; }
}

module.exports = { AXES, EXCEPTIONS, combinaisons, vues, manques, controleStatique, catalogueJetable };

if (require.main === module) {
  const fichier = process.argv[2];
  if (!fichier) { console.error('usage : node scripts/couverture-issues.js <trace.ndjson>'); process.exit(2); }
  const types = catalogueJetable();
  const trace = fs.existsSync(fichier) ? fs.readFileSync(fichier, 'utf8') : '';
  const vu = vues(types, trace);
  const tout = combinaisons(types);
  const m = manques(types, vu);
  const n = tout.length - Object.keys(EXCEPTIONS).length;
  if (m.length) {
    console.error(`\n✗ couverture des issues de nœuds : ${n - m.length}/${n} combinaisons empruntées par la suite. Jamais jouées :`);
    for (const k of m) console.error(`  - ${k.replace(/\|$/, '').replace(/\|/g, ' · ')}`);
    console.error('  Écris le test qui la joue, ou déclare-la impossible dans EXCEPTIONS (scripts/couverture-issues.js), avec sa raison.');
    process.exit(1);
  }
  console.log(`✓ couverture des issues de nœuds : ${n}/${n} combinaisons empruntées (${Object.keys(EXCEPTIONS).length} exception(s) déclarée(s))`);
}
