'use strict';
/* What the tests of a "verification" step provoke. The verdict comes from the fake verifier command
   (`test/faux-verificateur.js`), whose mode is set per side and per call: `verif: { base, branche }` is the mode of
   the RED side (the other sides green), tried as many times as `essais`. `si: 'base'`: only on a step that plays the
   base side. `quand`: the step's parameters for which an impossible case applies. */
module.exports = {
  type: 'verification',
  sorties: {},
  cas: [
    { nom: 'green', issue: 'vert' },
    { nom: 'base already red', issue: 'base_cassee', verif: { base: 'ko' }, si: 'base' },
    { nom: 'base red on a branch-only step', issue: 'base_cassee', impossible: 'the step only plays the branch side: nothing can say the base is broken', quand: { cotes: 'branche' } },
    { nom: 'branch red', issue: 'branche_cassee', verif: { branche: 'ko' } },
    { nom: 'command time limit', issue: 'branche_cassee', verif: { branche: 'delai' }, delai: 4 },
    { nom: 'a command removes its work tree', issue: 'echec', verif: { branche: 'supprime' } },
  ],
};
