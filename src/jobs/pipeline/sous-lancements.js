'use strict';
/* LES SOUS-LANCEMENTS D'UN « POUR CHAQUE ». Un par élément : la même définition figée, les passages terminés
   du parent repris tels quels (les variables d'amont se lisent comme dans le parent), et le passage du nœud
   « Pour chaque » posé terminé sur son issue `chaque` avec l'élément en sortie — le moteur n'a plus qu'à
   suivre les flèches du corps. */
const db = require('../../db');
const { t } = require('../../core/i18n');
const stock = require('./stock');
const moteur = require('./moteur');
const actions = require('./actions');

function creer(ctx, item) {
  const parent = ctx.run;
  const runId = actions.creerRun({
    pipeline: { uid: parent.pipeline_uid, name: parent.pipeline_name }, definition: parent.definition, entrees: parent.entrees,
    ajuste: !!parent.adjusted, triggeredBy: 'pour_chaque', parent: { runId: parent.id, cle: ctx.cle, item },
  });
  const now = stock.iso();
  for (const p of stock.derniersFinis(parent.id).values()) {
    const id = stock.creerPassage({ runId, cle: p.cle, tour: p.tour, entrees: p.entrees, params: p.params, via: [], state: p.state, reprisDe: p.id });
    stock.ecrirePassage(id, { ref_kind: p.ref_kind, ref_id: p.ref_id, issue: p.issue, statut: p.statut, sorties: p.sorties, suivi: 1, ended_at: now });
  }
  const sorties = { perimetre: item.perimetre || [], element: item.nom, ...(item.ticket ? { ticket: item.ticket } : {}) };
  const id = stock.creerPassage({ runId, cle: ctx.cle, tour: 1, entrees: { perimetre: item.perimetre || [] }, params: {}, via: [] });
  stock.ecrirePassage(id, { ref_kind: 'element', ref_id: parent.id, issue: 'chaque', statut: 'fait', sorties, ended_at: now });
  stock.journal(runId, ctx.cle, 1, t('pl.log.element', { nom: item.nom }));
  moteur.planifier(runId);
  return runId;
}

/* Le premier « à toi » parmi des sous-lancements : il remonte au parent, avec le lancement où répondre. */
function aToiDe(ids) {
  for (const id of ids) {
    const run = stock.lireRun(id);
    if (!run || run.finished_at) continue;
    const e = moteur.etatLancement(run);
    if (e.etat === 'a_toi' && e.a_toi.length) return { raison: e.a_toi[0].raison, code: 'sous_lancement', lien: { genre: 'lancement', id }, actions: ['ouvrir'] };
  }
  return null;
}
async function arreter(id) {
  const r = db.prepare('SELECT finished_at, stopped_at FROM pipeline_run WHERE id = ?').get(Number(id));
  if (!r || r.finished_at || r.stopped_at) return;
  await actions.arreter(id);
}

module.exports = { creer, aToiDe, arreter };
