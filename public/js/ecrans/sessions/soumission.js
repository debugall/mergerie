'use strict';
// @expose openLocalTaskEdit
/* Dupliquer hors dépôt, éditer une question, reprendre une session, la branche suit le libellé, le `submit` de la modale. */
/* Les choix git d'une session hors dépôt, de la carte vers le formulaire — pour l'édition ET la duplication. */
async function relireGitLocal(f, t) {
  if (f.branch) f.branch.value = t.branch || '';
  if (f.commit_message) f.commit_message.value = t.commit_message || '';
  if (f.auto_push) f.auto_push.checked = !!t.auto_push;
  if (f.create_mr) f.create_mr.checked = !!t.create_mr;
  if (f.converge_after) f.converge_after.checked = !!t.converge_after;
  // La chaîne de validation de la session (ou aucune) : sans cette relecture, celle de la fenêtre précédente restait cochée.
  await initChaineVerif(t.verify_chain, t.verify_chain_skill, t.verify_chain_scenario);
  majGitLocal('local');
}
/* …et du formulaire vers le corps de la requête. Branche vide = pas de git : le serveur ignore alors le reste. */
function corpsGitLocal(f) {
  const branche = f.branch ? f.branch.value.trim() : '';
  return {
    branch: branche,
    // La chaîne de validation : seulement avec une branche, qu'elle vérifie poussée (le serveur l'exige aussi).
    verify_chain: branche ? chaineVerifValeur() : [],
    verify_chain_skill: branche ? chaineSkillValeur() : null,
    verify_chain_scenario: branche ? chaineScenarioValeur() : null,
    commit_message: f.commit_message ? f.commit_message.value : '',
    auto_push: f.auto_push ? f.auto_push.checked : false,
    create_mr: f.create_mr ? f.create_mr.checked : false,
    converge_after: f.converge_after ? f.converge_after.checked : false,
  };
}

/* DUPLIQUER une session HORS DÉPÔT. Même geste, mais son propre câblage : les dossiers sont
   stockés en chemins absolus et la modale se pilote en « répertoire + noms de projets » —
   c'est la relecture d'`openLocalTaskEdit`, sans l'identifiant. Aucune branche ici : rien à
   décaler, les dossiers sont ceux qu'on veut retraiter. */
async function dupliquerLocalTask(id, { rejeu = false } = {}) {
  const f = $('#taskForm');
  f.reset(); resetTaskFiles();
  const d = await api(`/local-tasks/${id}`);
  const t = d.task;
  editingTaskId = null; launchAfterCreate = false;
  // Un rejeu (`rejeu.js`) : chaque dossier git repart, sur une branche neuve, du commit où l'original était.
  rejeuEnCours = rejeu ? { kind: 'local', shas: new Map((t.dirs || []).filter((x) => x.start_sha).map((x) => [x.path, x.start_sha])) } : null;
  taskKind = 'local';
  await loadLocalRoots();
  const paths = (t.dirs || []).map((x) => x.path);
  const under = (root, p) => p.startsWith(`${String(root.path).replace(/\/+$/, '')}/`);
  const root = localRoots.find((r) => paths.some((p) => under(r, p))) || localRoots[0];
  localRootId = root ? String(root.id) : '';
  localPicks = paths.map((p) => p.split('/').filter(Boolean).pop() || '');
  if (!localPicks.length) localPicks = [''];
  applyKindToModal('local');
  f.prompt.value = t.prompt || '';
  if (f.label) f.label.value = t.label || '';
  if (f.ask_questions) f.ask_questions.checked = !!t.ask_questions;
  if (f.plan_first) f.plan_first.checked = !!t.plan_first;
  if (f.commune) f.commune.checked = !!t.commune;
  if (f.notify_jira) f.notify_jira.checked = !!t.notify_jira;
  if (f.review_after) f.review_after.checked = !!t.review_after;
  cliPreselection = t.cli_id || '';    // le binaire fait partie de ce qu'on copie
  if (f.session_id) f.session_id.value = '';
  await relireGitLocal(f, t);
  if (rejeu) {
    // Sans branche, le dossier coderait là où il est : le rejeu en pose une, toujours.
    if (f.branch) f.branch.value = brancheRejeu(null, t.branch || `replay-${t.id}`);
    majGitLocal('local');
    await recopierPiecesInitiales('local', d.images);
  }
  $('#taskModalTitle').textContent = tr(rejeu ? 'task.replay.title-local' : 'task.duplicate.title-local');
  if (rejeu) infoRejeu(t.dirs, taskNewImages.length);
  else infoDuplication(false, (d.images && d.images.length) || 0);
  boutonsCreation();
  showTaskModal();
  f.prompt.focus();
}

