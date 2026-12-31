'use strict';
/* LE PLAN JIRA D'UN CHANTIER : ses ENTRÉES et son PROMPT.
 *
 * Un plan naît d'un chantier (« Ordonnancer ») et vit dans l'onglet « Plan » de sa page ; l'adresse
 * `#/chantiers/<uid>/plans/<id>` y mène directement. Un chantier peut en avoir plusieurs : l'onglet en montre un,
 * un champ de recherche fait passer à un autre.
 *
 * Un plan prend un lot de tickets (une epic, une liste), des pages Confluence, des dépôts lus chacun
 * sur sa branche, un complément et des pièces jointes. « Préparer le prompt » enregistre les entrées,
 * fait lire Jira et Confluence au serveur et montre le texte composé : on le relit, on le retouche, et
 * c'est ce texte-là qui part avec « Lancer l'analyse ». Le résultat (ordre, compléments, tickets à
 * créer) vit dans `plan-resultat.js`.
 *
 * TROIS ÉTAPES, TROIS ONGLETS : entrées, prompt, résultat. Un seul se voit à la fois — sans quoi le
 * résultat attendait sous le formulaire et le prompt, au bout d'un long défilement. Ouvrir un plan
 * déjà analysé montre son résultat ; préparer mène au prompt, lancer au résultat. Les trois panneaux
 * restent dans le DOM (masqués) : ce qu'on a tapé dans l'un survit au passage à l'autre.
 *
 * Le formulaire n'est JAMAIS redessiné par le sondage d'une analyse en cours : seule la zone du
 * résultat l'est. Sans ça, ce qu'on tape dans le complément ou le prompt disparaîtrait toutes les
 * trois secondes. */

const PLAN = {
  courant: null,      // vue complète du plan ouvert (serveur) ; null = un plan pas encore enregistré
  brouillon: null,    // l'état du formulaire, lu du DOM avant chaque geste
  timer: null,
  ouvert: false,      // le panneau principal montre-t-il un plan (neuf ou existant) ?
  etape: 'inputs',    // l'onglet visible : inputs | prompt | result
  chantier: null,     // { uid, name } : le chantier dont la page porte le plan
  choisi: {},         // uid du chantier → id du plan montré en dernier dans son onglet « Plan »
  ouverture: null,    // id du plan en cours de chargement (deux rendus rapprochés n'en lancent pas deux)
  repos: [],          // les dépôts proposés (`reposOptions`, partagé avec la précision technique de Jira)
};

const brouillonVide = () => ({
  label: '', epic: '', tickets: [], pages: [], repos: [], branches: {}, complement: '',
  comments: false, ask: true, filtreTickets: '', filtreRepos: '', fichiers: [], locaux: [],
});
// Les clés d'epic tapées : plusieurs, séparées par une virgule, un point-virgule ou une espace.
const PLAN_CLE = /^[A-Z][A-Z0-9]+-\d+$/;
const epicsDuChamp = (texte) => [...new Set(String(texte || '').toUpperCase().split(/[\s,;]+/).filter(Boolean))];
function brouillonDe(v) {
  const photo = new Map((v.tickets || []).map((x) => [x.key, x]));
  return {
    ...brouillonVide(),
    label: v.label, epic: (v.epic_keys && v.epic_keys.length ? v.epic_keys : (v.epic_key ? [v.epic_key] : [])).join(', '),
    tickets: (v.ticket_keys || []).map((k) => ({ key: k, summary: (photo.get(k) || {}).summary || '', status: (photo.get(k) || {}).status || '', statusCategory: (photo.get(k) || {}).statusCategory || '', coche: true })),
    pages: (v.confluence_urls || []).slice(), repos: (v.repo_ids || []).slice(), branches: { ...(v.repo_branches || {}) },
    complement: v.complement || '', comments: !!v.include_comments, ask: !!v.ask_questions,
    locaux: (v.local_dirs || []).map((d) => ({ root_id: d.root_id, name: d.name })),
  };
}

const statutPlan = (s) => `<span class="jira-plan-status is-${esc(s)}">${esc(tr(`jira.plan.status.${s}`))}</span>`;

/* La page du chantier se relit quand un plan change (enregistré, préparé, lancé, supprimé) : sa ligne y dit son état. */
function apresChangementPlan() {
  if (CHANTIERS.ouvert) chargerPageChantier(CHANTIERS.ouvert);
}

/* ---------- Le formulaire des entrées ---------- */
function ticketsHtml(b) {
  const q = b.filtreTickets.trim().toLowerCase();
  if (!b.tickets.length) return `<p class="muted">${esc(tr('jira.plan.tickets-none'))}</p>`;
  return b.tickets.map((x) => `<label class="inline-check jira-plan-ticket" data-row${q && !`${x.key} ${x.summary}`.toLowerCase().includes(q) ? ' hidden' : ''}>
      <input type="checkbox" data-plan-ticket="${esc(x.key)}"${x.coche ? ' checked' : ''} />
      <strong>${esc(x.key)}</strong> <span>${esc(x.summary || '')}</span> ${x.status ? `<span class="jira-plan-state is-${esc(x.statusCategory || 'new')}">${esc(x.status)}</span>` : ''}</label>`).join('');
}
function reposHtml(b) {
  const q = b.filtreRepos.trim().toLowerCase();
  const repos = PLAN.repos || [];
  if (!repos.length) return `<span class="muted">${esc(tr('jira.spec.repos-none'))}</span>`;
  /* Les dépôts cochés en tête (dans leur ordre d'origine), le reste après : sur une longue liste, ce qui
     est choisi se voit sans chercher. Le tri se fait au dessin, pas au clic — une ligne ne saute pas sous le curseur. */
  const coches = repos.filter((r) => b.repos.includes(r.id));
  return [...coches, ...repos.filter((r) => !b.repos.includes(r.id))].map((r) => `<div class="jira-spec-repo" data-row data-spec-row="${r.id}"${q && !r.project.toLowerCase().includes(q) ? ' hidden' : ''}>
      <label class="inline-check"><input type="checkbox" data-plan-repo="${r.id}"${b.repos.includes(r.id) ? ' checked' : ''} /> <span>${esc(r.project)}</span></label>
      ${b.repos.includes(r.id) ? brancheComboHtml(b.branches[r.id] || '') : ''}</div>`).join('');
}
/* LES PAGES CONFLUENCE DU PLAN : la liste de ce qui sera lu, puis LES PAGES DU CHANTIER en cases à cocher — cochée,
   la page rejoint le plan ; décochée, elle en sort. Une page du chantier se lit par son titre. Au-delà de quelques
   pages, un filtre qui MASQUE sans rien décocher. */
