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
let port = null;

/* L'INVENTAIRE RÉSEAU (P7) : les destinations sortantes CONFIGURÉES, avec leur hôte et s'il est dans la liste de la
   politique — ce qui tomberait sous `reseau.connexions: "refuser"`, vu avant de couper — et les hôtes effectivement
   contactés depuis le démarrage (`core/sortie.js`). Aucune valeur secrète : des hôtes. */
function inventaireReseau(portVu = null) {
  const sortie = require('../core/sortie');
  let cfg = {};
  try { cfg = require('../data/config').configBrute(); } catch { /* base pas prête */ }
  const dest = [];
  const ajouter = (quoi, url) => { const hote = sortie.hoteDe(url); if (hote) dest.push({ quoi, hote, autorise: sortie.permis(hote) }); };
  for (const [quoi, champ] of [['gitlab', 'gitlab_url'], ['github', 'github_url'], ['jira', 'jira_url'], ['confluence', 'confluence_url'], ['partage', 'data_repo_url']]) {
    if (cfg[champ]) ajouter(quoi, cfg[champ]);
  }
  const siem = politique.parametre('audit', 'destination');
  if (siem && siem !== 'syslog') ajouter('siem', siem);
  if (Number(cfg.registry_enabled)) {
    try { for (const u of Object.values(require('../core/registres').urlsDepuis(cfg.registry_urls))) ajouter('registre', u); } catch { /* réglage illisible */ }
  }
  try {
    for (const r of require('../db').prepare('SELECT project, url FROM repo WHERE enabled = 1').all()) ajouter(`depot:${r.project}`, r.url);
  } catch { /* base pas prête */ }
  const s = sortie.etat();
  const horsListe = [...new Set([...dest.filter((d) => !d.autorise).map((d) => d.hote), ...s.hors_liste.map((h) => h.hote)])].sort();
  return {
    port: port || portVu,
    liste: sortie.liste() ? [...sortie.liste()].sort() : null,
    connexions: politique.parametre('reseau', 'connexions') || 'signaler',
    destinations: dest,
    contactes: s.contactes.map((c) => c.hote).sort(),
    hors_liste: horsListe,
  };
}
let minuterie = null;
let derniere = null;

const version = (() => { try { return require('../../package.json').version; } catch { return '?'; } })();

