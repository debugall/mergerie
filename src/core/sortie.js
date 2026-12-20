'use strict';
// @ts-check
/* LES CONNEXIONS SORTANTES SOUS LA POLITIQUE (secu_action_plan.md, P7, action 7).
 *
 * Un point de contrôle par canal, tous ici : `core/httpreq.js` (forges, Confluence, registres, plugins), le client
 * Jira, git (clone, fetch, pull, push, ls-remote, sous-modules, dépôt partagé, palette). Chacun appelle `controler`
 * AVANT d'ouvrir la connexion.
 *
 * - Sans politique, ou sans `forges.hotes_autorises` : rien n'est contrôlé. `reseau.connexion` est émis une fois
 *   par hôte (l'audit ne l'écrit que si sa clé est posée).
 * - Avec la liste : un hôte absent est un ÉCART — émis, compté pour l'état de conformité — et, sous
 *   `reseau.connexions: "refuser"` seulement, refusé avant toute connexion (erreur `POLITIQUE_HOTE`). Les écarts
 *   d'abord, le refus ensuite : la DSI complète sa liste en voyant ce qui tomberait, avant de couper.
 * - Admis d'office : la boucle locale n'est PAS admise d'office (un dépôt local passe par `file:`, sans hôte) ;
 *   le SIEM (`audit.destination`) et `partage.depot_impose` le sont. */
const politique = require('./politique');
const events = require('./events');

const vus = new Map();        // hôte → { canal, autorise, premiere }
/* LES GARDES POSÉES PAR LES COUCHES HAUTES (P8) : `core` n'importe rien hors de lui, mais le coffre (data) doit
   pouvoir dire « pas d'intégration tant que le coffre exigé n'existe pas ». Une garde lève, ou ne fait rien. */
const gardes = [];
const ajouterGarde = (fn) => { if (typeof fn === 'function' && !gardes.includes(fn)) gardes.push(fn); };
const horsListe = new Map();  // hôte → { canal, refuse, n, derniere }

/** L'hôte d'une adresse : `https://h/…`, `ssh://git@h/…`, `git@h:chemin` ; '' pour un chemin ou `file:`. */
function hoteDe(url) {
  const s = String(url || '').trim();
  if (!s || /^file:/i.test(s) || s.startsWith('/') || s.startsWith('.') || /^[A-Za-z]:[\\/]/.test(s)) return '';
  return politique.hoteDe(s);
}

/* L'HÔTE QU'UNE CONNEXION VA JOINDRE, LU COMME GIT LE LIT — et dans le doute, INDÉTERMINÉ, jamais « local » : sous
   une liste, un hôte qu'on ne sait pas lire est hors liste (refusé sous `refuser`). Local : `file:`, chemin absolu ou
   relatif (`./`, `../`, un nom sans `:`). Réseau : `schéma://hôte/…` (un hôte vide est indéterminé), la forme scp
   `[user@]hôte:chemin` (aucun `/` avant le premier `:`, comme git), et `transport::adresse` (assistants distants :
   `ext::`, `fd::`… — indéterminé). */
const INDETERMINE = '(indéterminé)';
/* UNE URL À SCHÉMA : l'hôte n'est retenu que si deux lectures S'ACCORDENT — celle du navigateur (WHATWG, où `\` vaut
   `/`, où `%41` et `0x7f.1` se normalisent) et celle de curl et git (l'autorité s'arrête au premier `/`, `?` ou `#`,
   l'utilisateur au DERNIER `@`). `https://gitlab.acme.fr\@evil.example/` se lit `gitlab.acme.fr` d'un côté,
   `evil.example` de l'autre : indéterminé. Antislash, espace ou caractère de contrôle : indéterminé d'office. */
