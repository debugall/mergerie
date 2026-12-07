'use strict';
/* Git · Dépôt local → Historique : les commits de la branche, le détail de l'un d'eux, et les gestes depuis lui. */
/* Quatre gestes, du plus sûr au plus lourd : se placer sur le commit (HEAD détachée, sans rien
   perdre), y créer une branche, l'inverser (revert, un commit de plus), y ramener la branche
   (reset). Ce dernier passe par une sauvegarde que le toast et le bandeau savent rétablir. */
const ATL_LOG = { commits: [], suite: false, q: '', dans: 'message', choisi: null };

function atlLogReinit() { ATL_LOG.commits = []; ATL_LOG.suite = false; ATL_LOG.q = ''; ATL_LOG.dans = 'message'; ATL_LOG.choisi = null; ATL.logCharge = false; atlFichReinit(); }

function atlLogRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  const opt = (v) => `<option value="${v}"${ATL_LOG.dans === v ? ' selected' : ''}>${esc(tr(`git.atelier.log-in.${v}`))}</option>`;
  grille.innerHTML = `<div class="atl-liste">
      <div class="atl-barre">
        ${ATL_LOG.dans === 'fichier' ? atlFichChoixHtml()
    : `<input type="search" id="atlLogQ" class="search atl-filtre" value="${esc(ATL_LOG.q)}" aria-label="${esc(tr('git.atelier.log-search'))}" placeholder="${esc(tr('git.atelier.log-search'))}" />`}
        <select id="atlLogDans" aria-label="${esc(tr('git.atelier.log-in-label'))}">${opt('message')}${opt('auteur')}${opt('fichier')}</select>
      </div>
      <div id="atlLogListe">${skeleton(4)}</div>
    </div>
    <div class="atl-detail" id="atlDetail"><p class="muted atl-vide">${esc(tr('git.atelier.pick-commit'))}</p></div>`;
  if (ATL_LOG.dans === 'fichier') { atlFichBrancher(); return; }
  if (ATL.logCharge) atlLogListeRendre();
  else atlLogCharger();
}

async function atlLogCharger({ plus = false } = {}) {
  const skip = plus ? ATL_LOG.commits.length : 0;
  const extra = `&skip=${skip}&q=${encodeURIComponent(ATL_LOG.q)}&dans=${encodeURIComponent(ATL_LOG.dans)}`;
  let d;
  try { d = await atlGet('log', extra); }
  catch (e) { const box = $('#atlLogListe'); if (box) box.innerHTML = errorBox(explainError(e.message)); return; }
  ATL_LOG.commits = plus ? ATL_LOG.commits.concat(d.commits) : d.commits;
  ATL_LOG.suite = d.suite;
  ATL.logCharge = true;
  atlLogListeRendre();
}

function atlLogListeRendre() {
  const box = $('#atlLogListe'); if (!box) return;
  const head = ATL.etat && ATL.etat.sha;
  if (!ATL_LOG.commits.length) { box.innerHTML = `<p class="muted atl-vide">${esc(tr(ATL_LOG.q ? 'git.atelier.log-no-match' : 'git.atelier.log-empty'))}</p>`; return; }
  box.innerHTML = `<ul class="atl-commits">${ATL_LOG.commits.map((c) => `<li class="atl-commit-ligne${ATL_LOG.choisi === c.sha ? ' active' : ''}" data-sha="${esc(c.sha)}">
      <button type="button" class="atl-ouvrir" data-commit="${esc(c.sha)}">
        <span class="atl-commit-haut"><code>${esc(c.court)}</code> <span class="atl-commit-sujet">${esc(c.sujet)}</span></span>
        <span class="atl-commit-bas muted">${esc(c.auteur)} · <span title="${esc(fmtDateHour(c.date))}">${esc(depuis(c.date))}</span>
          ${c.sha === head ? `<span class="tag atl-head">HEAD</span>` : ''}
          ${atlPousseTag(c.pousse)}
          ${atlTagsHtml(c.tags)}
          ${c.refs.map((r) => `<span class="tag">${esc(r)}</span>`).join('')}</span>
      </button></li>`).join('')}</ul>
    ${ATL_LOG.suite ? `<button type="button" class="btn btn-sm" id="atlLogPlus"${atlBulle('log-more', `git log -n ${50 + 1} --skip=${ATL_LOG.commits.length} HEAD`)}>${esc(tr('git.atelier.log-more'))}</button>` : ''}`;
  if (ATL_LOG.choisi) atlCommitOuvrir(ATL_LOG.choisi);
}

/* Les tags posés sur le commit, distincts des branches : icône d'étiquette, nom tel quel. */
function atlTagsHtml(tags) {
  return (tags || []).map((n) => `<span class="tag atl-tag" title="${esc(tr('git.atelier.tag-tip', { name: n }))}">${svgIco('tag')}${esc(n)}</span>`).join('');
}

