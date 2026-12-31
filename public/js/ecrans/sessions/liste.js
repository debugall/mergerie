'use strict';
/* Dev IA : l'état des sessions, les sous-onglets codage / exploration, miennes / équipe / toutes. */
// @expose allTasks, fmtDateTime, poserPipelinesActifs, questions, renderTasks, revelerSession, revelerSessionLocale, taskKind, TASK_STATUS
/* ---------- Dev IA : sessions de codage et d'exploration ----------
   Une session porte sur UN OU PLUSIEURS projets, chacun avec sa branche.
   - Codage    : l'IA modifie le code de chaque projet → commit / push / MR PAR PROJET.
   - Exploration : lecture seule, l'IA répond à une question sur l'ensemble des projets
     et sa réponse est enregistrée dans un .md consultable. Ni diff ni merge. */
let taskNewImages = [];        // captures du formulaire (data URLs)
let piecesNoteProposees = [];   // B6 : captures d'une page de notes proposées à la session
let taskKind = 'code';         // sous-onglet courant : 'code' | 'explore' | 'ask' | 'recur' — et 'local', la saveur de la
//                                 MODALE quand la session vise un dossier local : sa liste est celle du codage.
/* La liste d'une saveur : les sessions hors dépôt sont des sessions de codage, rangées sous « Codage ». */
const vueDeKind = (k) => (k === 'local' ? 'code' : k);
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
  $$('#tab-task .subnav [data-kind]').forEach((b) => b.classList.toggle('active', taskVue === 'liste' && b.dataset.kind === vueDeKind(taskKind)));
}
function changerVueTask(vue) {
  taskVue = vue;
  try { localStorage.setItem('aidevtools_task_vue', vue); } catch { /* ignore */ }
  poserVueTask();
}
poserVueTask();
$$('#tab-task .subnav [data-vue="cockpit"]').forEach((b) => b.addEventListener('click', () => { changerVueTask('cockpit'); loadCockpit(); }));
$$('#tab-task .subnav [data-vue="pipelines"]').forEach((b) => b.addEventListener('click', () => { changerVueTask('pipelines'); plAfficherListe(); }));
/* LES PIPELINES, DERNIER SOUS-ONGLET DE DEV IA, pour tous — sauf quand la politique de l'organisation les coupe. Coupés pendant qu'on
   les regarde, on revient à la liste des sessions. Appelé à chaque relecture de /api/status. */
function poserPipelinesActifs(on) {
  $$('#tab-task .subnav [data-vue="pipelines"]').forEach((b) => { b.hidden = !on; });
  plActiver(on);
  if (!on && taskVue === 'pipelines') changerVueTask('liste');
}
// Cachés jusqu'à la première réponse du serveur — sans toucher à la vue retenue, que cette réponse tranchera.
$$('#tab-task .subnav [data-vue="pipelines"]').forEach((b) => { b.hidden = true; });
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
  // « Critères d'abord » : la liste relevée attend qu'un humain la valide.
  criteria: { label: tr('task.status.criteria'), cls: 'needs-input' },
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
const filPoses = new WeakSet();    // les listes de fil déjà posées à l'écran (voir `captureTaskForms`)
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
  // Où en est la lecture d'un fil (`fil.js`) : la liste défile dans sa carte, et un re-rendu la remettrait en haut.
  /* SEULEMENT CE QU'ON A VU. Une liste née pendant que l'onglet était caché (fin d'un job, synchro) n'a jamais été
     posée : revenue à l'écran, elle est en haut sans que personne ne l'y ait mise — la lire ici la figeait au début
     du fil, pour de bon. On ne retient donc la place que d'une liste visible ET déjà posée (`filPoses`). */
  $$(`${racine} [data-fil-messages]`).forEach((el) => {
    if (!el.clientHeight || !filPoses.has(el)) return;
    state[`fil:${el.dataset.filMessages}`] = { haut: el.scrollTop, enBas: el.scrollHeight - el.scrollTop - el.clientHeight < 24 };
  });
  return state;
}
function restoreTaskForms(state, racine = '#taskList') {
  /* UN FIL SE LIT PAR LA FIN : le dernier message est celui qu'on attend. Il reste en bas tant qu'on y était (ou à
     la première vue) ; remonté pour relire, il garde sa place. */
  $$(`${racine} [data-fil-messages]`).forEach((el) => {
    if (!el.clientHeight) return;            // cachée : rien à poser, et sa place — si elle en a une — reste la sienne
    const avant = state[`fil:${el.dataset.filMessages}`];
    el.scrollTop = !avant || avant.enBas ? el.scrollHeight : avant.haut;
    filPoses.add(el);
  });
  for (const [key, value] of Object.entries(state)) {
    if (key.startsWith('fil:')) continue;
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
  box.innerHTML = opts.map(([v, k]) => `<button type="button" class="chip${filtreProprio === v ? ' active' : ''}" aria-pressed="${filtreProprio === v ? 'true' : 'false'}" data-task-proprio="${v}">${esc(tr(k))}</button>`).join('');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-task-proprio]');
  if (!b) return;
  filtreProprio = b.dataset.taskProprio;
  try { localStorage.setItem('mergerie_task_owner', filtreProprio); } catch { /* ignore */ }
  renderTasks();
});

