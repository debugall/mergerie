'use strict';
// @ts-check
/* L'ÉTAT « JOIGNABLE / INJOIGNABLE » D'UN HÔTE — la forge derrière un VPN pas encore connecté, une panne, un wifi
   d'hôtel. Avant, chaque appel échouait dans son coin : 30 s × 3 essais par dépôt, des créneaux horaires consommés
   pour rien, et rien à l'écran. Ici, UN état par hôte, que tout le monde consulte :

     - il est DÉCLARÉ avec sa sonde (`declarer`) par qui connaît l'hôte — les forges, depuis la configuration ;
     - il se met à jour TOUT SEUL : chaque appel réel le nourrit (`noter`), et une erreur réseau n'est crue qu'après
       une sonde de confirmation — une connexion coupée une fois n'est pas une forge injoignable ;
     - pendant la coupure, `garde(url)` REFUSE TOUT DE SUITE (`FORGE_INJOIGNABLE`) au lieu d'attendre un délai réseau,
       après avoir re-sondé si la dernière sonde a plus de quelques secondes : l'état se répare à la première demande ;
     - `surChangement` prévient du passage dans un sens ou dans l'autre (bandeau, découverte au retour, événements).

   Un hôte jamais déclaré n'a pas d'état : `garde` le laisse passer, `injoignable` répond faux. Ce module ne connaît
   ni forge ni configuration, et n'importe rien hors de `core/`. */
const { t } = require('./i18n');

/* Ce qui dit « je n'ai pas pu joindre l'hôte » — pas un refus (401), pas un certificat (l'hôte a répondu). */
const CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EHOSTDOWN', 'ECONNRESET', 'ECONNABORTED', 'EPIPE']);
/* Les mêmes causes, dites par git et par ssh sur leur sortie d'erreur. */
/** @type {Array<[RegExp, string]>} */
const TEXTES = [
  [/could not resolve host(?:name)?|name or service not known|temporary failure in name resolution|nodename nor servname provided/i, 'ENOTFOUND'],
  [/connection refused/i, 'ECONNREFUSED'],
  [/connection timed out|operation timed out|failed to connect to .* timed? ?out|timed out after/i, 'ETIMEDOUT'],
  [/network is unreachable/i, 'ENETUNREACH'],
  [/no route to host/i, 'EHOSTUNREACH'],
];
const RESONDE_APRES_MS = 3000;

/** @typedef {{ hote: string, nom: string, url: string, etat: 'inconnu'|'joignable'|'injoignable', depuis: string|null, code: string|null,
 *   sonde: (() => Promise<any>)|null, derniereSonde: number, enCours: Promise<string>|null }} Etat */
/** @type {Map<string, Etat>} */
const etats = new Map();
/** @type {Set<(e: { hote: string, nom: string, etat: string, avant: string, code: string|null }) => void>} */
const ecouteurs = new Set();

/** L'hôte d'une adresse : `https://h/x`, `ssh://git@h:22/x`, `git@h:groupe/projet`. `null` pour un chemin local. */
function hoteDe(url) {
  const s = String(url || '').trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try { const u = new URL(s); return /^file:$/i.test(u.protocol) ? null : (u.hostname.toLowerCase() || null); } catch { return null; }
  }
  const scp = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(?!\/\/)[^\s]/.exec(s);
  return scp && !/^[A-Za-z]$/.test(scp[1]) ? scp[1].toLowerCase() : null;   // `C:\…` n'est pas un hôte
}

/** Le code réseau d'une erreur — le sien, ou celui que dit son message (git, ssh) ; `null` si ce n'est pas le réseau. */
function codeReseau(err) {
  if (!err) return null;
  if (err.code && CODES.has(err.code)) return err.code;
  if (err.cause && err.cause.code && CODES.has(err.cause.code)) return err.cause.code;
  const m = String(err.message || err);
  for (const [re, code] of TEXTES) if (re.test(m)) return code;
  return /socket hang up/i.test(m) ? 'ECONNRESET' : null;
}

const vue = (e) => ({ hote: e.hote, nom: e.nom, url: e.url, etat: e.etat, depuis: e.depuis, code: e.code });

function poser(e, etat, code) {
  const avant = e.etat;
  if (avant === etat) { if (etat === 'injoignable') e.code = code || e.code; return; }
  e.etat = /** @type {any} */ (etat);
  e.depuis = new Date().toISOString();
  e.code = etat === 'injoignable' ? (code || null) : null;
  for (const f of [...ecouteurs]) { try { f({ hote: e.hote, nom: e.nom, etat, avant, code: e.code }); } catch { /* un écouteur ne casse pas l'état */ } }
}

