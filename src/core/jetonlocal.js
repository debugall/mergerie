'use strict';
// @ts-check
/* LE JETON DE SESSION LOCAL (plan_secure.md, lot B, constat S1).
 *
 * `garde.js` ferme l'API à un NAVIGATEUR étranger (Host, Sec-Fetch-Site, origine) et, quand le
 * poste est exposé, à un client sans `MERGERIE_ACCESS_TOKEN`. Rien ne fermait l'API à un
 * PROCESSUS du poste lui-même : sans en-tête `Origin` (un navigateur en pose un sur une requête
 * cross-site, `fetch()` depuis Node n'en pose aucun), `PUT /api/config` avec une nouvelle
 * `gitlab_url` conserve le jeton de forge stocké, et le prochain rafraîchissement l'envoie où ce
 * processus l'a redirigé.
 *
 * La parade : un jeton de 32 octets, écrit dans `<DATA_DIR>/local-token` (0600), RÉGÉNÉRÉ À
 * CHAQUE DÉMARRAGE, que `GET /` et `GET /acces` posent en cookie `HttpOnly; SameSite=Strict`
 * (aucun script ne le lit, aucun autre site ne le fait voyager) et que TOUTE route `/api/`
 * exige — par ce cookie ou par `Authorization: Bearer`. Un script qui n'est ni le navigateur de
 * l'utilisateur ni un lecteur du fichier (le CLI, un test) n'a ni l'un ni l'autre.
 *
 * Ce fichier ne connaît QUE ce jeton-là : `MERGERIE_ACCESS_TOKEN` (garde.js) reste le jeton
 * CHOISI pour l'exposition réseau, et les deux s'additionnent quand le poste est exposé. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_DIR } = require('./paths');
const garde = require('./garde');

const COOKIE = 'mergerie_local';
/* Un cookie n'est PAS scopé par port : deux instances sur localhost (4319 et une autre `PORT=`)
   s'écraseraient le leur, et chacune, ne reconnaissant plus le sien, ferait recharger l'onglet de
   l'autre en boucle. Le port d'écoute fait donc partie du nom. */
const nomCookie = (req) => `${COOKIE}_${(req.socket && req.socket.localPort) || 0}`;
const FICHIER = path.join(DATA_DIR, 'local-token');

let actuel = '';
/* LA ROTATION (P7, `reseau.rotation_jeton_minutes`) : l'ancien jeton reste accepté GRACE_MS après la bascule, et
   toute réponse à une requête qui le porte repose le nouveau cookie (`jeton-local.js`) — un onglet ouvert ne
   recharge jamais, rien de ce qu'on tape n'est perdu. Un script qui a lu `local-token` une fois casse après la
   grâce : il doit relire le fichier à chaque appel. */
const GRACE_MS = 10 * 60_000;
let precedent = '';
let precedentJusqua = 0;
let minuterie = null;

