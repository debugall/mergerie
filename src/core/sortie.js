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
const horsListe = new Map();  // hôte → { canal, refuse, n, derniere }

/** L'hôte d'une adresse : `https://h/…`, `ssh://git@h/…`, `git@h:chemin` ; '' pour un chemin ou `file:`. */
function hoteDe(url) {
  const s = String(url || '').trim();
  if (!s || /^file:/i.test(s) || s.startsWith('/') || s.startsWith('.') || /^[A-Za-z]:[\\/]/.test(s)) return '';
  return politique.hoteDe(s);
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
  const hote = hoteDe(url);
  if (!hote) return;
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

module.exports = { hoteDe, liste, permis, controler, etat, oublier };
