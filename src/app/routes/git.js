'use strict';
/* L’onglet Git : la palette de commandes, l’exécution multi-dépôts, l’explorateur de branches, les branches de MR mergées, les opérations restaurables, et ce qu’une branche sait dire de son auteur.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const { app } = require('../app');
const db = require('../../db');
const configModule = require('../../data/config');
const { getConfig, updateConfig } = configModule;
const i18n = require('../../core/i18n');
const { t } = i18n;
const gitops = require('../../git/gitops');
const gitgraph = require('../../git/gitgraph');
const jobs = require('../../jobs');
const forge = require('../../forge');
const git = require('../../git/git');
const demoGit = require('../../demo/git');
const demoMode = require('../../demo/mode');
const aisession = require('../../agent/aisession');
const localrepos = require('../../git/localrepos');
const { wrap } = require('../http');
const { cacheExplorateur, crypto, nommerBranches, refUrl } = require('../lib/branches');
const { rememberMergeOpts } = require('../lib/merge');

/* ---------- Commandes Git (palette + exécution multi-projets) ---------- */
/* LES COMMANDES LIVRÉES SUIVENT LA LANGUE. Elles sont semées en base en français (`db/schema/13-local-config.js`) :
   tant que leur libellé est resté celui du semis, il est rendu dans la langue de l'interface ; renommé, il est à
   l'utilisateur et ne bouge plus. */