/* Le serveur ne lit que tant de pages par plan (`confluence.MAX_PAGES`) et coupait le reste EN SILENCE : l'écran le
   dit et refuse la page de trop, plutôt que de laisser cocher ce qui ne serait pas lu. */
const PLAN_MAX_PAGES = 5;
function pagesPlanListeHtml(b) {
  const titres = new Map(((PLAN.chantier && PLAN.chantier.pages) || []).map((x) => [x.url, x.title]));
  return b.pages.map((u, i) => `<li><span class="jira-spec-url" title="${esc(u)}">${esc(titres.get(u) || u)}</span> <button type="button" class="btn btn-sm" data-plan-page-del="${i}" title="${esc(tr('ui.delete'))}">×</button></li>`).join('');
}
function pagesChantierHtml(b) {
  const pages = (PLAN.chantier && PLAN.chantier.pages) || [];
  if (!pages.length) return '';
  return `<div class="jira-plan-chfiles" id="jiraPlanChantierPages"><span class="field-note">${esc(tr('jira.plan.chantier-pages', { max: PLAN_MAX_PAGES }))}</span>
      ${pages.length > 6 ? `<input type="search" data-plan-filtre-pages placeholder="${esc(tr('jira.plan.chantier-pages-filtre'))}" aria-label="${esc(tr('jira.plan.chantier-pages-filtre'))}" />` : ''}
      ${pages.map((x) => `<label class="inline-check" title="${esc(x.url)}"><input type="checkbox" data-plan-chpage="${esc(x.url)}"${b.pages.includes(x.url) ? ' checked' : ''} /> <span>${esc(x.title || x.url)}</span></label>`).join('')}</div>`;
}
function piecesHtml(b, v) {
  const enregistrees = (v && v.pieces) || [];
  const lignes = [
    ...enregistrees.map((p) => `<li><a href="/api/pieces/plan/${p.id}" target="_blank" rel="noopener noreferrer">${esc(p.name)}</a> <button type="button" class="btn btn-sm" data-plan-piece-del="${p.id}" title="${esc(tr('ui.delete'))}">×</button></li>`),
    ...b.fichiers.map((f, i) => `<li>${esc(f.name)} <span class="muted">${esc(tr('jira.plan.piece-pending'))}</span> <button type="button" class="btn btn-sm" data-plan-file-del="${i}" title="${esc(tr('ui.delete'))}">×</button></li>`),
  ];
  /* LES FICHIERS DU CHANTIER, en cases à cocher : coché, le fichier est lu tout de suite et rejoint les pièces
     en attente (`chantier` retient lequel) ; décoché, il en sort. */
  const duChantier = (PLAN.chantier && PLAN.chantier.files) || [];
  const cases = duChantier.length ? `<div class="jira-plan-chfiles" id="jiraPlanChantierFichiers"><span class="field-note">${esc(tr('jira.plan.chantier-fichiers'))}</span>
      ${duChantier.map((f) => `<label class="inline-check"><input type="checkbox" data-plan-chfile="${esc(f.uid)}"${b.fichiers.some((x) => x.chantier === f.uid) ? ' checked' : ''} /> <span>${esc(f.name)}</span></label>`).join('')}</div>` : '';
  return `<ul class="jira-spec-pages">${lignes.join('')}</ul>${cases}
    <label class="btn btn-sm jira-plan-file"><svg class="ico ico-sm"><use href="#i-clip"/></svg>${esc(tr('jira.plan.btn.attach'))}<input type="file" multiple hidden data-plan-files accept="${esc(PJ_ACCEPT_PLAN)}" /></label>`;
}
const PJ_ACCEPT_PLAN = 'image/*,.pdf,.txt,.md,.csv,.tsv,.json,.yml,.yaml,.xml,.html,.log,.docx,.xlsx,.pptx,.odt,.ods,.odp,.rtf';

