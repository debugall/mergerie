'use strict';
/* REVIEW : un rapport noté, sur les merge requests du périmètre — une MR par dépôt, un job chacune
   (`startJob('review' | 'rereview')`). La Review ne traite QUE des merge requests. L'état se lit sur la
   `review_version` créée après le démarrage : `note` = la plus basse du périmètre, les compteurs de
   constats sont des sommes, le rapport est mis bout à bout, titré par dépôt. Une note basse n'est pas un
   échec : c'est une sortie, qu'une Condition lit. */
const fs = require('node:fs');
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const { getConfig } = require('../../../data/config');
const forge = require('../../../forge');
const discover = require('../../../notes/discover');
const reviewer = require('../../../review/reviewer');
const { active, queue } = require('../../file');
const ordonnanceur = require('../../ordonnanceur');
const depots = require('../depots');
const { plafonner } = require('../valeurs');
const { cliDe } = require('../cli-noeud');

const versionMax = (mrId) => (db.prepare('SELECT MAX(version) v FROM review_version WHERE mr_id = ?').get(mrId).v || 0);
const jobVivant = (jobId) => active.has(Number(jobId)) || queue.some((e) => e.jobId === Number(jobId));
const enFile = (jobId) => queue.some((e) => e.jobId === Number(jobId));

/* La ligne `mr` de chaque dépôt du périmètre ; une MR ouverte sur la forge mais pas encore connue de
   Mergerie est rangée tout de suite. Sans MR : refus — on ne review pas une branche. */
async function mrsDuPerimetre(perimetre) {
  const cfg = getConfig();
  const out = [];
  for (const p of perimetre || []) {
    let mr = depots.mrDe(p);
    const repo = depots.depot(p.repo_id);
    if (!mr && repo && p.mr_iid) {
      try { discover.upsertMrFromApi(repo.id, await forge.clientFor(repo).getMergeRequest(cfg, repo.project, p.mr_iid)); } catch { /* dit plus bas */ }
      mr = depots.mrDe(p);
    }
    if (!mr) throw new Error(t('pl.err.pas-de-mr', { projet: repo ? repo.project : `#${p.repo_id}` }));
    out.push({ p, mr });
  }
  if (!out.length) throw new Error(t('pl.err.perimetre-vide'));
  return out;
}

function compter(mrId, version) {
  const c = { blocker: 0, major: 0, minor: 0 };
  for (const r of db.prepare('SELECT severity, COUNT(*) n FROM finding WHERE mr_id = ? AND version = ? GROUP BY severity').all(mrId, version)) {
    const s = String(r.severity || '').toLowerCase();
    if (s.startsWith('block') || s.startsWith('bloqu') || s === 'critical') c.blocker += r.n;
    else if (s.startsWith('maj')) c.major += r.n;
    else if (s.startsWith('min') || s === 'nit' || s === 'info') c.minor += r.n;
  }
  return c;
}

