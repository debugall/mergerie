'use strict';
/* La carte d'une merge request : sa taille, ses notes, l'édition d'un commentaire, le suivi de résolution, les constats ; les boutons contextuels. */
// @expose noteBadge
// @expose SEV
/* ---------- La taille d'une merge request, sur sa carte ----------
   « Par laquelle commencer ? » se répondait en ouvrant trois cartes. Le nombre de fichiers, le
   volume de lignes et la date de dernière activité tiennent sur une ligne — et ce sont
   exactement les trois choses qu'on allait chercher. Rien n'est calculé ici : tout vient du
   relevé fait à la découverte, dans le même appel que les chemins modifiés. */
function tailleMr(m) {
  const s = m && m.size;
  const bouts = [];
  if (s && s.files) bouts.push(tr('mr.size.files', { n: s.files, count: s.files }));
  if (s && (s.additions || s.deletions)) {
    bouts.push(`<span class="diffstat"><span class="plus">+${s.additions || 0}</span> <span class="moins">−${s.deletions || 0}</span></span>`);
  }
  if (m && m.updated_at) bouts.push(`<span data-when="${esc(m.updated_at)}">${esc(tr('mr.size.activity', { when: depuis(m.updated_at) }))}</span>`);
  if (!bouts.length) return '';
  return `<div class="meta mr-taille">${bouts.join(' · ')}</div>`;
}

function noteBadge(note, m) {
  const cls = noteClass(note);
  if (!cls) return `<span class="note none" title="${tr('review.note.none')}">—</span>`;
  const detail = detailNote(m);
  const bulle = detail ? ` data-tip="${esc(detail)}"` : '';
  return `<span class="note ${cls}" title="${esc(tr('review.note.title'))}"${bulle}>${esc(fmtNote(note))}</span>`;
}

$('#btnResetReports').addEventListener('click', async () => {
  if (!await confirmDialog({ text: tr('confirm.reset-all'), confirmLabel: tr('ui.delete') })) return;
  try {
    const r = await api('/reports/reset', { method: 'POST' });
    selectedMr = null;
    renderReportPlaceholder();
    toast(tr('toast.rapport-s-supprime-s-repart', { deleted: r.deleted }));
    loadReports(currentSeg);
    loadToReview();
  } catch (e) { toast(e.message, true); }
});

/* HTML d'une note (auteur, date, corps markdown). Servie telle quelle par les commentaires
   généraux du rapport ET par les fils inline du visualiseur — une seule implémentation.
   `data-raw` garde le Markdown SOURCE : le corps affiché est du HTML rendu, il ne peut pas
   servir à repeupler l'éditeur sans reperdre la mise en forme d'origine. */
function noteHtml(n, mrId) {
  const edit = n.editable && n.id != null
    ? `<button type="button" class="cmt-edit-btn" data-note="${esc(n.id)}" data-mr="${esc(mrId)}"`
      + ` data-inline="${n.position ? 1 : 0}" title="${esc(tr('cmt.edit.title'))}">${tr('cmt.edit.btn')}</button>`
    : '';
  return `<div class="cmt" data-raw="${esc(n.body)}">`
    + `<div class="cmt-head"><b>${esc(n.author)}</b> <span class="muted">${fmtDate(n.created_at)}</span>`
    + `${n.resolved ? ` <span class="tag done">${tr('cmt.resolved')}</span>` : ''}`
    + `<span class="spacer"></span>${edit}</div>`
    + `<div class="cmt-body md">${mdToHtml(n.body)}</div></div>`;
}

/* Modification d'un commentaire déjà posté, en place : le corps rendu cède la place à un
   éditeur pré-rempli du Markdown source. Délégué une fois pour les deux endroits où des
   notes s'affichent — le geste et le rendu y sont identiques. */
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.cmt-edit-btn');
  if (!btn) return;
  const cmt = btn.closest('.cmt');
  const body = cmt.querySelector('.cmt-body');
  if (cmt.querySelector('.cmt-edit')) return;           // déjà en cours d'édition
  const ed = document.createElement('div');
  ed.className = 'cmt-editor cmt-edit';
  ed.innerHTML = '<textarea></textarea>'
    + `<div class="cmt-actions"><button type="button" class="btn btn-sm cmt-edit-cancel">${tr('ui.cancel')}</button>`
    + `<button type="button" class="btn btn-sm btn-primary cmt-edit-save">${tr('ui.save')}</button></div>`;
  const ta = ed.querySelector('textarea');
  ta.value = cmt.dataset.raw || '';
  body.hidden = true; btn.hidden = true;
  body.after(ed);
  ta.focus();

  const close = () => { ed.remove(); body.hidden = false; btn.hidden = false; };
  ed.querySelector('.cmt-edit-cancel').addEventListener('click', close);
  ed.querySelector('.cmt-edit-save').addEventListener('click', async () => {
    const text = ta.value.trim();
    if (!text) { toast(tr('cmt.edit.empty'), true); return; }
    const save = ed.querySelector('.cmt-edit-save');
    try {
      const d = await busy(save, () => api(`/mrs/${btn.dataset.mr}/notes/${encodeURIComponent(btn.dataset.note)}`, {
        method: 'PUT', body: { body: text, inline: btn.dataset.inline === '1' },
      }));
      // On réaffiche ce que la forge a RÉELLEMENT enregistré, pas ce qu'on a envoyé.
      cmt.dataset.raw = d.body || text;
      body.innerHTML = mdToHtml(cmt.dataset.raw);
      close();
      toast(tr('cmt.edit.done'));
    } catch (err) { toast(explainError(err.message), true); }
  });
});
/* Bloc « Répondre » d'un fil de discussion — et « Résoudre » / « Rouvrir » : ce qu'une re-review a
   vu disparaître se clôt d'ici, sans aller sur la forge. `resolved` est l'état du fil (celui de
   sa première note) ; `general` : un commentaire général n'a pas de fil à résoudre sur GitHub. */
