'use strict';
/* What the tests of a "review" step provoke: the note and the counts of findings are set by the fake agent
   (`note=<n>+bloquants=<k>`), so a condition on them is driven both ways. */
module.exports = {
  type: 'review',
  sorties: { note: 'nombre', bloquants: 'nombre', majeurs: 'nombre', mineurs: 'nombre' },
  cas: [
    { nom: 'success', issue: 'fait' },
    { nom: 'no verdict', issue: 'echec', agent: 'sans-verdict' },
    { nom: 'truncated verdict', issue: 'echec', agent: 'tronque' },
    { nom: 'agent exit 1', issue: 'echec', agent: 'code-1' },
    { nom: 'nested repository left', issue: 'echec', agent: 'imbrique', attendu: ['journal=imbrique'] },
  ],
};
