'use strict';
/* DIAGNOSTIC: a new coding pass on the branches, whose prompt carries what went red — the verifier, the command,
   and the end of its output (masked, framed as data). The agent says why it breaks in a DIAGNOSTIC block at the
   pass's nonce (`cause: branche | base | environnement | instable`, `preuve: …`) and, when the branch is the cause,
   fixes it; the program commits and pushes.
   Outcomes: `corrige` (the agent changed the branch: committed and pushed), `echec` (no failing verification
   upstream, the agent failed, or it changed nothing — its cause, when it gave one, is in the reason).
   Outputs: cause, preuve, perimetre. */
const { untrusted, withPreamble } = require('../lib/donnees');
const { nonce, extract } = require('../lib/blocs');
const { current } = require('../lib/deroule');
const { mask } = require('../lib/journal');
const { t } = require('../lib/textes');
const { workOnBranches, outcome, rules, cap } = require('./coder');

const CAUSES = ['branche', 'base', 'environnement', 'instable'];

/* The first red verification among those given (the outputs of the verification steps that lead here). */
const redOf = (failures) => (failures || []).find((f) => f && f.verdict && f.verdict.ok === false) || null;

/* The DIAGNOSTIC block at this nonce: `{ cause, preuve }`, the cause one of CAUSES or `inconnu`. */
function readDiagnosis(text, n) {
  const { block } = extract(text, 'DIAGNOSTIC', n);
  if (block == null) return { cause: 'inconnu', preuve: '' };
  const field = (name) => ((block.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'mi')) || [])[1] || '').trim();
  const raw = field('cause').toLowerCase();
  return { cause: CAUSES.find((c) => raw.startsWith(c)) || 'inconnu', preuve: mask(field('preuve')).slice(0, 1000) };
}

function diagnosisPrompt(red, n) {
  const v = red.verdict;
  return withPreamble([
    rules('diagnostic.md'),
    t('diag.intro', { name: v.verificateur || '?', command: v.commande || '?', repo: v.depot || '?' }),
    untrusted(`output of ${v.verificateur || 'verifier'}`, mask(v.extrait_log || red.extrait_log || '')) || t('diag.no-output'),
  ].filter(Boolean).join('\n\n')) + `\n\n---\n${t('prompt.diagnostic', { nonce: n })}`;
}

async function diagnose({ perimeter, failures = [] } = {}) {
  const { step } = current();
  const red = redOf(failures);
  if (!red) throw new Error(t('diag.no-failure'));
  const n = nonce();
  let found = { cause: 'inconnu', preuve: '' };
  const { r, summary } = await workOnBranches({
    perimeter,
    basePrompt: diagnosisPrompt(red, n),
    message: t('diag.commit', { name: red.verdict.verificateur || step.key }),
    nothing: ({ output }) => {
      found = readDiagnosis(output, n);
      throw new Error(t('diag.nothing', { cause: found.cause }));
    },
  });
  // The cause of the first pass that gave one (a pass that fixed gave its block too).
  if (found.cause === 'inconnu') found = readDiagnosis(summary, n);
  const o = outcome(r, summary);
  return {
    issue: o.issue === 'fait' ? 'corrige' : 'echec',
    ...(o.reason ? { reason: o.reason } : {}),
    outputs: { cause: found.cause, preuve: found.preuve, perimetre: o.outputs.perimetre, resume: cap(o.outputs.resume, 4000) },
    link: o.link,
  };
}

module.exports = diagnose;
module.exports.readDiagnosis = readDiagnosis;