function replyBtnHtml(discId, mrId, { resolved = false, general = false } = {}) {
  const resoudre = general ? '' : `<button class="cmt-resolve-btn" type="button" data-disc="${esc(discId)}" data-mr="${mrId}" data-resolved="${resolved ? 1 : 0}" title="${esc(tr(resolved ? 'cmt.unresolve.title' : 'cmt.resolve.title'))}">${resolved ? tr('cmt.unresolve.btn') : `✓ ${tr('cmt.resolve.btn')}`}</button>`;
  return `<div class="cmt-reply"><button class="cmt-reply-btn" type="button" data-disc="${esc(discId)}" data-mr="${mrId}" title="${tr('cmt.reply-thread.title', { forge: forgeLabel(split.forge) })}">↩ ${tr('cmt.reply.btn')}</button>${resoudre}</div>`;
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.cmt-resolve-btn');
  if (!btn) return;
  const vers = btn.dataset.resolved !== '1';
  try {
    const d = await busy(btn, () => api(`/mrs/${btn.dataset.mr}/discussions/${encodeURIComponent(btn.dataset.disc)}/resolve`, { method: 'POST', body: { resolved: vers } }));
    const fil = btn.closest('.cmt-thread, .inline-thread');
    // On réaffiche ce que la forge a ENREGISTRÉ, pas ce qu'on a demandé.
    const etat = !!(d && d.resolved);
    btn.dataset.resolved = etat ? '1' : '0';
    btn.textContent = etat ? tr('cmt.unresolve.btn') : `✓ ${tr('cmt.resolve.btn')}`;
    btn.title = tr(etat ? 'cmt.unresolve.title' : 'cmt.resolve.title');
    if (fil) {
      fil.classList.toggle('is-resolved', etat);
      const tete = fil.querySelector('.cmt-head');
      if (tete) {
        const tag = tete.querySelector('.tag.done');
        if (etat && !tag) tete.insertAdjacentHTML('beforeend', ` <span class="tag done">${tr('cmt.resolved')}</span>`);
        if (!etat && tag) tag.remove();
      }
    }
    toast(tr(etat ? 'cmt.resolve.done' : 'cmt.unresolve.done'));
  } catch (err) { toast(explainError(err.message), true); }
});

/* Le nombre porté par un onglet du rapport (« Commentaires 3 ») : rien à zéro — un « 0 » sur chaque onglet serait
   du bruit, et l'absence de nombre dit déjà qu'il n'y a rien à aller lire. */
function compteOnglet(sel, n) {
  const el = $(sel);
  if (!el) return;
  el.textContent = n ? String(n) : '';
  el.hidden = !n;
}
const SEUIL_FILTRES_CONSTATS = 6;
// Commentaires généraux (non-inline) de la MR, dans le détail du rapport.
async function loadMrComments(id) {
  const el = $('#mrComments');
  if (!el) return;
  try {
    const dd = await api(`/mrs/${id}/discussions`);
    const general = (dd.discussions || []).filter((d) => d.notes[0] && !d.notes[0].position);
    compteOnglet('#tabCountComments', general.length);
    if (!general.length) { el.innerHTML = `<p class="muted">${tr('cmt.none')}</p>`; return; }
    el.innerHTML = general.map((d) => `<div class="cmt-thread" data-disc="${esc(d.id)}">`
      + d.notes.map((n) => noteHtml(n, id)).join('') + replyBtnHtml(d.id, id, { resolved: !!(d.notes[0] && d.notes[0].resolved), general: String(d.id).startsWith('issue-') }) + '</div>').join('');
  } catch (e) { el.innerHTML = `<p class="muted">Commentaires indisponibles (${esc(e.message)})</p>`; }
}

