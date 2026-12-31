'use strict';
/* La carte d'une session : partager, qui a partagé, A22 renommer, reprendre le rapport. */
// @expose auteurPartage, estDeplie, partageEtMoi
/* PARTAGER OU NON CETTE SESSION, depuis sa carte. Le bouton n'apparaît qu'en mode partagé et
   qu'à son AUTEUR : la session d'un collègue se range, elle ne se retire pas du dépôt.
   `partageEtMoi` est rempli une fois par `partageActif()` ; tant qu'il ne l'est pas, on ne rend
   rien plutôt que de faire clignoter un bouton qui disparaîtrait. */
let partageEtMoi = null;
function shareBtn(scope, t) {
  if (!partageEtMoi || !partageEtMoi.partage) return '';
  if (t.author && partageEtMoi.name && t.author !== partageEtMoi.name) return '';
  const on = t.shared ? 1 : 0;
  return `<button class="btn btn-icon btn-sm${on ? ' active' : ''}" data-share="${t.id}" data-scope="${scope}" data-on="${on}"`
    + ` title="${esc(tr(on ? 'session.unshare' : 'session.share'))}">`
    + `<svg class="ico"><use href="#i-users"/></svg></button>`;
}
/* QUI A PARTAGÉ. Tout objet qu'on a choisi de partager (session, question, page, todo) dit par
   qui : l'auteur est celui qui a commité son fichier, donc connu dès la première synchro. Avant
   elle, l'objet n'est parti de nulle part ailleurs que d'ici : c'est « moi ». */
function texteAuteurPartage(o) {
  if (!o || !(o.shared || o.author)) return '';
  const moi = partageEtMoi && partageEtMoi.name;
  return o.author && o.author !== moi ? tr('shared.by', { who: o.author }) : tr('shared.by-me');
}
const auteurPartage = (o) => {
  const txt = texteAuteurPartage(o);
  return txt ? ` <span class="auteur-partage muted">${esc(txt)}</span>` : '';
};
/* LA SESSION D'UN COLLÈGUE : reçue du dépôt partagé, son agent tourne sur SON poste. Le serveur le dit
   pour une session de codage (`reprise.reason` vaut `mine` quand elle est à moi) ; pour les autres
   saveurs, l'auteur du fichier tranche. Tant que `partageEtMoi` n'est pas chargé, rien n'est étranger. */
function sessionEtrangere(t, tg) {
  const e = tg && tg.reprise;
  if (e && e.reason === 'mine') return false;
  if (e && (e.ok || (e.reason && e.reason !== 'kind'))) return true;
  return !!(t && t.author && partageEtMoi && partageEtMoi.name && t.author !== partageEtMoi.name);
}
/* …et le pictogramme qui dit, sans cliquer, que cette session est chez tout le monde. */
const shareMark = (t) => (t.shared
  ? ` <span class="note-partagee" title="${esc(tr('session.shared-mark'))}">${svgIco('users')}</span>` : '');
/* La session d'un collègue ne se supprime pas : on la range. Le serveur refuse de toute façon
   (403), mais proposer un bouton qui refuse est une promesse qu'on ne tient pas. */
const estAMoi = (t) => !t.author || !partageEtMoi || !partageEtMoi.name || t.author === partageEtMoi.name;
/* SEUL SON AUTEUR PILOTE UNE SESSION : lancer, relancer, suivi, plan, push, merge request, merge, édition — l'agent
   et la branche vivent sur SON poste. Chez un collègue la carte se lit, se discute (le fil), se range, se copie et
   se reprend ; le serveur refuse le reste (`middleware/pilote.js`), donc aucun de ces boutons n'y est proposé. */
const jePilote = (t) => estAMoi(t);

/* « DEMANDER À UN COLLÈGUE ». Une session arrêtée sur une question ou sur un plan attend quelqu'un : son auteur peut
   dire QUI. La ligne a trois visages — le bouton (ma session, personne de désigné, une équipe existe), « Demandé à
   Malik » avec de quoi retirer (chez l'auteur), et « Claire te demande » chez la personne désignée, où la session
   est aussi en tête de « À faire ». Rien hors attente : la demande s'efface quand la session repart. */
