'use strict';
/* Pipelines : l'écran d'un lancement. Le même dessin que l'éditeur, en lecture (`plEditeurMonter`, mode `lecture`) :
   les boîtes prennent leur état, le chemin emprunté se marque, sans rechargement — la vue est relue toutes les trois
   secondes et passée au composant par `majLancement`. Autour : l'en-tête et ses gestes (arrêter, reprendre, modifier
   la suite, relancer avec modifications), le bandeau « à toi » et sa réponse, et à droite le nœud sélectionné —
   état, durée, tours successifs, sorties, lien vers son objet, journal du job en direct — puis le journal du
   pipeline, qui dit pourquoi il est parti par là.

   Tant qu'il est ouvert, le lancement est relu par `POST …/advance` : le serveur fait le pas que son tick ne ferait
   qu'à la minute, et l'écran suit une réponse donnée ailleurs sans attendre. */

const PL_RUN = { id: null, vue: null, editeur: null, sigDessin: '', sel: null, tour: null, sig: {}, journal: [], job: { id: null, apres: 0, encours: false }, seq: 0 };
const PL_LIEN_REF = { task: 'session', local_task: 'session_locale', verification: 'verification', mr: 'mr', git_merge: 'merge' };

const plHeure = (iso) => fmtHour(iso);
const plDuree = (debut, fin) => { const a = Date.parse(debut); const b = fin ? Date.parse(fin) : Date.now(); return a ? fmtElapsed(Math.max(0, b - a)) : ''; };
const plPassagesDe = (run, cle) => (run.passages || []).filter((p) => p.cle === cle);
const plNoeudDef = (run, cle) => ((run.definition || {}).noeuds || []).find((n) => n.cle === cle) || null;
const PL_PUCE_ETAT = { fait: 'pl-vert', en_cours: 'pl-bleu', en_file: 'pl-bleu', a_toi: 'pl-ambre', echec: 'pl-rouge', arrete: 'pl-rouge' };