/* Suivi de résolution : bandeau (résolus/persistants/nouveaux + évolution de la
   note) et liste des constats de la dernière passe. Chaque constat porte son état,
   avec la nuance « disparu » (non re-signalé, code inchangé) distincte de « résolu »
   (git-vérifié) — c'est le garde-fou du doc, rendu visible. */
// Clés écrites en toutes lettres (et non `tr('...' + status)`) pour rester
// greppables — c'est ce que vérifie npm run i18n:check.
const FINDING_STATUS = {
  resolved: { icon: svgIco('check'), cls: 'ok', key: 'resolution.status.resolved' },
  persistent: { icon: '●', cls: 'warn', key: 'resolution.status.persistent' },
  new: { icon: '+', cls: 'new', key: 'resolution.status.new' },
  disappeared: { icon: '~', cls: 'muted', key: 'resolution.status.disappeared' },
};
const SEV = {
  blocker: { cls: 'blocker', key: 'sev.blocker' },
  major: { cls: 'major', key: 'sev.major' },
  minor: { cls: 'minor', key: 'sev.minor' },
  info: { cls: 'info', key: 'sev.info' },
};

/* Joue une fois le compte des constats résolus. La clé (MR, version) vit en localStorage :
   elle doit survivre au rechargement de la page, sinon le tic revient à chaque F5. */
function jouerResolution(mrId, version, resolus) {
  if (!resolus || version < 2) return;
  const cle = `aidevtools_res_${mrId}_${version}`;
  try { if (localStorage.getItem(cle)) return; localStorage.setItem(cle, '1'); } catch { return; }
  const chip = $('#resolutionBox .res-chip.ok');
  if (!chip) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;  // le résultat, pas le trajet
  const texte = chip.textContent;
  const t0 = performance.now(); const dur = 700;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const n = Math.round(resolus * (1 - (1 - k) ** 3));
    chip.textContent = texte.replace(String(resolus), String(n));
    if (k < 1 && !document.hidden) requestAnimationFrame(step); else chip.textContent = texte;
  };
  requestAnimationFrame(step);
}