function demandeCarte(t) {
  const attend = (x) => ['needs_input', 'planned'].includes(x.status);
  if (!t) return '';
  if (!(attend(t) || (t.targets || []).some(attend))) {
    const b = discussionBtn(t);
    return b ? `<p class="task-demande" data-demande="discussion">${b}</p>` : '';
  }
  const moi = partageEtMoi && partageEtMoi.name;
  const mot = t.asked_note ? ` — <span class="task-demande-mot">${esc(t.asked_note)}</span>` : '';
  if (t.asked_to && moi && t.asked_to === moi) {
    return `<p class="task-demande task-demande-moi" data-demande="pour-moi">${svgIco('users')}<span><strong>${esc(tr('task.ask.for-me', { who: t.asked_by || '?' }))}</strong>${mot}</span><span class="muted">${esc(tr('task.ask.answer-here'))}</span></p>`;
  }
  if (t.asked_to) {
    return `<p class="task-demande" data-demande="posee">${svgIco('users')}<span>${esc(tr('task.ask.asked', { who: t.asked_to }))}${mot}</span>${estAMoi(t)
      ? `<button type="button" class="btn btn-sm btn-ghost" data-demander-retirer="${t.id}">${esc(tr('task.ask.withdraw'))}</button>` : ''}</p>`;
  }
  if (!partageEtMoi || !partageEtMoi.partage || !estAMoi(t)) return '';
  /* LE FIL OUVERT PORTE DÉJÀ LA DEMANDE (« Demander l'avis de l'équipe ») : deux boutons pour le même geste, à dix
     lignes d'écart, faisaient hésiter sur lequel « compte ». Celui-ci reste l'entrée quand il n'y a pas de fil. */
  if (t.fil && t.fil.ouvert) return '';
  return `<p class="task-demande" data-demande="libre"><button type="button" class="btn btn-sm" data-demander="${t.id}" title="${esc(tr('task.ask.title'))}">${svgIco('users')}${esc(tr('task.ask.btn'))}</button>${discussionBtn(t)}</p>`;
}
/* « OUVRIR LA DISCUSSION » : sur une session à moi (codage ou exploration) DÉJÀ PARTAGÉE dont le fil n'est pas encore
   ouvert, quel que soit son état — on peut vouloir un avis sur un plan déjà généré. Pas sur une session privée : le
   bouton serait sur toutes les cartes ; on la partage d'abord. Le fil lui-même : `fil.js`. */
function discussionBtn(t) {
  if (!partageEtMoi || !partageEtMoi.partage || !estAMoi(t) || !t.shared || !t.fil || t.fil.ouvert || t.local_task_id) return '';
  return `<button type="button" class="btn btn-sm" data-fil-ouvrir="${t.id}" title="${esc(tr('task.fil.ouvrir-titre'))}">${svgIco('users')}${esc(tr('task.fil.ouvrir'))}</button>`;
}
document.addEventListener('click', async (e) => {
  const retirer = e.target.closest('[data-demander-retirer]');
  if (retirer) {
    try { await busy(retirer, () => api(`/tasks/${retirer.dataset.demanderRetirer}/demander`, { method: 'POST', body: { a: '' } })); loadTasks(); refreshStatus(); }
    catch (err) { toast(explainError(err.message), true); }
    return;
  }
  const b = e.target.closest('[data-demander]');
  if (!b) return;
  let noms = [];
  try { noms = (await api('/equipe/collegues')).collegues || []; } catch (err) { toast(explainError(err.message), true); return; }
  if (!noms.length) { toast(tr('task.ask.nobody'), true); return; }
  const ok = await confirmDialog({
    title: tr('task.ask.btn'),
    html: `<p class="muted">${esc(tr('task.ask.explain'))}</p>
      <label class="demander-champ"><span>${esc(tr('task.ask.who'))}</span>
        <select id="demanderQui">${noms.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>
      <label class="demander-champ"><span>${esc(tr('task.ask.note'))}</span>
        <textarea id="demanderNote" rows="2" maxlength="500" placeholder="${esc(tr('task.ask.note-ph'))}"></textarea></label>`,
    confirmLabel: tr('task.ask.send'),
    danger: false,
  });
  if (!ok) return;
  // Les champs vivent dans le corps de la confirmation, encore dans la page une fois refermée.
  const a = ($('#demanderQui') || {}).value || '';
  const note = ($('#demanderNote') || {}).value || '';
  try {
    await api(`/tasks/${b.dataset.demander}/demander`, { method: 'POST', body: { a, note } });
    toast(tr('task.ask.done', { who: a }));
    loadTasks(); refreshStatus();
  } catch (err) { toast(explainError(err.message), true); }
});

