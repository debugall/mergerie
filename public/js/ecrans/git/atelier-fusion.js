'use strict';
/* Git · Dépôt local → RÉSOUDRE UN CONFLIT, à la manière d'IntelliJ : trois volets plein écran.
 *
 *   gauche  : notre version (index :2:, « ours »)      — lecture seule
 *   milieu  : le RÉSULTAT, qui part de l'ancêtre commun — un vrai champ d'édition
 *   droite  : leur version (index :3:, « theirs »)     — lecture seule
 *
 * Chaque changement est coloré (bleu modifié, vert ajouté, gris supprimé, rouge conflit), relié
 * à sa place dans le résultat par une bande, et porte ses flèches : » / « pour le prendre, × pour
 * l'ignorer. Sur un conflit, prendre un côté puis l'autre les met tous les deux, à la suite. Les
 * changements sans conflit sont appliqués à l'ouverture (Ctrl+Z les retire).
 *
 * Le calcul est dans `runtime/fusion-runtime.js` (pur, testé à part) ; ici, le dessin et les
 * gestes. Rien ne part sur le disque avant « Appliquer » : le serveur sauvegarde le fichier, écrit
 * le résultat et l'indexe (`git add`), ce qui le marque résolu. */
const ATL_FUS_LH = 18;   // hauteur d'une ligne, en px — la même pour les trois volets (CSS : --atl-fus-lh)
const ATL_FUS = { path: null, d: null, etat: null, espaces: false, histo: [], refait: [], salve: 0, meneur: 'r', courant: -1, dessin: 0 };

const atlFusOuvert = () => !$('#atlFusionModal').hidden;
const atlFusTa = () => $('#atlFusTexte');

function atlFusTitre(cote) {
  const op = (ATL_FUS.d && ATL_FUS.d.operation) || {};
  const nom = cote === 'g' ? op.ours : op.theirs;
  return tr(cote === 'g' ? 'git.atelier.fus.left' : 'git.atelier.fus.right', { nom: nom || (cote === 'g' ? 'HEAD' : '?') });
}

async function atlFusionOuvrir(chemin) {
  if (atlFusOuvert() && ATL_FUS.path === chemin) return;      // le second clic d'un double-clic
  ATL_FUS.path = chemin; ATL_FUS.d = null; ATL_FUS.etat = null; ATL_FUS.histo = []; ATL_FUS.refait = [];
  ATL_FUS.meneur = 'r'; ATL_FUS.courant = -1;
  $('#atlFusTitre').textContent = chemin;
  $('#atlFusOp').textContent = '';
  $('#atlFusOutils').innerHTML = '';
  $('#atlFusCompte').textContent = '';
  $('#atlFusCorps').innerHTML = skeleton(6);
  $('#atlFusAppliquer').hidden = true;
  $('#atlFusionModal').hidden = false;
  let d;
  try { d = await atlGet('conflit', `&path=${encodeURIComponent(chemin)}`); }
  catch (e) { $('#atlFusCorps').innerHTML = errorBox(explainError(e.message)); return; }
  if (ATL_FUS.path !== chemin) return;
  ATL_FUS.d = d;
  const op = d.operation;
  $('#atlFusOp').textContent = op ? tr(`git.atelier.fus.op.${op.type}`, { ours: op.ours || '', theirs: op.theirs || '' }) : '';
  if (!d.texte) { atlFusNonTexte(); return; }
  atlFusPreparer();
}

// Repartir de zéro : l'ancêtre au milieu, puis tout ce qui n'est pas en conflit.
function atlFusPreparer() {
  const d = ATL_FUS.d;
  ATL_FUS.etat = FUSION.creer(d.base == null ? '' : d.base, d.ours, d.theirs, { espaces: ATL_FUS.espaces });
  ATL_FUS.histo = [FUSION.instantane(ATL_FUS.etat)];
  ATL_FUS.refait = [];
  FUSION.appliquerSansConflit(ATL_FUS.etat, 'tout');
  atlFusRendre();
}

