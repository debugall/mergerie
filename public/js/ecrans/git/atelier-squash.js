'use strict';
/* Git · Dépôt local → Historique → SQUASHER : cocher plusieurs commits de la branche, puis « Squasher » les réunit en
 * un seul, comme « Squash Commits » d'IntelliJ. Le panneau (colonne de détail) liste les commits, dit si des commits
 * non choisis seront rejoués après (sélection non contiguë), et propose leurs messages bout à bout, à retoucher.
 * Le serveur (`src/git/atelier-squash.js`) revérifie tout — non poussés, pas de merge, pas de conflit au rejeu — et
 * refuse sans rien toucher. Une case est éteinte sur un commit de merge ou le premier du dépôt, ou en HEAD détachée.
 * Un commit DÉJÀ POUSSÉ se coche (sa bulle prévient) : le panneau dit alors que l'historique partagé sera réécrit,
 * propose le push forcé (`--force-with-lease`, coché) et le squash demande une confirmation de plus. */

const atlSqPossible = (c) => c.parents === 1 && !(ATL.etat && ATL.etat.detached);

function atlSqCaseHtml(c) {
  const ok = atlSqPossible(c);
  const pourquoi = !ok ? tr(c.parents === 0 ? 'git.atelier.sq.root' : 'git.atelier.sq.merge')
    : tr(c.pousse === true ? 'git.atelier.sq.check-pushed' : 'git.atelier.sq.check', { sha: c.court });
  return `<input type="checkbox" class="atl-log-coche" value="${esc(c.sha)}" aria-label="${esc(pourquoi)}" title="${esc(pourquoi)}"${ATL_LOG.coches.has(c.sha) ? ' checked' : ''}${ok ? '' : ' disabled'} />`;
}

function atlSqCmd() {
  const n = ATL_LOG.coches.size;
  const plusAncien = ATL_LOG.commits.filter((c) => ATL_LOG.coches.has(c.sha)).pop();
  return plusAncien ? `git rebase -i ${plusAncien.court}^   # ${tr('git.atelier.tip.squash-cmd', { n })}` : [];
}

function atlSqBarreHtml() {
  return `<div class="atl-log-sel" id="atlLogSel" hidden>
      <span class="muted" id="atlSqCompte"></span>
      <button type="button" class="btn btn-sm btn-primary" id="atlSqOuvrir"${atlBulle('squash', atlSqCmd())}>${svgIco('merge')}<span>${esc(tr('git.atelier.sq.open'))}</span></button>
      <button type="button" class="btn btn-sm btn-ghost" id="atlSqVider">${esc(tr('git.atelier.sq.clear'))}</button>
    </div>`;
}

// La sélection ne garde que des commits encore affichés et squashables (la liste a pu être relue).
function atlSqMaj() {
  const visibles = new Map(ATL_LOG.commits.map((c) => [c.sha, c]));
  for (const s of [...ATL_LOG.coches]) if (!visibles.has(s) || !atlSqPossible(visibles.get(s))) ATL_LOG.coches.delete(s);
  const barre = $('#atlLogSel'); if (!barre) return;
  const n = ATL_LOG.coches.size;
  barre.hidden = n === 0;
  $('#atlSqCompte').textContent = tr('git.atelier.sq.count', { n, count: n });
  const b = $('#atlSqOuvrir');
  b.disabled = n < 2;
  majTip(b, tr('git.atelier.tip.squash'), atlSqCmd());
}

