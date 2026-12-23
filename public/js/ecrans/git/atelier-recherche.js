'use strict';
/* Git · Dépôt local → Rechercher : le contenu de tous les fichiers du dépôt ouvert (suivis et nouveaux non ignorés),
 * par `git grep` côté serveur. Texte exact par défaut ; la casse, le mot entier et l'expression régulière se
 * basculent ; un filtre de chemins (`*.js`, `src/`, `!test/`). Les lignes trouvées sont groupées par fichier ; une
 * ligne choisie ouvre le fichier à droite, cette ligne marquée et centrée. La recherche part ~350 ms après la
 * dernière frappe (Entrée la lance tout de suite) ; une réponse en retard sur une frappe plus récente est jetée. */
const ATL_RECH = { q: '', casse: false, mot: false, regex: false, chemin: '', res: null, choisi: null, jeton: 0, minuterie: null };

function atlRechReinit(garder = null) {
  clearTimeout(ATL_RECH.minuterie);
  const g = garder || {};
  Object.assign(ATL_RECH, { q: g.q || '', casse: !!g.casse, mot: !!g.mot, regex: !!g.regex, chemin: g.chemin || '', res: null, choisi: g.choisi || null });
}
// Ce qu'un dépôt garde de sa recherche quand on passe à un autre (atelier-depots.js).
function atlRechVue() {
  return { q: ATL_RECH.q, casse: ATL_RECH.casse, mot: ATL_RECH.mot, regex: ATL_RECH.regex, chemin: ATL_RECH.chemin, choisi: ATL_RECH.choisi };
}

function atlRechCmd() {
  const o = [ATL_RECH.regex ? '-E' : '-F', ATL_RECH.casse ? '' : '-i', ATL_RECH.mot ? '-w' : ''].filter(Boolean).join(' ');
  return `git grep --untracked -I -n ${o} -e ${atlQuote(ATL_RECH.q || '<texte>')}${ATL_RECH.chemin ? ` -- ${ATL_RECH.chemin}` : ''}`;
}

function atlRechRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  const bascule = (cle, libelle) => `<button type="button" class="btn btn-sm btn-ghost atl-rech-opt" data-rech-opt="${cle}" aria-pressed="${ATL_RECH[cle]}"${atlBulle(`search-${cle}`, [])}>${esc(libelle)}</button>`;
  grille.innerHTML = `<div class="atl-liste">
      <div class="atl-barre atl-rech-barre">
        <input type="search" id="atlRechQ" class="search atl-filtre" value="${esc(ATL_RECH.q)}" aria-label="${esc(tr('git.atelier.search.ph'))}" placeholder="${esc(tr('git.atelier.search.ph'))}" />
        ${bascule('casse', 'Aa')}${bascule('mot', tr('git.atelier.search.word'))}${bascule('regex', '.*')}
      </div>
      <input type="text" id="atlRechChemin" class="atl-rech-chemin" value="${esc(ATL_RECH.chemin)}" aria-label="${esc(tr('git.atelier.search.paths'))}" placeholder="${esc(tr('git.atelier.search.paths'))}" />
      <div id="atlRechRes" aria-live="polite"></div>
    </div>
    <div class="atl-detail" id="atlRechDetail"></div>`;
  atlRechResRendre();
  atlRechDetailRendre();
  if (ATL_RECH.q.trim() && !ATL_RECH.res) atlRechLancer();
  const champ = $('#atlRechQ'); if (champ && !ATL_RECH.q) champ.focus();
}

// Le motif de la recherche, pour marquer les occurrences dans les lignes trouvées ; null s'il ne se compile pas ici.
function atlRechMotif() {
  const q = ATL_RECH.q; if (!q) return null;
  let src = ATL_RECH.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (ATL_RECH.mot) src = `(?<![\\w])(?:${src})(?![\\w])`;
  try { return new RegExp(src, ATL_RECH.casse ? 'g' : 'gi'); } catch { return null; }
}
function atlRechMarquer(texte, re) {
  if (!re) return esc(texte);
  let out = ''; let i = 0;
  for (const m of texte.matchAll(re)) {
    if (!m[0]) continue;
    out += esc(texte.slice(i, m.index)) + `<mark class="atl-rech-mark">${esc(m[0])}</mark>`;
    i = m.index + m[0].length;
  }
  return out + esc(texte.slice(i));
}

function atlRechResRendre() {
  const box = $('#atlRechRes'); if (!box) return;
  const r = ATL_RECH.res;
  if (!ATL_RECH.q.trim()) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.search.hint'))}</p>`; return; }
  if (!r) { box.innerHTML = skeleton(4); return; }
  if (r.error) { box.innerHTML = errorBox(r.error); return; }
  if (!r.fichiers.length) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.search.none', { q: r.q }))}</p>`; return; }
  const re = atlRechMotif();
  const ch = ATL_RECH.choisi;
  box.innerHTML = `<p class="muted atl-rech-compte"${atlBulle('search', atlRechCmd())}>${esc(tr('git.atelier.search.count', { n: r.n_lignes, count: r.n_lignes, f: r.n_fichiers }))}</p>`
    + (r.tronque ? `<p class="note atl-rech-tronque">${esc(tr('git.atelier.search.truncated', { n: r.n_lignes }))}</p>` : '')
    + r.fichiers.map((f) => `<div class="atl-rech-fichier">
      <div class="atl-rech-fichier-tete"><code>${esc(f.path)}</code><span class="seg-count">${f.lignes.length}${f.plus ? '+' : ''}</span></div>
      ${f.lignes.map((l) => `<button type="button" class="atl-rech-ligne${ch && ch.path === f.path && ch.n === l.n ? ' active' : ''}" data-rech-path="${esc(f.path)}" data-rech-n="${l.n}">
        <span class="atl-rech-n">${l.n}</span><span class="atl-rech-texte">${atlRechMarquer(l.texte, re)}</span></button>`).join('')}
      ${f.plus ? `<p class="muted atl-rech-plus">${esc(tr('git.atelier.search.more-in-file'))}</p>` : ''}
    </div>`).join('');
}

