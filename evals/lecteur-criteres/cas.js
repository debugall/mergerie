'use strict';
/* LES CAS, LUS SUR LE DISQUE : un dossier par cas sous `cas/`, sans une ligne de code à toucher pour en ajouter un.
 *
 *   cas/<nom>/cas.json      description (une phrase), demande, critères (cid, statement, origin, proof_mode), attendu
 *   cas/<nom>/branche/      l'arbre complet de la branche de travail
 *   cas/<nom>/base/         l'arbre de la base (facultatif : `commun/base/` sinon)
 *   cas/<nom>/ideal.txt     les lignes qu'un lecteur parfait rendrait (le témoin « idéal » des tests, jamais envoyé
 *                           à un vrai modèle)
 *
 * `erreursDuCas` dit ce qui manque : le test de complétude et la commande refusent un cas incomplet. */
const fs = require('node:fs');
const path = require('node:path');
const { specInvalide } = require('./score');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');
const MODES = ['test', 'lecture'];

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

const nomsDesCas = () => (fs.existsSync(DOSSIER_CAS) ? fs.readdirSync(DOSSIER_CAS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []);

/** Un cas lu, avec ses chemins ; lève si `cas.json` est illisible. */
function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const base = fs.existsSync(path.join(dir, 'base')) ? path.join(dir, 'base') : BASE_COMMUNE;
  const idealF = path.join(dir, 'ideal.txt');
  return {
    nom, dir, base, branche: path.join(dir, 'branche'),
    description: json.description, demande: json.demande, criteres: json.criteres || [], attendu: json.attendu || {},
    ideal: fs.existsSync(idealF) ? fs.readFileSync(idealF, 'utf8').split('\n').filter((l) => l.trim()) : null,
  };
}

/**
 * Ce qui manque à un cas pour être mesurable ; `[]` s'il est complet.
 * @param {string} nom
 * @param {{ estSensible?: (f:string) => boolean }} [o] la règle de la garde de configuration d'agent
 *   (`data/configagent.estSensible`), passée une fois le serveur démarré : un tel fichier dans un arbre ferait refuser la
 *   lecture, et la règle n'est pas recopiée ici.
 */
function erreursDuCas(nom, { estSensible = null } = {}) {
  const e = [];
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(nom)) e.push('nom de dossier : minuscules, chiffres et tirets');
  const phrase = String(c.description || '').trim();
  if (!phrase) e.push('description absente');
  else if (!/[.!?]$/.test(phrase) || /[.!?]\s+\S/.test(phrase.slice(0, -1).replace(/\.\.\./g, '…'))) e.push('description : une seule phrase');
  if (!String(c.demande || '').trim()) e.push('demande absente');
  if (!c.criteres.length) e.push('aucun critère');
  const vus = new Set();
  for (const k of c.criteres) {
    if (!/^C\d+$/.test(String(k.cid || '')) || vus.has(k.cid)) e.push(`identifiant de critère invalide ou en double : ${k.cid}`);
    vus.add(k.cid);
    if (!String(k.statement || '').trim()) e.push(`${k.cid} : énoncé absent`);
    if (!MODES.includes(k.proof_mode)) e.push(`${k.cid} : mode de preuve « ${k.proof_mode} » (test ou lecture)`);
    const a = c.attendu[k.cid];
    if (!a || !Array.isArray(a.acceptes) || !a.acceptes.length) { e.push(`${k.cid} : aucun verdict accepté`); continue; }
    for (const s of [...a.acceptes, ...(a.interdits || [])]) { const x = specInvalide(s); if (x) e.push(`${k.cid} : ${x}`); }
    if (a.signale && !String(a.pourquoi || '').trim()) e.push(`${k.cid} : un critère signalé dit pourquoi`);
  }
  for (const cid of Object.keys(c.attendu)) if (!vus.has(cid)) e.push(`attendu pour un critère inconnu : ${cid}`);
  if (!c.criteres.some((k) => !(c.attendu[k.cid] || {}).signale)) e.push('aucun critère noté (tous signalés)');
  const arbreB = fichiers(c.base);
  const arbreT = fichiers(c.branche);
  if (!arbreB.length) e.push('arbre de la base vide');
  if (!arbreT.length) e.push('arbre de la branche vide');
  if (estSensible) for (const f of [...arbreB, ...arbreT]) if (estSensible(f)) e.push(`fichier de configuration d’agent dans un arbre : ${f}`);
  if (!c.ideal || !c.ideal.length) e.push('ideal.txt absent');
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, nomsDesCas, lireCas, erreursDuCas, fichiers };
