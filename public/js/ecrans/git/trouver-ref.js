'use strict';
/* Git → Trouver une ref : AGIR SUR LES DÉPÔTS TROUVÉS.
 *
 * « Qui a cette branche ? » appelle deux gestes, sur tous les dépôts du tableau :
 * - la SUPPRIMER partout : l'aperçu de l'onglet Actions (`/git/preview`) dit dépôt par dépôt ce
 *   qui passera (protégée, branche par défaut), puis une confirmation, puis le job habituel —
 *   restaurable depuis l'Historique ;
 * - la MERGER, dépôt par dépôt, dans la branche choisie sur la ligne. Toujours en DEUX TEMPS :
 *   « Vérifier conflit » rejoue le merge en mémoire (`/git/catch-up/check`, rien ne bouge) ; si
 *   c'est propre, un bouton « Merger » apparaît, et c'est lui — un second clic — qui merge et
 *   pousse (`/git/catch-up`, qui revérifie avant d'écrire). « Vérifier tout » ne merge rien : il
 *   propose ensuite « Merger les N sans conflit », derrière une confirmation qui les énumère.
 *
 * L'état de chaque ligne vit sur la ligne (`data-etat`) : changer de branche cible l'efface, une
 * vérification ne vaut que pour la cible qu'elle a vue. */

const FINDREF_JOB_FINI = ['done', 'error', 'stopped'];

/** La cellule « Merger dans » d'une ligne de branche. La cible se choisit dans un combo avec
    recherche : un dépôt actif compte des centaines de branches. */
function findRefMergeCell() {
  return '<div class="findref-merge">'
    + comboHtml('findref-target', { ph: tr('git.findref.merge.ph'), wrapClass: 'findref-merge-combo' })
    + `<button type="button" class="btn btn-sm" data-findref-check>${svgIco('search')}${esc(tr('git.findref.merge.check'))}</button>`
    + `<button type="button" class="btn btn-sm btn-ghost btn-danger findref-row-del" data-findref-delete-row title="${esc(tr('git.findref.delete.row'))}" aria-label="${esc(tr('git.findref.delete.row'))}">${svgIco('trash')}</button>`
    + '</div><div class="findref-merge-res" aria-live="polite"></div>';
}

/** La barre au-dessus du tableau, quand le résultat compte des branches. */
function findRefBarreHtml(name, n) {
  return `<div class="findref-bar">`
    + `<button type="button" class="btn btn-sm" data-findref-check-all>${svgIco('search')}${esc(tr('git.findref.merge.check-all'))}</button>`
    + `<button type="button" class="btn btn-sm btn-primary" data-findref-merge-all hidden></button>`
    + '<span class="muted findref-bar-sum" aria-live="polite"></span>'
    + `<button type="button" class="btn btn-sm btn-danger findref-bar-del" data-findref-delete>${svgIco('trash')}${esc(tr('git.findref.delete', { name, n, count: n }))}</button>`
    + '</div>';
}

const findRefLignes = (box) => $$('tr[data-findref-branch]', box);
const findRefCible = (tr_) => (($('.findref-target', tr_) || {}).value || '').trim();

