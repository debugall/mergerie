'use strict';
/* Rapports : filtre couleur, sélecteur de version, B7, B2, B3, conflit, TOP 1, « périmé ». */
// @expose badgeTicket, loadReports, noteClass, passeFiltreNote, reinitFiltreNote, reportRows, selectedMr, seuilPret
/* ---------- Rapports ---------- */
let selectedMr = null;
let reportRows = [];

/* ---- Filtre par couleur de note (stades « Reviewées » et « Traitées ») ----
   Trois cases indépendantes : on cherche « les rouges ET les oranges », pas une tranche.
   Tout coché = pas de filtre, et c'est l'état par défaut — un filtre resté actif d'une
   session à l'autre ferait croire à une liste vide. Il survit quand même au rechargement :
   décocher à chaque visite serait pire.

   Une carte SANS note (rapport dont aucune note n'a pu être extraite) n'appartient à aucune
   des trois couleurs. Elle reste visible tant qu'on ne filtre pas ; dès qu'on choisit des
   couleurs, elle sort — demander « les rouges » ne doit pas ramener des cartes grises. */
/* `none` = rapport dont AUCUNE note n'a pu être lue. C'est une classe comme les autres, sans
   quoi ces rapports quittaient la liste au premier filtre posé — sans case pour les rappeler,
   et sans que rien ne dise qu'ils existaient. */
const NOTE_CLASSES = ['good', 'mid', 'bad', 'none'];
const ANCIENNES_NOTE_CLASSES = ['good', 'mid', 'bad'];
let noteFilter = new Set(NOTE_CLASSES);
try {
  const brut = JSON.parse(localStorage.getItem('aidevtools_note_filter') || 'null');
  if (Array.isArray(brut)) {
    const garde = brut.filter((c) => NOTE_CLASSES.includes(c));
    /* Un filtre enregistré AVANT l'arrivée de « sans note » et qui portait les trois couleurs
       voulait dire « tout » : le relire à la lettre décocherait la nouvelle case et masquerait
       ces rapports sans que personne l'ait demandé. */
    const toutAvant = ANCIENNES_NOTE_CLASSES.every((c) => garde.includes(c));
    // Un filtre vide n'afficherait rien et n'aurait pas d'issue évidente : on revient à tout.
    if (garde.length && !toutAvant) noteFilter = new Set(garde);
  }
} catch { /* stockage indisponible ou valeur illisible : filtre par défaut */ }

const filtreNoteActif = () => noteFilter.size < NOTE_CLASSES.length;
const passeFiltreNote = (m) => !filtreNoteActif() || noteFilter.has(noteClass(m.note) || 'none');

/* « PRÊTE À MERGER » : le verdict que le SERVEUR a calculé (`src/review/decision.js`), le même que le brief du
   matin et que l'en-tête « Décision » du rapport. La règle vivait ici en double de celle du brief : deux règles
   pour la même phrase finissent par ne plus compter la même chose — et c'est justement le nombre annoncé le
   matin qu'on vient vérifier ici. `seuilPret` ne sert plus qu'au rappel de la modale d'approbation. */
let seuilPret = 8;
const estPreteAMerger = (m) => !!(m && m.decision && m.decision.verdict === 'ready');
let filtrePretActif = false;