/* Session commune à TOUTES les unités d'une session (projets ou dossiers), s'il y en a une.
   Sert à pré-remplir « reprendre une session existante » en édition : tant que les unités
   s'accordent, le champ montre la vérité. Dès qu'elles divergent — une seule a tourné, par
   exemple — on préfère le vide au mensonge d'afficher l'une des deux. */
function sharedSessionKey(units) {
  const keys = (units || []).map((u) => u.session_key || '');
  return keys.length && keys.every((k) => k && k === keys[0]) ? keys[0] : '';
}

/* Édition d'une session hors dépôt. Les dossiers sont stockés en CHEMINS ABSOLUS ; la
   modale, elle, se pilote en « répertoire local + nom de projet ». On refait donc le chemin
   inverse : le répertoire est déduit du premier dossier, les projets de leur nom de base.
   Une session créée depuis cette modale a forcément tous ses dossiers sous UN répertoire
   (changer de répertoire remet la sélection à zéro), donc le cas normal est couvert ; un
   dossier venu d'ailleurs est signalé à l'enregistrement plutôt que perdu en silence. */
async function openLocalTaskEdit(id) {
  const f = $('#taskForm');
  f.reset(); resetTaskFiles();
  const d = await api(`/local-tasks/${id}`);
  const t = d.task;
  editingTaskId = id; launchAfterCreate = false;
  preselectionnerChantierDe((localTasks || []).find((x) => x.id === Number(id)));
  taskKind = 'local';
  await loadLocalRoots();
  const paths = (t.dirs || []).map((x) => x.path);
  const under = (root, p) => p.startsWith(`${String(root.path).replace(/\/+$/, '')}/`);
  const root = localRoots.find((r) => paths.some((p) => under(r, p))) || localRoots[0];
  localRootId = root ? String(root.id) : '';
  localPicks = paths.map((p) => p.split('/').filter(Boolean).pop() || '');
  if (!localPicks.length) localPicks = [''];
  applyKindToModal('local');
  f.prompt.value = t.prompt || '';
  if (f.label) f.label.value = t.label || '';
  if (f.ask_questions) f.ask_questions.checked = !!t.ask_questions;
  if (f.plan_first) f.plan_first.checked = !!t.plan_first;
  if (f.commune) f.commune.checked = !!t.commune;
  if (f.notify_jira) f.notify_jira.checked = !!t.notify_jira;
  if (f.review_after) f.review_after.checked = !!t.review_after;
  cliPreselection = t.cli_id || '';    // le binaire choisi, relu par showTaskModal
  poserDateProgrammee(f, t.scheduled_at);
  if (f.session_id) f.session_id.value = sharedSessionKey(t.dirs);
  await relireGitLocal(f, t);
  deplierAvanceSiRempli(f);
  $('#taskModalTitle').textContent = tr('local.edit-title');
  setTaskPieces('local', d.images);
  $('#taskSubmit').innerHTML = `<svg class="ico"><use href="#i-save"/></svg>${tr('ui.save')}`;
  $('#taskSubmitOnly').hidden = true;   // on modifie une session existante : rien à créer
  showTaskModal();
  majChampConnaissance(t);   // après l'ouverture, qui la remet à vide
  f.prompt.focus();
}

/* Édition d'une question : le prompt et le libellé, rien d'autre. La SESSION D'AGENT n'est
   pas touchée — corriger une formulation ne doit pas faire perdre le fil de l'échange. */
async function openQuestionEdit(id) {
  const f = $('#taskForm');
  f.reset(); resetTaskFiles();
  const d = await api(`/questions/${id}`);
  const q = d.task;
  editingTaskId = id; launchAfterCreate = false;
  taskKind = 'ask';
  applyKindToModal('ask');
  f.prompt.value = q.prompt || '';
  if (f.label) f.label.value = q.label || '';
  if (f.ask_questions) f.ask_questions.checked = !!q.ask_questions;
  preselectionnerChantierDe(q);
  $('#taskModalTitle').textContent = tr('ask.edit-title');
  $('#taskExistingImgs').textContent = '';
  setTaskPieces('ask', d.images);       // le codage libre joint des fichiers lui aussi
  $('#taskSubmit').innerHTML = `<svg class="ico"><use href="#i-save"/></svg>${tr('ui.save')}`;
  $('#taskSubmitOnly').hidden = true;   // on modifie une question existante : rien à créer
  showTaskModal();
  f.prompt.focus();
}

