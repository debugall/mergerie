'use strict';
/* Git · Dépôt local → Historique : les commits de la branche, le détail de l'un d'eux, et les gestes depuis lui. */
/* Quatre gestes, du plus sûr au plus lourd : se placer sur le commit (HEAD détachée, sans rien
   perdre), y créer une branche, l'inverser (revert, un commit de plus), y ramener la branche
   (reset). Ce dernier passe par une sauvegarde que le toast et le bandeau savent rétablir. */
const ATL_LOG = { commits: [], suite: false, q: '', dans: 'message', choisi: null, contenant: {}, coches: new Set() };

// `garder` : la recherche, le commit ouvert et l'historique de fichier de ce dépôt, quand on y revient (`atlLogVue`).
function atlLogReinit(garder = null) {
  const g = garder || {};
  ATL_LOG.commits = []; ATL_LOG.suite = false; ATL_LOG.contenant = {}; ATL_LOG.q = g.q || ''; ATL_LOG.dans = g.dans || 'message';
  ATL_LOG.choisi = g.choisi || null; ATL_LOG.coches = new Set(); ATL.logCharge = false;
  atlFichReinit();
  if (g.fich) Object.assign(ATL_FICH, { chemin: g.fich.chemin || null, choisi: g.fich.choisi || null, vue: g.fich.vue || 'diff', q: g.fich.q || '' });
}
function atlLogVue() {
  return { q: ATL_LOG.q, dans: ATL_LOG.dans, choisi: ATL_LOG.choisi, fich: { chemin: ATL_FICH.chemin, choisi: ATL_FICH.choisi, vue: ATL_FICH.vue, q: ATL_FICH.q } };
}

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
  if (!plus) ATL_LOG.contenant = {};
  ATL_LOG.commits = plus ? ATL_LOG.commits.concat(d.commits) : d.commits;
  ATL_LOG.suite = d.suite;
  ATL.logCharge = true;
  atlLogListeRendre();
}

function atlLogListeRendre() {
  const box = $('#atlLogListe'); if (!box) return;
  const head = ATL.etat && ATL.etat.sha;
  if (!ATL_LOG.commits.length) { box.innerHTML = `<p class="muted atl-vide">${esc(tr(ATL_LOG.q ? 'git.atelier.log-no-match' : 'git.atelier.log-empty'))}</p>`; return; }
  box.innerHTML = `${atlSqBarreHtml()}<ul class="atl-commits">${ATL_LOG.commits.map((c) => `<li class="atl-commit-ligne${ATL_LOG.choisi === c.sha ? ' active' : ''}" data-sha="${esc(c.sha)}">
      ${atlSqCaseHtml(c)}
      <button type="button" class="atl-ouvrir" data-commit="${esc(c.sha)}">
        <span class="atl-commit-haut"><code>${esc(c.court)}</code> <span class="atl-commit-sujet">${esc(c.sujet)}</span></span>
        <span class="atl-commit-bas muted">${esc(c.auteur)} · <span title="${esc(fmtDateHour(c.date))}">${esc(depuis(c.date))}</span>
          ${c.sha === head ? `<span class="tag atl-head">HEAD</span>` : ''}
          ${atlPousseTag(c.pousse)}</span>
        ${atlContenantLigneHtml(c.sha, ATL_LOG.contenant, c.refs, atlBrancheCourante())}
      </button></li>`).join('')}</ul>
    ${ATL_LOG.suite ? `<button type="button" class="btn btn-sm" id="atlLogPlus"${atlBulle('log-more', `git log -n ${50 + 1} --skip=${ATL_LOG.commits.length} HEAD`)}>${esc(tr('git.atelier.log-more'))}</button>` : ''}`;
  atlSqMaj();
  if (ATL_LOG.squash) atlSqOuvrir();
  else if (ATL_LOG.choisi) atlCommitOuvrir(ATL_LOG.choisi);
  atlLogContenant();
}
function atlLogContenant(extra = []) {
  const commits = ATL_LOG.commits;
  atlContenantCharger(ATL_LOG.contenant, [...commits.map((c) => c.sha), ...extra], () => ATL_LOG.commits === commits);
}

/* OÙ EST CE COMMIT : les branches (locales et distantes) et les tags qui le CONTIENNENT, demandés
   après la liste (un `--contains` par commit côté serveur, `GET contenant`) et posés en place —
   l'historique principal comme celui d'un fichier. La ligne en montre trois de chaque, locales
   d'abord, une distante seulement si sa locale ne contient pas le commit (« origin/x » sans « x ») ;
   le reste tient dans « +N », dont la bulle nomme tout. Le détail donne les listes entières. Une
   branche dont la pointe EST ce commit (`pointe`, les décorations de `git log`) est marquée. */
