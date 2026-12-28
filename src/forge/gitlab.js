'use strict';
// @ts-check
// Client minimal de l'API GitLab v4 (module natif https/http).
// La configuration TLS est SCOPÉE à ces requêtes via un agent dédié :
// on ne touche jamais au TLS global du process.

const { t } = require('../core/i18n');
const httpreq = require('../core/httpreq');
const { lectureRejouee } = require('../core/reessai');
const joignable = require('../core/joignable');
const { etatJobGitlab } = require('./journal-ci');

// Agent TLS dédié aux requêtes GitLab (calculé une fois), scopé à ce client.
const gitlabAgent = httpreq.makeAgentFactory('GITLAB_CA_CERT', 'GITLAB_INSECURE_TLS');

// Normalise un identifiant de projet vers le chemin attendu par l'API GitLab :
// accepte "group/projet", une URL de clone https, ssh, avec ou sans .git,
// espaces parasites, etc. -> "group/sous-groupe/projet".
function normalizeProject(project) {
  let p = String(project || '').trim();
  if (p.includes('://')) {
    // URL https -> on prend le pathname
    try { p = new URL(p).pathname; } catch { /* laisse tel quel */ }
  } else if (p.includes('@') && p.includes(':')) {
    // forme SSH git@host:group/projet.git -> partie après ':'
    p = p.slice(p.indexOf(':') + 1);
  }
  p = p.replace(/\.git$/i, '');       // enlève .git
  p = p.replace(/^\/+|\/+$/g, '');    // enlève slashs de début/fin
  return p.trim();
}

function encodeProject(project) {
  return encodeURIComponent(normalizeProject(project));
}

function apiBase(cfg) {
  if (!cfg.gitlab_url) throw new Error(t('err.url-gitlab-non-configuree-configuration'));
  return `${cfg.gitlab_url}/api/v4`;
}

// Requête bas niveau (module partagé), avec l'agent TLS scopé à GitLab.
const request = (url, opts = {}) => httpreq.request(url, { ...opts, agent: gitlabAgent() });

async function gitlabFetch(cfg, pathAndQuery, opts = {}) {
  if (!cfg.access_token) throw new Error(t('err.token-gitlab-non-configure-configuration'));
  const url = `${apiBase(cfg)}${pathAndQuery}`;
  await joignable.garde(url);   // forge injoignable (VPN ?) : refus immédiat, pas 30 s × 3 essais
  let res;
  try {
    res = await lectureRejouee(opts.method, () => request(url, {
      method: opts.method || 'GET',
      headers: {
        'PRIVATE-TOKEN': cfg.access_token,
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      },
      body: opts.body,
    }));
  } catch (e) {
    // Erreur réseau/TLS -> surface la vraie cause plutôt qu'un "fetch failed".
    const code = e && e.code ? e.code : '';
    const detail = (e && e.message) || String(e);
    const hints = {
      ENOTFOUND: "hôte introuvable : vérifie l'URL GitLab (schéma https://, pas de /api/v4, pas de faute de frappe).",
      UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "CA d'entreprise inconnue de Node. Exporte le CA interne et lance avec GITLAB_CA_CERT=/chemin/ca.pem (recommandé), ou GITLAB_INSECURE_TLS=1 en dépannage.",
      UNABLE_TO_GET_ISSUER_CERT: "CA d'entreprise inconnue de Node. Fournis GITLAB_CA_CERT=/chemin/ca.pem, ou GITLAB_INSECURE_TLS=1 en dépannage.",
      CERT_UNTRUSTED: "certificat non fiable pour Node. Fournis GITLAB_CA_CERT=/chemin/ca.pem, ou GITLAB_INSECURE_TLS=1 en dépannage.",
      ECONNREFUSED: 'connexion refusée : mauvais port/URL, ou GitLab non accessible depuis cette machine (VPN ?).',
      UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'certificat TLS non vérifiable (GitLab self-hosted). Fournis GITLAB_CA_CERT ou relance avec GITLAB_INSECURE_TLS=1.',
      SELF_SIGNED_CERT_IN_CHAIN: 'certificat auto-signé (GitLab self-hosted). Fournis GITLAB_CA_CERT ou relance avec GITLAB_INSECURE_TLS=1.',
      DEPTH_ZERO_SELF_SIGNED_CERT: 'certificat auto-signé (GitLab self-hosted). Fournis GITLAB_CA_CERT ou relance avec GITLAB_INSECURE_TLS=1.',
      ETIMEDOUT: 'délai dépassé : GitLab injoignable (réseau/proxy/VPN).',
    };
    joignable.noter(url, e);
    // Le code réseau reste sur l'erreur : l'appelant distingue « injoignable » d'un refus sans lire le message.
    throw Object.assign(new Error(t('err.gitlab-connection', { code: code || t('err.network'), url: cfg.gitlab_url, detail })), { code: code || undefined, reseau: joignable.codeReseau(e) });
  }
  joignable.noter(url, null);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(t('err.gitlab-http', { status: res.status, statusText: res.statusText, path: pathAndQuery, body: String(res.body).slice(0, 300) }));
  }
  if (opts.texte) return String(res.body || '');   // un journal de job : du texte brut, pas du JSON
  if (res.status === 204 || !res.body) return null;
  try { return JSON.parse(res.body); }
  catch { throw new Error(t('err.gitlab-not-json', { path: pathAndQuery, body: String(res.body).slice(0, 200) })); }
}

