'use strict';
/* Git · Dépôt local → Stash : mettre de côté, relire un stash, le réappliquer, le supprimer. */
/* Un stash se désigne par son SHA (le serveur retrouve sa position au moment du geste) : la
   position `stash@{n}` bouge dès qu'on en crée ou en retire un. */
const ATL_STASH = { liste: null, choisi: null };

function atlStashReinit(garder = null) { ATL_STASH.liste = null; ATL_STASH.choisi = (garder && garder.choisi) || null; }
const atlStashVue = () => ({ choisi: ATL_STASH.choisi });

// La commande de « Tout mettre de côté », qui suit le message et la case des fichiers nouveaux.
function atlCmdStashTout() {
  const msg = (($('#atlStashMsg') || {}).value || '').trim();
  const nouveaux = $('#atlStashNouveaux') ? $('#atlStashNouveaux').checked : true;
  return `git stash push${nouveaux ? ' --include-untracked' : ''}${msg ? ` -m "${msg.replace(/"/g, '\\"')}"` : ''}`;
}

/* Le diff d'un stash ou d'un commit, fichier par fichier, chacun repliable. Au-delà de dix
   fichiers, les suivants arrivent repliés : un commit de cent fichiers ne se déroule pas d'un bloc. Un fichier
   dont le diff ne tient plus dans la limite garde sa ligne, son nom et « diff trop gros » (`omis`, serveur).
   « Tout replier » / « Tout déplier » agit sur les fichiers de CE diff. */
function atlDiffParFichierHtml(d) {
  if (d.trop_gros) return `<p class="muted atl-vide">${esc(tr('git.atelier.diff-too-big'))}</p>`;
  const parties = Object.entries(parseDiffByFile(d.diff || ''));
  if (!parties.length) return `<p class="muted atl-vide">${esc(tr('git.atelier.diff-empty'))}</p>`;
  const omis = new Set(d.omis || []);
  const corps = (chemin, diff) => (omis.has(chemin) ? `<p class="muted atl-vide">${esc(tr('git.atelier.diff-file-too-big'))}</p>`
    : /^Binary files /m.test(diff) ? `<p class="muted atl-vide">${esc(tr('git.compare.binary'))}</p>` : renderDiffLines(diff).html);
  return `<div class="atl-diff-tete"><span class="muted">${esc(tr('git.atelier.files-n', { n: parties.length, count: parties.length }))}</span>
      <button type="button" class="btn btn-sm btn-ghost" data-atl-diff-replier>${esc(tr('git.atelier.diff-fold-all'))}</button></div>`
    + parties.map(([chemin, diff], k) => `<details class="atl-diff-fichier${omis.has(chemin) ? ' atl-diff-omis' : ''}"${k < 10 ? ' open' : ''}>
      <summary><code>${esc(chemin)}</code></summary>
      <div class="atl-diff">${corps(chemin, diff)}</div>
    </details>`).join('');
}

/* Tout replier tant qu'un fichier est ouvert, sinon tout déplier ; le libellé dit le prochain geste. */
function atlDiffReplier(btn) {
  const zone = btn.closest('.atl-detail') || btn.parentElement.parentElement;
  const fichiers = $$('details.atl-diff-fichier', zone);
  const ouvrir = !fichiers.some((f) => f.open);
  for (const f of fichiers) f.open = ouvrir;
  btn.textContent = tr(ouvrir ? 'git.atelier.diff-fold-all' : 'git.atelier.diff-unfold-all');
}

async function atlStashRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  grille.innerHTML = `<div class="atl-liste">
      <div class="atl-stash-form">
        <input type="text" id="atlStashMsg" aria-label="${esc(tr('git.atelier.stash-message'))}" placeholder="${esc(tr('git.atelier.stash-message'))}" />
        <label title="${esc(tr('git.atelier.stash-untracked-title'))}" class="atl-case"><input type="checkbox" id="atlStashNouveaux" checked /> <span>${esc(tr('git.atelier.stash-untracked'))}</span></label>
        <button type="button" class="btn btn-sm btn-primary" id="atlStashTout"${ATL.etat && ATL.etat.files.length ? '' : ' disabled'}${atlBulle('stash-all', atlCmdStashTout())}>${svgIco('archive')}<span>${esc(tr('git.atelier.stash-all'))}</span></button>
      </div>
      <div id="atlStashListe">${skeleton(2)}</div>
    </div>
    <div class="atl-detail" id="atlDetail"><p class="muted atl-vide">${esc(tr('git.atelier.pick-stash'))}</p></div>`;
  try { ATL_STASH.liste = (await atlGet('stashs')).stashs; }
  catch (e) { $('#atlStashListe').innerHTML = errorBox(explainError(e.message)); return; }
  atlStashListeRendre();
}