function entreesHtml(b, v) {
  return `<form class="jira-plan-section jira-plan-form" id="jiraPlanForm" autocomplete="off">
      <label class="jira-spec-field"><span class="jira-spec-lbl">${esc(tr('jira.plan.lbl.label'))}</span>
        <input type="text" id="jiraPlanLabel" maxlength="120" value="${esc(b.label)}" placeholder="${esc(tr('jira.plan.label-ph'))}" /></label>
      <div class="jira-spec-field">
        <span class="jira-spec-lbl">${esc(tr('jira.plan.lbl.tickets'))}</span>
        <span class="field-note">${esc(tr('jira.plan.epics-aide'))}</span>
        <div class="jira-spec-add">
          <input type="text" id="jiraPlanEpic" value="${esc(b.epic)}" aria-label="${esc(tr('jira.plan.epic-ph'))}" placeholder="${esc(tr('jira.plan.epic-ph'))}" />
          <button type="button" class="btn btn-sm" data-plan-epic-load>${esc(tr('jira.plan.btn.epic'))}</button>
          <input type="text" id="jiraPlanKeys" aria-label="${esc(tr('jira.plan.keys-ph'))}" placeholder="${esc(tr('jira.plan.keys-ph'))}" />
          <button type="button" class="btn btn-sm" data-plan-keys-add>${esc(tr('jira.plan.btn.keys'))}</button>
        </div>
        <input type="search" class="jira-spec-filtre" data-plan-filtre-tickets aria-label="${esc(tr('jira.plan.tickets-filter-ph'))}" placeholder="${esc(tr('jira.plan.tickets-filter-ph'))}" value="${esc(b.filtreTickets)}" />
        <div class="jira-plan-tickets" id="jiraPlanTickets">${ticketsHtml(b)}</div>
      </div>
      <div class="jira-spec-field">
        <span class="jira-spec-lbl">${esc(tr('jira.spec.lbl.confluence'))}</span>
        <ul class="jira-spec-pages" id="jiraPlanPagesListe">${pagesPlanListeHtml(b)}</ul>
        ${pagesChantierHtml(b)}
        <div class="jira-spec-add">
          <input type="url" id="jiraPlanPageUrl" aria-label="${esc(tr('jira.spec.add-page-ph'))}" placeholder="${esc(tr('jira.spec.add-page-ph'))}" />
          <button type="button" class="btn btn-sm" data-plan-page-add>${esc(tr('jira.spec.btn.add-page'))}</button>
        </div>
      </div>
      <div class="jira-spec-field">
        <span class="jira-spec-lbl">${esc(tr('jira.plan.lbl.repos'))}</span>
        <input type="search" class="jira-spec-filtre" data-plan-filtre-repos aria-label="${esc(tr('jira.spec.repos-ph'))}" placeholder="${esc(tr('jira.spec.repos-ph'))}" value="${esc(b.filtreRepos)}" />
        <div class="jira-spec-repos" id="jiraPlanRepos">${reposHtml(b)}</div>
      </div>
      ${planLocauxHtml(b)}
      <label class="jira-spec-field"><span class="jira-spec-lbl">${esc(tr('jira.plan.lbl.complement'))}</span>
        <textarea id="jiraPlanComplement" rows="3" placeholder="${esc(tr('jira.plan.complement-ph'))}">${esc(b.complement)}</textarea></label>
      <div class="jira-spec-field"><span class="jira-spec-lbl">${esc(tr('jira.plan.lbl.pieces'))}</span>${piecesHtml(b, v)}</div>
      <div class="jira-spec-row">
        <label title="${esc(tr('jira.plan.lbl.comments-title'))}" class="inline-check"><input type="checkbox" id="jiraPlanComments"${b.comments ? ' checked' : ''} /> <span>${esc(tr('jira.plan.lbl.comments'))}</span></label>
        <label title="${esc(tr('jira.spec.lbl.ask-title'))}" class="inline-check"><input type="checkbox" id="jiraPlanAsk"${b.ask ? ' checked' : ''} /> <span>${esc(tr('jira.spec.lbl.ask'))}</span></label>
      </div>
      <div class="jira-spec-actions">
        <button type="submit" class="btn btn-primary btn-sm" id="jiraPlanPrepare"><svg class="ico ico-sm"><use href="#i-doc"/></svg>${esc(tr('jira.plan.btn.prepare'))}</button>
        <button type="button" class="btn btn-sm" data-plan-save>${esc(tr('jira.plan.btn.save'))}</button>
        <span class="muted" id="jiraPlanBudget">${esc(budgetTexte(b))}</span>
        <span class="spacer"></span>
        ${v ? `<button type="button" class="btn btn-sm btn-danger" data-plan-delete="${v.id}">${esc(tr('jira.plan.btn.delete'))}</button>` : ''}
      </div>
    </form>`;
}
/* Le coût de la préparation, dit AVANT de la lancer : une recherche par tranche de cent tickets,
   un appel par ticket si l'on veut ses commentaires, un par page Confluence. */
function budgetTexte(b) {
  const n = b.tickets.filter((x) => x.coche).length;
  const jira = Math.ceil(n / 100) + (b.comments ? n : 0);
  return tr('jira.plan.budget', { jira, pages: b.pages.length });
}

/* ---------- Le prompt ---------- */
function promptHtml(v) {
  if (!v || !v.prompt) return '';
  const enCours = v.status === 'running' || v.status === 'needs_input';
  const lues = (v.pages || []).filter((p) => p.title || p.error);
  return `<section class="jira-plan-section" id="jiraPlanPromptBox">
      ${v.prompt_edited ? `<p><span class="jira-chip">${esc(tr('jira.plan.prompt-edited'))}</span></p>` : ''}
      ${v.prompt_stale ? `<p class="jira-spec-hint is-warn">${esc(tr('jira.plan.prompt-stale'))}</p>` : ''}
      ${(v.missing || []).length ? `<p class="jira-spec-hint is-warn">${esc(tr('jira.plan.missing', { keys: v.missing.join(', ') }))}</p>` : ''}
      ${lues.length ? `<ul class="jira-spec-lues muted">${lues.map((p) => `<li>${esc(p.title || p.url)}${p.truncated ? ` (${esc(tr('jira.spec.page-truncated-ui'))})` : ''}${p.error ? ` — ${esc(p.error)}` : ''}</li>`).join('')}</ul>` : ''}
      <textarea id="jiraPlanPrompt" class="jira-plan-prompt" rows="18" spellcheck="false">${esc(v.prompt)}</textarea>
      <p class="field-note">${esc(tr('jira.plan.prompt-note'))}</p>
      <div class="jira-spec-actions">
        <button type="button" class="btn btn-primary btn-sm" data-plan-run${enCours ? ' disabled' : ''}><svg class="ico ico-sm"><use href="#i-play"/></svg>${esc(tr(v.version ? 'jira.plan.btn.rerun' : 'jira.plan.btn.run'))}</button>
        <button type="button" class="btn btn-sm" data-plan-prompt-save>${esc(tr('jira.plan.btn.prompt-save'))}</button>
        <span class="muted">${esc(tr('jira.plan.run-note'))}</span>
      </div>
    </section>`;
}

