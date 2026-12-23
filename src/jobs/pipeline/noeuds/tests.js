'use strict';
/* TESTS : écrire les tests de ce qui vient d'être codé, là où ils vivent. C'est l'étape 3 de la chaîne de
   validation (`chaine-scenario.js`), rendue utilisable hors d'elle : mêmes consignes, mêmes passes, même
   constat — l'état `scen` est rangé dans le passage au lieu de `verif_chaine`.
   — La session est reprise pour les tests de SES dépôts ; puis une passe d'agent neuve par dépôt de tests
     séparé, dans le clone local, sur une branche au nom de la session, avec une MR en brouillon.
   — Sans Codage en amont (la merge request d'un autre, des dépôts avec leur branche), le nœud ouvre une session
     PORTEUSE sur le périmètre reçu (`porteuse.js`). Avec un dépôt de tests séparé, seules ses passes tournent :
     les branches du périmètre ne sont pas touchées. Sans dépôt de tests renseigné, les tests s'écrivent dans
     ces branches, commités et poussés.
   — Avec un verdict rouge en entrée (la flèche `branche cassée` d'une Vérification y revient), le nœud
     CORRIGE les tests qu'il a écrits.
   — Une reprise interne (JSON invalide, bloc COUVERT refusé) reste dans le nœud, sans consommer la boucle.
   — L'état est repris d'un tour à l'autre : mêmes dépôts, même branche, même MR brouillon. */
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const identite = require('../../../core/identite');
const scenario = require('../../chaine-scenario');
const ordonnanceur = require('../../ordonnanceur');
const depots = require('../depots');
const codage = require('./codage');
const porteuse = require('../porteuse');
const diagnostic = require('./diagnostic');

const perimetreTests = (scen) => ((scen && scen.depots) || []).filter((d) => d.zone === 'tests' && d.sha_final)
  .map((d) => ({ repo_id: d.repo_id, base: d.base || null, head: d.branche, head_sha: d.sha_final, ...(d.mr_iid ? { mr_iid: d.mr_iid, mr_url: d.mr_url || null } : {}) }));

function sorties(taskId, scen) {
  const s = scen || {};
  return {
    perimetre: codage.perimetreDe(taskId),
    perimetre_tests: perimetreTests(s),
    fichiers: (s.depots || []).map((d) => ({ nom: d.project, ajoutes: d.ajoutes || [], modifies: d.modifies || [] })).filter((d) => d.ajoutes.length || d.modifies.length),
    couvert_par: s.couvert ? [...(s.couvert.par || []).map((p) => (typeof p === 'string' ? p : `${p.project || ''}:${p.chemin || p.path || ''}`)), s.couvert.raison || ''].filter(Boolean).join('\n') : '',
    code_modifie: (s.code_modifie || []).length ? 1 : 0,
  };
}

/* Le verdict rouge à corriger : celui de la Vérification citée, ou de celle dont la flèche vient d'arriver. */
function rougesDe(ctx, params) {
  const cles = params.verification ? [params.verification] : (ctx.via || []).filter((v) => v.type === 'verification').map((v) => v.cle);
  for (const cle of cles) {
    const d = ctx.dernier(cle);
    const verdict = d && d.sorties && d.sorties.verdict;
    if (verdict && !verdict.ok && verdict.verification_id) return [{ nom: verdict.verificateur, verification_id: verdict.verification_id }];
  }
  return [];
}