async function loadReports(status = 'reviewed') {
  /* SQUELETTE AU PREMIER AFFICHAGE DE CE STADE. « Reviewées » et « Traitées » n'en avaient
     pas : sous latence, la colonne restait un blanc muet — impossible de distinguer « ça
     charge » de « il n'y a rien ». Un drapeau PAR STADE, parce qu'on passe de l'un à l'autre
     et que chacun a son premier affichage. */
  if (!stadeDejaCharge.has(status)) $('#reportList').innerHTML = skeleton(3);
  reportRows = await api(`/mrs?status=${status}`);
  stadeDejaCharge.add(status);
  listeChargee = true;
  renderFiltreAuteur();
  renderReports();
}
function renderReports() {
  const el = $('#reportList');
  const q = ($('#searchReview').value || '').toLowerCase().trim();
  majFiltreNote();
  if (!reportRows.length) {
    rendreVide(el, emptyState({ icon: 'doc',
      title: currentSeg === 'done' ? tr('report.empty.done.title') : tr('report.empty.none.title'),
      text: currentSeg === 'done' ? tr('report.empty.done.text') : tr('report.empty.none.text'),
      actions: [{ act: 'seg-to-review', label: tr('report.empty.action'), primary: true }] }));
    return;
  }
  const cherchees = ordonnerFile(filtrerPret(filtrerAuteur(q ? reportRows.filter((m) => matchMr(m, q)) : reportRows)));
  assurerCIForge(cherchees);       // l'état de la CI de la forge, pour les cartes affichées
  if (!cherchees.length) {
    rendreVide(el, emptyState({
      icon: 'search',
      title: tr('report.search.none', { q: esc(q) }),
      text: tr('report.search.count', { n: reportRows.length, total: reportRows.length }),
      actions: [{ act: 'clear-search', label: tr('report.search.clear') }],
    }));
    return;
  }
  const filtrees = cherchees.filter(passeFiltreNote);
  /* Tout masqué par les couleurs : le dire, et proposer la sortie. Une liste vide sans
     explication au-dessus de trois cases décochées se lit comme « il n'y a rien ». */
  if (!filtrees.length) {
    rendreVide(el, emptyState({
      icon: 'search',
      title: tr('review.filter.empty.title'),
      text: tr('review.filter.empty.text', { n: cherchees.length, count: cherchees.length }),
      actions: [{ act: 'clear-note-filter', label: tr('review.filter.clear'), primary: true }],
    }));
    return;
  }
  const { montres: rows, reste, pied } = trancheMrs(filtrees, 'rapports', selectedMr || mrMontree);
  const sig = [selectedMr, reste, ...rows.map((m) => [m.id, m.status, m.iid, m.title, m.project, m.author,
    m.reviewers, m.assignees, m.upvotes, m.is_draft,
    m.gitlab_created_at, m.ticket_key, m.ticket_url, m.forge, m.note && m.note.raw, m.closed_seen,
    m.note_detail && [m.note_detail.version, m.note_detail.n_resolved, m.note_detail.n_persistent, m.note_detail.n_new].join(','),
    m.size && [m.size.files, m.size.additions, m.size.deletions].join(','), m.updated_at,
    m.stale, m.verifiable, (m.cards || []).map((c) => c.agent_id).join(','),
    m.decision && [m.decision.verdict, m.decision.blockers.map((x) => x.code).join('+')].join(','),
    (m.lots || []).map((l) => l.id).join(','),
    m.verification && [m.verification.id, m.verification.verdict, m.verification.stale,
      m.verification.failed_count, m.verification.detail_source].join(','),
    sigCroise(m), sigTests(m), sigDeps(m), sigStack(m), sigRetouches(m),
    m.origin_task && [m.origin_task.id, m.origin_task.status].join(',')].join('\u0001'))].join('\u0002');
  const html = rows.map((m) => `
    <div class="card selectable report-card ${selectedMr === m.id ? 'active' : ''}" data-id="${m.id}">
      ${noteBadge(m.note, m)}
      <div class="report-main">
        <div class="title">${titreMr(m)}</div>
        <div class="meta">${esc(m.project)}${m.author ? ` · ${esc(m.author)}` : ''}${m.gitlab_created_at ? ` · ${dateHtml(m.gitlab_created_at, fmtDateHour(m.gitlab_created_at))}` : ''}${ticketLink(m.ticket_url, m.ticket_key)}</div>
        ${/* A13 — LA TAILLE ET LES LOTS, comme sur une carte à traiter. Le tri « petites
              d'abord » s'applique à ce stade aussi, et il triait sur une donnée que la carte
              ne montrait pas : on lisait une liste réordonnée sans voir selon quoi. Un lot,
              lui, dit que cette merge request ne se merge pas seule. */''}
        ${tailleMr(m)}
        <div class="report-tags">
          ${badgeTests(m)}
          ${badgeDeps(m)}
          ${(m.lots || []).slice(0, 2).map((l) => `<span class="tag" title="${esc(tr('mr.lot.title', { name: l.name }))}">${svgIco('inbox')} ${esc(l.name)}</span>`).join('')}
          <span class="tag mr-etat ${mrStatus(m.status).cls}">${mrStatus(m.status).label}</span>
          ${badgeDraft(m)}
          ${badgeGens(m)}
          ${badgeUpvotes(m)}
          ${fenteBrouillons(m)}
          ${badgeSeverites(m)}
          ${badgeCartes(m)}
          ${badgeTicket(m)}
          ${badgeStack(m)}
          ${badgeRetouches(m)}
          ${badgeCroise(m)}
          ${badgeConflit(m)}
          ${pastilleDecision(m)}
          ${pluginsHtml('mr-badge', m)}
          ${badgeCIForge(m)}
          ${verifyBadge(m.verification)}
          ${origineHtml(m)}
          ${/* Une MR déjà reviewée se vérifie aussi : la review est un avis, le verdict un fait. */''}
          ${m.verifiable ? `<button class="btn btn-sm" data-verify-report="${m.id}" title="${tr('verify.btn.verify-title')}">${svgIco('check')}${tr('verify.btn.verify')}</button>` : ''}
          ${mrFermetureTag(m)}
          ${m.stale ? `<span class="tag stale" data-stale-mr="${m.id}">${tr('mr.tag.stale')}</span>` : ''}
        </div>
      </div>
    </div>`).join('') + pied;
  if (!renderIfChanged(el, sig, html)) return;
  stagger('#reportList .card');
  // Une carte gardée par `morph` peut porter un `active` posé à la main (`openReport`) : on le réaligne.
  $$('#reportList .card').forEach((c) => c.classList.toggle('active', Number(c.dataset.id) === selectedMr));
  $$f('#reportList .card').forEach((c) => c.addEventListener('click', () => openReport(Number(c.dataset.id))));
  // Le bouton vit DANS une carte cliquable : sans cette coupure, vérifier ouvrirait aussi le rapport.
  $$f('#reportList [data-verify-report]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    busy(b, () => lancerVerification([Number(b.dataset.verifyReport)]));
  }));
  if (!selectedMr) renderReportPlaceholder();
}
// la recherche est partagée : #searchReview rafraîchit le stade courant