async function renderResolution(id, versions) {
  const box = $('#resolutionBox');
  if (!box) return;
  const latest = versions[0];
  if (!latest) { box.hidden = true; return; }
  /* LE BANDEAU N'ARRIVE QU'À LA DEUXIÈME PASSE ; LA LISTE DES CONSTATS EXISTE DÈS LA PREMIÈRE.
     Les deux vivaient dans la même boîte, et la boîte entière était masquée faute de delta à
     raconter : une review d'UNE SEULE passe n'affichait donc aucun constat, aucune gravité,
     aucun filtre — alors que la liste était là, complète, dans la réponse du serveur. Invisible
     tant qu'on reviewe ses propres merge requests (on relance, on passe en v2) ; systématique
     sur une review REÇUE d'un collègue, qui arrive avec sa passe unique et rien d'autre. */
  const r = latest.resolution;
  // Évolution de la note entre l'avant-dernière et la dernière passe.
  const prev = versions[1];
  const noteFrom = prev ? prev.note10 : null;
  const noteTo = latest.note10;
  const noteBit = (noteFrom != null && noteTo != null && noteFrom !== noteTo)
    ? ` · ${tr('resolution.note-evo', { from: noteFrom, to: noteTo })}` : '';
  const bits = !r ? '' : [
    r.resolved ? `<span class="res-chip ok">${tr('resolution.resolved', { n: r.resolved, count: r.resolved })}</span>` : '',
    r.persistent ? `<span class="res-chip warn">${tr('resolution.persistent', { n: r.persistent, count: r.persistent })}</span>` : '',
    r.new ? `<span class="res-chip new">${tr('resolution.new', { n: r.new, count: r.new })}</span>` : '',
    r.disappeared ? `<span class="res-chip muted" title="${tr('resolution.disappeared-hint')}">${tr('resolution.disappeared', { n: r.disappeared, count: r.disappeared })}</span>` : '',
  ].filter(Boolean).join('');
  /* LE CONTRÔLE DES CONSTATS de cette passe : contrôlés avant la note, ou brouillon non vérifié.
     Rien pour une passe d'avant la fonctionnalité, ou faite réglage décoché. */
  const fc = latest.findings_check;
  const chipControle = fc === 'verified'
    ? `<span class="res-chip ok" data-findings-check="verified" title="${esc(tr('review.check.badge-tip'))}">🔎 ${esc(tr('review.check.badge'))}</span>`
    : fc === 'unverified'
      ? `<span class="res-chip warn" data-findings-check="unverified" title="${esc(tr('review.check.badge-unverified-tip'))}">⚠ ${esc(tr('review.check.badge-unverified'))}</span>`
      : '';
  const banniere = r ? `<div class="resolution-banner">
      <span class="res-title">${tr('resolution.title', { v: latest.version })}</span>${bits}<span class="res-note">${noteBit}</span>
    </div>` : '';
  /* LES CONSTATS ÉCARTÉS à cette passe : par une décision du chantier (on mène au chantier, où l'on revient sur
     la décision) ou rejetés à la main sur cette MR (qui, pourquoi, et « Annuler »). Déplié au clic. */
  const ec = latest.ecartes_chantier || [];
  const chipEcartes = ec.length
    ? `<details class="res-ecartes" data-ecartes><summary class="res-chip muted">${esc(tr('review.rejet.ecartes', { n: ec.length, count: ec.length }))}</summary><ul>${ec.map((x) => `<li>
        <span class="res-ecarte-quoi">${esc(x.file ? `${x.file} — ` : '')}${esc(x.title || '')}</span>
        ${x.source === 'rejet'
    ? `<span class="muted">${esc(tr('review.rejet.par', { who: x.author || '—', reason: x.reason || '' }))}</span> <button type="button" class="btn btn-sm" data-f-rejet-annuler="${esc(x.uid)}">${esc(tr('review.rejet.annuler'))}</button>`
    : `<a href="#/chantiers/${esc(x.workspace)}" data-chantier-ecartes>${esc(tr('review.rejet.par-chantier', { name: x.workspace_name || '' }))}</a>`}
      </li>`).join('')}</ul></details>`
    : '';
  const controleBox = chipControle || chipEcartes ? `<div class="reviews-findings-check">${chipControle}${chipEcartes}</div>` : '';
  box.innerHTML = `${banniere}${controleBox}<div id="findingsChips" class="findings-chips" hidden></div><div id="findingsList" class="findings-list"></div>`;
  box.hidden = false;
  /* Le compte des constats résolus se JOUE, une seule fois par (MR, version). C'est la seule
     micro-récompense de l'app entièrement dérivée d'un fait : l'IA avait trouvé huit choses,
     il en reste deux. Rejouée à chaque ouverture du rapport elle deviendrait un tic — d'où la
     clé mémorisée. Jamais sur une première review : il n'y a rien à résoudre. */
  if (r) jouerResolution(id, latest.version, r.resolved);

  // Liste détaillée des constats de la dernière passe.
  const list = $('#findingsList');
  let data;
  /* Sans bandeau, la boîte n'a que la liste à montrer : pas de constat, pas de boîte — sinon
     l'écran gagnerait un cadre vide là où il n'y avait rien. */
  const vide = () => { list.hidden = true; if (!r) box.hidden = true; };
  try { data = await api(`/mrs/${id}/findings`); } catch { vide(); return; }
  /* « Annuler » ne vaut que pour un rejet TOUJOURS en place : un rejet déjà annulé (ici ou par un collègue)
     n'en propose plus. */
  const rejetsEnPlace = new Set((data.rejets || []).map((x) => x.uid));
  $$('[data-f-rejet-annuler]', box).forEach((b) => { if (!rejetsEnPlace.has(b.dataset.fRejetAnnuler)) b.remove(); });
  const rejetDe = (f) => (data.rejets || []).find((x) => x.fingerprint === f.fingerprint && (!x.file || !f.file || x.file === f.file));
  if (!data.findings || !data.findings.length) { vide(); return; }
  list.dataset.chantiers = (data.chantiers || []).length ? '1' : '';
  list.innerHTML = data.findings.map((f) => {
    const st = FINDING_STATUS[f.status] || { icon: '·', cls: '', key: null };
    const sv = SEV[f.severity] || SEV.minor;
    /* UN CONSTAT EST UNE PORTE. Il nommait un fichier et une ligne, et il fallait ouvrir le
       code, chercher le fichier dans l'arbre, descendre à la ligne, cliquer « + » et retaper
       le constat en le reformulant. Le chemin devient un lien : la visionneuse s'ouvre sur
       cette ligne, l'éditeur de commentaire dessous, pré-rempli du constat. Il reste un
       BROUILLON comme tout commentaire inline — on relit, on ajuste, on envoie groupé. */
    const loc = f.file
      ? `<button type="button" class="f-loc" data-finding-go="${esc(f.file)}" data-fline="${f.line || ''}" data-ftitle="${esc(f.title || '')}" title="${esc(tr('report.finding.go-title'))}"><code>${esc(f.file)}${f.line ? ':' + f.line : ''}</code></button>`
      : '';
    /* RÉFUTÉ PAR LE CONTRÔLE : sorti du rapport, donc sans geste — on le montre pour qu'il se voie. */
    if (f.hors_suivi) {
      return `<div class="finding f-muted" data-sev="${esc(f.severity || 'minor')}" data-status="" data-etat="${esc(f.etat)}">
        <span class="f-mark">·</span>
        <span class="f-sev sev-${sv.cls}">${esc(tr(sv.key))}</span>
        ${etatConstatHtml(f)}
        ${f.file ? `<code>${esc(f.file)}${f.line ? ':' + esc(f.line) : ''}</code>` : ''}
        <span class="f-title">${esc(f.title || '')}</span>
        ${constatRegleHtml(f.rule)}
      </div>`;
    }
    return `<div class="finding f-${st.cls}" data-sev="${esc(f.severity || 'minor')}" data-status="${esc(f.status || '')}" data-etat="${esc(f.etat || '')}">
        <span class="f-mark" title="${st.key ? esc(tr(st.key)) : ''}">${st.icon}</span>
        <span class="f-sev sev-${sv.cls}">${esc(tr(sv.key))}</span>
        ${etatConstatHtml(f)}
        ${loc}
        <span class="f-title">${esc(f.title || '')}</span>
        ${constatRegleHtml(f.rule)}
        ${/* A6 — UN CONSTAT MÈNE À UNE QUESTION OU À UNE CORRECTION CIBLÉE. Il ne menait qu'au
              code : pour demander « pourquoi celui-là ? », il fallait descendre au champ de
              questions et retaper le constat ; pour le faire corriger, on envoyait le rapport
              ENTIER, quarante constats compris, pour en faire traiter un. */''}
        <span class="f-actions">
          <button type="button" class="btn btn-sm btn-ghost f-ask" data-f-ask="${esc(f.title || '')}" data-f-file="${esc(f.file || '')}" data-f-line="${f.line || ''}" title="${esc(tr('report.finding.ask-title'))}">${svgIco('info')}</button>
          ${/* …ET À UN BROUILLON, SEUL. « Mettre en brouillons » pose tout le rapport ; on veut
                souvent n'en garder qu'un ou deux. Pas de bouton sans ligne ni sur un constat
                résolu : il n'y a rien où l'accrocher. */''}
          ${f.file && f.line && f.status !== 'resolved' ? `<button type="button" class="btn btn-sm btn-ghost f-draft" data-f-draft="${esc(f.fingerprint || '')}" title="${esc(tr('report.finding.draft-title'))}">${svgIco('doc')}</button>` : ''}
          ${(() => {
    /* REJETER, sur toute MR : un faux positif ne revient plus, et ni « Corriger » ni Converger ne le traitent.
       Déjà rejeté (depuis cette passe) : on le dit, et l'on peut annuler. */
    if (f.status === 'resolved') return '';
    const rj = rejetDe(f);
    if (rj) return `<span class="tag f-rejete" title="${esc(tr('review.rejet.par', { who: rj.author || '—', reason: rj.reason }))}">${esc(tr('review.rejet.rejete'))}</span><button type="button" class="btn btn-sm btn-ghost" data-f-rejet-annuler="${esc(rj.uid)}">${esc(tr('review.rejet.annuler'))}</button>`;
    return `<button type="button" class="btn btn-sm btn-ghost f-rejet" data-f-rejet="${esc(f.fingerprint || '')}" data-f-file="${esc(f.file || '')}" data-f-title="${esc(f.title || '')}" title="${esc(tr('review.rejet.titre'))}">${esc(tr('review.rejet.bouton'))}</button>`;
  })()}
          <button type="button" class="btn btn-sm btn-ghost f-fix" data-f-fix="${esc(f.title || '')}" data-f-file="${esc(f.file || '')}" data-f-line="${f.line || ''}" data-f-sev="${esc(f.severity || '')}" title="${esc(tr('report.finding.fix-title'))}">${svgIco('bot')}</button>
        </span>
        ${/* DEPUIS QUAND. « Persistant » dit « déjà là à la passe d'avant » ; il ne dit pas
              qu'un constat traîne depuis la première review. Trois passes plus tard, c'est
              exactement la différence entre « pas encore corrigé » et « jamais corrigé ». */''}
        ${f.since && f.since < data.version ? `<span class="f-since muted" title="${esc(tr('report.finding.since.title', { v: f.since }))}">${esc(tr('report.finding.since', { v: f.since }))}</span>` : ''}
      </div>`;
  }).join('');
  /* A10 — LES CONSTATS SE FILTRENT PAR GRAVITÉ. La liste était plate : sur un rapport à
     quarante constats, les deux bloquants se cherchaient à l'œil parmi les « info ». Les chips
     MASQUENT, comme partout ailleurs — et « masquer les résolus » enlève le bruit d'une
     troisième passe, où l'essentiel de la liste est déjà traité. */
  const parSev = {};
  for (const f of data.findings) parSev[f.severity] = (parSev[f.severity] || 0) + 1;
  const parEtat = {};
  for (const f of data.findings) if (f.etat) parEtat[f.etat] = (parEtat[f.etat] || 0) + 1;
  const resolus = data.findings.filter((f) => f.status === 'resolved').length;
  // Le titre de la zone « Constats » porte le décompte : combien, et dans quel état, avant de lire la liste.
  const compte = $('#zoneConstatsCompte');
  if (compte) {
    compte.textContent = [tr('report.zone.findings.count', { n: data.findings.length, count: data.findings.length }),
      ...ORDRE_ETATS.filter((k) => parEtat[k]).map((k) => `${parEtat[k]} ${tr(DECISION_ETAT[k].key).toLowerCase()}`)].join(' · ');
  }
  const chips = $('#findingsChips');
  if (chips) {
    /* SOUS SIX CONSTATS, PAS DE FILTRES : cinq lignes se lisent d'un regard, et une rangée de puces au-dessus de deux
       constats est plus longue à lire qu'eux. Les gestes (« en brouillons », « masquer les résolus ») restent. */
    const filtrable = data.findings.length >= SEUIL_FILTRES_CONSTATS;
    chips.innerHTML = ['blocker', 'major', 'minor', 'info']
      .filter((k) => filtrable && parSev[k])
      .map((k) => `<button type="button" class="chip${sevMasquees.has(k) ? '' : ' active'}" aria-pressed="${sevMasquees.has(k) ? 'false' : 'true'}" data-f-sev-chip="${k}"
        title="${esc(tr('report.finding.chip-title'))}">${esc(tr((SEV[k] || SEV.minor).key))} <span class="muted">${parSev[k]}</span></button>`).join('')
      /* …ET PAR ÉTAT, en toutes lettres : ce que l'en-tête « Décision » compte se retrouve ici d'un clic. */
      + ORDRE_ETATS.filter((k) => filtrable && parEtat[k]).map((k) => `<button type="button" class="chip${etatsMasques.has(k) ? '' : ' active'}" aria-pressed="${etatsMasques.has(k) ? 'false' : 'true'}" data-f-etat-chip="${k}"
        title="${esc(tr('report.finding.etat-chip-title'))}">${esc(tr(DECISION_ETAT[k].key))} <span class="muted">${parEtat[k]}</span></button>`).join('')
      + (resolus ? `<label title="${esc(tr('report.finding.hide-resolved-title'))}" class="inline-check"><input type="checkbox" id="masquerResolus"${masquerResolus ? ' checked' : ''} />
        <span>${esc(tr('report.finding.hide-resolved', { n: resolus, count: resolus }))}</span></label>` : '')
      /* A7 — HUIT CONSTATS, HUIT OUVERTURES DU VIEWER. Les poser en commentaires demandait, pour
         chacun, de chercher le fichier, descendre à la ligne, cliquer « + » et recopier le
         constat. Ils portent déjà leur fichier et leur ligne : ce sont des brouillons inline
         tout faits. Rien n'est envoyé — on relit et on envoie groupé, comme d'habitude. */
      + `<span class="spacer"></span>
        <button type="button" class="btn btn-sm" data-f-drafts="all" title="${esc(tr('report.finding.drafts-all-title'))}">${svgIco('doc')}${esc(tr('report.finding.drafts-all'))}</button>
        ${parSev.blocker ? `<button type="button" class="btn btn-sm" data-f-drafts="blocking" title="${esc(tr('report.finding.drafts-blocking-title'))}">${esc(tr('report.finding.drafts-blocking', { n: parSev.blocker, count: parSev.blocker }))}</button>` : ''}`;
    chips.hidden = data.findings.length < 2;
    $$('#findingsChips [data-f-drafts]').forEach((b) => b.addEventListener('click', () => poserEnBrouillons(id, b,
      { blocking_only: b.dataset.fDrafts === 'blocking' }, (r) => {
        /* ON DIT CE QUI N'EST PAS PARTI. Un constat sans fichier ni ligne n'a pas d'endroit où
           s'accrocher, un brouillon identique existe déjà : taire ces deux cas ferait croire à
           un compte qui ne tombe pas juste. */
        const restes = [
          r.skipped_no_position ? tr('report.finding.drafts-skipped', { n: r.skipped_no_position, count: r.skipped_no_position }) : '',
          /* HORS DU DIFF : le cas le plus fréquent, et le seul qui surprend. Un constat peut
             parler d'une ligne que la branche n'a pas touchée — une remarque inline, non : la
             forge refuse la position, et l'écran l'afficherait collée à une ligne que personne
             n'a modifiée. On le dit plutôt que de compter juste sans expliquer. */
          r.skipped_outside_diff ? tr('report.finding.drafts-outside', { n: r.skipped_outside_diff, count: r.skipped_outside_diff }) : '',
          r.skipped_existing ? tr('report.finding.drafts-dup', { n: r.skipped_existing, count: r.skipped_existing }) : '',
        ].filter(Boolean).join(' · ');
        return `${tr('report.finding.drafts-done', { n: r.created, count: r.created })}${restes ? ` — ${restes}` : ''}`;
      })));
  }
  appliquerFiltreConstats();
  list.hidden = false;
  cablerDecision();   // la liste est là : les liens de l'en-tête qui y mènent redeviennent cliquables
}

