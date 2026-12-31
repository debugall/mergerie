'use strict';
/* Git · Dépôt local → Chronologie : la frise de l'explorateur, lue dans le dossier (branches locales et d'origin
   réunies, tags sur la branche où ils ont été posés), et les tags qu'on y crée ou supprime — poussés sur origin
   par défaut. « Actualiser depuis origin » est dans l'en-tête du dépôt (`atlActualiser`) : il ne concerne pas que cet onglet. */
const ATL_CHRONO = { d: null, formOuvert: false, cible: '', jeton: 0 };

function atlChronoReinit() { ATL_CHRONO.d = null; ATL_CHRONO.formOuvert = false; ATL_CHRONO.cible = ''; }

const atlQ = (s) => (/^[\w./@+-]+$/.test(s) ? s : `"${String(s).replace(/"/g, '\\"')}"`);
function atlChronoCmdTag() {
  const nom = (($('#atlTagNom') || {}).value || '').trim() || '<tag>';
  const choisie = (($('#atlChronoForm .atl-tag-cible') || {}).value || '').trim() || 'HEAD';
  // Une branche qui n'existe que sur origin se désigne par `origin/<nom>`, comme le fait le serveur.
  const b = ATL_CHRONO.d && ATL_CHRONO.d.branches.find((x) => x.name === choisie);
  const cible = b && !b.local ? `origin/${choisie}` : choisie;
  const msg = (($('#atlTagMsg') || {}).value || '').trim();
  const pousser = $('#atlTagPousser') ? $('#atlTagPousser').checked : true;
  return [msg ? `git tag -a ${atlQ(nom)} -m ${atlQ(msg)} ${atlQ(cible)}` : `git tag ${atlQ(nom)} ${atlQ(cible)}`,
    pousser ? `git push origin refs/tags/${atlQ(nom)}` : ''].filter(Boolean);
}

function atlChronoFormHtml(d) {
  const cible = ATL_CHRONO.cible || d.courante || d.default || '';
  return `<div class="atl-chrono-form" id="atlChronoForm"${ATL_CHRONO.formOuvert ? '' : ' hidden'}>
    <input type="text" id="atlTagNom" placeholder="${esc(tr('git.atelier.chrono.tag-name'))}" aria-label="${esc(tr('git.atelier.chrono.tag-name'))}" />
    ${comboHtml('atl-tag-cible', { value: cible, label: cible, ph: tr('git.refs.search-ph') })}
    <input type="text" id="atlTagMsg" placeholder="${esc(tr('git.atelier.chrono.tag-message'))}" aria-label="${esc(tr('git.atelier.chrono.tag-message'))}" />
    <label title="${esc(tr('git.atelier.chrono.push-title'))}" class="atl-case"><input type="checkbox" id="atlTagPousser"${d.remote ? ' checked' : ' disabled'} /> <span>${esc(tr('git.atelier.chrono.push'))}</span></label>
    <button type="button" class="btn btn-sm btn-primary" id="atlTagCreer"${atlBulle('chrono-tag-create', atlChronoCmdTag())}>${svgIco('tag')}<span>${esc(tr('git.atelier.chrono.tag-create'))}</span></button>
  </div>`;
}

async function atlChronoRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  grille.innerHTML = `<div class="atl-chrono" id="atlChrono">${skeleton(3)}</div>`;
  /* Deux lectures peuvent se croiser (le dépôt relu, puis l'onglet recliqué) : seule la dernière dessine, sinon la plus
     lente redessinerait la frise par-dessus une popup déjà ouverte. */
  const jeton = ++ATL_CHRONO.jeton;
  let d;
  try { d = await atlGet('chrono'); }
  catch (e) { if (jeton === ATL_CHRONO.jeton && $('#atlChrono')) $('#atlChrono').innerHTML = errorBox(explainError(e.message)); return; }
  if (jeton !== ATL_CHRONO.jeton) return;
  ATL_CHRONO.d = d;
  atlChronoDessiner();
}