// Liste les MR ouvertes d'un projet. Si `pattern` est vide -> toutes les MR,
// sinon uniquement celles dont source_branch contient `pattern`.
async function listOpenMRs(cfg, project, pattern) {
  const enc = encodeProject(project);
  const out = [];
  let page = 1;
  for (;;) {
    const items = await gitlabFetch(
      cfg,
      `/projects/${enc}/merge_requests?state=opened&per_page=100&page=${page}`,
    );
    if (!Array.isArray(items) || items.length === 0) break;
    out.push(...items);
    if (items.length < 100) break;
    page += 1;
    if (page > 20) break; // garde-fou
  }
  const p = (pattern || '').trim();
  return out
    .filter((m) => !p || (m.source_branch || '').includes(p))
    .map((m) => ({
      iid: m.iid,
      title: m.title,
      source_branch: m.source_branch,
      target_branch: m.target_branch,
      web_url: m.web_url,
      sha: m.sha,
      created_at: m.created_at,
      /* LA DERNIÈRE FOIS QUE LA MERGE REQUEST A BOUGÉ sur la forge (remarque, approbation, commit) : c'est ce qui
         évite de relire ses remarques et ses approbations à chaque tour (`notes/nouvelles.js`). */
      updated_at: m.updated_at || null,
      author: m.author ? (m.author.name || m.author.username || '') : '',
      /* CE QUE LA LISTE DIT DÉJÀ, et qu'on jetait. Le badge « en conflit » n'apparaissait
         qu'après une tentative de merge — donc jamais sur la merge request d'un collègue, où
         c'est pourtant la première chose à savoir avant de la lire. `detailed_merge_status`
         vient avec la liste depuis GitLab 15.6 ; `null` quand la version est plus ancienne,
         ce qui n'est pas « pas de conflit » et ne doit donc rien afficher.
         Le BROUILLON aussi : reviewer un brouillon dépense un appel IA sur une merge request
         que personne ne veut encore relue. */
      /* LA DESCRIPTION : ce que la merge request PRÉTEND faire. L'IA jugeait un diff sans
         savoir ce qu'il était censé accomplir — elle relevait donc des « manques » qui étaient
         des choix assumés, écrits noir sur blanc trois lignes plus haut. Elle vient avec la
         liste, on la jetait. Bornée : une description de dix pages n'apporte plus rien au
         prompt et mange le budget du diff. */
      description: String(m.description || '').slice(0, 4000),
      has_conflicts: conflitsDe(m),
      draft: m.draft === true || m.work_in_progress === true
        || (typeof m.title === 'string' && /^\s*(draft|wip)\s*:/i.test(m.title)),
      reviewers: Array.isArray(m.reviewers)
        ? m.reviewers.map((r) => (r && (r.username || r.name)) || '').filter(Boolean) : [],
      /* ASSIGNÉS et POUCES LEVÉS : la forge sait déjà qui porte la merge request et combien
         de collègues l'ont approuvée d'un 👍 — la liste les donne, on les jetait. */
      assignees: Array.isArray(m.assignees)
        ? m.assignees.map((r) => (r && (r.username || r.name)) || '').filter(Boolean) : [],
      upvotes: Number.isInteger(m.upvotes) && m.upvotes > 0 ? m.upvotes : 0,
      /* QUI, par son identifiant — le nom affiché se change en deux clics —, et D'OÙ : une
         merge request venue d'un fork porte le code de quelqu'un qui n'a pas accès au projet.
         La vérification automatique s'en sert pour ne pas l'exécuter. */
      author_username: (m.author && m.author.username) || '',
      /* Sans les deux identifiants, l'origine est INCONNUE (null), pas « même projet » : ce qui en dépend (un
         nouveau pipeline sur la branche, `routes/mrs-ci.js`) refuse alors, plutôt que de supposer. */
      is_fork: m.source_project_id != null && m.target_project_id != null
        ? m.source_project_id !== m.target_project_id : null,
    }));
}

// Liste tous les projets GitLab dont l'utilisateur est membre (accessibles).
async function listAccessibleProjects(cfg) {
  const out = [];
  let page = 1;
  for (;;) {
    const items = await gitlabFetch(
      cfg,
      `/projects?membership=true&simple=true&per_page=100&page=${page}&order_by=path&sort=asc`,
    );
    if (!Array.isArray(items) || items.length === 0) break;
    out.push(...items);
    if (items.length < 100) break;
    page += 1;
    if (page > 50) break; // garde-fou (5000 projets max)
  }
  return out.map((p) => ({
    id: p.id,
    project: p.path_with_namespace,
    name: p.name_with_namespace || p.name,
    url: p.http_url_to_repo,
    ssh_url: p.ssh_url_to_repo,
  }));
}

// Liste les branches d'un projet (nom + branche par défaut).
// Une ref précise (branche ou tag) d'un projet. Renvoie l'objet GitLab, ou null si
// la ref n'existe pas (404). Toute autre erreur (accès, réseau) est propagée.
async function getRef(cfg, project, kind, name) {
  const enc = encodeProject(project);
  const seg = kind === 'tag' ? 'tags' : 'branches';
  try {
    return await gitlabFetch(cfg, `/projects/${enc}/repository/${seg}/${encodeURIComponent(name)}`);
  } catch (e) {
    if (/\b404\b/.test(String(e && e.message))) return null; // ref absente de ce dépôt
    throw e;
  }
}

// Dernier commit d'un projet (branche par défaut). Renvoie l'objet commit GitLab
// (id, short_id, title, author_name, committed_date, web_url) ou null si vide.
/* Dernier commit, TOUTES BRANCHES confondues. Sans `all=true`, l'API ne regarde que la
   branche par défaut : un dépôt où le travail vit sur des branches de feature paraissait
   alors sans activité depuis des mois, alors qu'on y pousse tous les jours. */
async function latestCommit(cfg, project) {
  const enc = encodeProject(project);
  const items = await gitlabFetch(cfg, `/projects/${enc}/repository/commits?all=true&per_page=1`);
  return Array.isArray(items) && items.length ? items[0] : null;
}

/* Commits d'une PÉRIODE, pour mesurer l'activité d'un dépôt (onglet Statistiques).
   On ne rend que ce qui sert au comptage — date et auteur — plutôt que les objets entiers :
   six mois d'un dépôt vivant, c'est des milliers de commits qu'il serait absurde de garder
   en mémoire pour n'en compter que les mois.

   `all=true` : toutes branches, comme le classement d'activité récente. Un dépôt dont le
   travail vit sur des branches de feature paraîtrait sinon endormi.
   Le plafond de pages est une sécurité, pas une limite attendue : au-delà, le compte est
   MARQUÉ tronqué (`partiel`) plutôt que présenté comme exact. */
