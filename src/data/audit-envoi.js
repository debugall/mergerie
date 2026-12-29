'use strict';
/* L'EXPÉDITION DU JOURNAL D'AUDIT VERS LE SIEM (secu_action_plan.md, P6).
 *
 * Le journal local EST la file : un curseur (`audit/curseur.json`) dit jusqu'où le SIEM a reçu. Un tour toutes les
 * 10 s envoie au plus 500 lignes ; en échec, les tours s'espacent (jusqu'à 15 min), sans rafale à la reprise.
 * Un SIEM injoignable — coupure, Zscaler — NE BLOQUE JAMAIS Mergerie : le retard grandit, l'état de conformité le
 * dit (« audit en retard »), et au-delà de `RETARD_MAX` lignes les plus anciennes sont écartées de l'envoi (elles
 * restent dans le journal local) — un écart qui est lui-même un événement.
 *
 * Destinations (`audit.destination`) :
 * - `syslog`              : collecteur local, TCP 127.0.0.1:514 (l'agent de la DSI relaie) ;
 * - `syslog://hôte:port`  : syslog RFC 5424 sur TLS (RFC 5425, trames préfixées par leur longueur) ;
 * - `https://…`           : POST d'un tableau JSON, en-tête `audit.entete` (« Nom: valeur ») si posé.
 * `audit.ca` (PEM) : l'autorité du SIEM quand elle est interne — ajoutée aux autorités du système, jamais à leur place.
 * Les minuteries sont en `unref()` : l'expédition ne retient jamais le processus.
 */
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const politique = require('../core/politique');
const audit = require('./audit');

const CURSEUR = path.join(audit.DOSSIER, 'curseur.json');
const LOT = 500;
let RETARD_MAX = 50000;
const RETARD_ALERTE = 1000;
const BASE_MS = 10_000;
const MAX_MS = 15 * 60_000;
const DELAI_ENVOI_MS = 10_000;

let minuterie = null;
let attente = BASE_MS;
let enCours = null;
const etat = { derniere_expedition: null, erreur: null, ecartes: 0 };

const lireCurseur = () => { try { return JSON.parse(fs.readFileSync(CURSEUR, 'utf8')); } catch { return { fichier: null, ligne: 0 }; } };
const poserCurseur = (c) => fs.writeFileSync(CURSEUR, JSON.stringify(c), { mode: 0o600 });

/** Les lignes pas encore reçues par le SIEM : `{ lignes: [{ fichier, index, texte }], total }`. */
function enAttente(max = LOT) {
  const c = lireCurseur();
  const out = [];
  let total = 0;
  for (const f of audit.fichiers()) {
    if (c.fichier && f < c.fichier) continue;
    const lignes = audit.lignesDe(f);
    const depart = c.fichier === f ? c.ligne : 0;
    total += Math.max(0, lignes.length - depart);
    for (let i = depart; i < lignes.length && out.length < max; i++) out.push({ fichier: f, index: i, texte: lignes[i] });
  }
  return { lignes: out, total };
}

/* LE DÉCOMPTE DE L'ATTENTE, MÉMORISÉ PAR FICHIER (revue) : `retard()` est appelé avant chaque lancement d'agent et de
   vérificateur (`bloquer_si_retard`) et par l'état de conformité ; relire tout le journal en attente à chaque fois —
   jusqu'à 50 000 lignes, sur le fil principal — quand le SIEM est muet coûtait cher. Un fichier n'est relu que si sa
   taille ou sa date ont changé (le journal ne fait que s'allonger). */
const memoFichiers = new Map();
function compte(f) {
  let st;
  try { st = fs.statSync(path.join(audit.DOSSIER, f)); } catch { return { n: 0, lignes: () => [] }; }
  const cle = `${st.size}:${st.mtimeMs}`;
  let m = memoFichiers.get(f);
  if (!m || m.cle !== cle) { m = { cle, n: audit.lignesDe(f).length }; memoFichiers.set(f, m); }
  return { n: m.n, lignes: () => audit.lignesDe(f) };
}
/** `{ total, premiere }` : le nombre de lignes en attente, et la plus ancienne (lue dans son seul fichier). */
function apercu() {
  const c = lireCurseur();
  let total = 0;
  let premiere = null;
  for (const f of audit.fichiers()) {
    if (c.fichier && f < c.fichier) continue;
    const k = compte(f);
    const depart = c.fichier === f ? c.ligne : 0;
    const n = Math.max(0, k.n - depart);
    if (n && premiere == null) premiere = k.lignes()[depart] || null;
    total += n;
  }
  return { total, premiere };
}

