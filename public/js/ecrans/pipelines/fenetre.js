'use strict';
/* Pipelines : la fenêtre de l'éditeur. Elle HÉBERGE le composant de dessin (`plEditeurMonter` : palette, canevas,
   panneau) et porte ce qui l'entoure : le nom, l'enregistrement explicite et sa version lue (« modifié ailleurs »),
   dupliquer, exporter, l'historique des versions, simuler, l'état brouillon et ses erreurs, la confirmation avant de
   quitter. Trois usages du même dessin :
     — un pipeline (`uid`), ou un pipeline neuf pas encore enregistré ;
     — un modèle livré, en lecture : on le duplique ;
     — « Modifier la suite » d'un lancement arrêté : les nœuds déjà partis sont verrouillés.
   Réduite dans le dock, la fenêtre est masquée, jamais reconstruite : le dessin en cours y reste. */

const PL_FEN = { automatique: false, mode: null, uid: null, version: null, nom: '', builtin: false, shared: false, modele: null, run: null, editeur: null, definition: null, tiroir: null, apercu: null, seqValid: 0 };

/* Monter le composant de dessin dans une racine. Tant qu'il n'est pas livré, l'écran reste utilisable : le message
   le dit, et les gestes qui n'ont pas besoin du dessin (nom, dupliquer, exporter, lancer tel quel) fonctionnent. */
function plMonterEditeur(racine, options) {
  racine.innerHTML = '';
  if (typeof plEditeurMonter !== 'function') {
    racine.innerHTML = `<div class="pl-sans-editeur"><p>${esc(tr('plui.editeur.absent'))}</p></div>`;
    return null;
  }
  // Le bouton « Guide » d'une fiche d'aide : la rubrique du guide utilisateur, dans la langue courante.
  try { return plEditeurMonter(racine, { surGuide: plOuvrirGuide, ...options }); }
  catch (e) { racine.innerHTML = errorBox(explainError(e.message)); return null; }
}
function plOuvrirGuide(guide) {
  const langue = I18Nrt.getLang() === 'en' ? 'en' : 'fr';
  const ancre = String(guide || '').replace(/[^\w-]+/g, '-');
  window.open(safeUrl(`https://github.com/debugall/mergerie/blob/main/docs/guide.${langue}.md#pipelines-${ancre}`), '_blank', 'noopener,noreferrer');
}
const plFenDefinition = () => (PL_FEN.editeur ? PL_FEN.editeur.definition() : PL_FEN.definition);
const plFenModifie = () => {
  if (PL_FEN.mode === 'modele' || PL_FEN.builtin) return false;
  const nom = PL_FEN.mode === 'suite' ? false : $('#plEditeurNom').value.trim() !== PL_FEN.nom;
  return nom || !!(PL_FEN.editeur && PL_FEN.editeur.modifie());
};

/* ---------- L'état de la fenêtre : brouillon, erreurs, lecture seule ---------- */

