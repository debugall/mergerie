'use strict';
/* What the tests of a "notify" step provoke. It never fails: a webhook that answers badly is written to the
   log, and the run goes on (the transverse test "webhook down" proves it). */
module.exports = {
  type: 'sortie',
  sorties: {},
  cas: [
    { nom: 'success', issue: 'fait' },
    { nom: 'failure', issue: 'echec', impossible: 'a notification never fails: a webhook answering badly is logged and the run goes on' },
  ],
};
