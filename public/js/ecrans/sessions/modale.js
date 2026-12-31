'use strict';
/* La modale de session : ouvrir, vérificateur, deux cases liées, seuil, sessions reprenables. */
// @expose convDefauts, lireVerificateurs, majVerificateursSession, openTaskForMr, openTaskModal
/* ---- Modale ---- */
let editingTaskId = null;
let launchAfterCreate = false;
/* La session à créer réécrira l'historique de sa branche (mise à jour d'une merge request en
   conflit) : « Pousser » devra forcer. Posé par l'ouverture qui le sait, lu à la création. */
let forcePushCreation = false;

/* La case « partager » du formulaire de session : montrée seulement en mode partagé, et jamais
   remplie d'office. `partageActif()` lit `/api/whoami` une fois pour toute la page. */
async function majCasePartageSession() {
  const ligne = $('#taskShareRow');
  if (!ligne) return;
  ligne.hidden = !await partageActif();
  majCaseDiscussion();
}
/* « En discuter avec l'équipe » : à la CRÉATION d'une session sur dépôt (codage, exploration), quand une équipe existe.
   Une session existante ouvre sa discussion depuis sa carte. */
function majCaseDiscussion() {
  const ligne = $('#taskDiscussionRow');
  if (!ligne) return;
  const partage = !!(partageEtMoi && partageEtMoi.partage);
  ligne.hidden = !partage || !!editingTaskId || !['code', 'explore'].includes(taskKind);
  if (ligne.hidden) ligne.querySelector('input').checked = false;
  majBoutonDiscussion();
}
/* LA CASE COCHÉE CHANGE LE BOUTON : la session est créée et sa discussion ouverte, RIEN n'est lancé — « Créer et
   lancer » promettait le contraire. « Créer sans lancer » disparaît : c'est déjà ce qui se passe. Une date de
   programmation garde la main sur le bouton (`majBoutonProgrammation`), qui rappelle ceci quand elle s'efface. */
/* … ET LA CASE DE PARTAGE : une discussion suppose une session partagée, le serveur la partage de toute façon. La
   case « Partager avec l'équipe » le dit — cochée, et grisée tant que la discussion l'est : décocher le partage en
   gardant la discussion n'aurait aucun sens. Décocher la discussion lui rend l'état qu'elle AVAIT, pas « décochée » :
   qui avait choisi de partager garde son choix. Un `reset` du formulaire oublie tout (chaque ouverture en fait un). */
/* Pourquoi la case est verrouillée se lit au même endroit que le reste : dans la bulle ⓘ de la ligne, pas dans une
   infobulle native que seule cette case aurait. */
function poserBullePartage(cle) {
  const bulle = $('#taskShareRow .hint');
  if (!bulle) return;
  bulle.dataset.i18nTip = cle;
  bulle.dataset.tip = tr(cle);
  bulle.setAttribute('aria-label', tr(cle));
}
function majPartageDiscussion() {
  const ligne = $('#taskDiscussionRow');
  const part = $('#taskShareRow') && $('#taskShareRow').querySelector('input');
  if (!ligne || !part) return;
  const coche = !ligne.hidden && !editingTaskId && ligne.querySelector('input').checked;
  if (coche) {
    if (part.dataset.avantDiscussion == null) part.dataset.avantDiscussion = part.checked ? '1' : '0';
    part.checked = true; part.disabled = true;
    poserBullePartage('task.fil.partage-force');
  } else if (part.dataset.avantDiscussion != null) {
    part.checked = part.dataset.avantDiscussion === '1'; part.disabled = false;
    delete part.dataset.avantDiscussion;
    poserBullePartage('session.share-title');
  }
}
$('#taskForm') && $('#taskForm').addEventListener('reset', () => {
  const part = $('#taskShareRow') && $('#taskShareRow').querySelector('input');
  if (!part) return;
  part.disabled = false; delete part.dataset.avantDiscussion;
  poserBullePartage('session.share-title');
});
function majBoutonDiscussion() {
  majPartageDiscussion();
  const btn = $('#taskSubmit');
  const seul = $('#taskSubmitOnly');
  const ligne = $('#taskDiscussionRow');
  if (!btn || !seul || !ligne || btn.dataset.avant) return;
  const coche = !ligne.hidden && !editingTaskId && ligne.querySelector('input').checked;
  if (coche) {
    if (!btn.dataset.avantDiscussion) { btn.dataset.avantDiscussion = btn.innerHTML; btn.dataset.seulAvantDiscussion = seul.hidden ? '1' : '0'; }
    btn.innerHTML = `${svgIco('users')}${tr('task.btn.create-discuss')}`;
    seul.hidden = true;
  } else if (btn.dataset.avantDiscussion) {
    btn.innerHTML = btn.dataset.avantDiscussion;
    seul.hidden = btn.dataset.seulAvantDiscussion === '1';
    delete btn.dataset.avantDiscussion; delete btn.dataset.seulAvantDiscussion;
  }
}
$('#taskDiscussionRow') && $('#taskDiscussionRow').querySelector('input').addEventListener('change', majBoutonDiscussion);