function taskActions(work, meta) {
  const w = work.filter(Boolean).join('');
  const m = meta.filter(Boolean).join('');
  return `<div class="task-actions">${w ? `<div class="ta-work">${w}</div>` : ''}${m ? `<div class="ta-meta">${m}</div>` : ''}</div>`;
}

// En-tête commun : statut, date de création, prompt.
/* Le libellé passe AVANT le prompt et le domine visuellement : c'est lui qu'on parcourt des
   yeux. Le prompt reste dessous — il dit ce qu'il faut faire, le libellé dit de quoi il s'agit. */
/* A22 — LE LIBELLÉ SE RENOMME SUR PLACE. Il fallait ouvrir la modale d'édition entière —
   prompt, dépôts, branches, cases — pour corriger trois mots d'un nom de session. Même geste
   que le nom d'une itération : Entrée valide, Échap renonce, le champ remplace le texte.
   Une session SANS libellé porte le bouton quand même : c'est là qu'on lui en donne un. */
const libelleBlock = (t, scope = 'task') => `<div class="task-label${t.label ? '' : ' muted'}">`
  + `<span class="task-label-txt">${esc(t.label || tr('task.label.none'))}</span>`
  + `<button type="button" class="task-label-edit" data-label-edit="${t.id}" data-label-scope="${esc(scope)}"`
  + ` title="${esc(tr('task.label.rename'))}">${svgIco('edit')}</button></div>`;

/* Le renommage, pour les trois saveurs qui ont un libellé (session, hors dépôt, question) :
   chacune a sa route, mais le geste est le même — d'où une seule fonction. */
const ROUTE_LIBELLE = { task: (id) => `/tasks/${id}`, local: (id) => `/local-tasks/${id}`, ask: (id) => `/questions/${id}` };
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-label-edit]');
  if (!b) return;
  const bloc = b.closest('.task-label');
  if (bloc.querySelector('input')) return;
  const txt = bloc.querySelector('.task-label-txt');
  const actuel = bloc.classList.contains('muted') ? '' : txt.textContent;
  const champ = document.createElement('input');
  champ.className = 'task-label-input';
  champ.value = actuel;
  champ.maxLength = 120;
  champ.placeholder = tr('task.ph.label');
  txt.hidden = true;
  bloc.insertBefore(champ, b);
  champ.focus(); champ.select();

  let fini = false;
  const finir = async (garder) => {
    if (fini) return;
    fini = true;
    const valeur = champ.value.trim();
    champ.remove();
    txt.hidden = false;
    if (!garder || valeur === actuel.trim()) return;
    const route = (ROUTE_LIBELLE[b.dataset.labelScope] || ROUTE_LIBELLE.task)(b.dataset.labelEdit);
    try { await api(route, { method: 'PUT', body: { label: valeur } }); loadTasks(); }
    catch (err) { toast(explainError(err.message), true); }
  };
  champ.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); finir(true); }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finir(false); }
  });
  champ.addEventListener('blur', () => finir(true));
});

