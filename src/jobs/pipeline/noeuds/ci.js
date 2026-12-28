'use strict';
/* CI ? — où en est la CI d'une branche, dépôt par dépôt ? Le DERNIER pipeline lancé sur la branche, lu à la forge
   (`refPipeline` : GitLab et GitHub rendent le même verdict). La branche vient du PÉRIMÈTRE — chaque dépôt a la
   sienne — ou du champ `branche`, qui s'impose alors à tous. Rien n'est écrit, rien n'est relancé.
   Quatre issues, la pire l'emporte sur le périmètre : `rouge`, puis `en_cours` (elle tourne ou attend), puis `rien`
   (aucun pipeline, ou annulé : pas de verdict), puis `vert`. Dans le corps d'un Pour chaque, chaque dépôt a la
   sienne. Le périmètre sort réduit aux dépôts de l'issue.
   POUR FAIRE CORRIGER LE ROUGE PAR UN CODAGE, deux choses que le nœud suivant ne pouvait pas deviner. Le champ
   `branche_correctif` : au rouge, le périmètre sort avec la branche vérifiée en BASE et celle-là en branche de
   travail — sans lui, un Codage hériterait de la branche rouge elle-même et pousserait dessus. Et la sortie
   `journal` : les ZONES D'ÉCHEC du journal de chaque job rouge (à défaut sa fin), nettoyées et masquée comme à l'écran (`forge/journal-ci`) —
   du texte écrit par d'autres, que le moteur balise « non fiable » dans un prompt. Un journal illisible ne fait pas
   échouer le nœud : le verdict, lui, est lu. */
const { t } = require('../../../core/i18n');
const { getConfig } = require('../../../data/config');
const forge = require('../../../forge');
const demoMode = require('../../../demo/mode');
const depots = require('../depots');
const { extraireEchecs, masquesConfig } = require('../../../forge/journal-ci');

// Trois jobs par dépôt, l'extrait de chacun (`extraireEchecs` : les zones d'échec, puis la fin) : le tout reste sous
// le plafond d'une sortie texte, qui, elle, couperait par la fin.
const JOBS_MAX = 3, JOB_MAX = 5500, JOURNAL_MAX = 18000;
async function journalDe(client, cfg, repo, branche) {
  const jobs = await client.refPipelineEchecs(cfg, repo.project, branche);
  const blocs = [];
  for (const j of jobs.slice(0, JOBS_MAX)) {
    const titre = t('pl.rendu.ci-job', { projet: repo.project, job: j.name || j.id, etape: j.stage || '—' });
    let corps = j.url || '';
    if (j.logs) {
      try {
        corps = extraireEchecs(await client.jobLog(cfg, repo.project, j.id), { masques: masquesConfig(cfg), max: JOB_MAX }).texte;
      } catch (e) { corps = t('pl.rendu.ci-journal-illisible', { raison: String(e.message).split('\n')[0] }); }
    }
    blocs.push(`${titre}\n${corps}`.trim());
  }
  if (jobs.length > JOBS_MAX) blocs.push(t('pl.rendu.ci-jobs-autres', { n: jobs.length - JOBS_MAX }));
  return blocs;
}

const ISSUE_DE = { failed: 'rouge', running: 'en_cours', pending: 'en_cours', success: 'vert' };
const ORDRE = ['rouge', 'en_cours', 'rien', 'vert'];