/* Une valeur de sortie, dite court : un périmètre en « dépôt @ branche », un ticket par sa clé, le reste tel quel. */
function plValeur(v) {
  if (v == null || v === '') return '—';
  if (Array.isArray(v)) {
    if (v.length && v[0] && v[0].repo_id != null) {
      return v.map((x) => { const r = repoOptions.find((o) => o.id === Number(x.repo_id)); return `${r ? r.project : `#${x.repo_id}`}${x.head ? ` @ ${x.head}` : ''}${x.mr_iid ? ` (!${x.mr_iid})` : ''}`; }).join(', ');
    }
    return v.map((x) => (x && typeof x === 'object' ? (x.key || x.nom || JSON.stringify(x)) : String(x))).join(', ');
  }
  if (typeof v === 'object') return v.key ? `${v.key}${v.summary ? ` — ${v.summary}` : ''}` : JSON.stringify(v);
  return String(v);
}
const plCourt = (s, n = 400) => (s.length > n ? `${s.slice(0, n)}…` : s);

/* ---------- L'en-tête ---------- */

function plRunTeteHtml(run) {
  const ouvert = run.etat === 'en_cours' || run.etat === 'a_toi';
  // Ouvert, on dit depuis quand (une valeur qui ne change qu'à la minute : l'en-tête n'est pas réécrit à chaque relecture).
  const fin = run.finished_at || run.stopped_at;
  const resume = [plResumeEntrees(run), fin ? plDuree(run.started_at, fin) : depuis(run.started_at)].filter(Boolean).join(' · ');
  return `<div class="pl-fil"><button type="button" class="pl-lien" data-action="pl-retour-liste">${esc(tr('plui.titre'))}</button> <span class="muted">›</span> <span class="muted">${esc(run.pipeline_name)}</span> <span class="muted">›</span>
      <b class="pl-run-titre">${esc(tr('plui.run.titre', { id: run.id }))}</b> ${plPuceEtat(run)}
      ${resume ? `<span class="pl-tag">${esc(resume)}</span>` : ''}
      ${run.adjusted ? `<span class="pl-tag pl-ambre">${esc(tr('plui.run.ajuste'))}</span>` : ''}
      ${run.source_run_id ? `<button type="button" class="pl-tag pl-bascule" data-action="pl-ouvrir-lancement" data-run="${run.source_run_id}">${esc(tr('plui.run.repris-de', { id: run.source_run_id }))}</button>` : ''}
      ${run.parent_run_id ? `<button type="button" class="pl-tag pl-bascule" data-action="pl-ouvrir-lancement" data-run="${run.parent_run_id}">${esc(tr('plui.run.parent', { id: run.parent_run_id }))}</button>` : ''}</div>
    <div class="pl-actions">
      ${run.etat === 'termine' ? '' : `<button type="button" class="btn btn-sm" data-action="pl-suite">${esc(tr('plui.act.suite'))}</button>`}
      <button type="button" class="btn btn-sm" data-action="pl-relancer" data-run="${run.id}" data-uid="${esc(run.pipeline_uid || '')}">${esc(tr('plui.act.relancer'))}</button>
      ${ouvert ? `<button type="button" class="btn btn-sm btn-danger" data-action="pl-arreter" data-run="${run.id}">${esc(tr('plui.act.arreter'))}</button>` : ''}
      ${run.etat === 'arrete' ? `<button type="button" class="btn btn-sm btn-primary" data-action="pl-reprendre" data-run="${run.id}">${esc(tr('plui.act.reprendre'))}</button>` : ''}
    </div>`;
}

/* ---------- Le nœud sélectionné ---------- */

function plRunNoeudHtml(run) {
  const cle = PL_RUN.sel;
  const def = cle && plNoeudDef(run, cle);
  if (!def) return `<p class="muted pl-vide">${esc(tr('plui.run.choisir'))}</p>`;
  const passages = plPassagesDe(run, cle);
  const etatNoeud = (run.noeuds || {})[cle] || { etat: 'a_venir' };
  const p = passages.find((x) => x.tour === PL_RUN.tour) || passages[passages.length - 1] || null;
  const etat = p ? p.etat : etatNoeud.etat;
  const issue = p && p.issue && !String(p.issue).startsWith('_') ? p.issue : null;
  const tours = passages.length > 1
    ? `<div class="pl-tours" role="group" aria-label="${esc(tr('plui.run.tours'))}">${passages.map((x) => `<button type="button" class="pl-tag pl-bascule${p && x.id === p.id ? ' pl-bleu' : ''}" data-action="pl-run-tour" data-tour="${x.tour}" aria-pressed="${p && x.id === p.id}">${esc(tr('plui.passage', { n: x.tour }))}</button>`).join('')}</div>` : '';
  const lien = p && (p.lien || (PL_LIEN_REF[p.ref_kind] && p.ref_id != null ? { genre: PL_LIEN_REF[p.ref_kind], id: p.ref_id } : null));
  const actif = p && ['en_cours', 'en_file'].includes(p.etat);
  const ouvert = run.etat !== 'termine';
  const jobId = p && p.progression && p.progression.job_id;
  const meta = p ? [tr('plui.passage', { n: p.tour }), p.ended_at ? plDuree(p.started_at, p.ended_at) : '', p.started_at ? tr('plui.run.demarre-a', { heure: plHeure(p.started_at) }) : '', p.repris_de ? tr('plui.run.repris-de', { id: p.repris_de }) : ''].filter(Boolean).join(' · ') : tr('plui.run.pas-parti');
  const sorties = p && p.sorties ? Object.entries(p.sorties).filter(([k]) => k !== 'lien' && k !== 'raison') : [];
  const entrees = p && p.entrees ? Object.entries(p.entrees) : [];
  /* LES SOUS-LANCEMENTS DE CE NŒUD : c'est par eux qu'on lit ce qu'un « Pour chaque » a fait, élément par élément —
     le corps n'est jamais joué dans le lancement qu'on regarde. Une ligne chacun, qui l'ouvre sur son dernier nœud. */
  const sous = (run.sous_lancements || []).filter((s) => s.cle === cle);
  const sousHtml = sous.length ? `<h5>${esc(tr('plui.run.sous', { n: sous.length, count: sous.length }))}</h5>
    <ul class="pl-run-sous">${sous.map((s) => `<li><button type="button" class="pl-run-sous-lien" data-action="pl-ouvrir-lancement" data-run="${s.id}"${s.dernier ? ` data-cle="${esc(s.dernier.cle)}"` : ''} title="${esc(tr('plui.run.sous-ouvrir', { id: s.id }))}">
        <span class="pl-run-sous-nom">${esc(s.nom)}</span>
        <span class="pl-run-sous-fin">${s.dernier ? `<span class="muted">${esc(s.dernier.nom)}</span> <span class="pl-tag">${esc(plEdLib(`pl.issue.${s.dernier.issue}`, s.dernier.issue))}</span>` : ''} ${plPuceEtat(s)}</span>
      </button></li>`).join('')}</ul>` : '';
  const dl = (paires) => `<dl class="pl-valeurs">${paires.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(plCourt(plValeur(v)))}</dd>`).join('')}</dl>`;
  return `<div class="pl-run-noeud" data-cle="${esc(cle)}" data-etat="${esc(etat)}"${p ? ` data-tour="${p.tour}"` : ''}>
    <h4><span class="pl-run-nom">${esc(def.nom || cle)}</span> <span class="pl-tag ${PL_PUCE_ETAT[etat] || ''}">${esc(issue ? tr(`pl.issue.${issue}`) : tr(`plui.noeud.${etat}`))}</span></h4>
    <p class="muted pl-run-type">${esc(plNomType(def.type))}${etatNoeud.attend ? ` · ${esc(tr('plui.run.attend'))}` : ''}</p>
    ${tours}
    <p class="pl-run-meta muted">${esc(meta)}</p>
    ${p && p.raison ? `<p class="pl-raison">${esc(p.raison)}</p>` : ''}
    <div class="pl-actions pl-run-gestes">
      ${lien ? `<button type="button" class="btn btn-sm" data-action="pl-ouvrir-lien" data-genre="${esc(lien.genre)}" data-id="${esc(String(lien.id))}">${esc(tr(`plui.lien.${['session', 'session_locale', 'mr', 'verification', 'merge', 'page', 'todo', 'ticket', 'lancement'].includes(lien.genre) ? lien.genre : 'objet'}`))}</button>` : ''}
      ${p && ouvert && !actif ? `<button type="button" class="btn btn-sm" data-action="pl-rejouer" data-run="${run.id}" data-cle="${esc(cle)}">${esc(tr('plui.act.rejouer-noeud'))}</button>` : ''}
      ${p && ouvert && ['a_toi', 'echec', 'arrete'].includes(p.etat) ? `<button type="button" class="btn btn-sm" data-action="pl-passer" data-run="${run.id}" data-cle="${esc(cle)}">${esc(tr('plui.act.passer'))}</button>` : ''}
      ${jobId ? `<button type="button" class="btn btn-sm btn-ghost" data-action="pl-run-job" data-job="${jobId}">${esc(tr('plui.run.journal-job-ouvrir'))}</button>` : ''}
    </div>
    ${sousHtml}
    ${sorties.length ? `<h5>${esc(tr('plui.run.sorties'))}</h5>${dl(sorties)}` : ''}
    ${entrees.length ? `<h5>${esc(tr('plui.run.entrees'))}</h5>${dl(entrees)}` : ''}
    ${jobId ? `<h5>${esc(tr('plui.run.journal-job'))}</h5><pre class="pl-journal pl-journal-job" data-job-log="${jobId}"></pre>` : ''}
  </div>`;
}
/* Le journal du job du nœud, en direct : on n'ajoute que les lignes nouvelles. */
async function plRunPomperJob() {
  const zone = $('#plLancement [data-job-log]');
  if (!zone) { PL_RUN.job = { id: null, apres: 0, encours: false }; return; }
  const id = Number(zone.dataset.jobLog);
  if (PL_RUN.job.id !== id || !zone.dataset.suivi) { PL_RUN.job = { id, apres: 0, encours: false }; zone.dataset.suivi = '1'; zone.textContent = ''; }
  /* Appelée par le minuteur ET après chaque rendu, sans être attendue : deux lectures parties du même `apres`
     écriraient deux fois les mêmes lignes. Une seule à la fois, et sa réponse ne vaut que pour SON suivi. */
  const suivi = PL_RUN.job;
  if (suivi.encours) return;
  suivi.encours = true;
  let d;
  try { d = await api(`/jobs/${id}/log?after=${suivi.apres}`); } catch { return; } finally { suivi.encours = false; }
  if (suivi !== PL_RUN.job || !zone.isConnected || !(d.lines || []).length) return;
  const enBas = zone.scrollTop + zone.clientHeight >= zone.scrollHeight - 8;
  zone.append(document.createTextNode(`${d.lines.map((l) => l.text).join('\n')}\n`));
  PL_RUN.job.apres = d.lines[d.lines.length - 1].id;
  if (enBas) zone.scrollTop = zone.scrollHeight;
}

/* ---------- Le journal du pipeline ---------- */

async function plRunJournal() {
  const id = PL_RUN.id;
  let d;
  try { d = await api(`/pipeline-runs/${id}/log`); } catch { return; }
  if (id !== PL_RUN.id) return;
  const zone = $('#plLancement [data-plr="journal"]');
  if (!zone) return;
  const lignes = d.lignes || [];
  const sig = `${lignes.length}:${lignes.length ? lignes[lignes.length - 1].id : 0}:${PL_RUN.sel || ''}`;
  if (sig === PL_RUN.sig.journal) return;
  PL_RUN.sig.journal = sig;
  const enBas = zone.scrollTop + zone.clientHeight >= zone.scrollHeight - 8;
  zone.innerHTML = lignes.length ? lignes.map((l) => `<div class="pl-log-l${l.node_key && l.node_key === PL_RUN.sel ? ' pl-log-sel' : ''}" data-cle="${esc(l.node_key || '')}"><b>${esc(plHeure(l.at))}</b> ${esc(l.texte)}</div>`).join('')
    : `<span class="muted">${esc(tr('plui.run.journal-vide'))}</span>`;
  if (enBas) zone.scrollTop = zone.scrollHeight;
}

/* ---------- Poser la vue ----------
   Les zones de l'écran portent `data-plr` : le dessin, lui, pose ses propres attributs (`data-noeud`…) sur ses boîtes. */

/* Sans le composant de dessin : la liste des nœuds et leur état, cliquable — l'écran reste lisible. */
function plRunSecoursHtml(run) {
  return `<div class="pl-sans-editeur"><p>${esc(tr('plui.editeur.absent'))}</p>
    <div class="pl-secours">${((run.definition || {}).noeuds || []).map((n) => { const e = ((run.noeuds || {})[n.cle] || {}).etat || 'a_venir'; return `<button type="button" class="pl-tag pl-bascule ${PL_PUCE_ETAT[e] || ''}" data-action="pl-run-noeud" data-cle="${esc(n.cle)}" data-type="${esc(n.type)}" data-etat="${esc(e)}">${esc(n.nom || n.cle)} · ${esc(tr(`plui.noeud.${e}`))}</button>`; }).join('')}</div></div>`;
}
function plRunMaj(cle, html, { garder = false } = {}) {
  if (PL_RUN.sig[cle] === html) return;
  const zone = $(`#plLancement [data-plr="${cle}"]`);
  if (!zone) return;
  if (garder && $$('textarea', zone).some((t) => t.value.trim() || t === document.activeElement)) return;
  PL_RUN.sig[cle] = html;
  zone.innerHTML = html;
}
function plRunSelectionner(cle, tour = null) {
  PL_RUN.sel = cle || null;
  PL_RUN.tour = tour;
  if (PL_RUN.vue) plRunPoser(PL_RUN.vue);
  PL_RUN.sig.journal = '';
  plRunJournal();
}
function plRunPoser(run, { force = false } = {}) {
  const racine = $('#plLancement');
  PL_RUN.vue = run;
  racine.dataset.run = String(run.id);
  racine.dataset.uid = run.pipeline_uid || '';
  racine.dataset.etat = run.etat;
  if (force) PL_RUN.sig = {};
  plRunMaj('tete', plRunTeteHtml(run));
  plRunMaj('bandeaux', (run.a_toi || []).map((a) => plAToiHtml(run, a, { bandeau: true })).join(''), { garder: !force });
  // Le dessin : monté une fois, puis seulement mis à jour — sauf si « Modifier la suite » l'a changé.
  const sigDessin = JSON.stringify(run.definition);
  if (sigDessin !== PL_RUN.sigDessin) {
    PL_RUN.sigDessin = sigDessin;
    if (PL_RUN.editeur) { try { PL_RUN.editeur.detruire(); } catch { /* déjà défait */ } }
    PL_RUN.sig.secours = '';
    PL_RUN.editeur = plMonterEditeur($('#plRunCanevas'), {
      definition: run.definition, catalogue: PL.catalogue, mode: 'lecture', lancement: run, foyer: PL_RUN.sel,
      surChange: () => {},
      surSelection: (sel) => { if (sel && sel.genre === 'noeud' && sel.cle !== PL_RUN.sel) plRunSelectionner(sel.cle); },
    });
    if (PL_RUN.editeur && PL_RUN.sel) { try { PL_RUN.editeur.selectionner({ genre: 'noeud', cle: PL_RUN.sel }); } catch { /* sélection refusée */ } }
  } else if (PL_RUN.editeur) PL_RUN.editeur.majLancement(run);
  if (!PL_RUN.editeur) plRunMaj('secours', plRunSecoursHtml(run));
  plRunMaj('noeud', plRunNoeudHtml(run));
  plRunPomperJob();
}