function closeTaskModal() {
  // Les deux drapeaux vont de pair : un « Converger » dont le POST a échoué détournerait
  // sinon le submit suivant (session non lancée, modale de convergence à la place).
  editingTaskId = null; launchAfterCreate = false;
  oublierJetonsDepots();   // les lignes posées par les jetons de CETTE demande ne concernent pas la suivante
  oublierRejeu();          // le commit de départ d'un rejeu ne vaut que pour SA fenêtre
  $('#taskModal').hidden = true;
  $('#taskSubmitOnly').hidden = true;
  $('#taskSubmit').innerHTML = `<svg class="ico"><use href="#i-save"/></svg>${tr('ui.save')}`;
  // « local » n'est qu'une saveur de la fenêtre : la liste, elle, est celle du codage.
  if (taskKind === 'local') taskKind = 'code';
  retourOngletRecurrence();
}

/* DÉJÀ QUELQU'UN SUR CE TICKET ? Dès qu'un ticket est choisi (depuis Jira, par la liste, ou tapé puis quitté), la
   fenêtre demande au serveur les sessions de codage qui le portent déjà — les miennes et celles reçues des
   collègues — et le dit sous le champ, avec une porte vers chacune. Un avertissement, jamais un refus : deux
   sessions sur un ticket, c'est parfois voulu. La réponse d'un ticket quitté entre-temps est jetée. */
let dejaSurTicketSeq = 0;
async function majDejaSurTicket(cle) {
  const box = $('#taskDeja');
  if (!box) return;
  const seq = ++dejaSurTicketSeq;
  const k = String(cle || '').trim().toUpperCase();
  box.hidden = true; box.innerHTML = '';
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(k)) return;
  let d;
  try { d = await api(`/tasks/sur-ticket?key=${encodeURIComponent(k)}${editingTaskId ? `&sauf=${editingTaskId}` : ''}`); } catch { return; }
  if (seq !== dejaSurTicketSeq || !(d.sessions || []).length) return;
  const etat = (s) => tr(`task.status.${String(s.status).replace(/_/g, '-')}`, {}) || s.status;
  box.innerHTML = `<svg class="ico ico-sm" aria-hidden="true"><use href="#i-users"/></svg><div class="task-deja-corps">
    <strong>${esc(tr('task.deja.title', { key: k, n: d.sessions.length, count: d.sessions.length }))}</strong>
    <ul>${d.sessions.map((s) => `<li data-deja="${s.id}"><span>${esc(s.mine ? tr('task.deja.mine') : tr('task.deja.by', { who: s.author }))} — ${esc(s.label)} <span class="muted">· ${esc(etat(s))}${s.mr_iid ? ` · !${s.mr_iid}` : ''}</span></span>
      <button type="button" class="btn btn-sm" data-deja-voir="${s.id}">${esc(tr(s.mine ? 'task.deja.open' : 'task.deja.open-theirs'))}</button></li>`).join('')}</ul>
    <span class="muted">${esc(tr('task.deja.hint'))}</span></div>`;
  box.hidden = false;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-deja-voir]');
  if (!b) return;
  // La session existante s'ouvre dans sa liste : c'est là que se trouvent « Répondre » et « Reprendre sur ce poste ».
  closeTaskModal();
  location.hash = `#/sessions/code/${b.dataset.dejaVoir}`;
});
$('#taskJiraKey') && $('#taskJiraKey').addEventListener('change', (e) => majDejaSurTicket(e.target.value));
// La branche de travail porte souvent la clé (feature/PROJ-12-…) : quittée, elle répond à la même question.
$('#taskModal') && $('#taskModal').addEventListener('change', (e) => {
  if (e.target.matches && e.target.matches('.t-branch')) majDejaSurTicket(cleJiraDeLaSession || jiraKeyFromBranch(e.target.value));
});

// Détecte une clé de ticket (PROJ-1234) dans un nom de branche — même logique que côté serveur.
function jiraKeyFromBranch(branch) {
  // Ni une date (`fix-ci-2026-12-27`) ni un horodatage (plus de sept chiffres) ne sont un numéro de ticket.
  const m = /(?<![A-Za-z0-9])([A-Za-z]+-(?!\d{4}-\d{2}-\d{2}(?!\d))\d{1,7})(?!\d)/.exec(branch || '');
  return m ? m[1].toUpperCase() : '';
}
// Prépare le bloc « enrichir depuis Jira » à l'ouverture de la modale : visible seulement
// si Jira est configuré, avec le numéro pré-rempli depuis la branche de travail.
function setupTaskJira(branch) {
  const row = $('#taskJiraRow');
  if (!row) return;
  oublierTicketsJira();   // la liste se recharge à chaque ouverture : un ticket bouge dans la journée
  row.hidden = !jiraConfigured;
  const st = $('#taskJiraStatus'); if (st) st.textContent = '';
  const key = $('#taskJiraKey'); if (key) key.value = jiraKeyFromBranch(branch);
  majDejaSurTicket(key ? key.value : '');   // vide : l'avertissement de l'ouverture précédente s'efface
  // Les captures proposées appartiennent à l'ouverture précédente.
  piecesJiraProposees = [];
  const pieces = $('#taskJiraPieces'); if (pieces) { pieces.hidden = true; pieces.innerHTML = ''; }
  oublierCommentairesJira();   // ceux du ticket d'avant
}
/* MES TICKETS, SOUS LE CHAMP. La plupart des sessions de codage partent d'un ticket : le champ
   propose ceux qui me sont affectés dès qu'on y entre, filtrés à la frappe (clé ou titre) ; en
   choisir un remplit la clé et récupère le ticket, comme le bouton. La saisie libre reste — un
   ticket qui n'est pas à moi se tape. Chargés une fois par ouverture de modale, jamais en fond. */
