'use strict';
/* Chronologie des branches et des tags d'un dépôt (Git → Explorateur), au-dessus du tableau.

   Le tableau dit l'état de chaque branche ; il ne dit pas QUAND. La frise met les branches sur
   un même axe de temps : une barre de la création de la branche (son premier commit propre, ou
   l'ouverture de sa merge request) à son merge ou à son dernier commit, et les tags en repères
   verticaux. La branche par défaut est en tête, les autres par dernier commit, le plus récent
   d'abord — le même ordre que le tableau dessous. */

const GIT_FRISE_PERIODES = [1, 3, 6, 12];
const GIT_FRISE_MEMO = 'mergerie_git_frise_mois';
const GIT_FRISE_MAX = 15;          // au-delà, « + N autres branches » : la frise ne doit pas repousser le tableau
const GIT_FRISE_INACTIVE_J = 90;   // même seuil que l'icône ⚠ du tableau

function gitFriseMoisMemo() {
  let m = 6;
  try { m = Number(localStorage.getItem(GIT_FRISE_MEMO)) || 6; } catch { /* stockage indisponible */ }
  return GIT_FRISE_PERIODES.includes(m) ? m : 6;
}

const gitFriseT = (iso) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };

/* Graduations : une par semaine sur un mois, une par mois au-delà. */
function gitFriseGraduations(t0, t1, mois) {
  const out = [];
  const d = new Date(t0);
  d.setHours(0, 0, 0, 0);
  if (mois <= 1) {
    d.setDate(d.getDate() + ((8 - d.getDay()) % 7));   // lundi suivant
    for (; d.getTime() < t1; d.setDate(d.getDate() + 7)) {
      out.push({ t: d.getTime(), txt: d.toLocaleDateString(I18Nrt.currentLocale(), { day: '2-digit', month: '2-digit' }) });
    }
  } else {
    d.setDate(1); d.setMonth(d.getMonth() + 1);
    for (; d.getTime() < t1; d.setMonth(d.getMonth() + 1)) {
      out.push({ t: d.getTime(), txt: d.toLocaleDateString(I18Nrt.currentLocale(), { month: 'short' }) });
    }
  }
  return out;
}

/* Une branche → son intervalle sur l'axe. Elle finit à son dernier commit ou à son merge, le plus
   tardif des deux : `develop` mergée dans `main` puis qui continue vit jusqu'à son dernier commit.
   Sans date de début connue (rien en propre, avance rapide), la barre se réduit à sa fin : un
   point plutôt qu'une durée inventée. */
function gitFriseIntervalle(b) {
  const fin = Math.max(gitFriseT(b.merged_at) || 0, gitFriseT(b.committed_date) || 0) || null;
  if (fin == null) return null;
  const debut = Math.min(gitFriseT(b.started_at) || fin, fin);
  return { debut, fin };
}

function gitFriseLignes(d, t0) {
  const autres = d.branches.filter((b) => !b.default)
    .map((b) => ({ b, iv: gitFriseIntervalle(b) }))
    .filter((x) => x.iv && x.iv.fin >= t0)
    .sort((a, z) => (gitFriseT(z.b.committed_date) || 0) - (gitFriseT(a.b.committed_date) || 0));
  const defaut = d.branches.find((b) => b.default);
  return defaut ? [{ b: defaut, iv: null }, ...autres] : autres;
}

/* Mergée ET finie : rien n'a été commité après son dernier merge. Sinon elle vit encore — une
   branche longue (`develop`) se merge régulièrement sans s'arrêter ; une minute de marge pour le
   sommet mergé, daté juste avant le merge. */
function gitFriseFinie(b) {
  if (!b.merged_into) return false;
  const m = gitFriseT(b.merged_at);
  const c = gitFriseT(b.committed_date);
  return m == null || c == null || c <= m + 60000;
}

/* Le nom d'une branche, qui passe à la ligne : de préférence après un `/` ou un `-`
   (`feature/PROJ-1234-…`), n'importe où en dernier recours (CSS). */
const gitFriseNomHtml = (nom) => `<div class="git-frise-nom"><code>${esc(nom).replace(/([/_-])/g, '$1<wbr>')}</code></div>`;