/* LES COMMITS ARRIVÉS DEPUIS LA REVIEW. Le badge « périmé » ne disait pas de combien : trois
   lignes ou un refactoring, la décision de relancer n'est pas la même. `compare` répond en un
   appel, et c'est le SEUL moment où on le demande — au survol du badge, pas dans la liste.
   Un `from` inconnu (branche réécrite, force-push) fait échouer l'appel : l'appelant traite
   l'absence de réponse comme « on ne sait pas », ce qui est exact. */
async function commitsSince(cfg, project, fromSha, toSha) {
  const enc = encodeProject(project);
  const q = `from=${encodeURIComponent(fromSha)}&to=${encodeURIComponent(toSha)}`;
  const d = await gitlabFetch(cfg, `/projects/${enc}/repository/compare?${q}`);
  return ((d && d.commits) || []).map((c) => ({
    sha: String(c.short_id || c.id || '').slice(0, 8),
    title: c.title || String(c.message || '').split('\n')[0],
    author: c.author_name || '',
    date: c.committed_date || c.created_at || null,
  }));
}

async function commitsBetween(cfg, project, sinceIso, untilIso, maxPages = 12) {
  const enc = encodeProject(project);
  const out = [];
  let partiel = false;
  for (let page = 1; ; page += 1) {
    if (page > maxPages) { partiel = true; break; }
    const q = `since=${encodeURIComponent(sinceIso)}&until=${encodeURIComponent(untilIso)}&all=true&per_page=100&page=${page}`;
    const items = await gitlabFetch(cfg, `/projects/${enc}/repository/commits?${q}`);
    if (!Array.isArray(items) || !items.length) break;
    for (const c of items) out.push({ date: c.committed_date || c.created_at || null, author: c.author_email || c.author_name || '' });
    if (items.length < 100) break;
  }
  return { commits: out, partiel };
}

async function listBranches(cfg, project) {
  const enc = encodeProject(project);
  const out = [];
  let page = 1;
  for (;;) {
    const items = await gitlabFetch(cfg, `/projects/${enc}/repository/branches?per_page=100&page=${page}`);
    if (!Array.isArray(items) || items.length === 0) break;
    out.push(...items);
    if (items.length < 100) break;
    page += 1;
    if (page > 50) break;
  }
  return {
    branches: out.map((b) => b.name),
    default: (out.find((b) => b.default) || {}).name || null,
  };
}

// Poste une note (commentaire niveau MR) et renvoie l'objet note.
async function postMrNote(cfg, project, iid, body) {
  const enc = encodeProject(project);
  return gitlabFetch(
    cfg,
    `/projects/${enc}/merge_requests/${iid}/notes`,
    { method: 'POST', body: JSON.stringify({ body }) },
  );
}

const PREFIXE_BROUILLON = /^\s*(\[draft\]|\(draft\)|draft:|wip:)\s*/i;
// Crée une merge request et renvoie l'objet MR (iid, web_url…). `draft` : le préfixe « Draft: » du titre, que GitLab lit comme brouillon.
async function createMergeRequest(cfg, project, { source_branch, target_branch, title, squash, removeSourceBranch, draft }) {
  const enc = encodeProject(project);
  const payload = { source_branch, target_branch, title: draft ? `Draft: ${String(title).replace(PREFIXE_BROUILLON, '')}` : title };
  // GitLab retient ces deux choix DÈS la création : ils s'appliqueront au merge, y
  // compris si celui-ci est fait depuis l'interface GitLab.
  if (squash != null) payload.squash = !!squash;
  if (removeSourceBranch != null) payload.remove_source_branch = !!removeSourceBranch;
  return gitlabFetch(cfg, `/projects/${enc}/merge_requests`, { method: 'POST', body: JSON.stringify(payload) });
}

/* Un brouillon devient prêt : le titre perd son préfixe (« Draft: », « WIP: »). Déjà prêt, rien ne part. */
async function markMergeRequestReady(cfg, project, iid) {
  const enc = encodeProject(project);
  const m = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}`);
  const titre = String((m && m.title) || '');
  if (!PREFIXE_BROUILLON.test(titre) && !(m && (m.draft || m.work_in_progress))) return m;
  return gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}`, { method: 'PUT', body: JSON.stringify({ title: titre.replace(PREFIXE_BROUILLON, '') }) });
}

/* La branche CIBLE d'une merge request change (la branche de départ de la session a changé). */
async function retargetMergeRequest(cfg, project, iid, target) {
  const enc = encodeProject(project);
  return gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}`, { method: 'PUT', body: JSON.stringify({ target_branch: target }) });
}

/* Merge une merge request. `opts.squash` écrase l'historique de la branche en un seul
   commit ; `opts.removeSourceBranch` supprime la branche source après le merge. Les deux
   sont natifs côté GitLab (paramètres du merge). */
async function mergeMergeRequest(cfg, project, iid, opts = {}) {
  const enc = encodeProject(project);
  const body = {};
  if (opts.squash != null) body.squash = !!opts.squash;
  if (opts.removeSourceBranch != null) body.should_remove_source_branch = !!opts.removeSourceBranch;
  return gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/merge`, {
    method: 'PUT', body: JSON.stringify(body),
  });
}