function taskHead(t) {
  const st = TASK_STATUS[t.status] || { label: t.status, cls: '' };
  const nb = (t.targets || []).length;
  return `<div class="title">
      <span class="tag ${st.cls}">${st.label}</span>
      <span class="task-projects">${tr('task.projects', { n: nb, count: nb })}</span>
      ${t.commune && nb > 1 ? `<span class="tag sp-tag-commune" title="${esc(tr('task.badge.commune-tip'))}">${svgIco('bot')} ${esc(tr('task.badge.commune'))}</span>` : ''}
      ${t.agent_name ? `<span class="tag tag-agent" title="${esc(tr('agents.card.ran-by'))}">${svgIco('zap')} ${esc(t.agent_name)}</span>` : ''}
      ${t.cli_name ? `<span class="tag task-cli" title="${esc(tr('task.card.cli'))}">${svgIco('bot')} ${esc(t.cli_name)}</span>` : ''}
      ${t.spec_key ? `<button type="button" class="tag task-spec" data-spec-open="${esc(t.spec_key)}" title="${esc(tr('task.card.spec-title', { key: t.spec_key }))}">${svgIco('tag')} ${esc(tr('task.card.spec', { key: t.spec_key }))}</button>` : ''}
      ${/* Le ticket connu de la session (création, spec, branche ou MR) : un lien vers Jira, rien sans URL configurée. */''}
      ${t.ticket_url && t.ticket_key ? `<a class="tag task-jira" href="${esc(safeUrl(t.ticket_url))}" target="_blank" rel="noopener noreferrer" title="${esc(tr('mr.link.ticket-title'))}">${svgIco('tag')} ${esc(t.ticket_key)} ↗</a>` : ''}
      ${t.triggered_by === 'schedule' ? `<span class="tag" title="${esc(tr('agents.card.by-schedule'))}">${svgIco('clock')}</span>` : ''}
      ${badgeProgrammation(t, '')}${badgeRecurrence(t)}${plBadgeSession(t)}${chantierPastillesHtml(t.chantiers)}${t.workspace_decisions_sent ? `<span class="tag" title="${esc(tr('chantier.ui.transmises-titre'))}">${esc(tr('chantier.ui.transmises', { n: t.workspace_decisions_sent, count: t.workspace_decisions_sent }))}</span>` : ''}
      ${/* La session de validation d'une session hors dépôt : la porte retour vers elle. */''}
      ${t.local_task_id ? `<button type="button" class="tag task-validation-locale" data-local-origine="${t.local_task_id}" title="${esc(tr('task.chaine.local-open'))}">${svgIco('doc')} ${esc(tr('task.chaine.local-of', { id: t.local_task_id }))}</button>` : ''}
      ${/* Chez tout le monde, ou à soi : la question se pose d'un coup d'œil, comme pour une
            page de notes. Le pictogramme est le même — c'est le même geste. */''}
      ${shareMark(t)}${tagReprise(t)}
      ${t.auto_push && t.kind !== 'explore' ? '<span class="tag">auto-push</span>' : ''}
      <span class="task-date" title="${tr('task.created-at')}" data-when="${esc(t.created_at || '')}">${esc(fmtDateTime(t.created_at))}</span>
    </div>
    ${libelleBlock(t)}
    ${/* La session de validation d'une session hors dépôt dit d'abord ce qu'elle est. */''}
    ${t.local_task_id ? `<p class="task-validation-note">${svgIco('check')} ${esc(tr('task.chaine.local-note', { id: t.local_task_id }))}</p>` : ''}
    ${ligneOrigine(t)}
    ${promptBlock(t.prompt)}
    ${chapeauCarte(t)}
    ${coutCarte(t)}
    ${demandeCarte(t)}
    ${filCarte(t)}
    ${criteresCarte(t)}
    ${/* Plusieurs projets : chacun porte sa frise sur sa ligne (« Replier les projets ») ; ici, l'étape en cours,
          « Continuer » et ce qui porte sur l'ensemble. */''}
    ${friseHtml({ id: t.id, kind: 'code', workflow: t.workflow }, { commun: (t.targets || []).length > 1 })}
    ${chaineHtml(t)}`;
}

