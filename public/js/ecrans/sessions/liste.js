'use strict';
/* Dev IA : l'état des sessions, les sous-onglets codage / exploration, miennes / équipe / toutes. */
// @expose allTasks, fmtDateTime, questions, renderTasks, revelerSession, taskKind, TASK_STATUS
/* ---------- Dev IA : sessions de codage et d'exploration ----------
   Une session porte sur UN OU PLUSIEURS projets, chacun avec sa branche.
   - Codage    : l'IA modifie le code de chaque projet → commit / push / MR PAR PROJET.
   - Exploration : lecture seule, l'IA répond à une question sur l'ensemble des projets
     et sa réponse est enregistrée dans un .md consultable. Ni diff ni merge. */
let taskNewImages = [];        // captures du formulaire (data URLs)
let piecesNoteProposees = [];   // B6 : captures d'une page de notes proposées à la session
let taskKind = 'code';         // sous-onglet courant : 'code' | 'local' | 'explore'
// Sessions rangées : masquées par défaut, la préférence est relue au démarrage.
let showHiddenTasks = (() => { try { return localStorage.getItem('aidevtools_show_hidden') === '1'; } catch { return false; } })();
let allTasks = [];             // dernier chargement (sessions code/explore)
let localTasks = [];           // sessions « Codage hors dépôt »
let questions = [];            // « Question libre » : ni dépôt ni dossier
let recurrencesListe = [];     // « Récurrentes » : les modèles de ce poste (jobs/recurrences.js)
let localRootId = '';          // répertoire local choisi dans le formulaire local
let localPicks = [''];         // projets choisis dans ce répertoire (noms de dossier)
const KIND_LABEL = {
  code: { title: tr('task.kind.code.title'), btn: tr('task.kind.code.btn'), hint: tr('task.kind.code.hint') },
  local: { title: tr('task.kind.local.title'), btn: tr('task.kind.local.btn'), hint: tr('task.kind.local.hint') },
  explore: { title: tr('task.kind.explore.title'), btn: tr('task.kind.explore.btn'), hint: tr('task.kind.explore.hint') },
  ask: { title: tr('task.kind.ask.title'), btn: tr('task.kind.ask.btn'), hint: tr('task.kind.ask.hint') },
  recur: { title: tr('recur.title.new-code'), btn: tr('recur.new-code'), hint: tr('recur.hint') },
};

/* ---- Sous-onglet Cockpit : une VUE, pas un kind — `taskKind` garde la saveur que la modale ouvre. ---- */
/* « pipelines » est la troisième vue : même mécanique que le cockpit, son écran à la place du reste. */
let taskVue = (() => { try { const v = localStorage.getItem('aidevtools_task_vue'); return v === 'cockpit' || v === 'pipelines' ? v : 'liste'; } catch { return 'liste'; } })();
function poserVueTask() {
  const cockpit = taskVue === 'cockpit';
  $('#tab-task').classList.toggle('vue-cockpit', cockpit);
  $('#tab-task').classList.toggle('vue-pipelines', taskVue === 'pipelines');
  $$('#tab-task .subnav [data-vue]').forEach((b) => b.classList.toggle('active', b.dataset.vue === taskVue));
  $$('#tab-task .subnav [data-kind]').forEach((b) => b.classList.toggle('active', taskVue === 'liste' && b.dataset.kind === taskKind));
}
function changerVueTask(vue) {
  taskVue = vue;
  try { localStorage.setItem('aidevtools_task_vue', vue); } catch { /* ignore */ }
  poserVueTask();
}
poserVueTask();
$$('#tab-task .subnav [data-vue="cockpit"]').forEach((b) => b.addEventListener('click', () => { changerVueTask('cockpit'); loadCockpit(); }));
$$('#tab-task .subnav [data-vue="pipelines"]').forEach((b) => b.addEventListener('click', () => { changerVueTask('pipelines'); plAfficherListe(); }));
// La pastille orange du menu (« à toi ») mène au cockpit : son clic remonte ensuite au bouton de Dev IA.
const pastilleAToi = $('#navATOiTask');
if (pastilleAToi) pastilleAToi.addEventListener('click', () => changerVueTask('cockpit'));
// Rouvrir Dev IA sur le cockpit le relit (et relance sa relecture périodique).
$$('nav button[data-tab="task"]').forEach((b) => b.addEventListener('click', () => { if (taskVue === 'cockpit') loadCockpit(); if (taskVue === 'pipelines') plCharger(); }));

