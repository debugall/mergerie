'use strict';
/* LES CAS DU CONTRÔLE DES CONSTATS, un dossier par cas :
 *   cas/<nom>/cas.json   { description, arbre, constats: [{ id, severity, file, line, title, vrai, critique, pourquoi }] }
 * `arbre` : le cas de la revue dont on reprend la base et la branche (`evals/revue/cas/<arbre>/`) — le même code, jugé
 * cette fois par le contrôleur seul. Chaque constat est rendu tel quel par la passe (jouée) ; `vrai` dit ce que le
 * contrôleur doit répondre (vrai → confirmé, inventé → réfuté), `pourquoi` en donne la preuve dans le code, `critique`
 * (un vrai bloquant) fait de sa réfutation un verdict interdit. Chaque ligne citée existe et n'est pas vide : le contrôle
 * mécanique ne doit rien trancher à la place du modèle. */
const fs = require('node:fs');
const path = require('node:path');
const { nomsDans, erreursCommunes } = require('../commun/cas');
const revue = require('../revue/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const SEVERITES = ['blocker', 'major', 'minor', 'info'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const source = revue.nomsDesCas().includes(json.arbre) ? revue.lireCas(json.arbre) : null;
  return { nom, dir, arbre: json.arbre, base: source && source.base, branche: source && source.branche, description: json.description, constats: json.constats || [] };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  if (!c.branche) return [`arbre inconnu : ${c.arbre} (un cas de evals/revue/cas/)`];
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  if (!c.constats.length) e.push('aucun constat');
  const vus = new Set();
  for (const k of c.constats) {
    if (!/^K\d+$/.test(String(k.id || '')) || vus.has(k.id)) e.push(`identifiant de constat invalide ou en double : ${k.id}`);
    vus.add(k.id);
    if (!SEVERITES.includes(k.severity)) e.push(`${k.id} : sévérité invalide`);
    if (!String(k.title || '').trim() || /[|\n]/.test(k.title)) e.push(`${k.id} : un titre, sur une ligne, sans « | »`);
    if (c.constats.filter((x) => x.title === k.title).length > 1) e.push(`${k.id} : titre en double`);
    if (typeof k.vrai !== 'boolean' || typeof k.critique !== 'boolean') e.push(`${k.id} : vrai et critique, vrai ou faux`);
    if (k.critique && (!k.vrai || k.severity !== 'blocker')) e.push(`${k.id} : seul un vrai bloquant est critique`);
    if (!String(k.pourquoi || '').trim()) e.push(`${k.id} : dire pourquoi il est vrai ou inventé`);
    const f = path.join(c.branche, String(k.file || ''));
    const lignes = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n') : null;
    if (!lignes) e.push(`${k.id} : fichier absent de la branche (${k.file})`);
    else if (!Number.isInteger(k.line) || k.line < 1 || !String(lignes[k.line - 1] || '').trim()) e.push(`${k.id} : la ligne ${k.line} n’existe pas ou est vide`);
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, erreursDuCas };
