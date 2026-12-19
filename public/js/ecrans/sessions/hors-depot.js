'use strict';
/* Codage hors dépôt (projets d'un répertoire local, sans git). */
/* ---------- Codage hors dépôt (projets d'un répertoire local, sans git) ----------
   Le dossier de travail n'est plus SAISI mais CHOISI : un répertoire local, puis un
   projet parmi les siens. Le chemin absolu en découle — un chemin tapé à la main est
   une faute de frappe silencieuse, découverte au milieu du traitement. */
function renderLocalRootPicker() {
  const box = $('#localRootBox');
  if (!box) return;
  if (!localRoots.length) { box.innerHTML = `<span class="muted">${esc(tr('local.no-root'))}</span>`; return; }
  const cur = localRoots.find((r) => String(r.id) === String(localRootId)) || localRoots[0];
  localRootId = String(cur.id);
  box.innerHTML = comboHtml('local-root', { value: cur.id, label: rootLabel(cur), ph: tr('git.navigate.ph.root') });
  wireCombo(box, 'local-root', () => localRoots.map((r) => ({ value: r.id, label: rootLabel(r) })));
  $('.local-root', box).addEventListener('change', (e) => {
    // Les projets sélectionnés appartenaient à l'autre répertoire : on repart à vide.
    localRootId = e.target.value; localPicks = [''];
    renderLocalDirRows();
    jetonsLocauxPoses = new Map();
    synchroniserJetonsDepots();   // les jetons de la demande désignent maintenant les projets de CE répertoire
  });
}

// Éditeur de projets de la modale (lignes ajoutables). Re-rendu à chaque ajout/retrait.
function renderLocalDirRows() {
  const box = $('#taskLocalDirRows');
  if (!box) return;
  if (!localRoots.length) { box.innerHTML = `<p class="muted">${esc(tr('local.no-root'))}</p>`; return; }
  box.innerHTML = localPicks.map((name, i) => `<div class="local-dir-row" data-row="${i}">`
    + comboHtml('local-project', { value: name, label: name, ph: tr('local.dir-ph'), wrapClass: 'local-dir' })
    + `<button type="button" class="btn btn-icon btn-sm btn-danger" data-rmdir="${i}" title="${esc(tr('local.remove-dir'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button></div>`).join('');
  // Ici on propose TOUS les sous-dossiers, git ou non : l'IA code en place, un dossier
  // sans dépôt est un cas d'usage normal de cet écran. La branche n'est qu'un repère.
  wireCombo(box, 'local-project', async () => (await localProjectsOf(localRootId))
    .map((p) => ({ value: p.name, label: p.name, hint: p.git && p.branch ? `· ${p.branch}` : '' })));
  $$('.local-project', box).forEach((h) => h.addEventListener('change', () => {
    localPicks[Number(h.closest('[data-row]').dataset.row)] = h.value;
  }));
  $$('[data-rmdir]', box).forEach((b) => b.addEventListener('click', () => {
    localPicks.splice(Number(b.dataset.rmdir), 1);
    if (!localPicks.length) localPicks = [''];
    renderLocalDirRows();
  }));
  majCaseCommune();
}
$('#taskLocalAddDir') && $('#taskLocalAddDir').addEventListener('click', () => {
  localPicks.push(''); renderLocalDirRows();
});

/* Ce que le git d'un dossier a donné : sa branche, où en est le commit, la MR ouverte, et pourquoi pas
   de MR quand Mergerie n'a pas pu la faire. Rien du tout sans branche demandée. */
/* LA BRANCHE D'UN DOSSIER, en une étiquette : « départ → travail ».
   - Lancé avec une branche de travail : d'où il est parti (`base_branch`) → la branche de la session.
   - Pas encore lancé, branche demandée : la branche où il est → celle qui sera créée (ou reprise), en pointillé.
   - Sans branche de travail : la seule branche du dépôt — figée au lancement, sinon celle où il est.
   Un dossier hors de tout dépôt git n'a rien à dire. */