function applyKindToModal(kind) {
  const isLocal = kind === 'local';
  /* UNE QUESTION LIBRE N'A AUCUNE CIBLE : ni projet, ni dossier, ni ticket, ni vérificateur.
     Tout ce qui suppose du code disparaît — laisser un sélecteur de dépôt sur un écran qui
     ne s'en sert pas ferait croire que la réponse portera dessus. */
  const isAsk = kind === 'ask';
  $('#codeOnlyFields').hidden = kind !== 'code';
  /* « puis converger » : sessions de CODAGE, à la création — et à l'édition, où `openTaskEdit` la remontre (lancée,
     la session convergera à son prochain lancement complet). */
  const cv = $('#taskConvergeRow'); if (cv) cv.hidden = kind !== 'code' || !!editingTaskId;
  /* La review d'une MR n'a de sens que pour une session de CODAGE. Contrairement à la
     convergence, elle reste offerte à l'édition : la merge request n'est souvent pas encore
     créée quand on rouvre la session pour corriger son prompt. */
  const ra = $('#taskReviewAfterRow'); if (ra) ra.hidden = kind !== 'code';
  /* « Prévenir Jira » n'a de sens qu'en codage (il faut une merge request) et que si Jira est
     connecté : proposer d'écrire dans un Jira absent serait une case qui ne fait rien. */
  const nj = $('#taskNotifyJiraRow'); if (nj) nj.hidden = kind !== 'code' || !jiraConfigured;
  majLibelleConverge();
  // Le message de commit ne veut rien dire hors codage : l'exploration ne commit pas.
  const cm = $('#taskCommitRow'); if (cm) cm.hidden = kind !== 'code';
  // Lancer plus tard : les trois saveurs qui travaillent dans des fichiers. Pas la question libre.
  const sr = $('#taskScheduleRow'); if (sr) sr.hidden = isAsk;
  majVisibiliteRepetition();   // Répéter : codage et exploration, à la création
  /* L'accordéon « Avancé » ne s'affiche que s'il lui reste quelque chose : une question libre
     n'a ni session d'agent ni message de commit. */
  const av = $('#taskAdvanced'); if (av) { av.hidden = isAsk; av.open = false; }   // replié à chaque ouverture
  // La case « l'IA peut poser une question » vit hors de l'accordéon, pour les quatre saveurs : une question
  // libre aussi peut manquer d'une précision avant de répondre.
  const aq = $('#taskAskQuestionsRow'); if (aq) aq.hidden = false;
  // « Planifier d'abord » : les deux saveurs qui codent — sur dépôt, et hors dépôt (câblée dans son propre envoi).
  const pf = $('#taskPlanFirstRow'); if (pf) pf.hidden = kind !== 'code' && !isLocal;
  // « Critères d'abord » : le codage sur dépôt seulement (la lecture finale lit les diffs et les vérifications de ses MR).
  const cf = $('#taskCriteriaFirstRow'); if (cf) cf.hidden = kind !== 'code';
  majCaseCommune();
  // Le binaire : les trois saveurs à cible — une question libre part toujours sur le défaut.
  const cr = $('#taskCliRow'); if (cr && isAsk) cr.hidden = true;
  // Codage hors dépôt : dossiers locaux à la place des projets, Jira & avertissement.
  $('#taskReposWrap').hidden = isLocal || isAsk;
  majGitLocal(kind);   // en dernier : hors dépôt, c'est lui qui décide quelles cases de « une fois le code écrit » restent
  /* Projets liés en lecture seule : CODAGE seulement. Une exploration voit déjà tous ses
     dépôts côte à côte (§ runExploration) et n'a rien à distinguer lecture/écriture. */
  const ctxRow = $('#taskContextRepos'); if (ctxRow) ctxRow.hidden = kind !== 'code';
  $('#taskLocalWrap').hidden = !isLocal;
  $('#taskLocalWarn').hidden = !isLocal;
  if (isLocal) { setupTaskJira(''); renderLocalRootPicker(); renderLocalDirRows(); }   // le contexte d'un ticket vaut aussi hors dépôt
  if (isAsk) $('#taskJiraRow').hidden = true;
  /* La case « l'IA peut me poser des questions » et l'identifiant de session supposent une
     cible sur laquelle l'agent hésite ou travaille : sans dépôt ni dossier, elles n'ont rien
     à quoi se rattacher. */
  const gRow = $('#taskAgentFields'); if (gRow) gRow.hidden = isAsk;
  /* « Partager avec l'équipe » vaut pour LES TROIS SAVEURS — une question libre se partage
     comme une session de codage —, mais seulement quand il y a une équipe. */
  majCasePartageSession();
  /* La ligne Agent : seulement quand un agent porte la session, jamais hors dépôt ni en question libre — un profil
     parle de dépôts, et il n'y en a pas. La connaissance jointe suit (masquée pour un run d'agent). */
  majLigneAgentSession();
  const skRow = $('#taskSkillsRow'); if (skRow) skRow.hidden = isAsk;
  const ta = $('#taskForm').prompt;
  ta.placeholder = isAsk ? tr('ask.prompt-ph')
    : (isLocal ? tr('local.prompt-ph') : (kind === 'code' ? tr('task.ph.prompt-code') : tr('task.ph.prompt-explore')));
  $('#targetsLabel').textContent = kind === 'code' ? tr('task.targets.code') : tr('task.targets.explore');
}

