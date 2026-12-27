'use strict';
/* Pipelines : les gestes. Un bouton `data-action="pl-…"`, où qu'il soit (la liste, l'écran d'un lancement, le
   Cockpit, la carte d'une session), mène à `PL_ACTIONS` : un seul chemin pour répondre à un « à toi », arrêter,
   reprendre, dupliquer, exporter, supprimer — donc un seul comportement. Ce fichier porte aussi l'historique
   (« Tout voir »), et ce que le reste de l'application demande aux pipelines : la ligne du Cockpit, le badge d'une
   session, la palette de commandes, les notifications. */
// @expose plBadgeSession, plBoutonTicket, plCockpitAToi, plCockpitHtml, plNotifier, plPaletteActions

document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-action^="pl-"]');
  if (!b || b.disabled) return;
  const geste = PL_ACTIONS[b.dataset.action.slice(3)];
  if (geste) Promise.resolve(geste(b, e)).catch((err) => toast(explainError(err.message), true));
});

/* Après un geste : chaque écran qui montrait le lancement se relit, et les badges avec. */
async function plApresGeste(run) {
  if (plSurLancement()) await plRafraichirLancement(run && run.passages ? run : null);
  if (plIci()) await plCharger({ force: true }); else await plChargerOuverts();
  if ($('#tab-task.active.vue-cockpit')) loadCockpit();
  if (!$('#plHistoModal').hidden) plHistoCharger(false);
  refreshStatus();
}
/* Un appel qui agit sur un lancement : le bouton occupé, le refus dit, l'écran relu dans les deux cas — un 409
   (« déjà terminé », « rien à arrêter ») veut justement dire que l'écran était en retard. */
async function plAgir(b, appel, dit) {
  let run = null;
  const anticipe = plAnticiper(b);
  try { run = await busy(b, appel); if (dit) toast(dit); } catch (e) { toast(explainError(e.message), true); }
  anticipe.lever();
  if (run) anticipe.confirmer(); else anticipe.defaire();
  await plApresGeste(run);
  if (!run) anticipe.rendre();
  return run;
}
/* L'EFFET ATTENDU, AU CLIC. Répondre à un « à toi » fait partir sa carte, arrêter fait quitter « En cours » — tout de
   suite, où que soit le bouton (liste, écran du lancement, Cockpit) ; la réponse du serveur confirme. Refusé, l'écran
   est relu tel qu'il est vraiment, et ce qu'on avait écrit dans la carte y revient. */
const PL_REPONSES = new Set(['continuer', 'refuser', 'repondre', 'accorder', 'confirmer', 'passer', 'rejouer']);
function plAnticiper(b) {
  const action = (b.dataset.action || '').slice(3);
  const runId = Number(b.dataset.run);
  const carte = b.closest('.pl-atoi');
  let lever;
  let saisies = [];
  if (action === 'arreter' && runId) {
    PL.arretes.add(runId);
    lever = () => PL.arretes.delete(runId);
    // Sur l'écran du lancement : l'en-tête dit « arrêté » sans attendre.
    if (plSurLancement() && PL_RUN.vue && PL_RUN.vue.id === runId) plRunMaj('tete', plRunTeteHtml({ ...PL_RUN.vue, etat: 'arrete', stopped_at: new Date().toISOString() }));
  } else if (carte && PL_REPONSES.has(action) && runId) {
    const cle = plCleAToi(runId, { cle: b.dataset.cle, fleche: b.dataset.fleche });
    saisies = $$('textarea', carte).map((t) => t.value);
    PL.partis.add(cle);
    carte.hidden = true;
    lever = () => PL.partis.delete(cle);
  } else return { lever() {}, defaire() {}, confirmer() {}, rendre() {} };
  plMajBadges();
  if (plIci() && !plSurLancement()) plRendreListe();
  return {
    lever,
    // Réussi : la carte, si elle est encore là, ne retient plus sa saisie — elle peut être réécrite.
    confirmer() { if (carte) $$('textarea', carte).forEach((t) => { t.value = ''; }); },
    // Refusé : les zones qui se gardaient d'être réécrites le sont, pour montrer l'état vrai.
    defaire() { if (carte) carte.hidden = false; PL_RUN.sig = {}; plMajBadges(); },
    rendre() {
      if (!carte || !saisies.some(Boolean)) return;
      const sel = `.pl-atoi[data-run="${runId}"]${carte.dataset.cle ? `[data-cle="${CSS.escape(carte.dataset.cle)}"]` : ''}`;
      const revenue = $$(sel).find((c) => c.offsetParent !== null) || (carte.isConnected ? carte : null);
      if (revenue) $$('textarea', revenue).forEach((t, i) => { if (saisies[i]) t.value = saisies[i]; });
    },
  };
}
const plPoster = (chemin, body) => api(chemin, { method: 'POST', body: body || {} });
const plNoeud = (b) => `/pipeline-runs/${b.dataset.run}/nodes/${encodeURIComponent(b.dataset.cle)}`;
const plFleche = (b) => `/pipeline-runs/${b.dataset.run}/arrows/${encodeURIComponent(b.dataset.fleche)}`;

