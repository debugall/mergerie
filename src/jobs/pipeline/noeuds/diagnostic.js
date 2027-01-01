'use strict';
/* DIAGNOSTIC : la session qui a écrit le code dit POURQUOI un vérificateur casse, et corrige si c'est elle.
   C'est l'étape 2 de la chaîne de validation (`chaine-diagnostic.js`), rendue utilisable hors d'elle : aucune
   consigne, aucune lecture de bloc n'est dupliquée ici.
   — Le dépôt de tests devient un projet lié en lecture seule de la session, qui reçoit en SUIVI l'échec, son
     journal et la méthode (un skill du dépôt de tests, ou la consigne intégrée), et rend un bloc cause + preuve.
   — Un tour par passage : le plafond est le `×n` de la flèche de boucle. Un diagnostic n'est pas redemandé
     sur les mêmes commits : le nœud rend alors la même issue, sans appel d'IA.
   — Une session, un seul pilote : refusé sur une session dont la chaîne câblée est active.
   — Sans Codage en amont, le nœud ouvre une session PORTEUSE sur le périmètre reçu (`porteuse.js`). Avec un
     dépôt de tests séparé renseigné pour le vérificateur, elle CONSTATE sans corriger : une cause `branche`
     sort par l'issue `branche`, la branche du développeur intacte. Sans dépôt de tests renseigné, elle corrige. */
const db = require('../../../db');
const groupes = require('../../../data/groupes');
const { t } = require('../../../core/i18n');
const chaineDiag = require('../../chaine-diagnostic');
const ordonnanceur = require('../../ordonnanceur');
const depots = require('../depots');
const codage = require('./codage');
const porteuse = require('../porteuse');

const lire = (j, d) => { try { return JSON.parse(j); } catch { return d; } };
const ISSUES = { branche: 'corrige', base: 'base', environnement: 'environnement', instable: 'instable', inconnu: 'inconnu' };
// En lecture seule, la cause `branche` n'est pas corrigée : elle a son issue.
const issueDe = (cause, lectureSeule) => (cause === 'branche' && lectureSeule ? 'branche' : (ISSUES[cause] || 'inconnu'));
const projetsDe = (taskId) => db.prepare(`SELECT tt.repo_id, tt.branch, tt.base_branch, tt.commit_sha FROM task_target tt
  WHERE tt.task_id = ? AND tt.commit_sha IS NOT NULL AND tt.branch IS NOT NULL ORDER BY tt.id`).all(Number(taskId));
const signature = (taskId) => projetsDe(taskId).map((p) => `${p.repo_id}:${p.commit_sha}`).join(',');
const chaineActive = (task) => { const ids = lire(task && task.verify_chain, []); return Array.isArray(ids) && ids.length > 0; };

function sorties(taskId, d) {
  return { cause: d.cause, preuve: d.preuve || '', perimetre: codage.perimetreDe(taskId) };
}

