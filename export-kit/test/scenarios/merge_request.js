'use strict';
/* What the tests of a "merge request" step provoke: the forge refuses the operation of the variant. */
module.exports = {
  type: 'merge_request',
  sorties: {},
  cas: [
    { nom: 'success', issue: 'fait' },
    { nom: 'forge refuses ready', issue: 'echec', forge: 'prete-500', op: 'prete', variantes: ['prete'] },
    { nom: 'forge refuses the merge request', issue: 'echec', forge: 'mr-500', op: 'creer', variantes: ['ouvrir'] },
    { nom: 'forge refuses the comment', issue: 'echec', forge: 'commentaire-500', op: 'commentaire', variantes: ['commenter'] },
  ],
};
