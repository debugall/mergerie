'use strict';
/* Git · Dépôt local, PLUSIEURS dépôts ouverts : un onglet par dépôt, un clic pour passer de l'un à l'autre,
   et la même zone dans une fenêtre par-dessus n'importe quel écran (bouton de l'en-tête, Ctrl+Shift+G). */
// @expose atlPaletteActions
/* Changer d'onglet, c'est ce que faisait le sélecteur de projet — recharger l'état, remettre les
   volets à zéro —, sauf que la VUE de chaque dépôt est gardée : le volet ouvert, les fichiers
   cochés, le fichier affiché, le filtre et le message de commit en cours. Les volets lourds (stash,
   historique, arbre, chronologie) se relisent à la demande, comme à la première visite.

   LA FENÊTRE N'EST PAS UNE COPIE : la zone du sous-onglet (\`#atlZone\`) y est déplacée, avec ses
   écouteurs, puis remise en place à la fermeture. Un seul état, deux endroits où le voir. */

const ATL_DEPOTS_MEMO = 'aidevtools_git_atelier_depots';
const ATL_RESUME_MS = 30000;
// [{ rootId, projet, vue: { onglet, choisis, fichier, message, filtre } | null, resume: {…} | null }]
let atlDepots = [];
let atlDepotsLus = false;
let atlResumeMinuteur = null;

const atlCle = (rootId, projet) => `${rootId}/${projet}`;
const atlDepotCourant = () => atlDepots.find((x) => atlCle(x.rootId, x.projet) === atlCle(ATL.rootId, ATL.projet));

function atlDepotsLire() {
  if (atlDepotsLus) return;
  atlDepotsLus = true;
  let m = null;
  try { m = JSON.parse(localStorage.getItem(ATL_DEPOTS_MEMO) || 'null'); } catch { m = null; }
  if (m && Array.isArray(m.ouverts)) {
    atlDepots = m.ouverts.filter((x) => x && x.rootId && x.projet).map((x) => ({ rootId: String(x.rootId), projet: String(x.projet), vue: null, resume: null }));
    if (m.courant && atlDepots.some((x) => atlCle(x.rootId, x.projet) === m.courant)) [ATL.rootId, ATL.projet] = m.courant.split(/\/(.*)/s);
    return;
  }
  // Avant les onglets, l'écran retenait UN projet : il devient le premier ouvert.
  const ancien = atlMemo();
  if (ancien.rootId && ancien.projet) atlDepots = [{ rootId: String(ancien.rootId), projet: String(ancien.projet), vue: null, resume: null }];
}
function atlDepotsMemoriser() {
  try {
    localStorage.setItem(ATL_DEPOTS_MEMO, JSON.stringify({
      ouverts: atlDepots.map((x) => ({ rootId: x.rootId, projet: x.projet })),
      courant: ATL.projet ? atlCle(ATL.rootId, ATL.projet) : null,
    }));
  } catch { /* confort seulement */ }
}

/* ---------- Ouvrir le sous-onglet ---------- */

async function atelierOuvrir() {
  if (!$('#atlCorps')) return;
  if (!localRoots.length) await loadLocalRoots();
  if (!localRoots.length) {
    $('#atlDepots').innerHTML = '';
    $('#atlAjout').hidden = true;
    $('#atlCorps').innerHTML = emptyState({
      icon: 'doc', title: esc(tr('git.atelier.no-root')), text: esc(tr('git.atelier.no-root-text')),
    });
    return;
  }
  atlDepotsLire();
  // Rien d'ouvert (première visite) : le premier projet git du premier répertoire, comme avant les onglets.
  if (!atlDepots.length) {
    try {
      const p = (await localProjectsOf(localRoots[0].id)).find((x) => x.git);
      // Relu APRÈS l'attente : deux ouvertures rapprochées (l'onglet Git, puis son sous-onglet) l'ajoutaient deux fois.
      if (p && !atlDepots.length) atlDepots.push({ rootId: String(localRoots[0].id), projet: p.name, vue: null, resume: null });
    } catch { /* répertoire illisible : l'écran propose d'ouvrir un dépôt */ }
  }
  if (!atlDepots.length) { atlDepotsRendre(); atlAjoutOuvrir(); $('#atlCorps').innerHTML = ''; return; }
  if (!atlDepotCourant()) [ATL.rootId, ATL.projet] = [atlDepots[0].rootId, atlDepots[0].projet];
  atlDepotsMemoriser();
  atlDepotsRendre();
  // Revenir au sous-onglet montre ce qu'on y avait laissé ; un commit fait ailleurs se voit au retour dans la fenêtre, ou par ↻.
  if (ATL.etat) atlRendre(); else atlCharger();
  atlResumesLire();
}

