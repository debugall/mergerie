'use strict';
/* CE QUE LES JETONS DE FORGE PEUVENT, ET JUSQU'À QUAND (secu_action_plan.md, P8, actions 3 et 4).
 *
 * Lu sur la forge (GitLab `personal_access_tokens/self`, en-têtes GitHub), à la saisie d'un jeton puis une fois par
 * jour au plus, et gardé en cache (`local_state`, sous l'EMPREINTE du jeton — jamais sa valeur) : aucun appel de
 * plus par rafraîchissement. On SIGNALE (droits au-delà du besoin, expiration à J-14, jeton refusé) ; on ne refuse
 * qu'une chose, et seulement sous `secrets.expiration_obligatoire` : un NOUVEAU jeton sans date, à la saisie. Un jeton
 * déjà en place n'est jamais coupé. Jira et Confluence n'ont pas d'API de droits : non lus (docs/admin/JETONS.md).
 */
const crypto = require('node:crypto');
const forge = require('../forge');
const politique = require('../core/politique');
const events = require('../core/events');
const joignable = require('../core/joignable');
const { t } = require('../core/i18n');
const { etat: local } = require('./localstate');

const TTL_MS = 24 * 3600 * 1000;
const ALERTE_JOURS = 14;
const SOURCES = [
  { forge: 'gitlab', champ: 'access_token', url: 'gitlab_url' },
  { forge: 'github', champ: 'github_token', url: 'github_url' },
];
/* Ce dont Mergerie a besoin (lire, commenter, pousser une branche de session, ouvrir une MR) — au-delà, c'est trop. */
const PERMIS = {
  gitlab: new Set(['api', 'read_api', 'read_user', 'read_repository', 'write_repository']),
  github: new Set(['repo', 'read:org', 'read:user', 'user:email', 'workflow']),
};

const empreinte = (j) => crypto.createHash('sha256').update(String(j)).digest('hex').slice(0, 16);
const lireCache = (f) => { try { return JSON.parse(local.lire('jeton_info', f, 'info') || 'null'); } catch { return null; } };

/** Ce qu'on sait (cache seulement, aucun appel) : une ligne par forge dont le jeton est posé. */
function etat(cfg = require('./config').getConfig(), maintenant = Date.now()) {
  const out = [];
  for (const s of SOURCES) {
    const jeton = cfg[s.champ];
    if (!jeton) continue;
    const c = lireCache(s.forge);
    const frais = c && c.empreinte === empreinte(jeton);
    const info = frais ? c : null;
    const jours = info && info.expire_le ? Math.floor((Date.parse(info.expire_le) - maintenant) / 864e5) : null;
    out.push({
      forge: s.forge,
      lu: !!info,
      lu_le: info ? info.lu_le : null,
      valide: info ? info.valide !== false : null,
      inconnu: !!(info && info.inconnu),
      fin: !!(info && info.fin),
      scopes: info ? info.scopes || null : null,
      excessifs: info && Array.isArray(info.scopes) ? info.scopes.filter((x) => !PERMIS[s.forge].has(x)) : [],
      expire_le: info ? info.expire_le || null : null,
      jours_restants: jours,
      expire_bientot: jours != null && jours <= ALERTE_JOURS,
      sans_expiration: !!(info && info.valide !== false && !info.inconnu && !info.expire_le),
    });
  }
  return out;
}

/** Les écarts à montrer (état de conformité, bandeau). */
function ecarts(cfg) {
  const exigee = politique.appliquee() && politique.parametre('secrets', 'expiration_obligatoire') === true;
  const out = [];
  for (const e of etat(cfg)) {
    if (e.valide === false) out.push(`jeton-rejete:${e.forge}`);
    if (e.excessifs.length) out.push(`jeton-droits-excessifs:${e.forge}`);
    if (e.expire_bientot) out.push(`jeton-expire-bientot:${e.forge}`);
    if (exigee && e.sans_expiration) out.push(`jeton-sans-expiration:${e.forge}`);
  }
  return out;
}

