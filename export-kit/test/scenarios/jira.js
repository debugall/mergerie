'use strict';
/* What the tests of a "Jira" step provoke: Jira refuses the operation of the variant. */
module.exports = {
  type: 'jira',
  sorties: {},
  cas: [
    { nom: 'success', issue: 'fait' },
    { nom: 'status not reachable', issue: 'echec', jira: 'transition-absente', op: 'transition', variantes: ['statut'] },
    { nom: 'ticket not found', issue: 'echec', jira: 'ticket-404', op: 'lecture', variantes: ['lire'] },
    { nom: 'comment refused', issue: 'echec', jira: 'commentaire-500', op: 'jcommentaire', variantes: ['commenter'] },
  ],
};