/* ---------- La barre d'onglets ---------- */

const atlNomAmbigu = (d) => atlDepots.some((x) => x !== d && x.projet === d.projet);
function atlPastillesHtml(r) {
  if (!r) return '';
  if (r.error) return `<span class="atl-depot-badge atl-depot-err" title="${esc(r.error)}">${svgIco('alert')}</span>`;
  const out = [];
  if (r.conflits || r.operation) {
    const titre = r.operation ? tr(`git.atelier.depot.op-${r.operation === 'inconnue' ? 'unknown' : 'stopped'}`, { n: r.conflits, count: r.conflits }) : tr('git.atelier.depot.conflicts', { n: r.conflits, count: r.conflits });
    out.push(`<span class="atl-depot-badge atl-depot-err" title="${esc(titre)}">⚠${r.conflits || ''}</span>`);
  }
  if (r.fichiers - (r.conflits || 0) > 0) out.push(`<span class="atl-depot-badge" title="${esc(tr('git.atelier.depot.files', { n: r.fichiers, count: r.fichiers }))}">●${r.fichiers - (r.conflits || 0)}</span>`);
  if (r.ahead) out.push(`<span class="atl-depot-badge" title="${esc(tr('git.atelier.depot.ahead', { n: r.ahead, count: r.ahead }))}">↑${r.ahead}</span>`);
  return out.join('');
}
function atlDepotsRendre() {
  const box = $('#atlDepots'); if (!box) return;
  const courant = ATL.projet ? atlCle(ATL.rootId, ATL.projet) : '';
  box.innerHTML = atlDepots.map((d) => {
    const cle = atlCle(d.rootId, d.projet);
    const racine = localRoots.find((r) => String(r.id) === String(d.rootId));
    const r = d.resume;
    const ref = r && !r.error ? (r.detached ? r.sha : r.branch) : '';
    const titre = [racine ? rootLabel(racine) : '', d.projet].filter(Boolean).join(' / ');
    return `<div class="atl-depot${cle === courant ? ' active' : ''}" data-atl-depot="${esc(cle)}">
      <button type="button" role="tab" class="atl-depot-nom" aria-selected="${cle === courant}" data-atl-depot-aller="${esc(cle)}" title="${esc(titre)}">
        <span class="atl-depot-projet">${esc(d.projet)}${atlNomAmbigu(d) && racine ? ` <span class="muted">· ${esc(racine.label || racine.path.split(/[\\/]/).pop())}</span>` : ''}</span>
        ${ref ? `<span class="atl-depot-ref muted">${svgIco('branch')}${esc(ref)}</span>` : ''}${atlPastillesHtml(r)}</button>
      <button type="button" class="btn btn-icon btn-sm btn-ghost atl-depot-fermer" data-atl-depot-fermer="${esc(cle)}" title="${esc(tr('git.atelier.depot.close', { name: d.projet }))}" aria-label="${esc(tr('git.atelier.depot.close', { name: d.projet }))}">${svgIco('close')}</button>
    </div>`;
  }).join('') + `<button type="button" class="btn btn-sm btn-ghost atl-depot-plus" id="atlDepotPlus" aria-expanded="${!$('#atlAjout').hidden}" title="${esc(tr('git.atelier.depot.open-title'))}">${svgIco('plus')}<span>${esc(tr('git.atelier.depot.open'))}</span></button>`;
  atlEnteteMaj();
}

/* ---------- Passer d'un dépôt à l'autre ---------- */

