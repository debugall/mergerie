'use strict';
/* Git · Dépôt local → Comparer : la copie de travail (ou HEAD) face à une branche locale, distante, ou un tag — le
 * « Compare with Branch… » d'IntelliJ. À gauche l'arbre des fichiers qui diffèrent (dossiers repliables, une lettre
 * par fichier, un filtre), à droite le fichier choisi en deux colonnes alignées : MA version à gauche, LA LEUR à
 * droite (inversables), avec « différence précédente / suivante ». Lecture seule : rien n'est écrit dans le dépôt.
 *
 * Le serveur envoie un diff unifié au contexte ENTIER (`src/git/atelier-comparer.js`, sens `<réf> → moi`) : un `+`
 * est à moi, un `-` à eux. Les deux colonnes s'en déduisent, bloc par bloc. */
const ATL_CMP = { refs: null, ref: '', cote: 'travail', liste: null, fichier: null, filtre: '', replies: new Set(), inverse: false, jeton: 0, changement: -1 };
const ATL_CMP_LETTRE = { modifie: 'M', ajoute: 'A', renomme: 'R', supprime: 'D' };

// `garder` : la comparaison que ce dépôt montrait quand on l'a quitté (`atlCmpVue`) ; sinon la référence retenue.
function atlCmpReinit(garder = null) {
  const memo = garder || (atlMemo().cmp || {})[atlCle(ATL.rootId, ATL.projet)] || {};
  Object.assign(ATL_CMP, { refs: null, ref: memo.ref || '', cote: memo.cote || 'travail', liste: null, fichier: memo.fichier || null,
    filtre: memo.filtre || '', replies: new Set(memo.replies || []), inverse: !!memo.inverse, changement: -1 });
}
function atlCmpVue() {
  return { ref: ATL_CMP.ref, cote: ATL_CMP.cote, fichier: ATL_CMP.fichier, filtre: ATL_CMP.filtre, replies: [...ATL_CMP.replies], inverse: ATL_CMP.inverse };
}
function atlCmpMemoriser() {
  const tous = atlMemo().cmp || {};
  tous[atlCle(ATL.rootId, ATL.projet)] = { ref: ATL_CMP.ref, cote: ATL_CMP.cote };
  atlMemoriser({ cmp: tous });
}
const atlCmpQs = (extra = '') => `&ref=${encodeURIComponent(ATL_CMP.ref)}&cote=${ATL_CMP.cote}${extra}`;
const atlCmpNomRef = () => (ATL_CMP.ref || '').replace(/^refs\/(heads|remotes|tags)\//, '');
const atlCmpCmd = () => `git diff --name-status -M ${atlQuote(atlCmpNomRef() || '<ref>')}${ATL_CMP.cote === 'head' ? ' HEAD' : ''}`;

async function atlCmpOptions() {
  if (!ATL_CMP.refs) ATL_CMP.refs = (await atlGet('comparer/refs')).refs;
  return ATL_CMP.refs.map((r) => ({ value: r.ref, label: r.nom, hint: tr(`git.atelier.cmp.kind.${r.genre}`) }));
}

function atlCmpRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  const seg = (cle) => `<button type="button" data-atl-cmp-cote="${cle}" class="${ATL_CMP.cote === cle ? 'active' : ''}" aria-pressed="${ATL_CMP.cote === cle}">${esc(tr(`git.atelier.cmp.side.${cle}`))}</button>`;
  grille.innerHTML = `<div class="atl-liste">
      <div class="atl-cmp-choix">
        <label class="atl-cmp-ref"><span>${esc(tr('git.atelier.cmp.with'))}</span>
          <span${atlBulle('cmp-run', atlCmpCmd())} id="atlCmpRefBox">${comboHtml('atl-cmp-ref', { value: ATL_CMP.ref, label: atlCmpNomRef(), ph: tr('git.atelier.cmp.ref-ph') })}</span></label>
        <div class="segmented atl-cmp-cote" role="group" aria-label="${esc(tr('git.atelier.cmp.mine'))}">${seg('travail')}${seg('head')}</div>
      </div>
      <div class="atl-barre">
        <input type="search" class="search atl-filtre" id="atlCmpFiltre" value="${esc(ATL_CMP.filtre)}" aria-label="${esc(tr('git.atelier.filter'))}" placeholder="${esc(tr('git.atelier.filter'))}" />
        <span class="muted" id="atlCmpCompte"></span>
      </div>
      <div id="atlCmpArbre" class="atl-cmp-arbre"></div>
    </div>
    <div class="atl-detail" id="atlCmpDetail"><p class="muted atl-vide">${esc(tr(ATL_CMP.ref ? 'git.atelier.pick-file' : 'git.atelier.cmp.pick-ref'))}</p></div>`;
  wireCombo(grille, 'atl-cmp-ref', atlCmpOptions);
  if (ATL_CMP.ref) atlCmpCharger(); else atlCmpListeRendre();
}