function plFenEtat(validation) {
  const el = $('#plEditeurEtat');
  const puces = [];
  const lecture = PL_FEN.mode === 'modele' || PL_FEN.builtin;
  if (lecture) puces.push(`<span class="pl-tag pl-violet">${esc(tr('plui.editeur.lecture'))}</span>`);
  if (PL_FEN.mode === 'nouveau') puces.push(`<span class="pl-tag">${esc(tr('plui.editeur.jamais-enregistre'))}</span>`);
  const v = validation || PL_FEN.validation || { erreurs: [], avertissements: [] };
  PL_FEN.validation = v;
  const nErr = (v.erreurs || []).length;
  const nAv = (v.avertissements || []).length;
  if (nErr) puces.push(`<button type="button" class="pl-tag pl-rouge pl-bascule" data-action="pl-ed-erreurs" data-etat="brouillon">${esc(tr('plui.editeur.brouillon', { n: nErr, count: nErr }))}</button>`);
  if (nAv) puces.push(`<button type="button" class="pl-tag pl-ambre pl-bascule" data-action="pl-ed-erreurs">${esc(tr('plui.editeur.avertissements', { n: nAv, count: nAv }))}</button>`);
  if (!lecture && plFenModifie()) puces.push(`<span class="pl-tag pl-ambre" data-etat="modifie">${esc(tr('plui.editeur.modifie'))}</span>`);
  if (PL_FEN.budget) puces.push(`<span class="pl-tag" title="${esc(tr('plui.editeur.budget-titre'))}">${esc(tr('plui.editeur.budget', { n: PL_FEN.budget, count: PL_FEN.budget }))}</span>`);
  el.innerHTML = puces.join('');
}
/* La validation du serveur, différée : c'est elle qui dit « brouillon » — un dessin en erreur s'enregistre, mais ne se lance pas. */
const plFenValider = debounce(async () => {
  if ($('#plEditeurModal').hidden && !$('#plEditeurModal').dataset.reduite) return;
  const seq = ++PL_FEN.seqValid;
  const definition = plFenDefinition();
  if (!definition) return;
  try {
    const v = await api('/pipelines/validate', { method: 'POST', body: { definition } });
    if (seq === PL_FEN.seqValid) plFenEtat(v);
  } catch { /* le serveur le redira à l'enregistrement */ }
}, 500);

function plFenAlerte(html) {
  const el = $('#plEditeurAlerte');
  el.hidden = !html;
  el.innerHTML = html || '';
}
function plFenTiroir(html, quoi) {
  const el = $('#plEditeurTiroir');
  PL_FEN.tiroir = html ? quoi : null;
  el.hidden = !html;
  el.innerHTML = html ? `<button type="button" class="btn btn-sm btn-ghost pl-tiroir-fermer" data-action="pl-ed-tiroir-fermer" aria-label="${esc(tr('ui.close'))}" title="${esc(tr('ui.close'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button>${html}` : '';
}
const plMsgHtml = (m, genre) => `<li class="pl-msg pl-msg-${genre}"><button type="button" class="pl-lien" data-action="pl-ed-viser"${m.cle ? ` data-cle="${esc(m.cle)}"` : ''}${m.fleche ? ` data-fleche="${esc(m.fleche)}"` : ''}>${esc(m.message || m.code || '')}</button></li>`;
PL_ACTIONS['ed-erreurs'] = () => {
  if (PL_FEN.tiroir === 'erreurs') { plFenTiroir(''); return; }
  const v = PL_FEN.validation || {};
  plFenTiroir(`<h4>${esc(tr('plui.editeur.validation'))}</h4><p class="muted">${esc(tr('plui.editeur.brouillon-aide'))}</p>
    <ul class="pl-msgs">${(v.erreurs || []).map((m) => plMsgHtml(m, 'err')).join('')}${(v.avertissements || []).map((m) => plMsgHtml(m, 'av')).join('')}</ul>`, 'erreurs');
};
PL_ACTIONS['ed-viser'] = (b) => {
  if (!PL_FEN.editeur) return;
  if (b.dataset.cle) PL_FEN.editeur.selectionner({ genre: 'noeud', cle: b.dataset.cle });
  else if (b.dataset.fleche) PL_FEN.editeur.selectionner({ genre: 'fleche', id: b.dataset.fleche });
};
PL_ACTIONS['ed-tiroir-fermer'] = () => plFenTiroir('');

/* ---------- Ouvrir ---------- */

