'use strict';
/* LA TAILLE DU CONTEXTE D'UNE SESSION D'AGENT — ce qu'elle pèse au dernier tour, et sa limite.
 *
 * C'est ce qui dit quand compacter : la session d'un projet s'allonge de suivi en suivi, et
 * l'estimation affichée sur la carte (prompt + réponse de chaque passe) n'en dit rien. Les deux
 * backends le savent, chacun à sa façon ; ce module le lit sans rien deviner — une valeur qu'on
 * ne trouve pas reste `null`, et l'écran ne montre alors pas de jauge plutôt qu'un chiffre faux.
 *
 * CLAUDE (flux `stream-json`, vérifié sur le CLI 2.1) : chaque message `assistant` de l'agent
 * principal porte `message.usage` ; le contexte envoyé à ce tour est `input_tokens` +
 * `cache_read_input_tokens` + `cache_creation_input_tokens`, et sa réponse (`output_tokens`) en
 * fait partie au tour suivant. La limite vient du `result` : `modelUsage[modèle].contextWindow`.
 * Un `/compact` émet `compact_boundary`, dont `compact_metadata.post_tokens` est la nouvelle taille.
 * Les messages d'un sous-agent (`parent_tool_use_id`) ont leur propre contexte : ignorés.
 *
 * COPILOT (journal `<COPILOT_HOME>/session-state/<id>/events.jsonl`, format non documenté) : le
 * dernier `session.usage_record` (`inputTokens`, limite `maxPromptTokens`), sinon `currentTokens`
 * de `session.shutdown`, sinon le dernier `assistant.usage` (`inputTokens`, cache compris) — les
 * champs cherchés sous `data` comme à la racine. Rien de tout ça : pas de jauge.
 */
const fs = require('fs');
const path = require('path');

const nombre = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Un accumulateur pour le flux claude : `lire(ev)` à chaque événement, `valeur()` à la fin. */
function suiviClaude() {
  let tokens = null; let modele = null; let limite = null;
  return {
    lire(ev) {
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'assistant' && !ev.parent_tool_use_id && ev.message && ev.message.usage) {
        const u = ev.message.usage;
        const entree = (nombre(u.input_tokens) || 0) + (nombre(u.cache_read_input_tokens) || 0) + (nombre(u.cache_creation_input_tokens) || 0);
        if (entree > 0) tokens = entree + (nombre(u.output_tokens) || 0);
        if (ev.message.model) modele = String(ev.message.model);
      } else if (ev.type === 'system' && ev.subtype === 'compact_boundary' && ev.compact_metadata) {
        const apres = nombre(ev.compact_metadata.post_tokens);
        if (apres != null) tokens = apres;
      } else if (ev.type === 'result' && ev.modelUsage && typeof ev.modelUsage === 'object') {
        const m = (modele && ev.modelUsage[modele]) || Object.values(ev.modelUsage)[0];
        if (m && nombre(m.contextWindow)) limite = m.contextWindow;
      }
    },
    valeur: () => (tokens == null ? null : { tokens, limite, modele }),
  };
}

const champ = (ev, ...noms) => {
  for (const o of [ev && ev.data, ev]) {
    if (!o || typeof o !== 'object') continue;
    for (const n of noms) if (nombre(o[n]) != null) return o[n];
  }
  return null;
};
const modeleDe = (ev) => (ev && ((ev.data && ev.data.model) || ev.model)) || null;

/** Le contexte d'une session copilot, lu dans le journal le plus récent de son home isolé. */
function contexteCopilot(home) {
  const racine = path.join(String(home || ''), 'session-state');
  let fichier = null; let recent = -1;
  try {
    for (const nom of fs.readdirSync(racine)) {
      const candidats = [path.join(racine, nom, 'events.jsonl'), path.join(racine, nom)];
      for (const c of candidats) {
        try {
          const st = fs.statSync(c);
          if (st.isFile() && c.endsWith('.jsonl') && st.mtimeMs > recent) { recent = st.mtimeMs; fichier = c; }
        } catch { /* absent */ }
      }
    }
  } catch { return null; }
  if (!fichier) return null;
  let lignes;
  try { lignes = fs.readFileSync(fichier, 'utf8').split('\n'); } catch { return null; }
  let record = null; let arret = null; let usage = null;
  for (const l of lignes) {
    if (!l.trim()) continue;
    let ev;
    try { ev = JSON.parse(l); } catch { continue; }
    if (ev.type === 'session.usage_record' && champ(ev, 'inputTokens') != null) record = ev;
    else if (ev.type === 'session.shutdown' && champ(ev, 'currentTokens') != null) arret = ev;
    else if (ev.type === 'assistant.usage' && champ(ev, 'inputTokens') != null) usage = ev;
    else if (ev.type === 'session.compaction_complete') { record = null; usage = null; arret = null; }
  }
  if (record) return { tokens: champ(record, 'inputTokens'), limite: champ(record, 'maxPromptTokens'), modele: modeleDe(record) };
  if (arret) return { tokens: champ(arret, 'currentTokens'), limite: champ(arret, 'maxPromptTokens', 'contextWindow'), modele: modeleDe(arret) };
  if (usage) return { tokens: champ(usage, 'inputTokens'), limite: null, modele: modeleDe(usage) };
  return null;
}

module.exports = { suiviClaude, contexteCopilot };