/* Écrit d'un coup : un lecteur (`mergerie token`, un script) ne voit jamais un fichier à moitié écrit. */
function ecrire(valeur) {
  const tmp = `${FICHIER}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, valeur, { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch { /* umask restrictif : déjà le bon mode */ }
  fs.renameSync(tmp, FICHIER);
}

/** Nouveau jeton, écrit sur disque (0600). À appeler une fois par démarrage du serveur. */
function regenerer() {
  actuel = crypto.randomBytes(32).toString('hex');
  ecrire(actuel);
  return actuel;
}

/** Plus aucun ancien jeton accepté — « Oublier ce poste » ne laisse pas vivre celui d'une rotation récente (revue). */
function oublierPrecedent() { precedent = ''; precedentJusqua = 0; }

/** Une rotation : le jeton courant devient l'ancien (accepté encore GRACE_MS), un nouveau est écrit. */
function tourner(maintenant = Date.now()) {
  precedent = actuel;
  precedentJusqua = maintenant + GRACE_MS;
  regenerer();
  // Ni l'ancien ni le nouveau : seulement le fait (l'audit le reprend, P6).
  require('./events').emit('jeton.rotation', { quoi: 'jeton-local', grace_s: GRACE_MS / 1000 }).catch(() => {});
}

/** (Re)lit la période de la politique ; sans clé (ou sans politique appliquée), aucune rotation. */
function demarrerRotation() {
  arreterRotation();
  const politique = require('./politique');
  const minutes = politique.appliquee() ? politique.parametre('reseau', 'rotation_jeton_minutes') : null;
  if (!Number.isInteger(minutes) || minutes <= 0) return false;
  minuterie = setInterval(() => { try { tourner(); } catch (e) { console.log(`[jeton] rotation : ${e.message}`); } }, minutes * 60_000);
  if (minuterie.unref) minuterie.unref();
  return true;
}
function arreterRotation() { if (minuterie) { clearInterval(minuterie); minuterie = null; } }

/** Le jeton du démarrage courant (mémoire, jamais relu sur disque : un seul processus l'écrit). */
const jeton = () => actuel;

/**
 * La requête porte-t-elle le jeton courant — ou l'ancien, pendant la grâce d'une rotation — par cookie ou par
 * `Authorization: Bearer` ? Rend `'courant'`, `'ancien'` ou `null`.
 */
function verifier(req, maintenant = Date.now()) {
  if (!actuel) return null;
  const presente = garde.jetonPresente(req, nomCookie(req));
  if (garde.memeJeton(presente, actuel)) return 'courant';
  if (precedent && maintenant < precedentJusqua && garde.memeJeton(presente, precedent)) return 'ancien';
  return null;
}
const valide = (req) => verifier(req) !== null;

/* L'AMORÇAGE (revue RSSI, B1). Hors politique, `GET /` pose le cookie à qui le demande : un processus du poste lit
   `Set-Cookie` et appelle l'API, un autre compte d'une machine partagée aussi. SOUS POLITIQUE (appliquée ou mode
   restreint), le cookie ne s'obtient plus qu'en échange d'une AMORCE à usage unique (`/?amorce=<32 octets>`) : celle
   imprimée au démarrage, ou une nouvelle demandée par `mergerie lien` (qui lit `local-token`, 0600, et appelle
   `POST /api/jeton/amorce`). Un client sans cookie ni amorce ne reçoit jamais le jeton. */
const AMORCE_MS = 10 * 60_000;
const amorces = new Map();   // amorce → échéance
const amorceExigee = () => {
  // eslint-disable-next-line global-require
  const politique = require('./politique');
  return politique.appliquee() || politique.restreint();
};
/** Une amorce neuve, valable `ttl` ms et une seule fois. */
function creerAmorce(ttl = AMORCE_MS, maintenant = Date.now()) {
  for (const [a, fin] of amorces) if (fin <= maintenant) amorces.delete(a);
  const a = crypto.randomBytes(32).toString('hex');
  amorces.set(a, maintenant + ttl);
  return a;
}
/** Échange une amorce : vraie une fois, puis jamais plus. */
function consommerAmorce(a, maintenant = Date.now()) {
  if (typeof a !== 'string' || !/^[0-9a-f]{64}$/.test(a)) return false;
  const fin = amorces.get(a);
  amorces.delete(a);
  return Boolean(fin && fin > maintenant);
}

/** Pose le cookie du jeton local sur la réponse — `GET /`, `/index.html`, `/acces`. */
function poserCookie(req, res) {
  res.setHeader('Set-Cookie', `${nomCookie(req)}=${encodeURIComponent(actuel)}; HttpOnly; SameSite=Strict; Path=/`);
}

module.exports = {
  COOKIE, nomCookie, FICHIER, GRACE_MS, AMORCE_MS, amorceExigee, creerAmorce, consommerAmorce, regenerer, oublierPrecedent, tourner, demarrerRotation, arreterRotation, jeton, valide, verifier, poserCookie,
};