/* LE VÉRIFICATEUR D'UNE SESSION. Il ne se propose que s'il COUVRE TOUS LES DÉPÔTS choisis :
   un vérificateur qui n'en couvre que la moitié rendrait un vert qui ne dit rien de l'autre,
   et le proposer serait promettre un verdict qu'on ne peut pas tenir. La liste se refait donc
   à chaque changement de projets. */
const lireVerificateurs = () => api('/verifiers').then((d) => (Array.isArray(d) ? d : (d.verifiers || []))).catch(() => []);
/* `verifs` : la liste (ou sa promesse) déjà demandée par l'appelant — une ouverture ne la lit qu'une fois. */
async function majVerificateursSession(choisi = null, { autoPick = true, chaine = [], chaineSkill = null, chaineScenario = null, chaineVerrouille = false, verifs = null } = {}) {
  const sel = $('#taskVerifier');
  if (!sel) return;
  // À l'ouverture (pas sur un changement de projets) : la chaîne de la session, ou aucune.
  const liste = await (verifs || lireVerificateurs());
  if (choisi !== null) await initChaineVerif(chaine, chaineSkill, chaineScenario, { verrouille: chaineVerrouille, verifs: liste });
  const garde = choisi === null ? sel.value : String(choisi || '');
  const repos = readTargetRows().map((t) => t.repo_id).filter(Boolean);
  const couvrants = liste.filter((v) => repos.every((id) => (v.repos || []).some((r) => r.repo_id === id)));
  sel.innerHTML = `<option value="">${esc(tr('task.verifier.none'))}</option>`
    + couvrants.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join('');
  /* UNE LISTE VIDE DOIT DIRE POURQUOI. « Aucun vérificateur ne couvre ces dépôts » laissait
     deviner lequel manquait : on dit, pour chaque vérificateur qui couvre au moins un des
     dépôts choisis, ce qu'il couvre et ce qui lui manque — et on donne la porte pour le
     compléter. Sans cela, le seul chemin était d'aller lire les vérificateurs un par un. */
  const note = $('#taskVerifierMissing');
  if (note) {
    const nomDe = (id) => (repoOptions.find((r) => r.id === id) || {}).project || `#${id}`;
    const partiels = repos.length && !couvrants.length
      ? liste.map((v) => {
        const couverts = repos.filter((id) => (v.repos || []).some((r) => r.repo_id === id));
        return { v, couverts, manquants: repos.filter((id) => !couverts.includes(id)) };
      }).filter((x) => x.couverts.length)
      : [];
    note.hidden = !(repos.length && !couvrants.length);
    note.innerHTML = !note.hidden
      ? `${partiels.length
        ? partiels.map((x) => esc(tr('task.verifier.partial', {
          name: x.v.name, covers: x.couverts.map(nomDe).join(', '), missing: x.manquants.map(nomDe).join(', '),
        }))).join('<br>')
        : esc(tr('task.verifier.none-at-all'))}
        <button type="button" class="lien-reglage" data-go-verifiers>${esc(tr('task.verifier.go-settings'))}</button>`
      : '';
  }
  if (!couvrants.length && repos.length) {
    sel.innerHTML = `<option value="">${esc(tr('task.verifier.none-covering'))}</option>`;
  }
  sel.value = couvrants.some((v) => String(v.id) === garde) ? garde : '';
  /* UN SEUL VÉRIFICATEUR COUVRE TOUS LES DÉPÔTS : il se choisit tout seul. Sans ça, on lit le
     rapport, on clique « Faire corriger », on lance — et la session finit « poussée » sans
     verdict, parce qu'un sélecteur vide ne se remarque pas. Un clic suffit à le retirer.
     Seulement à l'INITIALISATION (`choisi` non nul) d'une NOUVELLE session (`autoPick`) : sur
     un simple changement de projets (`null`), re-choisir écraserait un retrait délibéré à
     chaque ligne ajoutée — et en ÉDITION, « aucun » peut être le choix enregistré, pas un
     oubli : le réappliquer masquerait ce choix à chaque réouverture. */
  if (!sel.value && choisi !== null && autoPick && couvrants.length === 1) sel.value = String(couvrants[0].id);
  majLienVerifPush();
  majChaineVerif();
}