/* Repli de la liste de projets, PARTAGÉ par les trois familles de sessions (codage,
   exploration, codage hors dépôt).
 *
 * On mémorise les sessions DÉPLIÉES, pas les repliées : le repli est l'état par défaut, et
 * au-delà de quelques dépôts une seule session occupe sinon tout l'écran — on ne voit plus
 * les autres, qui sont pourtant ce qu'on est venu regarder.
 *
 * La clé est PRÉFIXÉE par la famille : `task` et `local_task` sont deux tables, un « 3 » de
 * chacune se confondrait. (L'ancien stockage ne contenait que des identifiants de codage,
 * sans préfixe et avec la convention inverse : il n'est pas repris, le repli se refait d'un
 * clic.)
 *
 * En stockage local, parce que le rendu se refait à chaque rafraîchissement : un état vivant
 * seulement dans le DOM serait perdu toutes les secondes et demie pendant un job. */
const projetsDeplies = (() => {
  try { return new Set(JSON.parse(localStorage.getItem('aidevtools_projets_deplies') || '[]').map(String)); }
  catch { return new Set(); }
})();
const cleRepli = (famille, id) => `${famille}:${id}`;
const estDeplie = (famille, id) => projetsDeplies.has(cleRepli(famille, id));

function basculerProjets(cle) {
  if (projetsDeplies.has(cle)) projetsDeplies.delete(cle); else projetsDeplies.add(cle);
  try { localStorage.setItem('aidevtools_projets_deplies', JSON.stringify([...projetsDeplies])); }
  catch { /* stockage indisponible : le repli reste valable pour cette page */ }
  renderTasks();
}

/* Le bouton de repli. Rien du tout en dessous de deux projets : il n'y aurait rien à replier,
   et une ligne d'interface qui ne sert jamais est une ligne de trop. */
function toggleProjetsHtml(famille, id, n) {
  if (n <= 1) return '';
  const deplie = estDeplie(famille, id);
  // Le codage hors dépôt manipule des DOSSIERS, pas des projets : le libellé le dit.
  const cle = famille === 'local' ? 'local.toggle' : 'task.toggle';
  return `<button class="targets-toggle" data-tfold="${cleRepli(famille, id)}" aria-expanded="${deplie}">
    <svg class="ico ico-sm"><use href="#i-right"/></svg>
    ${deplie ? tr(`${cle}.collapse`) : tr(`${cle}.expand`, { n, count: n })}
  </button>`;
}

// Les projets sont-ils visibles ? Dépliés explicitement, ou seuls (rien à replier).
const projetsVisibles = (famille, id, n) => n <= 1 || estDeplie(famille, id);

/* REPRENDRE LE RAPPORT DE REVIEW DANS UN SUIVI.
 *
 * Le trajet naturel après une review : la MR a un rapport, on veut que l'IA en traite les
 * constats. Le bouton « Faire corriger le code par l'IA » du rapport ouvre pour cela une
 * NOUVELLE session ; depuis la session qui a produit la branche, on veut au contraire un SUIVI
 * — l'agent reprend son propre fil au lieu de redécouvrir le code. Le bouton ne fait donc que
 * remplir le champ : ce qui part reste relu, et modifiable, avant d'être envoyé. */
const aUnRapport = (cibles) => (cibles || []).some((tg) => tg.has_review);
/* MÊME GESTE POUR LE RAPPORT DE VÉRIFICATION. La vérification a cassé des tests, et on veut
   que l'agent les répare — mais dans SA session, pas dans une nouvelle. « Corriger (session
   IA) », depuis le rapport, ouvre une session neuve ; ici on remplit un suivi avec le même
   prompt, qui porte les mêmes faits (tests cassés, messages, commits testés). */
const boutonSuiviVerif = (taskId, targetId = null) => `<button class="btn" data-followverif="${taskId}"`
  + (targetId ? ` data-followveriftarget="${targetId}"` : '')
  + ` title="${esc(tr('task.title.followup-verify'))}"><svg class="ico"><use href="#i-check"/></svg>`
  + `${tr('task.btn.followup-verify')}</button>`;