/** Le retard d'expédition, pour l'état de conformité. */
function retard(maintenant = Date.now()) {
  const dest = politique.parametre('audit', 'destination');
  if (!audit.actif() || !dest) return { destination: dest || null, retard: 0, en_retard: false, ...etat };
  const { total: n, premiere } = apercu();
  const lignes = premiere ? [{ texte: premiere }] : [];
  /* R7 : `retard_max_minutes` — la plus ancienne ligne en attente a dépassé ce délai : le SIEM n'a rien reçu depuis. */
  const max = politique.parametre('audit', 'retard_max_minutes');
  let minutes = 0;
  if (n && lignes.length) { try { minutes = Math.floor((maintenant - Date.parse(JSON.parse(lignes[0].texte).ts)) / 60000); } catch { minutes = 0; } }
  const tropVieux = Number.isInteger(max) && minutes >= max;
  return { destination: dest, retard: n, retard_minutes: minutes, en_retard: n > RETARD_ALERTE || etat.ecartes > 0 || tropVieux, ...etat };
}

/* LE BLOCAGE SUR AUDIT MUET (revue n°2, P1.2) — seulement si la politique le demande (`audit.bloquer_si_retard`) ;
   sans la clé, un SIEM muet reste un écart de conformité (décision du 20 déc. 2026). Avec elle : tant que l'audit est
   en retard, sans destination alors qu'il est obligatoire, ou n'écrit plus, aucun agent ni vérificateur ne part. La
   consultation, les réglages et l'arrêt restent permis ; l'audit reprend, les lancements aussi. */
function exigerRemontee(quoi, maintenant = Date.now()) {
  if (!politique.appliquee() || politique.parametre('audit', 'bloquer_si_retard') !== true) return;
  const r = retard(maintenant);
  const sansDestination = politique.parametre('audit', 'obligatoire') === true && !politique.parametre('audit', 'destination');
  const motif = r.en_retard ? 'audit-en-retard' : sansDestination ? 'audit-sans-destination' : audit.lecteur() ? 'audit-non-ecrit' : null;
  if (!motif) return;
  politique.signalerRefus(quoi, { motif });
  throw Object.assign(new Error(require('../core/i18n').t('err.politique.audit-bloque', { motif })), { code: 'POLITIQUE', status: 403, motif });
}

/* Une trame syslog RFC 5424 : facilité 13 (audit), gravité 6 (info). */
const tls_ = require('node:tls');
/** Les autorités : celles du système, plus `audit.ca` si la politique en donne une. */
const autorites = () => {
  const ca = politique.parametre('audit', 'ca');
  return ca ? [...tls_.rootCertificates, ca] : undefined;
};

const trame = (texte) => {
  let e = {};
  try { e = JSON.parse(texte); } catch { /* telle quelle */ }
  const msg = `<110>1 ${e.ts || new Date().toISOString()} ${os.hostname()} mergerie - ${e.type || 'audit'} - ${texte}`;
  return `${Buffer.byteLength(msg)} ${msg}`;
};

function envoyerSyslog(lignes, dest) {
  return new Promise((resolve, reject) => {
    const m = /^syslog:\/\/([^:/]+)(?::(\d+))?\/?$/.exec(dest);
    const servername = m && net.isIP(m[1]) ? undefined : m && m[1];
    const options = m ? { host: m[1], port: Number(m[2] || 6514), servername, ca: autorites() } : { host: '127.0.0.1', port: 514 };
    const s = m ? tls_.connect(options) : net.connect(options);
    const fin = setTimeout(() => { s.destroy(); reject(new Error(require('../core/i18n').t('err.audit.delai'))); }, DELAI_ENVOI_MS);
    s.once('error', (e) => { clearTimeout(fin); reject(e); });
    s.once(m ? 'secureConnect' : 'connect', () => {
      s.end(lignes.map((l) => trame(l.texte)).join(''), () => { clearTimeout(fin); resolve(); });
    });
  });
}