async function atlCmpCharger() {
  const jeton = ++ATL_CMP.jeton;
  const box = $('#atlCmpArbre'); if (box && !ATL_CMP.liste) box.innerHTML = skeleton(4);
  let d;
  try { d = await atlGet('comparer', atlCmpQs()); }
  catch (e) { if (jeton === ATL_CMP.jeton && $('#atlCmpArbre')) $('#atlCmpArbre').innerHTML = errorBox(explainError(e.message)); return; }
  if (jeton !== ATL_CMP.jeton || ATL.onglet !== 'comparer') return;
  ATL_CMP.liste = d;
  if (ATL_CMP.fichier && !d.fichiers.some((f) => f.path === ATL_CMP.fichier)) ATL_CMP.fichier = null;
  atlCmpListeRendre();
  if (ATL_CMP.fichier) atlCmpOuvrir(ATL_CMP.fichier);
}

/* L'ARBRE : les dossiers des fichiers qui diffèrent, repliables (un dossier replié garde ses lignes dans le DOM,
   masquées : le filtre et le compte restent justes). Un dossier à un seul sous-dossier se fond avec lui. */
function atlCmpListeRendre() {
  const box = $('#atlCmpArbre'); if (!box) return;
  const d = ATL_CMP.liste;
  if (!ATL_CMP.ref) { box.innerHTML = ''; atlCmpCompter(); return; }
  if (!d) return;
  if (!d.fichiers.length) {
    box.innerHTML = emptyState({ icon: 'check', title: esc(tr('git.atelier.cmp.same')), text: esc(tr('git.atelier.cmp.same-text', { ref: atlCmpNomRef() })) });
    atlCmpCompter();
    return;
  }
  const lignes = [];
  const parNom = (a, b) => a.localeCompare(b);
  const descendre = (n, chemin, prof) => {
    for (const nom of [...n.dossiers.keys()].sort(parNom)) {
      let sous = n.dossiers.get(nom);
      let libelle = nom;
      while (!sous.fichiers.length && sous.dossiers.size === 1) {
        const [suite, enfant] = [...sous.dossiers.entries()][0];
        libelle += `/${suite}`;
        sous = enfant;
      }
      const plein = chemin ? `${chemin}/${libelle}` : libelle;
      const replie = ATL_CMP.replies.has(plein);
      lignes.push(`<li class="atl-cmp-dossier" data-dossier="${esc(plein)}" style="--atl-prof:${prof}">
        <button type="button" class="atl-cmp-plier" data-atl-cmp-plier="${esc(plein)}" aria-expanded="${!replie}" title="${esc(plein)}">
          <span class="atl-cmp-chevron" aria-hidden="true">${replie ? '▸' : '▾'}</span>${svgIco('folder')}<code>${esc(libelle)}</code>
          <span class="muted atl-dossier-n"></span></button>
      </li>`);
      descendre(sous, plein, prof + 1);
    }
    for (const f of [...n.fichiers].sort((a, b) => parNom(a.path, b.path))) {
      const titre = f.orig ? `${f.orig} → ${f.path}` : f.path;
      lignes.push(`<li class="atl-cmp-fichier${ATL_CMP.fichier === f.path ? ' active' : ''}" data-path="${esc(f.path)}" style="--atl-prof:${prof}">
        <button type="button" class="atl-cmp-ouvrir" data-atl-cmp-ouvrir="${esc(f.path)}" title="${esc(titre)}">
          <span class="atl-nat atl-nat-${f.nature}" aria-hidden="true">${ATL_CMP_LETTRE[f.nature] || 'M'}</span><code>${esc(f.path.split('/').pop())}</code>
          ${f.orig ? `<span class="muted atl-cmp-orig">← ${esc(f.orig.split('/').pop())}</span>` : ''}</button>
      </li>`);
    }
  };
  descendre(atlArbreDossiers(d.fichiers), '', 0);
  box.innerHTML = `${d.tronque ? `<p class="converge-note">${svgIco('alert')} <span>${esc(tr('git.atelier.truncated'))}</span></p>` : ''}
    <ul class="atl-fichiers atl-cmp-liste" role="tree" aria-label="${esc(tr('git.atelier.tab.compare'))}">${lignes.join('')}</ul>
    <p class="muted atl-rien" id="atlCmpRien" hidden>${esc(tr('git.atelier.no-match'))}</p>`;
  atlCmpFiltrer();
}