function atlStashListeRendre() {
  const box = $('#atlStashListe'); if (!box) return;
  const l = ATL_STASH.liste || [];
  if (!l.length) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.no-stash'))}</p>`; return; }
  if (ATL_STASH.choisi && !l.some((s) => s.sha === ATL_STASH.choisi)) ATL_STASH.choisi = null;
  box.innerHTML = `<ul class="atl-stashs">${l.map((s) => `<li class="atl-stash${ATL_STASH.choisi === s.sha ? ' active' : ''}" data-sha="${esc(s.sha)}">
    <button type="button" class="atl-ouvrir" data-stash="${esc(s.sha)}">
      <span class="atl-stash-titre">${esc(s.message || s.auto || '')}</span>
      <span class="muted">${esc([s.branche, depuis(s.date)].filter(Boolean).join(' · '))}${s.nonSuivis ? ` · ${esc(tr('git.atelier.with-untracked'))}` : ''}</span>
    </button></li>`).join('')}</ul>`;
  if (ATL_STASH.choisi) atlStashOuvrir(ATL_STASH.choisi);
}

async function atlStashOuvrir(sha) {
  ATL_STASH.choisi = sha;
  for (const li of $$('#atlStashListe .atl-stash')) li.classList.toggle('active', li.dataset.sha === sha);
  const box = $('#atlDetail'); if (!box) return;
  box.innerHTML = skeleton(3);
  let d;
  try { d = await atlGet('stash', `&sha=${encodeURIComponent(sha)}`); }
  catch (e) { box.innerHTML = errorBox(explainError(e.message)); return; }
  if (ATL_STASH.choisi !== sha) return;
  box.innerHTML = `<div class="atl-detail-tete">
      <strong>${esc(d.message || d.auto || '')}</strong>
      <span class="muted">${esc([d.branche, fmtDateHour(d.date)].filter(Boolean).join(' · '))}</span>
      <span class="atl-detail-actions">
        <button type="button" class="btn btn-sm" data-atl-stash="appliquer"${atlBulle('stash-apply', `git stash apply stash@{${d.index}}`)}>${esc(tr('git.atelier.stash-apply'))}</button>
        <button type="button" class="btn btn-sm btn-primary" data-atl-stash="pop"${atlBulle('stash-pop', `git stash pop stash@{${d.index}}`)}>${esc(tr('git.atelier.stash-pop'))}</button>
        <button type="button" class="btn btn-sm btn-danger" data-atl-stash="supprimer"${atlBulle('stash-drop', `git stash drop -q stash@{${d.index}}`)}>${svgIco('trash')}<span>${esc(tr('git.atelier.stash-drop'))}</span></button>
      </span>
    </div>
    ${atlDiffParFichierHtml(d)}`;
}

async function atlStashCreer({ paths = [], message = '', nonSuivis = true } = {}, btn) {
  if (!paths.length && !(ATL.etat && ATL.etat.files.length)) return;
  const r = await atlGeste(btn, () => atlPost('stash', { paths, message, non_suivis: nonSuivis }));
  if (!r) return;
  for (const p of paths) ATL.choisis.delete(p);
  toast(tr(paths.length ? 'git.atelier.stashed-n' : 'git.atelier.stashed', { n: paths.length, count: paths.length }));
  atlStashReinit();
  atlCharger({ silencieux: true });
}

async function atlStashGeste(geste, btn) {
  const sha = ATL_STASH.choisi; if (!sha) return;
  if (geste === 'supprimer') {
    const s = (ATL_STASH.liste || []).find((x) => x.sha === sha) || {};
    if (!await confirmDialog({
      title: tr('git.atelier.stash-drop-title'), text: tr('git.atelier.stash-drop-text'),
      detail: s.message || s.auto || '', confirmLabel: tr('git.atelier.stash-drop'),
    })) return;
    if (!await atlGeste(btn, () => atlPost('stash/supprimer', { sha }))) return;
    toast(tr('git.atelier.stash-dropped'));
  } else {
    const r = await atlGeste(btn, () => atlPost('stash/appliquer', { sha, retirer: geste === 'pop' }));
    if (!r) return;
    if (r.conflits) {
      // Appliqué AVEC des conflits : ils se résolvent dans Modifications, le bandeau dit la suite.
      toast(tr('git.atelier.stash-conflicts', { n: r.conflits.length, count: r.conflits.length }), true);
      ATL.onglet = 'modifs';
      atlMemoriser({ onglet: ATL.onglet });
    } else toast(tr(geste === 'pop' ? 'git.atelier.stash-popped' : 'git.atelier.stash-applied'));
  }
  atlStashReinit();
  atlCharger({ silencieux: true });
}

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.stash) { atlStashOuvrir(b.dataset.stash); return; }
  if (b.dataset.atlStash) { atlStashGeste(b.dataset.atlStash, b); return; }
  if (b.id === 'atlStashTout') {
    atlStashCreer({ message: $('#atlStashMsg').value, nonSuivis: $('#atlStashNouveaux').checked }, b);
  }
});
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlStashMsg') { const b = $('#atlStashTout'); majTip(b, b.dataset.tip, atlCmdStashTout()); }
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (e.target.id === 'atlStashNouveaux') { const b = $('#atlStashTout'); majTip(b, b.dataset.tip, atlCmdStashTout()); }
});