/* LA SOURCE : tout, les dépôts de la forge, ou les dossiers de ce poste. N'a de sens que sous « Codage ». Mémorisé dans
   le navigateur. */
let filtreSource = 'toutes';
try { filtreSource = localStorage.getItem('mergerie_task_source') || 'toutes'; } catch { /* ignore */ }
if (!['toutes', 'forge', 'local'].includes(filtreSource)) filtreSource = 'toutes';
function renderFiltreSource(montrer) {
  const box = $('#taskSourceFiltre');
  if (!box) return;
  box.hidden = !montrer;
  if (box.hidden) return;
  const opts = [['toutes', 'task.source.all'], ['forge', 'task.source.forge'], ['local', 'task.source.local']];
  box.innerHTML = opts.map(([v, k]) => `<button type="button" class="chip${filtreSource === v ? ' active' : ''}" aria-pressed="${filtreSource === v ? 'true' : 'false'}" data-task-source="${v}">${esc(tr(k))}</button>`).join('');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-task-source]');
  if (!b) return;
  filtreSource = b.dataset.taskSource;
  try { localStorage.setItem('mergerie_task_source', filtreSource); } catch { /* ignore */ }
  repartirTrancheTasks();
  renderTasks();
});
/* L'ÉTAT : tout, ce qui n'est PAS ENCORE LANCÉ, ce qui est en route, ce qui est fini. La liste se trie par date : une
   session préparée la semaine dernière et jamais lancée se retrouve sous vingt sessions terminées. « À lancer » la
   remonte d'un clic ; chaque bouton porte son compte, pour savoir s'il y a quelque chose derrière avant de cliquer.
   Trois familles, pas neuf statuts : « en cours » réunit tout ce qui a démarré et n'est pas fini (elle tourne, elle
   attend une réponse, un plan à approuver, un commit à pousser, une erreur à reprendre). Mémorisé dans le navigateur. */
const ETATS_SESSION = ['toutes', 'a_lancer', 'en_cours', 'terminees'];
let filtreEtat = 'toutes';
try { filtreEtat = localStorage.getItem('mergerie_task_etat') || 'toutes'; } catch { /* ignore */ }
if (!ETATS_SESSION.includes(filtreEtat)) filtreEtat = 'toutes';
const etatSession = (t) => (t.status === 'new' ? 'a_lancer' : ['done', 'pushed', 'unchanged'].includes(t.status) ? 'terminees' : 'en_cours');
function poserFiltreEtat(v) {
  filtreEtat = ETATS_SESSION.includes(v) ? v : 'toutes';
  try { localStorage.setItem('mergerie_task_etat', filtreEtat); } catch { /* ignore */ }
}
function renderFiltreEtat(montrer, sessions) {
  const box = $('#taskEtatFiltre');
  if (!box) return;
  box.hidden = !montrer;
  if (box.hidden) return;
  const n = { toutes: sessions.length, a_lancer: 0, en_cours: 0, terminees: 0 };
  sessions.forEach((t) => { n[etatSession(t)] += 1; });
  box.innerHTML = ETATS_SESSION.map((v) => `<button type="button" class="chip${filtreEtat === v ? ' active' : ''}" aria-pressed="${filtreEtat === v ? 'true' : 'false'}" data-task-etat="${v}">${esc(tr(`task.etat.${v}`))} <span class="task-etat-n">${n[v]}</span></button>`).join('');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-task-etat]');
  if (!b) return;
  poserFiltreEtat(b.dataset.taskEtat);
  repartirTrancheTasks();
  renderTasks();
});
/* Toujours là sous « Codage », même avec une seule source : « Dossiers locaux » est aussi le chemin vers la PREMIÈRE
   session locale (sa liste vide propose de la créer) — l'ancien onglet le donnait, il ne doit pas disparaître avec lui. */
