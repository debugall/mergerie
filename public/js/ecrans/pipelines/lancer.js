'use strict';
/* Pipelines : la fenêtre « Lancer… ». À gauche le formulaire du déclencheur (`definition.formulaire` : ticket,
   dépôts et branches, texte, merge request, tickets) et « Ce lancement va… » — ce que le serveur dit du dessin
   déroulé avec ces entrées, écritures hors de Mergerie comprises. À droite le dessin, AJUSTABLE pour ce lancement
   seulement : chaque ajustement est marqué sur le canevas par le composant, listé dessous avec « Rétablir ». En bas,
   lancer tel quel, ou lancer en enregistrant ces changements dans le pipeline ou dans un nouveau.

   « Relancer avec modifications » rouvre la même fenêtre sur la définition figée et les entrées d'un lancement passé.
   La fenêtre se réduit dans le dock : masquée, pas reconstruite — champs et ajustements y restent. */

const PL_LAN = { uid: null, nom: '', source: null, pipeline: null, editeur: null, definition: null, saisie: {}, sigForm: '', ajustements: [], seqSim: 0, mrs: null };
const PL_BRANCHES = new Map();   // dépôt → { branches, def } : un appel par dépôt, pas un par ouverture de liste

async function plBranchesDe(repoId) {
  if (!repoId) return { branches: [], def: '' };
  if (!PL_BRANCHES.has(repoId)) {
    const r = await api(`/gitlab/branches?repo_id=${repoId}`);
    PL_BRANCHES.set(repoId, { branches: r.branches || [], def: r.default || '' });
  }
  return PL_BRANCHES.get(repoId);
}
const plLanDefinition = () => (PL_LAN.editeur ? PL_LAN.editeur.definition() : PL_LAN.definition);
const plLanFormulaire = () => ((plLanDefinition() || {}).formulaire || []);

/* ---------- Le formulaire du déclencheur ---------- */

function plLigneDepotHtml(d = {}) {
  const depot = repoOptions.find((r) => r.id === Number(d.repo_id));
  return `<div class="pl-ldepot" data-row>
    ${comboHtml('pl-f-depot', { value: d.repo_id || '', label: depot ? depot.project : '', ph: tr('plui.lancer.depot-ph') })}
    ${comboHtml('pl-f-base', { value: d.base || '', label: d.base || '', ph: tr('plui.lancer.base-ph') })}
    ${comboHtml('pl-f-head', { value: d.head || '', label: d.head || '', ph: tr('plui.lancer.head-ph') })}
    <button type="button" class="btn btn-sm btn-ghost btn-icon" data-action="pl-lan-depot-retirer" title="${esc(tr('plui.lancer.depot-retirer'))}" aria-label="${esc(tr('plui.lancer.depot-retirer'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button>
  </div>`;
}
function plChampHtml(c) {
  const v = PL_LAN.saisie[c.cle];
  const libelle = `<label class="pl-lchamp-nom">${esc(c.libelle || tr(`pl.typeform.${c.type}`))}${c.obligatoire ? ` <span class="pl-lrequis" title="${esc(tr('plui.lancer.obligatoire'))}">*</span>` : ` <span class="muted">${esc(tr('plui.lancer.facultatif'))}</span>`}</label>`;
  let corps = '';
  if (c.type === 'ticket') {
    const t = v || {};
    corps = `<div class="pl-ticket"><input type="text" class="pl-f-ticket" autocomplete="off" spellcheck="false" value="${esc(t.key || '')}" aria-label="${esc(c.libelle || tr(`pl.typeform.${c.type}`))}" placeholder="PROJ-1408" />
      <button type="button" class="btn btn-sm" data-action="pl-lan-ticket">${esc(tr('plui.lancer.recuperer'))}</button></div>
      <p class="pl-ticket-resume muted" data-resume>${esc(t.summary || '')}</p>`;
  } else if (c.type === 'tickets') {
    corps = `<textarea class="pl-f-tickets" rows="2" spellcheck="false" placeholder="PROJ-1408, PROJ-1410">${esc(v || '')}</textarea>`;
  } else if (c.type === 'perimetre') {
    const lignes = (Array.isArray(v) && v.length ? v : [{}]).map(plLigneDepotHtml).join('');
    corps = `<div class="pl-ldepots"><div class="pl-ldepot pl-ldepot-tete muted"><span>${esc(tr('plui.lancer.col-depot'))}</span><span>${esc(tr('plui.lancer.col-base'))}</span><span>${esc(tr('plui.lancer.col-head'))}</span><span></span></div>
      <div data-lignes>${lignes}</div>
      <button type="button" class="btn btn-sm btn-ghost" data-action="pl-lan-depot-ajouter"><svg class="ico ico-sm"><use href="#i-plus"/></svg>${esc(tr('plui.lancer.depot-ajouter'))}</button></div>`;
  } else if (c.type === 'mr') {
    const m = v || {};
    corps = comboHtml('pl-f-mr', { value: m.id || '', label: m.label || '', ph: tr('plui.lancer.mr-ph') });
  } else {
    corps = `<textarea class="pl-f-texte" rows="3">${esc(v || '')}</textarea>`;
  }
  return `<div class="pl-lchamp" data-champ="${esc(c.cle)}" data-type="${esc(c.type)}">${libelle}${corps}</div>`;
}
/* Les combos à recherche : dépôts, branches de départ et de travail, merge requests. La branche de travail peut
   ne pas exister encore — ce qu'on tape est proposé en tête, comme « nouvelle branche ». */
