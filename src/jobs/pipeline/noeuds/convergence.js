'use strict';
/* CONVERGENCE : la boucle `review → correction → re-review` jusqu'au seuil (`startConvergeJob`), fournie
   telle quelle — on n'oblige pas à dessiner une boucle pour le cas courant. Une MR par dépôt du périmètre,
   un job chacune ; la boucle est visible dans Reviews, comme lancée à la main. */
const fs = require('node:fs');
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const { active, queue } = require('../../file');
const ordonnanceur = require('../../ordonnanceur');
const review = require('./review');
const { plafonner } = require('../valeurs');
const { cliDe } = require('../cli-noeud');

const vivant = (jobId) => active.has(Number(jobId)) || queue.some((e) => e.jobId === Number(jobId));
const SOUS_LE_SEUIL = ['capped', 'regressed', 'no_change'];

module.exports = {
  type: 'convergence',
  famille: 'operation',
  exigeMr: () => true,
  champs: [
    { cle: 'seuil', type: 'nombre', defaut: 8, min: 1, max: 10 },
    { cle: 'passes_max', type: 'nombre', defaut: 3, min: 1, max: 10 },
    { cle: 'cli', type: 'cli' },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'note', type: 'nombre' }, { cle: 'passes', type: 'nombre' }, { cle: 'rapport', type: 'texte' }, { cle: 'perimetre', type: 'perimetre' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'sous_le_seuil', sansFleche: 'a_toi' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['codage', 'convergence', 'verification'], avant: ['codage'], guide: 'convergence' },
  // Chaque passe pousse ses correctifs sur la branche de la MR — celle d'un collègue, sous un déclencheur Événement.
  ecritDehors: () => true,

  async demarrer(ctx, entrees, params) {
    const lignes = await review.mrsDuPerimetre(entrees.perimetre);
    const mrs = [];
    const jobs = [];
    const cli = cliDe(ctx, params);
    for (const { mr } of lignes) {
      const avant = db.prepare('SELECT COALESCE(MAX(id), 0) m FROM convergence_run WHERE mr_id = ?').get(mr.id).m;
      const job = ordonnanceur.startConvergeJob(mr.id, { threshold: Number(params.seuil) || 8, maxPasses: Number(params.passes_max) || 3, ...(cli ? { cli } : {}) });
      mrs.push({ mr_id: mr.id, repo_id: mr.repo_id, job_id: job.id, avant });
      jobs.push(job.id);
    }
    return { ref_kind: 'mr', ref_id: mrs[0].mr_id, jobs, state: { mrs } };
  },

  etat(passage) {
    const mrs = (passage.state && passage.state.mrs) || [];
    const lien = { genre: 'mr', id: Number(passage.ref_id) };
    if (mrs.some((m) => vivant(m.job_id))) return { etat: 'en_cours', lien, progression: { job_id: (mrs.find((m) => vivant(m.job_id)) || {}).job_id } };
    let note = null; let passes = 0; let pire = 'fait'; let raison = null;
    const blocs = [];
    const perimetre = (passage.entrees.perimetre || []).map((p) => ({ ...p }));
    for (const m of mrs) {
      const run = db.prepare('SELECT * FROM convergence_run WHERE mr_id = ? AND id > ? ORDER BY id DESC LIMIT 1').get(m.mr_id, m.avant || 0);
      const mr = db.prepare('SELECT mr.*, repo.project AS project FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?').get(m.mr_id);
      if (!mr) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
      const job = db.prepare('SELECT status, message FROM job WHERE id = ?').get(m.job_id);
      if (!run) {
        if (job && ['queued', 'running'].includes(job.status)) return { etat: 'en_cours', lien };
        if (job && job.status === 'stopped') return { etat: 'a_toi', raison: t('pl.atoi.arrete'), code: 'arrete', lien, actions: ['rejouer', 'passer'] };
        return { etat: 'fini', issue: 'echec', sorties: {}, raison: String((job && job.message) || mr.last_error || '').split('\n')[0].slice(0, 300), lien };
      }
      if (run.status === 'running') return { etat: 'en_cours', lien };
      if (run.status === 'needs_input') return { etat: 'a_toi', raison: t('pl.atoi.question'), code: 'question', lien, dejaNotifie: true, actions: ['ouvrir', 'rejouer', 'passer'] };
      if (run.status === 'stopped') return { etat: 'a_toi', raison: t('pl.atoi.arrete'), code: 'arrete', lien, actions: ['rejouer', 'passer'] };
      if (run.status === 'error') { pire = 'echec'; raison = String(run.message || '').slice(0, 300); }
      else if (SOUS_LE_SEUIL.includes(run.status) && pire !== 'echec') { pire = 'sous_le_seuil'; raison = String(run.message || '').slice(0, 300); }
      if (run.best_note != null) note = note == null ? run.best_note : Math.min(note, run.best_note);
      passes = Math.max(passes, run.passes_done || 0);
      const v = db.prepare('SELECT md_path FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(m.mr_id);
      let md = '';
      try { md = v && v.md_path && fs.existsSync(v.md_path) ? fs.readFileSync(v.md_path, 'utf8').trim() : ''; } catch { md = ''; }
      blocs.push(`## ${mr.project} !${mr.iid}\n\n${md}`);
      const p = perimetre.find((x) => x.repo_id === mr.repo_id);
      if (p && mr.current_sha) p.head_sha = mr.current_sha;
    }
    const sorties = { passes, rapport: plafonner(blocs.join('\n\n')), perimetre };
    if (note != null) sorties.note = note;
    return { etat: 'fini', issue: pire, sorties, lien, raison };
  },

  arreter(passage) {
    for (const m of (passage.state && passage.state.mrs) || []) { if (vivant(m.job_id)) ordonnanceur.stopJob(m.job_id); }
  },
};