/* Cases et compteurs du filtre de note. Le compteur porte sur ce que la RECHERCHE a laissé,
   pas sur tout le stade : sinon « 3 rouges » resterait affiché à côté d'une liste filtrée
   qui n'en montre aucun. Il se lit donc « en cochant ceci, voilà ce qui apparaît ». */
function majFiltreNote() {
  const boite = $('#noteFilters');
  if (!boite) return;
  const q = ($('#searchReview').value || '').toLowerCase().trim();
  const base = q ? reportRows.filter((m) => matchMr(m, q)) : reportRows;
  const parCouleur = {};
  for (const m of base) {
    const c = noteClass(m.note) || 'none';   // les sans-note se comptent aussi : ils existent
    parCouleur[c] = (parCouleur[c] || 0) + 1;
  }
  $$('.note-pick', boite).forEach((c) => { c.checked = noteFilter.has(c.value); });
  const nPret = base.filter(estPreteAMerger).length;
  parCouleur.ready = nPret;
  $$('[data-nf-count]', boite).forEach((s) => { s.textContent = parCouleur[s.dataset.nfCount] || 0; });
  /* La case ne s'affiche que dans « Reviewées » : à traiter, aucune MR n'a de note, et une case
     qui ne peut rien cocher n'aide personne. */
  const pret = $('#filtrePret');
  if (pret) {
    pret.checked = filtrePretActif;
    const item = pret.closest('.nf-item');
    if (item) item.hidden = currentSeg !== 'reviewed';
  }
  boite.classList.toggle('is-filtering', filtreNoteActif());
  /* Rien à filtrer, rien à montrer : sur un stade vide, trois cases au-dessus d'un message
     « aucun rapport » n'aident personne. (Le stade « À traiter » masque toute la colonne :
     ses cartes n'ont pas de note — une MR n'y revient qu'après suppression de son rapport.) */
  boite.hidden = !reportRows.length;
}

function ecrireFiltreNote() {
  try { localStorage.setItem('aidevtools_note_filter', JSON.stringify([...noteFilter])); } catch { /* ignore */ }
}

function reinitFiltreNote() {
  noteFilter = new Set(NOTE_CLASSES);
  ecrireFiltreNote();
  renderReports();
}

onEl($('#filtrePret'), 'change', () => {
  filtrePretActif = !!$('#filtrePret').checked;
  renderReports();
});