/* ---------- Le panneau ---------- */
const ETAPES = ['inputs', 'prompt', 'result'];
const aUnResultat = (v) => !!(v && (v.version || ['running', 'needs_input', 'error'].includes(v.status)));
/** L'onglet qu'ouvre un plan : son résultat s'il en a un (ou une analyse en cours), sinon son prompt, sinon ses entrées. */
const etapeDe = (v) => (aUnResultat(v) ? 'result' : (v && v.prompt ? 'prompt' : 'inputs'));
function etapeOuverte(e) {
  const v = PLAN.courant;
  return e === 'inputs' || (e === 'prompt' && !!(v && v.prompt)) || (e === 'result' && aUnResultat(v));
}
function etapesHtml() {
  const v = PLAN.courant;
  const pastille = (e) => {
    if (e === 'prompt' && v && v.prompt_stale) return ` <span class="jira-plan-step-dot" title="${esc(tr('jira.plan.prompt-stale'))}"></span>`;
    if (e === 'result' && v && v.status !== 'draft' && aUnResultat(v)) return ` ${statutPlan(v.status)}`;
    return '';
  };
  return `<div class="jira-plan-head">
      <h3 class="jira-plan-title">${esc((v && v.label) || tr('jira.plan.new'))}</h3>
      <div class="segmented jira-plan-steps" role="tablist">${ETAPES.map((e) => `<button type="button" role="tab" data-plan-step="${e}"
        class="${PLAN.etape === e ? 'active' : ''}" aria-selected="${PLAN.etape === e}"${etapeOuverte(e) ? '' : ' disabled'}>${esc(tr(`jira.plan.step.${e}`))}${pastille(e)}</button>`).join('')}</div>
    </div>`;
}
function montrerEtape(e) {
  PLAN.etape = etapeOuverte(e) ? e : 'inputs';
  const zone = $('#jiraPlanSteps');
  if (zone) zone.innerHTML = etapesHtml();
  for (const el of $$('#jiraPlanMain [data-plan-panel]')) el.hidden = el.dataset.planPanel !== PLAN.etape;
}
function rendrePlan() {
  const v = PLAN.courant;
  const b = PLAN.brouillon;
  $('#jiraPlanMain').innerHTML = `<div id="jiraPlanSteps"></div>
    <div data-plan-panel="inputs">${entreesHtml(b, v)}</div>
    <div data-plan-panel="prompt" id="jiraPlanPromptZone">${promptHtml(v)}</div>
    <div data-plan-panel="result" id="jiraPlanResult"></div>`;
  brancherCombosBranche($('#jiraPlanRepos'));
  planBrancherLocaux();
  rendreResultatPlan();
  montrerEtape(PLAN.etape);
  sonderPlan();
}
function rendrePrompt() {
  const zone = $('#jiraPlanPromptZone');
  if (zone) zone.innerHTML = promptHtml(PLAN.courant);
  montrerEtape(PLAN.etape);
}

/* TANT QU'UNE ANALYSE TOURNE : on relit le plan, et on ne redessine que le résultat et la liste. */
function sonderPlan() {
  clearTimeout(PLAN.timer);
  const v = PLAN.courant;
  if (!v || !(v.status === 'running' || v.status === 'needs_input')) return;
  PLAN.timer = setTimeout(async () => {
    if (!PLAN.courant || PLAN.courant.id !== v.id || $('#chantierPlan').hidden) return;
    try {
      const d = await api(`/jira/plans/${v.id}`);
      const etait = PLAN.courant.status;
      PLAN.courant = d;
      /* EN ATTENTE DE RÉPONSES, ON NE REDESSINE PAS : le formulaire des questions perdrait ce qu'on
         est en train d'y taper. Il sera redessiné quand l'état changera. */
      if (!(etait === 'needs_input' && d.status === 'needs_input')) rendreResultatPlan();
      if (etait !== d.status) {
        montrerEtape(PLAN.etape);   // la pastille d'état de l'onglet « Résultat »
        // Le bouton « Lancer » se réactive quand l'analyse s'arrête ; le texte du prompt, lui, n'est pas touché.
        const run = $('[data-plan-run]'); if (run) run.disabled = d.status === 'running' || d.status === 'needs_input';
        apresChangementPlan();
      }
    } catch { /* on réessaie au prochain tour */ }
    sonderPlan();
  }, 3000);
}

/* L'ONGLET « PLAN » DE LA PAGE D'UN CHANTIER. Le plan n'est pas un panneau de la page : il vit dans son propre bloc
   (`#chantierPlan`), montré sous les onglets quand « Plan » est choisi. La page se redessine à chaque changement
   (une synchronisation, un geste) ; le plan, lui, garde ce qu'on y tape. Plusieurs plans : un champ de recherche
   pour passer de l'un à l'autre. Aucun : « Ordonnancer ». */
const plansDuChantier = (w) => ((w && w.contenu && w.contenu.plans) || []);
function poserChantierDuPlan(w) {
  PLAN.chantier = { uid: w.uid, name: w.name, files: (w.files || []).filter((f) => f.present),
    pages: (w.confluence || []).filter((x) => x.url).map((x) => ({ url: x.url, title: x.title || '' })) };
}
function planBarre(w) {
  const box = $('#chantierPlanBarre'); if (!box) return;
  const plans = plansDuChantier(w);
  const v = PLAN.courant;
  const nom = (x) => x.label || x.epic_key || `#${x.id}`;
  const choix = plans.length > 1
    ? comboHtml('chantier-plan-choix', { value: v ? String(v.id) : '', label: v ? nom(v) : '', ph: tr('chantier.plan.choisir') }) : '';
  // La case qui joint ce plan à une question à l'IA (« Demander à l'IA », au-dessus).
  const joindre = v ? `<label class="inline-check chantier-plan-joindre" title="${esc(tr('chantier.plan.joindre-titre'))}">
      <input type="checkbox" class="chantier-pioche" data-chpioche="plan|${v.id}"${chantierPiocheCochee(`plan|${v.id}`) ? ' checked' : ''} /> <span>${esc(tr('chantier.plan.joindre'))}</span></label>` : '';
  const nouveau = PLAN.ouvert && !v ? '' : `<button type="button" class="btn btn-sm" data-plan-nouveau>${svgIco('plus')}${esc(tr('chantier.plan.nouveau'))}</button>`;
  // Sortir ce plan du chantier (il n'est pas supprimé) : le geste des autres lignes de la page.
  const exclure = v ? `<button type="button" class="btn btn-icon btn-sm btn-ghost" data-plan-exclure="${v.id}" title="${esc(tr('chantier.ui.exclure'))}" aria-label="${esc(tr('chantier.ui.exclure'))}">${svgIco('eye-off')}</button>` : '';
  const plein = v || PLAN.ouvert ? planPleinBouton() : '';
  box.innerHTML = `${choix}${joindre}<span class="spacer"></span>${plans.length ? nouveau : ''}${exclure}${plein}`;
  if (choix) wireCombo(box, 'chantier-plan-choix', async () => plansDuChantier(chantierPage).map((x) => ({ value: String(x.id), label: nom(x), hint: x.status ? tr(`jira.plan.status.${x.status}`) : '' })));
}
/* Changer d'étape (préparer mène au prompt, lancer au résultat) ou ouvrir un plan neuf : les onglets du chantier en
   haut de l'écran, le plan juste dessous — sans défiler pour trouver ce qu'on vient de demander. */