/* La porte : Réglages → Vérificateurs, la modale refermée — on y va pour compléter une
   couverture, pas pour lire. Ce qui a été saisi reste dans le formulaire, qui n'est pas remis
   à zéro : on rouvre, on retrouve son prompt. */
document.addEventListener('click', (e) => {
  if (!(e.target.closest && e.target.closest('[data-go-verifiers]'))) return;
  closeTaskModal();
  navTab('admin');
  showAdminSub('verifiers');
});

/* LES DEUX CASES SONT LIÉES, dans les deux sens. Un vérificateur ne peut pas travailler sur du
   code qui n'est pas poussé : le choisir coche l'auto-push, et retirer l'auto-push retire le
   vérificateur. Le faire dans un seul sens laisserait une combinaison qui ne peut pas
   s'exécuter — et on ne le découvrirait qu'à la fin de la session. */
function majLienVerifPush() {
  const f = $('#taskForm');
  const sel = $('#taskVerifier');
  if (!f || !sel || !f.auto_push) return;
  const actif = !!sel.value;
  if (actif && !f.auto_push.checked) f.auto_push.checked = true;
  const note = $('#taskVerifierNote');
  if (note) note.hidden = !actif;
}
$('#taskVerifier') && $('#taskVerifier').addEventListener('change', majLienVerifPush);
/* Changer les projets change la liste : un vérificateur qui couvrait les deux premiers dépôts
   ne couvre pas forcément le troisième, et le laisser sélectionné promettrait un verdict
   qu'on ne peut pas tenir. */
$('#targetRows') && $('#targetRows').addEventListener('change', () => { majVerificateursSession(); majSkillsSession(); });
document.addEventListener('change', (e) => {
  if (!e.target.closest || !e.target.matches('#taskForm [name="auto_push"]')) return;
  const sel = $('#taskVerifier');
  if (!sel) return;
  if (!e.target.checked && sel.value) { sel.value = ''; toast(tr('task.verifier.dropped')); }
  majLienVerifPush();
});

/* LE SEUIL ET LE PLAFOND DE LA CONVERGENCE, tels que les Réglages les fixent. La case
   « puis converger » les ANNONCE dans son libellé : promettre « jusqu'à 8/10 » quand le
   réglage dit 7 serait pire que de ne rien dire. Lus une fois, rafraîchis à chaque
   `loadConfig` — donc dès qu'on les change dans Réglages → Merge Request. */
let convDefauts = null;
async function defautsConvergence() {
  if (convDefauts) return convDefauts;
  try {
    const c = await api('/config');
    convDefauts = { seuil: c.converge_threshold || '8', passes: c.converge_max_passes || '3' };
  } catch { convDefauts = { seuil: '8', passes: '3' }; }
  return convDefauts;
}
/* A/Réglages 1 — les quatre cases de session partent des défauts réglés dans Réglages →
   Général. Lus une fois par page, comme le seuil de convergence : c'est un réglage, il ne
   change pas entre deux ouvertures de la modale. */
