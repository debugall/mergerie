'use strict';
/* AGENT : lancer un profil d'agent (exploration, incident investigator, bibliothécaire, agents de domaine)
   par la porte habituelle (`agent/profile/lancer.js`). La session créée est une session d'agent comme les
   autres ; son rapport devient une sortie `texte`. */
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const ordonnanceur = require('../../ordonnanceur');
const codage = require('./codage');
const { cliDe } = require('../cli-noeud');

const agentPar = (v) => db.prepare('SELECT * FROM agent WHERE name = ? OR id = ? ORDER BY id LIMIT 1').get(String(v), Number(v) || -1);

module.exports = {
  type: 'agent',
  famille: 'operation',
  champs: [
    { cle: 'profil', type: 'profil', obligatoire: true },
    { cle: 'demande', type: 'prompt', obligatoire: true },
    { cle: 'mode', type: 'choix', choix: ['ask', 'code'], defaut: 'ask' },
    { cle: 'cli', type: 'cli' },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'rapport', type: 'texte' }, { cle: 'session', type: 'session' }, { cle: 'perimetre', type: 'perimetre' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['declencheur.evenement', 'agent', 'sortie'], avant: [], guide: 'agent' },
  // En mode code, la session commite dans le clone de Mergerie SANS pousser (`autoPush: 0`) : rien ne sort.
  ecritDehors: () => false,

  demarrer(ctx, entrees, params) {
    const agent = agentPar(params.profil);
    if (!agent) throw new Error(t('pl.val.inconnu-profil', { valeur: String(params.profil) }));
    const perimetre = entrees.perimetre || [];
    const branches = Object.fromEntries(perimetre.filter((p) => p.head).map((p) => [p.repo_id, p.head]));
    // Paresseux : `lancer.js` importe la file de jobs, que ce module ne doit pas recharger à son tour au démarrage.
    // eslint-disable-next-line global-require
    const { lancer } = require('../../../agent/profile/lancer');
    const { task, job } = lancer(agent, {
      mode: params.mode === 'code' ? 'code' : 'ask', question: String(params.demande || ''),
      repoIds: perimetre.length ? perimetre.map((p) => p.repo_id) : null, branches: Object.keys(branches).length ? branches : null, triggeredBy: 'pipeline', cli: cliDe(ctx, params),
    });
    ctx.marquerObjet('task', task.id);
    return { ref_kind: 'task', ref_id: task.id, jobs: [job.id], state: {} };
  },

  etat(passage) {
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(passage.ref_id));
    const lien = { genre: 'session', id: Number(passage.ref_id) };
    if (!task) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
    const porte = ordonnanceur.jobEnCoursPour(task.id);
    if (porte) return { etat: porte.enFile ? 'en_file' : 'en_cours', lien, progression: { job_id: porte.jobId } };
    if (task.status === 'running') return { etat: 'en_cours', lien };
    if (task.status === 'needs_input' || task.status === 'planned') return { etat: 'a_toi', raison: t('pl.atoi.question'), code: 'question', lien, dejaNotifie: true, actions: ['ouvrir', 'rejouer', 'passer'] };
    if (task.status === 'error') return { etat: 'fini', issue: 'echec', sorties: { session: task.id }, raison: String(task.last_error || '').split('\n')[0].slice(0, 300), lien };
    const lancee = db.prepare('SELECT COUNT(*) n FROM agent_pass WHERE scope = ? AND task_id = ?').get('task', task.id).n;
    if (task.status === 'new' && !lancee) return { etat: 'a_toi', raison: t('pl.atoi.arrete'), code: 'arrete', lien, actions: ['rejouer', 'passer'] };
    return { etat: 'fini', issue: 'fait', sorties: { rapport: codage.sortiesDe(task.id).resume, session: task.id }, lien };
  },

  arreter(passage) {
    const porte = ordonnanceur.jobEnCoursPour(Number(passage.ref_id));
    if (porte) ordonnanceur.stopJob(porte.jobId);
  },
};