/**
 * Déclarer un hôte à surveiller. `sonde()` fait UN appel court, sans réessai : elle réussit dès que l'hôte répond
 * (même 401), et lève — avec un code réseau — quand il ne répond pas. Redéclarer remplace la sonde et garde l'état.
 * `alias` : d'autres adresses du MÊME service (GitHub : l'API sur `api.github.com`, les clones sur `github.com`).
 * @param {string} url @param {{ nom: string, sonde: () => Promise<any>, alias?: string[] }} quoi
 */
function declarer(url, { nom, sonde, alias = [] }) {
  const hote = hoteDe(url);
  if (!hote) return null;
  const e = etats.get(hote) || { hote, nom, url: String(url), etat: 'inconnu', depuis: null, code: null, sonde: null, derniereSonde: 0, enCours: null };
  e.nom = nom; e.url = String(url); e.sonde = sonde;
  etats.set(hote, /** @type {Etat} */ (e));
  for (const a of alias) { const h = hoteDe(a); if (h) etats.set(h, /** @type {Etat} */ (e)); }
  return hote;
}
/** Oublier les hôtes qui ne sont plus dans la configuration (`garder` : les hôtes à conserver). */
function retenir(garder) {
  const voulus = new Set(garder.map(hoteDe).filter(Boolean));
  for (const h of [...etats.keys()]) if (!voulus.has(h)) etats.delete(h);
}

/** Sonder un hôte déclaré, maintenant. Deux demandes simultanées partagent la même sonde. Rend son état. */
function sonder(url) {
  const e = etats.get(hoteDe(url) || '');
  if (!e || !e.sonde) return Promise.resolve(e ? e.etat : 'inconnu');
  if (e.enCours) return e.enCours;
  const sonde = e.sonde;
  e.enCours = (async () => {
    try { await sonde(); poser(e, 'joignable', null); }
    catch (err) {
      const code = codeReseau(err);
      // Une sonde qui lève AUTRE CHOSE qu'une erreur réseau (certificat, politique) a joint l'hôte, ou n'en dit rien.
      if (code) poser(e, 'injoignable', code); else if (e.etat === 'inconnu') poser(e, 'joignable', null);
    } finally { e.derniereSonde = Date.now(); e.enCours = null; }
    return e.etat;
  })();
  return e.enCours;
}

/**
 * Ce qu'un appel RÉEL vient d'apprendre : `err` absent — l'hôte a répondu ; une erreur réseau — on sonde pour
 * confirmer (sans attendre) ; toute autre erreur ne dit rien de la joignabilité.
 */
function noter(url, err) {
  const e = etats.get(hoteDe(url) || '');
  if (!e) return;
  if (!err) { poser(e, 'joignable', null); return; }
  if (!codeReseau(err) || e.etat === 'injoignable') return;
  if (e.sonde) sonder(url).catch(() => {}); else poser(e, 'injoignable', codeReseau(err));
}

/** L'erreur d'un appel refusé parce que son hôte est injoignable : `code`, `hote`, `status` 503. */
function erreurInjoignable(e) {
  return Object.assign(new Error(t('err.forge-injoignable', { forge: e.nom, hote: e.hote, code: e.code || t('err.network') })),
    { code: 'FORGE_INJOIGNABLE', hote: e.hote, status: 503, reseau: e.code || null });
}
/**
 * À appeler AVANT un appel réseau : ne fait rien si l'hôte est joignable ou inconnu ; s'il est injoignable, re-sonde
 * (au plus une fois toutes les 3 s) puis lève `FORGE_INJOIGNABLE` s'il l'est toujours.
 */
async function garde(url) {
  const e = etats.get(hoteDe(url) || '');
  if (!e || e.etat !== 'injoignable') return;
  if (e.sonde && (e.enCours || Date.now() - e.derniereSonde > RESONDE_APRES_MS)) await sonder(url);
  if (e.etat === 'injoignable') throw erreurInjoignable(e);
}

const injoignable = (url) => { const e = etats.get(hoteDe(url) || ''); return !!e && e.etat === 'injoignable'; };
const unInjoignable = () => [...etats.values()].some((e) => e.etat === 'injoignable');
const tous = () => [...new Set(etats.values())].map(vue);
const estInjoignable = (err) => !!err && err.code === 'FORGE_INJOIGNABLE';
function surChangement(f) { ecouteurs.add(f); return () => ecouteurs.delete(f); }
/** Tests : repartir de rien. */
function oublier() { etats.clear(); ecouteurs.clear(); }

module.exports = { declarer, retenir, sonder, noter, garde, injoignable, unInjoignable, tous, surChangement, hoteDe, codeReseau, estInjoignable, oublier, CODES };