async function atlSqOuvrir() {
  const box = $('#atlDetail'); if (!box) return;
  if (ATL_LOG.coches.size < 2) { ATL_LOG.squash = false; return; }
  ATL_LOG.squash = true; ATL_LOG.choisi = null;
  for (const li of $$('#atlLogListe .atl-commit-ligne')) li.classList.remove('active');
  box.innerHTML = skeleton(3);
  const voulus = [...ATL_LOG.coches].sort().join(',');
  let d;
  try { d = await atlPost('squash/apercu', { shas: [...ATL_LOG.coches] }); }
  catch (e) { box.innerHTML = errorBox(explainError(e.message)); return; }
  if (!ATL_LOG.squash || [...ATL_LOG.coches].sort().join(',') !== voulus) return;
  box.innerHTML = `<div class="atl-sq">
      <h4>${esc(tr('git.atelier.sq.title', { n: d.commits.length, branch: ATL.etat.branch }))}</h4>
      <ol class="atl-sq-liste">${d.commits.map((c) => `<li><code>${esc(c.court)}</code><span>${esc(c.sujet)}</span></li>`).join('')}</ol>
      ${d.rejoues ? `<p class="converge-note">${svgIco('info')} <span>${esc(tr('git.atelier.sq.reorder', { n: d.rejoues, count: d.rejoues }))}</span></p>` : ''}
      ${d.pousses ? `<div class="atl-sq-pousses" role="alert">
        <p>${svgIco('alert')} <span>${esc(tr('git.atelier.sq.pushed-warn', { n: d.pousses, count: d.pousses, refs: d.distantes.join(', ') }))}</span></p>
        ${d.forcer && (d.forcer.retard || d.forcer.defaut === null) ? `<p class="muted">${esc(tr(d.forcer.retard ? 'err.atelier.force-behind' : 'err.atelier.force-default-unknown', { ref: d.forcer.cible }))}</p>`
    : d.forcer ? `<label title="${esc(tr('git.atelier.sq.force-title'))}" class="atl-sq-forcer"><input type="checkbox" id="atlSqForcer" checked /> <span>${esc(tr('git.atelier.sq.force', { ref: d.forcer.cible }))}</span></label>`
    : `<p class="muted">${esc(tr('git.atelier.sq.no-force'))}</p>`}
      </div>` : ''}
      <label for="atlSqMessage" class="muted">${esc(tr('git.atelier.sq.message'))}</label>
      <textarea id="atlSqMessage" class="atl-sq-message" rows="8">${esc(d.message)}</textarea>
      <p class="muted atl-note">${esc(tr('git.atelier.sq.note'))}</p>
      <div class="atl-sq-pied">
        <button type="button" class="btn btn-sm btn-ghost" id="atlSqAnnuler">${esc(tr('ui.cancel'))}</button>
        <button type="button" class="btn btn-sm ${d.pousses ? 'btn-danger' : 'btn-primary'}" id="atlSqOk" data-pousses="${d.pousses}" data-forcer="${esc(d.forcer ? d.forcer.cible : '')}"${atlBulle('squash', atlSqCmd())}>${svgIco('merge')}<span>${esc(tr('git.atelier.sq.do', { n: d.commits.length }))}</span></button>
      </div>
    </div>`;
}

async function atlSqLancer(btn) {
  const message = $('#atlSqMessage').value;
  if (!message.trim()) { toast(tr('err.atelier.squash-message'), true); $('#atlSqMessage').focus(); return; }
  const n = ATL_LOG.coches.size;
  const pousses = Number(btn.dataset.pousses) > 0;
  const caseForcer = $('#atlSqForcer');
  const forcer = !!(caseForcer && caseForcer.checked);
  if (pousses && !await confirmDialog({
    title: tr('git.atelier.sq.confirm-title', { n }),
    text: tr(forcer ? 'git.atelier.sq.confirm-force' : 'git.atelier.sq.confirm-local', { ref: btn.dataset.forcer, branch: ATL.etat.branch }),
    confirmLabel: tr('git.atelier.sq.do', { n }),
  })) return;
  const r = await atlGeste(btn, () => atlPost('squash', { shas: [...ATL_LOG.coches], message, pousses, forcer }));
  if (!r) return;
  toastUndo(tr('git.atelier.sq.done', { n, sha: r.sha.slice(0, 7), branch: ATL.etat.branch }), () => atlRetablir(r.sauvegarde.id), 12000);
  if (r.push && r.push.ok) toast(tr('git.atelier.force-pushed', { ref: r.push.cible }));
  else if (r.push) toast(tr('git.atelier.sq.force-failed', { erreur: r.push.erreur }), true);
  ATL_LOG.coches = new Set(); ATL_LOG.squash = false; ATL_LOG.choisi = null;
  ATL.logCharge = false;
  await atlCharger({ silencieux: true });
}

$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (!e.target.classList.contains('atl-log-coche')) return;
  if (e.target.checked) ATL_LOG.coches.add(e.target.value); else ATL_LOG.coches.delete(e.target.value);
  atlSqMaj();
  // Le panneau ouvert suit la sélection ; sous deux commits, il se referme.
  if (ATL_LOG.squash) {
    if (ATL_LOG.coches.size >= 2) atlSqOuvrir();
    else { ATL_LOG.squash = false; const box = $('#atlDetail'); if (box) box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.pick-commit'))}</p>`; }
  }
});
$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'atlSqOuvrir') { atlSqOuvrir(); return; }
  if (b.id === 'atlSqOk') { atlSqLancer(b); return; }
  if (b.id === 'atlSqVider' || b.id === 'atlSqAnnuler') {
    if (b.id === 'atlSqVider') { ATL_LOG.coches = new Set(); for (const c of $$('#atlLogListe .atl-log-coche')) c.checked = false; atlSqMaj(); }
    if (ATL_LOG.squash) { ATL_LOG.squash = false; const box = $('#atlDetail'); if (box) box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.pick-commit'))}</p>`; }
  }
});
