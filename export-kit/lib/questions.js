'use strict';
/* The agent asks questions: an instruction added to the prompt, with a nonce drawn for the pass; the block read
   back; the answers turned into the instruction of the next pass. A missing block, invalid JSON, an empty array
   or the wrong nonce: no question — the output is treated as a result. */
const { extract } = require('./blocs');
const { t } = require('./textes');

const MAX_QUESTIONS = 5;

const instruction = (n) => `\n\n---\n${t('prompt.questions', { nonce: n })}`;

function parse(text, n) {
  const { block } = extract(text, 'QUESTIONS', n);
  if (block == null) return null;
  let arr;
  try { arr = JSON.parse(block); } catch { return null; }
  if (!Array.isArray(arr) || !arr.length) return null;
  const out = [];
  for (const q of arr) {
    if (out.length >= MAX_QUESTIONS) break;
    const question = String((q && q.question) || '').trim();
    if (!question) continue;
    let options = null;
    if (Array.isArray(q.options) && q.options.length) {
      options = q.options.map((o) => ({ value: String((o && o.value) ?? '').trim(), label: String((o && o.label) ?? '').trim() })).filter((o) => o.value && o.label);
      if (!options.length) options = null;
    }
    out.push({ id: String(q.id || `q${out.length + 1}`).trim() || `q${out.length + 1}`, question, context: String(q.context || '').trim(), options });
  }
  return out.length ? out : null;
}

/* `answers`: { <id>: <answer> }. An option's value is shown with its label. */
function answersInstruction(questions, answers) {
  const lines = (questions || []).map((q) => {
    const raw = answers && answers[q.id] != null ? String(answers[q.id]).trim() : '';
    const opt = (q.options || []).find((o) => o.value === raw);
    return `- ${q.question} → ${opt ? `${opt.label} (${opt.value})` : raw}`;
  });
  return [t('prompt.answers'), ...lines, '', t('prompt.answers-go-on')].join('\n');
}

module.exports = { instruction, parse, answersInstruction, MAX_QUESTIONS };