$$('#noteFilters .note-pick').forEach((c) => c.addEventListener('change', () => {
  if (c.checked) noteFilter.add(c.value); else noteFilter.delete(c.value);
  /* Tout décocher afficherait une liste vide dont la sortie n'est pas évidente — la case
     qu'on vient de décocher est la seule à pouvoir la rouvrir. On revient donc à « tout ». */
  if (!noteFilter.size) noteFilter = new Set(NOTE_CLASSES);
  ecrireFiltreNote();
  renderReports();
}));

/* Couleur d'une note. Une seule définition des seuils, partagée par la pastille et par le
   filtre : deux tables de seuils finiraient par diverger, et une carte verte se retrouverait
   masquée en cochant « vert ». `null` = pas de note extraite du rapport. */
function noteClass(note) {
  if (!note || note.value == null) return null;
  return note.value >= 0.7 ? 'good' : (note.value >= 0.4 ? 'mid' : 'bad');
}

// Pastille de note globale colorée (vert = bon, orange = moyen, rouge = mauvais).
/* CE QUE LE SÉLECTEUR DE VERSION DIT UNE FOIS LE RAPPORT OUVERT. Le badge portait la note et
   rien d'autre : pour savoir de quelle passe elle vient, ce qu'elle a résolu et si elle porte
   encore sur le code actuel, il fallait ouvrir. Le survol le dit — c'est déjà dans la charge
   utile de la liste, aucune requête de plus. */
function detailNote(m) {
  const d = m && m.note_detail;
  const bouts = [];
  if (d && d.version) bouts.push(`v${d.version}`);
  if (d && d.at) bouts.push(fmtDate(d.at));
  /* « par Claire », quand l'équipe partage un dépôt de données. Le nom vient de git — celui qui
     a commité le fichier du rapport —, donc aucune colonne à tenir et rien à saisir. En
     mono-poste il n'y en a pas, et « par moi » sur chaque ligne n'apprendrait rien. */
  if (d && d.author) bouts.push(tr('share.by', { name: d.author }));
  if (d && d.n_resolved) bouts.push(tr('review.note.detail.resolved', { n: d.n_resolved, count: d.n_resolved }));
  if (d && d.n_persistent) bouts.push(tr('review.note.detail.persistent', { n: d.n_persistent, count: d.n_persistent }));
  if (d && d.n_new) bouts.push(tr('review.note.detail.new', { n: d.n_new, count: d.n_new }));
  if (m && m.stale) bouts.push(tr('review.note.detail.stale'));
  return bouts.join(' · ');
}
/* Un nombre est une porte, ici aussi : la review la plus chère s'ouvre. */
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-stat-mr]');
  if (!b) return;
  navTab('review'); openReport(Number(b.dataset.statMr));
});

document.addEventListener('click', (e) => {
  if (!(e.target.closest && e.target.closest('[data-brief-pretes]'))) return;
  /* Le brief COMPTE ce qui ne demande plus rien ; la file, elle, n'a plus de puce pour les
     isoler. On mène donc au stade où elles vivent — « Reviewées » — et c'est là qu'on lit
     les badges carte par carte. */
  navReviews('reviewed');
});

/* B7 — UNE MR EN CONFLIT QUI N'EST PAS NÉE D'UNE SESSION. « Mettre à jour avec main » n'existe
   que pour les branches que l'outil a écrites : pour celle d'un collègue, il n'y avait rien —
   on allait la résoudre dans un terminal alors que l'écran de résolution vit deux onglets plus
   loin. Le badge y mène, pré-rempli dans le sens qui débloque : on fusionne la branche CIBLE
   (`main`) DANS la branche de la merge request, ce qui est exactement le rattrapage. Rien
   n'est lancé : le formulaire est posé, « Préparer le merge » reste à cliquer. */
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-mr-conflit]');
  if (!b) return;
  const m = (toReviewRows.concat(reportRows)).find((x) => String(x.id) === b.dataset.mrConflit);
  if (!m) return;
  mergeMemoriser({ repo_id: m.repo_id, source: m.target_branch, target: m.source_branch });
  navTab('git');
  showGitSub('merge');
  toast(tr('toast.conflict-to-merge', { iid: m.iid, base: m.target_branch || '' }));
});