/* Les boutons de la barre selon l'usage. */
function plFenBarre() {
  const lecture = PL_FEN.mode === 'modele' || PL_FEN.builtin;
  const suite = PL_FEN.mode === 'suite';
  const voir = { 'pl-ed-journal-decl': PL_FEN.mode === 'pipeline' && PL_FEN.automatique, 'pl-ed-simuler': !suite, 'pl-ed-historique': PL_FEN.mode === 'pipeline' && !lecture, 'pl-ed-exporter': PL_FEN.mode === 'pipeline', 'pl-ed-dupliquer': !suite, 'pl-ed-reprendre': suite, 'pl-ed-enregistrer': !lecture };
  for (const [action, vu] of Object.entries(voir)) { const b = $(`#plEditeurModal [data-action="${action}"]`); if (b) b.hidden = !vu; }
  // Simuler passe par le pipeline enregistré : un dessin jamais enregistré n'a pas encore d'adresse.
  const sim = $('#plEditeurModal [data-action="pl-ed-simuler"]');
  sim.disabled = PL_FEN.mode === 'nouveau' || PL_FEN.mode === 'modele';
  sim.title = sim.disabled ? tr('plui.editeur.simuler-apres') : '';
  // « Partager avec l'équipe » : seulement un pipeline enregistré, et jamais un modèle livré.
  $('#plEditeurPartageLigne').hidden = PL_FEN.mode !== 'pipeline' || PL_FEN.builtin;
  $('#plEditeurPartage').checked = !!PL_FEN.shared;
  const nom = $('#plEditeurNom');
  nom.hidden = suite;
  nom.readOnly = lecture;
  $('#plEditeurModal [data-action="pl-ed-dupliquer"]').classList.toggle('btn-primary', lecture);
  // Le nom est déjà dans son champ : le titre ne le répète qu'au dock, qui lit le texte du titre.
  const titre = $('#plEditeurTitre');
  if (suite) titre.textContent = tr('plui.suite.titre', { id: PL_FEN.run.id, nom: PL_FEN.run.pipeline_name });
  else titre.innerHTML = `${esc(tr('plui.editeur.titre'))}<span class="pl-titre-dock"> « ${esc(PL_FEN.nom || tr('plui.editeur.titre-nouveau'))} »</span>`;
}
/* Poser un pipeline (ou un dessin) dans la fenêtre. */
function plFenPoser({ mode, uid = null, version = null, nom = '', builtin = false, shared = false, modele = null, run = null, definition, validation = null, budget = 0, verrouilles = [], automatique = false }) {
  if (PL_FEN.editeur) { try { PL_FEN.editeur.detruire(); } catch { /* déjà défait */ } }
  Object.assign(PL_FEN, { mode, uid, version, nom, builtin, shared, modele, run, definition, validation, budget, automatique, apercu: null, editeur: null });
  $('#plEditeurNom').value = nom;
  plFenAlerte('');
  plFenTiroir('');
  plFenBarre();
  PL_FEN.editeur = plMonterEditeur($('#plEditeurCorps'), {
    definition, catalogue: PL.catalogue, mode: 'edition',
    lectureSeule: mode === 'modele' || builtin,
    verrouilles,
    surChange: () => { plFenEtat(); plFenValider(); },
    surSelection: () => {},
  });
  plFenEtat(validation);
  if (!validation) plFenValider();
}
/* `{ uid }` un pipeline · `{ nouveau }` un dessin vierge · `{ modele }` un modèle livré, en lecture. */
async function plOuvrirEditeur({ uid = null, nouveau = false, modele = null } = {}) {
  const fen = $('#plEditeurModal');
  // Une fenêtre déjà ouverte (ou réduite) avec des changements : on ne les jette pas sans le dire.
  if (PL_FEN.mode && (!fen.hidden || fen.dataset.reduite) && plFenModifie()) {
    fen.hidden = false;
    if (uid && uid === PL_FEN.uid) return;
    if (!await confirmDialog({ title: tr('plui.editeur.quitter-titre'), text: tr('plui.editeur.remplacer'), confirmLabel: tr('plui.editeur.quitter-ok') })) return;
  }
  try {
    await plCatalogue();
    // Les autres binaires de CE poste, relus à chaque ouverture : le champ « CLI » d'un nœud ne s'offre que s'il y en a.
    PL.clis = await api('/agent-clis').then((r) => (r.items || []).map((c) => c.name), () => []);
    if (modele) {
      if (!PL.modeles) PL.modeles = (await api('/pipeline-models')).modeles || [];
      const m = PL.modeles.find((x) => x.cle === modele);
      if (!m) throw new Error(tr('plui.editeur.modele-introuvable'));
      plFenPoser({ mode: 'modele', modele: m.cle, nom: m.nom, definition: m.definition, validation: m.validation });
    } else if (nouveau || !uid) {
      const definition = { format: PL.catalogue.format || 1, formulaire: [], noeuds: [{ cle: 'depart', type: 'declencheur.manuel', nom: tr('pl.noeud.declencheur.manuel.nom'), col: 0, lig: 0, params: {} }], fleches: [] };
      plFenPoser({ mode: 'nouveau', definition });
    } else {
      const p = await api(`/pipelines/${uid}`);
      plFenPoser({ mode: 'pipeline', uid: p.uid, version: p.version, nom: p.name, builtin: !!p.builtin, shared: !!p.shared, definition: p.definition, validation: p.validation, budget: p.budget_jira || 0, automatique: !!p.automatique });
    }
  } catch (e) { toast(explainError(e.message), true); return; }
  fen.hidden = false;
  if (PL_FEN.mode === 'nouveau') $('#plEditeurNom').focus();
}
/* « Modifier la suite » d'un lancement : le même dessin, ce qui est déjà parti verrouillé. */
async function plOuvrirSuite(run) {
  const fen = $('#plEditeurModal');
  if (PL_FEN.mode && (!fen.hidden || fen.dataset.reduite) && plFenModifie()
    && !await confirmDialog({ title: tr('plui.editeur.quitter-titre'), text: tr('plui.editeur.remplacer'), confirmLabel: tr('plui.editeur.quitter-ok') })) return;
  await plCatalogue();
  const verrouilles = Object.entries(run.noeuds || {}).filter(([, n]) => n.tour > 0).map(([cle]) => cle);
  plFenPoser({ mode: 'suite', run, nom: run.pipeline_name, definition: run.definition, verrouilles });
  plFenAlerte(`<span class="pl-tag pl-ambre">${esc(tr('plui.suite.puce'))}</span> <span>${esc(tr('plui.suite.aide', { n: verrouilles.length, count: verrouilles.length }))}</span>`);
  fen.hidden = false;
}