/* ---------- Répondre à un « à toi » ---------- */

PL_ACTIONS.continuer = (b) => plAgir(b, () => plPoster(`${plNoeud(b)}/answer`, { reponse: 'continuer' }), tr('plui.toast.repondu'));
PL_ACTIONS.refuser = (b) => {
  // « Couvert selon l'IA » : rejeter demande une raison, qui part dans la consigne de la reprise.
  const zone = b.closest('.pl-atoi') && b.closest('.pl-atoi').querySelector('textarea[data-couvert-raison]');
  if (zone && !zone.value.trim()) { signalerChamp(zone, tr('plui.couvert.rejet-requis')); return null; }
  return plAgir(b, () => plPoster(`${plNoeud(b)}/answer`, { reponse: 'refuser', ...(zone ? { commentaire: zone.value.trim() } : {}) }), tr('plui.toast.repondu'));
};
document.addEventListener('input', (e) => {
  const zone = e.target.closest && e.target.closest('.pl-atoi textarea[data-couvert-raison]');
  const btn = zone && zone.closest('.pl-atoi').querySelector('[data-couvert-rejeter]');
  if (btn) btn.disabled = !zone.value.trim();
});
PL_ACTIONS.rejouer = (b) => plAgir(b, () => plPoster(`${plNoeud(b)}/replay`), tr('plui.toast.rejoue'));
PL_ACTIONS.passer = (b) => plAgir(b, () => plPoster(`${plNoeud(b)}/skip`), tr('plui.toast.passe'));
PL_ACTIONS.accorder = (b) => plAgir(b, () => plPoster(`${plFleche(b)}/grant`), tr('plui.toast.accorde'));
PL_ACTIONS.confirmer = (b) => plAgir(b, () => plPoster(`${plFleche(b)}/confirm`), tr('plui.toast.confirme'));
/* La réponse écrite : une par question de l'agent (toutes exigées), ou un texte libre — facultatif pour un plan. */
PL_ACTIONS.repondre = async (b) => {
  const carte = b.closest('.pl-atoi');
  const parQuestion = $$('textarea[data-q]', carte);
  let corps;
  if (parQuestion.length) {
    const vide = parQuestion.find((t) => !t.value.trim());
    if (vide) { signalerChamp(vide, tr('plui.atoi.reponse-requise')); return; }
    const reponses = {};
    for (const t of parQuestion) (reponses[t.dataset.cible] = reponses[t.dataset.cible] || {})[t.dataset.q] = t.value.trim();
    corps = { reponses };
  } else {
    const t = carte.querySelector('textarea[data-texte]');
    const texte = t ? t.value.trim() : '';
    if (!texte && carte.dataset.code !== 'plan') { signalerChamp(t, tr('plui.atoi.reponse-requise')); return; }
    corps = { texte };
  }
  await plAgir(b, () => plPoster(`${plNoeud(b)}/answer`, corps), tr('plui.toast.repondu'));
};

