'use strict';
/* Git · Dépôt local → Fichiers : l'arbre de la copie de travail (fichiers suivis et nouveaux non
 * ignorés), avec le statut git de chacun — et de chaque dossier, qui porte celui de son contenu.
 * Un fichier choisi s'affiche à droite, coloré comme dans la visionneuse des merge requests :
 * son contenu (sur le disque, ou sur une branche choisie) ou son historique (`atelier-fichier.js`).
 *
 * Un dépôt peut compter des dizaines de milliers de fichiers : un dossier fermé n'a pas de
 * contenu dans le DOM, il est rempli quand on l'ouvre. */
const ATL_ARB = { fichiers: null, tronque: false, q: '', dirs: {}, choisi: null, vue: 'contenu', ref: '', jeton: 0, noeuds: new Map() };
const ATL_ARB_MAX_TROUVES = 300;

// `garder` : ce que ce dépôt avait ouvert la dernière fois qu'on l'a quitté (`atlArbVue`, atelier-depots.js).
function atlArbReinit(garder = null) {
  const g = garder || {};
  Object.assign(ATL_ARB, { fichiers: null, tronque: false, q: g.q || '', dirs: { ...(g.dirs || {}) }, choisi: g.choisi || null, vue: g.vue || 'contenu', ref: g.ref || '' });
}
function atlArbVue() {
  return { q: ATL_ARB.q, dirs: { ...ATL_ARB.dirs }, choisi: ATL_ARB.choisi, vue: ATL_ARB.vue, ref: ATL_ARB.ref };
}

// Le code avec ses numéros de ligne, coloré (`highlightCode`, js/core/code.js).
function atlCodeHtml(texte) {
  const code = String(texte || '').replace(/\n$/, '');
  const n = code ? code.split('\n').length : 1;
  return `<div class="atl-fich-texte"><pre class="atl-fich-num">${Array.from({ length: n }, (_, i) => i + 1).join('\n')}</pre><pre class="atl-fich-code">${highlightCode(code)}</pre></div>`;
}

// Les fichiers de l'arbre : ceux du disque, plus ceux que `git status` connaît sans qu'ils y soient (supprimés).
function atlArbFichiers() {
  const natures = new Map(((ATL.etat && ATL.etat.files) || []).map((f) => [f.path, f.nature]));
  const chemins = new Set(ATL_ARB.fichiers || []);
  for (const p of natures.keys()) chemins.add(p);
  return [...chemins].sort().map((p) => ({ path: p, nature: natures.get(p) || null }));
}

function atlArbRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  grille.innerHTML = `<div class="atl-liste">
      <div class="atl-barre">
        <input type="search" id="atlArbQ" class="search atl-filtre" value="${esc(ATL_ARB.q)}" aria-label="${esc(tr('git.atelier.tree-search'))}" placeholder="${esc(tr('git.atelier.tree-search'))}" />
      </div>
      <div id="atlArbre" class="tree-list atl-arbre" role="tree" aria-label="${esc(tr('git.atelier.tab.files'))}">${ATL_ARB.fichiers ? '' : skeleton(4)}</div>
    </div>
    <div class="atl-detail" id="atlArbDetail"></div>`;
  if (ATL_ARB.fichiers) atlArbListeRendre();
  atlArbDetailRendre();
  atlArbCharger();
}

async function atlArbCharger() {
  const jeton = ++ATL_ARB.jeton;
  let d;
  try { d = await atlGet('arbre'); }
  catch (e) { const box = $('#atlArbre'); if (box && jeton === ATL_ARB.jeton) box.innerHTML = errorBox(explainError(e.message)); return; }
  if (jeton !== ATL_ARB.jeton || ATL.onglet !== 'fichiers') return;
  const avant = (ATL_ARB.fichiers || []).join('\0');
  ATL_ARB.fichiers = d.fichiers; ATL_ARB.tronque = d.tronque;
  if (avant !== d.fichiers.join('\0') || !$('#atlArbre .tree-file, #atlArbre .atl-vide')) atlArbListeRendre();
}

// Le statut le plus grave d'un dossier, dans l'ordre des Modifications.
function atlArbNatureDossier(noeud) {
  let rang = ATL_NATURES.length;
  const voir = (n) => {
    if (n.file) { const i = ATL_NATURES.indexOf(n.file.nature); if (i >= 0 && i < rang) rang = i; return; }
    Object.values(n.children || {}).forEach(voir);
  };
  voir(noeud);
  return ATL_NATURES[rang] || null;
}

function atlArbFichierHtml(f, libelle, html = null) {
  const n = f.nature;
  return `<button type="button" role="treeitem" class="tree-file atl-arb-fichier${ATL_ARB.choisi === f.path ? ' active' : ''}" data-arb-path="${esc(f.path)}" title="${esc(f.path)}">
    <span class="tf-name${n ? ` atl-arb-${n}` : ''}">${html == null ? esc(libelle) : html}</span>${n ? `<span class="atl-nat atl-nat-${n}" title="${esc(tr(`git.atelier.nature.${n}`))}">${ATL_LETTRE[n]}</span>` : ''}</button>`;
}