let taskDefauts = null;
async function defautsSession() {
  if (taskDefauts) return taskDefauts;
  try {
    const c = await api('/config');
    /* `String(...)` — ET C'EST TOUT LE BUG. Ces cinq colonnes sont déclarées INTEGER (les
       autres réglages oui/non sont en TEXT) : SQLite rend donc 1 et non '1', et la
       comparaison stricte était toujours fausse. La case partait bien en base et revenait
       décochée — « ça ne s'enregistre pas » vu de l'écran, alors que la valeur était là. */
    const vrai = (v) => String(v) === '1';
    taskDefauts = {
      auto_push: vrai(c.task_default_auto_push),
      ask_questions: vrai(c.task_default_ask_questions),
      notify_jira: vrai(c.task_default_notify_jira),
      converge_after: vrai(c.task_default_converge),
      plan_first: vrai(c.task_default_plan_first),
    };
  } catch { taskDefauts = { auto_push: false, ask_questions: true, notify_jira: false, converge_after: false, plan_first: false }; }
  return taskDefauts;
}
/* Posés APRÈS `f.reset()` et seulement sur une session NEUVE : rouvrir une session existante
   doit montrer ce qu'elle porte, pas ce qu'on aime cocher d'habitude. */
async function appliquerDefautsSession(f) {
  const d = await defautsSession();
  /* Hors dépôt, le git se décide à chaque session : un push coché par défaut, sans branche, en
     exigerait une avant de pouvoir créer la moindre session. */
  const git = taskKind === 'local' ? ['auto_push', 'converge_after'] : [];
  // « Planifier d'abord » ne vaut que pour le codage (sur dépôt ou hors dépôt) : l'exploration ne le montre pas.
  const exclus = taskKind === 'code' || taskKind === 'local' ? git : [...git, 'plan_first'];
  for (const [k, v] of Object.entries(d)) { if (f[k] && v && !exclus.includes(k)) f[k].checked = true; }
  majLienVerifPush();
}
/* HORS DÉPÔT, LE GIT EST FACULTATIF ET COMMENCE PAR UN NOM DE BRANCHE. Sans lui, le formulaire reste ce
   qu'il était (l'agent écrit en place, rien n'est commité) : ni cases, ni message de commit. Avec lui,
   on retrouve les décisions d'une session de codage — message, push, MR, convergence — en gardant leurs
   implications visibles : converger passe par la MR, la MR par le push. Les cases impliquées se
   cochent et se figent plutôt que de laisser croire qu'on peut converger sans pousser. */
/* …mais les cases se voient AVANT la branche : « commit et push automatiques » ne se cherche pas
   derrière un champ marqué « optionnel ». En cocher une sans branche en propose une, tirée du
   libellé comme sur dépôt ; sans libellé, le curseur va au champ, à écrire. */
function proposerBrancheLocale(f) {
  if (!f.branch || f.branch.value.trim()) return;
  const slug = slugBranche((f.label && f.label.value.trim()) || '');
  if (slug) f.branch.value = `ai/${slug}`;
  else f.branch.focus();
}
function majGitLocal(kind) {
  const f = $('#taskForm');
  const local = kind === 'local';
  const rangee = $('#taskLocalBranchRow'); if (rangee) rangee.hidden = !local;
  const mr = $('#taskCreateMrRow'); const checks = $('#taskCodeChecks');
  if (!local) {
    if (mr) mr.hidden = true;
    if (checks) { checks.hidden = false; checks.classList.remove('task-checks-local'); }
    for (const n of ['auto_push', 'create_mr']) if (f[n]) f[n].disabled = false;
    return;
  }
  const avec = !!(f.branch && f.branch.value.trim());
  /* Vérificateur unique, Jira, review supposent un dépôt enregistré : masqués. La CHAÎNE DE VALIDATION reste, dès
     qu'il y a une branche — elle vérifie la branche poussée, sur le dépôt reconnu de chaque dossier. */
  checks.hidden = !avec;
  checks.classList.add('task-checks-local');
  $('#codeOnlyFields').hidden = false;
  mr.hidden = false;
  $('#taskConvergeRow').hidden = false;
  $('#taskCommitRow').hidden = !avec;
  if (f.converge_after.checked) f.create_mr.checked = true;
  f.create_mr.disabled = f.converge_after.checked;
  const chaine = avec && chaineVerifValeur().length > 0;   // la chaîne vérifie du code poussé
  if (f.create_mr.checked || chaine) f.auto_push.checked = true;
  f.auto_push.disabled = f.create_mr.checked || chaine;
}
for (const sel of ['#taskLocalBranch', '[name=auto_push]', '[name=create_mr]', '[name=converge_after]']) {
  const el = $(`#taskForm ${sel}`);
  if (el) el.addEventListener(sel === '#taskLocalBranch' ? 'input' : 'change', () => {
    if (taskKind === 'local' && el.checked) proposerBrancheLocale($('#taskForm'));
    majGitLocal(taskKind);
  });
}

