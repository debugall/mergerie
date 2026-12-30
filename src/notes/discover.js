'use strict';
const db = require('../db');
const { getConfig } = require('../data/config');
const forge = require('../forge');
const jira = require('../integrations/jira');
const notify = require('../core/notify');
const joignable = require('../core/joignable');
const notes = require('./notes');
const { etat } = require('../data/localstate');
const { noterMerge } = require('../data/mr-merge');
const { t } = require('../core/i18n');
const git = require('../git/git');
const mrref = require('../git/mrref');
const croisements = require('../review/croisements');
const retouches = require('../review/retouches');
const livraison = require('./livraison');
const tagsVus = require('./tags');
const nouvelles = require('./nouvelles');
const fs = require('fs');
const path = require('path');

/* LES QUATRE SHA QUI PERMETTENT DE RELIRE UNE MERGE REQUEST MERGÉE (`git/mrref.js`) : la
   branche source est souvent supprimée et le diff à trois points est vide par construction une
   fois la tête dans la cible — sans `base_sha..head_sha`, « Ouvrir le code » n'a rien à montrer.
   La forge les rend avec le détail de la MR ; on les écrit dès qu'on le lit, sans jamais effacer
   une valeur connue par un `null`. */
const poserShas = (mrId, d) => db.prepare(`UPDATE mr SET
    head_sha = COALESCE(@head_sha, head_sha), base_sha = COALESCE(@base_sha, base_sha),
    merge_commit_sha = COALESCE(@merge_commit_sha, merge_commit_sha), squash_commit_sha = COALESCE(@squash_commit_sha, squash_commit_sha),
    closed_at = COALESCE(@closed_at, closed_at)
  WHERE id = @id`).run({
  id: mrId, head_sha: d.head_sha || d.sha || null, base_sha: d.base_sha || null,
  merge_commit_sha: d.merge_commit_sha || null, squash_commit_sha: d.squash_commit_sha || null,
  closed_at: d.closed_at || null,
});

/* Récupère le contexte Jira d'une MR nouvelle et le range dans ticket_jira_*.
   Best-effort ABSOLU : toute erreur est capturée et stockée, jamais propagée —
   le discover ne doit jamais être ralenti ni interrompu par Jira. */
async function fetchJiraContext(cfg, mrId, title, branch) {
  const key = jira.ticketKey(title, branch);
  if (!key || !jira.isConfigured(cfg)) return;
  const now = new Date().toISOString();
  try {
    const issue = await jira.fetchIssue(cfg, key);
    const text = jira.issueToContext(issue);
    /* Le TYPE du ticket et les tickets qu'il lie sont dans la même réponse : c'est ce qui qualifie
       une retouche (« ticket Bug lié à celui de A »), rangé ici, jamais relu à l'affichage. */
    db.prepare(`UPDATE mr SET ticket_jira_text = ?, ticket_jira_key = ?, ticket_jira_at = ?,
        ticket_jira_status = ?, ticket_jira_category = ?, ticket_jira_type = ?, ticket_jira_links = ?, ticket_jira_error = NULL WHERE id = ?`)
      .run(text || null, issue.key, now, issue.status || null, issue.statusCategory || null, issue.type || null,
        Array.isArray(issue.links) && issue.links.length ? JSON.stringify(issue.links) : null, mrId);
  } catch (e) {
    // On stocke l'erreur pour que l'UI dise POURQUOI le contexte est vide
    // (ticket introuvable, accès refusé…) plutôt que de laisser croire à un oubli.
    db.prepare('UPDATE mr SET ticket_jira_key = ?, ticket_jira_at = ?, ticket_jira_error = ? WHERE id = ?')
      .run(key, now, String(e.message).slice(0, 300), mrId);
  }
}

// Interroge GitLab pour chaque repo activé, upsert les MR ouvertes filtrées.
// Ne touche pas au statut des MR déjà connues (respecte done / reviewed).
const isDemo = () => process.env.MERGERIE_DEMO === '1';

