'use strict';
/* LA RELANCE D'UN ÉCHANGE RÉSEAU QUI A ÉCHOUÉ EN PASSANT.
 *
 * Un `git fetch` qui expire au milieu d'une review, un 502 de la passerelle pendant qu'un
 * vérificateur prépare son worktree : l'échec n'a rien à voir avec le travail demandé, et la
 * même commande passe dix secondes plus tard. On rejoue donc, deux fois, après une courte
 * attente — et seulement ce qui est PASSAGER (délai, connexion coupée, DNS, 5xx de passerelle).
 * Un jeton refusé, un dépôt introuvable, une branche rejetée échouent du premier coup : rejouer
 * ne ferait que retarder le message.
 *
 * Les attentes : `MERGERIE_RETRY_DELAYS_MS` (« 2000,5000 » par défaut, une attente par relance ;
 * vide ou « 0 » = pas de relance). Les tests la posent à « 0,0 » pour rester rapides. */
const proc = require('./proc');

const DELAIS_DEFAUT = [2000, 5000];

function delais() {
  const brut = process.env.MERGERIE_RETRY_DELAYS_MS;
  if (brut == null) return DELAIS_DEFAUT;
  if (String(brut).trim() === '' || String(brut).trim() === '0') return [];
  return String(brut).split(',').map((x) => Math.max(0, Number(x) || 0));
}

/* Ce qui dit qu'on n'a pas eu de réponse — ou une réponse de passerelle —, jamais un refus du serveur. */
const PASSAGER_GIT = [
  /could not resolve host/i,
  /failed to connect to/i,
  /connection timed out/i,
  /operation timed out/i,
  /timed out after/i,
  /connection reset/i,
  /connection refused/i,
  /connection closed by/i,
  /network is unreachable/i,
  /early eof/i,
  /rpc failed/i,
  /remote end hung up unexpectedly/i,
  /unexpected disconnect/i,
  /empty reply from server/i,
  /ssl_error_syscall/i,
  /gnutls_handshake\(\) failed/i,
  /tls connection was non-properly terminated/i,
  /ssl connect error/i,
  /kex_exchange_identification/i,
  /returned error: (?:429|50[234])/i,
  /http (?:429|50[234])/i,
];
/* Ce qui dit que le serveur a répondu NON : jamais rejoué, même si le message contient aussi un mot passager. */
const REFUS_GIT = [
  /authentication failed/i,
  /permission denied/i,
  /returned error: (?:40[134])/i,
  /repository not found/i,
  /not found/i,
  /does not appear to be a git repository/i,
  /could not read username/i,
  /\[rejected\]/i,
  /stale info/i,
];

function gitPassager(err) {
  if (!err) return false;
  if (err.code === 'ETIMEDOUT') return true;
  const m = String(err.message || err);
  if (REFUS_GIT.some((r) => r.test(m))) return false;
  return PASSAGER_GIT.some((r) => r.test(m));
}

const CODES_RESEAU = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_SOCKET']);
const STATUTS_PASSAGERS = new Set([429, 502, 503, 504]);

/* Pour un appel HTTP : `{ err }` (pas de réponse) ou `{ status }` (réponse reçue). */
/** @param {{ err?: any, status?: number }} quoi */
function httpPassager({ err, status }) {
  if (err) return CODES_RESEAU.has(err.code) || /socket hang up/i.test(String(err.message || ''));
  return STATUTS_PASSAGERS.has(Number(status));
}

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

/* Rejoue `fn(essai)` tant que `passager(erreur)` le permet et qu'il reste des attentes. Un job
   arrêté pendant l'attente n'est pas relancé. `surRelance({ essai, total, attenteMs, erreur })`
   est appelé avant chaque attente — pour le dire dans le journal. `avantRelance()` remet en état
   ce qu'un essai raté a laissé (un clone à moitié écrit). */
/** @template T
   @param {(essai: number) => Promise<T>} fn
   @param {{ passager: (e: any) => boolean,
     surRelance?: (r: { essai: number, total: number, attenteMs: number, erreur: any }) => void,
     avantRelance?: () => (void | Promise<void>) }} options
   @returns {Promise<T>} */
async function avecReessais(fn, { passager, surRelance = () => {}, avantRelance = () => {} }) {
  const attentes = delais();
  const total = attentes.length + 1;
  for (let essai = 1; ; essai += 1) {
    try {
      return await fn(essai);
    } catch (e) {
      if (essai >= total || !passager(e) || proc.isCancelled()) throw e;
      const attenteMs = attentes[essai - 1];
      surRelance({ essai: essai + 1, total, attenteMs, erreur: e });
      if (attenteMs) await dormir(attenteMs);
      if (proc.isCancelled()) throw e;
      await avantRelance();
    }
  }
}

/* UNE LECTURE HTTP REJOUÉE (API de la forge). Seul un GET l'est : rejouer la création d'une merge
   request ou d'un commentaire dont la réponse s'est perdue en créerait un second. `fn()` rend la
   réponse `{ status, … }` ; un 5xx de passerelle ou un 429 encore là au dernier essai est RENDU tel
   quel, pour que l'appelant le dise avec son message habituel. */
async function lectureRejouee(methode, fn) {
  if (String(methode || 'GET').toUpperCase() !== 'GET') return fn();
  try {
    return await avecReessais(async () => {
      const r = await fn();
      if (httpPassager({ status: r && r.status })) throw Object.assign(new Error(`HTTP ${r.status}`), { reponse: r });
      return r;
    }, { passager: (e) => Boolean(e.reponse) || httpPassager({ err: e }) });
  } catch (e) {
    if (e && e.reponse) return e.reponse;
    throw e;
  }
}

module.exports = { avecReessais, gitPassager, httpPassager, lectureRejouee, delais };