/** Écrit l'état d'une ligne et son rendu. `v` : la réponse de catch-up, ou `{ etat: 'erreur', message }`. */
function findRefPoserEtat(ligne, v, source) {
  const res = $('.findref-merge-res', ligne);
  const cible = findRefCible(ligne);
  ligne.dataset.etat = v ? v.etat : '';
  ligne.dataset.cibleVue = v ? cible : '';
  if (!v) { res.innerHTML = ''; return; }
  const ok = (txt) => `<span class="findref-ok">${svgIco('check')} ${esc(txt)}</span>`;
  const ko = (txt) => `<span class="findref-ko">${svgIco('alert')} ${esc(txt)}</span>`;
  if (v.etat === 'a_jour') { res.innerHTML = `<span class="muted">${esc(tr('git.frise.recup.a-jour', { source, cible }))}</span>`; return; }
  if (v.etat === 'propre') {
    res.innerHTML = ok(tr('git.findref.merge.clean', { n: v.commits, count: v.commits }))
      + ` <button type="button" class="btn btn-sm btn-primary" data-findref-merge>${svgIco('merge')}${esc(tr('git.findref.merge.go', { cible }))}</button>`;
    return;
  }
  if (v.etat === 'recupere') { res.innerHTML = ok(tr('git.findref.merge.done', { cible, sha: String(v.commit_sha || '').slice(0, 8) })); return; }
  if (v.etat === 'demo') { res.innerHTML = `<span class="muted">${esc(tr('git.frise.recup.demo'))}</span>`; return; }
  if (v.etat === 'erreur') { res.innerHTML = ko(explainError(v.message || '')); return; }
  const fichiers = v.conflits || [];
  const texte = v.etat === 'sans_ancetre'
    ? tr('git.frise.recup.sans-ancetre', { source, cible })
    : tr('git.findref.merge.conflict', { n: fichiers.length, count: fichiers.length });
  res.innerHTML = ko(texte)
    + (fichiers.length ? `<ul class="findref-merge-files">${fichiers.slice(0, 5).map((f) => `<li><code>${esc(f)}</code></li>`).join('')}`
      + (fichiers.length > 5 ? `<li class="muted">${esc(tr('git.frise.recup.et-autres', { n: fichiers.length - 5 }))}</li>` : '') + '</ul>' : '')
    + ` <button type="button" class="btn btn-sm btn-ghost" data-findref-open-merge>${esc(tr('git.frise.recup.ouvrir-merge'))}</button>`;
}

async function findRefVerifier(ligne, source, btn) {
  const cible = findRefCible(ligne);
  if (!cible) { findRefPoserEtat(ligne, { etat: 'erreur', message: tr('git.findref.merge.pick') }, source); return null; }
  const body = { repo_id: Number(ligne.dataset.repo), source, target: cible };
  let v;
  try { v = await (btn ? busy(btn, () => api('/git/catch-up/check', { method: 'POST', body })) : api('/git/catch-up/check', { method: 'POST', body })); }
  catch (e) { v = { etat: 'erreur', message: e.message }; }
  // La cible a changé pendant la vérification : le résultat ne la concerne plus.
  if (findRefCible(ligne) !== cible) return null;
  findRefPoserEtat(ligne, v, source);
  return v;
}

async function findRefMerger(ligne, source, btn) {
  const cible = findRefCible(ligne);
  if (ligne.dataset.etat !== 'propre' || ligne.dataset.cibleVue !== cible) return null;
  const body = { repo_id: Number(ligne.dataset.repo), source, target: cible };
  let v;
  try { v = await (btn ? busy(btn, () => api('/git/catch-up', { method: 'POST', body })) : api('/git/catch-up', { method: 'POST', body })); }
  catch (e) { v = { etat: 'erreur', message: e.message }; }
  if (v.demo) v = { etat: 'demo' };
  findRefPoserEtat(ligne, v, source);
  return v;
}

/** Le récapitulatif de la barre, et le bouton « Merger les N sans conflit » s'il y a de quoi. */
function findRefRecap(box) {
  const lignes = findRefLignes(box);
  const n = (e) => lignes.filter((l) => l.dataset.etat === e).length;
  const propres = n('propre');
  const vues = lignes.filter((l) => l.dataset.etat).length;
  const sum = $('.findref-bar-sum', box);
  if (sum) {
    sum.textContent = vues ? tr('git.findref.merge.summary', {
      clean: propres, conflict: n('conflit') + n('sans_ancetre'), uptodate: n('a_jour'), error: n('erreur'), merged: n('recupere'),
    }) : '';
  }
  const tout = $('[data-findref-merge-all]', box);
  if (tout) {
    tout.hidden = !propres;
    tout.innerHTML = `${svgIco('merge')}${esc(tr('git.findref.merge.all', { n: propres, count: propres }))}`;
  }
}

