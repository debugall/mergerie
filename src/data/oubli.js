'use strict';
/* « OUBLIER CE POSTE » (secu_action_plan.md, P8, action 7) : Réglages → Sécurité, ou `mergerie secrets purge`.
 *
 * Efface ce qui donne accès à quelque chose depuis ce poste : tout ce que liste `secrets-poste.js` (jetons, variables
 * d'agent et de vérificateur, secrets des plugins), le coffre (et sa 2FA), le secret des nonces de protocole. Le
 * jeton local, lui, est renouvelé par le serveur (`jetonlocal.js`, son seul écrivain). Rend la liste des jetons à
 * RÉVOQUER CÔTÉ FORGE, avec leurs liens : effacer ici ne les rend pas inutilisables ailleurs.
 *
 * Irréversible : la phrase tapée en est la preuve. Refusé pendant un job (l'appelant le vérifie : un agent en cours
 * verrait ses blocs rejetés, son nonce n'ayant plus de secret). Le travail (reviews, notes, sessions) reste. */
const fs = require('node:fs');
const db = require('../db');
const { t } = require('../core/i18n');
const politique = require('../core/politique');
const events = require('../core/events');
const coffre = require('./coffre');

const PHRASES = ['oublier ce poste', 'forget this workstation'];

/* Où révoquer chaque jeton, avec un lien direct. */
function aRevoquer(cfg, plugins) {
  const out = [];
  const base = (u, d) => String(u || d).trim().replace(/\/+$/, '');
  if (cfg.access_token) out.push({ quoi: 'GitLab', url: `${base(cfg.gitlab_url, 'https://gitlab.com')}/-/user_settings/personal_access_tokens` });
  if (cfg.github_token) {
    const g = base(cfg.github_url, 'https://github.com');
    out.push({ quoi: 'GitHub', url: `${/api\.github\.com|^https?:\/\/github\.com$/.test(g) ? 'https://github.com' : g}/settings/tokens` });
  }
  if (cfg.jira_token) out.push({ quoi: 'Jira', url: 'https://id.atlassian.com/manage-profile/security/api-tokens' });
  if (cfg.confluence_token) out.push({ quoi: 'Confluence', url: 'https://id.atlassian.com/manage-profile/security/api-tokens' });
  for (const p of plugins) out.push({ quoi: `plugin ${p}`, url: null });
  return out;
}

/**
 * Efface tout. `phrase` : « oublier ce poste » / « forget this workstation ».
 * @returns {{ revoquer: { quoi: string, url: string|null }[] }}
 */
function oublier(phrase) {
  if (!PHRASES.includes(String(phrase || '').trim().toLowerCase())) {
    throw Object.assign(new Error(t('err.politique.oubli-phrase', { phrase: t('settings.security.forget-phrase') })), { status: 400, code: 'OUBLI_PHRASE' });
  }
  // Ce qui était posé, AVANT d'effacer : coffre ouvert, ses jetons ; fermé, ceux de `local_config` (vides).
  const cfg = require('./config').configBrute();
  const plugins = db.prepare('SELECT DISTINCT plugin FROM plugin_secret').all().map((r) => r.plugin);
  const revoquer = aRevoquer(cfg, plugins);
  const { noms } = require('./secrets-poste').effacer(db);
  coffre.effacer();
  // Ni Mergerie ni la forge ne les émettent : on dit lesquels changer, là où ils ont été créés.
  if (noms.agent.length) revoquer.push({ quoi: `variables d'agent : ${noms.agent.join(', ')}`, url: null });
  if (noms.verificateurs.length) revoquer.push({ quoi: t('settings.oubli.variables-verificateur', { noms: noms.verificateurs.join(', ') }), url: null });
  const secret = require('../core/protocolesecret');
  try { fs.rmSync(secret.FICHIER, { force: true }); } catch { /* déjà parti */ }
  secret.oublier();
  // Les pages libérées gardaient l'ancien contenu : VACUUM réécrit le fichier.
  try { db.exec('VACUUM'); } catch { /* base occupée : les pages seront réutilisées */ }
  events.emit('poste.oubli', { revoquer: revoquer.map((r) => r.quoi), politique: politique.appliquee() }).catch(() => {});
  return { revoquer };
}

module.exports = { oublier, aRevoquer, PHRASES };