// Le filtre MASQUE des lignes ; un dossier replié masque aussi ses descendants, sans les retirer du compte.
function atlCmpFiltrer() {
  const q = ATL_CMP.filtre.trim().toLowerCase();
  const fichiers = $$('#atlCmpArbre .atl-cmp-fichier');
  const replie = (p) => [...ATL_CMP.replies].some((d) => p.startsWith(`${d}/`));
  let visibles = 0;
  for (const li of fichiers) {
    const passe = !q || li.dataset.path.toLowerCase().includes(q);
    li.dataset.passe = passe ? '1' : '';
    if (passe) visibles += 1;
    li.hidden = !passe || replie(li.dataset.path);
  }
  for (const li of $$('#atlCmpArbre .atl-cmp-dossier')) {
    const n = fichiers.filter((f) => f.dataset.passe && f.dataset.path.startsWith(`${li.dataset.dossier}/`)).length;
    li.hidden = n === 0 || replie(li.dataset.dossier);
    const c = li.querySelector('.atl-dossier-n'); if (c) c.textContent = n ? String(n) : '';
  }
  const rien = $('#atlCmpRien'); if (rien) rien.hidden = visibles > 0 || !fichiers.length;
  atlCmpCompter(visibles);
}
function atlCmpCompter(visibles) {
  const el = $('#atlCmpCompte'); if (!el) return;
  const n = ATL_CMP.liste && ATL_CMP.ref ? ATL_CMP.liste.fichiers.length : null;
  el.textContent = n == null ? '' : (visibles != null && visibles !== n ? tr('git.atelier.cmp.count-of', { n: visibles, total: n })
    : tr('git.atelier.cmp.count', { n, count: n }));
}

/* ---------- Le fichier, côte à côte ---------- */

/* Les lignes du diff unifié (`<réf> → moi`) en rangées de deux colonnes. Contexte : les deux côtés. Un bloc de `-`
   et de `+` contigus se pose en face à face — modifiées sur la longueur commune, puis seules d'un côté. */
function atlCmpRangees(diff) {
  const rangees = [];
  let nMoi = 0; let nEux = 0; let moins = []; let plus = [];
  const vider = () => {
    const n = Math.max(moins.length, plus.length);
    for (let i = 0; i < n; i += 1) {
      const m = plus[i]; const e = moins[i];
      rangees.push({ genre: m != null && e != null ? 'mod' : m != null ? 'moi' : 'eux', debut: i === 0, moi: m != null ? { n: ++nMoi, t: m } : null, eux: e != null ? { n: ++nEux, t: e } : null });
    }
    moins = []; plus = [];
  };
  let dansHunk = false;
  for (const l of String(diff || '').split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) { vider(); nEux = Number(h[1]) - 1; nMoi = Number(h[2]) - 1; dansHunk = true; continue; }
    if (!dansHunk || l.startsWith('\\')) continue;
    if (l.startsWith('-')) { moins.push(l.slice(1)); continue; }
    if (l.startsWith('+')) { plus.push(l.slice(1)); continue; }
    vider();
    if (l === '' ) continue;
    const t = l.slice(1);
    rangees.push({ genre: 'egal', moi: { n: ++nMoi, t }, eux: { n: ++nEux, t } });
  }
  vider();
  return rangees;
}

