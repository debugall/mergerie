'use strict';
/* What the tests of a "codage" step provoke. `sorties`: the outputs a condition can read and the fakes can set
   (none: the summary is the agent's prose). `cas`: one test per failure, on the shortest path to the step.
   `agent`: the fake agent's mode for this step; `forge` / `jira`: a failure of the fakes, aimed at the n-th
   operation of kind `op`; `si`: only when the step does that (`push`, `mr`, `questions`); `apresPush`: the
   failure comes after the branch was pushed (the commit is on the forge). */
module.exports = {
  type: 'codage',
  sorties: {},
  cas: [
    { nom: 'success', issue: 'fait' },
    { nom: 'agent exit 1', issue: 'echec', agent: 'code-1' },
    { nom: 'nested repository left', issue: 'echec', agent: 'imbrique', attendu: ['journal=imbrique'] },
    { nom: 'gitlink committed by the agent', issue: 'echec', agent: 'commit-gitlink', attendu: ['journal=imbrique'] },
    { nom: 'agent time limit', issue: 'echec', agent: 'delai', env: { AGENT_DELAI_S: '2' } },
    { nom: 'nothing changed', issue: 'echec', agent: 'rien-modifie' },
    { nom: 'push refused', issue: 'echec', forge: 'push-refuse', op: 'push', si: 'push' },
    { nom: 'merge request refused', issue: 'echec', forge: 'mr-500', op: 'creer', si: 'mr', apresPush: true },
  ],
};
