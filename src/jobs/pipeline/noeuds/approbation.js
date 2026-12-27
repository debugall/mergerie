'use strict';
/* APPROBATION : s'arrête sur « À toi » avec un texte et ce qu'il y a à relire ; la réponse enregistrée
   donne l'issue `continuer` ou `refuser`. Rien ne tourne : la réponse vit dans l'état interne du passage. */
const { t } = require('../../../core/i18n');

module.exports = {
  type: 'approbation',
  sansLien: true,   // ne crée aucun objet : pas de sortie « lien » (voir `catalogue.sortiesDe`)
  famille: 'controle',
  champs: [
    { cle: 'texte', type: 'texte_long', obligatoire: true },
    { cle: 'a_relire', type: 'texte_long' },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }, { cle: 'commentaire', type: 'texte' }],
  issues: [{ cle: 'continuer', sansFleche: 'fin' }, { cle: 'refuser', sansFleche: 'fin' }],
  aide: { montage: ['verification', 'approbation'], avant: [], guide: 'approbation' },
  ecritDehors: () => false,
  demarrer: (ctx) => ({ ref_kind: 'approbation', ref_id: ctx.passageId, state: { reponse: null }, journal: false }),
  etat(passage, params) {
    const r = passage.state && passage.state.reponse;
    if (r === 'continuer' || r === 'refuser') return { etat: 'fini', issue: r, sorties: { commentaire: (passage.state.commentaire || '') } };
    return { etat: 'a_toi', raison: params.texte || t('pl.atoi.approbation'), code: 'approbation', actions: ['continuer', 'refuser'], question: { texte: params.texte || '', a_relire: params.a_relire || '' } };
  },
  repondre(passage, reponse) {
    const choix = reponse && (reponse.reponse || reponse.issue);
    if (choix !== 'continuer' && choix !== 'refuser') throw Object.assign(new Error(t('pl.err.reponse-approbation')), { status: 400 });
    return { state: { reponse: choix, commentaire: String((reponse && reponse.commentaire) || '').slice(0, 2000) } };
  },
};
