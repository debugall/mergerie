'use strict';
/* L'ÉTAT DE CONFORMITÉ DU POSTE (secu_action_plan.md, P6) : ce que la RSSI veut savoir à distance — quelle
 * politique ce poste applique, avec quel agent, quel coffre, quelle exposition, et si son audit part bien.
 * `GET /api/conformite` le rend ; l'événement `conformite.etat` le pousse dans l'audit au démarrage, toutes les
 * heures et à chaque changement. Que des états et des versions : aucune valeur secrète. */
const crypto = require('node:crypto');
const politique = require('../core/politique');
const events = require('../core/events');
const coffre = require('../data/coffre');
const audit = require('../data/audit');
const envoi = require('../data/audit-envoi');
const copilot = require('./copilot');
const agentpolicy = require('./policy');
const conformite = require('./conformite');

const HEURE_MS = 60 * 60 * 1000;
let expose = false;
let minuterie = null;
let derniere = null;

const version = (() => { try { return require('../../package.json').version; } catch { return '?'; } })();

/** L'état, calculé. `conforme` : politique appliquée, aucun agent bloqué, coffre exigé tenu, audit à l'heure. */
function etat() {
  const p = politique.etat();
  const bin = copilot.binActuel();
  const backend = agentpolicy.backendDe(bin);
  const info = conformite.infoBinaire(bin);
  const blocage = copilot.blocageAgent();
  const c = coffre.etat();
  const coffreExige = politique.parametre('secrets', 'coffre_obligatoire') === true;
  const a = envoi.retard();
  let plugins = [];
  try { plugins = require('../plugins/chargeur').liste().filter((x) => x.active).map((x) => `${x.name}@${x.version}`); } catch { /* pas chargés */ }
  const ecarts = [];
  if (p.etat !== 'appliquee' && p.etat !== 'absente') ecarts.push(`politique-${p.etat}`);
  if (blocage) ecarts.push(`agent-${blocage.motif}`);
  if (coffreExige && !c.actif) ecarts.push('coffre-absent');
  if (expose && politique.parametre('reseau', 'exposition') === false) ecarts.push('exposition');
  if (a.en_retard) ecarts.push('audit-en-retard');
  if (audit.lecteur()) ecarts.push('audit-non-ecrit');
  return {
    mergerie: version,
    politique: { etat: p.etat, version: p.version, organisation: p.organisation, expire_le: p.expire_le, signee: p.etat === 'appliquee' },
    mode: p.etat === 'appliquee' ? 'gere' : p.etat === 'restreint' ? 'restreint' : 'libre',
    agent: { backend, autorises: politique.parametre('agents', 'backends_autorises') || null, version: info ? info.version : null, empreinte: info ? info.empreinte : null, bloque: blocage ? blocage.motif : null },
    plugins,
    coffre: { actif: c.actif, verrouille: c.verrouille, totp: c.totp, exige: coffreExige },
    exposition: expose,
    audit: { actif: audit.actif(), destination: a.destination, retard: a.retard, en_retard: a.en_retard, erreur: a.erreur, derniere_expedition: a.derniere_expedition },
    conforme: p.etat === 'appliquee' && !ecarts.length,
    ecarts,
  };
}

/* L'empreinte de ce qui compte (pas de l'heure ni du retard exact) : un changement réel déclenche l'événement. */
const signature = (e) => crypto.createHash('sha256').update(JSON.stringify({ ...e, audit: { ...e.audit, retard: undefined, derniere_expedition: undefined, erreur: undefined } })).digest('hex');

/** Émet `conformite.etat` si `force` ou si l'état a changé depuis la dernière émission. */
function annoncer(force = false) {
  if (!audit.actif()) return null;
  let e;
  try { e = etat(); } catch { return null; }
  const s = signature(e);
  if (!force && s === derniere) return null;
  derniere = s;
  events.emit('conformite.etat', e).catch(() => {});
  return e;
}

/** Au démarrage : l'exposition réseau (connue du serveur seul), l'état émis, puis toutes les heures. */
let abonne = false;
function demarrer({ expose: x = false } = {}) {
  expose = !!x;
  /* « À chaque changement » : un coffre ouvert, un réglage modifié peuvent changer l'état. Rien n'est attendu. */
  if (!abonne) {
    abonne = true;
    for (const nom of ['config.modification', 'coffre.deverrouillage']) events.on(nom, () => { setImmediate(() => annoncer()); }, { proprietaire: 'audit' });
  }
  annoncer(true);
  if (minuterie) clearInterval(minuterie);
  minuterie = setInterval(() => annoncer(true), HEURE_MS);
  if (minuterie.unref) minuterie.unref();
}
function arreter() { if (minuterie) { clearInterval(minuterie); minuterie = null; } }

module.exports = { etat, annoncer, demarrer, arreter };