async function discoverAll() {
  const cfg = getConfig();
  // `fetch_mrs = 0` : dépôt toujours actif (git, sessions), mais on ne ramène plus ses MR.
  // COALESCE : les lignes antérieures à la migration ont la colonne à NULL.
  const repos = db.prepare('SELECT * FROM repo WHERE enabled = 1 AND COALESCE(fetch_mrs, 1) = 1').all();
  const now = new Date().toISOString();
  /* `new_mr_ids` : les MR VRAIMENT nouvelles de ce tour. C'est la seule information qui
     permette de ne déclencher les vérifications automatiques que sur elles — une MR déjà
     connue est revue à chaque découverte, et la relancer à chaque fois ferait tourner la
     batterie sur tout le monde en permanence. */
  /* `stale_mr_ids` : les MR CONNUES dont le SHA vient de changer. C'est le seul moment où
     l'outil apprend qu'un verdict rendu ne vaut plus rien — la péremption, elle, se CALCULE à
     l'affichage et ne déclenche donc rien. Séparé de `new_mr_ids` : arriver et bouger sont deux
     événements, et un vérificateur peut vouloir l'un sans l'autre. */
  const result = { repos: repos.length, found: 0, created: 0, updated: 0, errors: [], new_mr_ids: [], stale_mr_ids: [] };

  /* En démo, la forge n'existe pas : interroger GitLab rendait une erreur par dépôt, sur un
     bouton mis en avant de la page d'accueil. Un scan y trouve légitimement ce qui est déjà
     là — on rend ce compte, sans rien créer ni modifier. */
  if (isDemo()) {
    result.found = db.prepare("SELECT COUNT(*) n FROM mr WHERE closed_seen = 0").get().n;
    return result;
  }

  const selectMr = db.prepare('SELECT * FROM mr WHERE repo_id = ? AND iid = ?');
  const poserRetard = db.prepare('UPDATE mr SET behind_by = ?, has_conflicts = COALESCE(?, has_conflicts) WHERE id = ?');
  const MAX_RETARD_CHECKS = 60;
  let retardsReleves = 0;
  const insertMr = db.prepare(`INSERT INTO mr
    (repo_id, iid, title, source_branch, target_branch, web_url, current_sha, gitlab_created_at, author, status, updated_at,
     has_conflicts, is_draft, reviewers, assignees, upvotes, description, author_username, is_fork)
    VALUES (@repo_id, @iid, @title, @source_branch, @target_branch, @web_url, @current_sha, @gitlab_created_at, @author, 'to_review', @updated_at,
     @has_conflicts, @is_draft, @reviewers, @assignees, @upvotes, @description, @author_username, @is_fork)`);
  /* `has_conflicts` n'est écrasé QUE si la liste a une réponse : `COALESCE` garde ce qu'une
     tentative de merge (ou le détail d'une MR de session) a appris, plutôt que de le remplacer
     par « on ne sait pas » au prochain tour de découverte. */
  const updateMr = db.prepare(`UPDATE mr SET
    title = @title, source_branch = @source_branch, target_branch = @target_branch,
    web_url = @web_url, current_sha = @current_sha, gitlab_created_at = @gitlab_created_at, author = @author, updated_at = @updated_at,
    has_conflicts = COALESCE(@has_conflicts, has_conflicts), is_draft = @is_draft, reviewers = @reviewers,
    assignees = @assignees, upvotes = @upvotes,
    description = @description, author_username = @author_username, is_fork = @is_fork,
    closed_seen = 0
    WHERE id = @id`);
  const insertFeed = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)');
  const markClosed = db.prepare('UPDATE mr SET closed_seen = 1 WHERE id = ?');
  const poserFermeture = db.prepare('UPDATE mr SET closed_at = ? WHERE id = ? AND closed_at IS NULL');
  // On ne signale « mergée » que si la MR a été vue ouverte récemment (évite un burst
  // d'événements pour de vieilles MR fantômes au 1er passage). Fenêtre : 7 jours.
  const FRESH_MS = 7 * 24 * 3600 * 1000;
  const newMrs = []; // MR nouvelles : fetch Jira APRÈS la boucle, hors du chemin critique
  const majForge = new Map(); // id de MR -> quand la forge dit qu'elle a bougé (`notes/nouvelles.js`)

  /* FORGE INJOIGNABLE (VPN pas encore connecté, `core/joignable.js`) : ses dépôts sont SAUTÉS, pas en erreur — rien
     n'est lu, rien n'est écrit, et le tour ne se dit pas « fait ». L'état se répare tout seul ; la découverte repart
     au retour de la forge. */
  result.injoignables = [];
  const coupee = (e) => joignable.estInjoignable(e) || !!(e && e.reseau);
  for (const repo of repos) {
    if (joignable.injoignable(forge.adresseDe(cfg, repo))) { result.injoignables.push(repo.project); continue; }
    try {
      const mrs = await forge.clientFor(repo).listOpenMRs(cfg, repo.project, repo.branch_pattern);
      result.found += mrs.length;
      const openIids = new Set(mrs.map((m) => m.iid));
      for (const m of mrs) {
        const existing = selectMr.get(repo.id, m.iid);
        const base = {
          repo_id: repo.id, iid: m.iid, title: m.title,
          source_branch: m.source_branch, target_branch: m.target_branch,
          web_url: m.web_url, current_sha: m.sha, gitlab_created_at: m.created_at || null,
          author: m.author || '', updated_at: now,
          /* CE QUE LA LISTE SAIT DÉJÀ : conflit, brouillon, reviewers demandés. `has_conflicts`
             reste `null` quand la forge ne le dit pas à ce stade (GitHub ne le calcule que sur
             le détail) — « on ne sait pas » n'est pas « pas de conflit », et le badge le
             distingue. Sans ça, le conflit n'apparaissait qu'après une tentative de merge. */
          description: String(m.description || '').slice(0, 4000),
          has_conflicts: m.has_conflicts === true ? 1 : (m.has_conflicts === false ? 0 : null),
          is_draft: m.draft ? 1 : 0,
          reviewers: Array.isArray(m.reviewers) ? m.reviewers.join(',') : '',
          assignees: Array.isArray(m.assignees) ? m.assignees.join(',') : '',
          upvotes: Number.isInteger(m.upvotes) && m.upvotes > 0 ? m.upvotes : 0,
          author_username: String(m.author_username || ''),
          is_fork: m.is_fork === true ? 1 : (m.is_fork === false ? 0 : null),
        };
        let mrId;
        if (existing) {
          // Le SHA a bougé → tout verdict déjà rendu sur cette MR est périmé.
          if (m.sha && existing.current_sha && m.sha !== existing.current_sha) result.stale_mr_ids.push(existing.id);
          updateMr.run({ ...base, id: existing.id }); // reset closed_seen si réapparue
          result.updated += 1;
          mrId = existing.id;
        } else {
          const info = insertMr.run(base);
          mrId = info.lastInsertRowid;
          insertFeed.run('mr_opened', m.iid, repo.project, m.author || '', m.title || '', now); // 🆕 vient d'arriver
          notify.push('mr_new', { mr_id: info.lastInsertRowid, iid: m.iid, project: repo.project, title: m.title || '' });
          require('../core/events').emit('mr.created', { mr_id: Number(info.lastInsertRowid), iid: m.iid, project: repo.project, title: m.title || '' }).catch(() => {});
          // Projets liés par défaut du dépôt → copiés sur la nouvelle MR (zéro clic).
          const defaults = db.prepare('SELECT linked_repo_id, branch FROM repo_link WHERE repo_id = ?').all(repo.id);
          if (defaults.length) {
            const insLink = db.prepare('INSERT INTO mr_link (mr_id, repo_id, branch) VALUES (?, ?, ?)');
            for (const d of defaults) insLink.run(info.lastInsertRowid, d.linked_repo_id, d.branch || null);
          }
          newMrs.push({ id: info.lastInsertRowid, title: m.title, branch: m.source_branch });
          result.created += 1;
        }
        if (m.updated_at) majForge.set(Number(mrId), m.updated_at);
        /* EN RETARD SUR SA CIBLE ? La liste ne le dit pas : un appel par merge request ouverte
           (le détail chez GitLab, la comparaison chez GitHub), PLAFONNÉ par tour pour ménager les
           rate limits — le reste attend le tour suivant, ou l'ouverture de la modale de merge.
           Best-effort : la forge muette laisse la valeur connue, jamais un 0 inventé. Le conflit
           que ce détail rapporte est écrit au passage — GitHub ne le calcule que là. */
        if (retardsReleves < MAX_RETARD_CHECKS && m.is_fork !== true) {
          retardsReleves += 1;
          try {
            const d = await forge.clientFor(repo).divergence(cfg, repo.project, { ...m, is_fork: m.is_fork });
            if (d && Number.isInteger(d.behind_by)) {
              poserRetard.run(d.behind_by, d.has_conflicts === true ? 1 : (d.has_conflicts === false ? 0 : null), mrId);
              if (d.behind_by > 0) result.behind = (result.behind || 0) + 1;
            }
          } catch { /* la forge n'a pas répondu : la valeur connue reste */ }
        }
      }
      // MR connues, jamais signalées closes, absentes du set ouvert → mergées/fermées.
      const gone = db.prepare('SELECT id, iid, title, author, author_username, updated_at, source_branch FROM mr WHERE repo_id = ? AND (closed_seen IS NULL OR closed_seen = 0)').all(repo.id)
        .filter((g) => !openIids.has(g.iid));
      for (const g of gone) {
        /* L'INSTANT DU MERGE VIENT DE LA FORGE, pas de nous. Une MR qui quitte la liste des
           ouvertes a été mergée — ou simplement fermée : seule la forge sait laquelle, et
           QUAND. Un appel par MR qui vient de disparaître, ce qui se compte sur les doigts d'un
           tour de découverte. Best-effort : la date manquante ne doit jamais faire échouer la
           découverte, et le tour suivant n'y reviendra pas (`closed_seen` est posé). */
        /* MERGÉE OU FERMÉE SANS MERGE, ce n'est pas la même nouvelle : la seconde ne prend pas le
           badge « mergée », n'alimente pas « vient d'être mergée », et sa branche n'est pas morte.
           `null` : la forge n'a pas répondu — on ne dit rien plutôt que de dire faux. */
        let etat = null;
        let finiPar = null;
        try {
          const detail = await forge.clientFor(repo).getMergeRequest(cfg, repo.project, g.iid);
          finiPar = (detail && detail.ended_by) || null;
          if (detail) poserShas(g.id, detail); // ce qu'il faut pour relire son diff plus tard — et le commit de merge de l'événement
          if (detail && detail.merged_at) { noterMerge(g.id, detail.merged_at); etat = 'merged'; }   // date + `mr.merged` si frais
          else if (detail && (detail.state === 'closed' || detail.closed_at)) { poserFermeture.run(detail.closed_at || now, g.id); etat = 'closed'; }
        } catch (e) {
          /* LA CONNEXION EST TOMBÉE ENTRE LA LISTE ET CE DÉTAIL : on ne sait ni si elle est mergée ni quand. La marquer
             « vue fermée » maintenant perdrait `mr.merged` et sa notification pour toujours — le tour suivant la
             retrouvera hors des ouvertes et reposera la question. */
          if (coupee(e)) continue;
          /* sinon, la forge a répondu autre chose : le rattrapage ci-dessous s'en chargera */
        }
        const mergee = etat === 'merged';
        const recent = g.updated_at && (Date.parse(now) - Date.parse(g.updated_at)) < FRESH_MS;
        if (recent && mergee) { insertFeed.run('mr_merged', g.iid, repo.project, g.author || '', g.title || '', now); notify.push('mr_merged', { iid: g.iid, project: repo.project, title: g.title || '' }); } // 🔀 vient d'être mergée
        else if (recent && etat === 'closed') insertFeed.run('mr_closed', g.iid, repo.project, g.author || '', g.title || '', now);
        /* Et si c'était LA MIENNE, mergée ou fermée par un autre : c'est une nouvelle pour moi (`notes/nouvelles.js`). */
        if (recent && etat) await nouvelles.noterFin({ ...g, forge: repo.forge }, etat, finiPar).catch(() => {});
        markClosed.run(g.id); // dans tous les cas : ne pas re-signaler
        /* LE LIEN AVEC LA SESSION QUI L'A OUVERTE NE DOIT PAS DÉPENDRE DE QUI L'A MERGÉE.
           `/tasks/.../merge` pose déjà `mr_iid`/`mr_merged` — mais seulement quand la réponse de
           la forge dit `state: 'merged'` DANS L'INSTANT (GitLab peut fusionner en différé, pipeline
           ou train de fusion) ; mergée depuis GitLab directement, ce chemin n'est jamais pris du
           tout. Ici, `closed_seen` VIENT d'être posé sur cette MR : plus rien ne la rattachera
           jamais à sa session si on ne le fait pas maintenant. Sans lui, la carte perd toute trace
           qu'une MR a existé — « Créer la MR » réapparaît sur une branche déjà mergée. `COALESCE`
           ne prend la main que si la session ne savait pas déjà mieux ; et une cible déjà liée à UNE
           AUTRE merge request (branche réutilisée) n'est pas touchée : ce merge n'est pas le sien. */
        /* B1 — ET LA TODO QUI SUIVAIT CETTE MERGE REQUEST N'A PLUS DE RAISON D'ÊTRE : les deux
           gestes vivent dans `apresMerge`, que le rattrapage d'une période appelle aussi. */
        const n = apresMerge(repo, g, { mergee, cfg, now });
        if (n) result.todos_closed = (result.todos_closed || 0) + n;
      }

      /* LE RATTRAPAGE DES MERGE REQUESTS FERMÉES, UNE FOIS PAR DÉPÔT.
         La découverte ne liste que les MR OUVERTES : ce qui est déjà fermé n'en ressortira
         jamais. Or un poste qui vient de rejoindre l'équipe reçoit du dépôt des reviews sur des
         MR fermées depuis longtemps — sans titre, sans branches, sans auteur, sans date de
         merge, parce que la forge fait foi de tout ça et que personne ne le lui a demandé. En
         tête de son rapport de review, il n'avait donc qu'un numéro. Un SEUL appel par dépôt
         rend l'état de toutes les merge requests, et remplit ce qui manque.
         ON NE REMPLACE JAMAIS CE QU'ON A : `COALESCE`, parce que la liste des ouvertes est plus
         riche (SHA, brouillon, reviewers) et plus fraîche.
         Le repère retient COMBIEN il en restait d'incomplètes : sans lui on rappellerait la
         forge à chaque tour pour des MR fermées sans merge, qui n'auront jamais de date ; avec
         un simple booléen, on manquerait celles qui arrivent plus tard par le dépôt. */
      const incompletes = () => db.prepare(`SELECT COUNT(*) n FROM mr
        WHERE repo_id = ? AND closed_seen = 1
          AND (merged_at IS NULL OR title IS NULL OR title = '')`).get(repo.id).n;
      const reste = incompletes();
      const vuAvant = Number(etat.lire('mr', `repo:${repo.id}`, 'closed_backfill') || -1);
      if (reste && reste > vuAvant) {
        try {
          const toutes = await forge.clientFor(repo).listAllMRs(cfg, repo.project);
          const parIid = new Map(db.prepare('SELECT id, iid FROM mr WHERE repo_id = ?').all(repo.id).map((r) => [r.iid, r.id]));
          const completer = db.prepare(`UPDATE mr SET
              merged_at = COALESCE(merged_at, @merged_at),
              title = COALESCE(NULLIF(title, ''), @title),
              source_branch = COALESCE(NULLIF(source_branch, ''), @source_branch),
              target_branch = COALESCE(NULLIF(target_branch, ''), @target_branch),
              web_url = COALESCE(NULLIF(web_url, ''), @web_url),
              author = COALESCE(NULLIF(author, ''), @author),
              gitlab_created_at = COALESCE(gitlab_created_at, @created_at)
            WHERE id = @id`);
          for (const m of toutes) {
            const id = parIid.get(m.iid);
            if (!id) continue;
            completer.run({
              id,
              merged_at: m.merged_at || null,
              title: m.title || null,
              source_branch: m.source_branch || null,
              target_branch: m.target_branch || null,
              web_url: m.web_url || null,
              author: m.author || null,
              created_at: m.created_at || null,
            });
          }
          etat.ecrire('mr', `repo:${repo.id}`, 'closed_backfill', String(incompletes()));
        } catch { /* la forge n'a pas répondu : on réessaiera au prochain tour */ }
      }
    } catch (e) {
      // fetch en échec : NE PAS considérer les MR de ce repo comme disparues.
      if (coupee(e)) result.injoignables.push(repo.project);
      else result.errors.push({ repo: repo.project, error: e.message });
    }
  }
  /* Une forge coupée : ce qui suit l'interroge MR par MR (fichiers, nouvelles) — et y noterait des refus ou des
     relevés faux. Tout attend le tour du retour ; ce qui ne lit que les clones continue. */
  const forgeCoupee = result.injoignables.length > 0 || joignable.unInjoignable();
  // Contexte Jira des MR nouvelles (zéro clic). Séquentiel et best-effort : chaque
  // échec est déjà capturé dans fetchJiraContext, il n'interrompt jamais le reste.
  if (jira.isConfigured(cfg) && newMrs.length) {
    for (const mr of newMrs) await fetchJiraContext(cfg, mr.id, mr.title, mr.branch);
  }

  /* LES FICHIERS MODIFIÉS PAR CHAQUE MR OUVERTE (`review/croisements.js`) : la liste relevée sur la
     tête actuelle, pour les croisements — et, au passage, les chemins du badge « risque » et des
     règles par chemin. Dans la découverte, jamais à l'affichage ; plafonné par tour ; best-effort
     par MR, le journal dit ce qui attend et ce qui a été refusé. */
  if (!forgeCoupee) result.files = await croisements.releverTour(cfg);

  /* CE QUI EST ARRIVÉ À MES MERGE REQUESTS (`notes/nouvelles.js`) : remarques, approbations, CI, relevées et
     comparées au tour précédent. Plafonné, best-effort ; rien pour qui n'a ni merge request ni relecture demandée. */
  if (!forgeCoupee) try { result.nouvelles = await nouvelles.tour(cfg, { maj: majForge }); } catch (e) { console.log(`[nouvelles] ${e.message}`); }

  /* LES RETOUCHES APRÈS MERGE (`review/retouches.js`) : chaque MR passée à `merged` est analysée une
     fois, sur le clone — `git blame` sur les lignes que son diff retire —, sous son propre plafond.
     Zéro appel de forge, zéro IA ; best-effort, le journal dit ce qui reste. */
  result.fix_links = await retouches.tour(cfg);

  /* « DANS v4.1.0 » (`notes/livraison.js`) : le premier tag qui contient chaque MR mergée, lu dans le
     clone existant. Zéro forge ; recalculé seulement quand les tags ou les branches ont bougé. */
  try { result.livraison = await livraison.tour(cfg); } catch (e) { console.log(`[livraison] ${e.message}`); }

  /* LES TAGS QUI VIENNENT D'APPARAÎTRE (`notes/tags.js`, événement `tag.created`) : lus sur la forge seulement si
     quelqu'un écoute — un pipeline armé, un plugin. Personne : zéro appel. */
  try { result.tags = await tagsVus.tour(cfg); } catch (e) { console.log(`[tags] ${e.message}`); }

  // État réel des MR issues des Dev sessions : elles peuvent avoir été mergées
  // directement sur GitLab. Vérification CIBLÉE (uniquement les tâches dont la MR n'est
  // pas encore marquée mergée) et PLAFONNÉE, pour ménager les rate limits.
  const MAX_TASK_CHECKS = 10;
  const pendingTasks = db.prepare(`SELECT tt.id, tt.mr_iid, tt.branch, repo.project, repo.forge
      FROM task_target tt JOIN repo ON repo.id = tt.repo_id
      WHERE tt.mr_iid IS NOT NULL AND (tt.mr_merged IS NULL OR tt.mr_merged = 0)
      ORDER BY tt.updated_at DESC LIMIT ?`).all(MAX_TASK_CHECKS);
  result.tasksMerged = 0;
  /* `cible` et non `t` : le nom `t` est celui de la fonction de traduction dans ce module —
     le masquer ferait échouer chaque message d'erreur du bloc. */
  for (const cible of pendingTasks) {
    try {
      const m = await forge.clientFor(cible).getMergeRequest(cfg, cible.project, cible.mr_iid);
      if (m && m.state === 'merged') {
        db.prepare('UPDATE task_target SET mr_merged = 1, updated_at = ? WHERE id = ?').run(now, cible.id);
        insertFeed.run('mr_merged', cible.mr_iid, cible.project, '', cible.branch || '', now);
        result.tasksMerged += 1;
      } else if (m) {
        /* CONFLITS : l'appel est DÉJÀ fait ci-dessus pour savoir si la MR est mergée — on lit
           la réponse au passage. Le bouton « Mettre à jour avec … » ne coûte ainsi aucun appel
           d'API supplémentaire. `null` = pas encore su (GitHub calcule `mergeable` de façon
           asynchrone) : on l'écrit tel quel, pour ne pas confondre avec « pas de conflit ». */
        const enConflit = m.has_conflicts === true ? 1 : (m.has_conflicts === false ? 0 : null);
        db.prepare('UPDATE task_target SET mr_conflicts = ? WHERE id = ?').run(enConflit, cible.id);
        if (enConflit) result.mrConflicts = (result.mrConflicts || 0) + 1;
      }
    } catch (e) {
      // une MR inaccessible/supprimée ne doit pas casser la découverte
      result.errors.push({ repo: cible.project, error: `MR !${cible.mr_iid} : ${e.message}` });
    }
  }

  /* LES MR OUVERTES PAR UN CODAGE SUR DÉPÔT LOCAL — portées par le dossier (`local_task_dir`), pas par une
     `task_target` : la boucle ci-dessus ne les voyait pas, et une MR mergée y restait sans « mergée ». Même
     vérification ciblée et plafonnée ; elle rattrape aussi celles mergées avant que la colonne n'existe. */
  const dossiersEnAttente = db.prepare(`SELECT d.id, d.mr_iid, d.branch, repo.project, repo.forge
      FROM local_task_dir d JOIN repo ON repo.id = d.repo_id
      WHERE d.mr_iid IS NOT NULL AND (d.mr_merged IS NULL OR d.mr_merged = 0)
      ORDER BY d.updated_at DESC LIMIT ?`).all(MAX_TASK_CHECKS);
  for (const dossier of dossiersEnAttente) {
    try {
      const m = await forge.clientFor(dossier).getMergeRequest(cfg, dossier.project, dossier.mr_iid);
      if (m && m.state === 'merged') {
        db.prepare('UPDATE local_task_dir SET mr_merged = 1, updated_at = ? WHERE id = ?').run(now, dossier.id);
        result.tasksMerged += 1;
      }
    } catch (e) {
      result.errors.push({ repo: dossier.project, error: `MR !${dossier.mr_iid} : ${e.message}` });
    }
  }

  /* LE RETARD DES BRANCHES DE SESSION SUR LEUR BRANCHE DE DÉPART (`session/retard-base.js`) : mesuré dans le clone,
     plafonné par tour. Rien quand une forge est coupée : un fetch qui échoue n'apprend rien. */
  if (!forgeCoupee && !isDemo()) {
    // eslint-disable-next-line global-require
    try { result.retards = (await require('../session/retard-base').mesurerTour(cfg)).enRetard; } catch (e) { console.log(`[retard-base] ${e.message}`); }
  }

  // borne la taille du journal (on garde les 200 plus récents)
  db.prepare('DELETE FROM feed WHERE id NOT IN (SELECT id FROM feed ORDER BY at DESC LIMIT 200)').run();
  result.new_mr_ids = newMrs.map((m) => m.id);
  return result;
}