module.exports = {
  type: 'review',
  famille: 'operation',
  exigeMr: () => true,
  champs: [
    { cle: 'publier', type: 'choix', choix: ['non', 'rapport', 'lien'], defaut: 'non' },
    { cle: 'incrementale', type: 'case', defaut: false },
    { cle: 'cli', type: 'cli' },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [
    { cle: 'rapport', type: 'texte' }, { cle: 'note', type: 'nombre' },
    { cle: 'bloquants', type: 'nombre' }, { cle: 'majeurs', type: 'nombre' }, { cle: 'mineurs', type: 'nombre' },
    { cle: 'perimetre', type: 'perimetre' },
  ],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['codage', 'review', 'condition'], avant: ['codage'], guide: 'review' },
  ecritDehors: (params) => ['rapport', 'lien'].includes(params.publier),

  async demarrer(ctx, entrees, params) {
    const lignes = await mrsDuPerimetre(entrees.perimetre);
    const mrs = [];
    const jobs = [];
    const cli = cliDe(ctx, params);
    for (const { mr } of lignes) {
      const avant = versionMax(mr.id);
      const job = ordonnanceur.startJob(avant ? 'rereview' : 'review', [mr.id], { ...(avant ? { incremental: !!params.incrementale } : {}), ...(cli ? { cli } : {}) });
      mrs.push({ mr_id: mr.id, repo_id: mr.repo_id, job_id: job.id, avant });
      jobs.push(job.id);
    }
    return { ref_kind: 'mr', ref_id: mrs[0].mr_id, jobs, state: { mrs, publier: params.publier || 'non' } };
  },

  etat(passage) {
    const etat = passage.state || {};
    const mrs = etat.mrs || [];
    const lien = { genre: 'mr', id: Number(passage.ref_id) };
    if (mrs.some((m) => jobVivant(m.job_id))) return { etat: mrs.every((m) => !jobVivant(m.job_id) || enFile(m.job_id)) ? 'en_file' : 'en_cours', lien, progression: { job_id: (mrs.find((m) => jobVivant(m.job_id)) || {}).job_id } };
    const blocs = [];
    let note = null;
    const total = { blocker: 0, major: 0, minor: 0 };
    for (const m of mrs) {
      const mr = db.prepare('SELECT mr.*, repo.project AS project FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?').get(m.mr_id);
      if (!mr) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
      const v = db.prepare('SELECT * FROM review_version WHERE mr_id = ? AND version > ? ORDER BY version DESC LIMIT 1').get(m.mr_id, m.avant || 0);
      if (!v) {
        const job = db.prepare('SELECT status, message FROM job WHERE id = ?').get(m.job_id);
        // Le job est écrit « en file » avant d'entrer dans la file : tant qu'il n'a pas fini, on attend.
        if (job && ['queued', 'running'].includes(job.status)) return { etat: 'en_cours', lien };
        const raison = String(mr.last_error || (job && job.message) || t('pl.atoi.review-sans-rapport')).split('\n')[0].slice(0, 300);
        return { etat: 'fini', issue: 'echec', sorties: {}, raison, lien };
      }
      let md = '';
      try { md = v.md_path && fs.existsSync(v.md_path) ? fs.readFileSync(v.md_path, 'utf8').trim() : ''; } catch { md = ''; }
      blocs.push(`## ${mr.project} !${mr.iid}\n\n${md}`);
      const n10 = v.note_value == null ? null : Math.round(v.note_value * 100) / 10;
      if (n10 != null) note = note == null ? n10 : Math.min(note, n10);
      const c = compter(m.mr_id, v.version);
      for (const k of Object.keys(total)) total[k] += c[k];
    }
    if (etat.publier && etat.publier !== 'non' && !etat.publie) return { etat: 'suite', lien };
    const sorties = { rapport: plafonner(blocs.join('\n\n')), bloquants: total.blocker, majeurs: total.major, mineurs: total.minor };
    if (note != null) sorties.note = note;
    if (etat.publie_erreur) return { etat: 'fini', issue: 'echec', sorties, raison: etat.publie_erreur, lien };
    return { etat: 'fini', issue: 'fait', sorties, lien };
  },

  /* Publier le rapport (ou son lien) sur la MR — une fois. */
  async poursuivre(ctx, passage) {
    const etat = passage.state || {};
    const cfg = getConfig();
    let erreur = null;
    for (const m of etat.mrs || []) {
      const mr = db.prepare('SELECT mr.*, repo.project AS project, repo.forge AS forge, repo.url AS url FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?').get(m.mr_id);
      if (!mr) continue;
      try {
        if (etat.publier === 'lien') await reviewer.publierLienRapport(mr, cfg, {});
        else await reviewer.publierRapport(mr, cfg, {});
        ctx.journal(t('pl.log.rapport-publie', { iid: mr.iid }));
      } catch (e) { erreur = e.message; }
    }
    return { ref_kind: passage.ref_kind, ref_id: passage.ref_id, state: { ...etat, publie: true, publie_erreur: erreur }, journal: false };
  },

  arreter(passage) {
    for (const m of (passage.state && passage.state.mrs) || []) { if (jobVivant(m.job_id)) ordonnanceur.stopJob(m.job_id); }
  },
  mrsDuPerimetre,
};