function plLanCabler(racine) {
  wireCombo(racine, 'pl-f-depot', () => repoOptions.map((r) => ({ value: r.id, label: r.project, hint: forgeLabel(r.forge) })));
  const branches = (nouvelle) => async (row) => {
    const repoId = Number((row.querySelector('.pl-f-depot') || {}).value) || 0;
    if (!repoId) return [];
    // La forge ne répond pas (hors ligne, dépôt local) : la branche se tape quand même.
    let liste = []; let def = '';
    try { ({ branches: liste, def } = await plBranchesDe(repoId)); } catch (e) { if (!nouvelle) throw e; }
    const opts = liste.map((b) => ({ value: b, label: b, hint: b === def ? tr('plui.lancer.branche-defaut') : '' }));
    const tape = nouvelle ? (row.querySelector('[data-combo="pl-f-head"]').value || '').trim() : '';
    if (tape && !liste.includes(tape)) opts.unshift({ value: tape, label: tape, hint: tr('plui.lancer.branche-nouvelle') });
    return opts;
  };
  wireCombo(racine, 'pl-f-base', branches(false));
  wireCombo(racine, 'pl-f-head', branches(true));
  wireCombo(racine, 'pl-f-mr', async () => {
    if (!PL_LAN.mrs) PL_LAN.mrs = await api('/mrs');
    return PL_LAN.mrs.map((m) => ({ value: m.id, label: `!${m.iid} ${m.title || ''}`.trim(), hint: m.project }));
  });
}
/* Ce qui est saisi, lu sur l'écran — gardé tel quel pour reconstruire le formulaire si le dessin change le sien. */
function plLanCapturer() {
  for (const el of $$('#plLancerForm [data-champ]')) {
    const cle = el.dataset.champ;
    const type = el.dataset.type;
    if (type === 'ticket') {
      const key = el.querySelector('.pl-f-ticket').value.trim().toUpperCase();
      const avant = PL_LAN.saisie[cle] || {};
      PL_LAN.saisie[cle] = key ? (avant.key === key ? avant : { key }) : null;
    } else if (type === 'tickets') PL_LAN.saisie[cle] = el.querySelector('.pl-f-tickets').value;
    else if (type === 'perimetre') {
      PL_LAN.saisie[cle] = $$('[data-row]', el).map((row) => ({
        repo_id: Number(row.querySelector('.pl-f-depot').value) || null,
        base: row.querySelector('.pl-f-base').value.trim(), head: row.querySelector('.pl-f-head').value.trim(),
      }));
    } else if (type === 'mr') {
      const h = el.querySelector('.pl-f-mr');
      PL_LAN.saisie[cle] = h.value ? { id: Number(h.value), label: h.dataset.label || '' } : null;
    } else PL_LAN.saisie[cle] = el.querySelector('.pl-f-texte').value;
  }
}
/* …et ce qui part au serveur : `entrees`, champ par champ. Un champ vide n'est pas envoyé. */
function plLanEntrees() {
  plLanCapturer();
  const out = {};
  for (const c of plLanFormulaire()) {
    const v = PL_LAN.saisie[c.cle];
    if (c.type === 'ticket') { if (v && v.key) out[c.cle] = v; }
    else if (c.type === 'tickets') { const cles = String(v || '').split(/[\s,;]+/).filter(Boolean); if (cles.length) out[c.cle] = cles; }
    else if (c.type === 'perimetre') { const lignes = (v || []).filter((x) => x.repo_id).map((x) => ({ repo_id: x.repo_id, ...(x.base ? { base: x.base } : {}), ...(x.head ? { head: x.head } : {}) })); if (lignes.length) out[c.cle] = lignes; }
    else if (c.type === 'mr') { if (v && v.id) out[c.cle] = v.id; }
    else if (String(v || '').trim()) out[c.cle] = String(v);
  }
  return out;
}
function plLanRendreForm() {
  const champs = plLanFormulaire();
  PL_LAN.sigForm = JSON.stringify(champs);
  const el = $('#plLancerForm');
  el.innerHTML = champs.length ? champs.map(plChampHtml).join('') : `<p class="muted">${esc(tr('plui.lancer.sans-formulaire'))}</p>`;
  plLanCabler(el);
}
/* Désigner un champ : le premier contrôle du champ porte le message. Rend faux s'il en manque un. */
function plLanSignaler(cle, message) {
  const el = $$('#plLancerForm [data-champ]').find((x) => x.dataset.champ === cle);
  const cible = el && el.querySelector('input:not([type="hidden"]), textarea');
  if (!cible) return;
  el.classList.add('pl-lchamp-refuse');
  signalerChamp(cible, message);
}
function plLanVerifier(entrees) {
  $$('#plLancerForm .pl-lchamp-refuse').forEach((x) => x.classList.remove('pl-lchamp-refuse'));
  const manquants = plLanFormulaire().filter((c) => c.obligatoire && entrees[c.cle] === undefined);
  manquants.slice().reverse().forEach((c) => plLanSignaler(c.cle, tr('plui.lancer.champ-requis', { champ: c.libelle || tr(`pl.typeform.${c.type}`) })));
  $('#plLancerRefus').textContent = manquants.length ? tr('plui.lancer.refus-champs', { champs: manquants.map((c) => c.libelle || tr(`pl.typeform.${c.type}`)).join(', ') }) : '';
  return !manquants.length;
}