// Récupère une MR complète (pour ses diff_refs : base_sha, start_sha, head_sha).
async function getMergeRequest(cfg, project, iid) {
  const enc = encodeProject(project);
  /* `include_diverged_commits_count` : le RETARD de la branche sur sa cible vient avec le détail,
     au même prix — GitLab le calcule à la demande et le rend en `diverged_commits_count`. */
  const m = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}?include_diverged_commits_count=true`);
  return m && typeof m === 'object' ? { ...m, has_conflicts: conflitsDe(m), behind_by: retardDe(m), ...shasDe(m), ended_by: quiAFini(m) } : m;
}

/* QUI l'a mergée, ou fermée : son identifiant, ou null. Sert à ne pas m'annoncer ce que j'ai fait moi-même. */
function quiAFini(m) {
  const u = m.merged_by || m.merge_user || m.closed_by || null;
  return (u && u.username) || null;
}

/* LES QUATRE SHA D'UNE MERGE REQUEST, sous les mêmes noms que GitHub. `base_sha` est le
   merge-base AU MOMENT de la merge request (`diff_refs`) : c'est lui qui permet de relire
   une MR déjà mergée — `target...head` est vide par construction une fois `head` dans
   `target`, et `base_sha..head_sha` ne dépend pas de la stratégie de merge. Les deux SHA
   de merge servent au rattrapage d'une période à exclure ce qui est passé par une MR. */
function shasDe(m) {
  const refs = m.diff_refs || {};
  return {
    head_sha: m.sha || refs.head_sha || null,
    base_sha: refs.base_sha || null,
    merge_commit_sha: m.merge_commit_sha || null,
    squash_commit_sha: m.squash_commit_sha || null,
    closed_at: m.closed_at || null,
    updated_at: m.updated_at || null,
  };
}

/* La ref que GitLab conserve pour chaque merge request, même après le merge et la
   suppression de la branche : c'est par elle qu'une MR mergée se relit. Pure. */
function mrHeadRef(iid) { return `refs/merge-requests/${iid}/head`; }

/* QUELLES MERGE REQUESTS CONTIENNENT CE COMMIT. Dernier recours du rattrapage d'une période :
   un commit qu'aucun SHA ni aucun patch-id connu n'explique. Rend les iid des MR mergées. */
async function mergeRequestsOfCommit(cfg, project, sha) {
  const enc = encodeProject(project);
  const items = await gitlabFetch(cfg, `/projects/${enc}/repository/commits/${encodeURIComponent(sha)}/merge_requests`);
  return (Array.isArray(items) ? items : [])
    .filter((m) => m && m.state === 'merged')
    .map((m) => ({ iid: m.iid, merged_at: m.merged_at || null, target_branch: m.target_branch || null }));
}

/* LE RETARD SUR LA CIBLE, normalisé comme le conflit : un entier (0 = à jour), ou `null` quand la
   forge ne le dit pas — jamais 0 par défaut, qui afficherait « à jour » sans le savoir. GitHub
   rend la même forme depuis son API de comparaison. */
function retardDe(m) {
  const n = m && m.diverged_commits_count;
  return Number.isInteger(n) && n >= 0 ? n : null;
}
async function divergence(cfg, project, mr) {
  const m = await getMergeRequest(cfg, project, mr.iid);
  return { behind_by: m ? m.behind_by : null, has_conflicts: m ? m.has_conflicts : null };
}

/* CONFLITS, vus de GitLab. Trois sources, par ordre de fiabilité décroissante — et trois
   valeurs en sortie : `true`, `false`, ou `null` quand la réponse ne permet pas de conclure.
   Confondre « on ne sait pas » avec « non » ferait disparaître le bouton de rattrapage
   précisément quand il sert. `merge_status` est déprécié mais reste renvoyé par les instances
   plus anciennes, où `detailed_merge_status` n'existe pas encore. */
function conflitsDe(m) {
  if (typeof m.has_conflicts === 'boolean') return m.has_conflicts;
  if (m.detailed_merge_status) return m.detailed_merge_status === 'conflict';
  if (m.merge_status) return m.merge_status === 'cannot_be_merged';
  return null;
}

/* Modifie une note déjà postée. GitLab n'a qu'une route, quel que soit le type de note
   (générale ou dans un fil inline) : le paramètre `inline` n'existe que pour GitHub, qui
   sépare commentaires de review et commentaires d'issue. */
async function updateNote(cfg, project, iid, noteId, body) {
  const enc = encodeProject(project);
  return gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/notes/${encodeURIComponent(noteId)}`, {
    method: 'PUT', body: JSON.stringify({ body }),
  });
}

/* Compte associé au jeton — sert à savoir quels commentaires sont les miens, et quelles merge
   requests. Le NOM AFFICHÉ vient avec : c'est lui que `listOpenMRs` stocke dans `author`. */
async function currentUser(cfg) {
  const u = await gitlabFetch(cfg, '/user');
  return { username: (u && u.username) || '', name: (u && u.name) || '' };
}

// Répond à une discussion existante (ajoute une note au fil).
async function replyToDiscussion(cfg, project, iid, discussionId, body) {
  const enc = encodeProject(project);
  return gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/discussions/${encodeURIComponent(discussionId)}/notes`, {
    method: 'POST', body: JSON.stringify({ body }),
  });
}

// Liste toutes les discussions (commentaires) d'une MR.
async function listMrDiscussions(cfg, project, iid) {
  const enc = encodeProject(project);
  const out = [];
  let page = 1;
  for (;;) {
    const items = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/discussions?per_page=100&page=${page}`);
    if (!Array.isArray(items) || items.length === 0) break;
    out.push(...items);
    if (items.length < 100) break;
    page += 1;
    if (page > 50) break;
  }
  return out;
}