function brancheDossierTag(d, t) {
  const travail = d.branch || (t && t.branch) || '';
  const aCreer = !d.branch && !!travail;
  const depart = d.branch ? (d.base_branch || '') : (d.branche_depot || '');
  if (!travail && !depart) return '';
  const cle = d.branch ? 'local.git.branch-tag-ran'
    : aCreer ? 'local.git.start-branch-tag'
      : d.branche_figee ? 'local.git.session-branch-tag' : 'local.git.current-branch-tag';
  /* Chaque nom est le chip de branche commun (`chipBranche`, `core/format.js`) : clic = copier le nom,
     ⇧-clic = la commande de récupération — exactement comme sur une ligne de l'onglet Codage. */
  const nom = (b, cls) => `<span class="${cls}">${chipBranche(b)}</span>`;
  const src = depart && depart !== travail ? nom(depart, 'sp-branche-src') : '';
  const dst = travail ? nom(travail, `sp-branche-dst${aCreer ? ' is-a-creer' : ''}`) : '';
  return `<span class="tag sp-branche-depot" title="${esc(tr(cle, { branch: travail, from: depart }))}">${svgIco('branch')} ${src}${src && dst ? '<span class="sp-branche-fleche" aria-hidden="true">→</span>' : ''}${dst}</span>`;
}

function localGitTags(d) {
  if (!d.branch) return '';
  const note = d.git_note || '';
  const noteTxt = note.startsWith('mr-error') ? tr('local.git.note.mr-error', { detail: note.replace(/^mr-error:\s*/, '') })
    : (note ? tr(`local.git.note.${note}`) : '');
  return `${d.git_status ? `<span class="tag">${esc(tr(`local.git.status.${d.git_status}`))}</span>` : ''}`
    + `${d.mr_iid ? (d.mr_url ? `<a class="tag" href="${esc(safeUrl(d.mr_url))}" target="_blank" rel="noopener noreferrer">MR !${d.mr_iid} ↗</a>` : `<span class="tag">MR !${d.mr_iid}</span>`) : ''}`
    + `${noteTxt ? `<span class="muted" title="${esc(noteTxt)}">${svgIco('alert')} ${esc(noteTxt)}</span>` : ''}`;
}

/* UN DOSSIER OÙ L'AGENT EST DÉJÀ PASSÉ : traité, ou en échec APRÈS sa passe (un push refusé). Un suivi y a un
   sens ; dans un dossier où l'agent n'a jamais rien rendu, c'est « Lancer » qu'il faut. */
function dejaTraite(d) {
  return d.status === 'done' || (d.status === 'error' && !!d.has_output);
}