function atlArbEnfantsHtml(noeud, chemin) {
  const cles = Object.keys(noeud.children || {}).sort((a, b) => {
    const af = !!noeud.children[a].file; const bf = !!noeud.children[b].file;
    return af !== bf ? (af ? 1 : -1) : a.localeCompare(b);
  });
  return cles.map((k) => {
    const n = noeud.children[k];
    if (n.file) return atlArbFichierHtml(n.file, k);
    const c = chemin ? `${chemin}/${k}` : k;
    ATL_ARB.noeuds.set(c, n);
    const nature = atlArbNatureDossier(n);
    // Ce que l'utilisateur a décidé prime ; sinon, ouvert s'il contient un changement.
    const ouvert = c in ATL_ARB.dirs ? ATL_ARB.dirs[c] : !!nature;
    return `<details class="tree-folder"${ouvert ? ' open' : ''} data-arb-dir="${esc(c)}"><summary>${esc(k)}${nature ? ` <span class="atl-arb-point atl-arb-${nature}" aria-hidden="true">●</span>` : ''}</summary>`
      + `<div class="tree-children">${ouvert ? atlArbEnfantsHtml(n, c) : ''}</div></details>`;
  }).join('');
}

function atlArbListeRendre() {
  const box = $('#atlArbre'); if (!box) return;
  const tous = atlArbFichiers();
  const q = ATL_ARB.q.trim().toLowerCase();
  const note = ATL_ARB.tronque ? `<p class="muted atl-arb-note">${esc(tr('git.atelier.tree-truncated', { n: ATL_ARB.fichiers.length }))}</p>` : '';
  if (!tous.length) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.tree-empty'))}</p>`; return; }
  if (q) {
    // Une recherche aplatit l'arbre : les fichiers qui correspondent, les plus pertinents d'abord (atlFlou).
    const trouves = atlFlouTrier(tous, q);
    box.innerHTML = trouves.length
      ? trouves.slice(0, ATL_ARB_MAX_TROUVES).map((t) => atlArbFichierHtml(t.f, t.f.path, atlFlouHtml(t))).join('')
        + (trouves.length > ATL_ARB_MAX_TROUVES ? `<p class="muted atl-arb-note">${esc(tr('git.atelier.tree-more', { n: trouves.length - ATL_ARB_MAX_TROUVES }))}</p>` : '')
      : `<p class="muted atl-vide">${esc(tr('git.atelier.tree-no-match'))}</p>`;
    return;
  }
  ATL_ARB.noeuds = new Map();
  box.innerHTML = note + atlArbEnfantsHtml(buildTree(tous), '');
  const actif = ATL_ARB.reveler && $('.atl-arb-fichier.active', box);
  if (actif) { actif.scrollIntoView({ block: 'nearest' }); ATL_ARB.reveler = false; }
}

/* RECHERCHE DE FICHIER À LA INTELLIJ : les lettres tapées, dans l'ordre, pas forcément côte à côte (« packj » trouve
   package.json). Une correspondance vaut plus quand ses lettres se suivent, tombent en début de mot (après / . - _
   ou sur une majuscule de camelCase) ou en tête du nom ; un écart coûte un peu. Sans « / » dans la saisie, le NOM du
   fichier est essayé d'abord et prime sur un chemin qui n'y correspond qu'en passant par ses dossiers ; avec « / »,
   c'est le chemin entier (« src/app » trouve src/app/server.js). Les espaces sont ignorés. */
