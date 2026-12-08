'use strict';
/* Git · Dépôt local → Historique d'UN fichier : on le choisit parmi les fichiers suivis (ou depuis
 * le détail d'une modification), et l'on voit les commits qui l'ont touché, en suivant ses
 * renommages (`git log --follow`). Pour chacun, trois vues — ce que ce commit lui a fait, le fichier
 * tel qu'il était, l'écart avec ma version de travail — et un geste : le récupérer tel quel
 * (sauvegardé d'abord, rétablissable par le toast et le bandeau). */
const ATL_FICH = { chemin: null, commits: [], suite: false, choisi: null, vue: 'diff', fichiers: null, contenant: {}, q: '' };

function atlFichReinit({ garderListe = false } = {}) {
  Object.assign(ATL_FICH, { chemin: null, commits: [], suite: false, choisi: null, vue: 'diff', contenant: {}, q: '' });
  if (!garderListe) ATL_FICH.fichiers = null;
}

function atlFichChoixHtml() {
  return `<span class="atl-fich-choix">${comboHtml('atl-fich-choix', { value: ATL_FICH.chemin || '', label: ATL_FICH.chemin || '', ph: tr('git.atelier.file-pick') })}</span>${atlFichRechercheHtml()}`;
}
// Chercher parmi les commits du fichier : sujet, auteur ou début du SHA, filtrés par le serveur.
function atlFichRechercheHtml() {
  return `<input type="search" id="atlFichQ" class="search atl-filtre atl-fich-q" value="${esc(ATL_FICH.q)}" aria-label="${esc(tr('git.atelier.file-search'))}" placeholder="${esc(tr('git.atelier.file-search'))}" />`;
}