function atlChronoDessiner() {
  const box = $('#atlChrono'); const d = ATL_CHRONO.d; if (!box || !d) return;
  const q = (($('#atlChronoFiltre') || {}).value || '');
  box.innerHTML = `<div class="atl-chrono-barre">
      <button type="button" class="btn btn-sm" id="atlTagNouveau" aria-expanded="${ATL_CHRONO.formOuvert}">${svgIco('plus')}<span>${esc(tr('git.atelier.chrono.new-tag'))}</span></button>
      <input type="search" id="atlChronoFiltre" class="search atl-chrono-filtre" value="${esc(q)}" placeholder="${esc(tr('git.atelier.chrono.filter'))}" aria-label="${esc(tr('git.atelier.chrono.filter'))}" />
      <span class="muted atl-chrono-compte">${esc(tr('git.atelier.chrono.count', { b: d.branches.length, t: d.tags.length }))}</span>
    </div>
    ${atlChronoFormHtml(d)}
    ${d.branches.length ? '<div class="git-frise atl-chrono-frise"></div>' : `<p class="muted atl-vide">${esc(tr('git.atelier.chrono.empty'))}</p>`}`;
  wireCombo(box, 'atl-tag-cible', async () => d.branches.map((b) => ({ value: b.name, label: b.name, hint: b.default ? tr('git.refs.default-suffix') : '' })));
  atlChronoFrise(Number((ATL_CHRONO.mois)) || gitFriseMoisMemo());
}

function atlChronoFrise(mois) {
  const frise = $('#atlChrono .atl-chrono-frise'); if (!frise) return;
  ATL_CHRONO.mois = mois;
  frise.innerHTML = gitFriseHtml(ATL_CHRONO.d, mois);
  frise.dataset.q = String(($('#atlChronoFiltre') || {}).value || '').trim().toLowerCase();
  gitFriseAppliquer(frise);
}

/* La popup d'une branche (créer un tag sur sa pointe) ou d'un tag (le supprimer). */
function atlChronoPop(ancre, kind, nom) {
  const frise = $('#atlChrono .atl-chrono-frise'); const d = ATL_CHRONO.d;
  $$('.git-frise-pop').forEach((p) => p.remove());
  let infos; let geste; let recup = '';
  if (kind === 'tag') {
    const tg = d.tags.find((x) => x.name === nom); if (!tg) return;
    infos = gitFriseInfosTag(tg);
    geste = `<button type="button" class="btn btn-sm btn-danger" data-atl-tag-suppr${atlBulle('chrono-tag-delete', [d.remote ? `git push origin --delete refs/tags/${atlQ(nom)}` : '', `git tag -d ${atlQ(nom)}`])}>${svgIco('trash')}<span>${esc(tr('git.frise.suppr-tag'))}</span></button>`;
  } else {
    const b = d.branches.find((x) => x.name === nom); if (!b) return;
    const ligne = ancre.closest('[data-frise-branche]');
    infos = [...gitFriseInfosBranche(b, gitFriseIntervalle(b), ligne && ligne.dataset.friseInactive === '1'),
      tr(b.local && b.distante ? 'git.atelier.chrono.both' : b.local ? 'git.atelier.chrono.local-only' : 'git.atelier.chrono.origin-only')];
    const source = [b.origin, d.default].find((x) => x && x !== nom) || '';
    const verrou = b.default ? 'git.atelier.chrono.branch-default' : (b.local && d.courante === nom ? 'git.atelier.chrono.branch-current' : '');
    geste = `<button type="button" class="btn btn-sm" data-atl-tag-pointe>${svgIco('tag')}<span>${esc(tr('git.atelier.chrono.tag-tip'))}</span></button>`
      + `<button type="button" class="btn btn-sm" data-frise-recup-ouvrir>${svgIco('branch')}<span>${esc(tr('git.frise.recup.ouvrir'))}</span></button>`
      + (verrou ? `<span class="muted git-frise-pop-protege">${svgIco('lock')} ${esc(tr(verrou))}</span>`
        : `<button type="button" class="btn btn-sm btn-danger" data-atl-branche-suppr${atlBulle('chrono-branch-delete', atlChronoCmdSuppr(b))}>${svgIco('trash')}<span>${esc(tr('git.frise.suppr-branche'))}</span></button>`);
    recup = gitFriseRecupHtml(source);
  }
  const pop = document.createElement('div');
  pop.className = 'git-frise-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', nom);
  pop.dataset.kind = kind;
  pop.dataset.nom = nom;
  pop.innerHTML = `<div class="git-frise-pop-tete"><code>${esc(nom)}</code>`
    + `<button type="button" class="btn btn-sm btn-ghost git-frise-pop-fermer" aria-label="${esc(tr('ui.close'))}">${svgIco('close')}</button></div>`
    + infos.map((l) => `<div class="git-frise-pop-info muted">${esc(l)}</div>`).join('')
    + `<div class="git-frise-pop-gestes">${geste}</div>` + recup;
  frise.appendChild(pop);
  /* La locale ET celle d'origin, chacune son choix : `develop` en retard sur `origin/develop` ne dit pas la même
     chose. Le serveur relit origin avant de comparer. */
  if (recup) wireCombo(pop, 'git-frise-src', async () => d.branches.flatMap((x) => [
    ...(x.local && x.name !== nom ? [{ value: x.name, label: x.name, hint: x.default ? tr('git.refs.default-suffix') : '' }] : []),
    ...(x.distante ? [{ value: `origin/${x.name}`, label: `origin/${x.name}`, hint: x.default && !x.local ? tr('git.refs.default-suffix') : '' }] : []),
  ]));
  const rf = frise.getBoundingClientRect(); const ra = ancre.getBoundingClientRect();
  pop.style.left = Math.min(Math.max(0, ra.left - rf.left), Math.max(0, rf.width - pop.offsetWidth)) + 'px';
  gitFrisePopPlacer(pop, frise, { top: ra.top - rf.top, bottom: ra.bottom - rf.top });
  $('.git-frise-pop-gestes button', pop).focus({ preventScroll: true });
}