/* Binaire, trop gros, ou supprimé d'un côté : rien à fusionner ligne à ligne. On choisit un côté. */
function atlFusNonTexte() {
  const d = ATL_FUS.d; const p = atlQuote(d.path);
  const sm = d.sous_module;
  const raison = d.trop_gros ? 'too-big' : d.absent.ours ? 'deleted-left' : d.absent.theirs ? 'deleted-right' : sm ? 'submodule' : 'binary';
  const garder = (cote) => (d.absent[cote] ? `git rm -q -f -- ${p}`
    : sm && sm[cote] ? `git update-index --cacheinfo 160000,${sm[cote].sha},${p}`
      : `git checkout -q --${cote} -- ${p}\ngit add -- ${p}`);
  // Un sous-module : chaque bouton dit le commit qu'il pose (SHA court, et son sujet quand on le connaît).
  const commit = (cote) => (sm && sm[cote] ? ` · ${sm[cote].sha.slice(0, 8)}${sm[cote].sujet ? ` — ${sm[cote].sujet}` : ''}` : '');
  $('#atlFusCorps').innerHTML = `<div class="atl-fus-binaire">
      <p>${esc(tr(`git.atelier.fus.whole.${raison}`))}</p>
      <div class="atl-fus-choix">
        <button type="button" class="btn" data-fus-garder="ours"${atlBulle('fus-keep-left', garder('ours'))}>${svgIco('left')}<span>${esc(d.absent.ours ? tr('git.atelier.fus.keep-deleted', { nom: atlFusTitre('g') }) : atlFusTitre('g') + commit('ours'))}</span></button>
        <button type="button" class="btn" data-fus-garder="theirs"${atlBulle('fus-keep-right', garder('theirs'))}><span>${esc(d.absent.theirs ? tr('git.atelier.fus.keep-deleted', { nom: atlFusTitre('d') }) : atlFusTitre('d') + commit('theirs'))}</span>${svgIco('right')}</button>
        <button type="button" class="btn btn-danger" data-fus-garder="supprimer"${atlBulle('fus-delete', `git rm -q -f -- ${p}`)}>${svgIco('trash')}<span>${esc(tr('git.atelier.fus.delete'))}</span></button>
      </div>
    </div>`;
}

/* ---------- Le rendu ---------- */

function atlFusRendre() {
  const d = ATL_FUS.d; const p = atlQuote(d.path);
  const groupe = (q, cle) => `<button type="button" class="btn btn-sm" data-fus-baguette="${q}"${atlBulle(`fus-wand-${q}`, [])}>${esc(tr(`git.atelier.fus.wand-${cle}`))}</button>`;
  $('#atlFusOutils').innerHTML = `
    <button type="button" class="btn btn-sm btn-ghost" id="atlFusPrec" aria-label="${esc(tr('git.atelier.fus.prev'))}"${atlBulle('fus-prev', [])}>${svgIco('up')}</button>
    <button type="button" class="btn btn-sm btn-ghost" id="atlFusSuiv" aria-label="${esc(tr('git.atelier.fus.next'))}"${atlBulle('fus-next', [])}>${svgIco('down')}</button>
    <span class="atl-fus-groupe">${svgIco('zap')}<span class="muted">${esc(tr('git.atelier.fus.wand'))}</span>${groupe('g', 'left')}${groupe('tout', 'all')}${groupe('d', 'right')}</span>
    <button type="button" class="btn btn-sm" data-fus-garder="ours"${atlBulle('fus-all-left', `git checkout -q --ours -- ${p}\ngit add -- ${p}`)}>${svgIco('left')}<span>${esc(tr('git.atelier.fus.all-left'))}</span></button>
    <button type="button" class="btn btn-sm" data-fus-garder="theirs"${atlBulle('fus-all-right', `git checkout -q --theirs -- ${p}\ngit add -- ${p}`)}><span>${esc(tr('git.atelier.fus.all-right'))}</span>${svgIco('right')}</button>
    <select id="atlFusEspaces" aria-label="${esc(tr('git.atelier.fus.ws'))}">
      <option value="0"${ATL_FUS.espaces ? '' : ' selected'}>${esc(tr('git.atelier.fus.ws-keep'))}</option>
      <option value="1"${ATL_FUS.espaces ? ' selected' : ''}>${esc(tr('git.atelier.fus.ws-ignore'))}</option>
    </select>`;
  const volet = (cote) => `<div class="atl-fus-volet">
      <div class="atl-fus-titre" title="${esc(atlFusTitre(cote))}">${esc(atlFusTitre(cote))}</div>
      <div class="atl-fus-defil" ${cote === 'g' ? 'id="atlFusG"' : 'id="atlFusD"'} data-volet="${cote}">
        <div class="atl-fus-page"><div class="atl-fus-fonds"></div><pre class="atl-fus-num"></pre><pre class="atl-fus-texte"></pre></div>
      </div>
    </div>`;
  const lien = (cote) => `<div class="atl-fus-lien" id="atlFusLien${cote.toUpperCase()}" data-lien="${cote}"><svg aria-hidden="true"></svg><div class="atl-fus-fleches"></div></div>`;
  $('#atlFusCorps').innerHTML = `<div class="atl-fus-grille">
      ${volet('g')}${lien('g')}
      <div class="atl-fus-volet atl-fus-milieu">
        <div class="atl-fus-titre">${esc(tr('git.atelier.fus.result'))}</div>
        <div class="atl-fus-defil-r" id="atlFusR" data-volet="r">
          <pre class="atl-fus-num"></pre>
          <div class="atl-fus-zone"><div class="atl-fus-fonds"></div>
            <textarea id="atlFusTexte" wrap="off" spellcheck="false" aria-label="${esc(tr('git.atelier.fus.result'))}"></textarea></div>
        </div>
      </div>
      ${lien('d')}${volet('d')}
    </div>`;
  const e = ATL_FUS.etat;
  for (const cote of ['g', 'd']) {
    const L = cote === 'g' ? e.G : e.D;
    const box = $(`#atlFus${cote.toUpperCase()}`);
    $('.atl-fus-texte', box).textContent = L.join('\n');
    $('.atl-fus-num', box).textContent = L.map((_, i) => i + 1).join('\n');
    box.addEventListener('scroll', () => atlFusDefile(cote));
  }
  const ta = atlFusTa();
  ta.value = FUSION.texte(e);
  ta.addEventListener('scroll', () => atlFusDefile('r'));
  ta.addEventListener('input', atlFusSaisie);
  for (const el of [$('#atlFusG'), $('#atlFusD'), ta]) {
    const cote = el === ta ? 'r' : el.dataset.volet;
    for (const ev of ['wheel', 'mousedown', 'keydown', 'touchstart']) el.addEventListener(ev, () => { ATL_FUS.meneur = cote; }, { passive: true });
  }
  $('#atlFusAppliquer').hidden = false;
  atlFusMaj();
  const premier = FUSION.prochain(e, -1, 1);
  if (premier) atlFusAller(premier);
}