// Poste une discussion (commentaire) — inline si `position` est fournie.
async function postMrDiscussion(cfg, project, iid, body, position) {
  const enc = encodeProject(project);
  const payload = position ? { body, position } : { body };
  return gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/discussions`, {
    method: 'POST', body: JSON.stringify(payload),
  });
}


/* ---------- Le verdict que la forge comprend : approuver, résoudre un fil, l'état de la CI ----------
   Le rapport se publie en commentaire ; ce qui manquait, c'est ce que GitLab appelle une review.
   Aucun commentaire inline n'est posté par ces trois gestes. */
async function approveMergeRequest(cfg, project, iid) {
  const enc = encodeProject(project);
  await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/approve`, { method: 'POST', body: '{}' });
  return { ok: true };
}
async function unapproveMergeRequest(cfg, project, iid) {
  const enc = encodeProject(project);
  await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/unapprove`, { method: 'POST', body: '{}' });
  return { ok: true };
}
/* Qui a approuvé, et moi ? Même forme sur les deux forges : `{ approvedBy: [usernames], byMe }`. */
async function approvalState(cfg, project, iid, me) {
  const enc = encodeProject(project);
  const a = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/approvals`);
  const approvedBy = ((a && a.approved_by) || []).map((x) => (x.user && x.user.username) || '').filter(Boolean);
  return { approvedBy, byMe: !!(me && approvedBy.includes(me)), required: Number((a && a.approvals_required) || 0), left: Number((a && a.approvals_left) || 0) };
}
// Résoudre (ou rouvrir) un fil : `PUT …/discussions/:id` avec `resolved`.
async function resolveDiscussion(cfg, project, iid, discussionId, resolved) {
  const enc = encodeProject(project);
  await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/discussions/${encodeURIComponent(discussionId)}`, {
    method: 'PUT', body: JSON.stringify({ resolved: !!resolved }),
  });
  return { ok: true, resolved: !!resolved };
}
/* ---------- Le 👍 sur la merge request : award emoji `thumbsup` ----------
   Même forme sur les deux forges : `{ count, byMe, myId, by: [usernames] }`. `myId` est l'id de
   MON award (celui qu'on supprime pour retirer le pouce), `null` si je n'en ai pas posé. */
function normaliserPouces(awards, me) {
  const pouces = (Array.isArray(awards) ? awards : []).filter((a) => a && a.name === 'thumbsup');
  const mien = me ? pouces.find((a) => a.user && a.user.username === me) : null;
  return {
    count: pouces.length,
    byMe: !!mien,
    myId: mien ? String(mien.id) : null,
    by: pouces.map((a) => (a.user && a.user.username) || '').filter(Boolean),
  };
}
async function mrThumbs(cfg, project, iid, me) {
  const awards = await fetchAllPages(cfg, `/projects/${encodeProject(project)}/merge_requests/${iid}/award_emoji`);
  return normaliserPouces(awards, me);
}
async function addMrThumb(cfg, project, iid) {
  await gitlabFetch(cfg, `/projects/${encodeProject(project)}/merge_requests/${iid}/award_emoji`, {
    method: 'POST', body: JSON.stringify({ name: 'thumbsup' }),
  });
  return { ok: true };
}
async function removeMrThumb(cfg, project, iid, id) {
  await gitlabFetch(cfg, `/projects/${encodeProject(project)}/merge_requests/${iid}/award_emoji/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return { ok: true };
}
/* Le dernier pipeline de la merge request, normalisé : `success` / `failed` / `running` /
   `pending` / `canceled` / `none`, avec l'adresse du pipeline. Un seul appel, une seule page. */
function normaliserPipeline(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'success') return 'success';
  if (s === 'failed') return 'failed';
  if (s === 'running' || s === 'preparing') return 'running';
  if (s === 'pending' || s === 'created' || s === 'waiting_for_resource' || s === 'scheduled' || s === 'manual') return 'pending';
  if (s === 'canceled' || s === 'canceling' || s === 'skipped') return 'canceled';
  return s ? 'pending' : 'none';
}
/* Le pourcentage que GitLab a lu sur la sortie du job (`coverage:` du .gitlab-ci.yml) : une chaîne
   « 83.4 », ou null. Rien d'autre n'est inventé : pas de chiffre, pas de badge. */
const lireCouverture = (v) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? null : Math.round(n * 10) / 10; };
async function pipelineStatus(cfg, project, iid) {
  const enc = encodeProject(project);
  const items = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/pipelines?per_page=1`);
  const p = Array.isArray(items) && items[0];
  if (!p) return { state: 'none', url: null, label: '', coverage: null };
  const state = normaliserPipeline(p.status);
  /* LA COUVERTURE GLOBALE QUE LE PIPELINE DÉCLARE. La liste des pipelines d'une merge request ne
     la porte pas, le pipeline seul oui : un appel de plus, pour un pipeline FINI seulement (en
     cours, elle n'existe pas encore), et jamais une erreur — la carte se passe du chiffre. C'est
     la couverture de toute la suite, pas celle du diff ; l'écran le dit. */
  let coverage = null;
  if (p.id && (state === 'success' || state === 'failed')) {
    try { const d = await gitlabFetch(cfg, `/projects/${enc}/pipelines/${p.id}`); coverage = lireCouverture(d && d.coverage); } catch { coverage = null; }
  }
  return { state, url: p.web_url || null, label: `#${p.id || ''}`.trim(), raw: p.status || '', coverage };
}

/* LE DÉTAIL DU DERNIER PIPELINE DE LA MERGE REQUEST : ses jobs, étape par étape. Lu au clic sur le badge, jamais
   dans le rafraîchissement de la liste — deux appels (le pipeline, ses jobs). Les jobs relancés ne sont pas
   repris (`include_retried` faux par défaut) : seule la dernière tentative compte. */
async function pipelineDetail(cfg, project, iid) {
  const enc = encodeProject(project);
  const items = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/pipelines?per_page=1`);
  const p = Array.isArray(items) && items[0];
  if (!p) return { state: 'none', url: null, label: '', jobs: [], gestes: ['nouveau'] };
  const jobs = await fetchAllPages(cfg, `/projects/${enc}/pipelines/${p.id}/jobs`);
  const state = normaliserPipeline(p.status);
  const normaux = jobs.map((j) => {
    const etat = etatJobGitlab(j.status);
    return {
      id: String(j.id), name: j.name || '', stage: j.stage || '', state: etat,
      duration: Number.isFinite(Number(j.duration)) && j.duration != null ? Math.round(Number(j.duration)) : null,
      url: j.web_url || null, allow_failure: !!j.allow_failure, failure_reason: j.failure_reason || null,
      logs: !['pending', 'manual', 'skipped'].includes(etat),
      gestes: gestesJobGitlab(etat),
    };
  });
  /* Les gestes du pipeline : relancer ses jobs en échec (`/retry` ne relance que ceux-là), l'annuler tant qu'il
     tourne, en lancer un nouveau sur la branche. */
  const gestes = ['nouveau'];
  if (normaux.some((j) => j.state === 'failed' || j.state === 'canceled')) gestes.unshift('relancer-echecs');
  if (state === 'running' || state === 'pending') gestes.unshift('annuler');
  return { id: String(p.id), state, url: p.web_url || null, label: `#${p.id}`, sha: p.sha || null, jobs: normaux, gestes };
}
// Ce qu'un job permet : le relancer fini, l'annuler en cours, le lancer s'il attend une main (`when: manual`).
function gestesJobGitlab(etat) {
  if (etat === 'manual') return ['lancer'];
  if (etat === 'running' || etat === 'pending') return ['annuler'];
  if (etat === 'success' || etat === 'failed' || etat === 'canceled') return ['relancer'];
  return [];
}