/* Les commandes d'une suppression de branche : sur origin d'abord, puis ici. */
function atlChronoCmdSuppr(b, pousser = true) {
  return [pousser && b.distante ? `git push origin --delete refs/heads/${atlQ(b.name)}` : '', b.local ? `git branch -D ${atlQ(b.name)}` : ''];
}

/* « Récupérer les modifications d'une branche » : le verdict, et le geste qui va avec. Propre : un commit de merge
   ici, pas poussé. En conflit, ou sur une branche qui n'est que sur origin : se placer dessus et merger, pour
   résoudre dans l'écran du dépôt. */
function atlChronoRecupRes(v, source, cible) {
  const d = ATL_CHRONO.d;
  // Ce que le serveur a vraiment comparé : `origin/<source>` quand la locale est en retard (relue après un fetch).
  const ref = v.source_ref || source;
  const seplacer = d.courante === cible ? '' : `<button type="button" class="btn btn-sm" data-atl-recup-merger${atlBulle('chrono-recup-merge', [`git switch ${atlQ(cible)}`, `git merge --no-edit ${atlQ(ref)}`])}>${esc(tr('git.atelier.chrono.recup-switch', { cible }))}</button>`;
  const merger = d.courante === cible ? `<button type="button" class="btn btn-sm" data-atl-recup-merger${atlBulle('chrono-recup-merge', `git merge --no-edit ${atlQ(ref)}`)}>${esc(tr('git.atelier.chrono.recup-merge', { source }))}</button>` : seplacer;
  if (v.etat === 'a_jour') return `<div class="git-frise-recup-ok">${svgIco('check')} ${esc(tr('git.frise.recup.a-jour', { source, cible }))}</div>`;
  if (v.etat === 'recupere') {
    const sha = String(v.commit_sha || '').slice(0, 8);
    if (v.pousse) return `<div class="git-frise-recup-ok">${svgIco('check')} ${esc(tr('git.atelier.chrono.recup-done-pushed', { source, cible, sha, distante: v.distante }))}</div>`;
    if (v.push_erreur) return `<div class="git-frise-recup-ko">${svgIco('alert')} ${esc(tr('git.atelier.chrono.recup-done-push-failed', { source, cible, sha, raison: v.push_erreur }))}</div>`;
    return `<div class="git-frise-recup-ok">${svgIco('check')} ${esc(tr('git.atelier.chrono.recup-done', { source, cible, sha }))}</div>`;
  }
  if (v.etat === 'propre') {
    /* La case « Pousser ensuite » : la cible part vers origin juste après le commit de merge, qu'elle soit la branche
       courante ou non (le push nomme la ref). Seulement s'il y a un origin ; le choix est retenu d'une fois sur l'autre. */
    const pousser = d.remote ? `<label title="${esc(tr('git.atelier.chrono.recup-push-title'))}" class="atl-case atl-recup-pousser"><input type="checkbox" data-atl-recup-pousser${atlMemo().recupPousser ? ' checked' : ''} />
        <span>${esc(tr('git.atelier.chrono.recup-push', { cible }))}</span></label>` : '';
    // Une cible qui n'est que sur origin : la branche locale est créée sur le commit de merge, sans s'y placer.
    const cmds = [...(v.cible_locale ? [] : [`git branch --track ${atlQ(cible)} origin/${atlQ(cible)}`]),
      d.courante === cible ? `git merge --no-ff ${atlQ(ref)}` : `git merge-tree --write-tree ${atlQ(cible)} ${atlQ(ref)}`,
      ...(d.remote ? [`git push origin ${atlQ(cible)}   # ${tr('git.atelier.chrono.recup-push-tip')}`] : [])];
    return `<div class="git-frise-recup-ok">${svgIco('check')} ${esc(tr('git.frise.recup.propre', { n: v.commits, count: v.commits, source }))}</div>`
      + `${v.cible_locale ? '' : `<div class="muted">${esc(tr('git.atelier.chrono.recup-cree', { cible }))}</div>`}${pousser}<button type="button" class="btn btn-sm btn-primary" data-atl-recup-go${atlBulle('chrono-recup', cmds)}>${esc(tr('git.frise.recup.go', { source }))}</button>`;
  }
  const fichiers = (v.conflits || []).slice(0, 5).map((x) => `<li><code>${esc(x)}</code></li>`).join('')
    + ((v.conflits || []).length > 5 ? `<li class="muted">${esc(tr('git.frise.recup.et-autres', { n: v.conflits.length - 5 }))}</li>` : '');
  const texte = v.etat === 'sans_ancetre' ? tr('git.frise.recup.sans-ancetre', { source, cible })
    : tr('git.frise.recup.conflit', { n: v.conflits.length, count: v.conflits.length, source });
  return `<div class="git-frise-recup-ko">${svgIco('alert')} ${esc(texte)}</div>`
    + (fichiers ? `<ul class="git-frise-recup-fichiers">${fichiers}</ul>` : '') + merger;
}