/** Charge les branches de chaque dépôt et pose sa branche par défaut comme cible. */
async function findRefPoserCibles(box, source) {
  await Promise.all(findRefLignes(box).map(async (ligne) => {
    let d;
    try { d = await gitLoadRefs(ligne.dataset.repo, 'branches'); } catch { return; }
    const hidden = $('.findref-target', ligne);
    const input = $('[data-combo="findref-target"]', ligne);
    if (!hidden || hidden.value || !d.default || d.default === source) return;
    hidden.value = d.default;
    hidden.dataset.label = d.default;
    if (document.activeElement !== input) { input.value = d.default; input.title = d.default; }
  }));
}

/** Supprime `source` sur les dépôts de `lignes` : toutes celles du tableau, ou une seule. */
async function findRefSupprimer(box, source, btn, lignes = findRefLignes(box)) {
  const targets = lignes.map((l) => ({ repo_id: Number(l.dataset.repo), refs: [source] }));
  if (!targets.length) return;
  const body = { action: 'delete_branch', targets };
  let pv;
  try { pv = await busy(btn, () => api('/git/preview', { method: 'POST', body })); }
  catch (e) { toast(explainError(e.message), true); return; }
  const rows = pv.rows || [];
  const okRows = rows.filter((r) => r.state === 'ok');
  const html = '<ul class="findref-del-list">' + rows.map((r) => {
    const st = GIT_STATE[r.state] || { cls: '', icon: '', key: null };
    const surete = r.state !== 'ok' ? (st.key ? tr(st.key) : r.state)
      : (r.open_mr ? tr('git.safe.open-mr', { iid: r.open_mr.iid }) : (r.merged ? tr('git.safe.merged', { branch: r.merged_into || '' }) : tr('git.safe.not-merged')));
    return `<li class="git-pv-${esc(st.cls)}">${st.icon} <strong>${esc(r.project)}</strong> <span class="muted">— ${esc(surete)}</span></li>`;
  }).join('') + '</ul>';
  if (!okRows.length) {
    await confirmDialog({ title: tr('git.findref.delete.none'), html, confirmLabel: tr('ui.close'), danger: false });
    return;
  }
  const ok = await confirmDialog({
    title: tr('git.findref.delete.title', { name: source }),
    text: tr('git.findref.delete.confirm', { name: source, n: okRows.length, count: okRows.length }),
    html,
    detail: tr('git.frise.restaurable'),
    confirmLabel: tr('ui.delete'),
    wide: true,
  });
  if (!ok) return;
  body.targets = okRows.map((r) => ({ repo_id: r.repo_id, refs: [source] }));
  let job;
  try { job = await api('/git/execute', { method: 'POST', body }); }
  catch (e) { toast(explainError(e.message), true); return; }
  if (job && job.demo) { toast(tr('git.frise.recup.demo')); return; }
  toast(tr('toast.git-started'));
  btn.disabled = true;
  oublierRefs();
  refreshStatus();
  // L'effet, pas un délai : on relance la recherche quand le job a fini.
  const id = job && job.id;
  if (!id) return;
  const attente = setInterval(async () => {
    let h;
    try { h = await api('/jobs/history?limit=50'); } catch { return; }
    const j = (Array.isArray(h) ? h : (h.jobs || [])).find((x) => x.id === id);
    if (!j || !FINDREF_JOB_FINI.includes(j.status)) return;
    clearInterval(attente);
    if ($('#gsub-findref.active') && $('#findRefName').value.trim() === source) findRefSearch();
  }, 1500);
}

/** Branche les gestes sur le tableau qui vient d'être rendu. `box` est la zone NEUVE de ce
    rendu (`.findref-res`), pas `#findRefBox` : écouter celui-ci empilerait un écouteur par recherche. */