/* Ce qu'on sait d'une branche, une ligne par fait : la bulle au survol et la popup au clic. */
function gitFriseInfosBranche(b, iv, inactive) {
  return [
    tr('git.frise.debut', { date: fmtDateHour(new Date(iv.debut).toISOString()) }),
    tr('git.frise.dernier', { date: b.committed_date ? fmtDateHour(b.committed_date) : '—' }) + (b.author ? ' · ' + b.author : ''),
    b.merged_into ? tr('git.frise.mergee', { cible: b.merged_into, date: b.merged_at ? fmtDateHour(b.merged_at) : '—' }) + (b.merged_mr ? ' (!' + b.merged_mr.iid + ')' : '') : '',
    b.open_mr ? tr('git.frise.mr-ouverte', { iid: b.open_mr.iid }) : '',
    inactive ? tr('git.frise.inactive', { n: GIT_FRISE_INACTIVE_J }) : '',
  ].filter(Boolean);
}

function gitFriseInfosTag(tg) {
  return [
    tr('git.frise.tag-pose', { date: tg.committed_date ? fmtDateHour(tg.committed_date) : '—' }) + (tg.author ? ' · ' + tg.author : ''),
    (tg.message || '').split('\n')[0].slice(0, 80),
    tg.branches && tg.branches.length ? tr('git.frise.tag-branches', { list: tg.branches.slice(0, 4).join(', ') + (tg.branches.length > 4 ? '…' : '') }) : '',
  ].filter(Boolean);
}