/* CE QU'UN MERGE ENTRAÎNE DANS LA BASE, quel que soit celui qui l'a vu — la découverte au tour
   suivant, ou le rattrapage d'une période dix jours plus tard. Lier la session qui a ouvert la
   branche (`task_target.mr_merged`, voir le commentaire de la boucle `gone`), et cocher les
   todos qui suivaient la merge request (débrayable, Réglages → Général). Rend le nombre de
   todos cochées. Idempotent : rejoué sur une MR déjà traitée, il ne change rien. */
function apresMerge(repo, mr, { mergee = true, cfg = getConfig(), now = new Date().toISOString(), prevenirJira = true } = {}) {
  // La session n'est liée que sur un merge AVÉRÉ : une fermeture sans merge n'est pas le sien.
  if (mergee && mr.source_branch) {
    db.prepare(`UPDATE task_target SET mr_iid = COALESCE(mr_iid, ?), mr_merged = 1, mr_conflicts = 0, updated_at = ?
      WHERE repo_id = ? AND branch = ? AND (mr_iid IS NULL OR mr_iid = ?)`).run(mr.iid, now, repo.id, mr.source_branch, mr.iid);
    // Le dossier d'un codage sur dépôt local qui a ouvert cette MR : même lien, il porte sa propre MR.
    db.prepare(`UPDATE local_task_dir SET mr_merged = 1, updated_at = ?
      WHERE repo_id = ? AND branch = ? AND mr_iid = ?`).run(now, repo.id, mr.source_branch, mr.iid);
  }
  // Et le ticket apprend la fusion — en tâche de fond, best-effort : Jira ne retarde jamais la découverte.
  if (mergee && prevenirJira) prevenirJiraDuMerge(repo, mr.id, cfg, now).catch(() => {});
  // La todo, elle, n'a plus de raison d'être dès que la merge request n'est plus ouverte — mergée OU fermée.
  if (cfg.todo_close_on_merge === '0') return 0;
  return notes.fermerTodosDeMr(mr.id, t('notes.todo.closed-by-merge', { iid: mr.iid }));
}