function hoteUrl(s, net) {
  if (/[\\\s\x00-\x1f\x7f]/.test(s)) return INDETERMINE;
  let whatwg;
  try { whatwg = net(new URL(s).hostname); } catch { return INDETERMINE; }
  const autorite = s.slice(s.indexOf('://') + 3).split(/[/?#]/)[0];
  const hp = autorite.slice(autorite.lastIndexOf('@') + 1);
  const strict = net(hp.startsWith('[') ? hp.slice(0, hp.indexOf(']') + 1) : hp.replace(/:[^:]*$/, ''));
  return whatwg === strict ? whatwg : INDETERMINE;
}
function hoteReseau(url) {
  const s = String(url == null ? '' : url).trim();
  if (!s) return INDETERMINE;
  if (/^file:/i.test(s) || s.startsWith('/') || /^[A-Za-z]:[\\/]/.test(s)) return '';
  if (/^[a-z][a-z0-9+.-]*::/i.test(s)) return INDETERMINE;
  const net = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '') || INDETERMINE;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return hoteUrl(s, net);
  const c = s.indexOf(':');
  const sl = s.indexOf('/');
  if (c >= 0 && (sl === -1 || c < sl)) return net(s.slice(0, c).replace(/^.*@/, ''));
  return '';
}

/** La liste en vigueur (en minuscules), ou `null` si rien n'est contrôlé. */
function liste() {
  if (!politique.appliquee()) return null;
  const l = politique.parametre('forges', 'hotes_autorises');
  if (!Array.isArray(l)) return null;
  const out = new Set(l.map((h) => String(h).toLowerCase()));
  const siem = politique.parametre('audit', 'destination');
  if (siem && siem !== 'syslog') { const h = hoteDe(siem); if (h) out.add(h); }
  const impose = politique.parametre('partage', 'depot_impose');
  if (impose) { const h = hoteDe(impose); if (h) out.add(h); }
  return out;
}

/** L'hôte est-il permis ? `true` sans liste. */
function permis(hote) {
  const l = liste();
  return !l || !hote || l.has(String(hote).toLowerCase());
}

const refuse = () => politique.parametre('reseau', 'connexions') === 'refuser';

/**
 * Le contrôle, avant d'ouvrir. Lève `POLITIQUE_HOTE` (403) sous `connexions: refuser` pour un hôte hors liste.
 * @param {string} url @param {string} canal `http`, `jira`, `git`…
 */
function controler(url, canal) {
  const hote = hoteReseau(url);
  if (!hote) return;
  for (const g of gardes) g({ hote, canal, url });
  const ok = permis(hote);
  if (!vus.has(hote)) {
    vus.set(hote, { canal, autorise: ok, premiere: new Date().toISOString() });
    events.emit('reseau.connexion', { hote, canal, autorise: ok }).catch(() => {});
  }
  if (ok) return;
  const h = horsListe.get(hote) || { canal, refuse: false, n: 0, derniere: null };
  h.n += 1; h.derniere = new Date().toISOString(); h.refuse = refuse();
  horsListe.set(hote, h);
  if (!h.refuse) return;
  politique.signalerRefus('hote', { hote, canal });
  const e = /** @type {Error & { status?: number, code?: string, hote?: string }} */ (new Error(
    `connexion à « ${hote} » refusée par la politique de l'organisation (hôte absent de forges.hotes_autorises)`));
  e.status = 403; e.code = 'POLITIQUE_HOTE'; e.hote = hote;
  throw e;
}

/** Pour l'état de conformité : les hôtes contactés, et ceux hors liste. */
function etat() {
  return {
    contactes: [...vus.entries()].map(([hote, v]) => ({ hote, ...v })),
    hors_liste: [...horsListe.entries()].map(([hote, v]) => ({ hote, ...v })),
  };
}
const oublier = () => { vus.clear(); horsListe.clear(); };

/* ---------- LE JETON REFUSÉ (P8, action 4) ----------
   Sous la politique, un 401 sur un hôte avec un jeton donné ARRÊTE les tentatives avec CE jeton : d'abord 1 min,
   puis le double à chaque nouveau 401, jusqu'à 1 h — sans boucle contre une forge qui a révoqué le jeton. La clé est
   l'empreinte du jeton présenté : un jeton corrigé dans les réglages repart aussitôt. Un succès efface tout. */
const rejets = new Map();   // `${hote}\0${empreinte}` → { jusqua, attente }
const ATTENTE_MIN_MS = 60_000;
const ATTENTE_MAX_MS = 60 * 60_000;
const ENTETES_JETON = ['authorization', 'private-token'];
function cleRejet(url, headers = {}) {
  const hote = hoteDe(url);
  const brut = Object.entries(headers).filter(([k]) => ENTETES_JETON.includes(k.toLowerCase())).map(([, v]) => String(v)).join('\0');
  if (!hote || !brut) return null;
  return `${hote}\0${require('node:crypto').createHash('sha256').update(brut).digest('hex')}`;
}
/** Avant une requête : lève `JETON_REJETE` si ce jeton est en attente après un 401 sur cet hôte. */
function avantRequete(url, headers) {
  if (!politique.appliquee()) return;
  const k = cleRejet(url, headers);
  const r = k && rejets.get(k);
  if (!r || Date.now() >= r.jusqua) return;
  const e = /** @type {Error & { status?: number, code?: string }} */ (new Error(
    `le jeton pour « ${hoteDe(url)} » a été refusé (401) : il est peut-être révoqué ou expiré. Corrigez-le dans les réglages ; Mergerie réessaiera dans ${Math.ceil((r.jusqua - Date.now()) / 60000)} min sinon.`));
  e.status = 401; e.code = 'JETON_REJETE';
  throw e;
}
/** Après une réponse : un 401 allonge l'attente (et l'annonce, une fois par jeton) ; un succès l'efface. */
function apresRequete(url, headers, statut) {
  const k = cleRejet(url, headers);
  if (!k) return;
  if (statut === 401 && politique.appliquee()) {
    const avant = rejets.get(k);
    const attente = avant ? Math.min(ATTENTE_MAX_MS, avant.attente * 2) : ATTENTE_MIN_MS;
    rejets.set(k, { jusqua: Date.now() + attente, attente });
    if (!avant) events.emit('jeton.rejete', { hote: hoteDe(url) }).catch(() => {});
  } else if (statut >= 200 && statut < 300) rejets.delete(k);
}
const oublierRejets = () => rejets.clear();

module.exports = { hoteDe, hoteReseau, INDETERMINE, liste, permis, controler, etat, oublier, ajouterGarde, avantRequete, apresRequete, oublierRejets };