/* PLEIN ÉCRAN : tout l'onglet Plan (sa barre, les étapes, le graphe, le détail) par-dessus l'application, sous les
   modales qui s'ouvrent toujours au-dessus. Pas l'API Fullscreen du navigateur : elle masquerait ces modales. */
function planPleinBouton() {
  const on = !!PLAN.plein;
  const libelle = tr(on ? 'chantier.plan.plein-quitter' : 'chantier.plan.plein');
  return `<button type="button" class="btn btn-icon btn-sm btn-ghost" id="chantierPlanPlein" aria-pressed="${on}" title="${esc(libelle)}" aria-label="${esc(libelle)}">${svgIco(on ? 'close' : 'expand')}</button>`;
}
function planPleinEcran(on) {
  PLAN.plein = !!on;
  const vue = $('#chantierPlan'); if (!vue) return;
  vue.classList.toggle('chantier-plan-plein', PLAN.plein);
  const b = $('#chantierPlanPlein');
  if (b) b.outerHTML = planPleinBouton();
  if (b && $('#chantierPlanPlein')) $('#chantierPlanPlein').focus();
}
document.addEventListener('click', (e) => {
  if (e.target.closest('#chantierPlanPlein')) planPleinEcran(!PLAN.plein);
});
// Échap en sort — sauf si une modale ou une liste ouverte par-dessus le consomme d'abord.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !PLAN.plein || e.defaultPrevented || $('.modal:not([hidden])')) return;
  planPleinEcran(false);
});
function planEnHaut() {
  const rep = $('#chantierPage .chantier-onglets') || $('#chantierPlan');
  if (!rep) return;
  const haut = rep.getBoundingClientRect().top;
  if (haut > 90 || haut < 0) window.scrollTo({ top: Math.max(0, window.scrollY + haut - 70) });
}
function adresseDuPlan() {
  if (PLAN.chantier && PLAN.courant) poserAdresse(`#/chantiers/${PLAN.chantier.uid}/plans/${PLAN.courant.id}`);
}
const adresseEstUnPlan = () => /^#\/chantiers\/[^/]+\/plans\//.test(window.location.hash);
/* Oublier le plan montré (supprimé, ou un autre chantier s'ouvre) : l'onglet, s'il est choisi, en rouvrira un. */
function fermerVuePlan() {
  clearTimeout(PLAN.timer);
  PLAN.courant = null; PLAN.brouillon = null; PLAN.ouvert = false; PLAN.ouverture = null;
  const main = $('#jiraPlanMain'); if (main) main.innerHTML = '';
  if (adresseEstUnPlan()) oublierAdresse();
}
/* Appelé à chaque rendu de la page du chantier (`chantierMontrerOnglet`) : l'onglet « Plan » est-il choisi ? */
function planDansOnglet(w, actif) {
  const vue = $('#chantierPlan'); if (!vue) return;
  if (!actif) {
    if (PLAN.plein) planPleinEcran(false);   // quitter l'onglet quitte le plein écran
    if (!vue.hidden) { vue.hidden = true; clearTimeout(PLAN.timer); if (adresseEstUnPlan()) oublierAdresse(); }
    return;
  }
  vue.hidden = false;
  const plans = plansDuChantier(w);
  const ici = PLAN.chantier && PLAN.chantier.uid === w.uid;
  // Le plan montré est toujours celui de ce chantier (ou un plan neuf pas encore enregistré) : on n'y touche pas.
  if (ici && PLAN.ouvert && (!PLAN.courant || plans.some((x) => x.id === PLAN.courant.id) || PLAN.ouverture)) {
    poserChantierDuPlan(w);
    planBarre(w); sonderPlan(); adresseDuPlan();
    planRelirePoints();
    return;
  }
  if (ici && PLAN.ouverture) return;   // une ouverture est en vol : elle dessinera
  const voulu = plans.find((x) => x.id === PLAN.choisi[w.uid]) || plans[0];
  if (voulu) { ouvrirPlanDepuisChantier(voulu.id, w); return; }
  clearTimeout(PLAN.timer);
  poserChantierDuPlan(w);
  PLAN.courant = null; PLAN.brouillon = null; PLAN.ouvert = false;
  planBarre(w);
  $('#jiraPlanMain').innerHTML = `<div class="chantier-bloc chantier-plan-vide">
      <p class="muted">${esc(tr('chantier.plan.aucun'))}</p>
      <button type="button" class="btn btn-primary btn-sm" data-plan-nouveau>${svgIco('grid')}${esc(tr('chantier.ui.ordonnancer'))}</button>
    </div>`;
}

/* On revient sur un plan déjà montré (d'un autre onglet, d'une session qu'on vient de lancer depuis un point) : ses
   points sont relus — la session créée, sa MR, un état changé ailleurs — sans toucher à ce qu'on tape autour. */