/* LE LIEN DES MERGE REQUESTS SUR LEUR TICKET JIRA — UN COMMENTAIRE PAR TICKET, jamais de transition :
   le statut du ticket appartient à l'équipe. Deux portes : « Publier le lien sur le ticket » (carte de
   la MR, case de la modale de merge), et la fusion vue par Mergerie quand l'équipe l'a demandé
   (Réglages → Jira, `jira_notify_merge`, décoché par défaut : écrire chez la QA se décide). La première
   publication d'un ticket poste le commentaire ; chaque suivante — une autre MR du même ticket, ou la
   même qui vient d'être mergée — le RÉÉCRIT avec la liste complète, une entrée de gabarit par MR :
   « à la fusion » (`jira_merge_template`) si elle est mergée, « à la création » (`jira_notify_template`)
   sinon. `jira_merge_notified_at` (publiée), `jira_merge_key` (sur quel ticket) et `jira_link_state`
   (l'état que son entrée dit) sont posés AVANT l'appel, par une mise à jour conditionnelle, pour que
   deux chemins qui voient le même merge (découverte puis « Mettre à jour depuis la forge ») n'écrivent
   pas deux fois ; un échec de Jira les remet comme avant, le tour suivant réessaiera. */
/* LES COMMENTAIRES PARTENT UN PAR UN : deux merge requests du même ticket publiées dans le même tour
   liraient toutes deux « pas encore de commentaire » et en posteraient deux. */