async function majLibelleConverge() {
  const l = $('#taskConvergeLbl');
  if (!l) return;
  const d = await defautsConvergence();
  l.textContent = tr('task.lbl.converge-after', { seuil: d.seuil, passes: d.passes });
}

/* A/Dev IA 2 — « LES MÊMES PROJETS QUE LA DERNIÈRE FOIS ». Avec quarante dépôts, la ligne
   proposée d'office était le premier de la liste : faux trente-neuf fois sur quarante. Trois
   sessions sur quatre dépôts font douze sélections par jour, toujours les mêmes. On retient
   donc le dernier jeu PAR SAVEUR (coder et explorer n'ont pas les mêmes habitudes), retenu à
   la CRÉATION et pas à la saisie : un formulaire abandonné ne fait pas une habitude.
   Les branches ne sont pas reprises — elles, elles changent à chaque fois. */
const PROJETS_MEMO = 'aidevtools_task_projets';
const projetsMemo = () => { try { return JSON.parse(localStorage.getItem(PROJETS_MEMO) || '{}'); } catch { return {}; } };
function memoriserProjets(kind, cibles) {
  const ids = [...new Set((cibles || []).map((t) => Number(t.repo_id)).filter(Boolean))];
  if (!ids.length) return;
  try { localStorage.setItem(PROJETS_MEMO, JSON.stringify({ ...projetsMemo(), [kind]: ids })); } catch { /* ignore */ }
}
/* Un dépôt retiré depuis (désactivé, supprimé) est écarté en silence : proposer une ligne
   qui ne peut pas être choisie serait pire que ne rien proposer. */
function lignesProposees(kind) {
  const ids = (projetsMemo()[kind] || []).filter((id) => repoOptions.some((r) => r.id === Number(id)));
  return ids.length ? ids.map((id) => ({ repo_id: Number(id) })) : [{}];
}

/* LES SESSIONS D'AGENT REPRENABLES, proposées. Le champ attendait un identifiant qu'on allait
   chercher dans un terminal ; l'outil les connaît toutes. Chargées UNE fois par page et
   seulement quand le bloc « Avancé » sert — c'est une liste de confort, pas un écran. */