function atlCmpTableHtml(rangees) {
  let k = -1;
  const cellule = (c, cote) => (c ? `<td class="atl-cmp-n">${c.n}</td><td class="atl-cmp-c atl-cmp-${cote}">${esc(c.t)}</td>` : '<td class="atl-cmp-n"></td><td class="atl-cmp-c atl-cmp-vide"></td>');
  const corps = rangees.map((r) => {
    const marque = r.genre !== 'egal' && r.debut ? ` data-atl-cmp-chg="${++k}"` : '';
    const [g, d] = ATL_CMP.inverse ? [r.eux, r.moi] : [r.moi, r.eux];
    // Une ligne seulement chez moi est verte, seulement chez eux rouge — de quelque côté qu'on les pose.
    return `<tr class="atl-cmp-r atl-cmp-${r.genre}"${marque}>${cellule(g, 'g')}${cellule(d, 'd')}</tr>`;
  }).join('');
  return { html: `<table class="atl-cmp-table"><tbody>${corps}</tbody></table>`, changements: k + 1 };
}

async function atlCmpOuvrir(chemin) {
  ATL_CMP.fichier = chemin; ATL_CMP.changement = -1;
  for (const li of $$('#atlCmpArbre .atl-cmp-fichier')) li.classList.toggle('active', li.dataset.path === chemin);
  const box = $('#atlCmpDetail'); if (!box) return;
  const f = ((ATL_CMP.liste && ATL_CMP.liste.fichiers) || []).find((x) => x.path === chemin);
  if (!f) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.pick-file'))}</p>`; return; }
  box.innerHTML = skeleton(3);
  let d;
  try { d = await atlGet('comparer/diff', atlCmpQs(`&path=${encodeURIComponent(chemin)}`)); }
  catch (e) { if (ATL_CMP.fichier === chemin) box.innerHTML = errorBox(explainError(e.message)); return; }
  if (ATL_CMP.fichier !== chemin || !$('#atlCmpDetail')) return;
  ATL_CMP.detail = d;
  atlCmpDetailRendre();
}

function atlCmpDetailRendre() {
  const box = $('#atlCmpDetail'); const d = ATL_CMP.detail; if (!box || !d) return;
  const moi = tr(`git.atelier.cmp.side.${ATL_CMP.cote}`);
  const eux = atlCmpNomRef();
  const [gauche, droite] = ATL_CMP.inverse ? [eux, moi] : [moi, eux];
  let corps; let changements = 0;
  if (d.trop_gros) corps = `<p class="muted atl-vide">${esc(tr('git.compare.too-big'))}</p>`;
  else if (d.binaire) corps = `<p class="muted atl-vide">${esc(tr('git.compare.binary'))}</p>`;
  else {
    const t = atlCmpTableHtml(atlCmpRangees(d.diff));
    corps = (d.sous_module ? `<p class="converge-note">${svgIco('info')} <span>${esc(tr('git.atelier.cmp.submodule'))}</span></p>` : '') + t.html;
    changements = t.changements;
  }
  box.innerHTML = `<div class="atl-detail-tete">
      <button type="button" class="git-cmd-copy" data-copy-txt="${esc(d.path)}" title="${esc(tr('ui.copy'))}"><code>${esc(d.orig ? `${d.orig} → ${d.path}` : d.path)}</code></button>
      <span class="atl-nat atl-nat-${d.nature}">${esc(tr(`git.atelier.nature-one.${d.nature}`))}</span>
      <span class="atl-detail-actions">
        <span class="muted" id="atlCmpPos">${esc(tr('git.atelier.cmp.changes', { n: changements, count: changements }))}</span>
        <button type="button" class="btn btn-sm btn-ghost" id="atlCmpPrec" ${changements ? '' : 'disabled'} aria-label="${esc(tr('git.atelier.cmp.prev'))}" title="${esc(tr('git.atelier.cmp.prev'))}">↑</button>
        <button type="button" class="btn btn-sm btn-ghost" id="atlCmpSuiv" ${changements ? '' : 'disabled'} aria-label="${esc(tr('git.atelier.cmp.next'))}" title="${esc(tr('git.atelier.cmp.next'))}">↓</button>
        <button type="button" class="btn btn-sm" id="atlCmpInverser" aria-pressed="${ATL_CMP.inverse}">⇄ <span>${esc(tr('git.atelier.cmp.swap'))}</span></button>
      </span>
    </div>
    <div class="atl-cmp-entetes"><span>${esc(gauche)}</span><span>${esc(droite)}</span></div>
    <div class="atl-cmp-vue" id="atlCmpVue">${corps}</div>`;
  ATL_CMP.nChangements = changements;
}