/* ---------- Fermer ---------- */

async function plFermerEditeur() {
  const fen = $('#plEditeurModal');
  if (plFenModifie() && !await confirmDialog({ title: tr('plui.editeur.quitter-titre'), text: tr('plui.editeur.quitter-texte'), confirmLabel: tr('plui.editeur.quitter-ok') })) {
    fen.hidden = false;   // une fenêtre réduite qu'on voulait jeter : on la remontre plutôt que de la perdre
    return;
  }
  if (PL_FEN.editeur) { try { PL_FEN.editeur.detruire(); } catch { /* déjà défait */ } }
  Object.assign(PL_FEN, { mode: null, editeur: null, definition: null, uid: null, run: null });
  $('#plEditeurCorps').innerHTML = '';
  fen.hidden = true;
  delete fen.dataset.saisi;
  if (plIci() && !plSurLancement()) plCharger({ force: true });
}
PL_ACTIONS['ed-fermer'] = () => plFermerEditeur();
fermerAuFond('#plEditeurModal', plFermerEditeur);
onEl($('#plEditeurNom'), 'input', () => plFenEtat());

/* ---------- Enregistrer ---------- */

function plFenApresEnregistrement(p) {
  Object.assign(PL_FEN, { mode: 'pipeline', uid: p.uid, version: p.version, nom: p.name, builtin: !!p.builtin, shared: !!p.shared, budget: p.budget_jira || 0, definition: p.definition, automatique: !!p.automatique, apercu: null });
  if (PL_FEN.editeur) PL_FEN.editeur.marquerEnregistre();
  delete $('#plEditeurModal').dataset.saisi;
  plFenAlerte('');
  plFenBarre();
  plFenEtat(p.validation);
  const nErr = ((p.validation || {}).erreurs || []).length;
  toast(nErr ? tr('plui.toast.enregistre-brouillon', { n: nErr, count: nErr })
    : (p.budget_jira ? tr('plui.toast.enregistre-budget', { n: p.budget_jira, count: p.budget_jira }) : tr('plui.toast.enregistre')));
  if (plIci() && !plSurLancement()) plCharger({ force: true });
}
async function plFenCreer(nom) {
  const p = await api('/pipelines', { method: 'POST', body: { name: nom, definition: plFenDefinition() } });
  plFenApresEnregistrement(p);
  return p;
}
PL_ACTIONS['ed-enregistrer'] = async (b) => {
  if (PL_FEN.mode === 'suite') return plFenEnregistrerSuite(b, false);
  const champ = $('#plEditeurNom');
  const nom = champ.value.trim();
  if (!nom) { signalerChamp(champ, tr('plui.editeur.nom-requis')); return null; }
  try {
    if (PL_FEN.mode === 'nouveau') return await busy(b, () => plFenCreer(nom));
    const p = await busy(b, () => api(`/pipelines/${PL_FEN.uid}`, { method: 'PUT', body: { name: nom, definition: plFenDefinition(), version: PL_FEN.version } }));
    plFenApresEnregistrement(p);
  } catch (e) {
    if (e.code !== 'MODIFIE_AILLEURS') { toast(explainError(e.message), true); return null; }
    // Enregistré entre-temps dans un autre onglet : on ne choisit pas à la place de l'utilisateur.
    plFenAlerte(`<span class="pl-tag pl-rouge">${esc(tr('plui.editeur.ailleurs'))}</span> <span>${esc(e.message)}</span>
      <span class="spacer"></span>
      <button type="button" class="btn btn-sm" data-action="pl-ed-recharger">${esc(tr('plui.editeur.recharger'))}</button>
      <button type="button" class="btn btn-sm btn-primary" data-action="pl-ed-copie">${esc(tr('plui.editeur.enregistrer-copie'))}</button>`);
  }
  return null;
};
PL_ACTIONS['ed-recharger'] = async () => {
  const p = await api(`/pipelines/${PL_FEN.uid}`);
  plFenPoser({ mode: 'pipeline', uid: p.uid, version: p.version, nom: p.name, builtin: !!p.builtin, shared: !!p.shared, definition: p.definition, validation: p.validation, budget: p.budget_jira || 0, automatique: !!p.automatique });
  delete $('#plEditeurModal').dataset.saisi;
};
PL_ACTIONS['ed-copie'] = (b) => busy(b, () => plFenCreer(tr('pl.copie', { nom: $('#plEditeurNom').value.trim() || PL_FEN.nom }))).then((p) => { $('#plEditeurNom').value = p.name; plFenEtat(); });