let sessionsAgent = null;
async function remplirSessionsAgent() {
  const box = $('#taskSessionPick');
  if (!box) return;
  if (!sessionsAgent) {
    try { sessionsAgent = await api('/agent-sessions'); } catch { sessionsAgent = []; }
  }
  box.hidden = !sessionsAgent.length;
  if (!sessionsAgent.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<span class="muted">${esc(tr('task.session-pick.intro'))}</span> `
    + sessionsAgent.slice(0, 6).map((x) => `<button type="button" class="btn btn-sm" data-sesskey="${esc(x.key)}"
        title="${esc(tr('task.session-pick.title', { where: x.where || '', when: x.when ? depuis(x.when) : '' }))}">${esc(String(x.label || x.key).slice(0, 40))}</button>`).join('');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-sesskey]');
  if (!b) return;
  const champ = $('#taskSessionId');
  if (champ) { champ.value = b.dataset.sesskey; champ.focus(); }
});

/* LA FENÊTRE N'APPARAÎT QU'UNE FOIS REMPLIE : chaque requête attendue avant se voit. Elles partent donc ENSEMBLE —
   en file, avec deux onglets ouverts, chacune reprenait son tour derrière les appels lents (six connexions par
   adresse, tous onglets confondus). `depotsCharges` : l'écran appelant vient de lire les dépôts, on ne les relit
   pas ; `lignes` : les dépôts à poser à la place de ceux proposés ; `verifs` : la liste déjà demandée. */
async function openTaskModal(kind = taskKind, { depotsCharges = false, lignes = null, verifs = null } = {}) {
  editingTaskId = null; launchAfterCreate = false; cleJiraDeLaSession = null; forcePushCreation = false;
  oublierRejeu();
  /* A18 — un essai n'est valable que pour LA session qu'on ouvre : sans cet oubli, la suivante
     repartirait avec un profil que personne n'a redemandé (le piège des skills cochés, §5.6). */
  essaiAgent = null;
  oublierAgentSession();   // une session neuve est ordinaire : un agent se pose APRÈS, par qui l'a lancé
  const bandeauEssai = $('#taskAgentEssai');
  if (bandeauEssai) bandeauEssai.hidden = true;
  const f = $('#taskForm');
  f.reset(); resetTaskFiles(); oublierJetonsDepots();
  taskKind = kind;
  const verifsLus = kind === 'ask' ? null : (verifs || lireVerificateurs());
  const defauts = defautsSession();   // gardés en mémoire : relus plus bas sans attendre
  if (kind !== 'local' && kind !== 'ask' && !(depotsCharges && repoOptions.length)) await loadRepoOptions();
  if (kind === 'local') { localPicks = ['']; await loadLocalRoots(); }
  applyKindToModal(kind);
  if (kind !== 'local' && kind !== 'ask') { renderTargetRows(lignes || lignesProposees(kind)); setupTaskJira(''); }
  if (kind === 'code') renderCtxRepoRows([]);
  if (kind !== 'ask') await majVerificateursSession('', { verifs: verifsLus });
  await defauts;
  await appliquerDefautsSession(f);
  remplirSessionsAgent();
  $('#taskModalTitle').textContent = KIND_LABEL[kind].title;
  $('#taskExistingImgs').textContent = '';
  boutonsCreation();
  showTaskModal();
  f.prompt.focus();
}

/* LA SOURCE, DANS LA FENÊTRE : codage sur un dépôt de la forge ou dans un dossier de ce poste. Montrée à la création
   d'une session de codage seulement — une édition garde sa source, l'exploration et la question n'en ont pas. */
function majSourceModale(kind) {
  const box = $('#taskSourceSwitch');
  if (!box) return;
  box.hidden = !!editingTaskId || !['code', 'local'].includes(kind) || repetitionActive();
  $$('[data-task-source-modale]', box).forEach((b) => {
    const actif = b.dataset.taskSourceModale === kind;
    b.classList.toggle('active', actif);
    b.setAttribute('aria-pressed', actif ? 'true' : 'false');
  });
}
// Changer de source rouvre la fenêtre dans l'autre saveur, avec le titre et la demande déjà écrits.
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-task-source-modale]');
  if (!b || b.classList.contains('active')) return;
  const f = $('#taskForm');
  const garde = { label: f.label.value, prompt: f.prompt.value };
  try {
    await openTaskModal(b.dataset.taskSourceModale);
  } catch (err) { toast(explainError(err.message), true); return; }
  f.label.value = garde.label;
  f.prompt.value = garde.prompt;
  f.prompt.dispatchEvent(new Event('input', { bubbles: true }));
});

// Depuis une MR : session de codage sur la branche de la MR, créée ET lancée.
/* Affiche la modale de session. Passe obligé de TOUS les points d'entrée (nouvelle session,
   depuis une MR, depuis un ticket, édition) : la mention sous le champ « identifiant de session »
   ne vaut que pour l'ouverture qui l'a posée, et cinq appelants qui pensent à l'effacer, c'est
   un sixième qui oubliera. */
function showTaskModal() {
  // Ce que le disque offre dépend des dépôts choisis : on le relit à chaque ouverture.
  majSkillsSession();
  rendreComboAgentSession();
  // Le binaire : le choix relu d'une session éditée ou dupliquée, sinon le défaut.
  majChoixCli(cliPreselection); cliPreselection = '';
  const hint = $('#taskSessionHint');
  if (hint && !hint.dataset.keep) { hint.textContent = ''; hint.hidden = true; }
  if (hint) delete hint.dataset.keep;
  majVisibiliteRepetition();   // l'édition d'une session ordinaire n'a pas de « Répéter »
  majBoutonChaine();           // « Enregistrer et démarrer la chaîne » : l'édition qui le permet, aucune autre ouverture
  majChampChantier();          // le champ « Chantier » : la préselection de l'appelant, ou vide
  majChampConnaissance();      // la connaissance jointe : vide ; une édition la repose après
  majSourceModale(taskKind);   // la bascule dépôts / dossiers locaux : à la création d'une session de codage seulement
  $('#taskModal').hidden = false;
  majCroisementsSession();   // ce que les dépôts cochés portent comme MR ouvertes
}

async function openTaskForMr(m, opts = {}) {
  const f = $('#taskForm');
  f.reset(); resetTaskFiles();
  editingTaskId = null; taskKind = 'code'; forcePushCreation = !!opts.forcePush;
  await loadRepoOptions();
  applyKindToModal('code');
  // branche de travail = la branche de la MR ; départ = sa branche cible
  renderTargetRows([{ repo_id: m.repo_id, branch: m.source_branch, base_branch: m.target_branch }]);
  renderCtxRepoRows([]);
  setupTaskJira(m.source_branch);
  if (opts.prompt) f.prompt.value = opts.prompt;
  if (opts.commitMessage && f.commit_message) f.commit_message.value = opts.commitMessage;
  if (opts.label && f.label) f.label.value = String(opts.label).slice(0, 120);
  /* Reprendre la session de codage d'origine évite à l'IA de redécouvrir un code qu'elle vient
     d'écrire. Le champ est PRÉ-REMPLI, pas verrouillé : le lien est déduit de (dépôt, branche),
     ce qui n'est pas une preuve — la branche a pu être reprise à la main. On voit donc ce qui
     sera repris, et il suffit de vider le champ pour repartir d'une session neuve. */
  if (f.session_id) f.session_id.value = opts.sessionId || '';
  const hint = $('#taskSessionHint');
  if (hint && opts.sessionId) { hint.textContent = tr('task.session-id.from-mr'); hint.hidden = false; hint.dataset.keep = '1'; }
  /* §0 — LES DEUX ENTRÉES LES PLUS FRÉQUENTES DE LA MODALE ne rafraîchissaient jamais
     « Vérifier après » : le sélecteur restait vide, ou gardait la liste de l'ouverture
     précédente — celle d'autres dépôts. On le remplit ici, comme le fait une ouverture neuve. */
  await majVerificateursSession('');
  /* A20 — LES DÉFAUTS DE SESSION S'APPLIQUENT AUSSI ICI. Les cases réglées une fois pour toutes
     (pousser, poser des questions, prévenir Jira, reviewer après) n'étaient posées que par
     « Nouvelle session » et « depuis une note » : depuis une merge request ou un ticket — les
     deux entrées les plus fréquentes — on repartait de zéro et on recochait à la main. */
  await appliquerDefautsSession(f);
  /* « Je relis avant de pousser » : l'ouverture qui le demande décoche le push automatique, quels
     que soient les défauts de session — pré-rempli, pas verrouillé. */
  if (opts.autoPush === false && f.auto_push) f.auto_push.checked = false;
  $('#taskModalTitle').textContent = opts.title || `Faire coder l'IA sur ${m.source_branch}`;
  $('#taskExistingImgs').textContent = opts.fromMrText || tr('task.from-mr', { branch: m.source_branch, iid: m.iid });
  boutonsCreation();
  showTaskModal();
  f.prompt.focus();
}

/* Depuis un ticket Jira : ouvre la modale de codage déjà remplie du contexte du ticket.
   Même mécanique que `openTaskForMr`, mais la source est le ticket : on récupère son
   contenu (summary + description convertie en Markdown) et on le met en tête du prompt,
   comme le fait le bouton « Récupérer » de la modale — un seul format de contexte à
   maintenir. La branche est proposée d'après la clé du ticket, jamais imposée. */
/* Le dernier dépôt choisi POUR UN PROJET JIRA. Confort pur, mémorisé dans ce navigateur : le
   perdre ne fait perdre que la proposition. Retenu à la création, pas à l'ouverture — un
   formulaire abandonné ne fait pas une habitude. */
const DEPOT_JIRA_MEMO = 'aidevtools_jira_depot';
const memoDepotJira = () => { try { return JSON.parse(localStorage.getItem(DEPOT_JIRA_MEMO) || '{}'); } catch { return {}; } };
function memoriserDepotJira(cle, repoId) {
  const projet = String(cle || '').split('-')[0].toUpperCase();
  if (!projet || !repoId) return;
  try {
    const m = memoDepotJira(); m[projet] = repoId;
    localStorage.setItem(DEPOT_JIRA_MEMO, JSON.stringify(m));
  } catch { /* stockage indisponible : on perd le confort, pas la fonction */ }
}
// La clé du ticket dont la modale de session est issue, le temps de la création.
let cleJiraDeLaSession = null;