let fileJiraMerge = Promise.resolve();
function texteGabarit(gabarit, defaut, v) {
  if (!gabarit) return t(defaut, { iid: v.iid, project: v.project, url: v.url });
  const valeurs = { url: v.url, iid: v.iid, project: v.project, title: v.title || '', branch: v.branch || '', target: v.target || '', key: v.key || '' };
  return gabarit.replace(/\{(\w+)\}/g, (brut, cle) => (cle in valeurs ? String(valeurs[cle]) : brut));
}
function texteJiraMerge(cfg, v) {
  return texteGabarit(String((cfg && cfg.jira_merge_template) || '').trim(), 'jira.merged.body', v);
}
function texteJiraOuverte(cfg, v) {
  return texteGabarit(String((cfg && cfg.jira_notify_template) || '').trim(), 'jira.notify.body', v);
}
/* Les blocs ADF d'une entrée : le gabarit (ou le message livré, variables laissées en place) lu comme du Markdown,
   les valeurs posées ensuite en texte littéral — voir `jira.gabaritVersAdf`. */
function blocsJira(cfg, mergee, v) {
  const perso = String((cfg && cfg[mergee ? 'jira_merge_template' : 'jira_notify_template']) || '').trim();
  const gabarit = perso || t(mergee ? 'jira.merged.body' : 'jira.notify.body', { iid: '{iid}', project: '{project}', url: '{url}' });
  return jira.gabaritVersAdf(gabarit, { url: v.url, iid: v.iid, project: v.project, title: v.title || '', branch: v.branch || '', target: v.target || '', key: v.key || '' });
}
/* Le corps du commentaire d'un ticket : TOUTES ses merge requests publiées, dans l'ordre de leur
   fusion (ou de leur publication pour une MR encore ouverte). */
