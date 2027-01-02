'use strict';
/* APPROVAL: the run stops on « your turn » (`a_toi`) with the step's text and what there is to review, and waits
   for a yes or a no — in the terminal, in the page (`--ui`), or, with neither, in `etat/<id>/reponses.json`
   (`{ "decision": "oui" }` or `"non"`) after an exit with code 3 and `--reprendre`. Nothing else is taken: an
   answer that is not a yes or a no is asked again.
   Outcomes: `continuer` (yes), `refuser` (no). Outputs: perimetre (the one received), commentaire. */
const { current, ask } = require('../lib/deroule');
const { log, mask } = require('../lib/journal');
const { t } = require('../lib/textes');

const YES = ['oui', 'yes', 'o', 'y'];
const NO = ['non', 'no', 'n'];
/* `oui`, `non`, or null for anything else. */
function decisionOf(answers) {
  const d = answers && answers.decision;
  if (typeof d !== 'string') return null;
  const raw = d.trim().toLowerCase();
  if (YES.includes(raw)) return 'oui';
  if (NO.includes(raw)) return 'non';
  return null;
}

async function approve({ text = '', review = '', perimeter = [] } = {}) {
  const { step } = current();
  const question = {
    id: 'decision',
    question: String(text || '').trim() || t('approval.default'),
    context: String(review || '').trim(),
    options: [{ value: 'oui', label: t('approval.yes') }, { value: 'non', label: t('approval.no') }],
  };
  const answers = await ask([question], { node: step.key, approval: true, valid: (a) => decisionOf(a) != null });
  const yes = decisionOf(answers) === 'oui';
  log(t(yes ? 'approval.accepted' : 'approval.refused', { key: step.key }));
  return {
    issue: yes ? 'continuer' : 'refuser',
    outputs: { perimetre: perimeter || [], commentaire: mask(String((answers && answers.commentaire) || '')).slice(0, 2000) },
  };
}

module.exports = approve;
module.exports.decisionOf = decisionOf;