/* ---- Sous-onglets Codage / Exploration ---- */
$$('#tab-task .subnav [data-kind]').forEach((b) => b.addEventListener('click', () => {
  changerVueTask('liste');
  repartirTrancheTasks();
  taskKind = b.dataset.kind;
  try { localStorage.setItem('aidevtools_task_kind', taskKind); } catch { /* ignore */ }
  // La recherche est remise à zéro en changeant de sous-onglet : les compteurs des onglets
  // affichent des TOTAUX, une liste filtrée à côté d'un « Codage 3 » se contredirait.
  const sq = $('#taskSearch');
  if (sq) sq.value = '';
  // …et le filtre par agent avec elle, pour la même raison — il survivait d'un onglet à l'autre.
  poserFiltreAgent(0);
  renderTasks();
}));

const TASK_STATUS = {
  new: { label: tr('task.status.new'), cls: 'to_review' },
  running: { label: tr('task.status.running'), cls: 'reviewed' },
  committed: { label: tr('task.status.committed'), cls: 'reviewed' },
  pushed: { label: tr('task.status.pushed'), cls: 'done' },
  done: { label: tr('task.status.done'), cls: 'done' },
  needs_input: { label: tr('task.status.needs-input'), cls: 'needs-input' },
  planned: { label: tr('task.status.planned'), cls: 'needs-input' },
  // Session commune : un dépôt que l'agent n'a pas eu à toucher — ni échec, ni travail.
  unchanged: { label: tr('task.status.unchanged'), cls: 'to_review' },
  error: { label: tr('task.status.error'), cls: 'stale' },
};
/* UN SEUL FORMAT DE DATE SUR LES CARTES : celui de `fmtDateHour` (core), année entière. Les
   sessions écrivaient « 30/11/26 17:45 », les merge requests « 30/11/2026 », les pipelines
   « il y a 10 heures » : trois lectures pour une même question. Le relatif reste au survol. */
const fmtDateTime = (iso) => (iso ? fmtDateHour(iso) : '');
/* Une date ISO → la valeur d'un `<input type="datetime-local">`, en heure LOCALE : c'est l'heure
   du poste qui lancera, et « 7:00 » veut dire 7:00 ici. Vide si pas de date. */
function versDatetimeLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
/* LE BADGE « PROGRAMMÉE POUR LE … » sur la carte, avec sa croix : la date se voit là où l'on
   regarde la session, et s'annule d'un geste — sans rouvrir la modale. */
function badgeProgrammation(t, pre) {
  if (!t || !t.scheduled_at) return '';
  const quand = fmtDateTime(t.scheduled_at);
  return `<span class="tag tag-programme" title="${esc(tr('task.scheduled-for', { when: quand }))}">${svgIco('clock')} ${esc(quand)}</span>`
    + `<button type="button" class="tag-x" data-${pre}unschedule="${t.id}" title="${esc(tr('task.title.unschedule'))}" aria-label="${esc(tr('task.title.unschedule'))}">${svgIco('close')}</button>`;
}
async function annulerProgrammation(b, route) {
  try {
    await busy(b, () => api(route, { method: 'PUT', body: { at: null } }));
    toast(tr('toast.programmation-annulee'));
    loadTasks();
  } catch (e) { toast(explainError(e.message), true); }
}

/* Sauvegarde/restaure les formulaires inline ouverts avant un re-rendu. Une session qui tourne
   se re-rend toutes les secondes et demie : sans ça, un suivi qu'on est en train d'écrire
   disparaît sous les doigts. La liste hors dépôt y a droit autant que les autres — c'est
   justement pendant que ça tourne qu'on écrit un suivi. */
