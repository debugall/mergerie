'use strict';
/* LES CAS DU RELEVÉ DES CRITÈRES, un dossier par cas :
 *   cas/<nom>/demande.md   le ticket, tel que le relevé le reçoit
 *   cas/<nom>/cas.json     { description, criteres: [{ id, groupes, quoi }] }
 *   cas/<nom>/base/, branche/   facultatifs : `commun/base/` et `commun/branche/` sinon
 * Chaque critère attendu est un critère EXPLICITE de la demande. Il est trouvé quand UN critère relevé (énoncé et
 * origine, sans accents ni majuscules) contient chacun de ses `groupes` — un groupe : des variantes, l'une suffit.
 * `quoi` l'écrit en clair, et doit lui-même satisfaire ses groupes (le témoin « idéal » le rend tel quel). Un cas sans
 * critère est une demande TROP MINCE : le relevé doit poser ses questions, ou ne rendre que des hypothèses. */
const fs = require('node:fs');
const path = require('node:path');
const { nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const COMMUN = path.join(RACINE, 'commun');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

/** Le texte comparé : minuscules, sans accents, espaces insécables et multiples ramenés à une espace. */
const net = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s\u00a0\u202f]+/g, ' ');
const satisfait = (texte, groupes) => groupes.every((g) => g.some((v) => net(texte).includes(net(v))));

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const propre = (d) => (fs.existsSync(path.join(dir, d)) ? path.join(dir, d) : path.join(COMMUN, d));
  return {
    nom, dir, base: propre('base'), branche: propre('branche'), description: json.description, criteres: json.criteres || [],
    demande: fs.readFileSync(path.join(dir, 'demande.md'), 'utf8').trim(),
  };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  if (!c.demande) e.push('demande.md vide');
  const vus = new Set();
  for (const k of c.criteres) {
    if (!/^K\d+$/.test(String(k.id || '')) || vus.has(k.id)) e.push(`identifiant de critère invalide ou en double : ${k.id}`);
    vus.add(k.id);
    if (!Array.isArray(k.groupes) || !k.groupes.length || k.groupes.some((g) => !Array.isArray(g) || !g.length || g.some((v) => !String(v).trim()))) e.push(`${k.id} : des groupes de variantes non vides`);
    else {
      if (!satisfait(k.quoi, k.groupes)) e.push(`${k.id} : « quoi » ne satisfait pas ses propres groupes`);
      // Un critère explicite : chaque groupe a une variante dans la demande (sinon il ne vient pas d'elle).
      const manque = k.groupes.filter((g) => !g.some((v) => net(c.demande).includes(net(v))));
      if (manque.length) e.push(`${k.id} : absent de la demande (${manque.map((g) => g[0]).join(', ')})`);
    }
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, erreursDuCas, net, satisfait };