/* `frise` : la frise de ce dossier (session à plusieurs dossiers), rangée dans sa ligne. */
function localDirLine(d, t, frise = '') {
  const st = TASK_STATUS[d.status] || { label: d.status, cls: '' };
  /* SUIVI DE CE DOSSIER SEUL, comme « Demander une correction » sur un projet de codage : à partir
     de deux dossiers (sur un seul, le suivi de la carte fait la même chose), sur un dossier traité —
     ou en échec : un suivi dont le push a été refusé laisse le dossier là, et il faut pouvoir repartir. */
  /* Pendant qu'un AUTRE dossier travaille aussi : le suivi part en file derrière lui, ou s'enregistre pour plus
     tard. Sur un dossier qui travaille lui-même, il se prépare seulement. */
  const enCoursIci = d.status === 'running';
  // Session commune : le bandeau de la carte suffit, aucune ligne n'est mise en avant.
  const misEnAvant = enCoursIci && !(t && t.commune);
  const suiviDossier = t && (t.dirs || []).length > 1 && (dejaTraite(d) || enCoursIci);
  // Le suivi qui a échoué ici, rejouable d'un clic — même sur une session à un seul dossier.
  const rejouer = t && d.status === 'error' && d.followup_failed;
  // Un bloc par dossier : sa ligne et ce qui s'y rattache (suivi, questions, plan), comme un projet de codage.
  return `<div class="target-bloc${misEnAvant ? ' is-running' : ''}"><div class="target-line"><span class="tag ${st.cls}">${st.label}</span>`
    + `<code class="local-dir-path">${esc(d.path)}</code>`
    + brancheDossierTag(d, t)
    + localGitTags(d)
    + `${d.last_error ? `<span class="muted" title="${esc(d.last_error)}">${svgIco('alert')}</span>` : ''}`
    + `<span class="spacer"></span>`
    /* RELANCER CE DOSSIER-LÀ. Les dossiers d'une session sont indépendants : refaire les
       quatre qui ont réussi pour rattraper le cinquième coûte quatre passes d'agent. Pas
       proposé pendant que ça tourne, ni sur un dossier qui attend une réponse. */
    + `${['new', 'done', 'error'].includes(d.status) && t && !t.commune
      ? `<button class="btn btn-sm" data-ldrun="${d.id}" data-ltask="${t.id}" title="${esc(tr('local.title.run-dir'))}"><svg class="ico ico-sm"><use href="#i-play"/></svg>${tr('task.btn.run-target')}</button>` : ''}`
    // Retour de l'agent : la seule fenêtre sur son travail quand le dossier n'a pas bougé.
    + `${d.plan_n && d.status !== 'planned' ? `<button class="btn btn-sm" data-ldplan="${d.id}" data-ltask="${d.task_id}" data-n="${d.plan_n}" title="${esc(tr('task.title.approved-plan'))}"><svg class="ico ico-sm"><use href="#i-doc"/></svg>${tr('task.btn.approved-plan')}</button>` : ''}`
    + `${d.has_output ? `<button class="btn btn-sm" data-ldout="${d.id}" data-ltask="${d.task_id}" title="${esc(tr('task.title.view-output'))}"><svg class="ico ico-sm"><use href="#i-doc"/></svg>${tr('task.btn.view-output')}</button>` : ''}`
    // Tout ce que la session a changé dans ce dossier, comme « Voir le diff » d'un projet de codage.
    + `${d.has_diff && t && d.status !== 'running' ? `<button class="btn btn-sm" data-lddiff="${d.id}" data-ltask="${t.id}" title="${esc(tr('local.title.view-diff'))}"><svg class="ico ico-sm"><use href="#i-eye"/></svg>${tr('mr.btn.diff')}</button>` : ''}`
    + `${rejouer ? `<button class="btn btn-sm" data-ldreplay="${d.id}" data-ltask="${t.id}" title="${esc(tr('local.title.replay-followup', { instruction: d.followup_failed }))}"><svg class="ico ico-sm"><use href="#i-repeat"/></svg>${tr('local.btn.replay-followup')}</button>` : ''}`
    + `${suiviDossier ? `<button class="btn btn-sm" data-ldfollow="${d.id}" title="${esc(tr('local.title.request-fix-dir', { dir: d.dir_label || d.path || '' }))}"><svg class="ico ico-sm"><use href="#i-repeat"/></svg>${tr(enCoursIci ? 'task.btn.draft-followup' : 'task.btn.request-fix')}</button>` : ''}`
    + `${t && t.commune ? '' : `${jaugeContexteHtml(d)}${resumeCmdBtn(d.resume_cmd)}`}${frise}</div>`
    + `${suiviDossier ? `<div class="mr-create followup followup-target" data-lfollowform="d${d.id}" hidden>
        <textarea class="followup-text" placeholder="${esc(tr('local.followup.ph-dir', { dir: d.dir_label || d.path || '' }))}">${esc(d.followup_draft || (d.status === 'error' ? d.followup_failed || '' : ''))}</textarea>
        ${suiviCapturesHtml()}
        ${t.status === 'running' ? autoSuiviUniteCase(d) : ''}
        <button class="btn" data-lfollowcancel="d${d.id}">${tr('ui.cancel')}</button>
        <button class="btn" data-ldfollowsave="${d.id}" data-ltask="${t.id}">${tr('task.btn.save-followup')}</button>
        ${enCoursIci ? '' : `<button class="btn btn-primary" data-lfollowsubmit="${t.id}" data-lfollowdir="${d.id}">${tr('task.btn.run-iteration')}</button>`}
      </div>` : ''}`
    + `${t ? suiviUniteBlock(d, 'ld', 'ltask', t.id) : ''}`
    /* Hors dépôt, CHAQUE DOSSIER a sa session d'agent : ses questions sont les siennes, et
       la réponse ne repart que dans celui-là. Un formulaire par dossier, donc. */
    + `${d.status === 'needs_input' && d.questions && d.questions.length && t && !t.commune
      ? questionsForm(t, d, `/local-tasks/${t.id}/dirs/${d.id}/answer`) : ''}`
    + `${d.status === 'planned' && t && !t.commune ? localPlanForm(t, d) : ''}</div>`;
}

/* SESSION COMMUNE hors dépôt, au niveau de la carte : un bandeau, une commande de reprise, un plan, un formulaire. */
function communeLocaleHtml(t) {
  const dirs = t.dirs || [];
  if (!t.commune || dirs.length < 2) return '';
  const porteuse = dirs[0];
  const resume = dirs.map((x) => x.resume_cmd).find(Boolean) || '';
  const bandeau = dirs.some((x) => x.status === 'running') ? `<div class="sp-commune-bandeau" role="status">${svgIco('bot')} ${esc(tr('local.commune.running', { n: dirs.length }))}</div>` : '';
  const questions = porteuse.status === 'needs_input' && porteuse.questions && porteuse.questions.length
    ? questionsForm(t, porteuse, `/local-tasks/${t.id}/dirs/${porteuse.id}/answer`) : '';
  return `${bandeau}${resume ? `<div class="sp-commune-reprise">${jaugeContexteHtml(porteuse)}${resumeCmdBtn(resume)}</div>` : ''}${questions}${porteuse.status === 'planned' ? localPlanForm(t, porteuse) : ''}`;
}