const ATL_CONTENANT_LIGNE = 3;
const ATL_CONTENANT_LOT = 50;
function atlContenantHtml(r, { complet = false, pointe = [], courante = '' } = {}) {
  if (!r) return '';
  // Historique d'un fichier, toutes branches : un commit absent de la branche courante le dit.
  const ailleurs = !complet && courante && !r.branches.includes(courante)
    ? `<span class="tag atl-ailleurs" title="${esc(tr('git.atelier.file-elsewhere-tip', { branch: courante }))}">${esc(tr('git.atelier.file-elsewhere', { branch: courante }))}</span>` : '';
  const ici = new Set(pointe || []);
  const locales = new Set(r.branches);
  const distantes = complet ? r.distantes : r.distantes.filter((d) => !locales.has(d.slice(d.indexOf('/') + 1)));
  // La branche courante en tête : c'est elle qu'on cherche d'abord.
  const ordonnees = courante && r.branches.includes(courante) ? [courante, ...r.branches.filter((b) => b !== courante)] : r.branches;
  const branches = [...ordonnees, ...distantes];
  if (!branches.length && !r.tags.length) return complet ? `<span class="muted">${esc(tr('git.atelier.file-in-none'))}</span>` : '';
  const brancheHtml = (b) => `<span class="tag atl-branche${ici.has(b) ? ' is-pointe' : ''}" title="${esc(tr(ici.has(b) ? 'git.atelier.branch-tip' : 'git.atelier.file-in-branch', { name: b }))}">${svgIco('branch')}${esc(b)}</span>`;
  if (complet) {
    return `${branches.length ? `<span class="atl-contenant-ligne"><span class="muted">${esc(tr('git.atelier.file-in-branches'))}</span> ${branches.map(brancheHtml).join('')}</span>` : ''}
      ${r.tags.length ? `<span class="atl-contenant-ligne"><span class="muted">${esc(tr('git.atelier.file-in-tags'))}</span> ${atlTagsHtml(r.tags, { contient: true })}</span>` : ''}`;
  }
  const bv = branches.slice(0, ATL_CONTENANT_LIGNE); const tv = r.tags.slice(0, ATL_CONTENANT_LIGNE);
  const reste = [...branches.slice(ATL_CONTENANT_LIGNE), ...r.tags.slice(ATL_CONTENANT_LIGNE)];
  return `${ailleurs}${bv.map(brancheHtml).join('')}${atlTagsHtml(tv, { contient: true })}${reste.length ? `<span class="tag atl-plus" title="${esc(reste.join(', '))}">${esc(tr('git.atelier.file-in-more', { n: reste.length }))}</span>` : ''}`;
}
const atlContenantLigneHtml = (sha, cache, pointe = [], courante = '') => `<span class="atl-contenant" data-contenant="${esc(sha)}" data-pointe="${esc(JSON.stringify(pointe || []))}" data-courante="${esc(courante || '')}">${atlContenantHtml(cache[sha], { pointe, courante })}</span>`;
const atlBrancheCourante = () => (ATL.etat && !ATL.etat.detached ? ATL.etat.branch : '');
const atlContenantDetailHtml = (sha, cache, pointe = []) => `<div class="atl-contenant atl-contenant-detail" id="atlContenantDetail" data-sha="${esc(sha)}" data-pointe="${esc(JSON.stringify(pointe || []))}">${cache[sha] ? atlContenantHtml(cache[sha], { complet: true, pointe, courante: atlBrancheCourante() }) : ''}</div>`;
// `encore()` : la liste est-elle toujours celle pour laquelle on a demandé ? Sinon la réponse est jetée.
async function atlContenantCharger(cache, shas, encore) {
  const manquants = [...new Set(shas)].filter((s) => !cache[s]);
  for (let i = 0; i < manquants.length; i += ATL_CONTENANT_LOT) {
    let d;
    try { d = await atlGet('contenant', `&shas=${manquants.slice(i, i + ATL_CONTENANT_LOT).join(',')}`); } catch { return; }
    if (!encore()) return;
    Object.assign(cache, d.contenant);
  }
  const pointe = (el) => { try { return JSON.parse(el.dataset.pointe || '[]'); } catch { return []; } };
  for (const el of $$('#atlLogListe [data-contenant]')) {
    const r = cache[el.dataset.contenant];
    if (r) el.innerHTML = atlContenantHtml(r, { pointe: pointe(el), courante: el.dataset.courante });
  }
  const box = $('#atlContenantDetail');
  if (box && cache[box.dataset.sha]) box.innerHTML = atlContenantHtml(cache[box.dataset.sha], { complet: true, pointe: pointe(box), courante: atlBrancheCourante() });
}

/* Les tags d'un commit : icône d'étiquette, nom tel quel. */
function atlTagsHtml(tags, { contient = false } = {}) {
  return (tags || []).map((n) => `<span class="tag atl-tag" title="${esc(tr(contient ? 'git.atelier.file-in-tag' : 'git.atelier.tag-tip', { name: n }))}">${svgIco('tag')}${esc(n)}</span>`).join('');
}