// La nature d'un changement vu d'un côté : conflit, ajout, suppression ou modification.
function atlFusNature(c, cote) {
  if (c.type === 'conflit') return 'conflit';
  const [s0, s1] = cote === 'r' ? c.r : c[cote];
  if (c.base[0] === c.base[1]) return 'ajout';
  return s0 === s1 ? 'suppr' : 'modif';
}

function atlFusBloc(c, cote, plage) {
  const [a, b] = plage;
  const nat = cote === 'r' && c.type !== 'conflit' ? atlFusNature(c, c.type === 'droite' ? 'd' : 'g') : atlFusNature(c, cote);
  const vide = a === b;
  return `<div class="atl-fus-bloc atl-fus-${nat}${FUSION.resolu(c) ? ' resolu' : ''}${vide ? ' vide' : ''}${ATL_FUS.courant === c.id ? ' courant' : ''}" data-id="${c.id}"
    style="top:${a * ATL_FUS_LH}px;height:${vide ? 2 : (b - a) * ATL_FUS_LH}px"></div>`;
}

// Tout ce qui dépend de l'état : fonds, numéros du milieu, bandes, flèches, compteur.
function atlFusMaj() {
  const e = ATL_FUS.etat; if (!e) return;
  for (const cote of ['g', 'd']) {
    const box = $(`#atlFus${cote.toUpperCase()}`); if (!box) return;
    $('.atl-fus-fonds', box).innerHTML = e.changes.filter((c) => FUSION.cotesDe(c).includes(cote)).map((c) => atlFusBloc(c, cote, c[cote])).join('');
  }
  const r = $('#atlFusR');
  $('.atl-fus-fonds', r).innerHTML = e.changes.map((c) => atlFusBloc(c, 'r', c.r)).join('');
  $('.atl-fus-num', r).textContent = e.R.map((_, i) => i + 1).join('\n');
  atlFusCaler();
  const n = FUSION.compter(e);
  $('#atlFusCompte').textContent = n.changements || n.conflits
    ? [n.changements ? tr('git.atelier.fus.changes-n', { n: n.changements, count: n.changements }) : '',
      n.conflits ? tr('git.atelier.fus.conflicts-n', { n: n.conflits, count: n.conflits }) : ''].filter(Boolean).join(' · ')
    : tr('git.atelier.fus.all-resolved');
  $('#atlFusCompte').classList.toggle('atl-fus-reste', n.conflits > 0);
  majTip($('#atlFusAppliquer'), tr('git.atelier.tip.fus-apply'), `# ${tr('git.atelier.tip.fus-write', { path: ATL_FUS.path })}\ngit add -- ${atlQuote(ATL_FUS.path)}`);
}