let ticketsJiraPourModale = null;
async function ticketsJira() {
  if (ticketsJiraPourModale) return ticketsJiraPourModale;
  try {
    /* Les MIENS : le compte courant, comme le menu Jira par défaut. Inconnu (mock, compte sans
       profil), on prend ce que le compte voit — mieux qu'une liste vide. */
    let moi = '';
    try { const a = await api('/jira/assignees'); moi = (a && a.me && a.me.accountId) || ''; } catch { /* sans filtre */ }
    const d = await api(`/jira/tickets?assignees=${encodeURIComponent(moi)}`);
    ticketsJiraPourModale = (d && d.issues) || [];
  } catch { ticketsJiraPourModale = []; }
  return ticketsJiraPourModale;
}
function oublierTicketsJira() { ticketsJiraPourModale = null; }
{
  const input = $('#taskJiraKey');
  const box = $('#taskJiraOptions');
  const fermer = () => { if (box) box.hidden = true; };
  const ouvrir = async () => {
    if (!input || !box || !jiraConfigured) return;
    const q = input.value.trim().toLowerCase();
    const tous = await ticketsJira();
    const list = tous.filter((i) => !q || `${i.key} ${i.summary || ''}`.toLowerCase().includes(q)).slice(0, 30);
    box.innerHTML = list.map((i) => `<div class="combo-opt" data-v="${esc(i.key)}"><code>${esc(i.key)}</code> ${esc(String(i.summary || '').slice(0, 90))}${i.status ? ` <span class="muted">${esc(i.status)}</span>` : ''}</div>`).join('')
      || `<div class="combo-opt muted">${esc(tr(tous.length ? 'ui.combo.empty' : 'task.jira.no-ticket'))}</div>`;
    box.hidden = false;
    if (typeof placerMenu === 'function') placerMenu(input, box);
  };
  if (input && box) {
    input.addEventListener('focus', ouvrir);
    input.addEventListener('input', ouvrir);
    input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) fermer(); }, 150));
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); fermer(); } });
    box.addEventListener('mousedown', (e) => {
      const o = e.target.closest('.combo-opt[data-v]');
      if (!o) return;
      e.preventDefault();
      input.value = o.dataset.v;
      fermer();
      const btn = $('#taskJiraFetch'); if (btn) btn.click();
    });
  }
}
$('#taskJiraFetch') && $('#taskJiraFetch').addEventListener('click', async () => {
  const btn = $('#taskJiraFetch');
  const key = ($('#taskJiraKey').value || '').trim();
  if (!key) { toast(tr('task.jira.key-required'), true); return; }
  try {
    const d = await busy(btn, () => api('/jira/fetch', { method: 'POST', body: { key } }));
    const header = tr('task.jira.context-header', { key: d.key });
    const block = `${header}\n\n${(d.context || '').trim()}\n\n---`;
    const f = $('#taskForm');
    /* La demande écrite dans le ticket (`&&> …`) remplit la suite — sauf si on avait déjà écrit la
       sienne : ce qu'on tape passe devant le ticket. */
    const demande = String(d.demande || '').trim();
    f.prompt.value = block + (f.prompt.value.trim() ? `\n\n${f.prompt.value}` : `\n\n${demande ? `${demande}\n` : ''}`);
    /* LE MÊME GESTE QUE « FAIRE CODER » DEPUIS UN TICKET. Ce bouton ne remplissait que la
       demande : le libellé de la session et le message de commit restaient vides, alors que le
       ticket vient de donner son titre et sa clé. On ne remplace jamais ce qui est déjà écrit —
       un champ rempli à la main appartient à qui l'a rempli. */
    const resume = `${d.key} ${d.summary || ''}`.trim();
    if (f.label && !f.label.value.trim()) f.label.value = resume.slice(0, 120);
    if (f.commit_message && !f.commit_message.value.trim()) f.commit_message.value = resume;
    cleJiraDeLaSession = d.key;
    majDejaSurTicket(d.key);
    poserAttenduJira(d.attendu);   // `&&? …` : le scénario attendu de l'étape tests, à part de la demande
    await proposerPiecesJira(d);   // ses captures, à cocher, comme depuis « Faire coder l'IA »
    proposerCommentairesJira(d);   // et ses commentaires, à cocher pour la demande
    $('#taskJiraStatus').textContent = tr('task.jira.added', { key: d.key });
    synchroniserJetonsDepots();   // les dépôts que le ticket nomme (`&&dépôt:branche`) rejoignent les lignes
    f.prompt.focus();
  } catch (e) { $('#taskJiraStatus').textContent = ''; toast(explainError(e.message), true); }
});
$('#btnNewTask').addEventListener('click', () => (taskKind === 'recur' ? nouvelleRecurrence('code') : openTaskModal(saveurNouvelleSession()))
  .catch((e) => toast(tr('toast.ouverture-impossible', { message: e.message }), true)));