async function atlChronoRecup(pop, quoi, btn) {
  const cible = pop.dataset.nom;
  const source = ($('.git-frise-src', pop) || {}).value || '';
  const res = $('.git-frise-recup-res', pop);
  if (!source) { toast(tr('git.frise.recup.choisir'), true); return; }
  const d = ATL_CHRONO.d;
  if (quoi === 'merger') {
    // Se placer sur la branche (si besoin), puis le merge de l'en-tête : un conflit se résout dans l'écran du dépôt.
    const c = d.branches.find((x) => x.name === cible);
    const nomSource = source.startsWith('origin/') ? source.slice(7) : source;
    const s = d.branches.find((x) => x.name === nomSource);
    if (d.courante !== cible) {
      // Une branche distante se nomme `origin/<nom>` pour le serveur (`refs/remotes/origin/<nom>`).
      const r = await atlGeste(btn, () => atlPost('seplacer', c && !c.local ? { distante: `origin/${cible}` } : { branche: cible }));
      if (!r) return;
    }
    pop.remove();
    const distante = (source.startsWith('origin/') && s && s.distante) || (s && !s.local);
    await atlMerger(btn, distante ? `R:origin/${nomSource}` : `L:${nomSource}`);
    return;
  }
  const caseP = $('[data-atl-recup-pousser]', pop);
  const pousser = quoi === 'go' && !!(caseP && caseP.checked);
  if (quoi === 'go') atlMemoriser({ recupPousser: pousser });
  if (quoi === 'go' && !await confirmDialog({
    title: tr('git.frise.recup.go', { source }), text: tr('git.atelier.chrono.recup-confirm', { source, cible }),
    detail: tr(pousser ? 'git.atelier.chrono.recup-confirm-detail-push' : 'git.atelier.chrono.recup-confirm-detail', { cible }),
    confirmLabel: tr('git.frise.recup.go', { source }), danger: false,
  })) return;
  try {
    const v = await busy(btn, () => atlPost(quoi === 'go' ? 'branche/recup' : 'branche/recup/verifier', quoi === 'go' ? { source, cible, pousser } : { source, cible }));
    res.innerHTML = atlChronoRecupRes(v, source, cible);
    gitFrisePopPlacer(pop, $('#atlChrono .atl-chrono-frise'));
    if (v.etat === 'recupere') {
      const sha = String(v.commit_sha || '').slice(0, 8);
      if (v.push_erreur) toast(tr('git.atelier.chrono.recup-done-push-failed', { source, cible, sha, raison: v.push_erreur }), true);
      else toast(tr(v.pousse ? 'git.atelier.chrono.recup-done-pushed' : 'git.atelier.chrono.recup-done', { source, cible, sha, distante: v.distante }));
      ATL.logCharge = false;
      atlChronoRendre();
      atlCharger({ silencieux: true });
    }
  } catch (e) { res.innerHTML = errorBox(explainError(e.message)); }
}