function gitFriseHtml(d, mois) {
  const t1 = Date.now();
  const debut = new Date(t1); debut.setMonth(debut.getMonth() - mois);
  const t0 = debut.getTime();
  const pct = (t) => (Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) * 100).toFixed(2) + '%';
  const lignes = gitFriseLignes(d, t0);
  const tags = (d.tags || []).filter((tg) => { const t = gitFriseT(tg.committed_date); return t != null && t >= t0 && t <= t1; });
  // Chaque tag porte son nom ; `gitFriseEtaler` décide, en pixels, lesquels ont la place de l'afficher.

  const periodes = GIT_FRISE_PERIODES.map((m) => `<button type="button" class="btn btn-sm${m === mois ? ' is-actif' : ''}" data-frise-mois="${m}" aria-pressed="${m === mois}">${esc(tr('git.frise.mois', { n: m, count: m }))}</button>`).join('');
  const graduations = gitFriseGraduations(t0, t1, mois).map((g) => `<span class="git-frise-grad" style="left:${pct(g.t)}">${esc(g.txt)}</span>`).join('');
  const reperes = tags.map((tg) => `<span class="git-frise-repere" style="left:${pct(gitFriseT(tg.committed_date))}"></span>`).join('');

  /* CHAQUE TAG SUR LA LIGNE DE LA BRANCHE OÙ IL A ÉTÉ POSÉ (`branche`, calculée par le serveur) — tous allaient sur
     la branche par défaut. Sans branche connue, ou sur une branche que la frise ne montre pas : la branche par défaut. */
  const montrees = new Set(lignes.map(({ b }) => b.name));
  const ligneDu = (tg) => (tg.branche && montrees.has(tg.branche) ? tg.branche : (lignes.find(({ b }) => b.default) || {}).b?.name);
  const losangesDe = (nom) => tags.filter((tg) => ligneDu(tg) === nom).map((tg) => `<button type="button" class="git-frise-tag" data-frise-tag="${esc(tg.name)}" style="left:${pct(gitFriseT(tg.committed_date))}" data-pct="${pct(gitFriseT(tg.committed_date))}" data-t="${gitFriseT(tg.committed_date)}" title="${esc(tg.name + ' · ' + fmtDateHour(tg.committed_date))}">◆<span class="git-frise-tag-nom">${esc(tg.name)}</span></button>`).join('');

  let defaut = '';
  const corps = lignes.map(({ b, iv }, i) => {
    if (b.default) {
      const losanges = losangesDe(b.name);
      defaut = `<div class="git-frise-ligne is-defaut" data-frise-branche="${esc(b.name)}">`
        + gitFriseNomHtml(b.name)
        /* L'AXE EST UNE BARRE comme les autres (même popup : tag sur sa pointe, récupérer des modifications) ; il
           restait un trait inerte. Sous les losanges, qui gardent leur clic. */
        + `<div class="git-frise-piste"><button type="button" class="git-frise-barre git-frise-axe-defaut" title="${esc(b.name)}" aria-label="${esc(b.name)}"></button>${losanges}</div></div>`;
      return '';
    }
    const mergee = gitFriseFinie(b);
    const inactive = !mergee && (t1 - (gitFriseT(b.committed_date) || t1)) > GIT_FRISE_INACTIVE_J * 86400000;
    // Vivante après un merge : une encoche marque le dernier merge sur sa barre.
    const tMerge = !mergee && b.merged_into ? gitFriseT(b.merged_at) : null;
    const encoche = tMerge != null && tMerge >= t0
      ? `<span class="git-frise-encoche" style="left:${pct(tMerge)}" title="${esc(tr('git.frise.mergee', { cible: b.merged_into, date: fmtDateHour(b.merged_at) }) + (b.merged_mr ? ' (!' + b.merged_mr.iid + ')' : ''))}"></span>` : '';
    const etat = mergee ? 'is-mergee' : (inactive ? 'is-inactive' : 'is-active');
    const bulle = [b.name, ...gitFriseInfosBranche(b, iv, inactive)].join('\n');
    const largeur = `calc(${pct(iv.fin)} - ${pct(iv.debut)})`;
    const fin = mergee
      ? `<span class="git-frise-fin" style="left:${pct(iv.fin)}">→ ${esc(b.merged_into)}${b.merged_mr ? ' !' + b.merged_mr.iid : ''}</span>`
      : (b.open_mr ? `<span class="git-frise-fin" style="left:${pct(iv.fin)}">!${b.open_mr.iid}</span>` : '');
    const sesTags = losangesDe(b.name);
    return `<div class="git-frise-ligne ${etat}${sesTags ? ' a-tags' : ''}" data-frise-branche="${esc(b.name)}" data-frise-rang="${i}" data-frise-inactive="${inactive ? 1 : 0}">`
      + gitFriseNomHtml(b.name)
      + `<div class="git-frise-piste"><button type="button" class="git-frise-barre" style="left:${pct(iv.debut)};width:max(6px, ${largeur})" title="${esc(bulle)}" aria-label="${esc(bulle)}"></button>${encoche}${fin}${sesTags}</div></div>`;
  }).join('');

  return `<div class="git-frise-tete"><strong>${esc(tr('git.frise.titre'))}</strong>`
    + `<span class="git-frise-periodes" role="group" aria-label="${esc(tr('git.frise.periode'))}">${periodes}</span>`
    + `<span class="git-frise-legende muted"><span class="git-frise-lg is-active"></span>${esc(tr('git.frise.lg.active'))}`
    + `<span class="git-frise-lg is-mergee"></span>${esc(tr('git.frise.lg.mergee'))}`
    + `<span class="git-frise-lg is-inactive"></span>${esc(tr('git.frise.lg.inactive'))}`
    + `<span class="git-frise-lg-tag">◆</span>${esc(tr('git.frise.lg.tag'))}</span></div>`
    + `<div class="git-frise-grille"><div class="git-frise-ligne git-frise-axe"><div class="git-frise-nom"></div><div class="git-frise-piste">${graduations}<span class="git-frise-auj" title="${esc(tr('git.frise.aujourdhui'))}"></span></div></div>`
    /* Les repères des tags vivent dans le bloc des AUTRES branches : ils partent sous la branche
       par défaut quelle que soit sa hauteur (un nom long passe à la ligne). */
    + `${defaut}<div class="git-frise-corps"><div class="git-frise-reperes">${reperes}</div>${corps}</div></div>`
    + `<p class="muted git-frise-vide" hidden>${esc(tr('git.frise.vide'))}</p>`
    + '<button type="button" class="btn btn-sm btn-ghost git-frise-plus" hidden></button>';
}

/* Ce qui se voit : le filtre du tableau s'applique aussi ici ; sans filtre, les GIT_FRISE_MAX
   premières branches tant qu'on n'a pas demandé la suite. La branche par défaut reste. */