/* « Modifier la suite » : la définition figée du lancement est réécrite — jamais un nœud déjà parti. */
async function plFenEnregistrerSuite(b, reprendre) {
  const run = PL_FEN.run;
  try {
    await busy(b, () => api(`/pipeline-runs/${run.id}/definition`, { method: 'PUT', body: { definition: plFenDefinition() } }));
    if (reprendre) {
      // Arrêté : on le reprend ; arrêté sur un « à toi » : on le fait seulement avancer, la réponse reste à donner.
      try { await api(`/pipeline-runs/${run.id}/${run.stopped_at ? 'resume' : 'advance'}`, { method: 'POST', body: {} }); } catch (e) { toast(explainError(e.message), true); }
    }
  } catch (e) {
    if (e.code === 'DEJA_PARTI') { plFenAlerte(`<span class="pl-tag pl-rouge">${esc(tr('plui.suite.refus'))}</span> <span>${esc(e.message)}${(e.data && e.data.noeuds || []).length ? ` (${esc(e.data.noeuds.join(', '))})` : ''}</span>`); return; }
    toast(explainError(e.message), true);
    return;
  }
  if (PL_FEN.editeur) PL_FEN.editeur.marquerEnregistre();
  toast(tr(reprendre ? 'plui.toast.suite-reprise' : 'plui.toast.suite'));
  await plFermerEditeur();
  await plApresGeste();
}
PL_ACTIONS['ed-reprendre'] = (b) => plFenEnregistrerSuite(b, true);