/* LE PLAN À APPROUVER d'un dossier (« Planifier d'abord ») — le pendant de `planForm` sur dépôt : lire le
   plan, écrire des retours, puis « Régénérer le plan » (les retours repartent dans la session du dossier)
   ou « Approuver et coder » (avec la remarque, s'il y en a une). */
function localPlanForm(t, d) {
  // Déjà approuvé, en attente de son tour : plus de bouton — un second clic remettrait le travail en file.
  if (d.approbation_en_file) return planApprouveEnFileHtml();
  return `<div class="mr-create followup plan-approve" data-lplanform="${d.id}">
    <button type="button" class="btn btn-sm" data-ldout="${d.id}" data-ltask="${t.id}"><svg class="ico ico-sm"><use href="#i-doc"/></svg>${esc(tr('task.btn.read-plan'))}</button>
    <textarea class="plan-remark" placeholder="${esc(tr('task.plan.remark-ph'))}"></textarea>
    <div class="plan-actions">
      <button type="button" class="btn" data-ldplanrevise="${d.id}" data-ltask="${t.id}" title="${esc(tr('task.title.revise-plan'))}"><svg class="ico ico-sm"><use href="#i-repeat"/></svg>${esc(tr('task.btn.revise-plan'))}</button>
      <button type="button" class="btn btn-primary" data-ldplanok="${d.id}" data-ltask="${t.id}" title="${esc(tr('task.title.approve-plan'))}"><svg class="ico ico-sm"><use href="#i-play"/></svg>${esc(tr('task.btn.approve-plan'))}</button>
    </div>
  </div>`;
}

/* LA CHAÎNE DE VALIDATION d'une session hors dépôt : elle tourne sur sa session de validation (Codage), créée à la
   première passe poussée. Ici, son état et la porte vers elle — ou « pas encore lancée » tant que rien n'est poussé. */
function chaineLocaleHtml(t) {
  if (!t.verify_chain) return '';
  const v = t.validation;
  const etat = v && v.status ? tr(`task.chaine.status.${v.status}`) : tr('local.chaine.pending');
  /* Ce que la chaîne a corrigé et poussé, que le dossier n'a pas encore : récupéré seul en avance rapide quand le
     dossier le permet, sinon ici, d'un clic — la raison du refus revient en toast. */
  const retard = (v && v.a_recuperer) || [];
  const recuperer = retard.length ? `<div class="task-chaine-pull">
      <span>${svgIco('alert')} ${esc(tr('local.chaine.pull.pending', { n: retard.length, count: retard.length, dirs: retard.map((x) => x.label).join(', ') }))}</span>
      <button type="button" class="btn btn-sm btn-primary" data-lchaine-pull="${t.id}" title="${esc(tr('local.chaine.pull.title'))}">${svgIco('download')} ${esc(tr('local.chaine.pull.btn'))}</button>
    </div>` : '';
  return `<div class="task-chaine-local${v && v.status ? ` is-${esc(v.status)}` : ''}" data-chaine-locale="${t.id}">
    <span>${esc(etat)}</span>
    ${v ? `<button type="button" class="btn btn-sm" data-lchaine-open="${v.task_id}">${svgIco('external')} ${esc(tr('local.chaine.open'))}</button>` : ''}
  </div>${recuperer}`;
}