function gitFriseAppliquer(frise) {
  const q = frise.dataset.q || '';
  const tout = frise.dataset.tout === '1';
  let rang = 0; let masquees = 0; let vues = 0;
  for (const l of $$('.git-frise-ligne[data-frise-branche]', frise)) {
    if (l.classList.contains('is-defaut')) continue;
    const hit = !q || l.dataset.friseBranche.toLowerCase().includes(q);
    rang += hit ? 1 : 0;
    const voir = hit && (q || tout || rang <= GIT_FRISE_MAX);
    l.hidden = !voir;
    if (hit && !voir) masquees += 1;
    if (voir) vues += 1;
  }
  const plus = $('.git-frise-plus', frise);
  plus.hidden = !masquees;
  plus.textContent = tr('git.frise.plus', { n: masquees, count: masquees });
  $('.git-frise-vide', frise).hidden = vues > 0 || masquees > 0;
  gitFriseEtaler(frise);
  // La largeur change (fenêtre, panneau) : les tags se rangent à nouveau.
  if (!frise.gitFriseObs && window.ResizeObserver) {
    let largeur = 0;
    frise.gitFriseObs = new ResizeObserver(() => {
      if (frise.clientWidth === largeur) return;
      largeur = frise.clientWidth;
      gitFriseEtaler(frise);
    });
    frise.gitFriseObs.observe(frise);
  }
}

/* DEUX TAGS PROCHES NE SE COUVRENT PLUS. Mesuré en pixels, ligne par ligne, après le rendu :
   — les losanges trop serrés s'écartent, groupés autour de leur date moyenne (à cette échelle, quelques
     pixels ne disent rien du temps ; le survol donne l'heure exacte) ;
   — les noms se posent du plus récent au plus ancien — c'est la dernière version qu'on cherche — sur un
     premier étage, sinon sur un second, sinon pas du tout : le losange reste, le nom passe au survol. */
const GIT_FRISE_ECART = 13;   // px entre deux losanges
function gitFriseEtaler(frise) {
  for (const piste of $$('.git-frise-ligne:not([hidden]) .git-frise-piste', frise)) {
    const tags = $$('.git-frise-tag', piste);
    const ligne = piste.closest('.git-frise-ligne');
    if (!tags.length) continue;
    const W = piste.clientWidth;
    if (!W) continue;
    // Les losanges : des groupes trop serrés, centrés sur leur moyenne, fusionnés tant qu'ils se touchent.
    const pts = tags.map((el) => ({ el, x: (parseFloat(el.dataset.pct) / 100) * W, t: Number(el.dataset.t) })).sort((a, b) => a.x - b.x);
    let groupes = pts.map((p) => ({ pts: [p], centre: p.x }));
    const debutDe = (g) => Math.max(0, Math.min(W - (g.pts.length - 1) * GIT_FRISE_ECART, g.centre - ((g.pts.length - 1) * GIT_FRISE_ECART) / 2));
    for (let change = true; change;) {
      change = false;
      for (let i = 0; i < groupes.length - 1; i += 1) {
        const a = groupes[i]; const b = groupes[i + 1];
        if (debutDe(a) + (a.pts.length - 1) * GIT_FRISE_ECART + GIT_FRISE_ECART > debutDe(b)) {
          const tous = [...a.pts, ...b.pts];
          groupes.splice(i, 2, { pts: tous, centre: tous.reduce((s, p) => s + p.x, 0) / tous.length });
          change = true;
          break;
        }
      }
    }
    for (const g of groupes) {
      const d0 = debutDe(g);
      g.pts.forEach((p, k) => { p.pos = d0 + k * GIT_FRISE_ECART; p.el.style.left = `${p.pos.toFixed(1)}px`; });
    }
    // Les noms : deux étages, le plus récent d'abord.
    const etages = [[], []];
    let haut = false;
    for (const p of pts.slice().sort((a, b) => b.t - a.t)) {
      const nom = $('.git-frise-tag-nom', p.el);
      nom.classList.remove('is-haut', 'is-cache');
      const w = nom.offsetWidth;
      // Le nom est centré sur son losange, mais ne sort pas de la piste.
      const g = Math.max(0, Math.min(W - w, p.pos - w / 2));
      nom.style.setProperty('--decale', `${(g - (p.pos - w / 2)).toFixed(1)}px`);
      const libre = (et) => etages[et].every(([a, b]) => g + w + 4 <= a || g >= b + 4);
      const et = libre(0) ? 0 : (libre(1) ? 1 : -1);
      if (et < 0) { nom.classList.add('is-cache'); continue; }
      etages[et].push([g, g + w]);
      if (et === 1) { nom.classList.add('is-haut'); haut = true; }
    }
    ligne.classList.toggle('a-tags-2', haut);
  }
}

