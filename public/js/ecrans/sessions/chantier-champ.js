'use strict';
/* Le champ « Chantier » de la modale de session (`workspace.md` § 9) : facultatif, un combo avec recherche
   — il peut y avoir beaucoup de chantiers. Il pose un RATTACHEMENT MANUEL à l'enregistrement, ce qui
   couvre les sessions hors dépôt et sans ticket. Câblé dans les trois envois (codage, exploration, hors
   dépôt) : c'est `chantierChoisi()` que chacun lit. */
// @expose nouvelleSessionDansChantier
let chantierPreselection = null;   // { uid, name, selection? } posé par l'appelant avant `showTaskModal`
/* Les éléments piochés sur la page d'un chantier pour une question libre ({ workspace_uid, mrs, tickets,
   pages }) : la modale les annonce, l'envoi de la question les emporte. Vidés à chaque ouverture. */
let chantierSelectionActive = null;
/* Le point d'un plan d'où la session est lancée ({ plan_id, ref }) : la création l'emporte (`plan_item`), la session
   s'affiche ensuite sur le point. Vidé à chaque ouverture, jamais envoyé à l'édition. */
let chantierPointActif = null;
const pointDePlanChoisi = () => (!editingTaskId && chantierPointActif ? chantierPointActif : undefined);
let chantiersActifsCache = null;

async function chantiersActifs() {
  try { chantiersActifsCache = await api('/workspaces/actifs'); } catch { chantiersActifsCache = chantiersActifsCache || []; }
  return chantiersActifsCache;
}

/* Rendu à chaque ouverture : la liste des chantiers actifs change, et la ligne reste cachée tant qu'il n'y en
   a aucun. Une question libre s'y rattache aussi : elle reçoit les décisions et apparaît dans le chantier. */
async function majChampChantier() {
  const row = $('#taskChantierRow');
  if (!row) return;
  const pre = chantierPreselection;
  chantierPreselection = null;
  chantierSelectionActive = pre && pre.selection && taskKind === 'ask' && !editingTaskId ? pre.selection : null;
  chantierPointActif = pre && pre.point && !editingTaskId ? { plan_id: pre.point.plan_id, ref: pre.point.ref } : null;
  majSelectionChantier();
  const liste = await chantiersActifs();
  row.hidden = !liste.length;
  $('#taskChantierCombo').innerHTML = comboHtml('task-chantier-uid', {
    value: pre ? pre.uid : '', label: pre ? pre.name : '', ph: tr('chantier.champ.ph'),
  });
  wireCombo($('#taskChantierCombo'), 'task-chantier-uid', async () => [
    { value: '', label: tr('chantier.champ.aucun') },
    ...(await chantiersActifs()).map((w) => ({ value: w.uid, label: w.name })),
  ]);
  majApercuChantier();
  majSuggestionConnaissance();   // la liste est là : l'agent du chantier présélectionné se propose
}

/* L'APERÇU « Ce que le chantier ajoute » : le bloc de décisions tel que l'agent le recevra, pour le chantier
   choisi et les dépôts des lignes de projet (une décision peut être limitée à certains dépôts). Un numéro
   de demande écarte une réponse arrivée après une plus récente. */
let apercuSeq = 0;
async function majApercuChantier() {
  const box = $('#taskChantierApercu');
  if (!box) return;
  const uid = chantierChoisi();
  const seq = ++apercuSeq;
  if (!uid) { box.hidden = true; return; }
  const repos = taskKind === 'code' || taskKind === 'explore' ? readTargetRows().map((x) => x.repo_id) : [];
  try {
    const r = await api(`/workspaces/${encodeURIComponent(uid)}/apercu-session?repos=${repos.join(',')}`);
    if (seq !== apercuSeq) return;
    box.querySelector('summary').textContent = r.n
      ? tr('chantier.apercu.titre', { n: r.n, count: r.n })
      : tr('chantier.apercu.aucune');
    box.querySelector('.task-chantier-apercu-texte').textContent = r.texte || '';
    box.querySelector('.task-chantier-apercu-texte').hidden = !r.texte;   // rien à montrer : le prompt n'est pas touché
    box.hidden = false;
  } catch { if (seq === apercuSeq) box.hidden = true; }
}
// Le chantier choisi, ou un dépôt ajouté / changé dans les lignes de projet : l'aperçu se recalcule.
document.addEventListener('change', (e) => {
  if (e.target.closest && e.target.closest('#taskChantierCombo, #targetRows')) majApercuChantier();
});

const chantierChoisi = () => {
  const h = $('#taskChantierCombo .task-chantier-uid');
  return h && !$('#taskChantierRow').hidden ? h.value : '';
};