function atlFlou(q, texte) {
  const n = texte.length; const m = q.length;
  if (!m || m > n) return null;
  const bas = texte.toLowerCase();
  let k = 0;
  for (let i = 0; i < n && k < m; i += 1) if (bas[i] === q[k]) k += 1;
  if (k < m) return null;
  const bonus = (i) => {
    if (i === 0) return 10;
    const avant = texte[i - 1];
    if ('/._- '.includes(avant)) return 8;
    if (texte[i] !== bas[i] && avant === bas[i - 1] && /[a-z]/.test(avant)) return 7;   // bosse camelCase
    return 0;
  };
  // meil[j][i] : meilleur score avec q[j] posé sur texte[i] ; prec : où était q[j-1].
  const meil = Array.from({ length: m }, () => new Float64Array(n).fill(-Infinity));
  const prec = Array.from({ length: m }, () => new Int32Array(n).fill(-1));
  for (let j = 0; j < m; j += 1) {
    let mieuxAvant = -Infinity; let ouAvant = -1;   // le meilleur meil[j-1][p] pour p < i - 1, écart compté
    for (let i = j; i < n; i += 1) {
      if (j > 0 && i - 2 >= 0 && meil[j - 1][i - 2] > -Infinity) {
        const v = meil[j - 1][i - 2];
        if (v > mieuxAvant + 0) { mieuxAvant = v; ouAvant = i - 2; }
      }
      if (bas[i] !== q[j]) continue;
      const b = 1 + bonus(i);
      if (j === 0) { meil[j][i] = b - Math.min(i, 20) * 0.05; continue; }
      const suite = meil[j - 1][i - 1] > -Infinity ? meil[j - 1][i - 1] + b + 6 : -Infinity;
      const saut = mieuxAvant > -Infinity ? mieuxAvant + b - Math.min(i - ouAvant - 1, 15) * 0.2 : -Infinity;
      if (suite >= saut && suite > -Infinity) { meil[j][i] = suite; prec[j][i] = i - 1; }
      else if (saut > -Infinity) { meil[j][i] = saut; prec[j][i] = ouAvant; }
    }
  }
  let fin = -1; let score = -Infinity;
  for (let i = 0; i < n; i += 1) if (meil[m - 1][i] > score) { score = meil[m - 1][i]; fin = i; }
  if (fin < 0) return null;
  const pos = [];
  for (let j = m - 1, i = fin; j >= 0; j -= 1) { pos.unshift(i); i = prec[j][i]; }
  return { score, pos };
}

function atlFlouTrier(fichiers, saisie) {
  const q = saisie.replace(/\s+/g, '').toLowerCase();
  if (!q) return [];
  const parChemin = q.includes('/');
  const out = [];
  for (const f of fichiers) {
    const coupe = f.path.lastIndexOf('/') + 1;
    const nom = f.path.slice(coupe);
    let r = parChemin ? null : atlFlou(q, nom);
    if (r) {
      out.push({ f, score: r.score + 30 + (nom.toLowerCase().startsWith(q) ? 20 : 0), pos: r.pos.map((p) => p + coupe) });
      continue;
    }
    r = atlFlou(q, f.path);
    if (r) out.push({ f, score: r.score, pos: r.pos });
  }
  return out.sort((a, b) => b.score - a.score || a.f.path.length - b.f.path.length || a.f.path.localeCompare(b.f.path));
}

// Le nom en clair, son dossier en retrait, les lettres trouvées marquées.
function atlFlouHtml(t) {
  const p = t.f.path; const coupe = p.lastIndexOf('/') + 1;
  const marques = new Set(t.pos);
  const morceau = (de, a) => {
    let h = '';
    for (let i = de; i < a; i += 1) h += marques.has(i) ? `<mark class="atl-flou-mark">${esc(p[i])}</mark>` : esc(p[i]);
    return h;
  };
  return `<span class="atl-flou-nom">${morceau(coupe, p.length)}</span>${coupe ? ` <span class="atl-flou-dossier">${morceau(0, coupe - 1)}</span>` : ''}`;
}

/* DEPUIS MODIFICATIONS, « Voir le fichier entier » : l'onglet Fichiers, ce fichier choisi, son contenu sur le disque.
   Le filtre est vidé et ses dossiers ouverts — sinon il pourrait être choisi sans être visible dans l'arbre —, et la
   liste le fait défiler jusqu'à lui une fois dessinée (`reveler`). « Voir la modification » fait le chemin inverse. */
function atlArbOuvrirFichier(chemin) {
  Object.assign(ATL_ARB, { choisi: chemin, vue: 'contenu', ref: '', q: '', reveler: true });
  const parts = chemin.split('/');
  for (let i = 1; i < parts.length; i += 1) ATL_ARB.dirs[parts.slice(0, i).join('/')] = true;
  atlAllerOnglet('fichiers');
}

function atlArbChoisir(chemin) {
  ATL_ARB.choisi = chemin;
  for (const b of $$('#atlArbre .atl-arb-fichier')) b.classList.toggle('active', b.dataset.arbPath === chemin);
  if (ATL_ARB.vue === 'historique') atlFichReinit({ garderListe: true });
  atlArbDetailRendre();
}