async function atlChronoSupprBranche(nom, btn) {
  let a;
  try { a = await busy(btn, () => atlGet('branche/apercu', `&nom=${encodeURIComponent(nom)}`)); } catch (e) { toast(explainError(e.message), true); return; }
  const detail = [a.commits_seuls ? tr('git.atelier.chrono.branch-unique', { n: a.commits_seuls, count: a.commits_seuls }) : tr('git.atelier.chrono.branch-all-elsewhere'),
    tr('git.atelier.chrono.branch-restore', { cmd: `git branch ${atlQ(nom)} ${a.sha.slice(0, 12)}` })].join(' · ');
  const rep = await confirmDialog({
    title: tr('git.frise.suppr-branche'), text: tr(a.local ? 'git.atelier.chrono.branch-confirm' : 'git.atelier.chrono.branch-confirm-origin', { name: nom }),
    detail, confirmLabel: tr('ui.delete'), check: a.local && a.distante && a.remote ? { label: tr('git.atelier.chrono.branch-delete-origin'), checked: true } : null,
  });
  const ok = typeof rep === 'object' ? rep.ok : rep;
  if (!ok) return;
  const pousser = a.local ? (typeof rep === 'object' ? rep.checked : false) : true;
  let r;
  try { r = await busy(btn, () => atlPost('branche/supprimer', { nom, pousser })); } catch (e) { toast(explainError(e.message), true); return; }
  toast(tr(r.pousse ? (r.local ? 'git.atelier.chrono.branch-deleted-origin' : 'git.atelier.chrono.branch-deleted-origin-only') : 'git.atelier.chrono.branch-deleted', { name: nom, sha: String(r.sha || '').slice(0, 12) }));
  $$('.git-frise-pop').forEach((p) => p.remove());
  atlChronoRendre();
}

function atlChronoOuvrirForm(cible) {
  ATL_CHRONO.formOuvert = true;
  if (cible) ATL_CHRONO.cible = cible;
  atlChronoDessiner();
  $('#atlTagNom').focus();
}

async function atlChronoCreer(btn) {
  const nom = $('#atlTagNom').value.trim();
  if (!nom) { toast(tr('git.atelier.chrono.name-required'), true); $('#atlTagNom').focus(); return; }
  const body = { nom, cible: $('#atlChronoForm .atl-tag-cible').value, message: $('#atlTagMsg').value, pousser: $('#atlTagPousser').checked };
  let r;
  try { r = await busy(btn, () => atlPost('tag', body)); } catch (e) { toast(explainError(e.message), true); return; }
  if (body.pousser && !r.pousse) toast(tr('git.atelier.chrono.created-not-pushed', { name: r.nom, raison: r.erreur || '' }), true);
  else toast(tr(r.pousse ? 'git.atelier.chrono.created-pushed' : 'git.atelier.chrono.created', { name: r.nom }));
  ATL_CHRONO.formOuvert = false; ATL_CHRONO.cible = '';
  atlChronoRendre();
}