/* ---------- L'état de la CI DE LA FORGE (pipelines GitLab, check-runs GitHub) ----------
   Le badge d'un serveur de CI (un plugin, cible « mr-badge ») ne vaut que pour qui en a un. Tout le monde a une CI sur sa forge,
   et rien ne la lisait : un point vert / rouge / en cours sur la carte, avec le lien. Demandé en
   un lot pour les cartes affichées, gardé une minute, jamais dans le polling. */
const CI_FORGE = new Map();   // mrId -> { state, url, label, at }
let ciForgeEnVol = null;
async function assurerCIForge(rows) {
  const ids = (rows || []).map((m) => m.id).filter((id) => {
    const c = CI_FORGE.get(id);
    return !c || Date.now() - c.at > 60000;
  }).slice(0, 60);
  if (!ids.length || ciForgeEnVol) return;
  ciForgeEnVol = api(`/mrs-ci?ids=${ids.join(',')}`).then((d) => {
    for (const id of ids) CI_FORGE.set(id, { ...((d && d[id]) || { state: 'none' }), at: Date.now() });
    for (const id of ids) {
      const slot = $(`[data-ci-forge-slot="${id}"]`);
      if (slot) slot.outerHTML = badgeCIForge({ id });
    }
  }).catch(() => {}).finally(() => { ciForgeEnVol = null; });
}
function badgeCIForge(m) {
  const c = CI_FORGE.get(m.id);
  if (!c) return `<span data-ci-forge-slot="${m.id}"></span>`;
  if (!c.state || c.state === 'none') return '';
  const cls = { success: 'done', failed: 'stale', running: 'to_review', pending: 'to_review', canceled: '' }[c.state] || '';
  const signe = { success: '✓', failed: '✗', running: '⋯', pending: '⋯', canceled: '–' }[c.state] || '?';
  const titre = tr(`mr.ci-forge.${c.state}`);
  /* LA COUVERTURE QUE LE PIPELINE DÉCLARE, à côté — celle de toute la suite, pas du diff, et le
     titre le dit. Sans chiffre (GitHub, pipeline en cours, pas de `coverage:`), rien. */
  /* Formatée dans la langue de l'APPLICATION, pas du navigateur (« 83,4 » ici, « 83.4 » là), et
     nommée : « 61 % » seul, entre deux puces CI, se lisait comme un taux de réussite. */
  const pct = c.coverage == null ? '' : Number(c.coverage).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 });
  const couv = pct ? `<span class="tag" data-ci-coverage="${m.id}" title="${esc(tr('mr.ci-forge.coverage', { pct }))}">${esc(tr('mr.ci-forge.coverage-short', { pct }))}</span>` : '';
  /* Un clic ouvre le détail (ci-forge.js) : les jobs, le journal d'un job, Enquêter. Le lien vers la forge est
     dans la modale — le badge seul ne disait pas pourquoi c'était rouge. */
  return `<button type="button" class="tag ${cls} rv-ci-badge rv-ci-${esc(c.state)}" data-ci-state="${esc(c.state)}" data-ci-forge="${m.id}" data-ci-ouvrir="${m.id}" title="${esc(`${titre} — ${tr('mr.ci-forge.open')}`)}">${tr('mr.ci-forge.label')} ${signe}</button>${couv}`;
}


/* ---------- B3 : ce que le TICKET dit de cette merge request ----------
   Vendredi la QA passe PROJ-1408 en « En revue » : la merge request attend depuis trois jours
   au milieu de onze cartes, et personne ne fait le lien. Deux situations méritent un mot, et
   deux seulement :
     — le ticket est passé EN REVUE et la merge request est encore à traiter : elle remonte ;
     — le ticket est TERMINÉ et la merge request est encore ouverte : quelque chose cloche.
   L'état vient des tickets SURVEILLÉS, la seule liste que le serveur connaisse hors ligne :
   aucun appel à Jira n'est fait pour dessiner une liste. */
/* EN CONFLIT — lu de `mr.has_conflicts`, que la forge a dit et que l'outil écrivait déjà
   (à la découverte, et à l'ouverture de la modale de merge). Personne ne le relisait entre
   deux ouvertures : on ouvrait la modale pour apprendre qu'on ne pouvait pas merger. Le badge
   porte le geste qui débloque — résoudre dans Git → Merge — parce qu'un badge qui constate
   sans offrir de suite ne fait qu'ajouter une mauvaise nouvelle. */
