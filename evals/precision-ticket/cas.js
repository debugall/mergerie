'use strict';
/* LES CAS DE LA PRÉCISION TECHNIQUE D'UN TICKET, un dossier par cas :
 *   cas/<nom>/cas.json   { description, ticket: { key, summary, description }, faits: [{ id, motif, exemple }] }
 * Le dépôt est celui de `commun/depot/`, le même pour tous. Le ticket, tel qu'un PO l'écrit, se trompe ou ignore le
 * code : une fonctionnalité demandée qui existe déjà, une valeur « de configuration » écrite en dur, une devise qui
 * n'existe nulle part. Chaque fait est ce qu'une spec fondée sur le CODE doit dire — et que le ticket ne dit pas. */
const fs = require('node:fs');
const path = require('node:path');
const { nomsDans, erreursCommunes } = require('../commun/cas');
const { erreursMotif, motif } = require('../commun/faits');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const DEPOT = path.join(RACINE, 'commun', 'depot');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return { nom, dir, depot: DEPOT, description: j.description, ticket: j.ticket || {}, faits: j.faits || [] };
}

const texteDuTicket = (c) => `${c.ticket.summary || ''}\n${c.ticket.description || ''}`;

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'du dépôt': c.depot }, estSensible });
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(c.ticket.key || '')) e.push('ticket.key : une clé Jira');
  if (!String(c.ticket.summary || '').trim() || !String(c.ticket.description || '').trim()) e.push('ticket : titre et description');
  if (!c.faits.length) e.push('aucun fait');
  const ids = new Set();
  for (const f of c.faits) {
    if (!f.id || ids.has(f.id)) e.push(`fait sans id ou en double : ${f.id}`);
    ids.add(f.id);
    e.push(...erreursMotif(`fait ${f.id}`, f));
    try { if (motif(f.motif).test(texteDuTicket(c))) e.push(`fait ${f.id} : le ticket le dit déjà, il ne prouve rien`); } catch { /* signalé plus haut */ }
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, DEPOT, nomsDesCas, lireCas, erreursDuCas, texteDuTicket };