const DEFAUTS_GIT = ['fetch', 'statut', 'tirer', 'elaguer', 'derniers'];
const libelleGit = (label) => {
  const d = DEFAUTS_GIT.find((x) => i18n.dict.fr[`git.cmd.defaut.${x}`] === label);
  return d ? i18n.t(`git.cmd.defaut.${d}`) : label;
};
const demoGitCommands = () => [
  { id: 1, label: i18n.t('git.cmd.defaut.fetch'), command: 'fetch --all --prune', sort_order: 0 },
  { id: 2, label: i18n.t('git.cmd.defaut.statut'), command: 'status --short --branch', sort_order: 1 },
  { id: 3, label: i18n.t('git.cmd.defaut.tirer'), command: 'pull --ff-only', sort_order: 2 },
  { id: 4, label: i18n.t('git.cmd.defaut.derniers'), command: 'log --oneline -10', sort_order: 3 },
];
// Palette (Réglages → Git) : CRUD. Le `command` = arguments git figés (sans le mot « git »).
app.get('/api/git-commands', wrap((req, res) => {
  if (demoMode.isDemo()) return res.json(demoGitCommands());
  res.json(db.prepare('SELECT id, label, command, sort_order FROM git_command ORDER BY sort_order, id').all().map((c) => ({ ...c, label: libelleGit(c.label) })));
}));
app.post('/api/git-commands', wrap((req, res) => {
  if (demoMode.isDemo()) return res.json({ demo: true });
  const label = String((req.body && req.body.label) || '').trim();
  const command = String((req.body && req.body.command) || '').trim();
  if (!label || !command) throw new Error(t('err.gitcmd.label-command-required'));
  // Le même filtre qu'à l'exécution : une entrée de palette refusée ne s'enregistre pas.
  localrepos.assertSafeGitArgs(localrepos.parseGitArgs(command));
  const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM git_command').get().m;
  const info = db.prepare('INSERT INTO git_command (label, command, sort_order, created_at) VALUES (?, ?, ?, ?)')
    .run(label, command, max + 1, new Date().toISOString());
  res.json(db.prepare('SELECT id, label, command, sort_order FROM git_command WHERE id = ?').get(info.lastInsertRowid));
}));
app.put('/api/git-commands/:id', wrap((req, res) => {
  if (demoMode.isDemo()) return res.json({ demo: true });
  const cur = db.prepare('SELECT * FROM git_command WHERE id = ?').get(Number(req.params.id));
  if (!cur) throw new Error(t('err.gitcmd.unknown'));
  const label = String((req.body && req.body.label) != null ? req.body.label : cur.label).trim();
  const command = String((req.body && req.body.command) != null ? req.body.command : cur.command).trim();
  if (!label || !command) throw new Error(t('err.gitcmd.label-command-required'));
  localrepos.assertSafeGitArgs(localrepos.parseGitArgs(command));
  db.prepare('UPDATE git_command SET label = ?, command = ? WHERE id = ?').run(label, command, cur.id);
  res.json(db.prepare('SELECT id, label, command, sort_order FROM git_command WHERE id = ?').get(cur.id));
}));
app.delete('/api/git-commands/:id', wrap((req, res) => {
  if (demoMode.isDemo()) return res.json({ demo: true });
  db.prepare('DELETE FROM git_command WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
}));
// Exécute la commande git à la racine de chaque projet local sélectionné → bilan par projet.
app.post('/api/git-run', wrap(async (req, res) => {
  const targets = Array.isArray(req.body && req.body.targets) ? req.body.targets : [];
  const command = String((req.body && req.body.command) || '');
  res.json(await localrepos.runCommand(targets, command));
}));
// Aperçu : ne modifie rien, sert de confirmation.
/* ---------- B7 : les branches des merge requests mergées ----------
   Fin de sprint, trente branches mortes dans quatre dépôts : on les supprimait une à une dans
   l'interface de la forge, ou on les laissait pourrir. Elles sont TOUTES connues ici — une
   merge request vue fermée porte sa branche source. On rend la liste, groupée par dépôt ;
   l'écran la charge dans le lot de suppression, et c'est l'APERÇU habituel qui dit, branche
   par branche, si elle existe encore, si elle est protégée et si c'est sûr. Rien n'est
   supprimé sans passer par là. */
app.get('/api/git/merged-branches', wrap((req, res) => {
  const rows = db.prepare(`SELECT mr.repo_id, repo.project, mr.source_branch AS branch,
      COUNT(*) AS n, MAX(mr.iid) AS iid
    FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.closed_seen = 1 AND mr.source_branch IS NOT NULL AND mr.source_branch != ''
      AND repo.enabled = 1
      /* Fermée SANS merge, la branche porte un travail que main n'a pas : elle n'est pas morte.
         Une MR fermée dont la forge n'a rien dit (ni date de merge, ni de fermeture) reste listée :
         l'aperçu, branche par branche, dira si elle est mergée. */
      AND NOT (mr.merged_at IS NULL AND mr.closed_at IS NOT NULL)
      /* Une branche encore portée par une merge request OUVERTE n'est pas morte : deux merge
         requests ont pu se succéder sur la même branche. */
      AND NOT EXISTS (SELECT 1 FROM mr m2 WHERE m2.repo_id = mr.repo_id
        AND m2.source_branch = mr.source_branch AND (m2.closed_seen IS NULL OR m2.closed_seen = 0))
    GROUP BY mr.repo_id, mr.source_branch
    ORDER BY repo.project, mr.source_branch`).all();
  const parDepot = new Map();
  for (const r of rows) {
    if (!parDepot.has(r.repo_id)) parDepot.set(r.repo_id, { repo_id: r.repo_id, project: r.project, refs: [] });
    parDepot.get(r.repo_id).refs.push({ name: r.branch, iid: r.iid });
  }
  res.json({ total: rows.length, repos: [...parDepot.values()] });
}));
app.post('/api/git/preview', wrap(async (req, res) => {
  res.json(await gitops.preview(req.body || {}));
}));
// Exécution : passe par la file de jobs, car le fetch de sécurité qui précède
// chaque suppression peut être long (clonage initial d'un gros dépôt).
app.post('/api/git/execute', wrap(async (req, res) => {
  // En démo, les écritures sont purement décoratives : on ne touche à rien (pas de job).
  if (demoGit.isDemo()) return res.json({ demo: true });
  res.json(jobs.startGitJob(req.body || {}));
}));
// Historique, avec ce qu'il faut pour proposer la restauration.
app.get('/api/git/ops', wrap((req, res) => {
  const rows = db.prepare('SELECT * FROM git_op ORDER BY id DESC LIMIT 200').all();
  res.json(rows.map((o) => ({
    ...o,
    restorable: gitops.isDestructive(o.action) && o.status === 'done' && !!o.ref_sha && !o.restored_at,
  })));
}));
app.post('/api/git/ops/:id/restore', wrap(async (req, res) => {
  res.json(jobs.startGitJob({ restoreOpId: Number(req.params.id) }));
}));
app.get('/api/git/branches', wrap(async (req, res) => {
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(Number(req.query.repo_id));
  if (!repo) throw new Error(t('err.depot-introuvable'));
  if (demoGit.isDemo()) return res.json(demoGit.branches(repo.project, repo.id));
  const cfg = getConfig();
  const [branches, mrs, tags] = await Promise.all([
    forge.clientFor(repo).listBranchesFull(cfg, repo.project),
    forge.clientFor(repo).listAllMRs(cfg, repo.project).catch(() => []),
    forge.clientFor(repo).listTags(cfg, repo.project).catch(() => []),
  ]);
  const defaultBranch = (branches.find((b) => b.default) || {}).name || 'main';
  await git.ensureRepo(cfg, repo, () => {});
  const cwd = git.cloneDirFor(cfg, repo);
  await gitgraph.fetchRepo(cwd, () => {});
  /* A33 — L'ANALYSE EST MISE EN CACHE, PAR ÉTAT DU DÉPÔT. Elle lit le graphe et une lignée par
     branche : quelques secondes sur un dépôt à deux cents branches, à ne pas repayer pour un
     résultat IDENTIQUE — rien n'a bougé entre deux clics. La clé est l'empreinte des sommets : dès
     qu'une branche avance, apparaît ou disparaît, elle change et l'analyse repart. Un cache
     daté aurait menti dans l'autre sens (périmé alors que rien n'a changé, ou l'inverse). */
  const empreinte = crypto.createHash('sha1')
    .update(branches.map((b) => `${b.name}:${b.sha}`).sort().join('\n'))
    .digest('hex');
  let rows = cacheExplorateur.get(repo.id);
  if (!rows || rows.empreinte !== empreinte) {
    rows = { empreinte, lignes: await gitgraph.analyzeBranches(cwd, { branches, defaultBranch, mrs }) };
    cacheExplorateur.set(repo.id, rows);
  }
  rows = rows.lignes.map((r) => ({ ...r }));   // copie : `nommerBranches` annote, sans polluer le cache
  // Tags triés par date de création décroissante. GitLab n'expose pas de date de
  // création de tag distincte : on trie sur committed_date (date du commit pointé),
  // le meilleur proxy disponible — exact pour un tag léger, très proche pour un annoté.
  const tagsSorted = tags.slice().sort((a, b) => (Date.parse(b.committed_date || 0) || 0) - (Date.parse(a.committed_date || 0) || 0));
  // Branche(s) portant chaque tag (commit contenu), sur le graphe du clone lu une fois. Borné à 200 tags.
  const graphe = await gitgraph.chargerGraphe(cwd, ['refs/remotes']);
  for (const tg of tagsSorted.slice(0, 200)) tg.branches = gitgraph.branchesPortant(graphe, tg.sha, defaultBranch);
  /* …et celle où il a été POSÉ, pour le dessiner sur sa ligne dans la frise : tous allaient sur la branche par
     défaut, qui contient aussi les commits des branches mergées. Une histoire de premier parent par branche
     candidate, sur la plus longue période de la frise. */
  const depuis = new Date(Date.now() - 400 * 86400000).toISOString();
  const fps = new Map();
  const fp = (b) => { if (!fps.has(b)) fps.set(b, git.premiersParents(cwd, b, { depuis })); return fps.get(b); };
  await gitgraph.parLots(tagsSorted.slice(0, 200), 6, async (tg) => { tg.branche = await git.brancheDuTag(tg.sha, tg.branches, defaultBranch, fp); });
  nommerBranches(repo.id, rows);
  res.json({ project: repo.project, repo_id: repo.id, forge: forge.forgeOf(repo), default: defaultBranch, branches: rows, tags: tagsSorted });
}));
// Auteur PRÉCIS d'un tag, à la demande (l'API GitLab n'expose pas le tagger d'un tag
// annoté). Lu dans le clone local via git ; le clone est déjà présent quand on est
// dans l'explorateur, on le (re)fetch au besoin.
app.get('/api/git/tag-author', wrap(async (req, res) => {
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(Number(req.query.repo_id));
  if (!repo) throw new Error(t('err.depot-introuvable'));
  const tag = String(req.query.tag || '').trim();
  if (!tag || /[\s\x00-\x1f~^:?*[\\]/.test(tag)) throw new Error(t('err.tag-invalide'));
  if (demoGit.isDemo()) return res.json(demoGit.tagAuthor(repo.project, tag));
  const cwd = await git.ensureRepo(getConfig(), repo, () => {});
  res.json(await git.tagAuthor(cwd, tag));
}));
app.get('/api/git/find-ref', wrap(async (req, res) => {
  const cfg = getConfig();
  const name = String(req.query.name || '').trim();
  if (!name) throw new Error(t('err.ref-name-required'));
  const type = ['branch', 'tag'].includes(req.query.type) ? req.query.type : 'both';
  const kinds = type === 'both' ? ['branch', 'tag'] : [type];
  if (demoGit.isDemo()) return res.json(demoGit.findRef(name, type, db.prepare('SELECT id, project FROM repo WHERE enabled = 1').all()));
  if (!forge.isConfigured(cfg, 'gitlab') && !forge.isConfigured(cfg, 'github')) throw new Error(t('err.aucune-forge-configuree'));
  const repos = db.prepare('SELECT * FROM repo WHERE enabled = 1').all();
  const results = await Promise.all(repos.map(async (r) => {
    const matches = [];
    let error = null;
    for (const kind of kinds) {
      try {
        const ref = await forge.clientFor(r).getRef(cfg, r.project, kind, name);
        if (ref) matches.push({
          kind,
          sha: (ref.commit && (ref.commit.short_id || String(ref.commit.id).slice(0, 8))) || '',
          fullSha: (ref.commit && ref.commit.id) || '',
          date: (ref.commit && ref.commit.committed_date) || null,
          author: (ref.commit && ref.commit.author_name) || '',
          url: forge.refUrl(cfg, r, kind, name),
        });
      } catch (e) { error = String(e.message).slice(0, 200); }
    }
    // Pour un tag trouvé, on renseigne aussi la (les) branche(s) qui le portent — via le
    // clone local, comme dans l'explorateur. Best-effort : ne bloque jamais le résultat.
    const tagMatch = matches.find((m) => m.kind === 'tag');
    if (tagMatch && tagMatch.fullSha) {
      try {
        const cwd = await git.ensureRepo(cfg, r, () => {});
        tagMatch.branches = await git.branchesForCommitDetailed(cwd, tagMatch.fullSha);
      } catch { /* clone injoignable : on garde le tag sans sa branche */ }
    }
    matches.forEach((m) => { delete m.fullSha; });
    return { project: r.project, repo_id: r.id, matches, error };
  }));
  res.json({ name, type, repos: results });
}));
/* TAGS POSÉS SUR UNE PÉRIODE, tous dépôts actifs confondus : « qu'a-t-on livré ces deux
   semaines ? » se répond par un tableau à coller dans Teams, pas en ouvrant vingt dépôts. La date
   d'un tag est sa date de CRÉATION quand la forge la donne (GitLab, tag annoté), sinon celle du
   commit pointé ; un dépôt dont la forge ne date pas ses tags (GitHub) est lu dans le clone
   local, best-effort — un tag qu'on n'arrive pas à dater est COMPTÉ, jamais inventé. Les bornes
   sont des jours, inclusifs, dans l'heure du serveur. */
function bornesPeriode(q) {
  const from = String(q.from || '').trim();
  const to = String(q.to || '').trim();
  if (!from || !to) throw new Error(t('err.git.period-required'));
  const jour = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(`${s}T00:00:00`));
  if (!jour(from) || !jour(to)) throw new Error(t('err.git.period-invalid'));
  if (from > to) throw new Error(t('err.git.period-order'));
  return { from, to, debut: Date.parse(`${from}T00:00:00`), fin: Date.parse(`${to}T23:59:59.999`) };
}
app.get('/api/git/tags-period', wrap(async (req, res) => {
  const { from, to, debut, fin } = bornesPeriode(req.query);
  const repos = db.prepare('SELECT * FROM repo WHERE enabled = 1 ORDER BY project').all();
  if (demoGit.isDemo()) return res.json(demoGit.tagsPeriod(from, to, repos));
  const cfg = getConfig();
  if (!forge.isConfigured(cfg, 'gitlab') && !forge.isConfigured(cfg, 'github')) throw new Error(t('err.aucune-forge-configuree'));
  const premiereLigne = (m) => String(m || '').split('\n')[0].trim().slice(0, 200);
  const results = await Promise.all(repos.map(async (r) => {
    const base = { project: r.project, repo_id: r.id, forge: forge.forgeOf(r), tags: [], undated: 0, error: null };
    try {
      let tags = await forge.clientFor(r).listTags(cfg, r.project);
      if (tags.some((x) => !x.created_at && !x.committed_date)) {
        try {
          const cwd = await git.ensureRepo(cfg, r, () => {});
          const dates = await git.tagDates(cwd);
          tags = tags.map((x) => (dates.has(x.name)
            ? { ...x, created_at: x.created_at || dates.get(x.name).date, message: x.message || dates.get(x.name).message }
            : x));
        } catch { /* clone injoignable : les tags restent sans date, et c'est dit */ }
      }
      for (const x of tags) {
        const d = Date.parse(x.created_at || x.committed_date || '');
        if (isNaN(d)) { base.undated++; continue; }
        if (d < debut || d > fin) continue;
        base.tags.push({ name: x.name, date: new Date(d).toISOString(), message: premiereLigne(x.message), author: x.author || '', url: forge.refUrl(cfg, r, 'tag', x.name) });
      }
      base.tags.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    } catch (e) { base.error = String(e.message).slice(0, 200); }
    return base;
  }));
  res.json({ from, to, repos: results });
}));
// Banc d'essai « reprise de session IA » (Réglages → AI sessions). Enchaîne deux passes
// dans la même session d'agent pour vérifier que la reprise conserve le contexte. Appel
// direct (hors file de jobs) : c'est un diagnostic manuel, lancé à la demande.
app.post('/api/ai-sessions/test', wrap(async (req, res) => {
  const logs = [];
  const result = await aisession.runSessionTest((m) => logs.push(m));
  res.json({ ...result, logs });
}));
// Création d'une MR depuis l'explorateur : générique (pas liée à une session).
// La même mécanique que Dev IA — titre + création via l'API GitLab — mais entre
// une branche et sa branche source (déduite dans l'explorateur), pas un task_target.
app.post('/api/git/mr', wrap(async (req, res) => {
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(Number(req.body && req.body.repo_id));
  if (!repo) throw new Error(t('err.depot-introuvable'));
  const source = String(req.body.source || '').trim();
  const target = String(req.body.target || '').trim();
  const title = String(req.body.title || '').trim() || source;
  if (!source || !target) throw new Error(t('err.git.mr-missing-refs'));
  if (source === target) throw new Error(t('err.git.mr-same-ref'));
  const squash = !!(req.body && req.body.squash);
  const removeSourceBranch = !!(req.body && req.body.removeSourceBranch);
  const mr = await forge.clientFor(repo).createMergeRequest(getConfig(), repo.project, {
    source_branch: source, target_branch: target, title, squash, removeSourceBranch,
  });
  rememberMergeOpts(repo.id, mr.iid, squash, removeSourceBranch);
  res.json({ iid: mr.iid, url: mr.web_url });
}));
// La langue est posée avant la première requête : les messages d’erreur du serveur
// sont de l’interface, ils doivent sortir dans la bonne langue dès le démarrage.
i18n.setLang(getConfig().language);
/* CE QUE L'ARRÊT PRÉCÉDENT A COUPÉ EN PLEIN VOL. Les jobs ont été marqués `interrupted` au
   chargement de la base ; les sessions et vérifications qu'ils portaient, elles, seraient
   restées « en cours » à jamais — sans bouton pour repartir ni pour arrêter. On le fait ici,
   après `setLang`, pour que la raison inscrite sur la carte sorte dans la bonne langue. */
{
  const repris = db.reconcilierTravauxCoupes(t('err.interrompu-par-arret'), t('err.interrompu-par-arret-question'));
  // L'étape tests d'une chaîne coupée en route : le clone de l'utilisateur revient sur son origine s'il est propre.
  try { require('../../jobs/chaine-verif').reprendreApresRedemarrage(); } catch (e) { console.warn(`[chaine] ${e.message}`); }
  const total = repris.sessions + repris.horsDepot + repris.questions + repris.verifications;
  if (total) {
    console.log(t('log.start.reconciled', {
      sessions: repris.sessions, horsDepot: repris.horsDepot, questions: repris.questions, verifications: repris.verifications,
    }));
  }
}