function findRefBrancherActions(box, source) {
  if (!box) return;
  if (!findRefLignes(box).length) return;
  wireCombo(box, 'findref-target', async (ligne) => {
    const d = await gitLoadRefs(ligne.dataset.repo, 'branches');
    return (d.refs || []).filter((r) => r.name !== source)
      .map((r) => ({ value: r.name, label: r.name, hint: r.default ? tr('git.refs.default-suffix') : (r.protected ? tr('git.findref.merge.protected') : '') }));
  });
  findRefPoserCibles(box, source);
  box.addEventListener('change', (e) => {
    if (!e.target.classList.contains('findref-target')) return;
    findRefPoserEtat(e.target.closest('tr'), null, source);
    findRefRecap(box);
  });
  box.addEventListener('click', async (e) => {
    const ligne = e.target.closest('tr[data-findref-branch]');
    const chk = e.target.closest('[data-findref-check]');
    if (chk && ligne) { await findRefVerifier(ligne, source, chk); findRefRecap(box); return; }
    const go = e.target.closest('[data-findref-merge]');
    if (go && ligne) {
      const v = await findRefMerger(ligne, source, go);
      if (v && v.etat === 'recupere') { toast(tr('git.findref.merge.done', { cible: findRefCible(ligne), sha: String(v.commit_sha || '').slice(0, 8) })); oublierRefs(); }
      findRefRecap(box);
      return;
    }
    if (e.target.closest('[data-findref-open-merge]') && ligne) {
      mergeMemoriser({ repo_id: Number(ligne.dataset.repo), source, target: findRefCible(ligne) });
      if ($('#mergeRepoBox')) $('#mergeRepoBox').innerHTML = '';   // sinon le dépôt déjà choisi là-bas l'emporte
      showGitSub('merge');
      return;
    }
    const all = e.target.closest('[data-findref-check-all]');
    if (all) {
      await busy(all, async () => {
        const lignes = findRefLignes(box).filter((l) => l.dataset.etat !== 'recupere');
        // Trois à la fois : chaque vérification fetch le dépôt, vingt d'un coup satureraient la forge.
        for (let i = 0; i < lignes.length; i += 3) {
          await Promise.all(lignes.slice(i, i + 3).map((l) => findRefVerifier(l, source, null)));
          findRefRecap(box);
        }
      });
      findRefRecap(box);
      return;
    }
    const mall = e.target.closest('[data-findref-merge-all]');
    if (mall) {
      const propres = findRefLignes(box).filter((l) => l.dataset.etat === 'propre' && l.dataset.cibleVue === findRefCible(l));
      if (!propres.length) return;
      const ok = await confirmDialog({
        title: tr('git.findref.merge.all', { n: propres.length, count: propres.length }),
        text: tr('git.findref.merge.all-confirm', { name: source, n: propres.length, count: propres.length }),
        html: '<ul class="findref-del-list">' + propres.map((l) => `<li><strong>${esc(l.dataset.project)}</strong> : <code>${esc(source)}</code> → <code>${esc(findRefCible(l))}</code></li>`).join('') + '</ul>',
        detail: tr('git.frise.recup.confirm-detail'),
        confirmLabel: tr('git.findref.merge.all', { n: propres.length, count: propres.length }),
        danger: false,
        wide: true,
      });
      if (!ok) return;
      let faits = 0;
      await busy(mall, async () => {
        for (const l of propres) {
          const v = await findRefMerger(l, source, null);
          if (v && v.etat === 'recupere') faits += 1;
          findRefRecap(box);
        }
      });
      if (faits) oublierRefs();
      toast(tr('git.findref.merge.all-done', { n: faits, total: propres.length }), faits < propres.length);
      findRefRecap(box);
      return;
    }
    const delLigne = e.target.closest('[data-findref-delete-row]');
    if (delLigne && ligne) { findRefSupprimer(box, source, delLigne, [ligne]); return; }
    const del = e.target.closest('[data-findref-delete]');
    if (del) findRefSupprimer(box, source, del);
  });
}