function atlVueSauver() {
  const d = atlDepotCourant(); if (!d) return;
  /* CE QUE LE DÉPÔT MONTRAIT, ONGLET PAR ONGLET : le fichier ouvert dans Fichiers, le commit de l'Historique, la
     comparaison, le stash, la ligne trouvée. Revenir sur ce dépôt rouvre tout là où on l'avait laissé. */
  d.vue = { onglet: ATL.onglet, choisis: [...ATL.choisis], fichier: ATL.fichier, message: ATL.message, filtre: ATL.filtre, recherche: atlRechVue(),
    arbre: atlArbVue(), log: atlLogVue(), cmp: atlCmpVue(), stash: atlStashVue() };
}
function atlDepotAller(cle) {
  const d = atlDepots.find((x) => atlCle(x.rootId, x.projet) === cle);
  if (!d) return;
  if (cle === atlCle(ATL.rootId, ATL.projet) && ATL.etat) return;
  atlVueSauver();
  const v = d.vue || {};
  ATL.rootId = d.rootId; ATL.projet = d.projet;
  // Déjà lu : il revient tel qu'on l'a laissé, sans relecture (↻ la demande).
  const lu = ATL_CACHE.get(cle);
  ATL.etat = (lu && lu.etat) || null; ATL.mergerOuvert = false; ATL.tirerOuvert = false;
  ATL.onglet = v.onglet || ATL.onglet || 'modifs';
  ATL.choisis = new Set(v.choisis || []); ATL.fichier = v.fichier || null;
  ATL.message = v.message || ''; ATL.filtre = v.filtre || ''; ATL.messageOp = null;
  atlStashReinit(v.stash); atlLogReinit(v.log); atlArbReinit(v.arbre); atlChronoReinit(); atlSmReinit(); atlRechReinit(v.recherche); atlCmpReinit(v.cmp);
  atlDepotsMemoriser();
  atlDepotsRendre();
  if (ATL.etat) atlRendre(); else atlCharger();
}
function atlDepotOuvrir(rootId, projet) {
  const cle = atlCle(rootId, projet);
  if (!atlDepots.some((x) => atlCle(x.rootId, x.projet) === cle)) atlDepots.push({ rootId: String(rootId), projet, vue: null, resume: null });
  atlAjoutFermer();
  atlDepotAller(cle);
  atlResumesLire();
}
/* Fermer un onglet ne touche pas au dépôt : il quitte la barre, son travail en cours reste sur le disque. */
function atlDepotFermer(cle) {
  const i = atlDepots.findIndex((x) => atlCle(x.rootId, x.projet) === cle);
  if (i < 0) return;
  const etaitCourant = cle === atlCle(ATL.rootId, ATL.projet);
  atlDepots.splice(i, 1);
  if (!etaitCourant) { atlDepotsMemoriser(); atlDepotsRendre(); return; }
  const voisin = atlDepots[i] || atlDepots[i - 1];
  ATL.projet = ''; ATL.etat = null;
  if (voisin) { atlDepotAller(atlCle(voisin.rootId, voisin.projet)); return; }
  ATL.choisis.clear(); ATL.fichier = null; ATL.message = ''; ATL.filtre = ''; ATL.messageOp = null;
  atlDepotsMemoriser();
  atlDepotsRendre();
  $('#atlCorps').innerHTML = emptyState({ icon: 'branch', title: esc(tr('git.atelier.depot.none')), text: esc(tr('git.atelier.depot.none-text')) });
  atlAjoutOuvrir();
}

/* ---------- « + » : un répertoire, puis un projet ---------- */