function localCard(t) {
  const st = TASK_STATUS[t.status] || { label: t.status, cls: '' };
  const canRun = ['new', 'error', 'done', 'planned'].includes(t.status);
  // Une correction n'a de sens que sur un dossier DÉJÀ traité : sinon il n'y a rien à corriger.
  /* … ou sur une session QUI TOURNE : là on ne corrige pas, on prépare. La remarque se voit
     pendant le travail, pas vingt minutes après. */
  const enCours = t.status === 'running';
  const canFollow = enCours || (canRun && (t.dirs || []).some(dejaTraite));
  const n = (t.dirs || []).length;
  return `<div class="card task-row${t.hidden ? ' is-hidden' : ''}" data-local="${t.id}">
    <div style="min-width:0;flex:1">
      <div class="title">
        <span class="tag ${st.cls}">${st.label}</span>
        <span class="task-projects">${tr('local.dirs-count', { n, count: n })}</span>${t.commune && n > 1 ? `<span class="tag sp-tag-commune" title="${esc(tr('local.badge.commune-tip'))}">${svgIco('bot')} ${esc(tr('task.badge.commune'))}</span>` : ''}${t.cli_name ? `<span class="tag task-cli" title="${esc(tr('task.card.cli'))}">${svgIco('bot')} ${esc(t.cli_name)}</span>` : ''}${badgeProgrammation(t, 'l')}${chantierPastillesHtml(t.chantiers)}${t.workspace_decisions_sent ? `<span class="tag" title="${esc(tr('chantier.ui.transmises-titre'))}">${esc(tr('chantier.ui.transmises', { n: t.workspace_decisions_sent, count: t.workspace_decisions_sent }))}</span>` : ''}${shareMark(t)}
        <span class="task-date" title="${tr('task.created-at')}" data-when="${esc(t.created_at || '')}">${esc(fmtDateTime(t.created_at))}</span>
      </div>
      ${libelleBlock(t, 'local')}
      ${promptBlock(t.prompt)}
      ${chapeauCarte(t)}
      ${coutCarte(t)}${badgeTodoAttente(t)}
      ${/* Plusieurs dossiers : chacun porte sa frise sur sa ligne ; ici, l'étape en cours et « Continuer ». */''}
      ${friseHtml({ id: t.id, kind: 'local', workflow: t.workflow }, { commun: n > 1 })}
      ${chaineLocaleHtml(t)}
      ${toggleProjetsHtml('local', t.id, n)}
      ${communeLocaleHtml(t)}
      <div class="targets"${projetsVisibles('local', t.id, n) ? '' : ' hidden'}>${(t.dirs || []).map((d) => localDirLine(d, t, n > 1 ? friseHtml({ id: t.id, kind: 'local', workflow: t.workflow }, { cible: d.id }) : '')).join('')}</div>
      ${suiviBlock(t, 'l')}
      <div class="mr-create followup" data-lfollowform="${t.id}" hidden>
        <textarea class="followup-text" placeholder="${esc(tr('local.followup.ph'))}">${esc(t.followup_draft || '')}</textarea>
        ${suiviCapturesHtml()}
        ${autoSuiviCase(t)}
        <button class="btn" data-lfollowcancel="${t.id}">${tr('ui.cancel')}</button>
        <button class="btn" data-lfollowsave="${t.id}">${tr('task.btn.save-followup')}</button>
        ${enCours ? '' : `<button class="btn btn-primary" data-lfollowsubmit="${t.id}">${tr('task.btn.run-iteration')}</button>`}
      </div>
    </div>
    ${taskActions([
    canRun ? `<button class="btn" data-lrun="${t.id}" title="${esc(tr('local.run-title'))}"><svg class="ico"><use href="#i-play"/></svg>${t.status === 'new' ? tr('local.run-short') : tr('task.btn.rerun')}</button>` : '',
    /* Ne refaire QUE ce qui a cassé — le geste d'après un échec partiel. Proposé seulement
       s'il y a de quoi : un bouton qui relancerait zéro dossier n'apprend rien. */
    /* CONVERGER, comme sur dépôt : il faut une branche — c'est elle qui part sur la forge. */
    canRun && t.branch
      ? `<button class="btn" data-lconverge="${t.id}" data-branch="${esc(t.branch)}" title="${esc(tr('local.title.converge'))}"><svg class="ico"><use href="#i-zap"/></svg>${tr('report.btn.converge')}</button>` : '',
    canRun && (t.dirs || []).some((d) => d.status === 'error')
      ? `<button class="btn" data-lrunfailed="${t.id}" title="${esc(tr('local.title.run-failed'))}"><svg class="ico"><use href="#i-repeat"/></svg>${tr('task.btn.rerun-failed')}</button>` : '',
    /* Le retour de l'agent au niveau de la SESSION : les boutons par dossier existent aussi,
       mais ils vivent dans la liste repliée — et c'est « qu'a fait l'IA ? » qu'on se demande
       en regardant la carte, pas « qu'a-t-elle fait dans ce dossier-là ». */
    (t.dirs || []).some((d) => d.has_output)
      ? `<button class="btn" data-lout="${t.id}" title="${esc(tr('task.title.view-output'))}"><svg class="ico"><use href="#i-doc"/></svg>${tr('task.btn.view-output')}</button>` : '',
    canFollow ? followBtn(t, 'lfollow', 'local.followup.title') : '',
    // Les suivis enregistrés sur les dossiers, tous d'un geste : un job par dossier, en file.
    (() => {
      const n = (t.dirs || []).filter((d) => d.followup_draft).length;
      return n ? `<button class="btn" data-lunitsend="${t.id}" title="${esc(tr('task.title.send-unit-followups'))}"><svg class="ico"><use href="#i-repeat"/></svg>${tr('task.btn.send-unit-followups', { n })}</button>` : '';
    })(),
  ], [
    `<button class="btn btn-icon btn-sm" data-ledit="${t.id}" title="${esc(tr('local.edit-title'))}"><svg class="ico"><use href="#i-edit"/></svg></button>`,
    `<button class="btn btn-icon btn-sm" data-lcopy="${t.id}" title="${esc(tr('local.title.duplicate'))}"><svg class="ico"><use href="#i-copy"/></svg></button>`,
    // Rejouer (`rejeu.js`) : seulement quand un dossier est un dépôt git dont on connaît le commit de départ.
    rejouable(t.dirs)
      ? `<button class="btn btn-icon btn-sm" data-lreplay="${t.id}" title="${esc(tr('local.title.replay'))}"><svg class="ico"><use href="#i-refresh"/></svg></button>` : '',
    shareBtn('local', t),
    hideBtn('local', t),
    estAMoi(t) ? `<button class="btn btn-icon btn-sm btn-danger" data-ldel="${t.id}" title="${esc(tr('local.remove'))}"><svg class="ico"><use href="#i-close"/></svg></button>` : '',
  ])}
    ${t.last_error ? errorBox(t.last_error, null, null, t.id) : ''}
  </div>`;
}

