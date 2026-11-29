'use strict';
/* MERGE REQUEST : agir sur la MR du périmètre, par le client de forge (`clientFor(repo)`, GitLab et GitHub).
   — `ouvrir` : pour un périmètre qui ne vient pas d'un Codage ; une MR déjà ouverte sur la branche est
     reprise, pas dupliquée ;
   — `prete` : de brouillon à prête ; `commenter` : un texte à variables ; `merger`.
   Instantané : la réponse de la forge donne `fait` ou `echec`. Le périmètre sort complété de sa MR. */
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const { getConfig } = require('../../../data/config');
const forge = require('../../../forge');
const discover = require('../../../notes/discover');
const demoMode = require('../../../demo/mode');
const { rememberMergeOpts } = require('../../../session/mrs');
const depots = require('../depots');

const ECRIT = ['prete', 'commenter', 'merger'];

module.exports = {
  type: 'merge_request',
  famille: 'operation',
  donneMr: (params) => params.variante === 'ouvrir',
  exigeMr: (params) => ECRIT.includes(params.variante),
  champs: [
    { cle: 'variante', type: 'choix', choix: ['ouvrir', 'prete', 'commenter', 'merger'], defaut: 'prete', obligatoire: true },
    { cle: 'titre', type: 'texte', visibleSi: { cle: 'variante', vaut: 'ouvrir' } },
    { cle: 'brouillon', type: 'case', defaut: false, visibleSi: { cle: 'variante', vaut: 'ouvrir' } },
    { cle: 'squash', type: 'case', defaut: false, visibleSi: { cle: 'variante', parmi: ['ouvrir', 'merger'] } },
    { cle: 'supprimer_branche', type: 'case', defaut: false, visibleSi: { cle: 'variante', parmi: ['ouvrir', 'merger'] } },
    { cle: 'texte', type: 'texte_long', visibleSi: { cle: 'variante', vaut: 'commenter' }, obligatoire: true },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['verification', 'merge_request', 'jira'], avant: ['codage'], guide: 'merge-request' },
  ecritDehors: (params) => ECRIT.includes(params.variante),

  async demarrer(ctx, entrees, params) {
    const cfg = getConfig();
    const perimetre = (entrees.perimetre || []).map((p) => ({ ...p }));
    // Un périmètre vide (aucun dépôt de tests séparé, par exemple) : rien à faire, et ce n'est pas un échec.
    if (!perimetre.length) { ctx.journal(t('pl.log.mr-rien')); return { issue: 'fait', sorties: { perimetre } }; }
    const erreurs = [];
    let premier = null;
    for (const p of perimetre) {
      const repo = depots.depot(p.repo_id);
      if (!repo) { erreurs.push(t('pl.err.depot-inconnu', { depot: `#${p.repo_id}` })); continue; }
      try {
        const api = forge.clientFor(repo);
        let mr = depots.mrDe(p);
        let iid = p.mr_iid || (mr && mr.iid) || null;
        if (params.variante === 'ouvrir') {
          if (!iid) {
            if (!p.head) throw new Error(t('pl.err.branche-requise', { depot: repo.project }));
            let cible = p.base;
            if (!cible) { const b = await api.listBranches(cfg, repo.project); cible = b.default || 'main'; }
            const cree = await api.createMergeRequest(cfg, repo.project, {
              source_branch: p.head, target_branch: cible, title: String(params.titre || '').trim() || p.head,
              squash: !!params.squash, removeSourceBranch: !!params.supprimer_branche, ...(params.brouillon ? { draft: true } : {}),
            });
            iid = cree.iid;
            p.mr_url = cree.web_url || null;
            try { discover.upsertMrFromApi(repo.id, await api.getMergeRequest(cfg, repo.project, iid)); } catch { /* la découverte la rangera */ }
            rememberMergeOpts(repo.id, iid, !!params.squash, !!params.supprimer_branche);
            ctx.journal(t('pl.log.mr-ouverte', { projet: repo.project, iid }));
          } else ctx.journal(t('pl.log.mr-reprise', { projet: repo.project, iid }));
        } else {
          if (!iid) throw new Error(t('pl.err.pas-de-mr', { projet: repo.project }));
          if (demoMode.isDemo()) { /* en démo la forge n'existe pas : l'écriture est décorative */ }
          else if (params.variante === 'prete') await api.markMergeRequestReady(cfg, repo.project, iid);
          else if (params.variante === 'commenter') await api.postMrNote(cfg, repo.project, iid, String(params.texte || ''));
          else if (params.variante === 'merger') {
            const r = await api.mergeMergeRequest(cfg, repo.project, iid, { squash: !!params.squash, removeSourceBranch: !!params.supprimer_branche });
            if (r && r.state === 'merged' && mr) db.prepare('UPDATE mr SET closed_seen = 1 WHERE id = ?').run(mr.id);
          }
          ctx.journal(t(`pl.log.mr-${params.variante}`, { projet: repo.project, iid }));
        }
        mr = depots.mrDe({ ...p, mr_iid: iid });
        p.mr_iid = iid;
        if (mr) { p.mr_id = mr.id; p.mr_url = p.mr_url || mr.web_url || null; if (!premier) premier = mr.id; }
      } catch (e) { erreurs.push(`${repo.project} : ${String(e.message).split('\n')[0]}`); }
    }
    const lien = premier ? { genre: 'mr', id: premier } : null;
    if (erreurs.length) return { issue: 'echec', sorties: { perimetre }, raison: erreurs.join(' ; '), lien };
    return { issue: 'fait', sorties: { perimetre }, lien };
  },
  etat: () => ({ etat: 'en_cours' }),
};