const boutonSuiviReview = (taskId, targetId = null) => `<button class="btn" data-followreview="${taskId}"`
  + (targetId ? ` data-followreviewtarget="${targetId}"` : '')
  + ` title="${esc(tr('task.title.followup-review'))}"><svg class="ico"><use href="#i-bot"/></svg>`
  + `${tr('task.btn.followup-review')}</button>`;

// Carte CODAGE : une ligne par projet, avec ses propres actions.
function codeCard(t) {
  const cibles = t.targets || [];
  const enCours = t.status === 'running';
  /* UN PROJET « EN ERREUR » PEUT PORTER UNE CONVERSATION BIEN VIVANTE. L'IA n'a pas toujours
     tort de s'arrêter sans committer : « je m'arrête là, dis-moi si je continue sur les lots
     C/D/E » n'est pas un échec, c'est une pause — mais sans bloc de questions structuré
     (`ask_questions`), `execOnTarget` le traite comme un échec (aucun fichier changé) et la
     cible finit en erreur, SANS bouton pour répondre. `resume_cmd` dit si une session d'agent
     existe encore pour ce projet : si oui, envoyer un suivi la reprend telle quelle — c'est
     exactement le geste qui manquait pour répondre « continue ». */
  /* LA SESSION DE VALIDATION D'UNE SESSION HORS DÉPÔT (`local_task_id`) ne code pas : elle porte la chaîne. Ni
     « Lancer », ni suivi, ni convergence, ni édition — on la lit, et sa chaîne se relance ici. */
  const validation = !!t.local_task_id;
  const pilote = jePilote(t);
  const canFollow = !validation && pilote && (enCours || cibles.some((x) => ['committed', 'pushed'].includes(x.status)
    || (x.status === 'error' && x.resume_cmd)));
  // « planned » se relance aussi : relancer replanifie, si le plan ne convient pas.
  const canRun = !validation && pilote && ['new', 'error', 'committed', 'pushed', 'planned'].includes(t.status);
  /* Repli de la liste de projets. Au-delà de quelques dépôts, une session occupe tout l'écran et
     on ne voit plus les autres. L'état est PERSISTÉ : sans ça, il se rouvrirait à chaque
     rafraîchissement automatique, c'est-à-dire toutes les secondes et demie pendant un job. */
  const ouvert = projetsVisibles('code', t.id, cibles.length);
  const aPousser = pilote ? cibles.filter((x) => x.status === 'committed').length : 0;
  const aOuvrir = pilote ? cibles.filter((x) => x.status === 'pushed' && !(x.mr_iid || x.existing_mr_iid)).length : 0;
  return `<div class="card task-row${t.hidden ? ' is-hidden' : ''}${validation ? ' is-validation-locale' : ''}" data-task="${t.id}">
    <div style="min-width:0;flex:1">
      ${taskHead(t)}
      ${toggleProjetsHtml('code', t.id, cibles.length)}
      ${/* Session commune : UN bandeau pendant la passe — un seul agent travaille, aucune ligne n'est « la » courante. */''}
      ${communeCarteHtml(t)}
      <div class="targets"${ouvert ? '' : ' hidden'}>
        ${cibles.map((tg) => targetLine(t, tg, cibles.length > 1 ? friseHtml({ id: t.id, kind: 'code', workflow: t.workflow }, { cible: tg.id }) : '')).join('')}
      </div>
      ${suiviBlock(t, '')}
      <div class="mr-create followup" data-followform="${t.id}" hidden>
        <textarea class="followup-text" placeholder="${esc(tr('task.followup.ph'))}">${esc(t.followup_draft || '')}</textarea>
        ${suiviJiraHtml(t)}
        ${suiviCapturesHtml()}
        ${autoSuiviCase(t)}
        ${aUnRapport(cibles) ? boutonSuiviReview(t.id) : ''}
        ${(cibles || []).some((tg) => tg.has_verify_fail) ? boutonSuiviVerif(t.id) : ''}
        <button class="btn" data-followcancel="${t.id}">${tr('ui.cancel')}</button>
        <button class="btn" data-followsave="${t.id}">${tr('task.btn.save-followup')}</button>
        ${enCours
    ? `<button class="btn btn-primary" data-followstopresume="${t.id}" title="${esc(tr('task.title.stop-resume'))}"><svg class="ico"><use href="#i-stop"/></svg>${tr('task.btn.stop-resume')}</button>`
    : `<button class="btn btn-primary" data-followsubmit="${t.id}">${tr('task.btn.run-iteration')}</button>`}
      </div>
      ${apresMergeForm(t)}
    </div>
    ${validation ? taskActions([], [hideBtn('task', t)]) : taskActions([
    /* LE CHEMIN NORMAL EST LE BOUTON FORT. « Lancer » était en secondaire gris juste au-dessus
       d'un « Converger » violet plein : le chemin avancé pesait plus lourd que celui qu'on
       prend neuf fois sur dix, et le violet était une TROISIÈME couleur d'action dans un
       système qui n'en connaît que deux (accent, destructif). */
    canRun ? `<button class="btn btn-primary" data-trun="${t.id}" title="${t.status === 'new' ? tr('task.title.run-all') : tr('task.title.rerun-all')}"><svg class="ico"><use href="#i-play"/></svg>${t.status === 'new' ? tr('local.run-short') : tr('task.btn.rerun')}</button>` : '',
    canRun ? `<button class="btn" data-tconverge="${t.id}" data-label="${esc(tr('task.projects', { n: (t.targets || []).length, count: (t.targets || []).length }))}" title="${tr('task.title.converge')}"><svg class="ico"><use href="#i-zap"/></svg>${tr('report.btn.converge')}</button>` : '',
    canFollow ? followBtn(t, 'tfollow', 'task.title.request-fix') : '',
    pilote ? apresMergeBouton(t) : '',
    // Les suivis enregistrés sur les projets, tous d'un geste : un job par projet, en file.
    (() => {
      const n = pilote ? cibles.filter((x) => x.followup_draft).length : 0;
      return n ? `<button class="btn" data-tunitsend="${t.id}" title="${esc(tr('task.title.send-unit-followups'))}"><svg class="ico"><use href="#i-repeat"/></svg>${tr('task.btn.send-unit-followups', { n })}</button>` : '';
    })(),
    /* N'apparaît que s'il y a quelque chose à réparer : un projet en erreur dont le travail
       peut très bien être déjà commité. Relancer coûterait un appel IA par dépôt pour refaire
       du travail fait — ce bouton ne fait que relire les branches. */
    aPousser > 1 ? `<button class="btn btn-primary" data-tpushall="${t.id}" title="${esc(tr('task.title.push-all'))}"><svg class="ico"><use href="#i-upload"/></svg>${tr('task.btn.push-all', { n: aPousser, count: aPousser })}</button>` : '',
    aOuvrir > 1 ? `<button class="btn btn-primary" data-tmrall="${t.id}" title="${esc(tr('task.title.mr-all'))}"><svg class="ico"><use href="#i-branch"/></svg>${tr('task.btn.mr-all', { n: aOuvrir, count: aOuvrir })}</button>` : '',
    pilote && (t.targets || []).filter((tg) => tg.status === 'error').length > 1
      ? `<button class="btn" data-trunfailed="${t.id}" title="${esc(tr('task.title.rerun-failed'))}"><svg class="ico"><use href="#i-repeat"/></svg>${tr('task.btn.rerun-failed')}</button>` : '',
    /* B1 — TOUS LES PROJETS SONT MERGÉS : la session a fini sa vie. Elle restait en tête de
       la liste, terminée, à côté de celles qui attendent encore quelque chose. « Ranger » est
       le geste qui existe déjà (masquer) — il est simplement PROPOSÉ ici, au moment où il a
       un sens, et rien ne se range tout seul. */
    (!t.hidden && (t.targets || []).length && (t.targets || []).every((tg) => tg.mr_merged))
      ? `<button class="btn" data-hide="${t.id}" data-scope="task" data-on="0" title="${esc(tr('task.title.archive-merged'))}"><svg class="ico"><use href="#i-archive"/></svg>${esc(tr('task.btn.archive-merged'))}</button>` : '',
    /* LE CODE EST POUSSÉ, SANS CHAÎNE : une validation peut encore s'ajouter — après une convergence, typiquement.
       La fenêtre de la session s'ouvre sur la chaîne ; « Enregistrer » la garde, « Enregistrer et démarrer » la lance. */
    pilote && t.kind === 'code' && !enCours && !t.verify_chain && ((t.workflow && t.workflow.etapes) || []).some((e) => e.cle === 'push' && e.etat === 'fait')
      ? `<button class="btn" data-tchaine-ajout="${t.id}" title="${esc(tr('task.title.add-chain'))}"><svg class="ico"><use href="#i-check"/></svg>${esc(tr('task.btn.add-chain'))}</button>` : '',
    pilote && (t.targets || []).some((tg) => tg.status === 'error')
      ? `<button class="btn" data-treconcile="${t.id}" title="${esc(tr('task.title.reconcile'))}"><svg class="ico"><use href="#i-branch"/></svg>${tr('task.btn.reconcile')}</button>` : '',
  ], [
    pilote ? `<button class="btn btn-icon btn-sm" data-tedit="${t.id}" title="${tr('task.title.edit')}"><svg class="ico"><use href="#i-edit"/></svg></button>` : '',
    `<button class="btn btn-icon btn-sm" data-tcopy="${t.id}" title="${esc(tr('task.title.duplicate'))}"><svg class="ico"><use href="#i-copy"/></svg></button>`,
    // Rejouer (`rejeu.js`) : le même prompt initial, sur le commit de départ, avec un autre agent ou modèle.
    pilote && t.kind === 'code' && rejouable(t.targets)
      ? `<button class="btn btn-icon btn-sm" data-treplay="${t.id}" title="${esc(tr('task.title.replay'))}"><svg class="ico"><use href="#i-refresh"/></svg></button>` : '',
    pilote ? `<button class="btn btn-icon btn-sm" data-trecur="${t.id}" title="${esc(tr('recur.title.make'))}"><svg class="ico"><use href="#i-repeat"/></svg></button>` : '',
    shareBtn('task', t),
    hideBtn('task', t),
    // La session d'un collègue ne se supprime pas : on la range, et le bouton disparaît.
    estAMoi(t) ? `<button class="btn btn-icon btn-sm btn-danger" data-tdel="${t.id}" title="${tr('task.title.delete')}"><svg class="ico"><use href="#i-close"/></svg></button>` : '',
  ])}
    ${t.last_error ? errorBox(t.last_error, null, t.id) : ''}
  </div>`;
}

