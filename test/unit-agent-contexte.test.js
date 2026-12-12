'use strict';
/* LA TAILLE DU CONTEXTE D'UNE SESSION D'AGENT (`agent/contexte.js`) : ce qu'on lit, et surtout ce qu'on refuse de
 * deviner. Le flux claude reprend la forme relevée sur le CLI 2.1 ; le journal copilot, les trois variantes
 * rencontrées — et un journal muet, qui ne doit rien donner. */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'contexte-'));
// eslint-disable-next-line import/order
const { suiviClaude, contexteCopilot } = require('../src/agent/contexte');

const assistant = (usage, extra = {}) => ({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-haiku-5-5', usage, content: [] }, ...extra });

test('claude : le dernier tour de l’agent principal, réponse comprise, et la limite du `result`', () => {
  const s = suiviClaude();
  assert.equal(s.valeur(), null, 'rien lu : rien à dire');
  s.lire(assistant({ input_tokens: 2, cache_creation_input_tokens: 14000, cache_read_input_tokens: 12015, output_tokens: 4 }));
  // Un sous-agent a son propre contexte : il ne compte pas.
  s.lire(assistant({ input_tokens: 900000, output_tokens: 1 }, { parent_tool_use_id: 'toolu_1' }));
  s.lire({ type: 'result', modelUsage: { 'claude-haiku-5-5': { contextWindow: 1000000 } } });
  assert.deepEqual(s.valeur(), { tokens: 26021, limite: 1000000, modele: 'claude-haiku-5-5' });
});

test('claude : un /compact ramène la taille à celle d’après', () => {
  const s = suiviClaude();
  s.lire(assistant({ input_tokens: 10, cache_read_input_tokens: 26000, output_tokens: 300 }));
  s.lire({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 26312, post_tokens: 7965 } });
  assert.equal(s.valeur().tokens, 7965);
});

function journal(lignes) {
  const home = fs.mkdtempSync(path.join(process.env.MERGERIE_DATA_DIR, 'copilot-'));
  fs.mkdirSync(path.join(home, 'session-state', 'abc'), { recursive: true });
  fs.writeFileSync(path.join(home, 'session-state', 'abc', 'events.jsonl'), lignes.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
  return home;
}

test('copilot : le dernier `session.usage_record` et sa limite, champs sous `data`', () => {
  const home = journal([
    { type: 'session.start', data: { sessionId: 'abc' } },
    { type: 'session.usage_record', data: { inputTokens: 12000, maxPromptTokens: 128000, model: 'gpt-5' } },
    'ligne illisible',
    { type: 'session.usage_record', data: { inputTokens: 34000, maxPromptTokens: 128000, model: 'gpt-5' } },
  ]);
  assert.deepEqual(contexteCopilot(home), { tokens: 34000, limite: 128000, modele: 'gpt-5' });
});

test('copilot : à défaut, `currentTokens` de l’arrêt, puis le dernier `assistant.usage` sans limite', () => {
  assert.equal(contexteCopilot(journal([{ type: 'session.shutdown', data: { currentTokens: 51000 } }])).tokens, 51000);
  assert.deepEqual(contexteCopilot(journal([{ type: 'assistant.usage', inputTokens: 8000, model: 'claude-sonnet-5-5' }])),
    { tokens: 8000, limite: null, modele: 'claude-sonnet-5-5' });
});

test('copilot : un journal muet, ou pas de journal, ne donne rien', () => {
  assert.equal(contexteCopilot(journal([{ type: 'session.shutdown', data: { modelMetrics: {} } }])), null);
  assert.equal(contexteCopilot(path.join(process.env.MERGERIE_DATA_DIR, 'nulle-part')), null);
});