/* « REJETER » UN CONSTAT, sur toute merge request : une raison (obligatoire — le bouton reste grisé tant
   qu'elle est vide), et, sur une MR de chantier, la case « Aussi comme décision du chantier », DÉCOCHÉE : un
   faux positif est le plus souvent local. Un petit formulaire sous le constat, pas une modale. */
async function rechargerConstats() {
  if (!selectedMr) return;
  const id = selectedMr;
  try { const versions = await api(`/mrs/${id}/versions`); if (id === selectedMr) await renderResolution(id, versions); } catch { /* l'écran se relira */ }
  /* Un rejet posé ou annulé change le VERDICT (un bloquant rejeté ne bloque plus) : l'en-tête « Décision » et la
     pastille de la carte se relisent — `keep` ne réécrit l'écran que si la décision a bougé. */
  if (id !== selectedMr) return;
  try { if (currentSeg !== 'to_review') await loadReports(currentSeg); if (id === selectedMr) await openReport(id, { keep: true }); } catch { /* l'écran se relira */ }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-f-rejet]');
  const envoi = e.target.closest && e.target.closest('[data-f-rejet-envoi]');
  const annuler = e.target.closest && e.target.closest('[data-f-rejet-annuler]');
  if (annuler && selectedMr) {
    try { await busy(annuler, () => api(`/mrs/${selectedMr}/findings/reject/${encodeURIComponent(annuler.dataset.fRejetAnnuler)}`, { method: 'DELETE' })); } catch (err) { toast(explainError(err.message), true); return; }
    toast(tr('review.rejet.annule'));
    await rechargerConstats();
    return;
  }
  if (b && selectedMr) {
    const ligne = b.closest('.finding');
    const deja = ligne.nextElementSibling && ligne.nextElementSibling.classList.contains('f-rejet-form');
    if (deja) { ligne.nextElementSibling.remove(); return; }
    const chantier = ($('#findingsList') || {}).dataset && $('#findingsList').dataset.chantiers === '1';
    ligne.insertAdjacentHTML('afterend', `<div class="f-rejet-form">
      <textarea rows="2" maxlength="4000" placeholder="${esc(tr('review.rejet.ph'))}" aria-label="${esc(tr('review.rejet.ph'))}"></textarea>
      <div class="f-rejet-actions">
        ${chantier ? `<label title="${esc(tr('review.rejet.aussi-chantier-title'))}" class="inline-check"><input type="checkbox" class="f-rejet-chantier" /> <span>${esc(tr('review.rejet.aussi-chantier'))}</span></label>` : ''}
        <span class="spacer"></span>
        <button type="button" class="btn btn-sm btn-primary" disabled data-f-rejet-envoi="${esc(b.dataset.fRejet)}" data-f-file="${esc(b.dataset.fFile)}" data-f-title="${esc(b.dataset.fTitle)}">${esc(tr('review.rejet.envoyer'))}</button>
      </div>
    </div>`);
    ligne.nextElementSibling.querySelector('textarea').focus();
    return;
  }
  if (!envoi || !selectedMr) return;
  const form = envoi.closest('.f-rejet-form');
  const caseChantier = form.querySelector('.f-rejet-chantier');
  try {
    await busy(envoi, () => api(`/mrs/${selectedMr}/findings/reject`, { method: 'POST', body: {
      fingerprint: envoi.dataset.fRejetEnvoi, file: envoi.dataset.fFile, title: envoi.dataset.fTitle,
      reason: form.querySelector('textarea').value, chantier: !!(caseChantier && caseChantier.checked),
    } }));
  } catch (err) { toast(explainError(err.message), true); return; }
  toast(tr(caseChantier && caseChantier.checked ? 'review.rejet.fait-chantier' : 'review.rejet.fait'));
  await rechargerConstats();
});
// La raison est obligatoire : le bouton s'allume quand elle n'est plus vide.
document.addEventListener('input', (e) => {
  const zone = e.target.closest && e.target.closest('.f-rejet-form textarea');
  if (!zone) return;
  const btn = zone.closest('.f-rejet-form').querySelector('[data-f-rejet-envoi]');
  if (btn) btn.disabled = !zone.value.trim();
});