PL_ACTIONS['lan-ticket'] = async (b) => {
  const champ = b.closest('[data-champ]');
  const saisi = champ.querySelector('.pl-f-ticket');
  const key = saisi.value.trim().toUpperCase();
  if (!key) { signalerChamp(saisi, tr('plui.lancer.ticket-requis')); return; }
  try {
    const t = await busy(b, () => api('/jira/fetch', { method: 'POST', body: { key } }));
    PL_LAN.saisie[champ.dataset.champ] = { key: t.key || key, summary: t.summary || '', context: t.context || '' };
    saisi.value = t.key || key;
    champ.querySelector('[data-resume]').textContent = t.summary || '';
    plLanSimuler();
  } catch (e) { signalerChamp(saisi, explainError(e.message)); }
};
PL_ACTIONS['lan-depot-ajouter'] = (b) => {
  const lignes = b.closest('.pl-ldepots').querySelector('[data-lignes]');
  lignes.insertAdjacentHTML('beforeend', plLigneDepotHtml());
  plLanCabler(lignes);
  const champ = lignes.lastElementChild.querySelector('[data-combo="pl-f-depot"]');
  if (champ) champ.focus();
};
PL_ACTIONS['lan-depot-retirer'] = (b) => {
  const lignes = b.closest('[data-lignes]');
  b.closest('[data-row]').remove();
  if (!lignes.querySelector('[data-row]')) { lignes.insertAdjacentHTML('beforeend', plLigneDepotHtml()); plLanCabler(lignes); }
  plLanSimuler();
};
/* Changer de dépôt remet ses deux branches à zéro : celles de l'ancien n'existent pas dans le nouveau. */
onEl($('#plLancerForm'), 'change', (e) => {
  if (e.target.classList && e.target.classList.contains('pl-f-depot')) {
    const row = e.target.closest('[data-row]');
    for (const cls of ['pl-f-base', 'pl-f-head']) {
      const h = row.querySelector(`.${cls}`); h.value = ''; h.dataset.label = '';
      const vu = row.querySelector(`[data-combo="${cls}"]`); vu.value = ''; vu.title = '';
    }
  }
  plLanSimuler();
});
onEl($('#plLancerForm'), 'input', (e) => {
  const champ = e.target.closest('.pl-lchamp-refuse');
  if (champ) champ.classList.remove('pl-lchamp-refuse');
  if (!e.target.classList.contains('cb-search')) plLanSimuler();
});