// Le milieu suit le défilement de son champ : numéros et fonds glissent avec lui.
function atlFusCaler() {
  const ta = atlFusTa(); const r = $('#atlFusR'); if (!ta || !r) return;
  $('.atl-fus-num', r).style.transform = `translateY(${-ta.scrollTop}px)`;
  $('.atl-fus-fonds', r).style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
  if (!ATL_FUS.dessin) ATL_FUS.dessin = requestAnimationFrame(() => { ATL_FUS.dessin = 0; atlFusLiens(); });
}

const atlFusHaut = (cote) => (cote === 'r' ? atlFusTa().scrollTop : $(`#atlFus${cote.toUpperCase()}`).scrollTop);

/* Les bandes qui relient un changement à sa place dans le résultat, et ses flèches. */
function atlFusLiens() {
  const e = ATL_FUS.etat; if (!e) return;
  const hr = atlFusHaut('r');
  for (const cote of ['g', 'd']) {
    const lien = $(`#atlFusLien${cote.toUpperCase()}`); if (!lien) return;
    const W = lien.clientWidth; const H = lien.clientHeight;
    // Les volets ont un titre au-dessus de leur texte : on cale les bandes sur le texte lui-même.
    const haut = lien.getBoundingClientRect().top;
    const hs = atlFusHaut(cote) - ($(`#atlFus${cote.toUpperCase()}`).getBoundingClientRect().top - haut);
    const hrc = hr - ($('#atlFusR').getBoundingClientRect().top - haut);
    const xs = cote === 'g' ? 0 : W; const xr = cote === 'g' ? W : 0; const m = W / 2;
    let traits = ''; let fleches = '';
    for (const c of e.changes) {
      if (!FUSION.cotesDe(c).includes(cote)) continue;
      const s0 = c[cote][0] * ATL_FUS_LH - hs; const s1 = Math.max(s0 + 2, c[cote][1] * ATL_FUS_LH - hs);
      const r0 = c.r[0] * ATL_FUS_LH - hrc; const r1 = Math.max(r0 + 2, c.r[1] * ATL_FUS_LH - hrc);
      if (Math.max(s1, r1) < 0 || Math.min(s0, r0) > H) continue;
      const nat = atlFusNature(c, cote);
      traits += `<path class="atl-fus-bande atl-fus-${nat}${FUSION.resolu(c) ? ' resolu' : ''}" d="M${xs},${s0} C${m},${s0} ${m},${r0} ${xr},${r0} L${xr},${r1} C${m},${r1} ${m},${s1} ${xs},${s1} Z"/>`;
      if (c.pris[cote] || s0 < -ATL_FUS_LH || s0 > H) continue;
      const autre = cote === 'g' ? 'd' : 'g';
      const ajout = c.type === 'conflit' && c.pris[autre] === 'pris';
      const prendre = `<button type="button" class="atl-fus-fleche" data-fus-prendre="${cote}" data-id="${c.id}"${atlBulle(ajout ? 'fus-append' : `fus-take-${cote}`, [])}
        aria-label="${esc(tr(ajout ? 'git.atelier.tip.fus-append' : `git.atelier.tip.fus-take-${cote}`))}">${cote === 'g' ? '»' : '«'}</button>`;
      const ignorer = `<button type="button" class="atl-fus-fleche atl-fus-x" data-fus-ignorer="${cote}" data-id="${c.id}"${atlBulle('fus-ignore', [])}
        aria-label="${esc(tr('git.atelier.tip.fus-ignore'))}">×</button>`;
      fleches += `<div class="atl-fus-paire" style="top:${Math.max(0, s0)}px">${cote === 'g' ? ignorer + prendre : prendre + ignorer}</div>`;
    }
    $('svg', lien).innerHTML = traits;
    $('.atl-fus-fleches', lien).innerHTML = fleches;
  }
}

/* Défilement synchronisé : le volet que l'on manipule mène, les deux autres suivent ligne à ligne
   (1 pour 1 hors des changements, en proportion dedans). Les autres n'émettent rien en retour. */
