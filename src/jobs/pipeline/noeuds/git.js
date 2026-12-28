'use strict';
/* GIT : une opération multi-dépôts sur le périmètre.
   — `branche` et `tag` : par la file (`startGitJob`), comme l'écran Git → Actions ; une ligne `git_op` par dépôt ;
   — `merge` branche → branche : `gitmerge.demarrer`, commit et push quand rien ne conflit ; un CONFLIT s'arrête
     sur « À toi » avec le lien vers Git → Merge — résolu là-bas, le lancement repart. Sans source ni cible, CHAQUE
     DÉPÔT merge sa base dans sa branche (la paire du périmètre) : c'est la suite d'un nœud « À jour ? » ;
   — `commande` : une commande enregistrée (Git → Commandes), jouée dans le clone local de chaque dépôt.
   Le périmètre sort mis à jour : la branche créée ou la cible du merge devient sa branche. */
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const { getConfig } = require('../../../data/config');
const gitmerge = require('../../../git/gitmerge');
const localrepos = require('../../../git/localrepos');
const demoMode = require('../../../demo/mode');
const { active, queue } = require('../../file');
const ordonnanceur = require('../../ordonnanceur');
const { cloneLocalDe } = require('../../plan-verif');
const depots = require('../depots');

const vivant = (jobId) => active.has(Number(jobId)) || queue.some((e) => e.jobId === Number(jobId));
const v = (cle, vaut) => ({ cle: 'variante', ...(Array.isArray(vaut) ? { parmi: vaut } : { vaut }) });