function envoyerHttps(lignes, dest) {
  const entete = politique.parametre('audit', 'entete');
  const headers = { 'content-type': 'application/json' };
  const m = entete && /^([\w-]+):\s*(.+)$/.exec(entete);
  if (m) headers[m[1]] = m[2];
  const corps = `[${lignes.map((l) => l.texte).join(',')}]`;
  return new Promise((resolve, reject) => {
    const req = https.request(dest, { method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(corps) }, ca: autorites(), timeout: DELAI_ENVOI_MS }, (res) => {
      res.resume();
      res.on('end', () => (res.statusCode >= 200 && res.statusCode < 300 ? resolve() : reject(new Error(`HTTP ${res.statusCode}`))));
    });
    req.on('timeout', () => req.destroy(new Error(require('../core/i18n').t('err.audit.delai'))));
    req.on('error', reject);
    req.end(corps);
  });
}

/** Un tour : écarte au-delà du plafond, envoie un lot, avance le curseur. Ne lève jamais. */
async function tour() {
  const dest = politique.parametre('audit', 'destination');
  if (!audit.actif() || !dest) return { envoyes: 0 };
  let { lignes, total } = enAttente();
  if (total > RETARD_MAX) {
    // Le plafond : on saute les plus anciennes (elles restent dans le journal local), et on le dit.
    const sauter = total - RETARD_MAX;
    const c0 = lireCurseur();
    let reste = sauter;
    let c = c0;
    for (const f of audit.fichiers()) {
      if (c0.fichier && f < c0.fichier) continue;
      const debut = c0.fichier === f ? c0.ligne : 0;
      const n = audit.lignesDe(f).length - debut;
      if (reste < n) { c = { fichier: f, ligne: debut + reste }; break; }
      reste -= n;
      c = { fichier: f, ligne: debut + n };
    }
    poserCurseur(c);
    etat.ecartes += sauter;
    audit.ecrire('audit.ecart', { ecartes: sauter, raison: 'file pleine' });
    ({ lignes, total } = enAttente());
  }
  if (!lignes.length) return { envoyes: 0 };
  try {
    if (/^https:\/\//.test(dest)) await envoyerHttps(lignes, dest); else await envoyerSyslog(lignes, dest);
    const der = lignes[lignes.length - 1];
    poserCurseur({ fichier: der.fichier, ligne: der.index + 1 });
    etat.derniere_expedition = new Date().toISOString();
    etat.erreur = null;
    etat.ecartes = 0;
    return { envoyes: lignes.length };
  } catch (e) {
    const premiere = etat.erreur == null;
    etat.erreur = String((e && e.message) || e).slice(0, 200);
    /* R7 : l'échec d'expédition, écrit dans le journal local à la BASCULE (pas à chaque nouvel essai) — il partira
       avec le reste quand le SIEM répondra, et dira depuis quand il était muet. */
    if (premiere) audit.ecrire('audit.echec', { destination: hoteDe(dest), erreur: etat.erreur, en_attente: lignes.length });
    return { envoyes: 0, erreur: etat.erreur };
  }
}

const hoteDe = (dest) => { try { return new URL(dest).host; } catch { return String(dest).slice(0, 80); } };

function planifier(ms) {
  if (minuterie) clearTimeout(minuterie);
  minuterie = setTimeout(async () => {
    minuterie = null;
    enCours = tour();
    const r = await enCours;
    enCours = null;
    attente = r.erreur ? Math.min(MAX_MS, attente * 2) : BASE_MS;
    if (r.envoyes === LOT) attente = 1000;          // il en reste : on enchaîne, sans rafale
    planifier(attente);
  }, ms);
  if (minuterie.unref) minuterie.unref();
}

/** Démarre l'expédition (sans effet sans destination). */
function demarrer() {
  if (minuterie || !politique.parametre('audit', 'destination')) return;
  attente = BASE_MS;
  // R7 : un premier essai d'expédition tout de suite au démarrage — un SIEM injoignable se voit dès la première minute.
  planifier(0);
}

/** Arrête, après un dernier envoi BORNÉ (2 s par défaut) : ce qui n'est pas parti partira au démarrage suivant. */
async function arreter(delaiMs = 2000) {
  if (minuterie) { clearTimeout(minuterie); minuterie = null; }
  const dernier = enCours || (politique.parametre('audit', 'destination') ? tour() : Promise.resolve());
  let t;
  await Promise.race([dernier, new Promise((r) => { t = setTimeout(r, delaiMs); if (t.unref) t.unref(); })]);
  clearTimeout(t);
}

/** Pour les tests : un plafond de file plus bas que 50 000. */
const plafond = (n) => { RETARD_MAX = n; };

module.exports = { demarrer, arreter, tour, retard, exigerRemontee, enAttente, plafond, RETARD_ALERTE };