function gitFriseFiltrer(box, q) {
  const frise = $('.git-frise', box);
  if (!frise) return;
  frise.dataset.q = q;
  gitFriseAppliquer(frise);
}

/* LA POPUP D'UNE BARRE OU D'UN TAG : ce qu'on en sait, et les gestes — voir la ligne du tableau,
   supprimer. Une seule ouverte à la fois ; un clic ailleurs ou Échap la ferme. */
const GIT_FRISE_DEDANS = '.git-frise-pop, .git-frise-barre, .git-frise-tag, .modal, .combo-options';
/* Où le geste a COMMENCÉ. Choisir une branche dans le combo de la popup ferme sa liste dès le `mousedown` : le
   `mouseup` tombe alors sur la frise dessous, et le `click` part de leur ancêtre commun, hors de la popup — qui
   se fermait au moment même où l'on choisissait. Un clic commencé dedans n'est pas un clic ailleurs. */
let gitFriseClicDedans = false;
document.addEventListener('mousedown', (e) => { gitFriseClicDedans = !!(e.target.closest && e.target.closest(GIT_FRISE_DEDANS)); }, true);
document.addEventListener('click', (e) => {
  // Une modale ouverte DEPUIS la popup (la confirmation) ne la ferme pas : la réponse s'y affiche.
  if (gitFriseClicDedans || (e.target.closest && e.target.closest(GIT_FRISE_DEDANS))) return;
  $$('.git-frise-pop').forEach((p) => p.remove());
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $$('.git-frise-pop').forEach((p) => p.remove());
});

/* « Récupérer les modifications d'une autre branche » : la source se choisit dans un combo avec
   recherche (un dépôt compte des centaines de branches), proposée d'office sur l'origine de la
   branche, sinon la branche par défaut. */
function gitFriseRecupHtml(source) {
  return `<div class="git-frise-recup" hidden>`
    + `<div class="git-frise-recup-lib muted">${esc(tr('git.frise.recup.depuis'))}</div>`
    + `<div class="git-frise-recup-ligne">${comboHtml('git-frise-src', { value: source, label: source, ph: tr('git.refs.search-ph') })}`
    + `<button type="button" class="btn btn-sm" data-frise-recup-verif>${esc(tr('git.frise.recup.verifier'))}</button></div>`
    + '<div class="git-frise-recup-res" aria-live="polite"></div></div>';
}

/* Le verdict de la vérification, et le geste qui va avec : « Récupérer » si c'est propre, Git →
   Merge s'il y a des conflits — ceux-là se regardent à la main. */
function gitFriseRecupResHtml(v, source, cible) {
  if (v.etat === 'a_jour') return `<div class="git-frise-recup-ok">${svgIco('check')} ${esc(tr('git.frise.recup.a-jour', { source, cible }))}</div>`;
  if (v.etat === 'propre') {
    return `<div class="git-frise-recup-ok">${svgIco('check')} ${esc(tr('git.frise.recup.propre', { n: v.commits, count: v.commits, source }))}</div>`
      + `<button type="button" class="btn btn-sm btn-primary" data-frise-recup-go>${esc(tr('git.frise.recup.go', { source }))}</button>`;
  }
  if (v.etat === 'recupere') return `<div class="git-frise-recup-ok">${svgIco('check')} ${esc(tr('git.frise.recup.fait', { source, cible, sha: String(v.commit_sha || '').slice(0, 8) }))}</div>`;
  const fichiers = (v.conflits || []).slice(0, 5).map((f) => `<li><code>${esc(f)}</code></li>`).join('')
    + ((v.conflits || []).length > 5 ? `<li class="muted">${esc(tr('git.frise.recup.et-autres', { n: v.conflits.length - 5 }))}</li>` : '');
  const texte = v.etat === 'sans_ancetre'
    ? tr('git.frise.recup.sans-ancetre', { source, cible })
    : tr('git.frise.recup.conflit', { n: v.conflits.length, count: v.conflits.length, source });
  return `<div class="git-frise-recup-ko">${svgIco('alert')} ${esc(texte)}</div>`
    + (fichiers ? `<ul class="git-frise-recup-fichiers">${fichiers}</ul>` : '')
    + `<button type="button" class="btn btn-sm" data-frise-recup-merge>${esc(tr('git.frise.recup.ouvrir-merge'))}</button>`;
}