function atlCmpAller(sens) {
  const n = ATL_CMP.nChangements || 0; if (!n) return;
  ATL_CMP.changement = ATL_CMP.changement < 0 ? (sens > 0 ? 0 : n - 1) : (ATL_CMP.changement + sens + n) % n;
  const tr0 = $(`#atlCmpVue [data-atl-cmp-chg="${ATL_CMP.changement}"]`); if (!tr0) return;
  for (const x of $$('#atlCmpVue .atl-cmp-courant')) x.classList.remove('atl-cmp-courant');
  tr0.classList.add('atl-cmp-courant');
  tr0.scrollIntoView({ block: 'center' });
  const pos = $('#atlCmpPos'); if (pos) pos.textContent = tr('git.atelier.cmp.change-at', { i: ATL_CMP.changement + 1, n });
}

/* ---------- Écouteurs ---------- */

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  if (ATL.onglet !== 'comparer') return;
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.atlCmpCote) {
    if (b.dataset.atlCmpCote === ATL_CMP.cote) return;
    ATL_CMP.cote = b.dataset.atlCmpCote; ATL_CMP.liste = null; atlCmpMemoriser(); atlCmpRendre();
    return;
  }
  if (b.dataset.atlCmpPlier) {
    const p = b.dataset.atlCmpPlier;
    if (ATL_CMP.replies.has(p)) ATL_CMP.replies.delete(p); else ATL_CMP.replies.add(p);
    b.setAttribute('aria-expanded', String(!ATL_CMP.replies.has(p)));
    b.querySelector('.atl-cmp-chevron').textContent = ATL_CMP.replies.has(p) ? '▸' : '▾';
    atlCmpFiltrer();
    return;
  }
  if (b.dataset.atlCmpOuvrir) { atlCmpOuvrir(b.dataset.atlCmpOuvrir); return; }
  if (b.id === 'atlCmpInverser') { ATL_CMP.inverse = !ATL_CMP.inverse; atlCmpDetailRendre(); return; }
  if (b.id === 'atlCmpPrec') { atlCmpAller(-1); return; }
  if (b.id === 'atlCmpSuiv') atlCmpAller(1);
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (!e.target.classList.contains('atl-cmp-ref')) return;
  ATL_CMP.ref = e.target.value; ATL_CMP.liste = null; ATL_CMP.fichier = null;
  atlCmpMemoriser();
  const boite = $('#atlCmpRefBox'); if (boite) majTip(boite, boite.dataset.tip, atlCmpCmd());
  const detail = $('#atlCmpDetail'); if (detail) detail.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.pick-file'))}</p>`;
  atlCmpCharger();
});
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlCmpFiltre') { ATL_CMP.filtre = e.target.value; atlCmpFiltrer(); }
});
