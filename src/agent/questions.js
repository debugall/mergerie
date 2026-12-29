'use strict';
/* Protocole « l'IA pose une question » (ask → stop → resume).
 *
 * Calque le bloc <<<FINDINGS>>> du pipeline de review : mêmes garde-fous (extraction par
 * délimiteurs, JSON strict, troncature, tolérance au malformé). Quand l'option est active,
 * on injecte l'INSTRUCTION dans le prompt ; en fin de session, on PARSE le bloc éventuel.
 */

const { nonceRun } = require('../core/nonfiable');
const { t } = require('../core/i18n');

const MAX_QUESTIONS = 5;

/* Consigne ajoutée au prompt quand la session autorise les questions. Le bloc porte le nonce du
   RUN (plan_secure.md, lot D, point 1) : une donnée qui en contiendrait un exemplaire tout formé
   ne connaît pas ce nonce et n'est donc jamais lue comme la sortie du run courant. On demande à
   l'agent de s'arrêter AVANT d'implémenter la partie ambiguë, pour minimiser le travail perdu (§8). */
const questionsInstruction = (nonce, { sansRepondre = false } = {}) => `

---
${t('task.questions.instruction', { nonce, arret: t(sansRepondre ? 'task.questions.arret-sans-repondre' : 'task.questions.arret') })}`;

/* Extrait et valide le bloc PORTANT LE NONCE DU RUN. Renvoie un tableau de questions normalisées,
   ou null si absent / malformé (dans ce cas l'appelant traite la sortie comme un résultat
   standard, sans bloquer). Un bloc au mauvais nonce — ou sans nonce du tout — est ignoré comme
   s'il n'existait pas : c'est la même donnée qui aurait pu le fabriquer. */
function parseQuestions(text, nonce) {
  if (!nonce) return null;
  const s = String(text || '');
  const m = s.match(new RegExp(`<<<QUESTIONS ${nonce}\\s*([\\s\\S]*?)\\s*QUESTIONS ${nonce}>>>`));
  if (!m) return null;
  let arr;
  try { arr = JSON.parse(m[1].trim()); } catch { return null; }
  if (!Array.isArray(arr) || !arr.length) return null;

  const out = [];
  for (let i = 0; i < arr.length && out.length < MAX_QUESTIONS; i += 1) {
    const q = arr[i] || {};
    const question = String(q.question || '').trim();
    if (!question) continue; // une entrée sans question est ignorée
    let options = null;
    if (Array.isArray(q.options) && q.options.length) {
      options = q.options
        .map((o) => ({ value: String((o && o.value) ?? '').trim(), label: String((o && o.label) ?? '').trim() }))
        .filter((o) => o.value && o.label);
      if (!options.length) options = null;
    }
    out.push({
      id: String(q.id || `q${out.length + 1}`).trim() || `q${out.length + 1}`,
      question,
      context: String(q.context || '').trim(),
      options,
      answer: null,
    });
  }
  return out.length ? out : null;
}

// Construit l'instruction de reprise à partir des questions + réponses de l'utilisateur (§7).
function buildAnswerInstruction(questions) {
  const lines = (questions || [])
    .filter((q) => q && q.answer != null && String(q.answer).trim())
    .map((q) => `- ${q.question} → ${String(q.answer).trim()}`);
  return [
    t('task.questions.reponses'),
    ...lines,
    '',
    t('task.questions.poursuis'),
  ].join('\n');
}

/* En dry-run, l'agent « simule » ce bloc au premier passage quand la session autorise les
   questions : c'est ce qui permet d'exercer tout le flux ask → attente → réponses → reprise
   sans agent installé — pour les trois saveurs de session, qui partagent donc ce décor. Le nonce
   simulé est celui que `questionsInstruction` a posé dans le prompt de CE run. */
const dryrunQuestions = (nonce) => `${t('task.questions.dryrun.intro')}
<<<QUESTIONS ${nonce}
${JSON.stringify([
    { id: 'q1', question: t('task.questions.dryrun.q1'), context: t('task.questions.dryrun.q1-ctx'), options: [{ value: 'decorator', label: t('task.questions.dryrun.q1-a') }, { value: 'middleware', label: t('task.questions.dryrun.q1-b') }] },
    { id: 'q2', question: t('task.questions.dryrun.q2'), context: t('task.questions.dryrun.q2-ctx'), options: null },
  ])}
QUESTIONS ${nonce}>>>`;

module.exports = {
  questionsInstruction, MAX_QUESTIONS, parseQuestions, buildAnswerInstruction, dryrunQuestions, nonceRun,
};