const CLES_FORM = ['mrform', 'followform', 'lfollowform', 'qfollowform', 'mergeform'];
function captureTaskForms(racine = '#taskList') {
  const state = {};
  $$(`${racine} .mr-create`).forEach((f) => {
    const cle = CLES_FORM.find((k) => f.dataset[k]);
    if (!cle || f.hidden) return;
    const field = f.querySelector('textarea, input');
    const auto = f.querySelector('.followup-auto');
    const at = f.querySelector('.followup-at');
    // `data-garde` : les autres champs d'un formulaire (nom de branche, projets cochés de « Reprendre après merge »).
    const garde = {};
    $$('[data-garde]', f).forEach((el) => { garde[el.dataset.garde] = el.type === 'checkbox' ? el.checked : el.value; });
    state[`${cle}:${f.dataset[cle]}`] = { v: field ? field.value : '', auto: auto ? auto.checked : null, at: at ? at.value : null, garde };
  });
  /* LES RÉPONSES AUX QUESTIONS DE L'AGENT AUSSI. Le formulaire n'a pas de brouillon côté
     serveur, et la liste se re-rend sans prévenir — fin d'un autre job, synchro des données
     trois secondes après la dernière écriture : la réponse qu'on tapait disparaissait, et
     « Répondre » refusait alors des champs vides. On garde ce qui est saisi, ET le champ qui
     avait le focus, pour reposer le curseur là où il était. */
  $$(`${racine} .questions-box`).forEach((box) => {
    const reponses = {};
    let focus = null;
    $$('.q-item', box).forEach((item) => {
      const qid = item.dataset.qid;
      const free = $('.q-free', item);
      const picked = box.querySelector(`input[name="${item.dataset.name}"]:checked`);
      const other = item.querySelector('.q-other-text');
      const r = { free: free ? free.value : null, picked: picked ? picked.value : null, other: other ? other.value : null };
      if (r.free || r.picked || r.other) reponses[qid] = r;
      const actif = document.activeElement;
      if (actif && item.contains(actif) && (actif === free || actif === other)) {
        focus = { qid, champ: actif === free ? 'free' : 'other', debut: actif.selectionStart, fin: actif.selectionEnd };
      }
    });
    if (Object.keys(reponses).length || focus) state[`questions:${box.dataset.qtask}:${box.dataset.qtarget}`] = { reponses, focus };
  });
  /* UN CHAMP LIBRE D'UNE CARTE (`data-garde-texte="<clé>"`, la raison d'un rejet de « couvert selon l'IA ») : son
     texte, et le curseur s'il avait le focus. */
  $$(`${racine} [data-garde-texte]`).forEach((el) => {
    const actif = document.activeElement === el;
    if (el.value || actif) state[`texte:${el.dataset.gardeTexte}`] = { v: el.value, focus: actif, debut: el.selectionStart, fin: el.selectionEnd };
  });
  return state;
}
function restoreTaskForms(state, racine = '#taskList') {
  for (const [key, value] of Object.entries(state)) {
    if (key.startsWith('questions:')) { restaurerReponses(key, value, racine); continue; }
    if (key.startsWith('texte:')) {
      const el = $(`${racine} [data-garde-texte="${key.slice(6)}"]`);
      if (!el) continue;
      el.value = value.v;
      el.dispatchEvent(new Event('input', { bubbles: true }));   // l'état du bouton qui en dépend
      if (value.focus) { el.focus(); try { el.setSelectionRange(value.debut, value.fin); } catch { /* champ sans sélection */ } }
      continue;
    }
    const i = key.indexOf(':');   // l'identifiant peut contenir un préfixe (« tg12 »)
    const f = $(`${racine} .mr-create[data-${key.slice(0, i)}="${key.slice(i + 1)}"]`);
    if (!f) continue;
    f.hidden = false;
    const field = f.querySelector('textarea, input');
    if (field) field.value = value.v;
    const auto = f.querySelector('.followup-auto');
    if (auto && value.auto !== null) auto.checked = value.auto;
    const at = f.querySelector('.followup-at');
    if (at && value.at !== null) at.value = value.at;
    $$('[data-garde]', f).forEach((el) => {
      const g = value.garde && value.garde[el.dataset.garde];
      if (g === undefined) return;
      if (el.type === 'checkbox') el.checked = g; else el.value = g;
    });
    renderSuiviPreviews(f);      // les captures collées survivent au re-rendu, comme le texte
    restaurerSuiviJira(f);       // et le panneau des commentaires du ticket
  }
}
function restaurerReponses(key, { reponses, focus }, racine) {
  const [, tache, cible] = key.split(':');
  const box = $(`${racine} .questions-box[data-qtask="${tache}"][data-qtarget="${cible}"]`);
  if (!box) return;          // la session a repris entre-temps : plus rien à restaurer
  for (const [qid, r] of Object.entries(reponses)) {
    const item = box.querySelector(`.q-item[data-qid="${qid}"]`);
    if (!item) continue;
    const free = $('.q-free', item);
    if (free && r.free) free.value = r.free;
    if (r.picked) {
      const radio = box.querySelector(`input[name="${item.dataset.name}"][value="${r.picked}"]`);
      if (radio) radio.checked = true;
    }
    const other = item.querySelector('.q-other-text');
    if (other && r.other) other.value = r.other;
  }
  if (focus) {
    const item = box.querySelector(`.q-item[data-qid="${focus.qid}"]`);
    const champ = item && (focus.champ === 'free' ? $('.q-free', item) : item.querySelector('.q-other-text'));
    if (champ) {
      champ.focus();
      try { champ.setSelectionRange(focus.debut, focus.fin); } catch { /* champ sans sélection */ }
    }
  }
}