module.exports = {
  type: 'git',
  famille: 'operation',
  champs: [
    { cle: 'variante', type: 'choix', choix: ['branche', 'merge', 'tag', 'commande'], defaut: 'branche', obligatoire: true },
    { cle: 'nom', type: 'branche', visibleSi: v('variante', ['branche', 'tag']), obligatoire: true },
    { cle: 'depuis', type: 'branche', visibleSi: v('variante', ['branche', 'tag']) },
    { cle: 'message', type: 'texte', visibleSi: v('variante', ['tag', 'merge']) },
    // Facultatives : vides, c'est la paire de chaque dépôt du périmètre (sa base → sa branche).
    { cle: 'source', type: 'branche', visibleSi: v('variante', 'merge') },
    { cle: 'cible', type: 'branche', visibleSi: v('variante', 'merge') },
    { cle: 'commande', type: 'texte', visibleSi: v('variante', 'commande'), obligatoire: true },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }, { cle: 'sortie', type: 'texte' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['declencheur.horaire', 'git', 'verification'], avant: [], guide: 'git' },
  // Pousser un tag, merger dans une branche : cela écrit chez les autres, et se coche. Une commande libre
  // aussi : la palette laisse passer `push`, `merge`, `reset`.
  ecritDehors: (params) => ['tag', 'merge', 'commande'].includes(params.variante),

  async demarrer(ctx, entrees, params) {
    const perimetre = (entrees.perimetre || []).map((p) => ({ ...p }));
    if (!perimetre.length) return { issue: 'echec', sorties: {}, raison: t('pl.err.perimetre-vide') };
    const variante = params.variante || 'branche';
    if (variante === 'branche' || variante === 'tag') {
      const depuis = (p) => String(params.depuis || p.head || p.base || '').trim();
      if (demoMode.isDemo()) {
        return { issue: 'fait', sorties: { perimetre: variante === 'branche' ? perimetre.map((p) => ({ ...p, base: depuis(p) || p.base, head: params.nom, head_sha: null })) : perimetre } };
      }
      const payload = {
        action: variante === 'branche' ? 'new_branch' : 'create_tag', name: String(params.nom || ''), message: String(params.message || ''),
        targets: perimetre.map((p) => ({ repo_id: p.repo_id, ref: depuis(p) })),
      };
      const avant = db.prepare('SELECT COALESCE(MAX(id), 0) m FROM git_op').get().m;
      const job = ordonnanceur.startGitJob(payload);
      return { ref_kind: 'job', ref_id: job.id, jobs: [job.id], state: { variante, job_id: job.id, avant, nom: payload.name, depuis: Object.fromEntries(perimetre.map((p) => [p.repo_id, depuis(p)])) } };
    }
    if (variante === 'commande') {
      const ligne = db.prepare('SELECT * FROM git_command WHERE label = ? OR id = ? ORDER BY id LIMIT 1').get(String(params.commande), Number(params.commande) || -1);
      const commande = ligne ? ligne.command : String(params.commande || '');
      const args = localrepos.parseGitArgs(commande);
      localrepos.assertSafeGitArgs(args);
      const sorties = [];
      const erreurs = [];
      for (const p of perimetre) {
        const repo = depots.depot(p.repo_id);
        const dir = repo ? await cloneLocalDe(repo) : null;
        if (!dir) { erreurs.push(t('task.chaine.scen.no-local-clone', { repo: repo ? repo.project : `#${p.repo_id}` })); continue; }
        /* La porte de l'écran Git → Commandes : ce dossier est celui de l'utilisateur, la commande y tourne
           SANS le jeton de la forge, sous un délai et une sortie plafonnée. Un code ≠ 0 est un échec du nœud. */
        const r = await localrepos.runGitAt(dir, args);
        const sortie = String(r.output || '').trim();
        sorties.push(`$ git ${args.join(' ')}  (${repo.project})\n${sortie}`);
        // Délai dépassé : le processus est tué, son code n'est pas 0 et la dernière ligne le dit.
        if (r.code !== 0) erreurs.push(`${repo.project} : ${(sortie.split('\n').filter(Boolean).pop() || `code ${r.code}`).slice(0, 300)}`);
      }
      if (erreurs.length) return { issue: 'echec', sorties: { perimetre, sortie: sorties.join('\n\n') }, raison: erreurs.join(' ; ') };
      return { issue: 'fait', sorties: { perimetre, sortie: sorties.join('\n\n').slice(0, 20000) } };
    }
    // merge : un dépôt après l'autre ; « déjà à jour » n'est pas une erreur.
    const cfg = getConfig();
    const merges = [];
    for (const p of perimetre) {
      const repo = depots.depot(p.repo_id);
      const source = String(params.source || p.base || '').trim();
      const cible = String(params.cible || p.head || '').trim();
      const paire = { repo_id: p.repo_id, source, cible };
      // Une branche lue dans le périmètre d'une merge request de fork n'est pas une branche de ce dépôt.
      if ((!params.source || !params.cible) && !depots.branchesDuDepot(p)) {
        merges.push({ ...paire, merge_id: null, deja: false, erreur: t('pl.err.branches-de-fork', { depot: repo ? repo.project : p.repo_id }) });
        continue;
      }
      try {
        const m = await gitmerge.demarrer(cfg, { repo_id: p.repo_id, source, target: cible });
        merges.push({ ...paire, merge_id: m.id });
        ctx.journal(t('pl.log.merge', { projet: repo ? repo.project : p.repo_id, etat: m.status }));
      } catch (e) {
        const deja = String(e.message) === t('err.merge.already-merged', { source, target: cible });
        merges.push({ ...paire, merge_id: null, deja, erreur: deja ? null : `${repo ? repo.project : p.repo_id} : ${String(e.message).split('\n')[0]}` });
      }
    }
    const premier = merges.find((m) => m.merge_id);
    return { ref_kind: 'git_merge', ref_id: premier ? premier.merge_id : 0, state: { variante, merges, message: String(params.message || '') } };
  },

  etat(passage) {
    const etat = passage.state || {};
    const perimetre = (passage.entrees.perimetre || []).map((p) => ({ ...p }));
    if (etat.variante === 'branche' || etat.variante === 'tag') {
      if (vivant(etat.job_id)) return { etat: 'en_cours', progression: { job_id: etat.job_id } };
      const job = db.prepare('SELECT status, message FROM job WHERE id = ?').get(etat.job_id);
      if (job && ['queued', 'running'].includes(job.status)) return { etat: 'en_cours' };
      if (job && job.status === 'stopped') return { etat: 'a_toi', raison: t('pl.atoi.arrete'), code: 'arrete', actions: ['rejouer', 'passer'] };
      const ops = db.prepare('SELECT * FROM git_op WHERE id > ? AND action = ? AND ref_name = ?').all(etat.avant || 0, etat.variante === 'branche' ? 'new_branch' : 'create_tag', etat.nom);
      const faits = new Set(ops.filter((o) => o.status === 'done').map((o) => o.repo_id));
      const manque = perimetre.filter((p) => !faits.has(p.repo_id));
      const sortie = etat.variante === 'branche'
        ? perimetre.filter((p) => faits.has(p.repo_id)).map((p) => ({ ...p, base: (etat.depuis || {})[p.repo_id] || p.base, head: etat.nom, head_sha: (ops.find((o) => o.repo_id === p.repo_id) || {}).ref_sha || null, mr_iid: undefined, mr_url: undefined, mr_id: undefined }))
        : perimetre;
      if (manque.length || (job && job.status === 'error')) {
        const raison = (job && job.status === 'error' && job.message) || t('pl.atoi.git-incomplet', { depots: manque.map((p) => (depots.depot(p.repo_id) || {}).project || p.repo_id).join(', ') });
        return { etat: 'fini', issue: 'echec', sorties: { perimetre: sortie }, raison };
      }
      return { etat: 'fini', issue: 'fait', sorties: { perimetre: sortie } };
    }
    // merge
    const lignes = (etat.merges || []).map((m) => ({ ...m, ligne: m.merge_id ? db.prepare('SELECT * FROM git_merge WHERE id = ?').get(m.merge_id) : null }));
    const echec = lignes.find((m) => m.erreur);
    if (echec) return { etat: 'fini', issue: 'echec', sorties: { perimetre }, raison: echec.erreur };
    const conflit = lignes.find((m) => m.ligne && m.ligne.status === 'conflict');
    if (conflit) return { etat: 'a_toi', raison: t('pl.atoi.conflit', { source: conflit.source, cible: conflit.cible }), code: 'conflit', lien: { genre: 'merge', id: conflit.merge_id }, actions: ['ouvrir', 'rejouer', 'passer'] };
    if (lignes.some((m) => m.ligne && ['ready', 'committed'].includes(m.ligne.status))) return { etat: 'suite' };
    if (lignes.some((m) => m.merge_id && !m.ligne && !m.pousse)) return { etat: 'a_toi', raison: t('pl.atoi.merge-abandonne'), code: 'abandonne', actions: ['rejouer', 'passer'] };
    const sortie = perimetre.map((p) => {
      const m = lignes.find((x) => x.repo_id === p.repo_id);
      return { ...p, head: (m && m.cible) || p.head, head_sha: (m && m.ligne && m.ligne.commit_sha) || null, mr_iid: undefined, mr_url: undefined, mr_id: undefined };
    });
    return { etat: 'fini', issue: 'fait', sorties: { perimetre: sortie }, lien: lignes[0] && lignes[0].merge_id ? { genre: 'merge', id: lignes[0].merge_id } : null };
  },

  /* Le merge est prêt (rien ne conflit, ou tout est résolu) : commit, puis push. */
  async poursuivre(ctx, passage) {
    const etat = passage.state || {};
    const cfg = getConfig();
    const merges = [];
    for (const m of etat.merges || []) {
      const ligne = m.merge_id ? db.prepare('SELECT * FROM git_merge WHERE id = ?').get(m.merge_id) : null;
      if (!ligne) { merges.push(m); continue; }
      try {
        if (ligne.status === 'ready') await gitmerge.commiter(m.merge_id, etat.message || `Merge ${m.source} → ${m.cible}`);
        const frais = db.prepare('SELECT * FROM git_merge WHERE id = ?').get(m.merge_id);
        if (frais.status === 'committed') await gitmerge.pousser(cfg, m.merge_id);
        merges.push({ ...m, pousse: true });
      } catch (e) { merges.push({ ...m, erreur: String(e.message).split('\n')[0] }); }
    }
    return { ref_kind: passage.ref_kind, ref_id: passage.ref_id, state: { ...etat, merges }, journal: false };
  },

  arreter(passage) {
    const etat = passage.state || {};
    if (etat.job_id && vivant(etat.job_id)) ordonnanceur.stopJob(etat.job_id);
  },
};