// Le volet vient d'être dessiné en mode « Fichier » : on branche le choix et on charge la liste.
function atlFichBrancher() {
  wireCombo($('#atlGrille'), 'atl-fich-choix', async () => {
    if (!ATL_FICH.fichiers) ATL_FICH.fichiers = (await atlGet('fichiers')).fichiers;
    return ATL_FICH.fichiers.map((f) => ({ value: f, label: f }));
  });
  if (!ATL_FICH.chemin) { $('#atlLogListe').innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.file-pick-text'))}</p>`; return; }
  if (ATL_FICH.commits.length && ATL.logCharge) atlFichListeRendre();
  else atlFichCharger();
}

// Ouvrir l'historique de ce fichier (depuis le choix, ou le bouton « Historique » d'une modification).
function atlLogFichier(chemin) {
  ATL_LOG.dans = 'fichier'; ATL_LOG.q = ''; ATL_LOG.choisi = null;
  atlFichReinit({ garderListe: true });
  ATL_FICH.chemin = chemin;
}

async function atlFichCharger({ plus = false } = {}) {
  const chemin = ATL_FICH.chemin;
  const skip = plus ? ATL_FICH.commits.length : 0;
  let d;
  const q = ATL_FICH.q;
  try { d = await atlGet('log-fichier', `&path=${encodeURIComponent(chemin)}&skip=${skip}&q=${encodeURIComponent(q)}`); }
  catch (e) { const box = $('#atlLogListe'); if (box) box.innerHTML = errorBox(explainError(e.message)); return; }
  if (ATL_FICH.chemin !== chemin || ATL_FICH.q !== q) return;
  // Relue du début, la liste reprend aussi les branches et tags (une branche a pu avancer).
  if (!plus) ATL_FICH.contenant = {};
  ATL_FICH.commits = plus ? ATL_FICH.commits.concat(d.commits) : d.commits;
  ATL_FICH.suite = d.suite;
  // Ouvert depuis l'onglet Fichiers, la liste de l'onglet Historique n'est pas chargée pour autant.
  if (ATL.onglet === 'historique') ATL.logCharge = true;
  atlFichListeRendre();
}

function atlFichListeRendre() {
  const box = $('#atlLogListe'); if (!box) return;
  if (!ATL_FICH.commits.length) { box.innerHTML = `<p class="muted atl-vide">${esc(tr(ATL_FICH.q ? 'git.atelier.file-no-match' : 'git.atelier.file-no-commit'))}</p>`; return; }
  const lettre = { A: 'A', M: 'M', D: 'D', R: 'R', C: 'A' };
  box.innerHTML = `<p class="muted atl-fich-note">${esc(tr('git.atelier.file-follow', { n: ATL_FICH.commits.length, count: ATL_FICH.commits.length }))}</p>
    <ul class="atl-commits">${ATL_FICH.commits.map((c) => `<li class="atl-commit-ligne${ATL_FICH.choisi === c.sha ? ' active' : ''}" data-sha="${esc(c.sha)}">
      <button type="button" class="atl-ouvrir" data-fich-commit="${esc(c.sha)}">
        <span class="atl-commit-haut"><code>${esc(c.court)}</code> <span class="atl-commit-sujet">${esc(c.sujet)}</span></span>
        <span class="atl-commit-bas muted"><span class="atl-nat atl-nat-${{ A: 'ajoute', D: 'supprime', R: 'renomme' }[c.statut] || 'modifie'}">${lettre[c.statut] || 'M'}</span>
          ${esc(c.auteur)} · <span title="${esc(fmtDateHour(c.date))}">${esc(depuis(c.date))}</span>
          ${c.chemin !== ATL_FICH.chemin ? `<span class="tag" title="${esc(c.chemin)}">${esc(tr('git.atelier.file-was', { path: c.chemin }))}</span>` : ''}</span>
        ${atlContenantLigneHtml(c.sha, ATL_FICH.contenant, [], atlBrancheCourante())}
      </button></li>`).join('')}</ul>
    ${ATL_FICH.suite ? `<button type="button" class="btn btn-sm" id="atlFichPlus"${atlBulle('log-more', `git log --follow --skip=${ATL_FICH.commits.length} --branches --remotes --tags HEAD -- ${atlQuote(ATL_FICH.chemin)}`)}>${esc(tr('git.atelier.log-more'))}</button>` : ''}`;
  if (ATL_FICH.choisi) atlFichOuvrir(ATL_FICH.choisi);
  atlFichContenant();
}
function atlFichContenant() {
  const chemin = ATL_FICH.chemin;
  atlContenantCharger(ATL_FICH.contenant, ATL_FICH.commits.map((c) => c.sha), () => ATL_FICH.chemin === chemin);
}

async function atlFichOuvrir(sha) {
  ATL_FICH.choisi = sha;
  for (const li of $$('#atlLogListe .atl-commit-ligne')) li.classList.toggle('active', li.dataset.sha === sha);
  const c = ATL_FICH.commits.find((x) => x.sha === sha); const box = $('#atlDetail');
  if (!c || !box) return;
  const vue = c.statut === 'D' && ATL_FICH.vue === 'version' ? 'diff' : ATL_FICH.vue;
  const court = c.sha.slice(0, 7); const p = atlQuote(c.chemin);
  const onglet = (v, cmd) => `<button type="button" role="tab" data-fich-vue="${v}" class="${vue === v ? 'active' : ''}"${atlBulle(`file-view-${v}`, cmd)}>${esc(tr(`git.atelier.file-view.${v}`))}</button>`;
  box.innerHTML = `<div class="atl-detail-tete atl-commit-tete">
      <div class="atl-commit-message"><strong>${esc(c.sujet)}</strong></div>
      <span class="muted">${esc(c.auteur)} · ${esc(fmtDateHour(c.date))} ·
        <button type="button" class="git-cmd-copy" data-copy-txt="${esc(c.sha)}" title="${esc(tr('ui.copy'))}"><code>${esc(c.sha.slice(0, 10))}</code></button>
        · <code>${esc(c.chemin)}</code>${c.ancien ? ` ${esc(tr('git.atelier.file-renamed-from', { path: c.ancien }))}` : ''}</span>
      ${atlContenantDetailHtml(c.sha, ATL_FICH.contenant)}
      <span class="atl-detail-actions">
        <button type="button" class="btn btn-sm" data-fich-geste="commit"${atlBulle('file-whole-commit', `git show ${court}`)}>${svgIco('eye')}<span>${esc(tr('git.atelier.file-whole-commit'))}</span></button>
        ${c.statut === 'D' ? '' : `<button type="button" class="btn btn-sm btn-danger" data-fich-geste="recuperer"${atlBulle('file-restore', `git checkout -q ${court} -- ${p}`)}>${svgIco('reset')}<span>${esc(tr('git.atelier.file-restore'))}</span></button>`}
      </span>
      <div class="segmented atl-fich-vues" role="tablist">
        ${onglet('diff', `git show ${court} -- ${p}`)}
        ${c.statut === 'D' ? '' : onglet('version', `git show ${court}:${p}`)}
        ${onglet('actuel', `git diff ${court} -- ${p}`)}
      </div>
    </div>
    <div id="atlFichVue">${skeleton(3)}</div>`;
  let d;
  try {
    if (vue === 'version') d = await atlGet('version-au', `&sha=${c.sha}&path=${encodeURIComponent(c.chemin)}`);
    else d = await atlGet('diff-au', `&sha=${c.sha}&path=${encodeURIComponent(c.chemin)}${c.ancien && vue === 'diff' ? `&ancien=${encodeURIComponent(c.ancien)}` : ''}${vue === 'actuel' ? '&actuel=1' : ''}`);
  } catch (e) { const v = $('#atlFichVue'); if (v) v.innerHTML = errorBox(explainError(e.message)); return; }
  const cible = $('#atlFichVue');
  if (ATL_FICH.choisi !== sha || !cible) return;
  if (d.trop_gros) cible.innerHTML = `<p class="muted atl-vide">${esc(tr('git.compare.too-big'))}</p>`;
  else if (d.binaire) cible.innerHTML = `<p class="muted atl-vide">${esc(tr('git.compare.binary'))}</p>`;
  else if (vue === 'version') cible.innerHTML = atlCodeHtml(d.texte); else if (!d.diff) cible.innerHTML = `<p class="muted atl-vide">${esc(tr(vue === 'actuel' ? 'git.atelier.file-same' : 'git.atelier.diff-empty'))}</p>`;
  else cible.innerHTML = `<div class="atl-diff">${renderDiffLines(d.diff).html}</div>`;
}

async function atlFichGeste(geste, btn) {
  const c = ATL_FICH.commits.find((x) => x.sha === ATL_FICH.choisi); if (!c) return;
  if (geste === 'commit') {
    // Le commit entier, dans l'historique de la branche.
    ATL_LOG.dans = 'message'; ATL_LOG.q = ''; ATL_LOG.choisi = c.sha; ATL.logCharge = false;
    atlFichReinit({ garderListe: true });
    atlAllerOnglet('historique');
    return;
  }
  if (!await confirmDialog({
    title: tr('git.atelier.file-restore-title', { sha: c.sha.slice(0, 7) }), text: tr('git.atelier.file-restore-text'),
    detail: c.chemin, confirmLabel: tr('git.atelier.file-restore'),
  })) return;
  const r = await atlGeste(btn, () => atlPost('recuperer', { sha: c.sha, path: c.chemin }));
  if (!r) return;
  toastUndo(tr('git.atelier.file-restored', { path: c.chemin, sha: c.sha.slice(0, 7) }), () => atlRetablir(r.sauvegarde.id), 12000);
  atlCharger({ silencieux: true });
}

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.fichCommit) { atlFichOuvrir(b.dataset.fichCommit); return; }
  if (b.dataset.fichVue) { ATL_FICH.vue = b.dataset.fichVue; atlFichOuvrir(ATL_FICH.choisi); return; }
  if (b.dataset.fichGeste) { atlFichGeste(b.dataset.fichGeste, b); return; }
  if (b.id === 'atlFichPlus') busy(b, () => atlFichCharger({ plus: true }));
});
const atlFichChercher = debounce(() => { ATL_FICH.choisi = null; if (ATL_FICH.chemin) atlFichCharger(); }, 300);
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlFichQ') { ATL_FICH.q = e.target.value; atlFichChercher(); }
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (!e.target.classList.contains('atl-fich-choix')) return;
  atlLogFichier(e.target.value);
  atlFichCharger();
});