/* ---------- Dupliquer, exporter ---------- */

/* La copie part du dessin À L'ÉCRAN : dupliquer un pipeline qu'on vient de retoucher sans l'enregistrer copie la
   retouche, pas la version d'avant. Un modèle livré passe par le serveur, qui le nomme. */
PL_ACTIONS['ed-dupliquer'] = async (b) => {
  let p;
  if (PL_FEN.mode === 'modele') p = await busy(b, () => api('/pipelines', { method: 'POST', body: { modele: PL_FEN.modele } }));
  else if (PL_FEN.mode === 'pipeline' && !plFenModifie()) p = await busy(b, () => api(`/pipelines/${PL_FEN.uid}/duplicate`, { method: 'POST', body: {} }));
  else p = await busy(b, () => api('/pipelines', { method: 'POST', body: { name: tr('pl.copie', { nom: $('#plEditeurNom').value.trim() || tr('pl.sans-nom') }), definition: plFenDefinition() } }));
  toast(tr('plui.toast.duplique', { nom: p.name }));
  plFenPoser({ mode: 'pipeline', uid: p.uid, version: p.version, nom: p.name, definition: p.definition, validation: p.validation, budget: p.budget_jira || 0, automatique: !!p.automatique });
  delete $('#plEditeurModal').dataset.saisi;
  if (plIci() && !plSurLancement()) plCharger({ force: true });
};
PL_ACTIONS['ed-exporter'] = async () => {
  if (plFenModifie() && !await confirmDialog({ title: tr('plui.act.exporter'), text: tr('plui.editeur.exporter-enregistre'), confirmLabel: tr('plui.act.exporter'), danger: false })) return;
  plTelecharger(PL_FEN.uid);
};

/* ---------- Historique des versions ---------- */

PL_ACTIONS['ed-historique'] = async () => {
  if (PL_FEN.tiroir === 'historique') { plFenTiroir(''); return; }
  const d = await api(`/pipelines/${PL_FEN.uid}/versions`);
  const lignes = (d.versions || []).map((v) => `<li class="pl-version${PL_FEN.apercu === v.n ? ' pl-version-vue' : ''}" data-n="${v.n}">
    <span><b>${esc(tr('plui.versions.n', { n: v.n }))}</b> <span class="muted">${esc(fmtDateHour(v.saved_at))}</span></span>
    <span class="pl-actions"><button type="button" class="btn btn-sm" data-action="pl-ed-version-voir" data-n="${v.n}">${esc(tr('plui.act.voir'))}</button>
    <button type="button" class="btn btn-sm" data-action="pl-ed-version-restaurer" data-n="${v.n}">${esc(tr('plui.versions.restaurer'))}</button></span></li>`).join('');
  plFenTiroir(`<h4>${esc(tr('plui.editeur.historique'))}</h4><p class="muted">${esc(tr('plui.versions.aide'))}</p>
    ${lignes ? `<ul class="pl-versions">${lignes}</ul>` : `<p class="muted">${esc(tr('plui.versions.vide'))}</p>`}`, 'historique');
};
/* Voir une version : le canevas la montre, rien n'est écrit. Restaurer l'enregistre comme version courante. */
PL_ACTIONS['ed-version-voir'] = async (b) => {
  const n = Number(b.dataset.n);
  const v = await api(`/pipelines/${PL_FEN.uid}/versions/${n}`);
  if (!PL_FEN.editeur) { toast(tr('plui.editeur.absent'), true); return; }
  PL_FEN.editeur.charger(v.definition);
  PL_FEN.apercu = n;
  $$('#plEditeurTiroir .pl-version').forEach((li) => li.classList.toggle('pl-version-vue', Number(li.dataset.n) === n));
  plFenAlerte(`<span class="pl-tag pl-violet">${esc(tr('plui.versions.n', { n }))}</span> <span>${esc(tr('plui.versions.apercu', { quand: fmtDateHour(v.saved_at) }))}</span>
    <span class="spacer"></span>
    <button type="button" class="btn btn-sm" data-action="pl-ed-recharger">${esc(tr('plui.versions.revenir'))}</button>
    <button type="button" class="btn btn-sm btn-primary" data-action="pl-ed-version-restaurer" data-n="${n}">${esc(tr('plui.versions.restaurer'))}</button>`);
  plFenEtat();
  plFenValider();
};
PL_ACTIONS['ed-version-restaurer'] = async (b) => {
  const n = Number(b.dataset.n);
  const p = await busy(b, () => api(`/pipelines/${PL_FEN.uid}/versions/${n}/restore`, { method: 'POST', body: {} }));
  plFenPoser({ mode: 'pipeline', uid: p.uid, version: p.version, nom: p.name, definition: p.definition, validation: p.validation, budget: p.budget_jira || 0, automatique: !!p.automatique });
  delete $('#plEditeurModal').dataset.saisi;
  toast(tr('plui.versions.restauree', { n }));
  if (plIci() && !plSurLancement()) plCharger({ force: true });
};