module.exports = {
  type: 'tests',
  famille: 'operation',
  exigeSession: true,   // un Codage en amont, sinon une session porteuse ouverte sur le périmètre reçu
  // Il ouvre la merge request en brouillon de chaque dépôt de tests séparé : un nœud Merge request « prête » peut suivre.
  donneMr: () => true,
  champs: [
    { cle: 'session', type: 'noeud', types: ['codage'] },
    { cle: 'verificateurs', type: 'verificateurs' },
    { cle: 'attendu', type: 'texte_long' },
    { cle: 'verification', type: 'noeud', types: ['verification'], parBoucle: true },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }, { cle: 'verdict', type: 'verdict' }],
  sorties: [
    { cle: 'perimetre', type: 'perimetre' }, { cle: 'perimetre_tests', type: 'perimetre' }, { cle: 'fichiers', type: 'liste' },
    { cle: 'couvert_par', type: 'texte' }, { cle: 'code_modifie', type: 'nombre' },
  ],
  issues: [
    { cle: 'ecrits', sansFleche: 'fin' }, { cle: 'couvert', sansFleche: 'fin' },
    { cle: 'rien', sansFleche: 'a_toi' }, { cle: 'echec', sansFleche: 'a_toi' },
  ],
  aide: {
    montage: ['verification', 'tests', 'verification'], avant: ['codage'], guide: 'tests',
    fleches: [{ de: 'verification', issue: 'vert', vers: 'tests' }],
  },
  // Une MR de tests s'ouvre toujours : dans le dépôt de tests, ou sur la branche reçue.
  ecritDehors: () => true,

  async demarrer(ctx, entrees, params) {
    const noeudSession = ctx.sessionDe();
    const taskId = noeudSession ? codage.sessionDuNoeud(ctx, noeudSession.cle) : await porteuse.obtenir(ctx, entrees.perimetre);
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(taskId);
    if (diagnostic.chaineActive(task)) throw new Error(t('pl.err.chaine-cablee', { id: taskId }));
    if (ordonnanceur.jobEnCoursPour(taskId)) throw new Error(t('pl.err.session-occupee', { id: taskId }));
    // Les vérificateurs dont on déduit les dépôts de tests : ceux du nœud, sinon ceux de la Vérification en amont.
    let noms = Array.isArray(params.verificateurs) && params.verificateurs.length ? params.verificateurs : null;
    if (!noms) { const v = ctx.verificationDe(); noms = (v && v.params && v.params.verificateurs) || []; }
    const ids = noms.map((n) => { const v = depots.verificateurParNom(n); if (!v) throw new Error(t('pl.val.inconnu-verificateur', { valeur: String(n) })); return v.id; });
    const attendu = String(params.attendu || '').trim().slice(0, scenario.MAX_ATTENDU);
    const avant = (ctx.etatPrecedent() || {}).scen || {};
    let rouges = rougesDe(ctx, params);
    if (!rouges.length && entrees.verdict && !entrees.verdict.ok && entrees.verdict.verification_id) rouges = [{ nom: entrees.verdict.verificateur, verification_id: entrees.verdict.verification_id }];
    const corriger = rouges.length > 0 && !!avant.ecrit;
    let scen = {
      ...avant, en_cours: null, erreur: null, cause: null, reprise: null, final: null, couvert: null, a_rejouer: false, prepare: false,
      corrections: 0, verifier_ids: ids, attendu_cfg: attendu ? { actif: true, attendu, attendu_source: 'saisi' } : null,
    };
    const r = await scenario.preparer(task, scen);
    if (r.erreur) return { issue: 'echec', sorties: sorties(taskId, scen), raison: r.erreur, state: { scen: { ...scen, erreur: r.erreur, cause: r.cause || 'preparer' }, reprises: 0 }, ref_kind: 'task', ref_id: taskId };
    scen = { ...scen, prepare: true, depots: [...(scen.depots || []).filter((d) => d.zone !== 'tests'), ...r.depots], positions: r.positions };
    // Session porteuse et dépôt de tests séparé : la branche du développeur n'est pas touchée.
    const sansSession = porteuse.estPorteuse(task) && r.depots.length > 0;
    scen = scenario.lancerAgent(task, scen, corriger ? { quoi: 'corriger', rouges, sansSession } : { quoi: 'ecrire', sansSession });
    const porte = ordonnanceur.jobEnCoursPour(taskId);
    ctx.journal(t(corriger ? 'pl.log.tests-corrige' : 'pl.log.tests-ecrit'));
    if (sansSession) ctx.journal(t('pl.log.tests-lecture-seule'));
    return { ref_kind: 'task', ref_id: taskId, jobs: porte ? [porte.jobId] : [], state: { scen, reprises: 0, mode: corriger ? 'corriger' : 'ecrire', sans_session: sansSession } };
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
    const scen = (passage.state && passage.state.scen) || {};
    if (scen.en_cours) return { etat: 'suite', lien };
    const out = sorties(taskId, scen);
    if (scen.erreur) {
      if (scen.cause === 'rien') return { etat: 'fini', issue: 'rien', sorties: out, lien, raison: scen.erreur };
      return { etat: 'fini', issue: 'echec', sorties: out, lien, raison: scen.erreur };
    }
    if (scen.a_rejouer) return { etat: 'fini', issue: 'ecrits', sorties: out, lien };
    /* « Couvert selon l'IA » : le pipeline attend un humain — Confirmer (issue `couvert`) ou Rejeter avec une raison
       (l'agent reprend l'écriture avec elle). La parole de l'agent ne fait pas sortir le nœud. */
    if (scen.a_confirmer && scen.couvert) {
      return { etat: 'a_toi', code: 'couvert', lien, actions: ['continuer', 'refuser'],
        raison: t('pl.atoi.couvert', { files: (scen.couvert.par || []).map((p) => `${p.project}:${p.chemin}`).join(', ') }),
        question: { genre: 'couvert', raison: scen.couvert.raison || '', par: scen.couvert.par || [] } };
    }
    if (scen.final === 'couvert') return { etat: 'fini', issue: 'couvert', sorties: out, lien };
    return { etat: 'fini', issue: 'rien', sorties: out, lien };
  },

  /* La passe est sortie de la file : constater ce qu'elle a laissé ; une reprise interne relance l'agent. */
  poursuivre(ctx, passage) {
    const taskId = Number(passage.ref_id);
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(taskId);
    const etat = passage.state || {};
    const fini = !['error', 'new'].includes(task.status);
    const s = scenario.conclure(task, etat.scen, { fini });
    if (s.reprise && (etat.reprises || 0) < scenario.MAX_CORRECTIONS) {
      const relance = scenario.lancerAgent(task, s, { quoi: 'corriger', raison: s.reprise.raison, sansSession: !!etat.sans_session });
      const porte = ordonnanceur.jobEnCoursPour(taskId);
      ctx.journal(t('pl.log.tests-reprise'));
      return { ref_kind: 'task', ref_id: taskId, jobs: porte ? [porte.jobId] : [], state: { ...etat, scen: relance, reprises: (etat.reprises || 0) + 1 }, journal: false };
    }
    const fin = s.reprise ? { ...s, erreur: s.reprise.raison, cause: s.reprise.couvert ? 'couvert' : 'json', reprise: null } : s;
    return { ref_kind: 'task', ref_id: taskId, state: { ...etat, scen: fin }, journal: false };
  },

  /* La réponse à « couvert selon l'IA » : `continuer` confirme, `refuser` (avec `commentaire`, obligatoire) relance
     l'écriture avec la raison. */
  repondre(passage, reponse) {
    const taskId = Number(passage.ref_id);
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(taskId);
    const etat = passage.state || {};
    const choix = reponse && (reponse.reponse || reponse.issue);
    const scen = scenario.decider(etat.scen, {
      decision: choix === 'continuer' ? 'confirmer' : (choix === 'refuser' ? 'rejeter' : choix),
      raison: reponse && reponse.commentaire, par: identite.nom() || null,
    });
    if (!scen.reprise) return { state: { ...etat, scen } };
    const relance = scenario.lancerAgent(task, { ...scen, reprise: null }, { quoi: 'corriger', raison: scen.reprise.raison, sansSession: !!etat.sans_session });
    const porte = ordonnanceur.jobEnCoursPour(taskId);
    return { state: { ...etat, scen: relance }, jobs: porte ? [porte.jobId] : [] };
  },

  arreter(passage) {
    const porte = ordonnanceur.jobEnCoursPour(Number(passage.ref_id));
    if (porte) ordonnanceur.stopJob(porte.jobId);
  },
  perimetreTests,
};