let atlAjoutRacine = null;
function atlAjoutOuvrir() {
  const box = $('#atlAjout'); if (!box || !localRoots.length) return;
  if (!atlAjoutRacine || !localRoots.some((r) => String(r.id) === String(atlAjoutRacine))) atlAjoutRacine = String(ATL.rootId || localRoots[0].id);
  const r = localRoots.find((x) => String(x.id) === atlAjoutRacine) || localRoots[0];
  box.innerHTML = `<label><span>${esc(tr('git.navigate.root'))}</span>${comboHtml('atl-root', { value: r.id, label: rootLabel(r), ph: tr('git.navigate.ph.root') })}</label>
    <label><span>${esc(tr('git.atelier.project'))}</span>${comboHtml('atl-projet', { value: '', label: '', ph: tr('git.atelier.project-ph') })}</label>
    <button type="button" class="btn btn-sm btn-ghost" id="atlAjoutFermer">${esc(tr('ui.cancel'))}</button>`;
  box.hidden = false;
  wireCombo(box, 'atl-root', () => localRoots.map((x) => ({ value: x.id, label: rootLabel(x) })));
  // Déjà ouverts : proposés quand même (le choisir y mène), mais dits comme tels.
  wireCombo(box, 'atl-projet', async () => (await localProjectsOf(atlAjoutRacine)).filter((p) => p.git).map((p) => ({
    value: p.name, label: p.name,
    hint: atlDepots.some((x) => atlCle(x.rootId, x.projet) === atlCle(atlAjoutRacine, p.name)) ? tr('git.atelier.depot.already') : (p.branch || ''),
  })));
  const b = $('#atlDepotPlus'); if (b) b.setAttribute('aria-expanded', 'true');
  $('[data-combo="atl-projet"]', box).focus();
}
function atlAjoutFermer() {
  const box = $('#atlAjout'); if (!box) return;
  box.hidden = true; box.innerHTML = '';
  const b = $('#atlDepotPlus'); if (b) b.setAttribute('aria-expanded', 'false');
}

/* ---------- Les pastilles ---------- */

/* L'onglet courant suit chaque relecture de l'écran, sans appel de plus. */
function atlDepotsMajCourant(d) {
  const dp = atlDepotCourant(); if (!dp) return;
  dp.resume = {
    branch: d.branch, detached: d.detached, sha: d.sha ? String(d.sha).slice(0, 7) : null, ahead: d.ahead, behind: d.behind,
    fichiers: d.files.length, conflits: d.files.filter((f) => f.nature === 'conflit').length, operation: d.operation ? d.operation.type : null,
  };
  atlDepotsRendre();
}
/* Les autres, en un appel : à l'ouverture, puis toutes les 30 s TANT QUE la zone est visible. Fenêtre
   fermée et sous-onglet quitté, plus rien ne tourne — un \`git status\` par dépôt n'est pas gratuit. */
const atlZoneVisible = () => { const z = $('#atlZone'); return !!(z && z.getClientRects().length); };
async function atlResumesLire() {
  clearTimeout(atlResumeMinuteur);
  if (atlDepots.length) {
    try {
      const r = await api('/git/atelier/resumes', { method: 'POST', body: { depots: atlDepots.map((x) => ({ root_id: Number(x.rootId), name: x.projet })) } });
      for (const l of r) {
        const d = atlDepots.find((x) => atlCle(x.rootId, x.projet) === atlCle(l.root_id, l.name));
        if (d) d.resume = l;
      }
      atlDepotsRendre();
    } catch { /* hors ligne : les pastilles gardent leur dernier état */ }
  }
  atlResumeMinuteur = setTimeout(() => { if (atlZoneVisible()) atlResumesLire(); }, ATL_RESUME_MS);
}
// Le bouton de l'en-tête : les fichiers en cours de tous les dépôts ouverts, rouge s'il y a un conflit ou une opération arrêtée.
function atlEnteteMaj() {
  const btn = $('#atlFenetreBtn'); const n = $('#atlFenetreN'); if (!btn || !n) return;
  const rs = atlDepots.map((d) => d.resume).filter((r) => r && !r.error);
  const total = rs.reduce((s, r) => s + (r.fichiers || 0), 0);
  const alerte = rs.some((r) => r.conflits || r.operation);
  n.hidden = !total && !alerte;
  n.textContent = alerte && !total ? '⚠' : String(total);
  btn.classList.toggle('atl-entete-alerte', alerte);
}

/* ---------- La fenêtre, par-dessus n'importe quel écran ---------- */