function corpsJiraMerge(cfg, cle) {
  const lignes = db.prepare(`SELECT mr.*, repo.project AS project FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.jira_merge_key = ? AND mr.jira_merge_notified_at IS NOT NULL
    ORDER BY COALESCE(mr.merged_at, mr.jira_merge_notified_at), mr.id`).all(cle);
  const entrees = lignes.map((m) => [Boolean(m.merged_at), {
    iid: m.iid, project: m.project, url: m.web_url || '', title: m.title || '',
    branch: m.source_branch || '', target: m.target_branch || '', key: cle,
  }]);
  return {
    texte: entrees.map(([mergee, v]) => (mergee ? texteJiraMerge : texteJiraOuverte)(cfg, v)).join('\n\n'),
    adf: { type: 'doc', version: 1, content: entrees.flatMap(([mergee, v]) => blocsJira(cfg, mergee, v)) },
  };
}
/* PUBLIER LE LIEN D'UNE MERGE REQUEST SUR SON TICKET. `explicite` : un clic — on republie même si
   l'entrée est déjà à jour, et on dit pourquoi on ne peut pas (pas de clé, pas de Jira) au lieu de se
   taire. Sinon (la fusion) : rien si l'entrée dit déjà « mergée ». Rend `{ key }`, ou null. */
function publierLienMr(mrId, { cfg = getConfig(), now = new Date().toISOString(), explicite = false } = {}) {
  const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
  if (!mr) return explicite ? Promise.reject(new Error(t('err.mr-introuvable'))) : Promise.resolve(null);
  const cle = mr.ticket_jira_key || jira.ticketKey(mr.title, mr.source_branch);
  if (!cle) return explicite ? Promise.reject(new Error(t('err.jira.no-key-in-branch'))) : Promise.resolve(null);
  const etatLien = mr.merged_at ? 'merged' : 'open';
  if (isDemo()) {
    // La démo n'écrit chez personne : la MR est marquée publiée, l'écran se comporte comme en vrai.
    if (!explicite) return Promise.resolve(null);
    db.prepare('UPDATE mr SET jira_merge_notified_at = COALESCE(jira_merge_notified_at, ?), jira_merge_key = ?, jira_link_state = ? WHERE id = ?').run(now, cle, etatLien, mrId);
    return Promise.resolve({ key: cle, demo: true });
  }
  if (!jira.isConfigured(cfg)) return explicite ? Promise.reject(new Error(t('err.jira.not-configured'))) : Promise.resolve(null);
  const pris = db.prepare(`UPDATE mr SET jira_merge_notified_at = COALESCE(jira_merge_notified_at, @now), jira_merge_key = @cle, jira_link_state = @etat
    WHERE id = @id${explicite ? '' : " AND (jira_merge_notified_at IS NULL OR COALESCE(jira_link_state, '') <> @etat)"}`)
    .run({ now, cle, etat: etatLien, id: mrId });
  if (!pris.changes) return Promise.resolve(null); // déjà publiée dans cet état (ou en cours) par un autre chemin
  const envoyer = async () => {
    const { texte, adf } = corpsJiraMerge(cfg, cle);
    const connu = db.prepare('SELECT comment_id FROM jira_merge_comment WHERE cle = ?').get(cle);
    let poste = null;
    /* Le commentaire existant est RÉÉCRIT avec la liste complète. Disparu, ou plus le nôtre (403) : un
       nouveau commentaire reprend la liste, et c'est lui qu'on suivra désormais. */
    if (connu) {
      try { poste = await jira.updateComment(cfg, cle, connu.comment_id, texte, { adf }); } catch { poste = null; }
    }
    /* `adf` : `[texte]({url})` du gabarit, ou l'adresse seule, arrive en lien cliquable — et rien d'autre. */
    if (!poste) poste = await jira.addComment(cfg, cle, texte, { adf });
    if (poste && poste.id) {
      db.prepare(`INSERT INTO jira_merge_comment (cle, comment_id, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(cle) DO UPDATE SET comment_id = excluded.comment_id, updated_at = excluded.updated_at`).run(cle, String(poste.id), now);
    }
    return { key: cle };
  };
  const tour = fileJiraMerge.then(envoyer, envoyer).catch((e) => {
    db.prepare('UPDATE mr SET jira_merge_notified_at = ?, jira_merge_key = ?, jira_link_state = ? WHERE id = ?')
      .run(mr.jira_merge_notified_at, mr.jira_merge_key, mr.jira_link_state, mrId);
    console.error(t('jira.merged.failed', { iid: mr.iid, project: (db.prepare('SELECT project FROM repo WHERE id = ?').get(mr.repo_id) || {}).project || '', key: cle, message: e.message }));
    throw e;
  });
  fileJiraMerge = tour.catch(() => {});
  return tour;
}
/* LA FUSION : une MR dont le lien est déjà sur le ticket y passe « mergée » (la liste ne ment pas,
   case cochée ou non) ; les autres n'y vont que si l'équipe l'a demandé. */
function prevenirJiraDuMerge(repo, mrId, cfg, now = new Date().toISOString()) {
  const mr = db.prepare('SELECT jira_merge_notified_at FROM mr WHERE id = ?').get(mrId);
  if (!mr) return Promise.resolve(null);
  if (!mr.jira_merge_notified_at && String((cfg && cfg.jira_notify_merge) || '') !== '1') return Promise.resolve(null);
  return publierLienMr(mrId, { cfg, now });
}