/* ---------- Le journal du déclencheur automatique ---------- */

/* Ce que le déclencheur a fait de chaque créneau ou événement : lancé, ignoré, mis en attente, refusé — et pourquoi. */
PL_ACTIONS['ed-journal-decl'] = async (b) => {
  if (PL_FEN.tiroir === 'journal-decl') { plFenTiroir(''); return; }
  const d = await busy(b, () => api(`/pipelines/${PL_FEN.uid}/trigger-log`));
  const lignes = (d.lignes || []).map((l) => `<div class="pl-log-l" data-id="${esc(String(l.id))}"><b>${esc(fmtDateHour(l.at))}</b> ${esc(l.texte)}</div>`).join('');
  plFenTiroir(`<h4>${esc(tr('plui.editeur.journal-decl'))}</h4><p class="muted">${esc(tr('plui.editeur.journal-decl-aide'))}</p>
    ${lignes ? `<div class="pl-journal pl-journal-decl">${lignes}</div>` : `<p class="muted pl-vide">${esc(tr('plui.editeur.journal-decl-vide'))}</p>`}`, 'journal-decl');
};

/* ---------- Simuler ---------- */

/* Ce que chaque nœud FERAIT, sans rien lancer : le dessin à l'écran, déroulé depuis son déclencheur. */
function plSimulationHtml(sim) {
  const etapes = (sim.etapes || []).map((e) => `<li class="pl-etape${e.saute ? ' pl-etape-sautee' : ''}${e.ecrit_dehors ? ' pl-etape-ecrit' : ''}" data-cle="${esc(e.cle)}">
    <b>${esc(e.nom)}</b> <span class="muted">${esc(e.fait || '')}</span>
    ${e.saute ? `<span class="pl-tag">${esc(tr('plui.noeud.saute'))}</span>` : ''}${e.ecrit_dehors ? `<span class="pl-tag pl-ambre">${esc(tr('plui.sim.ecrit'))}</span>` : ''}</li>`).join('');
  const depots = (sim.depots || []).map((d) => `<li><b>${esc(String(d.projet))}</b> <code>${esc(d.base || '—')}</code> → <code>${esc(d.head || '—')}</code></li>`).join('');
  return `${sim.erreur ? `<p class="pl-sim-erreur">${esc(sim.erreur)}</p>` : ''}
    <ol class="pl-etapes">${etapes}</ol>
    ${depots ? `<h5>${esc(tr('pl.form.depots'))}</h5><ul class="pl-sim-depots">${depots}</ul>` : ''}
    ${sim.budget_jira ? `<p class="muted">${esc(tr('plui.editeur.budget', { n: sim.budget_jira, count: sim.budget_jira }))}</p>` : ''}`;
}
PL_ACTIONS['ed-simuler'] = async (b) => {
  if (PL_FEN.tiroir === 'simulation') { plFenTiroir(''); return; }
  const sim = await busy(b, () => api(`/pipelines/${PL_FEN.uid}/simulate`, { method: 'POST', body: { definition: plFenDefinition(), entrees: {} } }));
  plFenTiroir(`<h4>${esc(tr('plui.editeur.simuler'))}</h4><p class="muted">${esc(tr('plui.sim.aide'))}</p>${plSimulationHtml(sim)}`, 'simulation');
};