/* LES MIENNES / L'ÉQUIPE / TOUTES. Dès qu'on partage, la liste mêle son propre travail et celui
   des autres — et la question du matin est « où en est CE que je fais ? ». Le filtre n'existe
   qu'en mode partagé : en mono-poste, tout est à soi. Mémorisé dans le navigateur, comme le
   filtre d'auteur des merge requests. */
let filtreProprio = 'toutes';
try { filtreProprio = localStorage.getItem('mergerie_task_owner') || 'toutes'; } catch { /* ignore */ }

function renderFiltreProprio() {
  const box = $('#taskOwnerFiltre');
  if (!box) return;
  box.hidden = !(partageEtMoi && partageEtMoi.partage);
  if (box.hidden) return;
  const opts = [['toutes', 'session.filter.all'], ['miennes', 'session.filter.mine'], ['equipe', 'session.filter.team']];
  box.innerHTML = opts.map(([v, k]) => `<button type="button" class="chip${filtreProprio === v ? ' active' : ''}" data-task-proprio="${v}">${esc(tr(k))}</button>`).join('');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-task-proprio]');
  if (!b) return;
  filtreProprio = b.dataset.taskProprio;
  try { localStorage.setItem('mergerie_task_owner', filtreProprio); } catch { /* ignore */ }
  renderTasks();
});

/* « Les miennes » = ce que personne d'autre n'a écrit : une session sans auteur n'est jamais
   partie dans le dépôt, elle est donc à moi. */
function duProprio(t) {
  if (!partageEtMoi || !partageEtMoi.partage || filtreProprio === 'toutes') return true;
  const mienne = estAMoi(t);
  return filtreProprio === 'miennes' ? mienne : !mienne;
}

// Une session rangée ne sort que si la case le demande.
const taskVisible = (t) => (showHiddenTasks || !t.hidden) && duProprio(t);
/* ARRIVER SUR UNE SESSION QUE LA LISTE CACHE. Depuis un rapport ou une carte de merge request, on
   demande « la session qui a produit cette branche » : rangée, d'un autre auteur, ou d'une spec,
   elle n'est pas rendue et le clic ne menait nulle part. On lève ce qui la cache — la case des
   sessions rangées, le filtre d'auteur — puis on redessine. Rend vrai si la
   session est connue de la liste. */