/* Upsert CIBLÉ d'une seule MR (objet API GitLab) dans la table `mr`, sans balayer
   tout GitLab. Utilisé quand une session de dev vient de créer sa MR et qu'on veut
   immédiatement une ligne `mr` pour la convergence. Renvoie l'id local de la MR.
   À l'INSERT, on reproduit l'enrichissement de discoverAll (projets liés par défaut,
   contexte Jira, journal) : sans lui, la MR de la session serait reviewée avec MOINS
   de contexte qu'une MR découverte — or ce sont ces notes qui pilotent la convergence. */
/* L'ORIGINE d'une merge request telle que la forge la dit : 1 fork, 0 même projet, null quand la réponse ne le dit pas
   (GitHub la rend normalisée en `is_fork`, GitLab par ses deux ids de projet). */
function origineDe(m) {
  if (m.is_fork === true || m.is_fork === false) return m.is_fork ? 1 : 0;
  return m.source_project_id != null && m.target_project_id != null ? (m.source_project_id !== m.target_project_id ? 1 : 0) : null;
}
async function upsertMrFromApi(repoId, m) {
  const now = new Date().toISOString();
  const author = (m.author && (m.author.name || m.author.username)) || (typeof m.author === 'string' ? m.author : '') || '';
  const existing = db.prepare('SELECT id FROM mr WHERE repo_id = ? AND iid = ?').get(repoId, m.iid);
  if (existing) {
    db.prepare(`UPDATE mr SET title = ?, source_branch = ?, target_branch = ?, web_url = ?,
        current_sha = ?, gitlab_created_at = ?, author = ?, updated_at = ?, closed_seen = 0 WHERE id = ?`)
      .run(m.title, m.source_branch, m.target_branch, m.web_url, m.sha, m.created_at || null, author, now, existing.id);
    db.prepare('UPDATE mr SET is_fork = COALESCE(?, is_fork) WHERE id = ?').run(origineDe(m), existing.id);
    return existing.id;
  }
  const info = db.prepare(`INSERT INTO mr
    (repo_id, iid, title, source_branch, target_branch, web_url, current_sha, gitlab_created_at, author, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'to_review', ?)`)
    .run(repoId, m.iid, m.title, m.source_branch, m.target_branch, m.web_url, m.sha, m.created_at || null, author, now);
  const id = info.lastInsertRowid;
  /* Une MR que Mergerie vient d'ouvrir n'attend pas la découverte suivante pour que son origine soit connue : sans
     elle, un nœud de pipeline branché derrière (« CI ? », « Branches à jour ») la refusait comme « d'origine inconnue ». */
  db.prepare('UPDATE mr SET is_fork = ? WHERE id = ?').run(origineDe(m), id);

  const repo = db.prepare('SELECT project FROM repo WHERE id = ?').get(repoId);
  db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)')
    .run('mr_opened', m.iid, (repo && repo.project) || '', author, m.title || '', now);
  notify.push('mr_new', { mr_id: id, iid: m.iid, project: (repo && repo.project) || '', title: m.title || '' });
  require('../core/events').emit('mr.created', { mr_id: Number(id), iid: m.iid, project: (repo && repo.project) || '', title: m.title || '' }).catch(() => {});

  // Projets liés par défaut du dépôt → copiés sur la nouvelle MR (le reviewer les lit).
  const defaults = db.prepare('SELECT linked_repo_id, branch FROM repo_link WHERE repo_id = ?').all(repoId);
  if (defaults.length) {
    const insLink = db.prepare('INSERT INTO mr_link (mr_id, repo_id, branch) VALUES (?, ?, ?)');
    for (const d of defaults) insLink.run(id, d.linked_repo_id, d.branch || null);
  }
  // Contexte Jira : best-effort ABSOLU, fetchJiraContext capture déjà toute erreur.
  await fetchJiraContext(getConfig(), id, m.title, m.source_branch);
  return id;
}

/* UNE SEULE MERGE REQUEST, RELUE À LA FORGE — le bouton « Mettre à jour depuis la forge » du
   menu ⋯. La découverte balaie tous les dépôts activés (une page par dépôt, puis des appels
   plafonnés) : quand on vient de pousser un commit ou de changer la cible d'UNE merge request,
   c'est beaucoup pour rafraîchir une carte. Ici : le détail de cette MR (un appel, le retard sur
   la cible vient avec chez GitLab), les fichiers changés si le SHA a bougé (un appel), et le
   retard chez GitHub (un appel de comparaison). Les mêmes colonnes que la découverte, les mêmes
   suites : une MR qui n'est plus ouverte passe par `apresMerge`, un SHA qui a changé est
   renvoyé (`stale`) pour que l'appelant relance ce que la découverte relancerait.
   Rend `{ id, etat: 'open' | 'merged' | 'closed', stale, changed }`. */
function detailNormalise(m) {
  const auteur = m.author && typeof m.author === 'object' ? m.author : null;
  const titre = String(m.title || '');
  const gens = (l) => (Array.isArray(l)
    ? l.map((r) => (typeof r === 'string' ? r : (r && (r.username || r.name || r.login)) || '')).filter(Boolean)
    : null);
  const reviewers = gens(m.reviewers);
  const assignees = gens(m.assignees);
  return {
    title: titre, source_branch: m.source_branch || null, target_branch: m.target_branch || null,
    web_url: m.web_url || null, sha: m.sha || m.head_sha || null, created_at: m.created_at || null,
    author: auteur ? (auteur.name || auteur.username || '') : String(m.author || ''),
    author_username: auteur ? (auteur.username || '') : String(m.author || ''),
    // GitHub ne rend pas le corps dans la forme normalisée du détail : `null` garde l'existant.
    description: m.description != null || m.body != null ? String(m.description || m.body || '').slice(0, 4000) : null,
    has_conflicts: m.has_conflicts === true ? 1 : (m.has_conflicts === false ? 0 : null),
    is_draft: m.draft === true || m.work_in_progress === true || /^\s*(draft|wip)\s*:/i.test(titre) ? 1 : 0,
    reviewers: reviewers ? reviewers.join(',') : null,
    assignees: assignees ? assignees.join(',') : null,
    // Les 👍 : GitLab les met sur le détail ; GitHub non (ils vivent sur l'issue) — `null` garde l'existant.
    upvotes: Number.isInteger(m.upvotes) && m.upvotes >= 0 ? m.upvotes : null,
    is_fork: m.source_project_id != null && m.target_project_id != null
      ? (m.source_project_id !== m.target_project_id ? 1 : 0) : null,
    behind_by: Number.isInteger(m.behind_by) && m.behind_by >= 0 ? m.behind_by : null,
    merged_at: m.merged_at || null,
    closed_at: m.closed_at || null,
    etat: m.state === 'merged' || m.merged_at ? 'merged' : (m.state === 'closed' || m.state === 'locked' ? 'closed' : 'open'),
  };
}
const COLONNES_SUIVIES = ['title', 'source_branch', 'target_branch', 'web_url', 'current_sha', 'author', 'has_conflicts',
  'is_draft', 'reviewers', 'assignees', 'upvotes', 'description', 'behind_by', 'closed_seen', 'merged_at', 'closed_at', 'changed_paths'];