/* ---------- Ouvrir : un lancement, l'objet d'un nœud dans son écran habituel ---------- */

function plOuvrirPipelines() {
  navTab('task');
  const sous = $('#tab-task .subnav [data-vue="pipelines"]');
  if (sous) sous.click();
}
/* La palette : le nom d'un pipeline ouvre Pipelines et sa fenêtre « Lancer… » — un brouillon, qui ne se lance
   pas, ouvre son éditeur. */
async function plAllerAuPipeline(uid) {
  plOuvrirPipelines();
  await plCharger();
  const p = PL.pipelines.find((x) => x.uid === uid);
  if (!p) return null;
  return p.draft ? plOuvrirEditeur({ uid }) : plOuvrirLancer(uid);
}
function plOuvrirLien(genre, id) {
  if (genre === 'session') return ouvrirSession(Number(id), 'code');
  if (genre === 'session_locale') return ouvrirSession(Number(id), 'local');   // un Codage hors dépôt
  if (genre === 'mr') return navMrReport(Number(id));
  if (genre === 'verification') return openVerifyReport(Number(id));
  if (genre === 'merge') { navTab('git'); return showGitSub('merge'); }
  if (genre === 'page') { navTab('notes'); showNotesSub('pages'); return openNotePage(Number(id)); }
  if (genre === 'todo') { navTab('notes'); return showNotesSub('todos'); }
  if (genre === 'ticket') return ouvrirTicketJira(String(id));
  if (genre === 'lancement') return plOuvrirLancement(Number(id));
  return null;
}
PL_ACTIONS['ouvrir-lien'] = (b) => plOuvrirLien(b.dataset.genre, b.dataset.id);
PL_ACTIONS['ouvrir-lancement'] = (b) => { plHistoFermer(); return plOuvrirLancement(Number(b.dataset.run), { cle: b.dataset.cle || null }); };
PL_ACTIONS['retour-liste'] = () => plAfficherListe();

/* ---------- Arrêter, reprendre, relancer ---------- */

/* Arrêté depuis la liste, le lancement quitte « En cours » : son pipeline se déplie, « Reprendre » reste sous la main. */
PL_ACTIONS.arreter = (b) => {
  const uid = plIci() && !plSurLancement() ? ((PL.ouverts.find((r) => r.id === Number(b.dataset.run)) || {}).pipeline_uid || null) : null;
  if (uid && !PL.deplies.has(uid)) PL.deplies.set(uid, { runs: [], total: 0 });
  return plAgir(b, () => plPoster(`/pipeline-runs/${b.dataset.run}/stop`), tr('plui.toast.arrete'));
};
/* Déplier, replier les lancements finis d'un pipeline. */
PL_ACTIONS.finis = async (b) => {
  const uid = b.dataset.uid;
  if (PL.deplies.has(uid)) { PL.deplies.delete(uid); plRendreListe(); return; }
  const d = await busy(b, () => plLireFinis(uid));
  PL.deplies.set(uid, d);
  plRendreListe();
};
PL_ACTIONS.reprendre = (b) => plAgir(b, () => plPoster(`/pipeline-runs/${b.dataset.run}/resume`), tr('plui.toast.repris'));
PL_ACTIONS.relancer = (b) => { plHistoFermer(); return plOuvrirLancer(b.dataset.uid, { source: Number(b.dataset.run) }); };

/* ---------- Les gestes d'une ligne de pipeline ---------- */

/* Un lancement demandé : sa ligne « démarrage… » dans « En cours », jusqu'à la réponse du serveur. Rend de quoi la retirer. */
function plPartir(nom) {
  const x = { nom };
  PL.partants.push(x);
  if (plIci() && !plSurLancement()) plRendreListe();
  return () => { PL.partants = PL.partants.filter((y) => y !== x); if (plIci() && !plSurLancement()) plRendreListe(); };
}