function atlFusDefile(cote) {
  const e = ATL_FUS.etat; if (!e) return;
  if (cote === 'r') atlFusCaler();
  if (ATL_FUS.meneur !== cote) { atlFusCaler(); return; }
  const ligne = atlFusHaut(cote) / ATL_FUS_LH;
  for (const autre of ['g', 'r', 'd']) {
    if (autre === cote) continue;
    const el = autre === 'r' ? atlFusTa() : $(`#atlFus${autre.toUpperCase()}`);
    el.scrollTop = FUSION.correspondance(e, ligne, cote, autre) * ATL_FUS_LH;
  }
  atlFusCaler();
}

/* ---------- Les gestes ---------- */

function atlFusRemplacer() {
  const ta = atlFusTa(); const h = ta.scrollTop; const g = ta.scrollLeft;
  ta.value = FUSION.texte(ATL_FUS.etat);
  ta.scrollTop = h; ta.scrollLeft = g;
  atlFusMaj();
}
function atlFusGeste(fn) {
  const avant = FUSION.instantane(ATL_FUS.etat);
  if (!fn()) return;
  ATL_FUS.histo.push(avant); ATL_FUS.refait = [];
  ATL_FUS.salve = 0;
  atlFusRemplacer();
}

// Une rafale de frappe = un seul pas d'annulation.
function atlFusSaisie() {
  const e = ATL_FUS.etat; const maintenant = Date.now();
  const avant = FUSION.instantane(e);
  if (!FUSION.editer(e, atlFusTa().value)) return;
  if (maintenant - ATL_FUS.salve > 800) { ATL_FUS.histo.push(avant); ATL_FUS.refait = []; }
  ATL_FUS.salve = maintenant;
  atlFusMaj();
}

function atlFusAnnuler(refaire = false) {
  const de = refaire ? ATL_FUS.refait : ATL_FUS.histo; const vers = refaire ? ATL_FUS.histo : ATL_FUS.refait;
  if (!de.length || (!refaire && de.length === 1 && de[0] === FUSION.instantane(ATL_FUS.etat))) return;
  vers.push(FUSION.instantane(ATL_FUS.etat));
  FUSION.restaurer(ATL_FUS.etat, de.pop());
  ATL_FUS.salve = 0;
  atlFusRemplacer();
}

function atlFusAller(c) {
  ATL_FUS.courant = c.id;
  ATL_FUS.meneur = 'r';
  const ta = atlFusTa();
  ta.scrollTop = Math.max(0, (c.r[0] - 3) * ATL_FUS_LH);
  atlFusDefile('r');
  atlFusMaj();
}
function atlFusNaviguer(sens) {
  const e = ATL_FUS.etat; if (!e) return;
  const cur = e.changes[ATL_FUS.courant];
  const c = FUSION.prochain(e, cur ? cur.r[0] : atlFusHaut('r') / ATL_FUS_LH, sens);
  if (c) atlFusAller(c);
}

const atlFusModifie = () => ATL_FUS.etat && ATL_FUS.histo.length > 1;

async function atlFusFermer() {
  if (atlFusModifie() && !await confirmDialog({
    title: tr('git.atelier.fus.close-title'), text: tr('git.atelier.fus.close-text'), confirmLabel: tr('git.atelier.fus.close-ok'),
  })) return;
  $('#atlFusionModal').hidden = true;
  ATL_FUS.etat = null; ATL_FUS.path = null; ATL_FUS.d = null;
}

async function atlFusAppliquer(btn) {
  const e = ATL_FUS.etat; if (!e) return;
  const n = FUSION.compter(e);
  if (n.conflits && !await confirmDialog({
    title: tr('git.atelier.fus.unresolved-title'), text: tr('git.atelier.fus.unresolved-text', { n: n.conflits, count: n.conflits }),
    confirmLabel: tr('git.atelier.fus.apply'),
  })) return;
  atlFusEnvoyer({ texte: FUSION.texte(e), eol: ATL_FUS.d.eol }, btn);
}

async function atlFusEnvoyer(corps, btn) {
  const chemin = ATL_FUS.path;
  const r = await atlGeste(btn, () => atlPost('resoudre', { path: chemin, ...corps }));
  if (!r) return;
  $('#atlFusionModal').hidden = true;
  ATL_FUS.etat = null; ATL_FUS.path = null; ATL_FUS.d = null;
  toast(r.restants ? tr('git.atelier.fus.saved-left', { path: chemin, n: r.restants, count: r.restants }) : tr('git.atelier.fus.saved-all', { path: chemin }));
  if (ATL.fichier === chemin) ATL.fichier = null;
  atlCharger({ silencieux: true });
}

