'use strict';
/* À JOUR ? — une branche a-t-elle tout ce que porte sa branche de référence, dépôt par dépôt ?
   La paire vient du PÉRIMÈTRE, où chaque dépôt a la sienne : `base` est la référence, `head` la branche à tenir à
   jour (les champs `source` / `cible`, facultatifs, imposent la même paire à tous). Rien n'est écrit : on compte
   les commits qui manquent, puis on joue le merge À BLANC (`gitmerge.retard`) pour savoir s'il conflirait.
   Trois issues, la pire l'emporte sur le périmètre : `a_jour`, `en_retard` (tout ce qui manque se merge sans
   conflit), `conflit`. Pour un traitement dépôt par dépôt — une approbation, un todo chacun — on le place dans le
   corps d'un Pour chaque. Le périmètre sort réduit aux dépôts de l'issue, prêt pour un Git « merge » sans branches. */
const { t } = require('../../../core/i18n');
const { getConfig } = require('../../../data/config');
const gitmerge = require('../../../git/gitmerge');
const demoMode = require('../../../demo/mode');
const depots = require('../depots');

module.exports = {
  type: 'a_jour',
  sansLien: true,   // ne crée aucun objet : pas de sortie « lien » (voir `catalogue.sortiesDe`)
  famille: 'controle',
  champs: [
    { cle: 'source', type: 'branche' },
    { cle: 'cible', type: 'branche' },
  ],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }, { cle: 'etat', type: 'texte' }, { cle: 'branches', type: 'texte' }, { cle: 'retard', type: 'nombre' }],
  issues: [{ cle: 'a_jour', sansFleche: 'fin' }, { cle: 'en_retard', sansFleche: 'fin' }, { cle: 'conflit', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['declencheur.horaire', 'pour_chaque', 'a_jour', 'approbation', 'git'], avant: [], guide: 'a-jour' },
  ecritDehors: () => false,

  async demarrer(ctx, entrees, params) {
    const perimetre = (entrees.perimetre || []).map((p) => ({ ...p }));
    if (!perimetre.length) return { issue: 'echec', sorties: {}, raison: t('pl.err.perimetre-vide') };
    const cfg = getConfig();
    const lignes = [];
    const erreurs = [];
    for (const p of perimetre) {
      const repo = depots.depot(p.repo_id);
      const projet = repo ? repo.project : `#${p.repo_id}`;
      const source = String(params.source || p.base || '').trim();
      const cible = String(params.cible || p.head || '').trim();
      if (!source || !cible) { erreurs.push(t('pl.err.a-jour-branches', { depot: projet })); continue; }
      if ((!params.source || !params.cible) && !depots.branchesDuDepot(p)) { erreurs.push(t('pl.err.branches-de-fork', { depot: projet })); continue; }
      try {
        // En démo la forge n'existe pas : un retard sans conflit, pour que le montage se lise jusqu'à l'approbation.
        const r = demoMode.isDemo() ? { retard: 3, conflit: false, fichiers: [] } : await gitmerge.retard(cfg, { repo_id: p.repo_id, source, target: cible });
        lignes.push({ p: { ...p, base: source, head: cible }, projet, source, cible, ...r });
        ctx.journal(t(r.retard ? (r.conflit ? 'pl.log.a-jour-conflit' : 'pl.log.a-jour-retard') : 'pl.log.a-jour-ok', { projet, source, cible, n: r.retard, count: r.retard }));
      } catch (e) { erreurs.push(`${projet} : ${String(e.message).split('\n')[0]}`); }
    }
    if (erreurs.length) return { issue: 'echec', sorties: { perimetre }, raison: erreurs.join(' ; ') };
    const conflits = lignes.filter((l) => l.retard && l.conflit);
    const retards = lignes.filter((l) => l.retard && !l.conflit);
    const issue = conflits.length ? 'conflit' : (retards.length ? 'en_retard' : 'a_jour');
    const retenues = issue === 'conflit' ? conflits : (issue === 'en_retard' ? retards : lignes);
    const phrase = (l) => {
      if (!l.retard) return t('pl.rendu.a-jour-ok', { projet: l.projet, source: l.source, cible: l.cible });
      const base = t('pl.rendu.a-jour-retard', { projet: l.projet, source: l.source, cible: l.cible, n: l.retard, count: l.retard });
      if (!l.conflit) return base;
      return `${base} ${l.fichiers.length ? t('pl.rendu.a-jour-conflit', { fichiers: l.fichiers.slice(0, 5).join(', '), n: l.fichiers.length, count: l.fichiers.length }) : t('pl.rendu.a-jour-sans-ancetre')}`;
    };
    return {
      issue,
      sorties: {
        perimetre: retenues.map((l) => l.p),
        // Ce qui n'est pas à jour, conflits d'abord ; tout à jour : chaque dépôt le dit.
        etat: (issue === 'a_jour' ? lignes : [...conflits, ...retards]).map((l) => `- ${phrase(l)}`).join('\n'),
        branches: retenues.map((l) => `${l.projet} : ${l.source} → ${l.cible}`).join(', '),
        retard: conflits.length + retards.length,
      },
    };
  },
  etat: () => ({ etat: 'en_cours' }),
};
