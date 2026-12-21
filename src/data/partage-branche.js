'use strict';
/* LA BRANCHE DU DÉPÔT PARTAGÉ EST-ELLE PROTÉGÉE ? (secu_action_plan.md, P5, `partage.branche_protegee`).
 *
 * Demandé à la forge par son API, puis gardé une heure : la synchronisation tourne toutes les 30 s. Sans réponse
 * sûre — dépôt hors d'une forge connue, jeton manquant, forge injoignable —, la réponse est un REFUS : une branche
 * qu'on ne sait pas protégée n'est pas protégée. Sans la clé, rien n'est demandé.
 */
const politique = require('../core/politique');
const forge = require('../forge');
const { getConfig } = require('./config');

const CACHE_MS = 60 * 60 * 1000;
let cache = { cle: null, at: 0, refus: null };

/** `{ forge, project }` d'une adresse de dépôt, si elle désigne la forge GitLab ou GitHub configurée. */
function cibleDe(url, cfg) {
  const s = String(url || '').trim();
  let hote = politique.hoteDe(s);
  let chemin = '';
  try { chemin = new URL(s).pathname; } catch { const m = /^[^@\s]+@[^:\s]+:(.+)$/.exec(s); chemin = m ? m[1] : ''; }
  const project = chemin.replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
  if (!hote || !project) return null;
  hote = hote.toLowerCase();
  const hoteDe = (u) => politique.hoteDe(u || '');
  if (cfg.gitlab_url && hoteDe(cfg.gitlab_url) === hote) return { forge: 'gitlab', project };
  const gh = cfg.github_url ? hoteDe(cfg.github_url) : 'github.com';
  if (hote === gh || (hote === 'github.com' && /api\.github\.com/.test(gh))) return { forge: 'github', project };
  return null;
}

/**
 * `null` si la branche est protégée (ou si la clé n'est pas posée), sinon la raison :
 * `hors-forge` (adresse d'aucune forge configurée), `sans-jeton`, `non-protegee` (ou non vérifiable).
 * @param {string} url @param {string} branche @param {{ maintenant?: number, client?: object }} [o]
 */
async function verifier(url, branche, o = {}) {
  if (politique.parametre('partage', 'branche_protegee') !== true) return null;
  const maintenant = o.maintenant || Date.now();
  const cle = `${url}#${branche}`;
  if (cache.cle === cle && maintenant - cache.at < CACHE_MS) return cache.refus;
  const cfg = getConfig();
  const cible = cibleDe(url, cfg);
  let refus = null;
  if (!cible) refus = 'hors-forge';
  else if (!forge.isConfigured(cfg, cible.forge)) refus = 'sans-jeton';
  else {
    const client = o.client || forge.clientFor({ forge: cible.forge });
    let noms = [];
    try { noms = await client.listProtectedBranches(cfg, cible.project); } catch { noms = []; }
    if (!noms.includes(branche)) refus = 'non-protegee';
  }
  cache = { cle, at: maintenant, refus };
  return refus;
}

const oublier = () => { cache = { cle: null, at: 0, refus: null }; };

module.exports = { verifier, cibleDe, oublier, CACHE_MS };