/* Le champ « reprendre une session » : la mise en garde s'affiche dès qu'on saisit quelque
   chose. Elle vit sinon dans une info-bulle, qui ne s'ouvre pas toute seule — or c'est
   précisément au moment de coller un identifiant qu'il faut savoir qu'une session est liée à
   son répertoire. Le message pré-rempli depuis une MR (`keep`) a priorité : il est plus précis. */
$('#taskSessionId') && $('#taskSessionId').addEventListener('input', (e) => {
  const hint = $('#taskSessionHint');
  if (!hint || hint.dataset.keep === '1') return;
  hint.hidden = !e.target.value.trim();
  hint.textContent = hint.hidden ? '' : tr('task.session-id.scope');
});

$('#taskCancel').addEventListener('click', closeTaskModal);
$('#taskSubmitOnly').addEventListener('click', () => {
  launchAfterCreate = false; // on crée, on ne lance pas
  $('#taskForm').requestSubmit();            // passe par la validation native du formulaire
});
fermerAuFond('#taskModal', closeTaskModal);

/* La proposition de branche suit le libellé tant qu'on n'a pas touché au champ — le libellé
   seul : la demande ne nomme pas la branche (voir `proposerBranche`). Débouncée. */
(() => {
  const f = $('#taskForm');
  if (!f) return;
  const maj = debounce(() => proposerBranche(), 250);
  if (f.label) f.label.addEventListener('input', maj);
  /* CTRL/⌘ + ENTRÉE SOUMET DEPUIS LE PROMPT. Entrée y insère une ligne — c'est ce qu'on veut
     dans une zone de texte —, mais il faut alors viser le bouton à la souris pour partir. */
  if (f.prompt) {
    f.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (typeof f.requestSubmit === 'function') f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    });
  }
})();