const sourceEffective = () => filtreSource;
// La saveur que « Nouvelle session » ouvre sous Codage : les dossiers locaux si c'est la vue choisie.
const saveurNouvelleSession = () => (vueDeKind(taskKind) === 'code' && sourceEffective() === 'local' ? 'local' : vueDeKind(taskKind));
/* Le tri commun des deux sources — celui du serveur pour chacune : ce qui tourne, puis le plus récent. */
const cleTri = (t) => t.finished_at || t.created_at || '';
const triSessions = (a, b) => ((b.status === 'running') - (a.status === 'running'))
  || cleTri(b).localeCompare(cleTri(a)) || (b.id - a.id);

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
  // Une session sur dépôt, sous un filtre « Dossiers locaux » : on rend toutes les sources.
  if (filtreSource === 'local' && t.kind !== 'explore') { filtreSource = 'toutes'; try { localStorage.setItem('mergerie_task_source', 'toutes'); } catch { /* ignore */ } }
  if (filtreEtat !== 'toutes' && etatSession(t) !== filtreEtat) poserFiltreEtat('toutes');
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

// Même chose pour une session hors dépôt : la source « forge » la cachait aussi.
function revelerSessionLocale(id) {
  const t = localTasks.find((x) => x.id === Number(id));
  if (!t) return false;
  if (filtreSource === 'forge') { filtreSource = 'toutes'; try { localStorage.setItem('mergerie_task_source', 'toutes'); } catch { /* ignore */ } }
  if (filtreEtat !== 'toutes' && etatSession(t) !== filtreEtat) poserFiltreEtat('toutes');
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
  const vue = vueDeKind(taskKind);
  const isAsk = vue === 'ask';
  const isRecur = vue === 'recur';
  const el = $('#taskList');
  const openForms = (isAsk || isRecur) ? {} : captureTaskForms();
  poserVueTask();
  // La barre d'outils (bouton « Nouvelle session ») reste visible pour tous les kinds. Seule la liste change.
  el.hidden = isAsk || isRecur;
  $('#askPanel').hidden = !isAsk;
  $('#recurPanel').hidden = !isRecur;
  $('#btnNewRecurExplore').hidden = !isRecur;
  // Rangement et filtre d'auteur : des gestes de SESSION, sans objet sur un modèle.
  $('#tab-task .list-head').hidden = isRecur;
  const filtreAgent = $('#taskAgentFilterBox'); if (filtreAgent) filtreAgent.hidden = isRecur;
  if (isRecur) { const x = $('#taskOwnerFiltre'); if (x) x.hidden = true; }
  if (isAsk || isRecur) renderFiltreEtat(false, []);
  // Un lot regroupe des merge requests : il n'a rien à faire sous le codage hors dépôt
  // ni sous l'exploration, qui ne produisent pas de MR.
  const source = sourceEffective();
  // Les lots regroupent des merge requests : rien à y faire sous « Dossiers locaux ».
  $('#lotPanel').hidden = vue !== 'code' || source === 'local';
  const saveur = saveurNouvelleSession();
  $('#btnNewTaskLabel').textContent = KIND_LABEL[saveur].btn;
  $('#taskKindHint').textContent = KIND_LABEL[saveur].hint;
  renderFiltreSource(vue === 'code');
  /* Le champ de recherche est partagé par les quatre saveurs, mais son texte d'aide promettait
     « projet, branche, dossier » — trois choses qu'une question libre n'a pas. */
  const rech = $('#taskSearch');
  if (rech) rech.placeholder = tr(isAsk ? 'ask.search.ph' : 'task.search.ph');

  // « Codage » compte les deux sources : ce sont des sessions de codage.
  const counts = { code: localTasks.length, explore: 0 };
  allTasks.forEach((t) => { if (!t.local_task_id) counts[t.kind === 'explore' ? 'explore' : 'code'] += 1; });
  $('#kindCountAsk').textContent = questions.length;
  $('#kindCountCode').textContent = counts.code;
  $('#kindCountExplore').textContent = counts.explore;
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

  if (isAsk) { renderQuestions(); return; }
  if (isRecur) { renderRecurrences(); return; }

  rendreComboFiltreAgent();
  const q = taskQuery();
  /* Sous « Codage », les sessions hors dépôt s'ajoutent — sauf filtre d'agent (elles n'en ont pas) ou de source. */
  const avecLocales = vue === 'code' && !agentFiltreSessions && source !== 'forge';
  const all = allTasks
    .filter((t) => (t.kind === 'explore' ? 'explore' : 'code') === vue)
    .filter(() => !(vue === 'code' && source === 'local'))
    /* La session de validation d'une session hors dépôt vit sous elle (« Ouvrir sa session de validation ») : la liste ne
       la montre que quand on y vient par ce lien. */
    .filter((t) => !t.local_task_id || t.id === taskEpinglee)
    // Les runs d'UN agent : c'est ce que « Ses sessions » ouvre depuis sa carte.
    .filter((t) => !agentFiltreSessions || Number(t.agent_id) === Number(agentFiltreSessions))
    .concat(avecLocales ? localTasks : [])
    .sort(triSessions);
  majFiltreChantier($('#taskChantier'), $('#taskChantierBox'), all);
  const visible = all.filter(taskVisible).filter((t) => chantierFiltreAccepte($('#taskChantier').value, t.chantiers));
  reportHiddenCount(all.length - all.filter(taskVisible).length);
  // Les comptes se lisent sur ce que les AUTRES filtres laissent : « À lancer 2 » veut dire deux cartes derrière le clic.
  renderFiltreEtat(true, visible);
  const rows = visible.filter((t) => filtreEtat === 'toutes' || etatSession(t) === filtreEtat).filter((t) => taskMatches(t, q, t.dirs
    ? (t.dirs || []).flatMap((d) => [d.path, d.dir_label, d.branch]).concat(t.branch || '')
    : (t.targets || []).flatMap((x) => [x.project, x.branch])));
  if (!rows.length && q) {
    el.innerHTML = `<p class="muted">${tr('task.search.no-match', { q: esc(q) })}</p>`;
    return;
  }
  if (!rows.length && filtreEtat !== 'toutes' && visible.length) {
    // Des sessions existent, aucune dans cet état : le dire, et offrir le retour — pas l'écran « crée ta première session ».
    el.innerHTML = `<p class="muted task-etat-vide">${esc(tr(`task.etat.vide.${filtreEtat}`))} <button type="button" class="btn btn-sm" data-task-etat="toutes">${esc(tr('task.etat.tout-voir'))}</button></p>`;
    return;
  }
  if (!rows.length) {
    el.innerHTML = vue === 'code' && source === 'local'
      ? emptyState({ icon: 'bot', title: tr('local.empty.title'), text: tr('local.empty.text'),
        actions: [{ act: 'new-task', label: tr('task.kind.local.btn'), primary: true }] })
      : vue === 'code'
      ? emptyState({ icon: 'bot', title: tr('task.empty.code.title'),
        text: tr('task.empty.code.text'),
        actions: [{ act: 'new-task', label: tr('task.kind.code.btn'), primary: true }] })
      : emptyState({ icon: 'search', title: tr('task.empty.explore.title'),
        text: tr('task.empty.explore.text'),
        actions: [{ act: 'new-task', label: tr('task.kind.explore.btn'), primary: true }] });
    return;
  }

  friseHorloge();
  const rangEpingle = taskEpinglee ? rows.findIndex((t) => !t.dirs && t.id === taskEpinglee) : -1;
  if (rangEpingle >= taskLimite) taskLimite = Math.ceil((rangEpingle + 1) / TASK_TRANCHE) * TASK_TRANCHE;
  const montres = rows.slice(0, taskLimite);
  const reste = rows.length - montres.length;
  /* CARTE PAR CARTE (`morph`) : pendant qu'une session tourne, la liste se relit toutes les secondes et demie —
     seules les cartes dont le rendu a changé sont refaites, les autres gardent leur nœud et leurs écouteurs. */
  morph(el, montres.map((t) => (t.dirs ? localCard(t) : t.kind === 'explore' ? exploreCard(t) : codeCard(t))).join('')
    + (reste ? `<div class="task-plus"><button type="button" class="btn btn-sm" data-task-plus>${esc(tr('task.more', { n: Math.min(reste, TASK_TRANCHE), reste }))}</button></div>` : ''), { cles: ['task', 'local'] });
  stagger('#taskList .card');
  wirePromptToggles('#taskList');
  wireTaskActions();
  wireLocalTasks();
  restoreTaskForms(openForms);
}

document.addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('#taskList [data-task-plus]')) return;
  taskLimite += TASK_TRANCHE;
  renderTasks();
});