/* ---------- « Ce lancement va… » ---------- */

function plLanVaHtml(sim) {
  const faits = [...new Set((sim.etapes || []).filter((e) => !e.saute && !String(e.type).startsWith('declencheur.')).map((e) => e.fait).filter(Boolean))];
  const sautes = (sim.etapes || []).filter((e) => e.saute).map((e) => e.nom);
  const ecrit = (sim.etapes || []).filter((e) => e.ecrit_dehors && !e.saute);
  const depots = (sim.depots || []).map((d) => `<li><b>${esc(String(d.projet))}</b> <code>${esc(d.base || '—')}</code> → <code>${esc(d.head || '—')}</code></li>`).join('');
  return `<h4>${esc(tr('plui.lancer.va'))}</h4>
    ${sim.erreur ? `<p class="pl-sim-erreur">${esc(sim.erreur)}</p>` : ''}
    <p class="pl-va-phrase">${faits.length ? faits.map((x) => esc(x)).join(' · ') : esc(tr('plui.lancer.va-rien'))}</p>
    ${ecrit.length ? `<p class="pl-va-ecrit" data-ecritures="${ecrit.length}">${esc(tr('plui.lancer.va-ecrit', { noeuds: ecrit.map((e) => e.nom).join(', ') }))}</p>` : `<p class="muted">${esc(tr('plui.lancer.va-sans-ecriture'))}</p>`}
    ${sautes.length ? `<p class="muted">${esc(tr('plui.lancer.va-sautes', { noeuds: sautes.join(', ') }))}</p>` : ''}
    ${depots ? `<ul class="pl-sim-depots">${depots}</ul>` : ''}
    ${sim.budget_jira ? `<p class="muted">${esc(tr('plui.editeur.budget', { n: sim.budget_jira, count: sim.budget_jira }))}</p>` : ''}`;
}
const plLanSimuler = debounce(async () => {
  const fen = $('#plLancerModal');
  if (!PL_LAN.uid || !PL_LAN.pipeline || (fen.hidden && !fen.dataset.reduite)) return;
  const seq = ++PL_LAN.seqSim;
  try {
    const sim = await api(`/pipelines/${PL_LAN.uid}/simulate`, { method: 'POST', body: { definition: plLanDefinition(), entrees: plLanEntrees() } });
    if (seq === PL_LAN.seqSim) $('#plLancerVa').innerHTML = plLanVaHtml(sim);
  } catch (e) { if (seq === PL_LAN.seqSim) $('#plLancerVa').innerHTML = `<h4>${esc(tr('plui.lancer.va'))}</h4><p class="pl-sim-erreur">${esc(explainError(e.message))}</p>`; }
}, 350);

/* ---------- Les ajustements ---------- */