module.exports = {
  type: 'ci',
  sansLien: true,   // ne crée aucun objet : pas de sortie « lien » (voir `catalogue.sortiesDe`)
  famille: 'controle',
  champs: [{ cle: 'branche', type: 'branche' }, { cle: 'branche_correctif', type: 'branche' }],
  entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }, { cle: 'etat', type: 'texte' }, { cle: 'branches', type: 'texte' }, { cle: 'rouges', type: 'nombre' }, { cle: 'journal', type: 'texte' }, { cle: 'pipeline_url', type: 'texte' }],
  issues: [{ cle: 'vert', sansFleche: 'fin' }, { cle: 'rouge', sansFleche: 'fin' }, { cle: 'en_cours', sansFleche: 'fin' }, { cle: 'rien', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  aide: { montage: ['declencheur.horaire', 'pour_chaque', 'ci', 'sortie'], avant: [], guide: 'ci' },
  ecritDehors: () => false,
  // Une branche par dépôt, pas une paire : la base du périmètre ne lui sert à rien.
  sansBase: true,

  async demarrer(ctx, entrees, params) {
    const perimetre = (entrees.perimetre || []).map((p) => ({ ...p }));
    if (!perimetre.length) return { issue: 'echec', sorties: {}, raison: t('pl.err.perimetre-vide') };
    const cfg = getConfig();
    const lignes = [];
    const erreurs = [];
    for (const p of perimetre) {
      const repo = depots.depot(p.repo_id);
      const projet = repo ? repo.project : `#${p.repo_id}`;
      const branche = String(params.branche || p.head || p.base || '').trim();
      if (!repo || !branche) { erreurs.push(t('pl.err.ci-branche', { depot: projet })); continue; }
      // La branche d'une merge request de fork n'est pas une branche de ce dépôt : on ne lirait pas la bonne CI.
      if (!params.branche && !depots.branchesDuDepot(p)) { erreurs.push(t('pl.err.branches-de-fork', { depot: projet })); continue; }
      try {
        // En démo la forge n'existe pas : une CI verte, le montage se termine comme un matin sans histoire.
        const r = demoMode.isDemo() ? { state: 'success', url: null } : await forge.clientFor(repo).refPipeline(cfg, repo.project, branche);
        const issue = ISSUE_DE[r.state] || 'rien';
        lignes.push({ p: { ...p, head: branche }, repo, projet, branche, issue, url: r.url || null });
        ctx.journal(t(`pl.log.ci-${issue}`, { projet, branche }));
      } catch (e) { erreurs.push(`${projet} : ${String(e.message).split('\n')[0]}`); }
    }
    if (erreurs.length) return { issue: 'echec', sorties: { perimetre }, raison: erreurs.join(' ; ') };
    const issue = ORDRE.find((i) => lignes.some((l) => l.issue === i));
    const retenues = lignes.filter((l) => l.issue === issue);
    const phrase = (l) => `${t(`pl.rendu.ci-${l.issue}`, { projet: l.projet, branche: l.branche })}${l.url ? ` ${l.url}` : ''}`;
    // Le pire d'abord ; tout vert : chaque dépôt le dit.
    const triees = [...lignes].sort((a, b) => ORDRE.indexOf(a.issue) - ORDRE.indexOf(b.issue));
    const blocs = [];
    if (issue === 'rouge' && !demoMode.isDemo()) {
      for (const l of retenues) {
        try { blocs.push(...await journalDe(forge.clientFor(l.repo), cfg, l.repo, l.branche)); }
        catch (e) { ctx.journal(t('pl.log.ci-journal-illisible', { projet: l.projet, raison: String(e.message).split('\n')[0] })); }
      }
    }
    let journal = blocs.join('\n\n');
    if (journal.length > JOURNAL_MAX) journal = journal.slice(-JOURNAL_MAX).replace(/^[^\n]*\n/, '');
    const correctif = String(params.branche_correctif || '').trim();
    return {
      issue,
      sorties: {
        // Au rouge, avec une branche de correctif : de quoi coder — depuis la branche rouge, sur une autre.
        perimetre: issue === 'rouge' && correctif ? retenues.map((l) => ({ repo_id: l.p.repo_id, base: l.branche, head: correctif })) : retenues.map((l) => l.p),
        journal,
        // L'adresse du pipeline de chaque dépôt retenu, à la forge : ce qu'on cherchait sous « lien ».
        pipeline_url: retenues.map((l) => l.url).filter(Boolean).join('\n'),
        etat: (issue === 'vert' ? triees : triees.filter((l) => l.issue !== 'vert')).map((l) => `- ${phrase(l)}`).join('\n'),
        branches: retenues.map((l) => `${l.projet} (${l.branche})`).join(', '),
        rouges: lignes.filter((l) => l.issue === 'rouge').length,
      },
    };
  },
  etat: () => ({ etat: 'en_cours' }),
};