$('#taskForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  // Lu tout de suite : un envoi qui s'arrête en chemin ne doit pas laisser le prochain démarrer la chaîne.
  const demarrerChaine = chaineADemarrer && !!editingTaskId;
  chaineADemarrer = false;
  /* LANCER PLUS TARD : lue une fois pour les trois saveurs. `false` = date passée, déjà signalée
     sous le champ — on s'arrête là plutôt que de créer une session qui ne partirait jamais. */
  const programmeA = lireDateProgrammee(f);
  if (programmeA === false) return;
  // Codage hors dépôt : projets d'un répertoire local + images, endpoint dédié, créé
  // ET lancé. Le serveur continue de recevoir des CHEMINS absolus : c'est la saisie
  // qui a changé, pas le contrat — les sessions déjà enregistrées restent lisibles.
  if (taskKind === 'local') {
    // Les jetons `&&projet` ont posé les dossiers : l'agent ne les lit pas, comme en codage.
    const promptLocal = retirerJetonsDepots(f.prompt.value);
    if (!promptLocal) { signalerChamp(f.prompt, tr('task.jeton.prompt-vide')); return; }
    const picks = [...new Set(localPicks.map((p) => String(p || '').trim()).filter(Boolean))];
    let dirs = [];
    try {
      const all = picks.length ? await localProjectsOf(localRootId) : [];
      dirs = picks.map((name) => (all.find((p) => p.name === name) || {}).path).filter(Boolean);
    } catch (err) { toast(explainError(err.message), true); return; }
    if (!dirs.length) { toast(tr('local.dirs-required'), true); return; }
    /* Un projet choisi qui ne se résout pas en chemin dans le répertoire courant serait
       silencieusement retiré de la session. À la création c'est déjà fâcheux ; à l'édition
       ce serait une perte de données. On refuse plutôt que d'enregistrer une liste amputée. */
    if (dirs.length !== picks.length) { toast(tr('local.dirs-unresolved'), true); return; }
    /* Une case git cochée sans branche serait ignorée par le serveur : la session partirait sans
       commit ni push, alors qu'on les a demandés. */
    const g = corpsGitLocal(f);
    if (!g.branch && (g.auto_push || g.create_mr || g.converge_after)) { signalerChamp(f.branch, tr('local.git.branch-required')); return; }
    // Les captures cochées du ticket s'ajoutent aux pièces déjà choisies, comme en codage.
    let fichiers = taskNewImages;
    if (cleJiraDeLaSession) {
      const pieces = await piecesJiraCochees();
      if (pieces.length) fichiers = [...fichiers, ...pieces];
    }
    const btn = $('#taskSubmit');
    try {
      if (editingTaskId) {
        await busy(btn, () => api(`/local-tasks/${editingTaskId}`, { method: 'PUT', body: {
          label: f.label ? f.label.value : '',
          prompt: promptLocal, dirs, files: fichiers,
          session_id: f.session_id ? f.session_id.value : '',
          ask_questions: f.ask_questions ? f.ask_questions.checked : false,
          plan_first: f.plan_first ? f.plan_first.checked : false,
          commune: f.commune && !$('#taskCommuneRow').hidden ? f.commune.checked : false,
          cli_id: f.cli_id ? f.cli_id.value : '',
          workspace_uid: chantierChoisi(),   // le champ « Chantier » : câblé dans les trois envois
          knowledge_agent_uid: connaissanceChoisie(),   // la connaissance jointe : idem
          ...corpsGitLocal(f),
        } }));
        await majProgrammationEdition(f, `/local-tasks/${editingTaskId}/schedule`, programmeA);
        toast(tr('toast.session-mise-a-jour'));
        resetTaskFiles(); closeTaskModal(); loadTasks();
        return;
      }
      const created = await busy(btn, () => api('/local-tasks', { method: 'POST', body: {
        label: f.label ? f.label.value : '',
        prompt: promptLocal, dirs, files: fichiers, session_id: f.session_id ? f.session_id.value : '',
        ask_questions: f.ask_questions ? f.ask_questions.checked : false,
        plan_first: f.plan_first ? f.plan_first.checked : false,   // « Planifier d'abord » : câblée ici aussi
        commune: f.commune && !$('#taskCommuneRow').hidden ? f.commune.checked : false,   // « Un seul agent » : idem
        /* La modale est commune aux trois saveurs, mais CHAQUE SAVEUR A SON ENVOI : la case
           « partager » doit donc être câblée trois fois, sans quoi elle ne ferait rien ici. */
        shared: f.shared ? f.shared.checked : false,
        cli_id: f.cli_id ? f.cli_id.value : '',   // le binaire : câblé ici aussi, même raison
        skills: skillsChoisis(),                  // les skills cochés : idem, la liste s'affiche aussi hors dépôt
        workspace_uid: chantierChoisi(),          // le chantier : idem
        plan_item: pointDePlanChoisi(),           // lancée depuis un point d'un plan : idem
        knowledge_agent_uid: connaissanceChoisie(),   // la connaissance jointe : idem
        ...corpsGitLocal(f),                      // branche, message, push, MR, convergence : idem
        replays: replaysLocaux(dirs),             // un rejeu : le commit d'où chaque dossier repart
      } }));
      if (programmeA) {
        await api(`/local-tasks/${created.id}/schedule`, { method: 'PUT', body: { at: programmeA } });
        toast(tr('toast.session-programmee', { when: fmtDateTime(programmeA) }));
      } else if (launchAfterCreate) {
        await api(`/local-tasks/${created.id}/run`, { method: 'POST' });
        toast(tr('local.started')); refreshStatus();
      } else {
        // Créée en statut « new » : la carte affiche « Lancer », le geste reste à un clic.
        toast(tr('toast.local-session-created'));
      }
      resetTaskFiles(); closeTaskModal(); loadTasks();
    } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  /* Question libre : ni cible à lire, ni image, ni session à reprendre — un prompt et un
     libellé. Son propre envoi, comme le hors dépôt : le formulaire est commun, les contrats
     ne le sont pas. */
  if (taskKind === 'ask') {
    const btn = $('#taskSubmit');
    // Une question libre aussi peut s'appuyer sur un document : le devis, la spec, le mail.
    const body = {
      prompt: f.prompt.value, label: f.label ? f.label.value : '', files: taskNewImages,
      shared: f.shared ? f.shared.checked : false,
      ask_questions: f.ask_questions ? f.ask_questions.checked : false,
      workspace_uid: chantierChoisi(),
    };
    if (!editingTaskId && chantierSelectionActive) body.chantier_selection = chantierSelectionActive;
    try {
      if (editingTaskId) {
        await busy(btn, () => api(`/questions/${editingTaskId}`, { method: 'PUT', body }));
        toast(tr('toast.session-mise-a-jour'));
        closeTaskModal(); loadTasks();
        return;
      }
      const created = await busy(btn, () => api('/questions', { method: 'POST', body }));
      if (launchAfterCreate) {
        await api(`/questions/${created.id}/run`, { method: 'POST' });
        toast(tr('ask.started')); refreshStatus();
      } else toast(tr('ask.created'));
      closeTaskModal(); loadTasks();
    } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  /* Les jetons `&&dépôt` ont fait leur travail dans les lignes : l'agent ne les lit pas. Une
     demande qui n'en contient que des jetons n'a rien à lui dire — on le signale sous le champ. */
  const promptEnvoye = retirerJetonsDepots(f.prompt.value);
  if (!promptEnvoye) { signalerChamp(f.prompt, tr('task.jeton.prompt-vide')); return; }
  const targets = ciblesAvecRejeu(readTargetRows());   // un rejeu : chaque cible emporte son commit de départ
  if (!targets.length) { toast(tr('toast.selectionne-au-moins-un-projet'), true); return; }
  /* LA BRANCHE DE TRAVAIL EST OBLIGATOIRE EN CODAGE, et on le dit SOUS le champ concerné.
     Le serveur la refusait vide, le client envoyait quand même, et un toast rouge annonçait
     « nom de branche requis pour chaque projet » à sept cents pixels de la ligne fautive —
     sans dire laquelle. C'est la première friction du parcours principal de Dev IA. */
  if (taskKind === 'code') {
    viderErreursChamps($('#targetRows'));
    const lignes = $$('#targetRows .target-row');
    for (let i = 0; i < targets.length; i += 1) {
      if (targets[i].branch) continue;
      const ligne = lignes[i];
      const champ = ligne && ligne.querySelector('.t-branch');
      const projet = (repoOptions.find((r) => r.id === targets[i].repo_id) || {}).project || '';
      signalerChamp(champ, tr('err.branche-requise', { project: projet }));
      return;
    }
  }
  const body = {
    kind: taskKind,
    label: f.label ? f.label.value : '',
    prompt: promptEnvoye,
    commit_message: f.commit_message ? f.commit_message.value : '',
    auto_push: f.auto_push ? f.auto_push.checked : false,
    force_push: forcePushCreation,
    ask_questions: f.ask_questions ? f.ask_questions.checked : false,
    // B5 : prévenir Jira à la création de chaque merge request de cette session.
    notify_jira: f.notify_jira ? f.notify_jira.checked : false,
    review_after: f.review_after ? f.review_after.checked : false,
    // « Planifier d'abord » : lu à la création ET à l'édition — la même route PUT accepte le champ.
    plan_first: f.plan_first ? f.plan_first.checked : false,
    // « Critères d'abord » : codage sur dépôt seulement — lu à la création et à l'édition.
    criteria_first: taskKind === 'code' && f.criteria_first ? f.criteria_first.checked : false,
    // « Un seul agent pour tous les dépôts » : codage à deux lignes ou plus — sinon la case est masquée et vaut non.
    commune: taskKind === 'code' && f.commune && !$('#taskCommuneRow').hidden ? f.commune.checked : false,
    // « …puis converger » : retenu sur la session — son premier « Lancer » converge (la carte, le cockpit).
    ...(taskKind === 'code' && f.converge_after && !$('#taskConvergeRow').hidden ? { converge_after: f.converge_after.checked } : {}),
    // Le binaire de cette session : vide = le défaut. Création et édition, la route PUT l'accepte.
    cli_id: f.cli_id ? f.cli_id.value : '',
    verifier_id: f.verifier_id ? Number(f.verifier_id.value) || null : null,
    // La chaîne de validation, dans l'ordre : création et édition (la route PUT l'accepte).
    verify_chain: chaineVerifValeur(),
    verify_chain_skill: chaineSkillValeur(),
    verify_chain_scenario: chaineScenarioValeur(),
    // Session existante à reprendre. Vide = nouvelle session, le cas courant. Le champ
    // n'est lu qu'à la CRÉATION : la modale d'édition ne réaffecte pas une session déjà
    // en cours, qui a son propre handle par projet.
    session_id: f.session_id ? f.session_id.value : '',
    // Les skills cochés : le serveur les résout contre le disque et en fait la 1re ligne du prompt.
    skills: skillsChoisis(),
    /* L'agent qui porte la session. Dès qu'il est là, le serveur compose la demande selon son
       profil et force `auto_push` à 0 — un agent ne pousse jamais de lui-même. */
    agent_id: agentChoisiDansModale(),
    /* A18 — le profil qu'on ESSAIE, tel qu'il est dans le formulaire : la session part avec son
       modèle, ses outils et ses sous-agents sans qu'un agent soit enregistré. Ignoré si un
       agent existant a été choisi : un run ne porte qu'un profil. */
    agent_draft: essaiAgent && !agentChoisiDansModale() ? essaiAgent : undefined,
    // Partager cette session : décochée par défaut, et ignorée par le serveur à l'édition.
    shared: f.shared ? f.shared.checked : false,
    // « En discuter avec l'équipe » : la session naît partagée, son fil ouvert, et n'est pas lancée.
    discussion: !editingTaskId && !!(f.discussion && f.discussion.checked),
    files: taskNewImages,
    targets,
    // Le chantier : un rattachement manuel, à la création comme à l'édition.
    workspace_uid: chantierChoisi(),
    // Lancée depuis un point d'un plan (« Lancer ») : la session s'affichera sur ce point. À la création seulement.
    plan_item: pointDePlanChoisi(),
    // La connaissance d'un agent de domaine, jointe à une session ordinaire ; ignorée pour un run d'agent.
    knowledge_agent_uid: connaissanceChoisie(),
    // Projets liés en lecture seule : codage seulement — une exploration n'en a pas l'usage.
    context_repos: taskKind === 'code' ? readCtxRepoRows() : undefined,
  };
  /* RÉPÉTER : un modèle, pas une session — son propre envoi. Les captures et la session d'agent
     ne le suivent pas, elles n'appartiendraient qu'à la première échéance. */
  if (repetitionActive()) { await soumettreRecurrence(f, body); return; }
  // B10 : les captures du ticket cochées viennent s'ajouter aux pièces déjà choisies.
  if (cleJiraDeLaSession) {
    const pieces = await piecesJiraCochees();
    if (pieces.length) body.files = [...(body.files || []), ...pieces];
    body.jira_key = cleJiraDeLaSession;   // ses commentaires se reproposeront dans les suivis
  }
  if (piecesNoteProposees.length) {
    const pieces = await piecesNoteCochees();
    if (pieces.length) body.files = [...(body.files || []), ...pieces];
  }
  memoriserBaseSession(targets);   // la prochaine session partira de la même branche, par dépôt
  memoriserProjets(taskKind, targets);   // …et sur les mêmes projets, par saveur
  // Session née d'un ticket : le dépôt retenu servira de proposition au prochain de ce projet.
  if (cleJiraDeLaSession && targets[0]) memoriserDepotJira(cleJiraDeLaSession, targets[0].repo_id);
  const btn = $('#taskSubmit');
  /* CONVERGER EST DEVENU UNE CASE, plus un second bouton primaire : c'est donc l'état de la
     case qui décide, et non plus lequel des deux boutons a été cliqué. Elle annonce son seuil
     et son plafond dans son libellé — la convergence part directement avec ces valeurs, sans
     seconde fenêtre pour redemander ce qui vient d'être affiché. */
  const veutConverger = !editingTaskId && taskKind === 'code' && !!(f.converge_after && f.converge_after.checked);
  // Une convergence ne se programme pas : on le dit sous la date plutôt que d'en ignorer une des deux.
  if (veutConverger && programmeA) { signalerChamp(f.scheduled_at_date, tr('err.programmation.converge')); return; }
  try {
    await busy(btn, async () => {
      if (editingTaskId) {
        await api(`/tasks/${editingTaskId}`, { method: 'PUT', body });
        await majProgrammationEdition(f, `/tasks/${editingTaskId}/schedule`, programmeA);
        if (demarrerChaine) {
          await api(`/tasks/${editingTaskId}/chaine/relancer`, { method: 'POST' });
          toast(tr('task.chaine.saved-started'));
          return;
        }
        toast(tr('toast.session-mise-a-jour'));
        return;
      }
      const created = await api('/tasks', { method: 'POST', body });
      if (programmeA) {
        await api(`/tasks/${created.id}/schedule`, { method: 'PUT', body: { at: programmeA } });
        toast(tr('toast.session-programmee', { when: fmtDateTime(programmeA) }));
      } else if (body.discussion) {
        toast(tr('task.fil.creee'));
      } else if (launchAfterCreate) {
        // Retenue sur la session, la case fait converger ce premier lancement (le serveur en décide).
        await api(`/tasks/${created.id}/run`, { method: 'POST' });
        toast(tr(veutConverger ? 'toast.converge-lancee' : 'toast.session-lancee')); refreshStatus();
      } else {
        toast(taskKind === 'code'
          ? tr('toast.code-session-created')
          : tr('toast.exploration-created'));
      }
    });
    resetTaskFiles();
    closeTaskModal();
    loadTasks();
  } catch (err) { toast(explainError(err.message), true); }
});