let planRelectureSeq = 0;
async function planRelirePoints() {
  const v = PLAN.courant;
  if (!v || !v.version || v.status === 'running' || v.status === 'needs_input') return;
  const seq = ++planRelectureSeq;
  try {
    const d = await api(`/jira/plans/${v.id}`);
    if (seq !== planRelectureSeq || !PLAN.courant || PLAN.courant.id !== d.id || d.version !== PLAN.courant.version) return;
    PLAN.courant.items = d.items; PLAN.courant.levels = d.levels; PLAN.courant.item_counts = d.item_counts; PLAN.courant.done_before = d.done_before;
    if (JSON.stringify(d.items) !== planPointsVus) rendrePointsPlan();
  } catch { /* la prochaine visite relira */ }
}

/* Un plan du chantier, par l'onglet, le champ de choix ou son adresse. */
async function ouvrirPlanDepuisChantier(id, w = chantierPage) {
  if (!w) return;
  poserChantierDuPlan(w);
  PLAN.ouverture = id;
  try {
    PLAN.repos = await reposOptions();
    const v = await api(`/jira/plans/${id}`);
    if (PLAN.ouverture !== id || !chantierPage || chantierPage.uid !== w.uid) return;   // un autre plan, un autre chantier depuis
    PLAN.courant = v; PLAN.brouillon = brouillonDe(v); PLAN.ouvert = true; PLAN.etape = etapeDe(v);
    PLAN.choisi[w.uid] = v.id;
    PLAN.ouverture = null;
    planSelection = null;
    rendrePlan();
    planEnHaut();
    if (chantierOnglet !== 'plan') chantierAllerOnglet('plan'); else { $('#chantierPlan').hidden = false; planBarre(chantierPage); adresseDuPlan(); }
  } catch (e) { if (PLAN.ouverture === id) PLAN.ouverture = null; toast(explainError(e.message), true); }
}

/* « ORDONNANCER » : un plan neuf, prérempli de ce que le chantier sait déjà — ses epics, ses tickets, ses pages
   Confluence, les dépôts de son périmètre, son nom — et rattaché à lui. Rien n'est relu dans Jira ici :
   « Charger les tickets » reste le geste qui coûte des appels, et il le dit. */
async function nouveauPlanDepuisChantier(w) {
  PLAN.repos = await reposOptions();
  let depots = [];
  try { depots = await api('/repos'); } catch { depots = []; }
  poserChantierDuPlan(w);
  clearTimeout(PLAN.timer);
  PLAN.courant = null; PLAN.brouillon = brouillonVide(); PLAN.ouvert = true; PLAN.etape = 'inputs'; PLAN.ouverture = null;
  if (adresseEstUnPlan()) oublierAdresse();
  const refs = new Set((w.criteria && w.criteria.repos) || []);
  const b = PLAN.brouillon;
  b.label = w.name || '';
  b.epic = ((w.criteria && w.criteria.epics) || []).join(', ');
  /* Les tickets : la photo du chantier (ses epics dépliées, ses tickets nommés, moins les sortis), sans appel ; jamais
     rafraîchi, ses clés nommées seules — « Charger les tickets » de l'epic fait le reste. */
  const epics = new Set((w.criteria && w.criteria.epics) || []);
  const photo = (w.tickets || []).filter((x) => !epics.has(x.ticket_key))
    .map((x) => ({ key: x.ticket_key, summary: x.summary || '', status: x.status || '', statusCategory: x.status_category || '', coche: true }));
  const nommes = ((w.criteria && w.criteria.tickets) || []).filter((k) => !photo.some((x) => x.key === k))
    .map((k) => ({ key: k, summary: '', status: '', statusCategory: '', coche: true }));
  b.tickets = [...photo, ...nommes];
  // Les premières pages du chantier, jusqu'au plafond : les autres se cochent à la place, dans le formulaire.
  b.pages = (w.confluence || []).map((x) => x.url).filter(Boolean).slice(0, PLAN_MAX_PAGES);
  // Les dépôts locaux du chantier, déjà choisis : on en retire ce qui ne doit pas être lu.
  b.locaux = (w.local_dirs || []).filter((d) => !d.absent).map((d) => ({ root_id: d.root_id, name: d.name }));
  b.repos = depots.filter((r) => refs.has(`${r.forge || 'gitlab'}/${r.project}`)).map((r) => r.id);
  rendrePlan();
  if (chantierOnglet !== 'plan') chantierAllerOnglet('plan'); else { $('#chantierPlan').hidden = false; planBarre(w); }
  planEnHaut();
  const champ = $('#jiraPlanLabel'); if (champ) champ.focus({ preventScroll: true });
}

/* Le DOM → le brouillon : ce qu'on a tapé fait foi avant chaque geste. */
function lireFormPlan() {
  const b = PLAN.brouillon;
  if (!b || !$('#jiraPlanForm')) return b;
  b.label = $('#jiraPlanLabel').value;
  b.epic = epicsDuChamp($('#jiraPlanEpic').value).join(', ');
  for (const c of $$('[data-plan-ticket]')) { const x = b.tickets.find((y) => y.key === c.dataset.planTicket); if (x) x.coche = c.checked; }
  b.repos = $$('[data-plan-repo]:checked').map((c) => Number(c.dataset.planRepo));
  b.branches = {};
  for (const id of b.repos) {
    const champ = document.querySelector(`#jiraPlanRepos [data-spec-row="${id}"] .spec-branch`);
    if (champ && champ.value.trim()) b.branches[id] = champ.value.trim();
  }
  b.complement = $('#jiraPlanComplement').value;
  b.comments = $('#jiraPlanComments').checked;
  b.ask = $('#jiraPlanAsk').checked;
  return b;
}
const corpsPlan = (b) => ({
  label: b.label, epic_keys: epicsDuChamp(b.epic), workspace_uid: PLAN.chantier ? PLAN.chantier.uid : '', ticket_keys: b.tickets.filter((x) => x.coche).map((x) => x.key),
  confluence_urls: b.pages, repo_ids: b.repos, repo_branches: b.branches, complement: b.complement,
  include_comments: b.comments, ask_questions: b.ask, files: b.fichiers, local_dirs: b.locaux,
});