module.exports = {
  type: 'diagnostic',
  famille: 'operation',
  exigeSession: true,   // un Codage en amont, sinon une session porteuse ouverte sur le périmètre reçu
  champs: [
    { cle: 'verification', type: 'noeud', types: ['verification'] },
    { cle: 'session', type: 'noeud', types: ['codage'] },
    { cle: 'methode', type: 'choix', choix: ['integree', 'skill'], defaut: 'integree' },
    { cle: 'skill', type: 'skill', visibleSi: { cle: 'methode', vaut: 'skill' }, obligatoire: true },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'cause', type: 'texte' }, { cle: 'preuve', type: 'texte' }, { cle: 'perimetre', type: 'perimetre' }],
  issues: [
    { cle: 'corrige', sansFleche: 'fin' }, { cle: 'branche', sansFleche: 'a_toi' }, { cle: 'base', sansFleche: 'a_toi' }, { cle: 'environnement', sansFleche: 'a_toi' },
    { cle: 'instable', sansFleche: 'a_toi' }, { cle: 'inconnu', sansFleche: 'a_toi' }, { cle: 'echec', sansFleche: 'a_toi' },
  ],
  aide: {
    montage: ['verification', 'diagnostic'], avant: ['verification'], guide: 'diagnostic',
    fleches: [{ de: 'verification', issue: 'branche_cassee', vers: 'diagnostic' }, { de: 'diagnostic', issue: 'corrige', vers: 'verification', max: 2 }],
  },
  /* Corrige et pousse sur la branche reçue, sauf dépôt de tests séparé (constat seul) — ce que seuls les
     réglages du jour du lancement disent : à l'activation, il compte donc toujours comme une écriture. */
  ecritDehors: () => true,

  async demarrer(ctx, entrees, params) {
    const noeudVerif = ctx.verificationDe();
    const dv = noeudVerif ? ctx.dernier(noeudVerif.cle) : null;
    const verdict = dv && dv.sorties && dv.sorties.verdict;
    if (!verdict || verdict.ok || !verdict.verification_id) throw new Error(t('pl.err.rien-a-diagnostiquer'));
    const noeudSession = ctx.sessionDe();
    const taskId = noeudSession ? codage.sessionDuNoeud(ctx, noeudSession.cle) : await porteuse.obtenir(ctx, entrees.perimetre);
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(taskId);
    const lectureSeule = porteuse.estPorteuse(task) && porteuse.lectureSeule(taskId, [verdict.verificateur_id]);
    if (chaineActive(task)) throw new Error(t('pl.err.chaine-cablee', { id: taskId }));
    if (ordonnanceur.jobEnCoursPour(taskId)) throw new Error(t('pl.err.session-occupee', { id: taskId }));
    const sig = signature(taskId);
    // Déjà diagnostiqué sur ces commits, pour ce vérificateur : la même issue, sans redemander.
    const avant = ctx.etatPrecedent();
    if (avant && avant.dernier && avant.dernier.sig === sig && avant.verificateur_id === verdict.verificateur_id) {
      const issue = issueDe(avant.dernier.cause, avant.lecture_seule);
      ctx.journal(t('pl.log.diag-deja', { cause: t(`pl.issue.${issue}`) }));
      return { issue, sorties: sorties(taskId, avant.dernier), state: avant, lien: { genre: 'session', id: taskId } };
    }
    let skill = null;
    if (params.methode === 'skill' && params.skill && params.skill.name) {
      const repo = depots.depotParCle(params.skill.repo_id != null ? params.skill.repo_id : params.skill.depot);
      if (!repo) throw new Error(t('pl.err.depot-inconnu', { depot: String(params.skill.depot || params.skill.repo_id) }));
      skill = { name: String(params.skill.name), repo_id: repo.id };
    }
    const couverts = groupes.couvertureVerifier(verdict.verificateur_id);
    // Ce que la Vérification a vraiment joué : la consigne ne dit « vert sur la base » que si la base l'a été.
    const pv = (noeudVerif && noeudVerif.params) || {};
    const verif = { base: (pv.cotes || 'base_puis_branche') !== 'branche', essais: Math.max(1, Math.min(3, Number(pv.essais) || 2)) };
    const diag = chaineDiag.lancer(task, { verifier_name: verdict.verificateur, verifier_id: verdict.verificateur_id, diag: {} }, verdict.verification_id, sig, { couverts, projets: projetsDe(taskId), skill, lectureSeule, verif });
    if (lectureSeule) ctx.journal(t('pl.log.diag-lecture-seule'));
    return {
      ref_kind: 'task', ref_id: taskId, jobs: diag.en_cours.job_id ? [diag.en_cours.job_id] : [],
      state: { diag, sig, verificateur_id: verdict.verificateur_id, verification_id: verdict.verification_id, lecture_seule: lectureSeule },
    };
  },

  etat(passage) {
    const taskId = Number(passage.ref_id);
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(taskId);
    const lien = { genre: 'session', id: taskId };
    if (!task) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
    const porte = ordonnanceur.jobEnCoursPour(taskId);
    if (porte) return { etat: porte.enFile ? 'en_file' : 'en_cours', lien, progression: { job_id: porte.jobId } };
    if (task.status === 'running') return { etat: 'en_cours', lien };
    if (task.status === 'needs_input') return { etat: 'a_toi', raison: t('pl.atoi.question'), code: 'question', lien, dejaNotifie: true, actions: ['ouvrir', 'rejouer', 'passer'] };
    if (task.status === 'new') return { etat: 'a_toi', raison: t('pl.atoi.arrete'), code: 'arrete', lien, actions: ['rejouer', 'passer'] };
    if (task.status === 'error') return { etat: 'fini', issue: 'echec', sorties: { perimetre: codage.perimetreDe(taskId) }, raison: String(task.last_error || '').split('\n')[0].slice(0, 300), lien };
    const etat = passage.state || {};
    if (!etat.diag || !etat.diag.en_cours) return { etat: 'fini', issue: 'inconnu', sorties: { cause: 'inconnu', preuve: '', perimetre: codage.perimetreDe(taskId) }, lien };
    const dernier = chaineDiag.conclure(taskId, etat.diag);
    // Le diagnostic vaut pour les commits qu'il a vus EN PARTANT : c'est sur eux qu'il n'est pas redemandé.
    const issue = issueDe(dernier.cause, etat.lecture_seule);
    return {
      etat: 'fini', issue, sorties: sorties(taskId, dernier), lien,
      state: { ...etat, dernier: { cause: dernier.cause, preuve: dernier.preuve, sig: etat.sig } },
      raison: issue === 'corrige' ? null : t('pl.raison.diagnostic', { cause: t(`pl.issue.${issue}`), preuve: dernier.preuve || '—' }),
    };
  },

  arreter(passage) {
    const porte = ordonnanceur.jobEnCoursPour(Number(passage.ref_id));
    if (porte) ordonnanceur.stopJob(porte.jobId);
  },
  chaineActive, signature,
};