async function rafraichirMr(mrId) {
  const avant = db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
  if (!avant) return null;
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(avant.repo_id);
  if (!repo) return null;
  const etatDe = (mr) => (mr.closed_seen ? (mr.merged_at ? 'merged' : 'closed') : 'open');
  // En démo la forge n'existe pas : la carte est déjà ce qu'elle sera.
  if (isDemo()) return { id: avant.id, etat: etatDe(avant), stale: false, changed: false };
  const cfg = getConfig();
  const now = new Date().toISOString();
  const client = forge.clientFor(repo);
  const brut = await client.getMergeRequest(cfg, repo.project, avant.iid);
  if (!brut || typeof brut !== 'object') throw new Error(t('err.mr-introuvable'));
  const d = detailNormalise(brut);
  const stale = !!(d.sha && avant.current_sha && d.sha !== avant.current_sha);
  poserShas(avant.id, brut);
  db.prepare(`UPDATE mr SET
      title = @title, source_branch = COALESCE(@source_branch, source_branch), target_branch = COALESCE(@target_branch, target_branch),
      web_url = COALESCE(@web_url, web_url), current_sha = COALESCE(@sha, current_sha), gitlab_created_at = COALESCE(@created_at, gitlab_created_at),
      author = @author, author_username = @author_username, updated_at = @now,
      has_conflicts = COALESCE(@has_conflicts, has_conflicts), is_draft = @is_draft,
      reviewers = COALESCE(@reviewers, reviewers), description = COALESCE(@description, description),
      assignees = COALESCE(@assignees, assignees), upvotes = COALESCE(@upvotes, upvotes),
      is_fork = COALESCE(@is_fork, is_fork), behind_by = COALESCE(@behind_by, behind_by)
    WHERE id = @id`).run({ ...d, now, id: avant.id });
  if (d.etat !== 'open') {
    const mergee = d.etat === 'merged';
    if (mergee) db.prepare('UPDATE mr SET merged_at = ? WHERE id = ? AND merged_at IS NULL').run(d.merged_at || now, avant.id);
    else db.prepare('UPDATE mr SET closed_at = ? WHERE id = ? AND closed_at IS NULL').run(d.closed_at || now, avant.id);
    if (!avant.closed_seen) {
      db.prepare('UPDATE mr SET closed_seen = 1 WHERE id = ?').run(avant.id);
      const feed = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)');
      if (mergee) {
        feed.run('mr_merged', avant.iid, repo.project, avant.author || '', d.title || avant.title || '', now);
        notify.push('mr_merged', { iid: avant.iid, project: repo.project, title: d.title || avant.title || '' });
      } else feed.run('mr_closed', avant.iid, repo.project, avant.author || '', d.title || avant.title || '', now);
      apresMerge(repo, { ...avant, source_branch: d.source_branch || avant.source_branch }, { mergee, cfg, now });
    }
    /* LE DIFF À JOUR, TOUT DE SUITE. « Ouvrir le code » sur une MR mergée relit `base_sha..head_sha`
       par la ref que la forge conserve (`refs/merge-requests/<iid>/head`) : si le clone est déjà
       là, on le met à jour et on ramène cette ref maintenant — l'ouverture n'aura plus rien à
       aller chercher. Pas de clone : on ne crée pas un dépôt entier pour un bouton ; la
       visionneuse le fera à la première ouverture, comme avant. Best-effort. */
    if (fs.existsSync(path.join(git.cloneDirFor(cfg, repo), '.git'))) {
      try {
        const cwd = await git.ensureRepo(cfg, repo, () => {});
        await mrref.fetchMrRefs(cwd, repo, [avant.iid]);
      } catch { /* la ref n'est plus sur la forge, ou le réseau : la visionneuse réessaiera */ }
    }
  } else {
    // Réapparue ouverte (rouverte sur la forge) : elle revient dans la file.
    db.prepare('UPDATE mr SET closed_seen = 0 WHERE id = ?').run(avant.id);
    /* Le retard sur la cible : GitLab le rend avec le détail, GitHub par une comparaison —
       un appel de plus, seulement là où le détail ne l'a pas dit. Best-effort. */
    if (d.behind_by == null && d.is_fork !== 1 && avant.is_fork !== 1) {
      try {
        const div = await client.divergence(cfg, repo.project, { ...d, iid: avant.iid, is_fork: avant.is_fork === 1 });
        if (div && Number.isInteger(div.behind_by)) {
          db.prepare('UPDATE mr SET behind_by = ?, has_conflicts = COALESCE(?, has_conflicts) WHERE id = ?')
            .run(div.behind_by, div.has_conflicts === true ? 1 : (div.has_conflicts === false ? 0 : null), avant.id);
        }
      } catch { /* la forge n'a pas répondu : la valeur connue reste */ }
    }
    /* Les fichiers changés suivent le SHA : relus quand il bouge, ou quand on ne les a jamais eus —
       par les mêmes sources que la découverte (diff stocké, clone, forge), pour les croisements. */
    const releve = db.prepare('SELECT head_sha FROM mr_file_fetch WHERE mr_id = ?').get(avant.id);
    if (stale || avant.changed_paths == null || !releve || releve.head_sha !== (d.sha || avant.current_sha)) {
      try {
        await croisements.releverEtPoser(cfg, repo, { ...avant, current_sha: d.sha || avant.current_sha });
      } catch { /* best-effort : le badge « risque » attendra la prochaine découverte */ }
    }
  }
  const apres = db.prepare('SELECT * FROM mr WHERE id = ?').get(avant.id);
  const changed = COLONNES_SUIVIES.some((c) => (avant[c] ?? null) !== (apres[c] ?? null));
  return { id: avant.id, etat: etatDe(apres), stale, changed };
}

module.exports = { discoverAll, upsertMrFromApi, apresMerge, rafraichirMr, prevenirJiraDuMerge, publierLienMr, texteJiraMerge };