/* ---------- Ouvrir, relire, quitter ---------- */

function plQuitterLancement() {
  if (PL_RUN.editeur) { try { PL_RUN.editeur.detruire(); } catch { /* déjà défait */ } }
  Object.assign(PL_RUN, { id: null, vue: null, editeur: null, sigDessin: '', sel: null, tour: null, sig: {}, job: { id: null, apres: 0 } });
}
/* `vue` : la vue qu'on a déjà (le lancement qu'on vient de créer) ; `cle` : le nœud à montrer d'emblée. */
async function plOuvrirLancement(id, { vue = null, cle = null } = {}) {
  try {
    const [run] = await Promise.all([vue && vue.passages ? vue : api(`/pipeline-runs/${id}`), plCatalogue(), repoOptions.length ? null : loadRepoOptions()]);
    if (!plIci()) plOuvrirPipelines();
    plQuitterLancement();
    PL_RUN.id = run.id;
    const racine = $('#plLancement');
    racine.innerHTML = `<div class="pl-run-tete" data-plr="tete"></div>
      <div class="pl-run-bandeaux" data-plr="bandeaux"></div>
      <div class="pl-run-corps">
        <div class="pl-run-dessin"><div id="plRunCanevas" class="pl-fen-canevas" data-plr="secours"></div></div>
        <aside class="pl-run-panneau">
          <div data-plr="noeud"></div>
          <h5>${esc(tr('plui.run.journal'))}</h5>
          <div class="pl-journal" data-plr="journal"></div>
        </aside>
      </div>`;
    $('#plListe').hidden = true;
    racine.hidden = false;
    // D'emblée : le nœud demandé, sinon celui qui attend quelqu'un, sinon le dernier parti.
    const dernier = (run.passages || [])[(run.passages || []).length - 1];
    PL_RUN.sel = cle || ((run.a_toi || []).find((a) => a.cle) || {}).cle || (dernier && dernier.cle) || null;
    plRunPoser(run, { force: true });
    plRunJournal();
  } catch (e) { toast(explainError(e.message), true); }
}
/* Relu toutes les trois secondes par `liste.js`, et après chaque geste (`vue` : la réponse du geste, déjà à jour). */
async function plRafraichirLancement(vue = null) {
  const id = PL_RUN.id;
  if (!id) return;
  let run = vue && vue.id === id && vue.passages ? vue : null;
  if (!run) {
    const etat = PL_RUN.vue ? PL_RUN.vue.etat : 'en_cours';
    if (etat === 'termine' && !vue) { plRunPomperJob(); return; }   // figé : plus rien ne le fera bouger
    const seq = ++PL_RUN.seq;
    try { run = etat === 'en_cours' || etat === 'a_toi' ? await api(`/pipeline-runs/${id}/advance`, { method: 'POST', body: {} }) : await api(`/pipeline-runs/${id}`); } catch { return; }
    if (seq !== PL_RUN.seq || id !== PL_RUN.id) return;
  } else {
    // La vue fraîche d'un geste périme toute relecture partie avant lui : sa réponse, en retard, ne la remplace pas.
    PL_RUN.seq += 1;
  }
  plRunPoser(run, { force: !!vue });
  plRunJournal();
}

PL_ACTIONS['run-tour'] = (b) => plRunSelectionner(PL_RUN.sel, Number(b.dataset.tour));
PL_ACTIONS['run-noeud'] = (b) => plRunSelectionner(b.dataset.cle);
PL_ACTIONS['run-job'] = (b) => ouvrirLogJob(Number(b.dataset.job));
PL_ACTIONS.suite = () => (PL_RUN.vue ? plOuvrirSuite(PL_RUN.vue) : null);