/* Poussé / non poussé sur chaque ligne ; rien quand on ne sait pas (aucun dépôt distant). */
function atlPousseTag(pousse) {
  if (pousse === true) return `<span class="tag atl-pousse" title="${esc(tr('git.atelier.pushed-tip'))}">${svgIco('check')}${esc(tr('git.atelier.pushed-mark'))}</span>`;
  if (pousse === false) return `<span class="tag atl-non-pousse" title="${esc(tr('git.atelier.unpushed-tip'))}">${esc(tr('git.atelier.unpushed'))}</span>`;
  return '';
}

async function atlCommitOuvrir(sha) {
  ATL_LOG.choisi = sha; ATL_LOG.squash = false;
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
</span>
      ${atlContenantDetailHtml(d.sha, ATL_LOG.contenant, (ATL_LOG.commits.find((c) => c.sha === d.sha) || {}).refs)}
      <button type="button" class="git-cmd-copy atl-sha-complet" data-copy-txt="${esc(d.sha)}" title="${esc(tr('ui.copy'))}"><code>${esc(d.sha)}</code></button>
      <span class="atl-detail-actions">
        <button type="button" class="btn btn-sm" data-atl-log="seplacer"${estHead ? ' disabled' : ''}${atlBulle('checkout', `git checkout -q --detach ${court}`)}>${svgIco('eye')}<span>${esc(tr('git.atelier.checkout'))}</span></button>
        <button type="button" class="btn btn-sm" data-atl-log="branche"${atlBulle('branch', `git checkout -q -b ${tr('git.atelier.tip.branch-ph')} ${court}`)}>${svgIco('branch')}<span>${esc(tr('git.atelier.branch-here'))}</span></button>
        <button type="button" class="btn btn-sm" data-atl-log="revert"${atlBulle('revert', `git revert --no-edit${d.parents > 1 ? ' -m 1' : ''} ${court}`)}>${svgIco('reset')}<span>${esc(tr('git.atelier.revert'))}</span></button>
        ${atlBoutonSupprCommit(d)}
        <button type="button" class="btn btn-sm btn-danger" data-atl-log="reset"${estHead || (ATL.etat && ATL.etat.detached) ? ' disabled' : ''}${atlBulle('reset', [`git reset -q --soft ${court}`, `# ${tr('git.atelier.tip.reset-hard-cmd')} git reset -q --hard ${court}`])}>${svgIco('alert')}<span>${esc(tr('git.atelier.reset'))}</span></button>
      </span>
      <form class="atl-branche-form" id="atlBrancheForm" hidden>
        <input type="text" id="atlBrancheNom" aria-label="${esc(tr('git.atelier.branch-name'))}" placeholder="${esc(tr('git.atelier.branch-name'))}" />
        <button type="submit" class="btn btn-sm btn-primary" id="atlBrancheOk"${atlBulle('branch-create', `git checkout -q -b ${tr('git.atelier.tip.branch-ph')} ${court}`)}>${esc(tr('git.atelier.branch-create'))}</button>
      </form>
    </div>
    ${atlDiffParFichierHtml(d)}`;
  // Ouvert depuis un autre écran, le commit peut ne pas être dans la liste : ses branches à lui.
  if (!ATL_LOG.contenant[d.sha]) atlLogContenant([d.sha]);
}

/* « Supprimer » : pour un commit simple de la branche courante, pas poussé. Déjà poussé, le bouton est éteint et dit
   pourquoi ; le serveur vérifie de nouveau (poussé, merge, conflit au rejeu) et refuse sans rien toucher. */
function atlBoutonSupprCommit(d) {
  const pousse = (ATL_LOG.commits.find((c) => c.sha === d.sha) || {}).pousse;
  const off = pousse === true || d.parents !== 1 || (ATL.etat && ATL.etat.detached);
  return `<button type="button" class="btn btn-sm btn-danger" data-atl-log="supprimer"${off ? ' disabled' : ''}${atlBulle(pousse === true ? 'drop-pushed' : 'drop', pousse === true ? [] : `git rebase --onto ${d.sha.slice(0, 7)}^ ${d.sha.slice(0, 7)}`)}>${svgIco('trash')}<span>${esc(tr('git.atelier.drop'))}</span></button>`;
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
  } else if (geste === 'supprimer') {
    const dessus = atlCommitsAuDessus(sha);
    const branch = ATL.etat.branch;
    if (!await confirmDialog({
      title: tr('git.atelier.drop-title', { sha: court }),
      text: !dessus ? tr('git.atelier.drop-text-unknown', { branch })
        : dessus.n ? tr('git.atelier.drop-text', { n: dessus.n, count: dessus.n, branch }) : tr('git.atelier.drop-text-head', { branch }),
      confirmLabel: tr('git.atelier.drop'),
    })) return;
    r = await atlGeste(btn, () => atlPost('commit/supprimer', { sha }));
    if (r) toastUndo(tr('git.atelier.dropped', { sha: court, branch }), () => atlRetablir(r.sauvegarde.id), 12000);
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