/* Poussé / non poussé sur chaque ligne ; rien quand on ne sait pas (aucun dépôt distant). */
function atlPousseTag(pousse) {
  if (pousse === true) return `<span class="tag atl-pousse" title="${esc(tr('git.atelier.pushed-tip'))}">${svgIco('check')}${esc(tr('git.atelier.pushed'))}</span>`;
  if (pousse === false) return `<span class="tag atl-non-pousse" title="${esc(tr('git.atelier.unpushed-tip'))}">${esc(tr('git.atelier.unpushed'))}</span>`;
  return '';
}

async function atlCommitOuvrir(sha) {
  ATL_LOG.choisi = sha;
  for (const li of $$('#atlLogListe .atl-commit-ligne')) li.classList.toggle('active', li.dataset.sha === sha);
  const box = $('#atlDetail'); if (!box) return;
  box.innerHTML = skeleton(3);
  let d;
  try { d = await atlGet('commit', `&sha=${encodeURIComponent(sha)}`); }
  catch (e) { box.innerHTML = errorBox(explainError(e.message)); return; }
  if (ATL_LOG.choisi !== sha) return;
  const estHead = ATL.etat && d.sha === ATL.etat.sha;
  const [sujet, ...reste] = String(d.message || '').split('\n');
  const court = d.sha.slice(0, 7);
  box.innerHTML = `<div class="atl-detail-tete atl-commit-tete">
      <div class="atl-commit-message"><strong>${esc(sujet)}</strong>${reste.join('\n').trim() ? `<pre>${esc(reste.join('\n').trim())}</pre>` : ''}</div>
      <span class="muted">${esc(d.auteur)} · ${esc(fmtDateHour(d.date))}${d.parents > 1 ? ' ·' : ''}
        ${d.parents > 1 ? esc(tr('git.atelier.merge-commit')) : ''}
        ${atlPousseTag((ATL_LOG.commits.find((c) => c.sha === d.sha) || {}).pousse)}
        ${atlTagsHtml(d.tags)}</span>
      <button type="button" class="git-cmd-copy atl-sha-complet" data-copy-txt="${esc(d.sha)}" title="${esc(tr('ui.copy'))}"><code>${esc(d.sha)}</code></button>
      <span class="atl-detail-actions">
        <button type="button" class="btn btn-sm" data-atl-log="seplacer"${estHead ? ' disabled' : ''}${atlBulle('checkout', `git checkout -q --detach ${court}`)}>${svgIco('eye')}<span>${esc(tr('git.atelier.checkout'))}</span></button>
        <button type="button" class="btn btn-sm" data-atl-log="branche"${atlBulle('branch', `git checkout -q -b ${tr('git.atelier.tip.branch-ph')} ${court}`)}>${svgIco('branch')}<span>${esc(tr('git.atelier.branch-here'))}</span></button>
        <button type="button" class="btn btn-sm" data-atl-log="revert"${atlBulle('revert', `git revert --no-edit${d.parents > 1 ? ' -m 1' : ''} ${court}`)}>${svgIco('reset')}<span>${esc(tr('git.atelier.revert'))}</span></button>
        <button type="button" class="btn btn-sm btn-danger" data-atl-log="reset"${estHead || (ATL.etat && ATL.etat.detached) ? ' disabled' : ''}${atlBulle('reset', [`git reset -q --soft ${court}`, `# ${tr('git.atelier.tip.reset-hard-cmd')} git reset -q --hard ${court}`])}>${svgIco('alert')}<span>${esc(tr('git.atelier.reset'))}</span></button>
      </span>
      <form class="atl-branche-form" id="atlBrancheForm" hidden>
        <input type="text" id="atlBrancheNom" aria-label="${esc(tr('git.atelier.branch-name'))}" placeholder="${esc(tr('git.atelier.branch-name'))}" />
        <button type="submit" class="btn btn-sm btn-primary" id="atlBrancheOk"${atlBulle('branch-create', `git checkout -q -b ${tr('git.atelier.tip.branch-ph')} ${court}`)}>${esc(tr('git.atelier.branch-create'))}</button>
      </form>
    </div>
    ${atlDiffParFichierHtml(d)}`;
}

// Les commits que « ramener la branche ici » fait quitter : ceux AU-DESSUS du commit, dans la
// liste non filtrée (filtrée, on ne sait pas les compter — on ne le prétend pas).
function atlCommitsAuDessus(sha) {
  if (ATL_LOG.q) return null;
  const i = ATL_LOG.commits.findIndex((c) => c.sha === sha);
  if (i < 0) return null;
  const dessus = ATL_LOG.commits.slice(0, i);
  return { n: dessus.length, nonPousses: dessus.filter((c) => c.nonPousse).length };
}

async function atlLogGeste(geste, btn) {
  const sha = ATL_LOG.choisi; if (!sha) return;
  const court = sha.slice(0, 7);
  let r = null;
  if (geste === 'branche') {
    const f = $('#atlBrancheForm'); f.hidden = !f.hidden;
    if (!f.hidden) $('#atlBrancheNom').focus();
    return;
  }
  if (geste === 'seplacer') {
    if (!await confirmDialog({ title: tr('git.atelier.checkout-title', { sha: court }), text: tr('git.atelier.checkout-text'), confirmLabel: tr('git.atelier.checkout'), danger: false })) return;
    r = await atlGeste(btn, () => atlPost('seplacer', { sha }));
    if (r) toast(tr('git.atelier.checked-out', { sha: court }));
  } else if (geste === 'revert') {
    if (!await confirmDialog({ title: tr('git.atelier.revert-title', { sha: court }), text: tr('git.atelier.revert-text'), confirmLabel: tr('git.atelier.revert'), danger: false })) return;
    r = await atlGeste(btn, () => atlPost('revert', { sha }));
    if (r) toast(tr('git.atelier.reverted', { sha: r.sha.slice(0, 7) }));
  } else if (geste === 'reset') {
    const dessus = atlCommitsAuDessus(sha);
    const texte = dessus
      ? tr('git.atelier.reset-text-n', { n: dessus.n, count: dessus.n, unpushed: dessus.nonPousses })
      : tr('git.atelier.reset-text');
    const choix = await confirmDialog({
      title: tr('git.atelier.reset-title', { sha: court, branch: ATL.etat.branch }), text: texte,
      check: { label: tr('git.atelier.reset-hard'), checked: false }, confirmLabel: tr('git.atelier.reset'),
    });
    if (!choix || !choix.ok) return;
    const mode = choix.checked ? 'hard' : 'soft';
    const modifies = (ATL.etat.files || []).filter((f) => f.nature !== 'nouveau').length;
    if (mode === 'hard' && modifies && !await confirmDialog({
      title: tr('git.atelier.reset-hard-title'), text: tr('git.atelier.reset-hard-text', { n: modifies, count: modifies }),
      confirmLabel: tr('git.atelier.reset'),
    })) return;
    r = await atlGeste(btn, () => atlPost('reset', { sha, mode }));
    if (r) toastUndo(tr(`git.atelier.reset-done-${mode}`, { sha: court }), () => atlRetablir(r.sauvegarde.id), 12000);
  }
  if (!r) return;
  ATL.logCharge = false;
  ATL_LOG.choisi = null;
  await atlCharger({ silencieux: true });
}

async function atlBrancheCreer(e) {
  e.preventDefault();
  const nom = $('#atlBrancheNom').value.trim();
  if (!nom || !ATL_LOG.choisi) return;
  const r = await atlGeste(e.submitter || null, () => atlPost('branche', { sha: ATL_LOG.choisi, nom }));
  if (!r) return;
  toast(tr('git.atelier.branch-created', { branch: r.branche }));
  ATL.logCharge = false;
  ATL_LOG.choisi = null;
  atlCharger({ silencieux: true });
}

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.commit) { atlCommitOuvrir(b.dataset.commit); return; }
  if (b.dataset.atlLog) { atlLogGeste(b.dataset.atlLog, b); return; }
  if (b.id === 'atlLogPlus') busy(b, () => atlLogCharger({ plus: true }));
});
$('#atlCorps') && $('#atlCorps').addEventListener('submit', (e) => { if (e.target.id === 'atlBrancheForm') atlBrancheCreer(e); });
const atlLogChercher = debounce(() => { ATL_LOG.choisi = null; atlLogCharger(); }, 300);
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlLogQ') { ATL_LOG.q = e.target.value; atlLogChercher(); }
  if (e.target.id === 'atlBrancheNom' && ATL_LOG.choisi) {
    const b = $('#atlBrancheOk');
    majTip(b, b.dataset.tip, `git checkout -q -b ${atlQuote(e.target.value.trim() || tr('git.atelier.tip.branch-ph'))} ${ATL_LOG.choisi.slice(0, 7)}`);
  }
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (e.target.id === 'atlLogDans') {
    const avant = ATL_LOG.dans; ATL_LOG.dans = e.target.value;
    // « Fichier » change la barre (un choix parmi les fichiers suivis) : on redessine le volet.
    if (avant === 'fichier' || ATL_LOG.dans === 'fichier') { ATL_LOG.q = ''; ATL_LOG.choisi = null; ATL.logCharge = false; atlFichReinit({ garderListe: true }); atlLogRendre(); }
    else if (ATL_LOG.q) atlLogChercher();
  }
});