/* LES GESTES SUR LA CI — des écritures : `api` suffit chez GitLab, et le serveur refuse ce que le rôle n'autorise
   pas (un 403 que la route traduit). L'id de pipeline vient TOUJOURS d'un détail relu à l'instant, jamais du client. */
const exigerId = (v) => { if (!/^\d{1,20}$/.test(String(v))) throw new Error(t('err.ci-job-invalide')); return String(v); };
async function relancerJob(cfg, project, jobId) {
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/jobs/${exigerId(jobId)}/retry`, { method: 'POST' });
}
async function annulerJob(cfg, project, jobId) {
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/jobs/${exigerId(jobId)}/cancel`, { method: 'POST' });
}
async function lancerJob(cfg, project, jobId) {
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/jobs/${exigerId(jobId)}/play`, { method: 'POST' });
}
async function relancerEchecs(cfg, project, iid) {
  const d = await pipelineDetail(cfg, project, iid);
  if (!d.id) throw new Error(t('err.ci-rien-a-relancer'));
  await gitlabFetch(cfg, `/projects/${encodeProject(project)}/pipelines/${exigerId(d.id)}/retry`, { method: 'POST' });
  return { ok: true, n: 1 };
}
async function annulerPipeline(cfg, project, iid) {
  const d = await pipelineDetail(cfg, project, iid);
  if (!d.id || !d.gestes.includes('annuler')) throw new Error(t('err.ci-rien-a-annuler'));
  await gitlabFetch(cfg, `/projects/${encodeProject(project)}/pipelines/${exigerId(d.id)}/cancel`, { method: 'POST' });
  return { ok: true, n: 1 };
}
/* Un nouveau pipeline sur une branche, avec des variables (`KEY` = valeur, type variable d'environnement). */
/** @param {any} cfg @param {string} project @param {string} ref @param {{ variables?: { key: string, value: string }[], workflow?: string }} [opts] */
async function lancerPipeline(cfg, project, ref, { variables = [] } = {}) {
  const p = await gitlabFetch(cfg, `/projects/${encodeProject(project)}/pipeline`, {
    method: 'POST',
    body: JSON.stringify({ ref, variables: variables.map((v) => ({ key: v.key, value: v.value, variable_type: 'env_var' })) }),
  });
  return { ok: true, url: (p && p.web_url) || null };
}
// GitLab n'a pas de « workflows » à choisir : le `.gitlab-ci.yml` de la branche décide.
async function listerWorkflows() { return null; }

// Le journal brut d'un job (`/jobs/:id/trace`, du texte) ; le nettoyage est celui de `journal-ci.js`.
async function jobLog(cfg, project, jobId) {
  if (!/^\d+$/.test(String(jobId))) throw new Error(t('err.ci-job-invalide'));
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/jobs/${jobId}/trace`, { texte: true });
}

/* ---------- Opérations sur les refs (onglet Git) ----------
   Les ÉCRITURES passent par l'API et non par le clone local : elles sont atomiques,
   il n'y a pas d'état local à synchroniser, et une ref protégée est refusée
   proprement par le serveur au lieu d'échouer au milieu d'un push. */