/* …ET EN RETARD, sans conflit : la cible a avancé de N commits que la branche n'a jamais vus. Ça se
   merge, mais le code n'a pas tourné avec ce que la cible apporte — le même geste de mise à jour
   vaut, avec la même voie par l'IA. `null` (pas encore su) n'affiche rien : on ne devine pas. */
function badgeConflit(m) {
  if (!m) return '';
  const conflit = !!m.has_conflicts;
  const retard = !conflit && Number(m.behind_by) > 0;
  if (!conflit && !retard) return '';
  const n = Number(m.behind_by) || 0;
  return (conflit
    ? `<button type="button" class="tag conflit" data-mr-conflit="${m.id}"`
      + ` title="${esc(tr('mr.tag.conflict-title', { target: m.target_branch || '' }))}">`
      + `${svgIco('alert')} ${esc(tr('mr.tag.conflict'))}</button>`
    : `<button type="button" class="tag retard" data-mr-conflit="${m.id}"`
      + ` title="${esc(tr('mr.tag.behind-title', { n, target: m.target_branch || '' }))}">`
      + `${svgIco('clock')} ${esc(tr('mr.tag.behind', { n }))}</button>`)
    /* …ET LA VOIE PAR L'IA, à côté. Résoudre soi-même dans Git → Merge est une voie ; l'autre est
       de confier à l'agent la mise à jour de la branche — fusionner la cible dans la branche, en
       comprenant ce que la branche voulait — et de relire avant de pousser. Par des commits AJOUTÉS,
       jamais un rebase : l'historique poussé reste intact et « Pousser » ne force pas. Le bouton
       ouvre la modale de session pré-remplie : rien n'est lancé ni poussé sans le clic suivant. */
    + ` <button type="button" class="btn btn-sm mr-rebase-ia" data-mr-rebase="${m.id}"`
    + ` title="${esc(tr('mr.rebase.button-title', { target: m.target_branch || '' }))}">`
    + `${svgIco('bot')} ${esc(tr('mr.rebase.button'))}</button>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-mr-rebase]');
  if (!b) return;
  const m = (toReviewRows.concat(reportRows)).find((x) => String(x.id) === b.dataset.mrRebase);
  if (!m) return;
  const vars = { iid: m.iid, branch: m.source_branch || '', target: m.target_branch || '', n: Number(m.behind_by) || 0 };
  openTaskForMr(m, {
    // Sans conflit, la consigne dit le retard plutôt qu'un conflit qui n'existe pas — le reste est le même.
    prompt: tr(m.has_conflicts ? 'mr.rebase.prompt' : 'mr.rebase.prompt-behind', vars),
    title: tr('mr.rebase.title', vars),
    commitMessage: tr('mr.rebase.commit', vars),
    label: tr('mr.rebase.label', vars),
    autoPush: false,
    forcePush: false,
    fromMrText: tr('task.from-mr-rebase', vars),
  }).catch((err) => toast(tr('toast.ouverture-impossible', { message: err.message }), true));
});
/* BROUILLON : « je n'ai pas fini ». Le badge ne bloque rien — le bouton « Reviewer » reste là,
   relire un brouillon exprès est une décision — mais il change ce qu'on attend du rapport, et
   il explique pourquoi la review automatique a laissé cette merge request de côté. */
/* TOP 1 — LES REMARQUES ÉCRITES ET JAMAIS ENVOYÉES, sur la carte. Trois commentaires inline
   rédigés dans le viewer puis oubliés ne laissaient aucune trace hors du viewer : la merge
   request se mergeait sans eux, et personne ne savait qu'ils avaient existé. Le badge mène au
   viewer, là où ils s'envoient. */
function badgeBrouillons(m) {
  const d = m && m.drafts;
  if (!d || !d.n) return '';
  return `<button type="button" class="tag draft-pending" data-drafts-mr="${m.id}"
    title="${esc(tr('mr.drafts.title', { n: d.n, count: d.n, when: d.depuis ? fmtDateTime(d.depuis) : '' }))}">`
    + `${svgIco('doc')} ${esc(tr('mr.drafts', { n: d.n, count: d.n }))}</button>`;
}

/* LE MÊME FAIT À DEUX ENDROITS. Le compteur du viewer et le badge de la carte comptent les
   mêmes remarques ; seul le premier se redessinait. On en supprimait une, le viewer disait
   « 2 » et la carte continuait d'annoncer « 3 remarques en attente » — et comme le badge sert
   justement à ne pas oublier ce travail, il envoyait relire un lot déjà vidé. Le badge est
   donc posé dans une FENTE nommée : le viewer la réécrit sur place, sans recharger la liste
   (et sans perdre le filtre, le tri ni la position de lecture). */
function fenteBrouillons(m) {
  return `<span class="draft-slot" data-drafts-slot="${m.id}">${badgeBrouillons(m)}</span>`;
}
/* Les lignes de liste gardées en mémoire portent la même donnée : sans elles, le prochain rendu
   (un filtre, une recherche) ressusciterait le compte périmé. */
function majCartesBrouillons(id, liste) {
  if (!id) return;
  const n = (liste || []).length;
  const dates = (liste || []).map((d) => d.created_at).filter(Boolean).sort();
  const d = n ? { n, depuis: dates[0] || null } : null;
  for (const rows of [toReviewRows, reportRows]) {
    const m = (rows || []).find((x) => x.id === id);
    if (m) m.drafts = d;
  }
  for (const fente of $$(`[data-drafts-slot="${id}"]`)) fente.innerHTML = badgeBrouillons({ id, drafts: d });
}
/* Quand des remarques sont créées AILLEURS que dans le viewer (« Mettre en brouillons » depuis
   le rapport), on relit le lot : la carte et le compteur tiennent le même compte. */
async function rafraichirBrouillons(mrId) {
  if (split.mrId === mrId) { await chargerBrouillons(); return; }
  try {
    const d = await api(`/mrs/${mrId}/comment-drafts`);
    majCartesBrouillons(mrId, d.drafts || []);
  } catch { /* le badge se remettra d'aplomb au prochain chargement de la liste */ }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-drafts-mr]');
  if (!b) return;
  const id = Number(b.dataset.draftsMr);
  navMrReport(id);
  await openSplit(id);
});

/* Un commit de tests poussé par l'étape tests d'une chaîne de validation, qu'aucune review ne couvre encore : la
   re-review incrémentale le relit. */
function badgeTestsNonRelus(m) {
  if (!m || !m.tests_non_relus) return '';
  return `<span class="tag stale" title="${esc(tr('mr.tag.tests-unreviewed-title', { sha: String(m.tests_non_relus).slice(0, 8) }))}">${esc(tr('mr.tag.tests-unreviewed'))}</span>`;
}
function badgeDraft(m) {
  if (!m || !m.is_draft) return '';
  return `<span class="tag draft" title="${esc(tr('mr.tag.draft-title'))}">${svgIco('edit')} ${esc(tr('mr.tag.draft'))}</span>`;
}

/* QUI PORTE la merge request, d'après la forge : les reviewers demandés et les assignés, relevés à
   la découverte. Deux pastilles distinctes — on ne demande pas la même chose à l'un et à l'autre —,
   trois noms au plus, le reste en infobulle. Rien quand la forge n'a désigné personne. */
const nomsForge = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
function pastilleGens(noms, cle, ico) {
  if (!noms.length) return '';
  const visibles = noms.slice(0, 3).join(', ') + (noms.length > 3 ? ` +${noms.length - 3}` : '');
  return `<span class="tag people" title="${esc(tr(cle, { who: noms.join(', ') }))}">${svgIco(ico)} ${esc(visibles)}</span>`;
}
function badgeGens(m) {
  if (!m) return '';
  return pastilleGens(nomsForge(m.reviewers), 'mr.tag.reviewers-title', 'eye')
    + pastilleGens(nomsForge(m.assignees), 'mr.tag.assignees-title', 'users');
}
/* LES 👍 de la forge (upvotes GitLab, réaction +1 GitHub) : combien de collègues ont déjà dit
   « pour moi c'est bon » sans passer par une approbation formelle. Rien à zéro. */
function badgeUpvotes(m) {
  const n = Number(m && m.upvotes) || 0;
  if (n <= 0) return '';
  return `<span class="tag upvotes" title="${esc(tr('mr.tag.upvotes-title', { n, count: n }))}">${svgIco('thumbs-up')} ${n}</span>`;
}

function badgeTicket(m) {
  if (!m || !m.ticket_category) return '';
  if (m.ticket_category === 'indeterminate' && m.status === 'to_review') {
    return `<span class="tag to_review" title="${esc(tr('mr.ticket.in-review.title', { key: m.ticket_key || '', status: m.ticket_status || '' }))}">${esc(tr('mr.ticket.in-review'))}</span>`;
  }
  if (m.ticket_category === 'done' && !m.closed_seen) {
    return `<span class="tag stale" title="${esc(tr('mr.ticket.done-open.title', { key: m.ticket_key || '', status: m.ticket_status || '' }))}">${esc(tr('mr.ticket.done-open'))}</span>`;
  }
  return '';
}
/* Le classement de la file : une merge request dont le ticket est passé en revue passe DEVANT.
   Tri stable — à état de ticket égal, l'ordre du serveur est conservé. */
const rangTicket = (m) => (m && m.ticket_category === 'indeterminate' && m.status === 'to_review' ? 0 : 1);

/* ---------- « Périmé », mais de combien ? ----------
   Le badge portait un mot sans mesure. Le compte des commits arrivés depuis la review, et
   leurs messages, disent si la re-review incrémentale coûtera trois lignes ou un refactoring.
   Demandé AU SURVOL seulement — c'est un appel à la forge par merge request — et mis en cache
   pour la durée de la page : on survole le même badge dix fois en parcourant une liste. */
const cacheStale = new Map();
async function chargerStale(id) {
  if (cacheStale.has(id)) return cacheStale.get(id);
  let d = { known: false, count: 0, commits: [] };
  try { d = await api(`/mrs/${id}/stale-commits`); } catch { /* forge injoignable : on ne sait pas */ }
  cacheStale.set(id, d);
  return d;
}
document.addEventListener('mouseover', async (e) => {
  const b = e.target.closest && e.target.closest('[data-stale-mr]');
  if (!b || b.dataset.staleFait === '1') return;
  b.dataset.staleFait = '1';
  const d = await chargerStale(Number(b.dataset.staleMr));
  if (!d.known || !d.count) return;
  b.textContent = `${tr('mr.tag.stale')} · ${tr('mr.stale.commits', { n: d.count, count: d.count })}`;
  /* Les messages en info-bulle : c'est ce qui dit la NATURE du changement, pas seulement son
     volume. Dix au plus — au-delà, la réponse est de toute façon « il faut relire ». */
  b.dataset.tip = d.commits.map((c) => `${c.sha} ${c.title}`).join('\n');
  showTip(b);            // on survole déjà : la bulle doit apparaître maintenant, pas au suivant
});

/* B2 — LA SESSION QUI A PRODUIT CETTE BRANCHE, sur le rapport. Le chemin inverse (session →
   MR) est partout ; celui-ci manquait, et c'est pourtant celui qu'on suit après « Faire
   corriger » : « est-ce que ça tourne ? ». La puce mène à la carte, où « Envoyer un suivi » et
   « Reprendre le rapport » existent déjà — on ne refait pas leur geste ici. */
/* La merge request d'où l'on part voyage avec le bouton : le bandeau d'atterrissage dans Dev IA
   dit « issue de la merge request !12 de grp/app, branche feature/x ». */
function origineAttrs(m) {
  const t = m.origin_task;
  return `data-go-session="${t.id}" data-go-kind="${esc(t.kind || 'code')}" data-go-from="!${m.iid}" data-go-project="${esc(m.project || '')}" data-go-branch="${esc(m.source_branch || '')}"`;
}
function origineHtml(m) {
  const t = m && m.origin_task;
  if (!t || !t.id) return '';
  const enCours = t.status === 'running';
  return `<button type="button" class="tag${enCours ? ' run' : ''}" ${origineAttrs(m)}
    title="${esc(tr('report.origin.title', { label: t.label || '' }))}">${svgIco('bot')} ${esc(tr(enCours ? 'report.origin.running' : 'report.origin', { id: t.id }))}</button>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-go-session]');
  if (!b) return;
  const d = b.dataset;
  ouvrirSession(d.goSession, d.goKind, { depuis: d.goFrom ? { mr: d.goFrom, project: d.goProject, branch: d.goBranch } : null });
});

