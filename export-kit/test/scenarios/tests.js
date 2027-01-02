'use strict';
/* What the tests of a "tests" step provoke: the fake agent in its `tests` genre writes a test (`ecrits`), names an
   existing one in a COUVERT block (`couvert`), or does neither, names a missing file, or fails. */
module.exports = {
  type: 'tests',
  sorties: {},
  cas: [
    { nom: 'tests written', issue: 'ecrits', agent: 'bien' },
    { nom: 'already covered', issue: 'couvert', agent: 'couvert' },
    { nom: 'agent exit 1', issue: 'echec', agent: 'code-1' },
    { nom: 'nothing written, nothing named', issue: 'echec', agent: 'rien-modifie' },
    { nom: 'covered by a file that is not there', issue: 'echec', agent: 'couvert-absent' },
    { nom: 'push refused', issue: 'echec', forge: 'push-refuse', op: 'push' },
    { nom: 'nothing', issue: 'rien', impossible: 'the exported step says `echec` when the agent neither writes a test nor names one that covers' },
  ],
};