// Pagination générique — l'API GitLab plafonne à 100 éléments par page.
async function fetchAllPages(cfg, path) {
  const out = [];
  for (let page = 1; page <= 50; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const items = await gitlabFetch(cfg, `${path}${sep}per_page=100&page=${page}`);
    if (!Array.isArray(items) || !items.length) break;
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

// Branches AVEC leur SHA de tête : indispensable pour l'aperçu (on montre ce qu'on
// s'apprête à supprimer) et pour la restauration (on rejoue ce SHA).
async function listBranchesFull(cfg, project) {
  const items = await fetchAllPages(cfg, `/projects/${encodeProject(project)}/repository/branches`);
  return items.map((b) => ({
    name: b.name,
    sha: b.commit && b.commit.id,
    default: !!b.default,
    protected: !!b.protected,
    merged: !!b.merged,
    committed_date: b.commit && b.commit.committed_date,
    author: b.commit && b.commit.author_name,
  }));
}

/* LE PIPELINE D'UNE BRANCHE — pas d'une merge request : le dernier lancé sur cette ref. C'est
   ce que Notes → Période affiche en pied (« pipeline rouge sur main » à la date du retour). */
async function refPipeline(cfg, project, ref) {
  const enc = encodeProject(project);
  const items = await gitlabFetch(cfg, `/projects/${enc}/pipelines?ref=${encodeURIComponent(ref)}&per_page=1`);
  const p = Array.isArray(items) && items[0];
  if (!p) return { state: 'none', url: null, label: '', sha: null, at: null };
  return { state: normaliserPipeline(p.status), url: p.web_url || null, label: `#${p.id || ''}`.trim(), raw: p.status || '', sha: p.sha || null, at: p.updated_at || p.created_at || null };
}

/* LES JOBS EN ÉCHEC DU DERNIER PIPELINE D'UNE BRANCHE — ceux qui le rendent rouge (`allow_failure` exclu) ; leur
   journal se lit par `jobLog`. Deux appels (le pipeline, ses jobs). */
async function refPipelineEchecs(cfg, project, ref) {
  const enc = encodeProject(project);
  const items = await gitlabFetch(cfg, `/projects/${enc}/pipelines?ref=${encodeURIComponent(ref)}&per_page=1`);
  const p = Array.isArray(items) && items[0];
  if (!p || !/^\d+$/.test(String(p.id))) return [];
  const jobs = await fetchAllPages(cfg, `/projects/${enc}/pipelines/${p.id}/jobs`);
  return jobs.filter((j) => etatJobGitlab(j.status) === 'failed' && !j.allow_failure)
    .map((j) => ({ id: String(j.id), name: j.name || '', stage: j.stage || '', url: j.web_url || null, logs: true }));
}

/* LES PUSHS TELS QUE GITLAB LES A VUS (`events?action=pushed`) : `commit_from..commit_to` par
   push, ce qui rend EXACT le regroupement des commits directs là où l'heuristique (même auteur,
   moins de trente minutes) devine. GitHub n'expose pas les pushs hors webhooks : son client rend
   `null`, et l'appelant retombe sur l'heuristique. Les événements expirent (90 jours), et
   `after`/`before` sont des JOURS EXCLUSIFS : on élargit d'un jour de chaque côté et on filtre
   sur `created_at`. */
async function pushEvents(cfg, project, depuis, jusqua) {
  const enc = encodeProject(project);
  const jour = (iso, delta) => new Date(Date.parse(iso) + delta * 86400e3).toISOString().slice(0, 10);
  const base = `/projects/${enc}/events?action=pushed&after=${jour(depuis, -1)}&before=${jour(jusqua, 1)}&sort=desc`;
  const out = [];
  for (let page = 1; page <= 20; page += 1) {
    const items = await gitlabFetch(cfg, `${base}&per_page=100&page=${page}`);
    if (!Array.isArray(items) || !items.length) break;
    out.push(...items);
    if (items.length < 100) break;
  }
  return out
    .filter((e) => e && e.push_data && e.push_data.ref_type === 'branch' && e.created_at && e.created_at >= depuis && e.created_at <= jusqua)
    .map((e) => ({
      ref: e.push_data.ref, commit_from: e.push_data.commit_from || null, commit_to: e.push_data.commit_to || null,
      commit_count: e.push_data.commit_count || 0, action: e.push_data.action || '',
      author: (e.author && (e.author.name || e.author.username)) || '', at: e.created_at,
    }));
}

async function listTags(cfg, project) {
  const items = await fetchAllPages(cfg, `/projects/${encodeProject(project)}/repository/tags`);
  return items.map((tag) => ({
    name: tag.name,
    // Pour un tag ANNOTÉ, l'objet tag et le commit ont deux SHA différents.
    // On garde les deux : restaurer avec le seul SHA de commit perdrait le message.
    sha: tag.commit && tag.commit.id,
    target: tag.target,
    message: tag.message || '',
    annotated: !!(tag.message && tag.message.trim()),
    committed_date: tag.commit && tag.commit.committed_date,
    // Date de CRÉATION du tag (celle du tagger) : GitLab la donne pour un tag annoté, null sinon.
    created_at: tag.created_at || null,
    // Auteur du commit pointé par le tag (donnée exposée par l'API tags).
    author: (tag.commit && tag.commit.author_name) || '',
  }));
}

// Refs protégées : on les connaît AVANT d'agir, pour que l'aperçu le dise
// plutôt que de laisser l'exécution échouer sur la moitié des dépôts.
async function listProtectedBranches(cfg, project) {
  try {
    const items = await fetchAllPages(cfg, `/projects/${encodeProject(project)}/protected_branches`);
    return items.map((b) => b.name);
  } catch { return []; }   // droits insuffisants : on n'empêche pas l'aperçu
}
async function listProtectedTags(cfg, project) {
  try {
    const items = await fetchAllPages(cfg, `/projects/${encodeProject(project)}/protected_tags`);
    return items.map((tag) => tag.name);
  } catch { return []; }
}

async function createBranch(cfg, project, branch, ref) {
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/repository/branches`, {
    method: 'POST',
    body: JSON.stringify({ branch, ref }),
  });
}
async function deleteBranch(cfg, project, branch) {
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/repository/branches/${encodeURIComponent(branch)}`, { method: 'DELETE' });
}
async function createTag(cfg, project, tag, ref, message) {
  const payload = { tag_name: tag, ref };
  if (message && message.trim()) payload.message = message.trim();   // tag annoté
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/repository/tags`, {
    method: 'POST', body: JSON.stringify(payload),
  });
}
async function deleteTag(cfg, project, tag) {
  return gitlabFetch(cfg, `/projects/${encodeProject(project)}/repository/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' });
}

// Merge requests d'un projet, tous états confondus : c'est la SEULE source
// certaine de « cette branche a été mergée dans X » (git ne l'enregistre pas).
// Chemins des fichiers modifiés par une MR (pour le badge « risque » et les règles
// par chemin). Endpoint /changes : le plus compatible entre versions de GitLab.
/* Les chemins ET la TAILLE du changement, en un seul appel : « 12 fichiers · +340 −80 » se lit
   sur la carte avant de l'ouvrir, et c'est ce qui décide par quoi commencer. GitLab ne compte
   pas les lignes ; il rend les diffs, on compte dessus — les lignes `+++` / `---` d'en-tête
   sont exclues, ce sont des noms de fichiers, pas des modifications. */
function compterLignes(diff) {
  let plus = 0; let moins = 0;
  for (const l of String(diff || '').split('\n')) {
    if (l.startsWith('+') && !l.startsWith('+++')) plus += 1;
    else if (l.startsWith('-') && !l.startsWith('---')) moins += 1;
  }
  return { plus, moins };
}

/* `manifeste` : un prédicat sur un chemin ; les diffs des fichiers qu'il retient sont rendus dans
   `manifests` (dépendances), le reste est jeté ici même — jamais tous les diffs en mémoire. */
async function listMrChanges(cfg, project, iid, { manifeste = null } = {}) {
  const enc = encodeProject(project);
  const data = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/changes`);
  const changes = (data && data.changes) || [];
  let additions = 0; let deletions = 0;
  for (const c of changes) { const n = compterLignes(c.diff); additions += n.plus; deletions += n.moins; }
  // Un sous-module (mode 160000, « Subproject commit ») n'est pas un fichier écrit : nommé à part.
  const gitlink = (c) => c.a_mode === '160000' || c.b_mode === '160000' || /^[-+]Subproject commit /m.test(c.diff || '');
  return {
    // Un renommage compte pour deux chemins (ancien et nouveau) : les deux croisent une autre MR.
    paths: [...new Set(changes.flatMap((x) => [x.new_path, x.old_path]).filter(Boolean))],
    gitlinks: [...new Set(changes.filter(gitlink).flatMap((x) => [x.new_path, x.old_path]).filter(Boolean))],
    files: changes.length, additions, deletions,
    manifests: manifeste ? changes.filter((c) => manifeste(c.new_path || c.old_path)).map((c) => ({ path: c.new_path || c.old_path, diff: c.diff || '' })) : [],
  };
}

async function listMrChangedPaths(cfg, project, iid) {
  return (await listMrChanges(cfg, project, iid)).paths;
}

/* LES COMMITS D'UNE MERGE REQUEST (`cible..source`), du plus ancien au plus récent — GitLab les rend
   du plus récent au plus ancien, 100 par page. Pour les MR empilées : on s'arrête dès que la liste
   dépasse ce que l'appelant stockera (501 suffit à dire « trop »), jamais plus de six pages. */
async function listMrCommits(cfg, project, iid, { max = 500 } = {}) {
  const enc = encodeProject(project);
  const out = [];
  for (let page = 1; page <= 6; page += 1) {
    const items = await gitlabFetch(cfg, `/projects/${enc}/merge_requests/${iid}/commits?per_page=100&page=${page}`);
    if (!Array.isArray(items) || !items.length) break;
    out.push(...items.map((c) => c.id).filter(Boolean));
    if (items.length < 100 || out.length > max) break;
  }
  return { shas: out.reverse(), truncated: false };
}

/* TOUTES LES MERGE REQUESTS — ou celles touchées depuis une date (`updatedAfter`, pour le
   rattrapage d'une période). La liste est triée par `updated_at` décroissant : avec une
   borne, la pagination S'ARRÊTE à la première page dont le dernier élément est plus ancien,
   plutôt que de relire dix mille MR pour n'en garder que soixante. */
async function listAllMRs(cfg, project, { updatedAfter = null } = {}) {
  const enc = encodeProject(project);
  const borne = updatedAfter ? `&updated_after=${encodeURIComponent(updatedAfter)}` : '';
  const base = `/projects/${enc}/merge_requests?state=all&order_by=updated_at&sort=desc${borne}`;
  const out = [];
  for (let page = 1; page <= 50; page += 1) {
    const items = await gitlabFetch(cfg, `${base}&per_page=100&page=${page}`);
    if (!Array.isArray(items) || !items.length) break;
    out.push(...items);
    const dernier = items[items.length - 1];
    if (updatedAfter && dernier && dernier.updated_at && dernier.updated_at < updatedAfter) break;
    if (items.length < 100) break;
  }
  return out
    .filter((m) => !updatedAfter || !m.updated_at || m.updated_at >= updatedAfter)
    .map((m) => ({
      iid: m.iid, state: m.state, source_branch: m.source_branch, target_branch: m.target_branch,
      merged_at: m.merged_at, web_url: m.web_url, title: m.title,
      /* L'AUTEUR AUSSI : c'est ce qui manque en tête d'un rapport de review sur une MR fermée,
         que la liste des MR OUVERTES ne ramènera jamais. */
      author: (m.author && (m.author.name || m.author.username)) || '',
      created_at: m.created_at || null,
      // De quoi CLASSER une MR dans une fenêtre de dates : mergée, fermée sans merge, arrivée, active.
      updated_at: m.updated_at || null,
      closed_at: m.closed_at || null,
      sha: m.sha || null,
    }));
}

/* CE QUE LE JETON PEUT, ET JUSQU'À QUAND (P8, action 3) : `GET /personal_access_tokens/self` (GitLab ≥ 15.5). Un 404
   (GitLab plus ancien) ou un jeton d'un autre type rend `inconnu`, jamais une erreur : on signale, on ne refuse pas. */
/* LA SONDE DE JOIGNABILITÉ (`core/joignable.js`) : un appel court, sans jeton ni réessai. Toute réponse HTTP vaut
   « joignable » ; seule une erreur réseau remonte. */
async function sonde(cfg) { await request(`${apiBase(cfg)}/version`, { method: 'GET', timeoutMs: 4000 }); }

async function infoJeton(cfg) {
  if (!cfg.access_token) return null;
  const res = await request(`${apiBase(cfg)}/personal_access_tokens/self`, { headers: { 'PRIVATE-TOKEN': cfg.access_token } });
  if (res.status === 401) return { valide: false };
  if (res.status < 200 || res.status >= 300) return { valide: true, inconnu: true };
  let d = {};
  try { d = JSON.parse(res.body); } catch { return { valide: true, inconnu: true }; }
  return { valide: true, scopes: Array.isArray(d.scopes) ? d.scopes : null, expire_le: d.expires_at || null, nom: d.name || null };
}

module.exports = { sonde, apiBase, infoJeton, approveMergeRequest, unapproveMergeRequest, approvalState, mrThumbs, addMrThumb, removeMrThumb, normaliserPouces, resolveDiscussion, pipelineStatus, pipelineDetail, jobLog, relancerJob, annulerJob, lancerJob, relancerEchecs, annulerPipeline, lancerPipeline, listerWorkflows, listOpenMRs, postMrNote, encodeProject, normalizeProject, listAccessibleProjects, listBranches, latestCommit, commitsBetween, commitsSince, getRef, createMergeRequest, markMergeRequestReady, retargetMergeRequest, mergeMergeRequest, getMergeRequest, divergence, postMrDiscussion, listMrDiscussions, replyToDiscussion, updateNote, currentUser,
  listBranchesFull, listTags, listProtectedBranches, listProtectedTags, listMrChangedPaths, listMrChanges, listMrCommits,
  createBranch, deleteBranch, createTag, deleteTag, listAllMRs, mrHeadRef, mergeRequestsOfCommit, refPipeline, refPipelineEchecs, pushEvents };