/** L'état, calculé. `conforme` : politique appliquée, aucun agent bloqué, coffre exigé tenu, audit à l'heure. */
/** @param {{ port?: number|null }} [o] le port vu par la requête, quand l'audit n'a pas démarré l'état */
function etat({ port: portVu = null } = {}) {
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
  // P8 : un coffre exigé resté verrouillé (après un redémarrage) : le fond attend — la RSSI le voit.
  if (coffreExige && c.actif && c.verrouille) ecarts.push('coffre-verrouille');
  try { ecarts.push(...require('../data/jetons').ecarts()); } catch { /* base pas prête */ }
  if (expose && politique.parametre('reseau', 'exposition') === false) ecarts.push('exposition');
  if (a.en_retard) ecarts.push('audit-en-retard');
  // R7 : un audit obligatoire sans destination n'arrive nulle part — un écart, jamais un blocage.
  if (politique.appliquee() && politique.parametre('audit', 'obligatoire') === true && !politique.parametre('audit', 'destination')) ecarts.push('audit-sans-destination');
  if (audit.lecteur()) ecarts.push('audit-non-ecrit');
  const reseau = inventaireReseau(portVu);
  for (const h of reseau.hors_liste) ecarts.push(`hote-hors-liste:${h}`);
  // R3 : Docker permis à un vérificateur isolé est un écart déclaré — l'isolation tombe pour lui.
  if (politique.appliquee() && politique.parametre('verificateurs', 'isolation') === true) {
    const d = politique.parametre('verificateurs', 'docker');
    for (const n of d === true ? ['*'] : Array.isArray(d) ? d : []) ecarts.push(`docker-autorise:${n}`);
    // Revue n°2 : sans liste, la boucle locale entière est offerte au code d'un dépôt — un écart, pas une fermeture.
    if (!Array.isArray(politique.parametre('verificateurs', 'ports_locaux'))) ecarts.push('ports-locaux-absents');
  }
  // Revue n°2 (P0.4) : des exceptions de secrets sans date de fin, ou passées.
  if (politique.appliquee()) {
    const vv = politique.parametre('verificateurs', 'variables') || {};
    const nb = Object.values(vv.sensibles_autorisees || {}).flat().length + (vv.fichiers_sensibles || []).length;
    if (nb && !vv.exceptions_expirent_le) ecarts.push('exceptions-sans-expiration');
    if (nb && vv.exceptions_expirent_le && Date.parse(vv.exceptions_expirent_le) <= Date.now()) ecarts.push('exceptions-expirees');
  }
  // B4 : une installation que ce compte peut modifier, une version ou une empreinte hors de la politique.
  const installation = require('../core/installation');
  ecarts.push(...installation.ecarts());
  return {
    mergerie: version,
    // B4 : version, racine, empreinte du code et dossiers modifiables — null hors politique.
    installation: installation.etat(),
    politique: { etat: p.etat, version: p.version, organisation: p.organisation, expire_le: p.expire_le, signee: p.etat === 'appliquee' },
    mode: p.etat === 'appliquee' ? 'gere' : p.etat === 'restreint' ? 'restreint' : 'libre',
    agent: { backend, autorises: politique.parametre('agents', 'backends_autorises') || null, version: info ? info.version : null, empreinte: info ? info.empreinte : null, bloque: blocage ? blocage.motif : null },
    plugins,
    coffre: { actif: c.actif, verrouille: c.verrouille, totp: c.totp, exige: coffreExige },
    exposition: expose,
    reseau,
    audit: { actif: audit.actif(), destination: a.destination, retard: a.retard, en_retard: a.en_retard, erreur: a.erreur, derniere_expedition: a.derniere_expedition },
    conforme: p.etat === 'appliquee' && !ecarts.length,
    ecarts,
    /* R4 : les EXCEPTIONS que la politique a déclarées (identifiants sensibles permis à un vérificateur lancé à la
       main, fichiers à secret recopiés dans le HOME jetable). Voulues, donc pas des écarts — mais visibles du SIEM. */
    exceptions: exceptionsPolitique(),
    // R3 : la boucle locale vue par un vérificateur isolé (ports en écoute, joignables, moteurs fermés). Null sans `isolation`.
    boucle_locale: (() => { try { return require('../verify/isolation').inventaire(); } catch { return null; } })(),
  };
}

function exceptionsPolitique() {
  if (!politique.appliquee()) return { variables: [], fichiers: [], docker: [] };
  const d = politique.parametre('verificateurs', 'docker');
  // R3 : Docker permis = l'isolation tombe pour ces vérificateurs (un conteneur monte ce qu'il veut) — dit au SIEM.
  return { ...require('../verify/politique-verif').exceptionsSensibles(), docker: d === true ? ['*'] : Array.isArray(d) ? d : [] };
}

/* L'empreinte de ce qui compte (pas de l'heure ni du retard exact) : un changement réel déclenche l'événement. */
const signature = (e) => crypto.createHash('sha256').update(JSON.stringify({ ...e, audit: { ...e.audit, retard: undefined, derniere_expedition: undefined, erreur: undefined },
  // Les ports en écoute bougent sans cesse (un serveur de dev qui démarre) : seule la règle compte pour « un changement ».
  boucle_locale: e.boucle_locale ? { ...e.boucle_locale, ports_ecoute: undefined, joignables: undefined } : null })).digest('hex');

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
function demarrer({ expose: x = false, port: p = null } = {}) {
  expose = !!x;
  port = p;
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
