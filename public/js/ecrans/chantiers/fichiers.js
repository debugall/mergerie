'use strict';
/* Les fichiers d'un chantier (déposés, ouverts, partagés un par un, cochés pour l'IA) et ses dépôts locaux
   (proposés à la création d'une session « Codage sur dépôt local »). */

const CHANTIER_FICHIERS_ACCEPT = 'image/*,.pdf,.txt,.md,.csv,.tsv,.json,.yml,.yaml,.xml,.html,.log,.docx,.xlsx,.pptx,.odt,.ods,.odp,.rtf';
const chantierTaille = (o) => (o >= 1048576 ? `${(o / 1048576).toFixed(1)} ${tr('chantier.fichiers.mo')}` : `${Math.max(1, Math.round((o || 0) / 1024))} ${tr('chantier.fichiers.ko')}`);
const chantierFichierUrl = (uid, f) => `/api/workspaces/${encodeURIComponent(uid)}/files/${encodeURIComponent(f.uid)}`;

/* LES FICHIERS : une ligne par document. La case de gauche le joint à ce qu'on lance depuis le chantier (question,
   session, plan) ; « Partager » est SA case — elle ne vaut que si le chantier est partagé lui aussi, et la page le dit. */
function chantierFichiersHtml(p) {
  const fichiers = p.files || [];
  const lignes = fichiers.map((f) => chantierLigne({
    href: f.present ? chantierFichierUrl(p.uid, f) : '', externe: true, titre: f.name, pioche: f.present ? `file|${f.uid}` : '',
    extra: `<span class="chantier-raison">${esc(f.present ? chantierTaille(f.size) : tr('chantier.fichiers.absent'))}${f.added_by ? ` · ${esc(f.added_by)}` : ''}</span>
      <label class="inline-check chantier-fichier-partage" title="${esc(tr('chantier.fichiers.partager-titre'))}"><input type="checkbox" data-chfile-share="${esc(f.uid)}"${f.shared ? ' checked' : ''} /> <span>${esc(tr('chantier.fichiers.partager'))}</span></label>
      <button type="button" class="btn btn-icon btn-sm btn-ghost" data-chfile-retirer="${esc(f.uid)}" title="${esc(tr('chantier.fichiers.retirer'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button>`,
  })).join('');
  return `<div class="chantier-bloc" id="chantierFichiers"><h3>${esc(tr('chantier.fichiers.titre'))} <span class="muted">${fichiers.length}</span></h3>
    ${lignes || `<p class="muted">${esc(tr('chantier.fichiers.vide'))}</p>`}
    <div class="chantier-depot" id="chantierDepot">
      <label class="btn btn-sm">${svgIco('clip')}${esc(tr('chantier.fichiers.deposer'))}<input type="file" multiple hidden data-chfile-input accept="${esc(CHANTIER_FICHIERS_ACCEPT)}" /></label>
      <span class="muted">${esc(tr('chantier.fichiers.glisser'))}</span>
      <label title="${esc(tr('chantier.fichiers.partager-nouveaux-title'))}" class="inline-check"><input type="checkbox" id="chantierFichierPartager" /> <span>${esc(tr('chantier.fichiers.partager-nouveaux'))}</span></label>
    </div>
    <p class="muted chantier-pages-note">${esc(tr(p.shared ? 'chantier.fichiers.note' : 'chantier.fichiers.note-prive'))}</p>
  </div>`;
}

/* LES DÉPÔTS LOCAUX : des projets d'un répertoire de CE poste. Deux listes à recherche (un répertoire en porte
   des dizaines), puis « Ajouter ». */
let chantierLocalRacine = '';
function chantierLocauxHtml(p) {
  const locaux = p.local_dirs || [];
  const lignes = locaux.map((d) => `<div class="chantier-ligne"><span class="titre">${svgIco('folder')} ${esc(d.name)}</span>
      <span class="chantier-raison">${esc(d.absent ? tr('chantier.locaux.absent') : d.root)}</span>
      <button type="button" class="btn btn-icon btn-sm btn-ghost" data-chlocal-retirer="${esc(`${d.root_id}|${d.name}`)}" title="${esc(tr('chantier.locaux.retirer'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button></div>`).join('');
  const racine = localRoots.find((r) => String(r.id) === String(chantierLocalRacine)) || localRoots[0];
  chantierLocalRacine = racine ? String(racine.id) : '';
  const ajout = racine ? `<div class="chantier-page-form" id="chantierLocalForm">
      <span id="chantierLocalRacineBox">${comboHtml('chantier-local-racine', { value: racine.id, label: rootLabel(racine), ph: tr('git.navigate.ph.root') })}</span>
      <span id="chantierLocalProjetBox">${comboHtml('chantier-local-projet', { value: '', label: '', ph: tr('local.dir-ph') })}</span>
      <button type="button" class="btn btn-sm" id="chantierLocalAjouter">${svgIco('plus')}${esc(tr('chantier.pages.ajouter'))}</button>
    </div>` : `<p class="muted">${esc(tr('local.no-root'))}</p>`;
  return `<div class="chantier-bloc" id="chantierLocaux"><h3>${esc(tr('chantier.locaux.titre'))} <span class="muted">${locaux.length}</span></h3>
    ${lignes || `<p class="muted">${esc(tr('chantier.locaux.vide'))}</p>`}
    ${ajout}
    <p class="muted chantier-pages-note">${esc(tr('chantier.locaux.note'))}</p>
  </div>`;
}
// Après chaque dessin de la page : les deux listes à recherche du formulaire des dépôts locaux.
function chantierBrancherLocaux(box) {
  const rb = $('#chantierLocalRacineBox', box); const pb = $('#chantierLocalProjetBox', box);
  if (!rb || !pb) return;
  wireCombo(rb, 'chantier-local-racine', () => localRoots.map((r) => ({ value: r.id, label: rootLabel(r) })));
  wireCombo(pb, 'chantier-local-projet', async () => (await localProjectsOf(chantierLocalRacine))
    .map((x) => ({ value: x.name, label: x.name, hint: x.git && x.branch ? `· ${x.branch}` : '' })));
  $('.chantier-local-racine', rb).addEventListener('change', (e) => {
    chantierLocalRacine = e.target.value;   // les projets proposés sont ceux de CE répertoire
    const h = $('.chantier-local-projet', pb); if (h) h.value = '';
    const champ = $('.cb-search', pb); if (champ) champ.value = '';
  });
}

