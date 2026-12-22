'use strict';
/* Git · Dépôt local → Sous-modules : sur quoi pointe chaque sous-module (commit enregistré, tag, branche suivie,
   retard), et le mettre à jour vers le dernier commit de sa branche, le dernier tag, ou une ref choisie.
   Mettre à jour ne commite rien : le nouveau pointeur apparaît dans Modifications, où il se relit, se commite
   ou s'annule. Le serveur : `src/git/atelier-sousmodules-maj.js`. L'onglet n'existe que si le dépôt déclare des
   sous-modules. */
const ATL_SM = { liste: null, refs: new Map(), form: null };

function atlSmReinit() { ATL_SM.liste = null; ATL_SM.refs.clear(); ATL_SM.form = null; }

// Un commit, nommé : SHA court, puis son tag exact ou sa description (`v1.4.2-3-gabc1234`).
function atlSmCommitHtml(c) {
  if (!c) return '<span class="muted">—</span>';
  const nom = c.tag || c.decrit;
  return `<code>${esc(c.court)}</code>${nom ? ` <span class="tag atl-sm-tag">${esc(nom)}</span>` : ''}${c.sujet ? ` <span class="muted atl-sm-sujet">${esc(c.sujet)}</span>` : ''}`;
}

function atlSmEtat(s) {
  if (!s.initialise) return 'non-init';
  if (s.modifie) return 'modifie';
  if (s.actuel) return 'pointeur';
  return 'a-jour';
}

function atlSmSuiviHtml(s) {
  if (!s.suivie) return `<span class="muted">${esc(tr('git.atelier.sm.no-branch'))}</span>`;
  const ref = s.pointe ? s.pointe.ref : `${s.distant || 'origin'}/${s.suivie}`;
  if (!s.pointe) return `<code>${esc(ref)}</code> <span class="muted">${esc(tr('git.atelier.sm.not-fetched'))}</span>`;
  const parts = [];
  if (s.retard) parts.push(`<span class="tag atl-sm-retard">${esc(tr('git.atelier.sm.behind', { n: s.retard, count: s.retard }))}</span>`);
  if (s.avance) parts.push(`<span class="tag">${esc(tr('git.atelier.sm.ahead', { n: s.avance, count: s.avance }))}</span>`);
  if (!s.retard && !s.avance) parts.push(`<span class="muted">${esc(tr('git.atelier.sm.up-to-date'))}</span>`);
  return `<code>${esc(ref)}</code> ${parts.join(' ')}`;
}

