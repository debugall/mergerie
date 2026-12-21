'use strict';
/* CE QUI, DANS UNE BASE MERGERIE, DONNE ACCÈS À QUELQUE CHOSE (P8) — une seule liste, pour la sauvegarde sous politique
 * (appliquée à la COPIE) et pour « Oublier ce poste » (appliquée à la base vivante) :
 * - les jetons du cœur (`local_config` : forges, Jira, Confluence) ;
 * - les variables d'environnement des agents (`local_config.agent_env`, `agent_cli.env` : une clé d'API s'y pose) ;
 * - les secrets des plugins (`plugin_secret`) ;
 * - les valeurs des variables de vérificateur (`local_state`, `verifier_env` : `NPM_TOKEN`, `DATABASE_URL`…) ;
 * - le cache des droits des jetons (`local_state`, `jeton_info` : des empreintes, pas des valeurs — effacé quand même).
 * Le coffre n'y est pas : chiffré, il suit sa propre règle. Une table absente (base ancienne) est passée.
 * Un secret de plus quelque part dans le schéma ? Il s'ajoute ICI. */
const { SECRETS_COEUR } = require('./coffre');

/**
 * Efface, sur la base donnée, et dit ce qui a été retiré (des NOMS, jamais des valeurs).
 * @param {import('better-sqlite3').Database} base
 * @returns {{ retires: string[], noms: { agent: string[], verificateurs: string[] } }}
 */
function effacer(base) {
  const retires = [];
  const noms = { agent: [], verificateurs: [] };
  const essayer = (fn) => { try { fn(); } catch (e) { if (!/no such (table|column)/.test(e.message)) throw e; } };
  const nomsEnv = (texte) => String(texte || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => l.slice(0, Math.max(0, l.indexOf('=')))).filter(Boolean);
  essayer(() => {
    const l = base.prepare('SELECT * FROM local_config WHERE id = 1').get() || {};
    for (const k of SECRETS_COEUR) if (l[k]) retires.push(k);
    if (l.agent_env) { retires.push('agent_env'); noms.agent.push(...nomsEnv(l.agent_env)); }
    base.prepare(`UPDATE local_config SET ${[...SECRETS_COEUR, 'agent_env'].map((k) => `${k} = ''`).join(', ')} WHERE id = 1`).run();
  });
  essayer(() => {
    const clis = base.prepare("SELECT name, env FROM agent_cli WHERE env != ''").all();
    for (const c of clis) { retires.push(`agent_cli.env (${c.name})`); noms.agent.push(...nomsEnv(c.env)); }
    base.prepare("UPDATE agent_cli SET env = ''").run();
  });
  essayer(() => {
    const n = base.prepare('SELECT COUNT(*) AS n FROM plugin_secret').get().n;
    if (n) retires.push(`plugin_secret (${n})`);
    base.prepare('DELETE FROM plugin_secret').run();
  });
  essayer(() => {
    const v = base.prepare("SELECT DISTINCT key FROM local_state WHERE kind = 'verifier_env'").all().map((r) => r.key);
    if (v.length) { retires.push(`verifier_env (${v.length})`); noms.verificateurs.push(...v); }
    base.prepare("DELETE FROM local_state WHERE kind IN ('verifier_env', 'jeton_info')").run();
  });
  noms.agent = [...new Set(noms.agent)];
  noms.verificateurs = [...new Set(noms.verificateurs)];
  return { retires, noms };
}

module.exports = { effacer };
