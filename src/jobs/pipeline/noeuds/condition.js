'use strict';
/* CONDITION : aiguille sur une sortie. Des lignes `gauche · opérateur · droite` réunies en ET ou en OU ;
   deux issues, `oui` et `non`. Instantané. Une sortie absente (nœud sauté) rend la ligne fausse, et le
   journal du nœud le dit. */
const { t } = require('../../../core/i18n');
const valeurs = require('../valeurs');

module.exports = {
  type: 'condition',
  sansLien: true,   // ne crée aucun objet : pas de sortie « lien » (voir `catalogue.sortiesDe`)
  famille: 'controle',
  champs: [{ cle: 'regle', type: 'conditions', obligatoire: true }],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }],
  issues: [{ cle: 'oui', sansFleche: 'fin' }, { cle: 'non', sansFleche: 'fin' }],
  aide: { montage: ['review', 'condition', 'codage'], avant: ['review'], guide: 'condition' },
  ecritDehors: () => false,
  demarrer(ctx, entrees, params) {
    const { ctx: variables } = ctx.variables();
    const r = valeurs.evaluer(params.regle, variables);
    for (const g of r.absentes) ctx.journal(t('pl.log.condition-absente', { sortie: g }));
    ctx.journal(t('pl.log.condition', { regle: valeurs.libelleCondition(params.regle), resultat: t(r.vrai ? 'pl.issue.oui' : 'pl.issue.non') }));
    return { issue: r.vrai ? 'oui' : 'non', sorties: {} };
  },
  etat: () => ({ etat: 'en_cours' }),
};