function plLanAjustements() {
  PL_LAN.ajustements = PL_LAN.editeur ? (PL_LAN.editeur.ajustements() || []) : [];
  const n = PL_LAN.ajustements.length;
  const compte = $('#plLancerCompte');
  compte.hidden = !n;
  compte.textContent = n ? tr('plui.lancer.ajustements-n', { n, count: n }) : '';
  const el = $('#plLancerAjustements');
  el.hidden = !n;
  el.innerHTML = n ? `<h4>${esc(tr('plui.lancer.ajustements'))}</h4>${PL_LAN.ajustements.map((a, i) => `<div class="pl-ajustement" data-genre="${esc(a.genre)}"${a.cle ? ` data-cle="${esc(a.cle)}"` : ''}${a.id ? ` data-id="${esc(a.id)}"` : ''}>
    <span class="pl-tag pl-ambre">${esc(tr(`plui.lancer.genre.${['noeud', 'fleche', 'ajout', 'retrait'].includes(a.genre) ? a.genre : 'noeud'}`))}</span>
    <span class="pl-ajust-quoi">${esc(a.libelle || a.cle || a.id || '')}</span>
    <button type="button" class="pl-lien" data-action="pl-lan-retablir" data-i="${i}">${esc(tr('plui.lancer.retablir'))}</button></div>`).join('')}` : '';
  // Enregistrer « dans le pipeline » ou « comme nouveau » n'a de sens qu'avec quelque chose à enregistrer.
  $$('#plLancerModal [data-action="pl-lan-go"]').forEach((b) => {
    if (b.dataset.enregistrer === 'non') return;
    b.hidden = !!PL_LAN.source || !PL_LAN.editeur;
    b.disabled = !n;
    b.title = n ? '' : tr('plui.lancer.sans-ajustement');
  });
}
PL_ACTIONS['lan-retablir'] = (b) => {
  const a = PL_LAN.ajustements[Number(b.dataset.i)];
  if (a && PL_LAN.editeur) PL_LAN.editeur.retablir(a);
  plLanApresChange();
};
/* Le dessin a bougé : les ajustements, le formulaire si le déclencheur en a changé les champs, le résumé. */
function plLanApresChange() {
  if (JSON.stringify(plLanFormulaire()) !== PL_LAN.sigForm) { plLanCapturer(); plLanRendreForm(); }
  plLanAjustements();
  plLanSimuler();
}

/* ---------- Ouvrir, fermer ---------- */

/* Les entrées d'un lancement passé → la saisie du formulaire. */
function plLanSaisieDepuis(definition, entrees) {
  const out = {};
  for (const c of (definition.formulaire || [])) {
    const v = (entrees || {})[c.cle];
    if (v == null) continue;
    if (c.type === 'ticket') out[c.cle] = v;
    else if (c.type === 'tickets') out[c.cle] = (Array.isArray(v) ? v : [v]).map((x) => (x && x.key) || x).join(', ');
    else if (c.type === 'perimetre') out[c.cle] = (Array.isArray(v) ? v : []).map((x) => ({ repo_id: x.repo_id, base: x.base || '', head: x.head || '' }));
    else if (c.type === 'mr') { const m = (Array.isArray(v) ? v : [v])[0] || {}; if (m.mr_id) out[c.cle] = { id: m.mr_id, label: `!${m.mr_iid || m.mr_id}` }; }
    else out[c.cle] = String(v);
  }
  return out;
}
/* `source` : l'id d'un lancement passé — « Relancer avec modifications ». */
async function plOuvrirLancer(uid, { source = null } = {}) {
  const fen = $('#plLancerModal');
  if (PL_LAN.envoi) return;   // un lancement part de cette fenêtre : masquée seulement, on ne la rebâtit pas dessous
  // La même fenêtre, réduite ou restée ouverte : on la reprend où elle en était.
  if (PL_LAN.uid === uid && PL_LAN.source === source && (fen.dataset.reduite || !fen.hidden) && PL_LAN.pipeline !== null) { fen.hidden = false; return; }
  try {
    await Promise.all([plCatalogue(), loadRepoOptions()]);
    let run = null;
    if (source) run = await api(`/pipeline-runs/${source}`);
    let p = null;
    try { p = await api(`/pipelines/${uid}`); } catch (e) { if (!run) throw e; }   // pipeline supprimé : le lancement garde son dessin
    if (!run && p.draft) { toast(tr('plui.pl.brouillon-titre'), true); return; }
    if (PL_LAN.editeur) { try { PL_LAN.editeur.detruire(); } catch { /* déjà défait */ } }
    const definition = run ? run.definition : p.definition;
    Object.assign(PL_LAN, { mrs: null, uid, source, pipeline: p || false, nom: p ? p.name : run.pipeline_name, definition, editeur: null, ajustements: [], saisie: run ? plLanSaisieDepuis(definition, run.entrees) : {} });
    $('#plLancerTitre').textContent = run ? tr('plui.lancer.titre-relance', { nom: PL_LAN.nom, id: run.id }) : tr('plui.lancer.titre', { nom: PL_LAN.nom });
    $('#plLancerRefus').textContent = '';
    $('#plLancerVa').innerHTML = '';
    delete fen.dataset.saisi;
    fen.hidden = false;   // le composant mesure sa racine : elle doit être à l'écran quand il se monte
    PL_LAN.editeur = plMonterEditeur($('#plLancerCanevas'), {
      definition, catalogue: PL.catalogue, mode: 'ajustement', reference: p ? p.definition : definition,
      surChange: () => plLanApresChange(), surSelection: () => {},
    });
    plLanRendreForm();
    plLanAjustements();
    plLanSimuler();
    const premier = $('#plLancerForm input:not([type="hidden"]), #plLancerForm textarea');
    if (premier) premier.focus();
  } catch (e) { toast(explainError(e.message), true); }
}
function plFermerLancer() {
  const fen = $('#plLancerModal');
  if (PL_LAN.editeur) { try { PL_LAN.editeur.detruire(); } catch { /* déjà défait */ } }
  Object.assign(PL_LAN, { uid: null, source: null, pipeline: null, editeur: null, definition: null, saisie: {}, ajustements: [] });
  $('#plLancerCanevas').innerHTML = '';
  $('#plLancerForm').innerHTML = '';
  fen.hidden = true;
  delete fen.dataset.saisi;
}
PL_ACTIONS['lan-fermer'] = () => plFermerLancer();
fermerAuFond('#plLancerModal', plFermerLancer);

