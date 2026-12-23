'use strict';
/* LE « RETOUR DE L'IA » D'UNE SESSION COPILOT NE GARDE QUE SA RÉPONSE FINALE. En `--output-format json`, Copilot CLI
 * émet un événement par ligne ; ses messages intermédiaires et ses lignes d'outil vont au journal, pas au retour. Un
 * bloc de protocole émis en cours de route est gardé ; une sortie qui n'est pas en événements est rendue brute.
 * Les événements ci-dessous ont la forme de ceux du CLI (1.0.x) ; leur contenu est inventé. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { lecteur } = require('../src/agent/sortie-copilot');

const ev = (type, data = {}) => JSON.stringify({ type, data, id: 'x', timestamp: '2026-01-01T00:00:00Z' });
const lire = (lignes) => {
  const journal = [];
  const l = lecteur((x) => journal.push(x));
  const brut = lignes.join('\n');
  for (const x of lignes) l.ligne(x);
  return { texte: l.texte(brut), journal };
};

test('la réponse finale seule ; les messages intermédiaires et les outils vont au journal', () => {
  const { texte, journal } = lire([
    ev('session.start', { sessionId: 's' }),
    ev('user.message', { content: 'Ajoute la route' }),
    ev('assistant.message', { content: 'Je regarde d’abord le routeur.', toolRequests: [{ toolCallId: 'a' }] }),
    ev('tool.execution_start', { toolCallId: 'a', toolName: 'bash', toolTitle: 'Shell', arguments: { command: 'grep -n route src/router.ts' } }),
    ev('tool.execution_complete', { toolCallId: 'a', success: true, result: { content: '12: route' } }),
    ev('assistant.message', { content: '', toolRequests: [{ toolCallId: 'b' }] }),
    ev('tool.execution_start', { toolCallId: 'b', toolName: 'edit', toolTitle: 'Edit', arguments: { path: 'src/router.ts' } }),
    ev('tool.execution_complete', { toolCallId: 'b', success: false, error: { message: 'fichier verrouillé' } }),
    ev('assistant.message_start', { messageId: 'm', phase: 'final_answer' }),
    ev('assistant.message', { content: 'J’ai ajouté la route GET.\n\n- Routeur : nouvelle entrée.', phase: 'final_answer' }),
    ev('result', {}),
  ]);
  assert.equal(texte, 'J’ai ajouté la route GET.\n\n- Routeur : nouvelle entrée.');
  assert.ok(journal.includes('Je regarde d’abord le routeur.'), 'le message intermédiaire reste au journal');
  assert.ok(journal.includes('» Shell grep -n route src/router.ts'));
  assert.ok(journal.includes('» Edit src/router.ts'));
  assert.ok(journal.includes('✗ fichier verrouillé'), 'un outil en échec se dit');
  assert.ok(!journal.some((x) => /session\.start|user\.message/.test(x)), 'les événements de service ne s’affichent pas');
});

test('sans phase finale : le dernier message non vide', () => {
  const { texte } = lire([ev('assistant.message', { content: 'Premier.' }), ev('assistant.message', { content: 'Dernier.' }), ev('assistant.message', { content: '' })]);
  assert.equal(texte, 'Dernier.');
});

test('un bloc de protocole émis avant la réponse finale est gardé, une seule fois', () => {
  const bloc = '<<<AGENT n1\nquestion | Quelle base ?\nAGENT n1>>>';
  const { texte } = lire([
    ev('assistant.message', { content: `Une question d’abord.\n${bloc}` }),
    ev('assistant.message', { content: 'Je m’arrête là.', phase: 'final_answer' }),
  ]);
  assert.equal(texte, `Je m’arrête là.\n\n${bloc}`);
  const repete = lire([ev('assistant.message', { content: bloc }), ev('assistant.message', { content: `Fini.\n${bloc}`, phase: 'final_answer' })]);
  assert.equal(repete.texte, `Fini.\n${bloc}`, 'déjà dans la réponse finale : pas en double');
});

test('une sortie qui n’est pas en événements est rendue brute, comme avant', () => {
  const { texte, journal } = lire(['Fait.', 'Deux fichiers modifiés.']);
  assert.equal(texte, 'Fait.\nDeux fichiers modifiés.');
  assert.deepEqual(journal, ['Fait.', 'Deux fichiers modifiés.']);
});