// L'édition reprend le premier chantier de la session, tel que la liste l'a calculé.
function preselectionnerChantierDe(t) {
  const w = t && (t.chantiers || [])[0];
  chantierPreselection = w ? { uid: w.uid, name: w.name } : null;
}

/* « Nouvelle session dans ce chantier », depuis sa page : la modale habituelle, le champ posé — en codage
   sur dépôt, ou sur dépôt local avec `kind = 'local'` (« Codage sur dépôt local »). Avec une
   `selection`, c'est « Demander à l'IA sur la sélection » : une question libre qui emporte ces éléments. */
async function nouvelleSessionDansChantier(uid, name, kind = 'code', selection = null, joints = {}) {
  navTab('task');
  chantierPreselection = { uid, name, selection, point: joints.point || null };
  await openTaskModal(kind);
  /* « LANCER » SUR UN POINT D'UN PLAN : le texte que le plan en dit, à relire et à retoucher avant d'enregistrer. */
  if (joints.point) {
    const f = $('#taskForm');
    if (f && f.prompt) { f.prompt.value = joints.point.prompt || ''; f.prompt.dispatchEvent(new Event('input', { bubbles: true })); }
    if (f && f.label) f.label.value = joints.point.label || '';
  }
  /* LES FICHIERS COCHÉS DANS LE CHANTIER arrivent en pièces jointes, visibles et retirables comme celles qu'on
     dépose à la main ; un fichier illisible est dit, la session s'ouvre sans lui. */
  const fichiers = joints.fichiers || [];
  if (fichiers.length) {
    let manques = 0;
    for (const f of fichiers) {
      const piece = await chantierFichierEnPiece(uid, f);
      if (piece) taskNewImages.push(piece); else manques += 1;
    }
    renderTaskPreviews();
    if (manques) toast(tr('chantier.fichiers.illisibles', { n: manques, count: manques }), true);
  }
  /* LES DÉPÔTS LOCAUX DU CHANTIER, déjà choisis. La fenêtre ne connaît qu'UN répertoire à la fois : celui du
     premier dépôt, avec ses voisins du même répertoire — les autres se choisissent à la main. */
  const locaux = (joints.locaux || []).filter((d) => !d.absent && localRoots.some((r) => r.id === d.root_id));
  if (kind === 'local' && locaux.length) {
    localRootId = String(locaux[0].root_id);
    localPicks = locaux.filter((d) => String(d.root_id) === localRootId).map((d) => d.name);
    renderLocalRootPicker();
    renderLocalDirRows();
    jetonsLocauxPoses = new Map();
    synchroniserJetonsDepots();
  }
  /* La liste derrière la modale suit la saveur ouverte : la session enregistrée apparaît sous son
     sous-onglet (Codage, ou Codage sur dépôt local), pas sous celui qu'on avait laissé. */
  if (kind !== 'ask') {
    try { localStorage.setItem('aidevtools_task_kind', kind); } catch { /* ignore */ }
    changerVueTask('liste');
    renderTasks();
  }
}

/* La ligne « Éléments du chantier joints » : ce qui part, et ce que coûtera sa lecture (Jira par tranche de
   cent tickets, Confluence par page ; une MR ne coûte rien, son rapport et son diff sont déjà en base). */
function majSelectionChantier() {
  const el = $('#taskChantierSelection');
  if (!el) return;
  const s = chantierSelectionActive;
  if (!s && chantierPointActif) {
    el.innerHTML = `${svgIco('grid')}<span>${esc(tr('ask.plan-point', { ref: chantierPointActif.ref }))}</span>`;
    el.hidden = false;
    return;
  }
  if (!s) { el.hidden = true; el.textContent = ''; return; }
  const bouts = [
    s.mrs.length ? tr('ask.selection.mrs', { n: s.mrs.length, count: s.mrs.length }) : '',
    s.tickets.length ? tr('ask.selection.tickets', { n: s.tickets.length, count: s.tickets.length }) : '',
    s.pages.length ? tr('ask.selection.pages', { n: s.pages.length, count: s.pages.length }) : '',
    (s.plans || []).length ? tr('ask.selection.plans', { n: s.plans.length, count: s.plans.length }) : '',
  ].filter(Boolean).join(' · ');
  const appels = (s.tickets.length ? Math.ceil(s.tickets.length / 100) : 0) + s.pages.length;
  el.innerHTML = `${svgIco('clip')}<span><strong>${esc(tr('ask.selection.titre'))}</strong> ${esc(bouts)}</span>
    <span class="muted">${esc(appels ? tr('ask.selection.cout', { n: appels, count: appels }) : tr('ask.selection.gratuit'))}</span>`;
  el.hidden = false;
}