/* Sous l'élément cliqué ; au-dessus quand la place manque en bas de l'écran (journal et pied fixes, fin de page) :
   ses gestes restent cliquables. `ancre` : le rectangle de l'élément cliqué, relatif à la frise. */
function gitFrisePopPlacer(pop, frise, ancre) {
  if (!pop || !pop.isConnected) return;
  if (ancre) { pop.dataset.ancreHaut = String(ancre.top); pop.dataset.ancreBas = String(ancre.bottom); }
  const rf = frise.getBoundingClientRect();
  pop.style.top = (Number(pop.dataset.ancreBas) + 6) + 'px';
  const cs = getComputedStyle(document.body);
  const bas = window.innerHeight - (parseFloat(cs.getPropertyValue('--logpanel-h')) || 0) - (parseFloat(cs.getPropertyValue('--footer-h')) || 0) - 12;
  const dessous = rf.top + Number(pop.dataset.ancreBas) + 6 + pop.offsetHeight;
  if (dessous > bas && rf.top + Number(pop.dataset.ancreHaut) - 6 - pop.offsetHeight > 0) {
    pop.style.top = (Number(pop.dataset.ancreHaut) - 6 - pop.offsetHeight) + 'px';
  }
  pop.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function gitFrisePopHtml(kind, nom, infos, { supprimable, protegeKey, voir, recup }) {
  const geste = supprimable
    ? `<button type="button" class="btn btn-sm btn-danger" data-frise-suppr="${kind}">${svgIco('trash')}${esc(tr(kind === 'tag' ? 'git.frise.suppr-tag' : 'git.frise.suppr-branche'))}</button>`
    : `<span class="muted git-frise-pop-protege">${svgIco('lock')} ${esc(tr(protegeKey))}</span>`;
  return `<div class="git-frise-pop-tete"><code>${esc(nom)}</code>`
    + `<button type="button" class="btn btn-sm btn-ghost git-frise-pop-fermer" aria-label="${esc(tr('ui.close'))}">${svgIco('close')}</button></div>`
    + infos.map((l) => `<div class="git-frise-pop-info muted">${esc(l)}</div>`).join('')
    + '<div class="git-frise-pop-gestes">'
    + (voir ? `<button type="button" class="btn btn-sm" data-frise-voir>${esc(tr('git.frise.voir'))}</button>` : '')
    + (recup != null ? `<button type="button" class="btn btn-sm" data-frise-recup-ouvrir>${svgIco('branch')}${esc(tr('git.frise.recup.ouvrir'))}</button>` : '')
    + geste + '</div>'
    + (recup != null ? gitFriseRecupHtml(recup) : '');
}

function gitFriseMonter(d, box) {
  const frise = $('.git-frise', box);
  if (!frise) return;
  const rendre = (mois) => {
    frise.innerHTML = gitFriseHtml(d, mois);
    frise.dataset.mois = String(mois);
    gitFriseAppliquer(frise);
  };
  const voirLigne = (nom) => {
    const tr_ = $$('.git-explorer tbody tr', box).find((r) => r.dataset.branche === nom);
    if (!tr_) return;
    tr_.scrollIntoView({ block: 'center', behavior: 'smooth' });
    tr_.classList.remove('git-ex-surligne');
    void tr_.offsetWidth;   // relance l'animation sur un second clic
    tr_.classList.add('git-ex-surligne');
  };
  const ouvrirPop = (ancre, kind, nom) => {
    $$('.git-frise-pop').forEach((p) => p.remove());
    let html;
    if (kind === 'tag') {
      const tg = (d.tags || []).find((x) => x.name === nom);
      if (!tg) return;
      html = gitFrisePopHtml('tag', nom, gitFriseInfosTag(tg), { supprimable: !tg.protected, protegeKey: 'git.frise.tag-protege' });
    } else {
      const b = d.branches.find((x) => x.name === nom);
      if (!b) return;
      const ligne = ancre.closest('[data-frise-branche]');
      const infos = gitFriseInfosBranche(b, gitFriseIntervalle(b), ligne && ligne.dataset.friseInactive === '1');
      const source = [b.origin, d.default].find((x) => x && x !== nom) || '';
      html = gitFrisePopHtml('branch', nom, infos, { supprimable: !b.protected && !b.default, protegeKey: 'git.frise.protegee', voir: true, recup: source });
    }
    const pop = document.createElement('div');
    pop.className = 'git-frise-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', nom);
    pop.dataset.kind = kind;
    pop.dataset.nom = nom;
    pop.innerHTML = html;
    frise.appendChild(pop);
    wireCombo(pop, 'git-frise-src', async () => d.branches.filter((x) => x.name !== nom)
      .map((x) => ({ value: x.name, label: x.name, hint: x.default ? tr('git.refs.default-suffix') : '' })));
    // Sous l'élément cliqué, sans déborder du bloc à droite.
    const rf = frise.getBoundingClientRect();
    const ra = ancre.getBoundingClientRect();
    const x = Math.min(Math.max(0, ra.left - rf.left), Math.max(0, rf.width - pop.offsetWidth));
    pop.style.left = x + 'px';
    gitFrisePopPlacer(pop, frise, { top: ra.top - rf.top, bottom: ra.bottom - rf.top });
    const premier = $('[data-frise-suppr], [data-frise-voir]', pop);
    if (premier) premier.focus({ preventScroll: true });
  };
  /* Supprimer passe par le MÊME chemin que l'onglet Actions : l'aperçu du serveur d'abord (il
     sait ce que la liste ignore, un tag protégé par exemple, et dit si la branche est mergée),
     une confirmation qui le reprend, puis le job — noté dans Historique, d'où il se restaure. */
  const supprimer = async (btn, kind, nom) => {
    const action = kind === 'tag' ? 'delete_tag' : 'delete_branch';
    const body = { action, targets: [{ repo_id: d.repo_id, refs: [nom] }] };
    let ligne;
    try { ligne = ((await busy(btn, () => api('/git/preview', { method: 'POST', body }))).rows || [])[0] || {}; }
    catch (e) { toast(explainError(e.message), true); return; }
    if (ligne.state !== 'ok') {
      const st = GIT_STATE[ligne.state];
      toast(tr('git.frise.bloquee', { raison: st ? tr(st.key) : (ligne.error || ligne.state) }), true);
      return;
    }
    const surete = kind === 'tag' ? ''
      : (ligne.open_mr ? tr('git.safe.open-mr', { iid: ligne.open_mr.iid }) : (ligne.merged ? tr('git.safe.merged', { branch: ligne.merged_into || '' }) : tr('git.safe.not-merged')));
    const ok = await confirmDialog({
      title: tr(kind === 'tag' ? 'git.frise.suppr-tag' : 'git.frise.suppr-branche'),
      text: tr(kind === 'tag' ? 'git.frise.confirm-tag' : 'git.frise.confirm-branche', { name: nom, project: d.project || '' }),
      detail: [surete, tr('git.frise.restaurable')].filter(Boolean).join(' · '),
      confirmLabel: tr('ui.delete'),
    });
    if (!ok) return;
    try { await api('/git/execute', { method: 'POST', body }); }
    catch (e) { toast(explainError(e.message), true); return; }
    toast(tr('toast.git-started'));
    // L'écran suit sans réanalyser le dépôt (coûteux) : la ref quitte la frise et son tableau.
    if (kind === 'tag') {
      d.tags = (d.tags || []).filter((x) => x.name !== nom);
      $$('.git-tags tbody tr', box).filter((r) => r.dataset.tag === nom).forEach((r) => r.remove());
    } else {
      d.branches = d.branches.filter((x) => x.name !== nom);
      $$('.git-explorer tbody tr', box).filter((r) => r.dataset.branche === nom).forEach((r) => r.remove());
    }
    rendre(Number(frise.dataset.mois) || gitFriseMoisMemo());
    oublierRefs();
    refreshStatus();
  };
  /* Récupérer dans `cible` les modifications de la source choisie : vérifier d'abord (rien ne
     bouge), puis, si c'est propre et confirmé, merger et pousser par le chemin de Git → Merge. */
  const recup = async (pop, quoi, btn) => {
    const cible = pop.dataset.nom;
    const source = ($('.git-frise-src', pop) || {}).value || '';
    const res = $('.git-frise-recup-res', pop);
    if (!source) { toast(tr('git.frise.recup.choisir'), true); return; }
    const body = { repo_id: d.repo_id, source, target: cible };
    if (quoi === 'merge') {
      // Les conflits se regardent dans Git → Merge, le formulaire déjà rempli.
      mergeMemoriser(body);
      if ($('#mergeRepoBox')) $('#mergeRepoBox').innerHTML = '';   // sinon le dépôt déjà choisi là-bas l'emporte sur ce formulaire
      pop.remove();
      showGitSub('merge');
      return;
    }
    if (quoi === 'go') {
      const ok = await confirmDialog({
        title: tr('git.frise.recup.go', { source }),
        text: tr('git.frise.recup.confirm', { source, cible, project: d.project || '' }),
        detail: tr('git.frise.recup.confirm-detail'),
        confirmLabel: tr('git.frise.recup.go', { source }), danger: false,
      });
      if (!ok) return;
    }
    try {
      const v = await busy(btn, () => api(quoi === 'go' ? '/git/catch-up' : '/git/catch-up/check', { method: 'POST', body }));
      if (v.demo) { toast(tr('git.frise.recup.demo')); return; }
      res.innerHTML = gitFriseRecupResHtml(v, source, cible);
      gitFrisePopPlacer(pop, frise);
      if (v.etat === 'recupere') { toast(tr('git.frise.recup.fait', { source, cible, sha: String(v.commit_sha || '').slice(0, 8) })); oublierRefs(); }
    } catch (err) { res.innerHTML = errorBox(err.message); }
  };
  frise.addEventListener('click', (e) => {
    const p = e.target.closest('[data-frise-mois]');
    if (p) {
      const mois = Number(p.dataset.friseMois);
      try { localStorage.setItem(GIT_FRISE_MEMO, String(mois)); } catch { /* stockage indisponible */ }
      rendre(mois);
      return;
    }
    if (e.target.closest('.git-frise-plus')) { frise.dataset.tout = '1'; gitFriseAppliquer(frise); return; }
    const pop = e.target.closest('.git-frise-pop');
    if (pop) {
      if (e.target.closest('.git-frise-pop-fermer')) { pop.remove(); return; }
      if (e.target.closest('[data-frise-voir]')) { pop.remove(); voirLigne(pop.dataset.nom); return; }
      if (e.target.closest('[data-frise-recup-ouvrir]')) {
        const bloc = $('.git-frise-recup', pop);
        bloc.hidden = !bloc.hidden;
        if (!bloc.hidden) { $('[data-frise-recup-verif]', pop).focus({ preventScroll: true }); gitFrisePopPlacer(pop, frise); }
        return;
      }
      for (const [sel, quoi] of [['[data-frise-recup-verif]', 'verif'], ['[data-frise-recup-go]', 'go'], ['[data-frise-recup-merge]', 'merge']]) {
        const btn = e.target.closest(sel);
        if (btn) { recup(pop, quoi, btn); return; }
      }
      const suppr = e.target.closest('[data-frise-suppr]');
      if (suppr) supprimer(suppr, pop.dataset.kind, pop.dataset.nom);
      return;
    }
    const tag = e.target.closest('.git-frise-tag');
    if (tag) { ouvrirPop(tag, 'tag', tag.dataset.friseTag); return; }
    const barre = e.target.closest('.git-frise-barre');
    if (barre) ouvrirPop(barre, 'branch', barre.closest('[data-frise-branche]').dataset.friseBranche);
  });
  rendre(gitFriseMoisMemo());
}