/* Maj+clic saute la fenêtre — quand le formulaire n'a aucun champ obligatoire ; sinon elle s'ouvre, il faut bien saisir. */
PL_ACTIONS.lancer = async (b, e) => {
  if (!e || !e.shiftKey) return plOuvrirLancer(b.dataset.uid);
  const p = PL.pipelines.find((x) => x.uid === b.dataset.uid);
  if (!p || p.formulaire_obligatoire) return plOuvrirLancer(b.dataset.uid);
  const partant = plPartir(p.name);
  const run = await plAgir(b, () => plPoster(`/pipelines/${p.uid}/runs`, { entrees: {} }).finally(partant));
  if (run) toast(tr('plui.toast.lance', { id: run.id, nom: p.name }));
  return null;
};
PL_ACTIONS.modifier = (b) => plOuvrirEditeur({ uid: b.dataset.uid });
PL_ACTIONS.nouveau = () => plOuvrirEditeur({ nouveau: true });
PL_ACTIONS.dupliquer = async (b) => {
  const copie = await busy(b, () => plPoster(`/pipelines/${b.dataset.uid}/duplicate`));
  toast(tr('plui.toast.duplique', { nom: copie.name }));
  plCharger();
  return plOuvrirEditeur({ uid: copie.uid });
};
PL_ACTIONS['modele-voir'] = (b) => plOuvrirEditeur({ modele: b.dataset.modele });
PL_ACTIONS['modele-dupliquer'] = async (b) => {
  const copie = await busy(b, () => plPoster('/pipelines', { modele: b.dataset.modele }));
  toast(tr('plui.toast.duplique', { nom: copie.name }));
  plCharger();
  return plOuvrirEditeur({ uid: copie.uid });
};
/* Le fichier vient du serveur, qui pose son nom (`Content-Disposition`) : un lien suffit. */
function plTelecharger(uid) {
  const a = document.createElement('a');
  a.href = `/api/pipelines/${encodeURIComponent(uid)}/export`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
PL_ACTIONS.exporter = (b) => plTelecharger(b.dataset.uid);
/* Supprimer : la confirmation dit combien de lancements partent avec lui ; refusé tant que l'un tourne. */
PL_ACTIONS.supprimer = async (b) => {
  const p = PL.pipelines.find((x) => x.uid === b.dataset.uid);
  if (!p) return;
  const n = (await api(`/pipeline-runs?uid=${encodeURIComponent(p.uid)}&limite=1`)).total || 0;
  const ok = await confirmDialog({
    title: tr('plui.suppr.titre', { nom: p.name }),
    text: n ? tr('plui.suppr.texte', { n, count: n }) : tr('plui.suppr.texte-zero'),
    detail: tr('plui.suppr.detail'), confirmLabel: tr('ui.delete'),
  });
  if (!ok) return;
  try {
    await api(`/pipelines/${p.uid}`, { method: 'DELETE' });
    toast(tr('plui.toast.supprime', { nom: p.name }));
  } catch (e) {
    if (e.code !== 'EN_COURS') throw e;
    const voir = await confirmDialog({ title: tr('plui.suppr.refus-titre'), text: e.message, confirmLabel: tr('plui.act.ouvrir-lancement'), danger: false });
    if (voir && e.data && e.data.run_id) return plOuvrirLancement(e.data.run_id);
  }
  return plCharger({ force: true });
};
/* Armer le déclencheur automatique. Un dessin qui écrit hors de Mergerie (forge, Jira) ne s'arme que si son
   déclencheur l'y autorise : le refus l'explique et mène à l'éditeur. */
PL_ACTIONS.armer = async (b) => {
  const on = b.dataset.on === '1';
  try {
    await busy(b, () => api(`/pipelines/${b.dataset.uid}`, { method: 'PUT', body: { enabled: !on } }));
    toast(tr(on ? 'plui.toast.desarme' : 'plui.toast.arme'));
  } catch (e) {
    if (e.code !== 'ECRITURES') throw e;
    const ok = await confirmDialog({ title: tr('plui.decl.refus-titre'), text: e.message, detail: tr('plui.decl.refus-detail'), confirmLabel: tr('plui.act.modifier'), danger: false });
    if (ok) return plOuvrirEditeur({ uid: b.dataset.uid });
  }
  return plCharger({ force: true });
};
/* Importer : le fichier d'un collègue. Ce qui n'existe pas sur ce poste (dépôt, vérificateur, profil) est listé,
   à re-choisir dans l'éditeur. */
PL_ACTIONS.importer = () => { const f = $('#plImportFichier'); if (f) { f.value = ''; f.click(); } };
document.addEventListener('change', async (e) => {
  if (!e.target || e.target.id !== 'plImportFichier' || !e.target.files[0]) return;
  try {
    let doc;
    try { doc = JSON.parse(await e.target.files[0].text()); } catch { throw new Error(tr('plui.import.illisible')); }
    const p = await plPoster('/pipelines/import', { document: doc });
    await plCharger({ force: true });
    const manque = p.a_rechoisir || [];
    if (!manque.length) { toast(tr('plui.import.fait', { nom: p.name })); return; }
    const lignes = manque.map((m) => `<li><span class="pl-tag">${esc(tr(`plui.import.genre.${['depot', 'verificateur', 'profil'].includes(m.genre) ? m.genre : 'autre'}`))}</span> <code>${esc(String(m.valeur))}</code> <span class="muted">— ${esc(m.cle)}${m.champ ? ` · ${esc(m.champ)}` : ''}</span></li>`).join('');
    const ok = await confirmDialog({
      title: tr('plui.import.fait', { nom: p.name }), danger: false, confirmLabel: tr('plui.import.ouvrir'),
      html: `<p>${esc(tr('plui.import.a-rechoisir', { n: manque.length, count: manque.length }))}</p><ul class="pl-rechoisir">${lignes}</ul>`,
    });
    if (ok) plOuvrirEditeur({ uid: p.uid });
  } catch (err) { toast(explainError(err.message), true); }
});

/* ---------- « Tout voir » : l'historique ---------- */

const PL_HISTO = { etat: '', q: '', runs: [], total: 0, seq: 0 };
const PL_HISTO_ETATS = ['', 'ouvert', 'termine', 'arrete'];
function plHistoFermer() { const m = $('#plHistoModal'); if (m) m.hidden = true; }
async function plHistoCharger(suite) {
  const seq = ++PL_HISTO.seq;
  const depuisRang = suite ? PL_HISTO.runs.length : 0;
  const limite = suite ? 50 : Math.max(50, PL_HISTO.runs.length);
  let d;
  try { d = await api(`/pipeline-runs?limite=${limite}&depuis=${depuisRang}${PL_HISTO.etat ? `&etat=${PL_HISTO.etat}` : ''}${PL_HISTO.q ? `&q=${encodeURIComponent(PL_HISTO.q)}` : ''}`); }
  catch (e) { toast(explainError(e.message), true); return; }
  if (seq !== PL_HISTO.seq) return;
  PL_HISTO.runs = suite ? [...PL_HISTO.runs, ...(d.runs || [])] : (d.runs || []);
  PL_HISTO.total = d.total || 0;
  $('#plHistoEtats').innerHTML = PL_HISTO_ETATS.map((x) => `<button type="button" data-action="pl-histo-etat" data-etat="${x}" class="${x === PL_HISTO.etat ? 'active' : ''}" aria-pressed="${x === PL_HISTO.etat}">${esc(tr(`plui.histo.etat.${x || 'tous'}`))}</button>`).join('');
  $('#plHistoTotal').textContent = tr('plui.histo.total', { n: PL_HISTO.total, count: PL_HISTO.total });
  $('#plHistoListe').innerHTML = PL_HISTO.runs.length
    ? PL_HISTO.runs.map((r) => (r.etat === 'en_cours' ? plLigneEnCours(r) : plLigneFini(r))).join('')
    : `<p class="muted pl-vide">${esc(tr('plui.histo.vide'))}</p>`;
  $('#plHistoPlus').hidden = PL_HISTO.runs.length >= PL_HISTO.total;
}
/* Depuis l'en-tête : tout l'historique. Depuis un pipeline déplié (`data-q`) : le sien. */
PL_ACTIONS['tout-voir'] = (b) => {
  PL_HISTO.etat = ''; PL_HISTO.q = (b && b.dataset.q) || ''; PL_HISTO.runs = [];
  $('#plHistoRecherche').value = PL_HISTO.q;
  $('#plHistoModal').hidden = false;
  $('#plHistoRecherche').focus();
  return plHistoCharger(false);
};
PL_ACTIONS['histo-etat'] = (b) => { PL_HISTO.etat = b.dataset.etat; PL_HISTO.runs = []; return plHistoCharger(false); };
PL_ACTIONS['histo-plus'] = () => plHistoCharger(true);
PL_ACTIONS['histo-fermer'] = () => plHistoFermer();
onEl($('#plHistoRecherche'), 'input', debounce(() => { PL_HISTO.q = $('#plHistoRecherche').value.trim(); PL_HISTO.runs = []; plHistoCharger(false); }, 200));
fermerAuFond('#plHistoModal', plHistoFermer, { salissable: false });

/* ---------- Avec le reste de l'application ---------- */

/* LE COCKPIT. Les « à toi » des lancements rejoignent la colonne existante, avec leur réponse ; les lancements
   ouverts ont leur ligne. Sans aucun lancement, les deux rendent une chaîne vide : l'écran est celui d'avant. */
function plCockpitAToi() { return plAToiDe(PL.ouverts).map((x) => plAToiHtml(x.run, x.a)); }
function plCockpitHtml() {
  if (!PL.ouverts.length) return '';
  return `<section class="cockpit-sec pl-cockpit" data-cockpit-sec="pipelines">
    <h3>${esc(tr('plui.cockpit.titre'))} <span class="seg-count">${PL.ouverts.length}</span></h3>
    <div class="pl-carte">${PL.ouverts.map((r) => `<div class="pl-rang pl-run" ${plAttrsRun(r)}>
      <div class="pl-qui"><button type="button" class="pl-lien-titre" data-action="pl-ouvrir-lancement" data-run="${r.id}">${esc(r.pipeline_name)}</button><span class="muted">#${r.id}${plResumeEntrees(r) ? ` · ${esc(plResumeEntrees(r))}` : ''}</span></div>
      ${plRailHtml(r)}
      ${plPuceEtat(r)}
      <div class="pl-actions"><button type="button" class="btn btn-sm" data-action="pl-ouvrir-lancement" data-run="${r.id}">${esc(tr('ui.open'))}</button></div>
    </div>`).join('')}</div>
  </section>`;
}

/* LA CARTE D'UNE SESSION née d'un pipeline : le badge qui ramène au lancement. Aucun badge sinon. */
function plBadgeSession(t) {
  const o = t && PL.origines[t.id];
  if (!o) return '';
  return `<button type="button" class="tag pl-badge-session" data-action="pl-ouvrir-lancement" data-run="${o.run_id}" title="${esc(tr('plui.badge.session-titre', { nom: o.nom, id: o.run_id }))}">${esc(tr('plui.badge.session', { nom: o.nom }))}</button>`;
}

/* JIRA → le détail d'un ticket : « Lancer un pipeline… », pour les pipelines à déclencheur Ticket (hors brouillons).
   Rien quand il n'en existe aucun. Un seul pipeline : la confirmation le nomme ; plusieurs : un choix à recherche. */
const plPipelinesTicket = () => PL.pipelines.filter((p) => p.declencheur === 'declencheur.ticket' && !p.draft);
function plBoutonTicket(ticket) {
  if (!ticket || !ticket.key || !plPipelinesTicket().length) return '';
  return `<button type="button" class="btn btn-sm" data-action="pl-ticket-lancer" data-key="${esc(ticket.key)}" data-summary="${esc(ticket.summary || '')}" title="${esc(tr('plui.ticket.titre'))}"><svg class="ico ico-sm"><use href="#i-merge"/></svg>${esc(tr('plui.ticket.bouton'))}</button>`;
}
PL_ACTIONS['ticket-lancer'] = async (b) => {
  const choix = plPipelinesTicket();
  if (!choix.length) return;
  const ok = confirmDialog({
    title: tr('plui.ticket.confirmer', { key: b.dataset.key }), danger: false, confirmLabel: tr('plui.lancer.go'),
    html: `<p>${esc(tr('plui.ticket.aide'))}</p><div class="pl-ticket-choix" data-row>${comboHtml('pl-ticket-pipeline', { value: choix[0].uid, label: choix[0].name, ph: tr('plui.pl.recherche') })}</div>`,
  });
  wireCombo($('#confirmBody'), 'pl-ticket-pipeline', () => plPipelinesTicket().map((p) => ({ value: p.uid, label: p.name })));
  if (!await ok) return;
  const uid = ($('#confirmBody .pl-ticket-pipeline') || {}).value || choix[0].uid;
  const d = await busy(b, () => plPoster(`/pipelines/${uid}/tickets`, { tickets: [{ key: b.dataset.key, summary: b.dataset.summary || '' }] }));
  const n = (d.runs || []).length;
  toast(tr('plui.ticket.lance', { n, count: n }));   // un seul ticket : refusé, le serveur répond 409 et `plPoster` l'affiche
  plOuvrirPipelines();
  refreshStatus();
};

/* LA PALETTE (Ctrl+K) : « Pipelines », et le nom de chaque pipeline. */
function plPaletteActions() {
  if (!PL.actif) return [];
  return [
    { label: tr('plui.palette.aller'), tab: 'task', run: () => plOuvrirPipelines() },
    ...PL.pipelines.map((p) => ({ label: tr('plui.palette.pipeline', { nom: p.name }), tab: 'task', run: () => plAllerAuPipeline(p.uid) })),
  ];
}
// La palette doit connaître les pipelines sans qu'on ait ouvert leur écran.
api('/pipelines').then((d) => { if (!PL.charge) PL.pipelines = d.pipelines || []; }).catch(() => {});

/* LES NOTIFICATIONS : « à toi » d'un lancement (avec sa raison), sa fin (vert, avec échecs), la note d'un nœud
   Sortie. Le clic ouvre le lancement. Rend vrai si le genre est le sien. */
function plNotifier(e, p, montrer) {
  if (!/^pipeline_(a_toi|done|note)$/.test(e.type)) return false;
  // L'écran suit même si la notification bureau est coupée.
  if (plIci() && !plSurLancement()) plCharger(); else plChargerOuverts();
  if (!montrer || !p[e.type]) return true;
  const ouvrir = () => plOuvrirLancement(e.run_id);
  if (e.type === 'pipeline_a_toi') montrer(tr('plui.notif.a-toi.titre', { pipeline: e.pipeline || '' }), [e.noeud, e.raison].filter(Boolean).join(' : '), ouvrir);
  else if (e.type === 'pipeline_done') montrer(tr(e.outcome === 'avec_echecs' ? 'plui.notif.fini-echecs.titre' : 'plui.notif.fini.titre', { pipeline: e.pipeline || '' }), tr('plui.notif.fini.corps', { id: e.run_id }), ouvrir);
  else montrer(tr('plui.notif.note.titre', { pipeline: e.pipeline || '' }), e.message || '', ouvrir);
  return true;
}

/* ÉCHAP sur une fenêtre de pipeline passe par SA fermeture (qui confirme s'il reste des changements) : le
   gestionnaire commun se contente de masquer, et un dessin non enregistré disparaîtrait sans un mot. Une touche
   déjà traitée par le composant (fiche d'aide, éditeur de prompt) n'est pas reprise ici. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const ouverte = $$('.modal').filter((m) => !m.hidden).pop();
  if (!ouverte || !['plEditeurModal', 'plLancerModal'].includes(ouverte.id)) return;
  e.stopImmediatePropagation();
  if (e.defaultPrevented) return;
  e.preventDefault();
  if (ouverte.id === 'plEditeurModal') plFermerEditeur(); else plFermerLancer();
});
