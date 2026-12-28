'use strict';
/* CODAGE HORS DÉPÔT : une session hors dépôt (`local_task`) — l'agent travaille dans des DOSSIERS de ce poste, pas
   dans les clones de Mergerie. Le même objet que celui de Dev IA → Codage, créé par la même fonction
   (`session/local-creer.js`) et joué par le même job (`local`) ; avec une branche, le dossier la reçoit, commite,
   pousse, et la merge request s'ouvre si son `origin` est un dépôt suivi (`apres-local.js`).
   CE QUE LE NŒUD REND EN AVAL : le périmètre des dossiers RATTACHÉS — poussés, et dont le remote est un dépôt que
   Mergerie connaît —, sous la forme d'un Codage (dépôt, base, branche, commit, MR) : Review, CI ?, Vérification
   s'y branchent tels quels. Aucun dossier rattaché (pas de branche, pas de git, remote inconnu) : issue
   `sans_depot`, pour qu'un nœud qui exige un dépôt n'échoue pas derrière. Ce qui dépend du DOSSIER ne se sait
   qu'au lancement.
   Un dossier n'est accepté que s'il est un projet d'un répertoire local déclaré (Réglages → Dépôts) : un dessin
   importé ou partagé ne fait pas travailler un agent n'importe où sur le disque. */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const { lireGit, creerLocalTask } = require('../../../session/local-creer');
const ordonnanceur = require('../../ordonnanceur');
const apresLocal = require('../../apres-local');
const { projetsDuPoste } = require('../depots');
const { plafonner } = require('../valeurs');
const { cliDe } = require('../cli-noeud');

const dossiersDe = (taskId) => db.prepare('SELECT * FROM local_task_dir WHERE task_id = ? ORDER BY id').all(Number(taskId));

/* Le périmètre rendu : les dossiers poussés dont le remote est un dépôt suivi. */
function perimetreDe(taskId) {
  const out = [];
  for (const d of dossiersDe(taskId)) {
    if (!d.branch || d.git_status !== 'pushed') continue;
    const { repo } = apresLocal.depotDuDossier(d.dir_hash);
    if (!repo) continue;
    const mr = d.mr_iid ? db.prepare('SELECT id, web_url FROM mr WHERE repo_id = ? AND iid = ?').get(repo.id, d.mr_iid) : null;
    out.push({
      repo_id: repo.id, base: d.base_branch || null, head: d.branch, head_sha: d.commit_sha || null,
      ...(d.mr_iid ? { mr_iid: d.mr_iid, mr_url: d.mr_url || (mr && mr.web_url) || null } : {}), ...(mr ? { mr_id: mr.id } : {}),
    });
  }
  return out;
}
function resumeDe(taskId) {
  for (const d of dossiersDe(taskId)) {
    try { if (d.output_path && fs.existsSync(d.output_path)) return plafonner(fs.readFileSync(d.output_path, 'utf8').trim()); } catch { /* suivant */ }
  }
  return '';
}
/* Une ligne par dossier : ce qu'il est devenu — c'est ce qui dit POURQUOI un dossier n'est pas dans le périmètre. */
function etatDesDossiers(taskId) {
  const rattaches = new Set(perimetreDe(taskId).map((p) => `${p.repo_id}|${p.head}`));
  return dossiersDe(taskId).map((d) => {
    const { repo } = d.branch ? apresLocal.depotDuDossier(d.dir_hash) : { repo: null };
    const cle = d.status === 'error' ? 'erreur' : (repo && rattaches.has(`${repo.id}|${d.branch}`) ? (d.mr_iid ? 'mr' : 'pousse') : (d.branch ? (d.git_status === 'pushed' ? 'remote-inconnu' : 'pas-pousse') : 'sans-branche'));
    return `- ${t(`pl.rendu.local-${cle}`, { dossier: d.dir_label || '?', branche: d.branch || '', depot: repo ? repo.project : '', iid: d.mr_iid || '' })}`;
  }).join('\n');
}
const sortiesDe = (taskId) => ({ perimetre: perimetreDe(taskId), resume: resumeDe(taskId), dossiers: etatDesDossiers(taskId) });