/* ---------- Lancer ---------- */

PL_ACTIONS['lan-go'] = async (b) => {
  const entrees = plLanEntrees();
  if (!plLanVerifier(entrees)) return;
  const enregistrer = b.dataset.enregistrer || 'non';
  const ajuste = PL_LAN.ajustements.length > 0;
  const refus = $('#plLancerRefus');
  /* LA FENÊTRE S'EFFACE AU CLIC, et la ligne « démarrage… » prend place dans « En cours » : on ne regarde pas un
     bouton tourner. Masquée, pas défaite — refusé, elle revient telle quelle, avec ce que le serveur en dit. */
  const fen = $('#plLancerModal');
  if (PL_LAN.envoi) return;
  PL_LAN.envoi = true;
  fen.hidden = true;
  const partant = plPartir(PL_LAN.nom);
  try {
    let run;
    try {
      if (PL_LAN.source) {
        run = await api(`/pipeline-runs/${PL_LAN.source}/rerun`, { method: 'POST', body: { definition: plLanDefinition(), entrees } });
      } else {
        run = await api(`/pipelines/${PL_LAN.uid}/runs`, { method: 'POST', body: { entrees, ...(ajuste ? { definition: plLanDefinition() } : {}), enregistrer: ajuste ? enregistrer : 'non' } });
      }
    } catch (e) { fen.hidden = false; throw e; } finally { PL_LAN.envoi = false; partant(); }
    toast(tr(enregistrer === 'pipeline' ? 'plui.toast.lance-enregistre' : (enregistrer === 'nouveau' ? 'plui.toast.lance-nouveau' : 'plui.toast.lance'), { id: run.id, nom: PL_LAN.nom }));
    plFermerLancer();
    await plOuvrirLancement(run.id, { vue: run });
    refreshStatus();
  } catch (e) {
    const d = e.data || {};
    refus.textContent = explainError(e.message);
    // Le serveur désigne les champs qui manquent, ou les erreurs d'un dessin devenu brouillon.
    (d.champs || []).slice().reverse().forEach((cle) => plLanSignaler(cle, e.message));
    if ((d.erreurs || []).length) refus.textContent = `${e.message} ${d.erreurs.map((m) => m.message).filter(Boolean).slice(0, 3).join(' · ')}`;
    if (e.code === 'DEJA_EN_COURS' && d.run_id
      && await confirmDialog({ title: tr('plui.lancer.deja-titre'), text: e.message, confirmLabel: tr('plui.act.ouvrir-lancement'), danger: false })) {
      plFermerLancer();
      await plOuvrirLancement(d.run_id);
    }
  }
};