/* Les fichiers cochés dans la pioche, tels que la fenêtre de session ou le plan les joindra. */
function chantierFichiersCoches(p) {
  const s = chantierPiocheDe(p.uid).file;
  return (p.files || []).filter((f) => f.present && s.has(f.uid)).map((f) => ({ uid: f.uid, name: f.name }));
}

async function chantierDeposer(fichiers) {
  const p = chantierPage;
  if (!p || !fichiers.length) return;
  const pieces = [];
  for (const f of fichiers) pieces.push({ name: f.name, data: await readFileDataURL(f) });
  const c = $('#chantierFichierPartager');
  try {
    await api(`/workspaces/${p.uid}/files`, { method: 'POST', body: { pieces, shared: !!(c && c.checked) } });
    toast(tr('chantier.fichiers.deposes', { n: pieces.length, count: pieces.length }));
  } catch (err) { toast(explainError(err.message), true); }
  await chargerPageChantier(p.uid);
}

$('#chantierPage') && $('#chantierPage').addEventListener('change', async (e) => {
  const p = chantierPage;
  if (!p || !e.target.matches) return;
  if (e.target.matches('[data-chfile-input]')) {
    const fichiers = [...e.target.files];
    e.target.value = '';
    await chantierDeposer(fichiers);
    return;
  }
  if (e.target.matches('[data-chfile-share]')) {
    try {
      await api(`/workspaces/${p.uid}/files/${e.target.dataset.chfileShare}`, { method: 'PUT', body: { shared: e.target.checked } });
      if (e.target.checked && !p.shared) toast(tr('chantier.fichiers.partage-attend'));
    } catch (err) { toast(explainError(err.message), true); }
    await chargerPageChantier(p.uid);
  }
});
$('#chantierPage') && $('#chantierPage').addEventListener('click', async (e) => {
  const p = chantierPage;
  if (!p) return;
  const rf = e.target.closest('[data-chfile-retirer]');
  if (rf) {
    const f = (p.files || []).find((x) => x.uid === rf.dataset.chfileRetirer);
    if (!(await confirmDialog({ title: tr('chantier.fichiers.retirer'), text: tr(f && f.shared && p.shared ? 'chantier.fichiers.retirer-partage' : 'chantier.fichiers.retirer-texte', { name: f ? f.name : '' }), confirmLabel: tr('ui.remove') }))) return;
    try { await api(`/workspaces/${p.uid}/files/${rf.dataset.chfileRetirer}`, { method: 'DELETE' }); } catch (err) { toast(explainError(err.message), true); }
    chantierPiocheDe(p.uid).file.delete(rf.dataset.chfileRetirer);
    await chargerPageChantier(p.uid);
    return;
  }
  const rl = e.target.closest('[data-chlocal-retirer]');
  if (rl) {
    const i = rl.dataset.chlocalRetirer.indexOf('|');
    try { await api(`/workspaces/${p.uid}/local-dirs`, { method: 'DELETE', body: { root_id: Number(rl.dataset.chlocalRetirer.slice(0, i)), name: rl.dataset.chlocalRetirer.slice(i + 1) } }); } catch (err) { toast(explainError(err.message), true); }
    await chargerPageChantier(p.uid);
    return;
  }
  const aj = e.target.closest('#chantierLocalAjouter');
  if (aj) {
    const h = $('#chantierLocalProjetBox .chantier-local-projet');
    if (!h || !h.value) { toast(tr('chantier.locaux.choisir'), true); return; }
    try { await busy(aj, () => api(`/workspaces/${p.uid}/local-dirs`, { method: 'POST', body: { root_id: Number(chantierLocalRacine), name: h.value } })); } catch (err) { toast(explainError(err.message), true); return; }
    await chargerPageChantier(p.uid);
  }
});
// Glisser des fichiers sur la zone de dépôt : le même geste que le bouton.
for (const genre of ['dragover', 'drop']) {
  $('#chantierPage') && $('#chantierPage').addEventListener(genre, (e) => {
    const zone = e.target.closest && e.target.closest('#chantierFichiers');
    if (!zone || !e.dataTransfer || ![...(e.dataTransfer.types || [])].includes('Files')) return;
    e.preventDefault();
    if (genre === 'drop') chantierDeposer([...e.dataTransfer.files]);
  });
}