async function enregistrerPlan() {
  const b = lireFormPlan();
  const v = PLAN.courant;
  const d = v
    ? await api(`/jira/plans/${v.id}`, { method: 'PUT', body: corpsPlan(b) })
    : await api('/jira/plans', { method: 'POST', body: corpsPlan(b) });
  b.fichiers = [];
  PLAN.courant = d;
  adresseDuPlan();
  return d;
}

/* PRÉPARER : enregistrer, puis faire composer le prompt. Une retouche à la main n'est remplacée
   qu'après l'avoir confirmé. */
async function preparerPlan(btn) {
  const b = lireFormPlan();
  if (!b.tickets.some((x) => x.coche)) { toast(tr('err.plan.no-ticket'), true); return; }
  if (!b.repos.length && !b.locaux.length) { toast(tr('err.plan.no-repo'), true); return; }
  try {
    await busy(btn, async () => {
      const v = await enregistrerPlan();
      let d;
      try { d = await api(`/jira/plans/${v.id}/prepare`, { method: 'POST', body: {} }); }
      catch (e) {
        if (e.code !== 'PLAN_PROMPT_EDITED') throw e;
        if (!await confirmDialog({ text: tr('jira.plan.confirm-reprepare'), confirmLabel: tr('jira.plan.btn.reprepare') })) { rendrePlan(); return; }
        d = await api(`/jira/plans/${v.id}/prepare`, { method: 'POST', body: { force: true } });
      }
      PLAN.courant = d; PLAN.brouillon = { ...brouillonDe(d), filtreTickets: b.filtreTickets, filtreRepos: b.filtreRepos };
      toast(tr('jira.plan.prepared'));
      PLAN.etape = 'prompt';
      rendrePlan(); apresChangementPlan(); planEnHaut();
    });
  } catch (e) { toast(explainError(e.message), true); }
}

/* LANCER : le prompt tel qu'il est à l'écran — enregistré d'abord s'il a été retouché. */
async function lancerPlan(btn) {
  const v = PLAN.courant;
  const champ = $('#jiraPlanPrompt');
  try {
    await busy(btn, async () => {
      if (champ && champ.value.trim() !== String(v.prompt || '').trim()) {
        PLAN.courant = await api(`/jira/plans/${v.id}/prompt`, { method: 'PUT', body: { prompt: champ.value } });
      }
      const d = await api(`/jira/plans/${v.id}/run`, { method: 'POST', body: {} });
      PLAN.courant = d;
      if (d.job) refreshStatus();
      toast(tr(d.job ? 'jira.plan.launched' : 'jira.plan.done-demo'));
      PLAN.etape = 'result';
      rendrePrompt(); rendreResultatPlan(); sonderPlan(); apresChangementPlan(); planEnHaut();
    });
  } catch (e) { toast(explainError(e.message), true); }
}