// Un côté entier, sans passer par le volet du milieu (« Accepter la mienne / la leur »).
/* Un côté entier (« La mienne » / « La leur », « Tout à gauche / à droite ») ou la suppression :
   l'autre côté est écarté d'un coup, toujours après confirmation. */
async function atlFusGarder(garder, btn, chemin = ATL_FUS.path) {
  const op = (atlFusOuvert() && ATL_FUS.d ? ATL_FUS.d.operation : ATL.etat && ATL.etat.operation) || {};
  const perdus = ATL_FUS.path && atlFusModifie() ? ` ${tr('git.atelier.fus.close-text')}` : '';
  const ok = garder === 'supprimer'
    ? await confirmDialog({ title: tr('git.atelier.fus.delete-title'), text: tr('git.atelier.fus.delete-text') + perdus, detail: chemin, confirmLabel: tr('git.atelier.fus.delete') })
    : await confirmDialog({
      title: tr(`git.atelier.fus.keep-${garder}-title`),
      text: tr(`git.atelier.fus.keep-${garder}-text`, { nom: (garder === 'ours' ? op.ours : op.theirs) || '?' }) + perdus,
      detail: chemin, confirmLabel: tr(`git.atelier.fus.keep-${garder}-ok`),
    });
  if (!ok) return;
  if (!ATL_FUS.path) ATL_FUS.path = chemin;
  atlFusEnvoyer({ garder }, btn);
}

/* ---------- Écouteurs ---------- */

$('#atlFusionModal') && $('#atlFusionModal').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  const e = ATL_FUS.etat;
  if (b.dataset.fusPrendre) atlFusGeste(() => FUSION.accepter(e, Number(b.dataset.id), b.dataset.fusPrendre));
  else if (b.dataset.fusIgnorer) atlFusGeste(() => FUSION.ignorer(e, Number(b.dataset.id), b.dataset.fusIgnorer));
  else if (b.dataset.fusBaguette) {
    const q = b.dataset.fusBaguette;
    atlFusGeste(() => FUSION.appliquerSansConflit(e, q) > 0);
  } else if (b.dataset.fusGarder) atlFusGarder(b.dataset.fusGarder, b);
  else if (b.id === 'atlFusPrec') atlFusNaviguer(-1);
  else if (b.id === 'atlFusSuiv') atlFusNaviguer(1);
  else if (b.id === 'atlFusAppliquer') atlFusAppliquer(b);
  else if (b.id === 'atlFusAnnuler' || b.id === 'atlFusFermer') atlFusFermer();
});
$('#atlFusionModal') && $('#atlFusionModal').addEventListener('change', async (ev) => {
  if (ev.target.id !== 'atlFusEspaces') return;
  const voulu = ev.target.value === '1';
  if (atlFusModifie() && !await confirmDialog({
    title: tr('git.atelier.fus.restart-title'), text: tr('git.atelier.fus.restart-text'), confirmLabel: tr('git.atelier.fus.restart-ok'),
  })) { ev.target.value = ATL_FUS.espaces ? '1' : '0'; return; }
  ATL_FUS.espaces = voulu;
  atlFusPreparer();
});
document.addEventListener('keydown', (ev) => {
  if (!$('#atlFusionModal') || !atlFusOuvert() || !$('#confirmModal').hidden) return;
  const mod = ev.ctrlKey || ev.metaKey;
  if (ev.key === 'Escape') { ev.preventDefault(); atlFusFermer(); return; }
  if (!ATL_FUS.etat) return;
  if (ev.key === 'F7') { ev.preventDefault(); atlFusNaviguer(ev.shiftKey ? -1 : 1); return; }
  if (mod && ev.key.toLowerCase() === 'z') { ev.preventDefault(); atlFusAnnuler(ev.shiftKey); return; }
  if (mod && ev.key.toLowerCase() === 'y') { ev.preventDefault(); atlFusAnnuler(true); return; }
  if (mod && ev.key === 'Enter') { ev.preventDefault(); atlFusAppliquer($('#atlFusAppliquer')); }
});
window.addEventListener('resize', () => { if (ATL_FUS.etat && atlFusOuvert()) atlFusLiens(); });
