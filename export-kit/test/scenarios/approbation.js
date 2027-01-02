'use strict';
/* What the tests of an "approval" step provoke: the answer written in `reponses.json` after the exit with code 3
   (or posted from the page), `oui` or `non`. It never fails: anything else is asked again. */
module.exports = {
  type: 'approbation',
  sorties: {},
  cas: [
    { nom: 'yes', issue: 'continuer', reponse: 'oui' },
    { nom: 'no', issue: 'refuser', reponse: 'non' },
  ],
};