async function atlRechLancer() {
  clearTimeout(ATL_RECH.minuterie);
  const jeton = ++ATL_RECH.jeton;
  const q = ATL_RECH.q;
  ATL_RECH.res = null;
  atlRechResRendre();
  if (!q.trim()) return;
  const qs = `&q=${encodeURIComponent(q)}&casse=${ATL_RECH.casse ? 1 : 0}&mot=${ATL_RECH.mot ? 1 : 0}&regex=${ATL_RECH.regex ? 1 : 0}&chemin=${encodeURIComponent(ATL_RECH.chemin)}`;
  let r;
  try { r = await atlGet('recherche', qs); } catch (e) { r = { error: explainError(e.message) }; }
  if (jeton !== ATL_RECH.jeton) return;
  ATL_RECH.res = r;
  atlRechResRendre();
}
function atlRechPlusTard() {
  clearTimeout(ATL_RECH.minuterie);
  ATL_RECH.minuterie = setTimeout(atlRechLancer, 350);
}

function atlRechDetailRendre() {
  const box = $('#atlRechDetail'); if (!box) return;
  const ch = ATL_RECH.choisi;
  if (!ch) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.search.pick'))}</p>`; return; }
  box.innerHTML = `<div class="atl-detail-tete">
      <button type="button" class="git-cmd-copy" data-copy-txt="${esc(ch.path)}" title="${esc(tr('ui.copy'))}"><code>${esc(ch.path)}</code></button>
      <span class="muted">${esc(tr('git.atelier.search.line', { n: ch.n }))}</span>
      <span class="atl-detail-actions"><button type="button" class="btn btn-sm" data-rech-fichiers="${esc(ch.path)}">${svgIco('doc')}<span>${esc(tr('git.atelier.search.open-files'))}</span></button></span>
    </div>
    <div id="atlRechVue">${skeleton(3)}</div>`;
  atlRechContenu(ch);
}

async function atlRechContenu(ch) {
  let d;
  try { d = await atlGet('contenu', `&path=${encodeURIComponent(ch.path)}`); }
  catch (e) { const v = $('#atlRechVue'); if (v) v.innerHTML = errorBox(explainError(e.message)); return; }
  const v = $('#atlRechVue');
  if (!v || ATL_RECH.choisi !== ch) return;
  if (d.texte == null) {
    const cle = d.absent ? 'git.atelier.tree-absent' : (d.trop_gros ? 'git.compare.too-big' : 'git.compare.binary');
    v.innerHTML = `<p class="muted atl-vide">${esc(tr(cle, { ref: '' }))}</p>`;
    return;
  }
  v.innerHTML = atlCodeHtml(d.texte);
  // La ligne trouvée : une bande sous le texte, à sa hauteur, puis centrée dans la colonne.
  const texte = $('.atl-fich-texte', v); const num = $('.atl-fich-num', v);
  const cs = getComputedStyle(num);
  const haut = parseFloat(cs.lineHeight) || 18;
  const bande = document.createElement('div');
  bande.className = 'atl-rech-bande';
  bande.dataset.ligne = String(ch.n);
  texte.classList.add('atl-rech-cadre');
  texte.prepend(bande);
  bande.style.top = `${num.offsetTop + parseFloat(cs.paddingTop) + (ch.n - 1) * haut}px`;
  bande.style.height = `${haut}px`;
  bande.scrollIntoView({ block: 'center', inline: 'nearest' });
}

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('#atlGrille')) return;
  const opt = e.target.closest('[data-rech-opt]');
  if (opt) {
    const cle = opt.dataset.rechOpt;
    ATL_RECH[cle] = !ATL_RECH[cle];
    opt.setAttribute('aria-pressed', String(ATL_RECH[cle]));
    atlRechLancer();
    return;
  }
  const ligne = e.target.closest('[data-rech-path]');
  if (ligne) {
    ATL_RECH.choisi = { path: ligne.dataset.rechPath, n: Number(ligne.dataset.rechN) };
    for (const b of $$('#atlRechRes .atl-rech-ligne')) b.classList.toggle('active', b === ligne);
    atlRechDetailRendre();
    return;
  }
  const ouvrir = e.target.closest('[data-rech-fichiers]');
  if (ouvrir) {
    Object.assign(ATL_ARB, { choisi: ouvrir.dataset.rechFichiers, vue: 'contenu', ref: '' });
    atlAllerOnglet('fichiers');
  }
});
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlRechQ') { ATL_RECH.q = e.target.value; atlRechPlusTard(); return; }
  if (e.target.id === 'atlRechChemin') { ATL_RECH.chemin = e.target.value; atlRechPlusTard(); }
});
$('#atlCorps') && $('#atlCorps').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.target.id === 'atlRechQ' || e.target.id === 'atlRechChemin')) { e.preventDefault(); atlRechLancer(); }
});
