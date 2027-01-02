'use strict';
/* What the tests of a "diagnostic" step provoke: the fake agent in its `diag` genre fixes the branch (`corrige`) or
   changes nothing, or fails. The step reads the red verification upstream, so it is reached through one. */
const FOLDED = 'the exported diagnostic fixes the branch or fails: the cause it reads (base, environment, flaky) is written in the reason of `echec`';
module.exports = {
  type: 'diagnostic',
  sorties: {},
  cas: [
    { nom: 'fixed', issue: 'corrige', agent: 'bien' },
    { nom: 'agent exit 1', issue: 'echec', agent: 'code-1' },
    { nom: 'nothing changed, the base is the cause', issue: 'echec', agent: 'rien-modifie' },
    { nom: 'push refused', issue: 'echec', forge: 'push-refuse', op: 'push' },
    { nom: 'cause branche, read only', issue: 'branche', impossible: FOLDED },
    { nom: 'cause base', issue: 'base', impossible: FOLDED },
    { nom: 'cause environment', issue: 'environnement', impossible: FOLDED },
    { nom: 'flaky', issue: 'instable', impossible: FOLDED },
    { nom: 'unknown cause', issue: 'inconnu', impossible: FOLDED },
  ],
};
