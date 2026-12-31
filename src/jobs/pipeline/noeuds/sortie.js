'use strict';
/* SORTIE : dire que c'est fait. Une notification de bureau, une page de notes écrite ou complétée, un todo.
   Instantané ; n'écrit rien hors de Mergerie. */
const db = require('../../../db');
const notify = require('../../../core/notify');
const notes = require('../../../notes/notes');
const { t } = require('../../../core/i18n');

const msgs = () => ({ titreVide: t('pl.err.titre-vide'), inconnue: t('pl.err.page-inconnue'), lienInvalide: t('pl.err.lien-invalide') });

module.exports = {
  type: 'sortie',
  sansBase: true,   // ne lit pas la base d'un dépôt du périmètre (voir `catalogue.publier`)
  famille: 'operation',
  champs: [
    { cle: 'variante', type: 'choix', choix: ['notifier', 'page', 'todo'], defaut: 'notifier', obligatoire: true },
    { cle: 'titre', type: 'texte', visibleSi: { cle: 'variante', parmi: ['page', 'todo'] }, obligatoire: true },
    { cle: 'texte', type: 'texte_long', obligatoire: true },
    { cle: 'unique', type: 'case', defaut: false, visibleSi: { cle: 'variante', vaut: 'todo' } },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['merge_request', 'sortie'], avant: [], guide: 'sortie' },
  ecritDehors: () => false,
  demarrer(ctx, entrees, params) {
    const texte = String(params.texte || '').trim();
    try {
      if (params.variante === 'page') {
        const titre = String(params.titre || '').trim();
        const existante = db.prepare('SELECT id, content FROM note_page WHERE title = ? ORDER BY id LIMIT 1').get(titre);
        if (existante) {
          notes.majPage(existante.id, { content: `${existante.content || ''}${existante.content ? '\n\n' : ''}${texte}` }, msgs());
          return { issue: 'fait', sorties: {}, lien: { genre: 'page', id: existante.id } };
        }
        const page = notes.creerPage({ title: titre, content: texte }, msgs(), { parAgent: true });
        return { issue: 'fait', sorties: {}, lien: { genre: 'page', id: page && page.id } };
      }
      /* UN SEUL TODO PAR TITRE : un pipeline joué chaque nuit redirait la même chose chaque matin. Le todo qui
         porte déjà ce titre est mis à jour ; coché entre-temps, il se rouvre — le constat est revenu. */
      if (params.variante === 'todo' && params.unique) {
        const titre = String(params.titre || '').trim();
        if (!titre) throw new Error(t('pl.err.titre-vide'));
        return { issue: 'fait', sorties: {}, lien: { genre: 'todo', id: notes.todoAuto('pipeline', titre, titre, texte) } };
      }
      if (params.variante === 'todo') {
        const todo = notes.creerTodo({ title: String(params.titre || '').trim(), note: texte }, msgs());
        return { issue: 'fait', sorties: {}, lien: { genre: 'todo', id: todo && (todo.id || todo.lastInsertRowid) } };
      }
      notify.push('pipeline_note', { run_id: ctx.runId, pipeline: ctx.run.pipeline_name, message: texte.slice(0, 300) });
      return { issue: 'fait', sorties: {} };
    } catch (e) {
      return { issue: 'echec', sorties: {}, raison: e.message };
    }
  },
  etat: () => ({ etat: 'en_cours' }),
};