/* ---------- Les gestes ---------- */
const dansPlan = (el) => el.closest && (el.closest('#chantierPlan') || el.closest('#jiraPlanPostModal'));
document.addEventListener('input', (e) => {
  if (!dansPlan(e.target) || !PLAN.brouillon) return;
  if (e.target.matches('[data-plan-filtre-pages]')) {
    const q = e.target.value.trim().toLowerCase();
    for (const l of $$('#jiraPlanChantierPages label')) l.hidden = !!q && !`${l.textContent} ${l.title}`.toLowerCase().includes(q);
    return;
  }
  if (e.target.matches('[data-plan-filtre-tickets]')) {
    PLAN.brouillon.filtreTickets = e.target.value;
    const q = e.target.value.trim().toLowerCase();
    // Le filtre MASQUE sans rien décocher : ce qui est coché reste coché.
    for (const l of $$('#jiraPlanTickets .jira-plan-ticket')) l.hidden = !!q && !l.textContent.toLowerCase().includes(q);
  } else if (e.target.matches('[data-plan-filtre-repos]')) {
    PLAN.brouillon.filtreRepos = e.target.value;
    const q = e.target.value.trim().toLowerCase();
    for (const l of $$('#jiraPlanRepos .jira-spec-repo')) l.hidden = !!q && !l.textContent.toLowerCase().includes(q);
  }
});
document.addEventListener('change', async (e) => {
  if (!dansPlan(e.target) || !PLAN.brouillon) return;
  const repo = e.target.closest('[data-plan-repo]');
  if (repo) {
    // Cocher un dépôt fait apparaître son sélecteur de branche, sur place.
    const ligne = repo.closest('[data-spec-row]');
    const existant = $('.combo', ligne);
    if (repo.checked && !existant) { ligne.insertAdjacentHTML('beforeend', brancheComboHtml('')); brancherCombosBranche(ligne); }
    else if (!repo.checked && existant) { existant.remove(); const i = $('.hint', ligne); if (i) i.remove(); }
    return;
  }
  if (e.target.matches('[data-plan-ticket], #jiraPlanComments')) { lireFormPlan(); $('#jiraPlanBudget').textContent = budgetTexte(PLAN.brouillon); return; }
  if (e.target.matches('[data-plan-chpage]')) {
    // Sur place : la liste et le budget suivent, le reste du formulaire (et le filtre) n'est pas redessiné.
    lireFormPlan();
    const b = PLAN.brouillon;
    const url = e.target.dataset.planChpage;
    if (e.target.checked && !b.pages.includes(url) && b.pages.length >= PLAN_MAX_PAGES) {
      e.target.checked = false;
      toast(tr('jira.plan.pages-max', { max: PLAN_MAX_PAGES }), true);
      return;
    }
    if (e.target.checked) { if (!b.pages.includes(url)) b.pages.push(url); } else b.pages = b.pages.filter((u) => u !== url);
    $('#jiraPlanPagesListe').innerHTML = pagesPlanListeHtml(b);
    $('#jiraPlanBudget').textContent = budgetTexte(b);
    return;
  }
  if (e.target.matches('[data-plan-chfile]')) {
    const uid = e.target.dataset.planChfile;
    lireFormPlan();
    const b = PLAN.brouillon;
    if (!e.target.checked) b.fichiers = b.fichiers.filter((x) => x.chantier !== uid);
    else {
      const f = PLAN.chantier.files.find((x) => x.uid === uid);
      const piece = f && await chantierFichierEnPiece(PLAN.chantier.uid, f);
      if (piece) b.fichiers.push({ ...piece, chantier: uid });
      else toast(tr('chantier.fichiers.illisibles', { n: 1, count: 1 }), true);
    }
    rendrePlan();
    return;
  }
  if (e.target.matches('[data-plan-files]')) {
    const fichiers = [...e.target.files];
    for (const f of fichiers) {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
      PLAN.brouillon.fichiers.push({ name: f.name, data });
    }
    lireFormPlan(); rendrePlan();
  }
});
// Plusieurs plans dans le chantier : le champ de recherche de la barre en ouvre un autre.
$('#chantierPlan') && $('#chantierPlan').addEventListener('change', (e) => {
  if (e.target.classList && e.target.classList.contains('chantier-plan-choix') && e.target.value) ouvrirPlanDepuisChantier(Number(e.target.value));
});
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'jiraPlanForm') return;
  e.preventDefault();
  preparerPlan($('#jiraPlanPrepare'));
});
document.addEventListener('click', async (e) => {
  if (!dansPlan(e.target)) return;
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.planExclure) {
      await api(`/workspaces/${PLAN.chantier.uid}/links`, { method: 'POST', body: { kind: 'plan', id: Number(d.planExclure), mode: 'exclude' } });
      fermerVuePlan();
      apresChangementPlan();
      return;
    }
    if (d.planNouveau !== undefined) { if (chantierPage) await nouveauPlanDepuisChantier(chantierPage); return; }
    if (d.planStep) { lireFormPlan(); montrerEtape(d.planStep); planEnHaut(); return; }
    if (d.planEpicLoad !== undefined) {
      lireFormPlan();
      // Chaque epic tapée : un appel Jira par epic, ses enfants ajoutés sans doublon.
      const cles = epicsDuChamp(PLAN.brouillon.epic);
      const fausses = cles.filter((k) => !PLAN_CLE.test(k));
      if (!cles.length || fausses.length) { toast(`${tr('err.jira.invalid-key')}${fausses.length ? ` (${fausses.join(', ')})` : ''}`, true); return; }
      let n = 0;
      for (const cle of cles) {
        const r = await busy(b, () => api(`/jira/spec/epic/${encodeURIComponent(cle)}/children`));
        for (const c of r.children || []) {
          n += 1;
          if (!PLAN.brouillon.tickets.some((x) => x.key === c.key)) PLAN.brouillon.tickets.push({ key: c.key, summary: c.summary, status: c.status, statusCategory: c.statusCategory || '', coche: !c.isSubtask });
        }
      }
      if (!PLAN.brouillon.label.trim()) PLAN.brouillon.label = cles.join(', ');
      toast(tr('jira.plan.epic-loaded', { n, count: n, key: cles.join(', ') }));
      rendrePlan();
      return;
    }
    if (d.planKeysAdd !== undefined) {
      lireFormPlan();
      const cles = String($('#jiraPlanKeys').value || '').split(/[\s,;]+/).map((k) => k.trim().toUpperCase()).filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k));
      if (!cles.length) { toast(tr('err.jira.invalid-key'), true); return; }
      for (const k of cles) {
        const x = PLAN.brouillon.tickets.find((y) => y.key === k);
        if (x) x.coche = true; else PLAN.brouillon.tickets.push({ key: k, summary: '', status: '', coche: true });
      }
      rendrePlan();
      return;
    }
    if (d.planPageAdd !== undefined) {
      lireFormPlan();
      const url = ($('#jiraPlanPageUrl').value || '').trim();
      if (!/^https?:\/\//i.test(url)) return;
      if (!PLAN.brouillon.pages.includes(url) && PLAN.brouillon.pages.length >= PLAN_MAX_PAGES) { toast(tr('jira.plan.pages-max', { max: PLAN_MAX_PAGES }), true); return; }
      if (!PLAN.brouillon.pages.includes(url)) PLAN.brouillon.pages.push(url);
      rendrePlan();
      return;
    }
    if (d.planPageDel !== undefined) { lireFormPlan(); PLAN.brouillon.pages.splice(Number(d.planPageDel), 1); rendrePlan(); return; }
    if (d.planFileDel !== undefined) { lireFormPlan(); PLAN.brouillon.fichiers.splice(Number(d.planFileDel), 1); rendrePlan(); return; }
    if (d.planPieceDel) {
      lireFormPlan();
      await busy(b, () => api(`/pieces/plan/${d.planPieceDel}`, { method: 'DELETE' }));
      PLAN.courant = await api(`/jira/plans/${PLAN.courant.id}`);
      rendrePlan();
      return;
    }
    if (d.planSave !== undefined) {
      await busy(b, () => enregistrerPlan());
      PLAN.brouillon = { ...brouillonDe(PLAN.courant), filtreTickets: PLAN.brouillon.filtreTickets, filtreRepos: PLAN.brouillon.filtreRepos };
      toast(tr('jira.plan.saved'));
      rendrePlan(); apresChangementPlan();
      return;
    }
    if (d.planDelete) {
      if (!await confirmDialog({ text: tr('jira.plan.confirm-delete', { label: PLAN.courant.label }), confirmLabel: tr('ui.delete') })) return;
      await api(`/jira/plans/${d.planDelete}`, { method: 'DELETE' });
      toast(tr('jira.plan.deleted'));
      fermerVuePlan();
      apresChangementPlan();
      return;
    }
    if (d.planRun !== undefined) { await lancerPlan(b); return; }
    if (d.planPromptSave !== undefined) {
      const v = await busy(b, () => api(`/jira/plans/${PLAN.courant.id}/prompt`, { method: 'PUT', body: { prompt: $('#jiraPlanPrompt').value } }));
      PLAN.courant = v;
      toast(tr('jira.plan.prompt-saved'));
      rendrePrompt();
    }
  } catch (err) { toast(explainError(err.message), true); }
});