/* Un constat ou tout le rapport en brouillons : même route, même suite. `dire` fait la phrase du
   toast à partir de la réponse — le lot compte, le constat seul explique. */
async function poserEnBrouillons(id, b, body, dire) {
  try {
    const r = await busy(b, () => api(`/mrs/${id}/comment-drafts/from-findings`, { method: 'POST', body }));
    toast(dire(r));
    openReport(id, { force: true });      // le badge « brouillons » de l'en-tête doit suivre
    await rafraichirBrouillons(id);       // et celui de la carte dans la liste, avec lui
  } catch (e) { toast(explainError(e.message), true); }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-f-draft]');
  if (!b || !selectedMr) return;
  poserEnBrouillons(selectedMr, b, { fingerprint: b.dataset.fDraft }, (r) => (r.created ? tr('report.finding.draft-done')
    : r.skipped_outside_diff ? tr('report.finding.draft-outside')
      : r.skipped_existing ? tr('report.finding.draft-dup')
        : tr('report.finding.drafts-skipped', { n: 1, count: 1 })));
});

/* Ce qui est masqué dans la liste des constats. En mémoire d'écran : c'est un coup d'œil, pas
   une préférence — on ne veut pas retrouver des constats cachés trois jours plus tard. */
let sevMasquees = new Set();
let etatsMasques = new Set();
let masquerResolus = false;
function appliquerFiltreConstats() {
  $$('#findingsList .finding').forEach((f) => {
    const masque = sevMasquees.has(f.dataset.sev) || etatsMasques.has(f.dataset.etat) || (masquerResolus && f.dataset.status === 'resolved');
    f.hidden = masque;
  });
  $$('#findingsChips [data-f-etat-chip]').forEach((c) => {
    const actif = !etatsMasques.has(c.dataset.fEtatChip);
    c.classList.toggle('active', actif);
    c.setAttribute('aria-pressed', String(actif));
  });
  $$('#findingsChips [data-f-sev-chip]').forEach((c) => {
    const actif = !sevMasquees.has(c.dataset.fSevChip);
    c.classList.toggle('active', actif);
    c.setAttribute('aria-pressed', String(actif));
  });
}
/* Où se trouve le constat, écrit une fois : le prompt le cite pour que l'IA n'ait pas à le
   rechercher, et la phrase reste lisible quand la ligne manque. */