/* ---------- Partager avec l'équipe ---------- */

/* Tout de suite, sans attendre « Enregistrer » : la case porte sur le pipeline enregistré. Un dessin pas encore
   enregistré ne part pas ; il partira à son enregistrement. */
onEl($('#plEditeurPartage'), 'change', async (e) => {
  const caseP = e.currentTarget;
  if (!PL_FEN.uid) { caseP.checked = false; return; }
  const voulu = caseP.checked;
  caseP.disabled = true;
  try {
    const p = await api(`/pipelines/${PL_FEN.uid}/share`, { method: 'POST', body: { shared: voulu } });
    PL_FEN.shared = !!p.shared;
    toast(tr(PL_FEN.shared ? 'plui.partage.on' : 'plui.partage.off'));
    if (plIci() && !plSurLancement()) plCharger({ force: true });
  } catch (err) {
    caseP.checked = !voulu;
    toast(explainError(err.message), true);
  } finally { caseP.disabled = false; }
});

/* ---------- Plein écran (l'éditeur et « Lancer… ») ----------
   La fenêtre perd sa marge et son plafond de taille. Le choix vaut pour les deux fenêtres et se retient ; Échap
   en sort avant de fermer quoi que ce soit. */
const PL_PLEIN_CLE = 'mergerie_pl_plein_ecran';
function plPleinEcranPoser(plein) {
  for (const boite of $$('#plEditeurModal > .modal-box, #plLancerModal > .modal-box')) boite.classList.toggle('pl-plein-ecran', plein);
  for (const b of $$('[data-action="pl-fen-plein"]')) {
    b.setAttribute('aria-pressed', plein ? 'true' : 'false');
    const lib = tr(plein ? 'plui.fenetre.reduire' : 'plui.fenetre.plein');
    b.title = lib;
    b.setAttribute('aria-label', lib);
    b.innerHTML = `<svg class="ico ico-sm"><use href="#i-${plein ? 'shrink' : 'expand'}"/></svg>`;
  }
  try { localStorage.setItem(PL_PLEIN_CLE, plein ? '1' : '0'); } catch { /* stockage indisponible */ }
  // Le canevas se recadre sur sa nouvelle taille.
  window.dispatchEvent(new Event('resize'));
}
const plPleinEcran = () => !!$('#plEditeurModal > .modal-box.pl-plein-ecran');
PL_ACTIONS['fen-plein'] = () => plPleinEcranPoser(!plPleinEcran());
try { if (localStorage.getItem(PL_PLEIN_CLE) === '1') plPleinEcranPoser(true); } catch { /* stockage indisponible */ }
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !plPleinEcran()) return;
  // Une saisie agrandie (un prompt) ou une confirmation par-dessus : c'est elle qu'Échap ferme.
  if ($('.pl-plein') || !$('#confirmModal').hidden) return;
  if ($('#plEditeurModal').hidden && $('#plLancerModal').hidden) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  plPleinEcranPoser(false);
}, true);