module.exports = {
  type: 'codage_local',
  famille: 'operation',
  donneMr: (params) => !!String(params.branche || '').trim() && !!params.mr,
  champs: [
    { cle: 'dossiers', type: 'dossiers', obligatoire: true },
    { cle: 'prompt', type: 'prompt', obligatoire: true },
    { cle: 'cli', type: 'cli' },
    { cle: 'plan_d_abord', type: 'case', defaut: false },
    { cle: 'questions', type: 'case', defaut: false },
    { cle: 'branche', type: 'branche' },
    { cle: 'message_commit', type: 'texte' },
    { cle: 'push', type: 'case', defaut: true },
    { cle: 'mr', type: 'case', defaut: false },
  ],
  entrees: [],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }, { cle: 'resume', type: 'texte' }, { cle: 'dossiers', type: 'texte' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'sans_depot', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['declencheur.manuel', 'codage_local', 'ci'], avant: [], guide: 'codage-local' },
  /* TOUJOURS : même sans branche ni push, l'agent écrit dans un dossier de l'utilisateur, hors des clones de Mergerie.
     Un pipeline qui part seul ne le fait qu'avec « Écritures autorisées » cochée. */
  ecritDehors: () => true,

  demarrer(ctx, entrees, params) {
    const connus = projetsDuPoste();
    const voulus = [...new Set((Array.isArray(params.dossiers) ? params.dossiers : []).map((p) => String(p || '').trim()).filter(Boolean))];
    if (!voulus.length) throw new Error(t('pl.err.dossiers-vides'));
    const inconnus = voulus.filter((p) => !connus.has(path.resolve(p)));
    if (inconnus.length) throw new Error(t('pl.err.dossier-inconnu', { dossier: inconnus.join(', ') }));
    const g = lireGit({ branch: params.branche || '', commit_message: params.message_commit || '', auto_push: params.push !== false, create_mr: !!params.mr });
    const cli = cliDe(ctx, params);
    const { id } = creerLocalTask({
      cliId: cli ? cli.cli_id : null, cliName: cli ? cli.cli_name : null,
      prompt: String(params.prompt || '').trim(), dirs: voulus.map((p) => path.resolve(p)),
      label: `${ctx.run.pipeline_name} · ${ctx.noeud.nom || ctx.cle}`.slice(0, 120),
      ask_questions: params.questions, plan_first: params.plan_d_abord, git: g,
    });
    const job = ordonnanceur.startLocalJob(id);
    return { ref_kind: 'local_task', ref_id: id, jobs: [job.id], state: { mr: !!g.create_mr } };
  },

  etat(passage) {
    const lt = db.prepare('SELECT * FROM local_task WHERE id = ?').get(Number(passage.ref_id));
    const lien = { genre: 'session_locale', id: Number(passage.ref_id) };
    if (!lt) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
    const porte = ordonnanceur.jobLocalEnCoursPour(lt.id);
    if (porte) return { etat: porte.enFile ? 'en_file' : 'en_cours', lien, progression: { job_id: porte.jobId } };
    if (lt.status === 'running') return { etat: 'en_cours', lien };
    // Une question ou un plan : on y répond dans Dev IA, sur la session — le nœud reprend sa lecture ensuite.
    if (lt.status === 'needs_input') return { etat: 'a_toi', raison: t('pl.atoi.question'), code: 'question', lien, dejaNotifie: true, actions: ['ouvrir'] };
    if (lt.status === 'planned') return { etat: 'a_toi', raison: t('pl.atoi.plan'), code: 'plan', lien, dejaNotifie: true, actions: ['ouvrir'] };
    if (lt.status === 'new' || lt.status === 'stopped') return { etat: 'a_toi', raison: t('pl.atoi.arrete'), code: 'arrete', lien, actions: ['rejouer', 'passer'] };
    const siens = dossiersDe(lt.id);
    const casse = siens.find((d) => d.status === 'error');
    if (lt.status === 'error' || casse) {
      const raison = String((casse && casse.last_error) || lt.last_error || '').split('\n')[0].slice(0, 300);
      return { etat: 'fini', issue: 'echec', sorties: sortiesDe(lt.id), raison, lien };
    }
    // La MR demandée que la forge a refusée : la branche est poussée, la demande ne l'est pas.
    const mrRatee = (passage.state || {}).mr ? siens.find((d) => String(d.git_note || '').startsWith('mr-error')) : null;
    if (mrRatee) return { etat: 'fini', issue: 'echec', sorties: sortiesDe(lt.id), raison: `${mrRatee.dir_label || '?'} : ${String(mrRatee.git_note).replace(/^mr-error:\s*/, '')}`, lien };
    const sorties = sortiesDe(lt.id);
    return { etat: 'fini', issue: sorties.perimetre.length ? 'fait' : 'sans_depot', sorties, lien };
  },

  arreter(passage) {
    const porte = ordonnanceur.jobLocalEnCoursPour(Number(passage.ref_id));
    if (porte) ordonnanceur.stopJob(porte.jobId);
  },

  perimetreDe,
};