function ouConstat(b) {
  const f = b.dataset.fFile;
  if (!f) return '';
  return b.dataset.fLine ? tr('report.finding.at', { file: f, line: b.dataset.fLine })
    : tr('report.finding.in', { file: f });
}

/* A6 — « POURQUOI CE CONSTAT ? » : la question part dans le champ des échanges de la revue, et
   n'attend qu'un clic de plus. On ne l'envoie PAS tout seul : une question coûte un appel IA,
   et c'est à l'utilisateur de décider ce qu'il demande — on lui fait gagner la frappe, pas la
   décision. */
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-f-ask]');
  if (!b) return;
  const champ = $('#askInput');
  if (!champ) return;
  // Le champ vit dans l'onglet « Poser une question » : on y va, sinon la question se remplirait hors de vue.
  const onglet = $('#reportDetail .tabbar button[data-view="ask"]');
  if (onglet && !onglet.classList.contains('active')) onglet.click();
  champ.value = tr('report.finding.ask-prompt', { title: b.dataset.fAsk, ou: ouConstat(b) });
  champ.scrollIntoView({ block: 'center', behavior: 'smooth' });
  champ.focus();
});

/* …et « CORRIGER CECI » : une session de codage sur CE constat, pas sur le rapport entier.
   Envoyer les quarante constats pour en faire traiter un fait rouvrir du code qu'on ne voulait
   pas voir toucher — et c'est le reproche le plus fréquent fait à « Faire corriger ». */
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-f-fix]');
  if (!b || !selectedMr) return;
  const m = reportRows.find((x) => x.id === selectedMr) || {};
  await openTaskForMr(m, {
    prompt: tr('report.finding.fix-prompt', { title: b.dataset.fFix, ou: ouConstat(b) }),
    commitMessage: `fix: ${String(b.dataset.fFix || '').slice(0, 60)}`,
  });
});

document.addEventListener('click', (e) => {
  const chip = e.target.closest && e.target.closest('[data-f-sev-chip]');
  if (!chip) return;
  const k = chip.dataset.fSevChip;
  if (sevMasquees.has(k)) sevMasquees.delete(k); else sevMasquees.add(k);
  appliquerFiltreConstats();
});
document.addEventListener('click', (e) => {
  const chip = e.target.closest && e.target.closest('[data-f-etat-chip]');
  if (!chip) return;
  const k = chip.dataset.fEtatChip;
  if (etatsMasques.has(k)) etatsMasques.delete(k); else etatsMasques.add(k);
  appliquerFiltreConstats();
});
document.addEventListener('change', (e) => {
  if (!e.target.matches || !e.target.matches('#masquerResolus')) return;
  masquerResolus = e.target.checked;
  appliquerFiltreConstats();
});