async function atlChronoSupprimer(nom, btn) {
  const d = ATL_CHRONO.d;
  const rep = await confirmDialog({
    title: tr('git.frise.suppr-tag'), text: tr('git.atelier.chrono.confirm-delete', { name: nom }),
    confirmLabel: tr('ui.delete'), check: d.remote ? { label: tr('git.atelier.chrono.delete-origin'), checked: true } : null,
  });
  const ok = typeof rep === 'object' ? rep.ok : rep;
  if (!ok) return;
  const pousser = typeof rep === 'object' ? rep.checked : false;
  let r;
  try { r = await busy(btn, () => atlPost('tag/supprimer', { nom, pousser })); } catch (e) { toast(explainError(e.message), true); return; }
  toast(tr(r.pousse ? 'git.atelier.chrono.deleted-origin' : (r.absent ? 'git.atelier.chrono.deleted-absent' : 'git.atelier.chrono.deleted'), { name: nom }));
  $$('.git-frise-pop').forEach((p) => p.remove());
  atlChronoRendre();
}

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('#atlChrono')) return;
  const b = e.target.closest('button');
  if (b && b.id === 'atlTagNouveau') { ATL_CHRONO.formOuvert = !ATL_CHRONO.formOuvert; atlChronoDessiner(); if (ATL_CHRONO.formOuvert) $('#atlTagNom').focus(); return; }
  if (b && b.id === 'atlTagCreer') { atlChronoCreer(b); return; }
  const mois = e.target.closest('[data-frise-mois]');
  if (mois) {
    const m = Number(mois.dataset.friseMois);
    try { localStorage.setItem(GIT_FRISE_MEMO, String(m)); } catch { /* stockage indisponible */ }
    atlChronoFrise(m);
    return;
  }
  if (e.target.closest('.git-frise-plus')) { const f = $('#atlChrono .atl-chrono-frise'); f.dataset.tout = '1'; gitFriseAppliquer(f); return; }
  const pop = e.target.closest('.git-frise-pop');
  if (pop) {
    if (e.target.closest('.git-frise-pop-fermer')) { pop.remove(); return; }
    if (e.target.closest('[data-atl-tag-pointe]')) { pop.remove(); atlChronoOuvrirForm(pop.dataset.nom); return; }
    const suppr = e.target.closest('[data-atl-tag-suppr]');
    if (suppr) { atlChronoSupprimer(pop.dataset.nom, suppr); return; }
    const supprB = e.target.closest('[data-atl-branche-suppr]');
    if (supprB) { atlChronoSupprBranche(pop.dataset.nom, supprB); return; }
    if (e.target.closest('[data-frise-recup-ouvrir]')) {
      const bloc = $('.git-frise-recup', pop);
      bloc.hidden = !bloc.hidden;
      if (!bloc.hidden) { $('[data-frise-recup-verif]', pop).focus({ preventScroll: true }); gitFrisePopPlacer(pop, $('#atlChrono .atl-chrono-frise')); }
      return;
    }
    for (const [sel, quoi] of [['[data-frise-recup-verif]', 'verif'], ['[data-atl-recup-go]', 'go'], ['[data-atl-recup-merger]', 'merger']]) {
      const btn = e.target.closest(sel);
      if (btn) { atlChronoRecup(pop, quoi, btn); return; }
    }
    return;
  }
  const tag = e.target.closest('.git-frise-tag');
  if (tag) { atlChronoPop(tag, 'tag', tag.dataset.friseTag); return; }
  const barre = e.target.closest('.git-frise-barre');
  if (barre) atlChronoPop(barre, 'branch', barre.closest('[data-frise-branche]').dataset.friseBranche);
});
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlChronoFiltre') {
    const f = $('#atlChrono .atl-chrono-frise');
    if (f) { f.dataset.q = e.target.value.trim().toLowerCase(); gitFriseAppliquer(f); }
    return;
  }
  if (['atlTagNom', 'atlTagMsg'].includes(e.target.id) && $('#atlTagCreer')) majTip($('#atlTagCreer'), $('#atlTagCreer').dataset.tip, atlChronoCmdTag().join('\n'));
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if ((e.target.id === 'atlTagPousser' || e.target.classList.contains('atl-tag-cible')) && $('#atlTagCreer')) majTip($('#atlTagCreer'), $('#atlTagCreer').dataset.tip, atlChronoCmdTag().join('\n'));
});
$('#atlCorps') && $('#atlCorps').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && ['atlTagNom', 'atlTagMsg'].includes(e.target.id)) { e.preventDefault(); atlChronoCreer($('#atlTagCreer')); }
});