function atlArbDetailRendre() {
  const box = $('#atlArbDetail'); if (!box) return;
  const p = ATL_ARB.choisi;
  if (!p) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.tree-pick'))}</p>`; return; }
  const f = ((ATL.etat && ATL.etat.files) || []).find((x) => x.path === p);
  const vue = ATL_ARB.vue;
  const q = atlQuote(p);
  const onglet = (v, cmd) => `<button type="button" role="tab" data-arb-vue="${v}" class="${vue === v ? 'active' : ''}"${atlBulle(`tree-view-${v}`, cmd)}>${esc(tr(`git.atelier.tree-view.${v}`))}</button>`;
  const geste = !f ? ''
    : f.nature === 'conflit' ? `<button type="button" class="btn btn-sm btn-primary" data-atl-fusion="${esc(p)}"${atlBulle('fus-open', [])}>${esc(tr('git.atelier.fus.merge'))}</button>`
      : `<button type="button" class="btn btn-sm" data-arb-modif="${esc(p)}"${atlBulle('tree-see-change', `git diff HEAD -- ${q}`)}>${svgIco('eye')}<span>${esc(tr('git.atelier.tree-see-change'))}</span></button>`;
  box.innerHTML = `<div class="atl-detail-tete">
      ${f ? `<span class="atl-nat atl-nat-${f.nature}" aria-hidden="true">${ATL_LETTRE[f.nature]}</span>` : ''}
      <button type="button" class="git-cmd-copy" data-copy-txt="${esc(p)}" title="${esc(tr('ui.copy'))}"><code>${esc(p)}</code></button>
      <span class="atl-detail-actions">${geste}</span>
      <div class="segmented atl-fich-vues" role="tablist">
        ${onglet('contenu', ATL_ARB.ref ? `git show ${atlQuote(ATL_ARB.ref)}:${q}` : `cat ${q}`)}
        ${onglet('historique', `git log --follow --branches --remotes --tags HEAD -- ${q}`)}
      </div>
    </div>
    ${vue === 'contenu' ? `<div class="atl-arb-ref">${esc(tr('git.atelier.tree-ref-label'))} ${comboHtml('atl-arb-ref', { value: ATL_ARB.ref, label: ATL_ARB.ref || tr('git.atelier.tree-ref-work'), ph: tr('git.atelier.tree-ref-work') })}</div>
      <div id="atlArbVue">${skeleton(3)}</div>`
    : `<div class="atl-arb-histo"><div class="atl-barre">${atlFichRechercheHtml()}</div><div id="atlLogListe">${skeleton(3)}</div><div id="atlDetail"></div></div>`}`;
  if (vue === 'contenu') {
    wireCombo(box, 'atl-arb-ref', () => [{ value: '', label: tr('git.atelier.tree-ref-work') }]
      .concat(atlBranchesOptions().map((o) => ({ ...o, value: o.value.slice(2) }))));
    atlArbContenu(p);
  } else if (ATL_FICH.chemin === p && ATL_FICH.commits.length) atlFichListeRendre();
  else { atlFichReinit({ garderListe: true }); ATL_FICH.chemin = p; atlFichCharger(); }
}

async function atlArbContenu(chemin) {
  const ref = ATL_ARB.ref;
  let d;
  try { d = await atlGet('contenu', `&path=${encodeURIComponent(chemin)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`); }
  catch (e) { const v = $('#atlArbVue'); if (v) v.innerHTML = errorBox(explainError(e.message)); return; }
  const v = $('#atlArbVue');
  if (!v || ATL_ARB.choisi !== chemin || ATL_ARB.ref !== ref || ATL_ARB.vue !== 'contenu') return;
  const vide = (cle, vars) => `<p class="muted atl-vide">${esc(tr(cle, vars))}</p>`;
  if (d.absent) v.innerHTML = vide(ref ? 'git.atelier.tree-absent-ref' : 'git.atelier.tree-absent', { ref });
  else if (d.sous_module) v.innerHTML = vide('git.atelier.tree-submodule');
  else if (d.trop_gros) v.innerHTML = vide('git.compare.too-big');
  else if (d.binaire) v.innerHTML = vide('git.compare.binary');
  else v.innerHTML = atlCodeHtml(d.texte);
}

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.arbPath) { atlArbChoisir(b.dataset.arbPath); return; }
  if (b.dataset.arbVue) { ATL_ARB.vue = b.dataset.arbVue; atlArbDetailRendre(); return; }
  if (b.dataset.arbModif) { ATL.fichier = b.dataset.arbModif; atlAllerOnglet('modifs'); }
});
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlArbQ') { ATL_ARB.q = e.target.value; atlArbListeRendre(); }
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (!e.target.classList.contains('atl-arb-ref')) return;
  ATL_ARB.ref = e.target.value;
  atlArbDetailRendre();
});
/* Un dossier ouvert à la main se remplit, et l'on retient le geste (capture : `toggle` ne remonte pas). */
$('#atlCorps') && $('#atlCorps').addEventListener('toggle', (e) => {
  const d = e.target.closest && e.target.closest('details[data-arb-dir]');
  if (!d || e.target !== d) return;
  ATL_ARB.dirs[d.dataset.arbDir] = d.open;
  const enfants = $('.tree-children', d);
  const n = ATL_ARB.noeuds.get(d.dataset.arbDir);
  if (d.open && n && !enfants.children.length) enfants.innerHTML = atlArbEnfantsHtml(n, d.dataset.arbDir);
}, true);