// Ligne d'UN projet dans une session de codage : état + actions propres.
// Fil d'étape compact (pips) du parcours d'un projet : créée → commit → push → MR.
// Dérivé de l'état du projet (tg.status) et de l'existence d'une MR — un coup d'œil suffit
// à situer où en est chaque projet d'une session multi-projets, sans lire le libellé.
function targetStepper(tg) {
  const mrIid = tg.mr_iid || tg.existing_mr_iid;
  let done = 1; // « créée » : le projet existe dans la session
  if (['committed', 'pushed'].includes(tg.status) || mrIid) done = 2; // commit
  if (tg.status === 'pushed' || mrIid) done = 3;                       // push
  if (mrIid) done = 4;                                                 // MR
  const labels = [tr('task.step.created'), tr('task.step.commit'), tr('task.step.push'), tr('task.step.mr')];
  const merged = !!tg.mr_merged;
  const pips = labels.map((lb, i) => {
    const cls = i < done ? 'done' : (i === done ? 'current' : '');
    return `<span class="tstep-pip ${cls}" title="${esc(lb)}"></span>`;
  }).join('');
  return `<span class="tstepper${merged ? ' merged' : ''}" aria-label="${esc(labels.slice(0, done).join(' → '))}">${pips}</span>`;
}

// La session de validation mène à sa session hors dépôt (Codage sur dépôt local), où elle se relance.
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-local-origine]');
  if (b) ouvrirSession(Number(b.dataset.localOrigine), 'local');
});