/* LA LISTE PAR TRANCHES. Deux cents cartes, c'était 7 Mo de HTML et 400 ms d'écran figé à chaque rendu — et la liste se
   redessine toutes les 3 s tant qu'une session tourne. On en montre `TASK_TRANCHE`, puis « Afficher plus » ; la recherche
   porte toujours sur toutes. Une session qu'on vient chercher (lien, palette, reprise) est montrée même au-delà :
   `taskEpinglee` étend la tranche jusqu'à elle. Changer de sous-onglet ou de recherche repart d'une tranche. */
const TASK_TRANCHE = 40;
let taskLimite = TASK_TRANCHE;
let taskEpinglee = 0;
function repartirTrancheTasks() { taskLimite = TASK_TRANCHE; taskEpinglee = 0; }
function revelerSession(id) {
  const t = allTasks.find((x) => x.id === Number(id));
  if (!t) return false;
  taskEpinglee = t.id;
  if (taskVisible(t)) { renderTasks(); return true; }
  if (t.hidden && !showHiddenTasks) {
    showHiddenTasks = true;
    const cb = $('#taskShowHidden'); if (cb) cb.checked = true;
    try { localStorage.setItem('aidevtools_show_hidden', '1'); } catch { /* ignore */ }
  }
  if (!duProprio(t)) { filtreProprio = 'toutes'; try { localStorage.setItem('mergerie_task_owner', 'toutes'); } catch { /* ignore */ } }
  renderTasks();
  return true;
}

/* Combien de sessions le rangement retire de la vue. Affiché à côté de la case : une
   session qui disparaît sans laisser de trace se croit supprimée, et on la recrée. */
function reportHiddenCount(n) {
  const el = $('#taskHiddenCount');
  if (!el) return;
  el.textContent = n ? tr('task.hidden.count', { n, count: n }) : '';
}

