'use strict';
/* POUR CHAQUE : joue son CORPS une fois par élément d'une liste — des tickets cochés, les dépôts d'un
   périmètre. C'est « Lancer ma journée ». Un SOUS-LANCEMENT par élément (`parent_run_id`, `item_json`), en
   parallèle ou l'un après l'autre ; la file de jobs fait se suivre ceux qui touchent le même clone.
   Issues : `chaque` (le corps : c'est dans le sous-lancement qu'elle est suivie) et `fait` — quand tous ont
   fini ; `echec` quand au moins un élément a échoué, avec la liste en sortie. */
const db = require('../../../db');
const { t } = require('../../../core/i18n');

module.exports = {
  type: 'pour_chaque',
  sansLien: true,   // ne crée aucun objet : pas de sortie « lien » (voir `catalogue.sortiesDe`)
  sansBase: true,   // ne lit pas la base d'un dépôt du périmètre (voir `catalogue.publier`)
  famille: 'controle',
  champs: [
    { cle: 'liste', type: 'choix', choix: ['depots', 'tickets'], defaut: 'depots', obligatoire: true },
    { cle: 'ordre', type: 'choix', choix: ['parallele', 'serie'], defaut: 'parallele' },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }, { cle: 'tickets', type: 'liste' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }, { cle: 'ticket', type: 'ticket' }, { cle: 'en_echec', type: 'liste' }, { cle: 'element', type: 'texte' }],
  issues: [{ cle: 'chaque', sansFleche: 'fin' }, { cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['declencheur.manuel', 'pour_chaque', 'codage'], avant: [], guide: 'pour-chaque' },
  ecritDehors: () => false,

  demarrer(ctx, entrees, params) {
    const elements = params.liste === 'tickets'
      ? (entrees.tickets || []).map((tk) => ({ genre: 'ticket', nom: tk.key, ticket: tk, perimetre: entrees.perimetre || [] }))
      : (entrees.perimetre || []).map((p) => ({ genre: 'depot', nom: String((db.prepare('SELECT project FROM repo WHERE id = ?').get(p.repo_id) || {}).project || p.repo_id), perimetre: [p] }));
    if (!elements.length) return { issue: 'fait', sorties: { en_echec: [] } };
    const serie = params.ordre === 'serie';
    const enfants = [];
    for (const [i, e] of elements.entries()) {
      if (serie && i > 0) { enfants.push({ item: e, run_id: null }); continue; }
      enfants.push({ item: e, run_id: ctx.sousLancements.creer(ctx, e) });
    }
    ctx.journal(t('pl.log.pour-chaque', { n: elements.length }));
    return { ref_kind: 'sous_lancements', ref_id: ctx.passageId, state: { enfants, serie }, journal: false };
  },

  etat(passage, params, ctx) {
    const etat = passage.state || {};
    const enfants = etat.enfants || [];
    const vues = enfants.map((e) => (e.run_id ? db.prepare('SELECT id, finished_at, stopped_at, outcome FROM pipeline_run WHERE id = ?').get(e.run_id) : null));
    const attente = ctx.sousLancements.aToiDe(enfants.filter((e) => e.run_id).map((e) => e.run_id));
    // En série : le suivant part quand le précédent a fini.
    const prochain = enfants.findIndex((e) => !e.run_id);
    const tousLancesFinis = vues.filter(Boolean).every((v) => v.finished_at);
    if (prochain >= 0) return tousLancesFinis ? { etat: 'suite' } : (attente ? { etat: 'a_toi', ...attente } : { etat: 'en_cours' });
    if (!tousLancesFinis) return attente ? { etat: 'a_toi', ...attente } : { etat: 'en_cours' };
    const enEchec = enfants.filter((e, i) => !vues[i] || vues[i].outcome !== 'vert').map((e) => e.item.nom);
    return { etat: 'fini', issue: enEchec.length ? 'echec' : 'fait', sorties: { en_echec: enEchec }, raison: enEchec.length ? t('pl.raison.pour-chaque', { elements: enEchec.join(', ') }) : null };
  },

  poursuivre(ctx, passage) {
    const etat = passage.state || {};
    const enfants = [...(etat.enfants || [])];
    const i = enfants.findIndex((e) => !e.run_id);
    if (i >= 0) enfants[i] = { ...enfants[i], run_id: ctx.sousLancements.creer(ctx, enfants[i].item) };
    return { ref_kind: passage.ref_kind, ref_id: passage.ref_id, state: { ...etat, enfants }, journal: false };
  },

  async arreter(passage, params, ctx) {
    for (const e of (passage.state && passage.state.enfants) || []) { if (e.run_id) await ctx.sousLancements.arreter(e.run_id); }
  },
};