function atlSmLigneHtml(s) {
  const etat = atlSmEtat(s);
  const base = (s.actuel || s.enregistre || {}).sha;
  const bloque = s.modifie ? ' disabled' : '';
  const q = atlQuote(s.path);
  const gestes = !s.initialise
    ? `<button type="button" class="btn btn-sm btn-primary" data-atl-sm="init"${atlBulle('sm-init', `git submodule update --init --checkout -- ${q}`)}>${svgIco('download')}<span>${esc(tr('git.atelier.sm.init'))}</span></button>`
    : `<button type="button" class="btn btn-sm" data-atl-sm="actualiser"${s.distant ? '' : ' disabled'}${atlBulle('sm-fetch', `git -C ${q} fetch --no-recurse-submodules --tags --force ${s.distant || 'origin'}`)}>${svgIco('repeat')}<span>${esc(tr('git.atelier.sm.fetch'))}</span></button>
      ${s.pointe ? `<button type="button" class="btn btn-sm" data-atl-sm="pointer" data-ref="${esc(`refs/remotes/${s.pointe.ref}`)}"${s.pointe.sha === base ? ' disabled' : bloque}${atlBulle('sm-latest-commit', `git -C ${q} checkout --detach ${atlQuote(s.pointe.ref)}`, { ref: s.pointe.ref })}>${svgIco('branch')}<span>${esc(tr('git.atelier.sm.latest-commit', { branch: s.suivie }))}</span></button>` : ''}
      ${s.dernier_tag ? `<button type="button" class="btn btn-sm" data-atl-sm="pointer" data-ref="${esc(`refs/tags/${s.dernier_tag.nom}`)}"${s.dernier_tag.sha === base ? ' disabled' : bloque}${atlBulle('sm-latest-tag', `git -C ${q} checkout --detach ${atlQuote(s.dernier_tag.nom)}`, { tag: s.dernier_tag.nom })}>${svgIco('tag')}<span>${esc(tr('git.atelier.sm.latest-tag', { tag: s.dernier_tag.nom }))}</span></button>` : ''}
      <button type="button" class="btn btn-sm" data-atl-sm="choisir" aria-expanded="${ATL_SM.form === s.path ? 'true' : 'false'}"${bloque}${atlBulle('sm-choose', `git -C ${q} checkout --detach <ref>`)}>${esc(tr('git.atelier.sm.choose'))}</button>
      ${s.actuel ? `<button type="button" class="btn btn-sm btn-ghost" data-atab="modifs">${esc(tr('git.atelier.sm.see-changes'))}</button>` : ''}`;
  const form = ATL_SM.form === s.path && s.initialise && !s.modifie
    ? `<div class="atl-sm-form">${comboHtml('atl-sm-ref', { value: '', label: '', ph: tr('git.atelier.sm.choose-ph') })}
        <button type="button" class="btn btn-sm btn-primary" data-atl-sm="pointer-choix" disabled${atlBulle('sm-choose', `git -C ${q} checkout --detach <ref>`)}>${esc(tr('git.atelier.sm.update'))}</button></div>`
    : '';
  return `<li class="atl-sm" data-sm="${esc(s.path)}">
    <div class="atl-sm-tete"><code class="atl-sm-chemin">${esc(s.path)}</code>
      <span class="tag atl-sm-etat atl-sm-${etat}">${esc(tr(`git.atelier.sm.state.${etat}`))}</span>
      ${s.url ? `<span class="muted atl-sm-url" title="${esc(s.url)}">${esc(s.url)}</span>` : ''}</div>
    <dl class="atl-sm-infos">
      <dt>${esc(tr('git.atelier.sm.recorded'))}</dt><dd>${atlSmCommitHtml(s.enregistre)}</dd>
      ${s.actuel ? `<dt>${esc(tr('git.atelier.sm.checked-out'))}</dt><dd>${atlSmCommitHtml(s.actuel)}</dd>` : ''}
      ${s.initialise ? `<dt>${esc(tr('git.atelier.sm.tracks'))}</dt><dd>${atlSmSuiviHtml(s)}</dd>` : ''}
      ${s.dernier_tag ? `<dt>${esc(tr('git.atelier.sm.last-tag'))}</dt><dd><span class="tag atl-sm-tag">${esc(s.dernier_tag.nom)}</span>${s.dernier_tag.plus_recent ? ` <span class="tag atl-sm-retard">${esc(tr('git.atelier.sm.newer'))}</span>` : ''}</dd>` : ''}
    </dl>
    ${s.modifie ? `<p class="note atl-sm-note">${svgIco('alert')} <span>${esc(tr('git.atelier.sm.dirty'))}</span></p>` : ''}
    <div class="atl-sm-gestes">${gestes}</div>${form}</li>`;
}

async function atlSmRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  if (!ATL_SM.liste) grille.innerHTML = `<div class="atl-liste atl-plein">${skeleton(2)}</div>`;
  try { ATL_SM.liste = (await atlGet('sousmodules')).sous_modules; }
  catch (e) { grille.innerHTML = `<div class="atl-plein">${errorBox(explainError(e.message))}</div>`; return; }
  if (ATL.onglet !== 'sousmodules') return;
  atlSmListeRendre();
}

function atlSmListeRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  const l = ATL_SM.liste || [];
  if (ATL_SM.form && !l.some((s) => s.path === ATL_SM.form)) ATL_SM.form = null;
  grille.innerHTML = `<div class="atl-liste atl-plein">
    ${l.length ? `<ul class="atl-sms">${l.map(atlSmLigneHtml).join('')}</ul>` : `<p class="muted atl-vide">${esc(tr('git.atelier.sm.none'))}</p>`}
    <p class="muted atl-note">${esc(tr('git.atelier.sm.note'))}</p></div>`;
  wireCombo(grille, 'atl-sm-ref', () => atlSmOptions(ATL_SM.form));
}

// Les refs du sous-module, chargées à la première ouverture du choix : tags, branches distantes, locales.
async function atlSmOptions(chemin) {
  if (!chemin) return [];
  if (!ATL_SM.refs.has(chemin)) ATL_SM.refs.set(chemin, await atlGet('sousmodules/refs', `&path=${encodeURIComponent(chemin)}`));
  const r = ATL_SM.refs.get(chemin);
  const court = (ref) => ref.replace(/^refs\/(tags|heads|remotes)\//, '');
  return r.tags.map((v) => ({ value: v, label: court(v), hint: tr('git.atelier.sm.kind-tag') }))
    .concat(r.distantes.map((v) => ({ value: v, label: court(v), hint: tr('git.atelier.sm.kind-remote') })))
    .concat(r.locales.map((v) => ({ value: v, label: court(v), hint: tr('git.atelier.sm.kind-local') })));
}

/* Après un geste réseau ou un pointeur déplacé : la liste ET l'état du dépôt (le pointeur apparaît dans Modifications). */
function atlSmApres() {
  ATL_SM.refs.clear();
  atlCharger({ silencieux: true });
}

async function atlSmPointer(chemin, ref, btn, force = false) {
  const r = await atlGeste(btn, () => atlPost('sousmodules/pointer', { path: chemin, ref, force }));
  if (!r) return;
  if (r.recule) {
    const ok = await confirmDialog({
      title: tr('git.atelier.sm.backwards-title'), text: tr('git.atelier.sm.backwards-text', { path: chemin }),
      detail: `${r.depuis.tag || r.depuis.court} → ${r.vers.tag || r.vers.court}`, confirmLabel: tr('git.atelier.sm.update'),
    });
    if (ok) atlSmPointer(chemin, ref, btn, true);
    return;
  }
  toast(tr('git.atelier.sm.updated', { path: chemin, ref: r.libelle }));
  if (!ATL.message.trim()) ATL.message = tr('git.atelier.sm.commit-msg', { path: chemin, ref: r.libelle });
  ATL_SM.form = null;
  atlSmApres();
}

async function atlSmGeste(geste, chemin, btn) {
  if (geste === 'choisir') { ATL_SM.form = ATL_SM.form === chemin ? null : chemin; atlSmListeRendre(); return; }
  if (geste === 'pointer') { atlSmPointer(chemin, btn.dataset.ref, btn); return; }
  if (geste === 'pointer-choix') {
    const v = ($('.atl-sm-ref', btn.closest('.atl-sm')) || {}).value || '';
    if (v) atlSmPointer(chemin, v, btn);
    return;
  }
  const r = await atlGeste(btn, () => atlPost(`sousmodules/${geste === 'init' ? 'initialiser' : 'actualiser'}`, { path: chemin }));
  if (!r) return;
  toast(tr(geste === 'init' ? 'git.atelier.sm.initialized' : 'git.atelier.sm.fetched', { path: chemin }));
  atlSmApres();
}

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-atl-sm]'); if (!btn) return;
  const li = btn.closest('.atl-sm'); if (!li) return;
  atlSmGeste(btn.dataset.atlSm, li.dataset.sm, btn);
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (!e.target.classList.contains('atl-sm-ref')) return;
  const btn = e.target.closest('.atl-sm').querySelector('[data-atl-sm="pointer-choix"]');
  btn.disabled = !e.target.value;
  majTip(btn, btn.dataset.tip, `git -C ${atlQuote(e.target.closest('.atl-sm').dataset.sm)} checkout --detach ${atlQuote(e.target.value.replace(/^refs\/(tags|heads|remotes)\//, ''))}`);
});