function renderLocalTasks() {
  const el = $('#localList');
  const ouverts = captureTaskForms('#localList');
  const q = taskQuery();
  majFiltreChantier($('#taskChantier'), $('#taskChantierBox'), localTasks);
  const visible = localTasks.filter(taskVisible).filter((t) => chantierFiltreAccepte($('#taskChantier').value, t.chantiers));
  reportHiddenCount(localTasks.length - localTasks.filter(taskVisible).length);
  const shown = visible.filter((t) => taskMatches(t, q, (t.dirs || []).map((d) => d.path)));
  if (!shown.length && q) {
    el.innerHTML = `<p class="muted">${tr('task.search.no-match', { q: esc(q) })}</p>`;
    return;
  }
  if (!localTasks.length) {
    el.innerHTML = emptyState({ icon: 'bot', title: tr('local.empty.title'), text: tr('local.empty.text'),
      actions: [{ act: 'new-task', label: tr('task.kind.local.btn'), primary: true }] });
    return;
  }
  friseHorloge();
  el.innerHTML = shown.map(localCard).join('');
  restoreTaskForms(ouverts, '#localList');
  stagger('#localList .card');
  wirePromptToggles('#localList');
  /* Le codage hors dépôt a sa propre liste : `wireTaskActions` ne porte que sur `#taskList`,
     le repli doit donc être câblé ici aussi. */
  $$('#localList [data-tfold]').forEach((b) => b.addEventListener('click', () => basculerProjets(b.dataset.tfold)));
  $$('#localList [data-lchaine-open]').forEach((b) => b.addEventListener('click', () => ouvrirSession(Number(b.dataset.lchaineOpen), 'code')));
  $$('#localList [data-lchaine-pull]').forEach((b) => b.addEventListener('click', () => {
    busy(b, () => api(`/local-tasks/${b.dataset.lchainePull}/chaine/recuperer`, { method: 'POST' }))
      .then((r) => {
        const refus = (r.dossiers || []).filter((d) => !d.ok);
        if (!refus.length) toast(tr('local.chaine.pull.done'));
        else toast(refus.map((d) => `${d.label} : ${tr(`local.chaine.pull.why.${d.raison}`)}`).join(' · '), true);
        loadTasks();
      })
      .catch((e) => toast(explainError(e.message), true));
  }));
  $$('#localList [data-lrun]').forEach((b) => b.addEventListener('click', async () => {
    const t2 = localTasks.find((x) => String(x.id) === b.dataset.lrun);
    if (!await confirmerRelance(t2 && t2.status !== 'new')) return;
    busy(b, () => api(`/local-tasks/${b.dataset.lrun}/run`, { method: 'POST' }))
      .then(() => { toast(tr('local.started')); loadTasks(); refreshStatus(); })
      .catch((e) => toast(explainError(e.message), true));
  }));
  /* RELANCE CIBLÉE. Les dossiers d'une session sont indépendants : refaire les quatre qui ont
     réussi pour rattraper le cinquième coûte quatre passes d'agent pour rien. Même
     confirmation que la relance complète — une relance est une relance. */
  $$('#localList [data-ldrun]').forEach((b) => b.addEventListener('click', async () => {
    const t2 = localTasks.find((x) => String(x.id) === b.dataset.ltask);
    const d = ((t2 && t2.dirs) || []).find((x) => String(x.id) === b.dataset.ldrun);
    if (!await confirmerRelance(d && d.status !== 'new')) return;
    busy(b, () => api(`/local-tasks/${b.dataset.ltask}/run`, { method: 'POST', body: { dirs: [Number(b.dataset.ldrun)] } }))
      .then(() => { toast(tr('local.started')); loadTasks(); refreshStatus(); })
      .catch((e) => toast(explainError(e.message), true));
  }));
  $$('#localList [data-ldfollowsave]').forEach((b) => b.addEventListener('click',
    () => enregistrerSuivi(b, `/local-tasks/${b.dataset.ltask}/dirs/${b.dataset.ldfollowsave}/followup-draft`)));
  $$('#localList [data-ldfollowedit]').forEach((b) => b.addEventListener('click', () => {
    const form = $(`#localList .followup[data-lfollowform="d${b.dataset.ldfollowedit}"]`);
    if (form) { form.hidden = false; form.querySelector('.followup-text').focus(); }
  }));
  $$('#localList [data-ldfollowdrop]').forEach((b) => b.addEventListener('click',
    () => supprimerSuivi(b, `/local-tasks/${b.dataset.ltask}/dirs/${b.dataset.ldfollowdrop}/followup-draft`)));
  $$('#localList [data-ldfollowsend]').forEach((b) => b.addEventListener('click',
    () => envoyerSuivisUnites(b, `/local-tasks/${b.dataset.ltask}/followup-drafts/send`, { dirs: [Number(b.dataset.ldfollowsend)] })));
  $$('#localList [data-lunitsend]').forEach((b) => b.addEventListener('click',
    () => envoyerSuivisUnites(b, `/local-tasks/${b.dataset.lunitsend}/followup-drafts/send`)));
  $$('#localList [data-ldreplay]').forEach((b) => b.addEventListener('click', () => {
    busy(b, () => api(`/local-tasks/${b.dataset.ltask}/dirs/${b.dataset.ldreplay}/followup/replay`, { method: 'POST' }))
      .then(() => { toast(tr('local.started')); loadTasks(); refreshStatus(); })
      .catch((e) => toast(explainError(e.message), true));
  }));
  // Le plan d'un dossier : approuvé (la remarque part avec), ou renvoyé avec des retours — requis.
  $$('#localList [data-ldplanok], #localList [data-ldplanrevise]').forEach((b) => b.addEventListener('click', () => {
    const reviser = !!b.dataset.ldplanrevise;
    const form = b.closest('[data-lplanform]');
    const instruction = form ? form.querySelector('.plan-remark').value.trim() : '';
    if (reviser && !instruction) { toast(tr('err.plan-retours-requis'), true); if (form) form.querySelector('.plan-remark').focus(); return; }
    const dir = Number(b.dataset.ldplanok || b.dataset.ldplanrevise);
    busy(b, () => api(`/local-tasks/${b.dataset.ltask}/${reviser ? 'revise-plan' : 'approve-plan'}`, { method: 'POST', body: { dirs: [dir], instruction } }))
      .then(() => { toast(tr(reviser ? 'toast.plan-revise' : 'toast.plan-approuve')); loadTasks(); refreshStatus(); })
      .catch((e) => toast(explainError(e.message), true));
  }));
  $$('#localList [data-lconverge]').forEach((b) => b.addEventListener('click',
    () => openConvergeModal({ type: 'local', id: Number(b.dataset.lconverge), branch: b.dataset.branch || '' })));
  $$('#localList [data-lrunfailed]').forEach((b) => b.addEventListener('click', async () => {
    const t2 = localTasks.find((x) => String(x.id) === b.dataset.lrunfailed);
    const dirs = ((t2 && t2.dirs) || []).filter((d) => d.status === 'error').map((d) => d.id);
    if (!dirs.length || !await confirmerRelance(true)) return;
    busy(b, () => api(`/local-tasks/${b.dataset.lrunfailed}/run`, { method: 'POST', body: { dirs } }))
      .then(() => { toast(tr('local.started')); loadTasks(); refreshStatus(); })
      .catch((e) => toast(explainError(e.message), true));
  }));
  $$('#localList [data-lddiff]').forEach((b) => b.addEventListener('click',
    () => openLocalDirDiff(b.dataset.ltask, b.dataset.lddiff)));
  $$('#localList [data-ldout]').forEach((b) => b.addEventListener('click',
    () => openLocalDirOutput(b.dataset.ltask, b.dataset.ldout)));
  $$('#localList [data-ldplan]').forEach((b) => b.addEventListener('click',
    () => openPasses(`/local-tasks/${b.dataset.ltask}/dirs/${b.dataset.ldplan}`, b.dataset.n)));
  // Depuis la carte : on ouvre le premier dossier ayant un retour, les autres sont au sélecteur.
  $$('#localList [data-lout]').forEach((b) => b.addEventListener('click', () => {
    const t = localTasks.find((x) => String(x.id) === b.dataset.lout);
    const premier = ((t && t.dirs) || []).find((d) => d.output_path);
    if (premier) openLocalDirOutput(b.dataset.lout, premier.id);
  }));
  // Itération sur la MÊME session : le formulaire se déplie sous les dossiers.
  $$('#localList [data-lfollow]').forEach((b) => b.addEventListener('click', () => {
    const form = $(`#localList .followup[data-lfollowform="${b.dataset.lfollow}"]`);
    if (form) { form.hidden = false; form.querySelector('.followup-text').focus(); }
  }));
  $$('#localList [data-ldfollow]').forEach((b) => b.addEventListener('click', () => {
    const form = $(`#localList .followup[data-lfollowform="d${b.dataset.ldfollow}"]`);
    if (form) { form.hidden = false; form.querySelector('.followup-text').focus(); }
  }));
  $$('#localList [data-lfollowcancel]').forEach((b) => b.addEventListener('click', () => {
    const form = $(`#localList .followup[data-lfollowform="${b.dataset.lfollowcancel}"]`);
    if (form) form.hidden = true;
  }));
  $$('#localList [data-lfollowsubmit]').forEach((b) => b.addEventListener('click', async () => {
    const form = b.closest('.followup');
    const field = form.querySelector('.followup-text');
    const instruction = field.value.trim();
    if (!instruction) return;
    const dossier = b.dataset.lfollowdir;
    const cle = cleFormSuivi(form);
    const images = suiviImages.get(cle) || [];
    try {
      await busy(b, () => api(`/local-tasks/${b.dataset.lfollowsubmit}/followup`, {
        method: 'POST',
        body: { instruction, ...(dossier ? { dirs: [Number(dossier)] } : {}), ...(images.length ? { files: images } : {}) },
      }));
      suiviImages.delete(cle);
      field.value = '';
      form.hidden = true;
      toast(tr('local.started')); refreshStatus();
    } catch (e) { toast(explainError(e.message), true); }
  }));
  // Suivi préparé pendant que la session tourne : enregistré ici, envoyé plus tard, par nous.
  $$('#localList [data-lfollowsave]').forEach((b) => b.addEventListener('click',
    () => enregistrerSuivi(b, `/local-tasks/${b.dataset.lfollowsave}/followup-draft`)));
  $$('#localList [data-lunschedule]').forEach((b) => b.addEventListener('click',
    () => annulerProgrammation(b, `/local-tasks/${b.dataset.lunschedule}/schedule`)));
  $$('#localList [data-lfollowedit]').forEach((b) => b.addEventListener('click', () => {
    const form = $(`#localList .followup[data-lfollowform="${b.dataset.lfollowedit}"]`);
    if (form) { form.hidden = false; form.querySelector('.followup-text').focus(); }
  }));
  $$('#localList [data-lfollowdrop]').forEach((b) => b.addEventListener('click',
    () => supprimerSuivi(b, `/local-tasks/${b.dataset.lfollowdrop}/followup-draft`)));
  $$('#localList [data-lfollowsend]').forEach((b) => b.addEventListener('click',
    () => envoyerSuivi(b, `/local-tasks/${b.dataset.lfollowsend}/followup`)));
  $$('#localList [data-ledit]').forEach((b) => b.addEventListener('click',
    () => openLocalTaskEdit(Number(b.dataset.ledit)).catch((e) => toast(explainError(e.message), true))));
  $$('#localList [data-lcopy]').forEach((b) => b.addEventListener('click',
    () => dupliquerLocalTask(Number(b.dataset.lcopy)).catch((e) => toast(explainError(e.message), true))));
  $$('#localList [data-lreplay]').forEach((b) => b.addEventListener('click',
    () => rejouerLocalTask(Number(b.dataset.lreplay)).catch((e) => toast(explainError(e.message), true))));
  $$('#localList [data-ldel]').forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmDialog({ text: tr('local.confirm-delete'), confirmLabel: tr('ui.delete') })) return;
    try { await api(`/local-tasks/${b.dataset.ldel}`, { method: 'DELETE' }); toast(tr('local.deleted')); loadTasks(); }
    catch (e) { toast(explainError(e.message), true); }
  }));
}
