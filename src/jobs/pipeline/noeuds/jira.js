'use strict';
/* JIRA : lire un ticket, changer son statut, commenter (`integrations/jira`). Chaque nœud coûte un ou deux appels
   (lire : le ticket puis ses commentaires ; statut : les transitions puis le passage ; commenter : un envoi),
   comptés et annoncés à l'enregistrement.
   Instantané : la réponse donne `fait` ou `echec`. */
const { t } = require('../../../core/i18n');
const { getConfig } = require('../../../data/config');
const jira = require('../../../integrations/jira');
const demoMode = require('../../../demo/mode');

const ECRIT = ['statut', 'commenter'];
const normal = (s) => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

module.exports = {
  type: 'jira',
  famille: 'operation',
  champs: [
    { cle: 'variante', type: 'choix', choix: ['lire', 'statut', 'commenter'], defaut: 'statut', obligatoire: true },
    { cle: 'cle_ticket', type: 'texte' },
    { cle: 'statut', type: 'texte', visibleSi: { cle: 'variante', vaut: 'statut' }, obligatoire: true },
    { cle: 'texte', type: 'texte_long', visibleSi: { cle: 'variante', vaut: 'commenter' }, obligatoire: true },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }, { cle: 'ticket', type: 'ticket' }],
  sorties: [{ cle: 'ticket', type: 'ticket' }, { cle: 'perimetre', type: 'perimetre' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['merge_request', 'jira', 'sortie'], avant: [], guide: 'jira' },
  ecritDehors: (params) => ECRIT.includes(params.variante),
  // Le budget : ce que ce nœud coûte en appels à Jira.
  // Lire = le ticket puis ses commentaires ; statut = les transitions possibles puis le passage ; commenter = un envoi.
  appels: (params) => (params.variante === 'commenter' ? 1 : 2),

  async demarrer(ctx, entrees, params) {
    const cle = String(params.cle_ticket || (entrees.ticket && entrees.ticket.key) || '').trim().toUpperCase();
    if (!cle) return { issue: 'echec', sorties: {}, raison: t('pl.err.ticket-requis') };
    const cfg = getConfig();
    try {
      if (demoMode.isDemo()) return { issue: 'fait', sorties: { ticket: entrees.ticket || { key: cle, summary: '', context: cle } }, lien: { genre: 'ticket', id: cle } };
      if (params.variante === 'lire') {
        const issue = await jira.fetchIssue(cfg, cle);
        const { context } = jira.demandeTicket(issue);
        return { issue: 'fait', sorties: { ticket: { key: issue.key, summary: issue.summary || '', context: context || '' } }, lien: { genre: 'ticket', id: cle } };
      }
      if (params.variante === 'commenter') {
        await jira.addComment(cfg, cle, String(params.texte || ''));
        ctx.journal(t('pl.log.jira-commente', { cle }));
      } else {
        const voulu = normal(params.statut);
        const possibles = await jira.transitions(cfg, cle);
        const tr = possibles.find((x) => normal(x.to && x.to.name) === voulu || normal(x.name) === voulu);
        if (!tr) throw new Error(t('pl.err.transition-impossible', { cle, statut: String(params.statut), possibles: possibles.map((x) => (x.to && x.to.name) || x.name).join(', ') || '—' }));
        await jira.transitionIssue(cfg, cle, tr.id);
        ctx.journal(t('pl.log.jira-statut', { cle, statut: String(params.statut) }));
      }
      return { issue: 'fait', sorties: { ticket: entrees.ticket || { key: cle, summary: '', context: cle } }, lien: { genre: 'ticket', id: cle } };
    } catch (e) {
      return { issue: 'echec', sorties: {}, raison: String(e.message).split('\n')[0], lien: { genre: 'ticket', id: cle } };
    }
  },
  etat: () => ({ etat: 'en_cours' }),
};