$('#taskChantier') && $('#taskChantier').addEventListener('change', () => renderTasks());
function renderTasks() {
  suivreFrises();
  renderFiltreProprio();
  const isLocal = taskKind === 'local';
  const isAsk = taskKind === 'ask';
  const isRecur = taskKind === 'recur';
  const el = $('#taskList');
  const openForms = (isLocal || isAsk || isRecur) ? {} : captureTaskForms();
  poserVueTask();
  // La barre d'outils (bouton « Nouvelle session ») reste visible pour tous les kinds —
  // en local elle ouvre la MÊME modale que le codage. Seule la liste change.
  el.hidden = isLocal || isAsk || isRecur;
  $('#localPanel').hidden = !isLocal;
  $('#askPanel').hidden = !isAsk;
  $('#recurPanel').hidden = !isRecur;
  $('#btnNewRecurExplore').hidden = !isRecur;
  // Rangement et filtre d'auteur : des gestes de SESSION, sans objet sur un modèle.
  $('#tab-task .list-head').hidden = isRecur;
  const filtreAgent = $('#taskAgentFilterBox'); if (filtreAgent) filtreAgent.hidden = isRecur;
  if (isRecur) { const x = $('#taskOwnerFiltre'); if (x) x.hidden = true; }
  // Un lot regroupe des merge requests : il n'a rien à faire sous le codage hors dépôt
  // ni sous l'exploration, qui ne produisent pas de MR.
  $('#lotPanel').hidden = taskKind !== 'code';
  $('#btnNewTaskLabel').textContent = KIND_LABEL[taskKind].btn;
  $('#taskKindHint').textContent = KIND_LABEL[taskKind].hint;
  /* Le champ de recherche est partagé par les quatre saveurs, mais son texte d'aide promettait
     « projet, branche, dossier » — trois choses qu'une question libre n'a pas. */
  const rech = $('#taskSearch');
  if (rech) rech.placeholder = tr(isAsk ? 'ask.search.ph' : 'task.search.ph');

  const counts = { code: 0, explore: 0 };
  allTasks.forEach((t) => { if (!t.local_task_id) counts[t.kind === 'explore' ? 'explore' : 'code'] += 1; });
  $('#kindCountAsk').textContent = questions.length;
  $('#kindCountCode').textContent = counts.code;
  $('#kindCountExplore').textContent = counts.explore;
  $('#kindCountLocal').textContent = localTasks.length;
  $('#kindCountRecur').textContent = recurrencesListe.length;
  // Nés vides (`is-waiting`), comme ceux de Reviews : « 0 » pendant le chargement mentait.
  $$('#tab-task .subnav .seg-count.is-waiting').forEach((el) => el.classList.remove('is-waiting'));
  // Le badge du menu signale le TRAVAIL EN ATTENTE (sessions jamais lancées, tous types),
  // comme celui de « Reviews » qui compte les MR à traiter — pas un total.
  const nav = $('#navCountTask');
  if (nav) {
    const pending = allTasks.filter((t) => t.status === 'new').length
      + localTasks.filter((t) => t.status === 'new').length
      + questions.filter((q) => q.status === 'new').length;
    nav.textContent = pending;
    nav.hidden = !pending;
    nav.title = tr('task.nav.pending', { n: pending, count: pending });
  }

  if (isLocal) { renderLocalTasks(); return; }
  if (isAsk) { renderQuestions(); return; }
  if (isRecur) { renderRecurrences(); return; }

  rendreComboFiltreAgent();
  const q = taskQuery();
  const all = allTasks
    .filter((t) => (t.kind === 'explore' ? 'explore' : 'code') === taskKind)
    /* La session de validation d'une session hors dépôt vit sous elle (« Ouvrir sa session de validation ») : la liste ne
       la montre que quand on y vient par ce lien. */
    .filter((t) => !t.local_task_id || t.id === taskEpinglee)
    // Les runs d'UN agent : c'est ce que « Ses sessions » ouvre depuis sa carte.
    .filter((t) => !agentFiltreSessions || Number(t.agent_id) === Number(agentFiltreSessions));
  majFiltreChantier($('#taskChantier'), $('#taskChantierBox'), all);
  const visible = all.filter(taskVisible).filter((t) => chantierFiltreAccepte($('#taskChantier').value, t.chantiers));
  reportHiddenCount(all.length - all.filter(taskVisible).length);
  const rows = visible.filter((t) => taskMatches(t, q, (t.targets || []).flatMap((x) => [x.project, x.branch])));
  if (!rows.length && q) {
    el.innerHTML = `<p class="muted">${tr('task.search.no-match', { q: esc(q) })}</p>`;
    return;
  }
  if (!rows.length) {
    el.innerHTML = taskKind === 'code'
      ? emptyState({ icon: 'bot', title: tr('task.empty.code.title'),
        text: tr('task.empty.code.text'),
        actions: [{ act: 'new-task', label: tr('task.kind.code.btn'), primary: true }] })
      : emptyState({ icon: 'search', title: tr('task.empty.explore.title'),
        text: tr('task.empty.explore.text'),
        actions: [{ act: 'new-task', label: tr('task.kind.explore.btn'), primary: true }] });
    return;
  }

  friseHorloge();
  const rangEpingle = taskEpinglee ? rows.findIndex((t) => t.id === taskEpinglee) : -1;
  if (rangEpingle >= taskLimite) taskLimite = Math.ceil((rangEpingle + 1) / TASK_TRANCHE) * TASK_TRANCHE;
  const montres = rows.slice(0, taskLimite);
  const reste = rows.length - montres.length;
  el.innerHTML = montres.map((t) => (t.kind === 'explore' ? exploreCard(t) : codeCard(t))).join('')
    + (reste ? `<div class="task-plus"><button type="button" class="btn btn-sm" data-task-plus>${esc(tr('task.more', { n: Math.min(reste, TASK_TRANCHE), reste }))}</button></div>` : '');
  stagger('#taskList .card');
  wirePromptToggles('#taskList');
  wireTaskActions();
  restoreTaskForms(openForms);
}

document.addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('#taskList [data-task-plus]')) return;
  taskLimite += TASK_TRANCHE;
  renderTasks();
});