/** Relit sur la forge les jetons dont le cache est absent, périmé ou d'un autre jeton. Ne lève jamais. */
async function rafraichir({ force = false, cfg = require('./config').getConfig() } = {}) {
  const lus = [];
  for (const s of SOURCES) {
    const jeton = cfg[s.champ];
    if (!jeton) continue;
    const c = lireCache(s.forge);
    if (!force && c && c.empreinte === empreinte(jeton) && Date.now() - Date.parse(c.lu_le) < TTL_MS) continue;
    let info;
    try { info = await forge.infoJeton(cfg, s.forge); } catch (e) {
      /* FORGE INJOIGNABLE : on n'a rien appris — l'échéance déjà connue reste, et la relecture se refera au retour
         (un « inconnu » écrit ici la masquait pendant 24 h). */
      if (joignable.estInjoignable(e) || joignable.codeReseau(e)) continue;
      info = { valide: true, inconnu: true, erreur: String(e.message || e).slice(0, 200) };
    }
    if (!info) continue;
    const ligne = { ...info, empreinte: empreinte(jeton), lu_le: new Date().toISOString() };
    local.ecrire('jeton_info', s.forge, 'info', JSON.stringify(ligne));
    lus.push(s.forge);
  }
  // L'annonce de l'expiration proche, une fois par jour et par forge (l'audit la reprend).
  const jour = new Date().toISOString().slice(0, 10);
  for (const e of etat(cfg)) {
    if (!e.expire_bientot || local.lire('jeton_info', e.forge, 'alerte') === jour) continue;
    local.ecrire('jeton_info', e.forge, 'alerte', jour);
    events.emit('jeton.expiration_proche', { forge: e.forge, expire_le: e.expire_le, jours_restants: e.jours_restants }).catch(() => {});
  }
  return lus;
}

/** Le cache a-t-il besoin d'une relecture (pour la lancer sans l'attendre) ? */
const perime = (cfg = require('./config').getConfig()) => SOURCES.some((s) => {
  if (!cfg[s.champ]) return false;
  const c = lireCache(s.forge);
  return !c || c.empreinte !== empreinte(cfg[s.champ]) || Date.now() - Date.parse(c.lu_le) >= TTL_MS;
});

/**
 * À LA SAISIE, sous `secrets.expiration_obligatoire` : un nouveau jeton de forge sans date d'expiration est refusé
 * (403). Un jeton dont la forge ne dit rien (`inconnu`) passe — il sera un écart, pas un refus.
 * @param {Record<string, any>} patch @param {Record<string, any>} cfg la configuration avant écriture
 */
async function exigerExpiration(patch, cfg) {
  if (!politique.appliquee() || politique.parametre('secrets', 'expiration_obligatoire') !== true) return;
  for (const s of SOURCES) {
    const v = patch[s.champ];
    if (v == null || v === '' || v === '***' || v === cfg[s.champ]) continue;
    const candidat = { ...cfg, [s.champ]: String(v), ...(patch[s.url] ? { [s.url]: String(patch[s.url]).trim().replace(/\/+$/, '') } : {}) };
    let info = null;
    try { info = await forge.infoJeton(candidat, s.forge); } catch { info = null; }
    if (info && info.valide !== false && !info.inconnu && !info.expire_le) {
      politique.signalerRefus('jeton-sans-expiration', { forge: s.forge });
      throw Object.assign(new Error(t('err.politique.jeton-sans-expiration', { quoi: forge.label(s.forge) })), { status: 403, code: 'POLITIQUE_JETON' });
    }
  }
}

/** Les valeurs des jetons du cœur posés sur ce poste (pour les retirer d'un texte ou d'un environnement). */
function valeursCoeur() {
  let cfg = {};
  try { cfg = require('./config').configBrute(); } catch { return []; }
  return require('./coffre').SECRETS_COEUR.map((k) => String(cfg[k] || '')).filter((v) => v.length >= 8);
}

/** Un texte sans secret : les jetons du cœur par VALEUR, puis les motifs connus (`core/secrets-scan.js`). */
function expurger(texte) {
  let s = String(texte == null ? '' : texte);
  for (const v of valeursCoeur()) s = s.split(v).join(t('log.masque.jeton'));
  return require('../core/secrets-scan').expurger(s);
}

module.exports = { valeursCoeur, expurger, etat, ecarts, rafraichir, perime, exigerExpiration, PERMIS, ALERTE_JOURS };