const atlFenetreOuverte = () => !$('#atlFenetre').hidden;
let atlFocusAvant = null;
async function atlFenetreOuvrir(cle = null) {
  const fen = $('#atlFenetre'); const zone = $('#atlZone'); if (!fen || !zone) return;
  if (atlFenetreOuverte()) { if (cle) atlDepotAller(cle); return; }
  atlFocusAvant = document.activeElement;
  $('#atlFenetreCorps').appendChild(zone);
  $('#atlAilleurs').hidden = false;
  fen.hidden = false;
  $('#atlFenetreBtn').setAttribute('aria-expanded', 'true');
  await atelierOuvrir();
  if (cle) atlDepotAller(cle);
  const actif = $('#atlDepots .atl-depot.active .atl-depot-nom') || $('#atlDepotPlus');
  if (actif) actif.focus();
}
function atlFenetreFermer() {
  const fen = $('#atlFenetre'); if (!fen || fen.hidden) return;
  fen.hidden = true;
  $('#atlMaison').appendChild($('#atlZone'));
  $('#atlAilleurs').hidden = true;
  $('#atlFenetreBtn').setAttribute('aria-expanded', 'false');
  if (atlFocusAvant && atlFocusAvant.isConnected) atlFocusAvant.focus();
}
const atlFenetreBasculer = () => (atlFenetreOuverte() ? atlFenetreFermer() : atlFenetreOuvrir());

/* La palette : « Dépôt local : <projet> » par dépôt ouvert, qui ouvre la fenêtre sur lui. */
function atlPaletteActions() {
  atlDepotsLire();
  return [{ label: tr('git.atelier.window.title'), run: () => atlFenetreOuvrir() }]
    .concat(atlDepots.map((d) => ({ label: tr('git.atelier.depot.palette', { name: d.projet }), run: () => atlFenetreOuvrir(atlCle(d.rootId, d.projet)) })));
}

/* ---------- Écouteurs ---------- */

$('#atlDepots') && $('#atlDepots').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.atlDepotFermer) { atlDepotFermer(b.dataset.atlDepotFermer); return; }
  if (b.dataset.atlDepotAller) { atlDepotAller(b.dataset.atlDepotAller); return; }
  if (b.id === 'atlDepotPlus') { if ($('#atlAjout').hidden) atlAjoutOuvrir(); else atlAjoutFermer(); }
});
$('#atlAjout') && $('#atlAjout').addEventListener('change', (e) => {
  if (e.target.classList.contains('atl-root')) {
    atlAjoutRacine = e.target.value;
    const p = $('#atlAjout .atl-projet'); const champ = $('#atlAjout [data-combo="atl-projet"]');
    p.value = ''; p.dataset.label = ''; champ.value = ''; champ.focus();
    return;
  }
  if (e.target.classList.contains('atl-projet') && e.target.value) atlDepotOuvrir(atlAjoutRacine, e.target.value);
});
$('#atlAjout') && $('#atlAjout').addEventListener('click', (e) => { if (e.target.closest('#atlAjoutFermer')) atlAjoutFermer(); });
$('#atlFenetreBtn') && $('#atlFenetreBtn').addEventListener('click', atlFenetreBasculer);
$('#atlFenetreFermer') && $('#atlFenetreFermer').addEventListener('click', atlFenetreFermer);
$('#atlRamener') && $('#atlRamener').addEventListener('click', atlFenetreFermer);
// Un clic sur le voile (hors du cadre) ferme, comme une modale.
$('#atlFenetre') && $('#atlFenetre').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) atlFenetreFermer(); });
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyG') { e.preventDefault(); atlFenetreBasculer(); return; }
  /* Échap ferme la fenêtre — sauf si quelque chose posé dessus le consomme d'abord : une modale
     (résolution de conflit, confirmation), le plein écran, une liste de combo dépliée. */
  if (e.key !== 'Escape' || !atlFenetreOuverte() || e.defaultPrevented || ATL.pleinEcran) return;
  if ($$('.modal').some((m) => !m.hidden) || $('#atlFenetre .combo-options:not([hidden])')) return;
  atlFenetreFermer();
});
/* La barre des dépôts est figée en haut (git-atelier.css) : sa hauteur, qui change quand elle passe à la ligne, cale
   le volet de détail juste en dessous. */
if (window.ResizeObserver && $('#atlDepots')) {
  new ResizeObserver(() => {
    const zone = $('#atlZone'); const barre = $('#atlDepots');
    if (zone && barre) zone.style.setProperty('--atl-depots-h', `${barre.offsetHeight}px`);
  }).observe($('#atlDepots'));
}
// Les pastilles de l'en-tête dès le chargement, si des dépôts étaient ouverts la dernière fois.
// (Une seule lecture : la relance des 30 s ne repart que si la zone est visible.)
setTimeout(() => { atlDepotsLire(); if (atlDepots.length) atlResumesLire(); }, 0);
