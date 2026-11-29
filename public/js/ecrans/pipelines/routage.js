'use strict';
/* LE ROUTAGE DES FLÈCHES D'UN PIPELINE (pipeline.md, « Routage des flèches ») : des fonctions pures de la
   grille et des flèches, sans DOM — le canevas les dessine, les tests les prennent telles quelles.

   Un nœud occupe une CASE (col, lig). Entre deux colonnes, un couloir vertical ; entre deux lignes, un
   couloir horizontal ; aucune boîte n'y entre, et une flèche ne quitte jamais les couloirs : elle ne peut
   donc pas passer sous un nœud. Chaque tronçon reçoit SA voie (une abscisse dans un couloir vertical, une
   ordonnée dans un couloir horizontal) : deux flèches ne se superposent pas. Les sorties vivent dans la
   zone des issues d'une ligne, les entrées dans sa zone d'en-tête — la même hauteur d'en-tête pour toute
   la ligne —, si bien qu'un bout de sortie et un bout d'entrée ne sont jamais à la même hauteur dans un
   même couloir. Seule exception voulue : les flèches d'une MÊME issue partent sur un tronc commun.

   Rien ne dépend de l'ordre des nœuds reçus ; à égalité partout, l'`id` de la flèche puis son rang dans
   le document départagent. */

const PL_PAS = 10;              // entre deux voies verticales
const PL_PAS_H = 14;            // entre deux voies horizontales : elles portent les étiquettes
const PL_MARGE = 18;            // du bord d'un couloir à sa première voie
const PL_COULOIR_MIN = 38;
const PL_ETIQ_DECALAGE = 76;    // d'une voie à l'autre, le long du tronçon
const PL_ETIQ_H = 16;
const PL_RAYON = 7;
const PL_PAS_ENTREE = 10;       // entre deux points d'entrée d'une même boîte
const PL_MARGE_ENTREE = 8;      // du haut de l'en-tête au premier point d'entrée

const plLargeurCouloir = (voies, pas) => Math.max(PL_COULOIR_MIN, 2 * PL_MARGE + (Math.max(voies, 1) - 1) * pas);
const plEtiquetteDefaut = (f) => [f.max != null ? `↺ ×${f.max}` : '', f.libelle || ''].filter(Boolean).join(' ');
const plLargeurTexte = (texte) => Math.ceil(texte.length * 6.5) + 14;
const plEntier = (v) => Math.max(0, Math.floor(Number(v)) || 0);

/* Retire les points doublés et les points alignés entre leurs deux voisins. */
function plSimplifier(pts) {
  const u = pts.filter((p, i) => !i || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  return u.filter((p, i) => !i || i === u.length - 1
    || !((u[i - 1][0] === p[0] && p[0] === u[i + 1][0]) || (u[i - 1][1] === p[1] && p[1] === u[i + 1][1])));
}

/* L'ordre des règles, puis affiné : deux voies voisines sont échangées tant que l'échange retire un
   croisement ENTRE ELLES — échanger deux voisines ne change rien aux autres, le total ne peut que baisser.
   Une voie = son étendue [lo, hi] le long du couloir et ses bouts { p, d } : où elle tourne, et vers quel
   côté du couloir (d < 0 : vers le début — la gauche, le haut ; d > 0 : vers la fin). Le bout d'une voie
   coupe sa voisine s'il part vers elle à une position que l'étendue de la voisine contient. */
function plCoutVoies(a, b) {
  let n = 0;
  for (const e of a.bouts) if (e.d > 0 && e.p > b.lo && e.p < b.hi) n += 1;
  for (const e of b.bouts) if (e.d < 0 && e.p > a.lo && e.p < a.hi) n += 1;
  return n;
}
function plAffiner(liste) {
  for (const it of liste) {
    it.lo = Infinity; it.hi = -Infinity;
    for (const e of it.bouts) { if (e.p < it.lo) it.lo = e.p; if (e.p > it.hi) it.hi = e.p; }
  }
  for (let passe = 0, bouge = true; bouge && passe < liste.length; passe += 1) {
    bouge = false;
    for (let i = 0; i + 1 < liste.length; i += 1) {
      const a = liste[i], b = liste[i + 1];
      if (plCoutVoies(b, a) < plCoutVoies(a, b)) { liste[i] = b; liste[i + 1] = a; bouge = true; }
    }
  }
}

/* Les voies d'un couloir horizontal, de haut en bas : ce qui vient de la ligne du dessus d'abord, le plus
   court d'abord (deux boucles s'emboîtent sous leur ligne) ; ce qui vient du dessous ensuite, le plus long
   d'abord — le même emboîtement, vu d'en bas. */
function plOrdreH(l) {
  return (a, b) => {
    const da = a.s.lig < l ? 0 : 1, db = b.s.lig < l ? 0 : 1;
    if (da !== db) return da - db;
    const la = Math.abs(a.s.col + 1 - a.t.col), lb = Math.abs(b.s.col + 1 - b.t.col);
    if (la !== lb) return da ? lb - la : la - lb;
    return a.ord - b.ord;
  };
}

/* Les voies d'un couloir vertical, de gauche à droite : départs, liaisons directes, arrivées. Un départ
   rejoint ainsi sa voie sans couper personne, une arrivée quitte la sienne de même. */
function plOrdreV(a, b) {
  const ra = a.m ? (a.long ? 0 : 1) : 2, rb = b.m ? (b.long ? 0 : 1) : 2;
  if (ra !== rb) return ra - rb;
  if (ra < 2) {
    // Celles qui descendent d'abord, la source la plus basse à gauche ; puis celles qui montent, la plus haute à gauche.
    if (a.bas !== b.bas) return a.bas ? -1 : 1;
    if (a.sy !== b.sy) return a.bas ? b.sy - a.sy : a.sy - b.sy;
    return a.ord - b.ord;
  }
  // Arrivées : celles dont la voie horizontale vient de la gauche d'abord, puis celles qui viennent de la droite ;
  // dans chaque moitié, l'ordre où l'horizontale de l'une ne coupe pas la verticale de sa voisine.
  if (a.deGauche !== b.deGauche) return a.deGauche ? -1 : 1;
  if (a.parHaut !== b.parHaut) return a.parHaut ? -1 : 1;
  if (a.hy !== b.hy) return a.deGauche === a.parHaut ? b.hy - a.hy : a.hy - b.hy;
  return a.ord - b.ord;
}

/* Les points d'entrée d'une boîte, de haut en bas : ce qui arrive par le haut, les liaisons directes, ce
   qui arrive par le bas. */
function plOrdreEntrees(a, b) {
  const ca = a.adj ? 1 : a.parHaut ? 0 : 2, cb = b.adj ? 1 : b.parHaut ? 0 : 2;
  if (ca !== cb) return ca - cb;
  if (ca === 1 && a.g.sy !== b.g.sy) return a.g.sy - b.g.sy;
  if (ca === 0 && a.xArr !== b.xArr) return b.xArr - a.xArr;
  if (ca === 2 && a.xArr !== b.xArr) return a.xArr - b.xArr;
  return a.ord - b.ord;
}

function plRouter(noeuds, fleches, options) {
  const o = options || {};
  const W = o.largeurBoite == null ? 190 : o.largeurBoite;
  const E0 = o.hauteurEntete == null ? 36 : o.hauteurEntete;
  const HI = o.hauteurIssue == null ? 22 : o.hauteurIssue;
  const texteDe = o.etiquette || plEtiquetteDefaut, largeurDe = o.largeurEtiquette || plLargeurTexte;

  /* ----- la grille ----- */
  const N = new Map();
  let nc = 0, nl = 0;
  for (const n of noeuds || []) {
    const col = plEntier(n.col), lig = plEntier(n.lig);
    N.set(n.cle, { cle: n.cle, col, lig, issues: n.issues || [], arr: [], gr: [] });
    if (col + 1 > nc) nc = col + 1;
    if (lig + 1 > nl) nl = lig + 1;
  }

  /* ----- les flèches : leur forme, leurs couloirs ----- */
  const R = [];
  (fleches || []).forEach((f, doc) => {
    const s = N.get(f.de), t = N.get(f.vers);
    const ii = s ? s.issues.indexOf(f.issue) : -1;
    if (!t || ii < 0) return;
    const adj = t.col === s.col + 1;
    // Hors colonne voisine : par le couloir horizontal — entre les deux lignes, contre celle du bas ; sur
    // une même ligne, au-dessus en avant, au-dessous pour un retour.
    const h = adj ? -1 : s.lig === t.lig ? (t.col > s.col ? s.lig : s.lig + 1) : Math.max(s.lig, t.lig);
    R.push({ f, id: String(f.id), doc, s, t, ii, adj, h });
  });
  const tri = R.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.doc - b.doc));
  const VC = Array.from({ length: nc + 1 }, () => []), HC = Array.from({ length: nl + 1 }, () => []);
  tri.forEach((r, i) => {
    r.ord = i;
    // Un départ par ISSUE : plusieurs flèches de la même issue partagent sa voie (le tronc commun).
    let g = r.s.gr[r.ii];
    if (!g) { g = r.s.gr[r.ii] = { m: [], long: false, ord: i }; VC[r.s.col + 1].push(g); }
    g.m.push(r); r.g = g;
    if (!r.adj) { g.long = true; VC[r.t.col].push(r); HC[r.h].push(r); }
    r.t.arr.push(r);
  });

  /* ----- les dimensions : tout se déduit du nombre de voies et du nombre d'entrées ----- */
  const entete = new Array(nl).fill(E0), ligH = new Array(nl).fill(E0 + HI);
  for (const n of N.values()) {
    const besoin = (n.arr.length - 1) * PL_PAS_ENTREE + 2 * PL_MARGE_ENTREE;
    if (besoin > entete[n.lig]) entete[n.lig] = besoin;
  }
  for (const n of N.values()) {
    n.h = entete[n.lig] + HI * n.issues.length;
    if (n.h > ligH[n.lig]) ligH[n.lig] = n.h;
  }
  const couloirsV = [], colonnes = [], couloirsH = [], lignes = [];
  let x = 0, y = 0;
  for (let k = 0; k <= nc; k += 1) {
    const w = plLargeurCouloir(VC[k].length, PL_PAS);
    couloirsV.push({ x, w, voies: VC[k].length }); x += w;
    if (k < nc) { colonnes.push({ x, w: W }); x += W; }
  }
  for (let l = 0; l <= nl; l += 1) {
    const h = plLargeurCouloir(HC[l].length, PL_PAS_H);
    couloirsH.push({ y, h, voies: HC[l].length }); y += h;
    if (l < nl) { lignes.push({ y, h: ligH[l] }); y += ligH[l]; }
  }
  for (const n of N.values()) {
    n.x = colonnes[n.col].x; n.y = lignes[n.lig].y;
    n.gr.forEach((g, ii) => { if (g) g.sy = n.y + entete[n.lig] + HI * ii + HI / 2; });
  }

  /* ----- les voies ----- */
  HC.forEach((liste, l) => {
    liste.sort(plOrdreH(l));
    for (const r of liste) r.bouts = [{ p: r.s.col + 1, d: r.s.lig < l ? -1 : 1 }, { p: r.t.col, d: r.t.lig < l ? -1 : 1 }];
    plAffiner(liste);
    const y0 = couloirsH[l].y + (couloirsH[l].h - (liste.length - 1) * PL_PAS_H) / 2;
    liste.forEach((r, i) => {
      r.hy = y0 + i * PL_PAS_H; r.rangH = i - (liste.length - 1) / 2;
      r.parHaut = r.hy < r.t.y; r.deGauche = r.s.col + 1 < r.t.col;
    });
  });
  VC.forEach((liste, k) => {
    for (const g of liste) {
      if (!g.m) continue;
      let bas = 0, haut = 0;
      for (const r of g.m) { if (r.adj ? r.t.lig > r.s.lig : r.hy > g.sy) bas += 1; else haut += 1; }
      g.bas = bas > 0 || !haut;
    }
    liste.sort(plOrdreV);
    // Les bouts d'une voie : un départ vient de la gauche à la hauteur de son issue ; il repart vers sa cible à la
    // hauteur de sa voie horizontale, ou de l'entrée (ici le milieu de l'en-tête : l'ordre des entrées suit celui des voies).
    const milieu = (t) => t.y + entete[t.lig] / 2;
    for (const it of liste) {
      if (!it.m) it.bouts = [{ p: it.hy, d: it.deGauche ? -1 : 1 }, { p: milieu(it.t), d: 1 }];
      else it.bouts = [{ p: it.sy, d: -1 }, ...it.m.map((r) => (r.adj ? { p: milieu(r.t), d: 1 } : { p: r.hy, d: r.deGauche ? 1 : -1 }))];
    }
    plAffiner(liste);
    const x0 = couloirsV[k].x + (couloirsV[k].w - (liste.length - 1) * PL_PAS) / 2;
    liste.forEach((it, i) => { if (it.m) it.x = x0 + i * PL_PAS; else it.xArr = x0 + i * PL_PAS; });
  });

  /* ----- une flèche, un point d'entrée ----- */
  const boites = {};
  for (const n of N.values()) {
    const b = { x: n.x, y: n.y, w: W, h: n.h, col: n.col, lig: n.lig, entete: entete[n.lig], sorties: {}, entrees: {} };
    n.issues.forEach((issue, ii) => { b.sorties[issue] = { x: n.x + W, y: n.y + entete[n.lig] + HI * ii + HI / 2 }; });
    n.arr.sort(plOrdreEntrees);
    n.arr.forEach((r, i) => {
      r.ey = n.y + entete[n.lig] / 2 + (i - (n.arr.length - 1) / 2) * PL_PAS_ENTREE;
      b.entrees[r.id] = { x: n.x, y: r.ey };
    });
    boites[n.cle] = b;
  }

  /* ----- les tracés ----- */
  for (const n of N.values()) {
    for (const g of n.gr) {
      if (!g) continue;
      const S = [n.x + W, g.sy], C = [g.x, g.sy];
      for (const r of g.m) r.yl = r.adj ? r.ey : r.hy;      // la hauteur où la flèche quitte la voie de départ
      const fin = (r) => (r.adj ? [[r.t.x, r.ey]] : [[r.xArr, r.hy], [r.xArr, r.ey], [r.t.x, r.ey]]);
      if (g.m.length === 1) {
        const r = g.m[0];
        r.pts = plSimplifier([S, C, [g.x, r.yl], ...fin(r)]); r.tronc = 0; r.derivation = null;
        continue;
      }
      // Le tronc commun : la voie de départ, parcourue vers le haut par les unes, vers le bas par les autres.
      // Chaque flèche le quitte à sa hauteur ; la plus lointaine le suit jusqu'au bout.
      const cotes = [g.m.filter((r) => r.yl < g.sy), g.m.filter((r) => r.yl > g.sy)];
      cotes.forEach((cote, c) => {
        cote.sort((a, b) => Math.abs(a.yl - g.sy) - Math.abs(b.yl - g.sy));
        cote.forEach((r, i) => {
          const dernier = i === cote.length - 1;
          if (!dernier) { r.pts = [S, C, [g.x, r.yl], ...fin(r)]; r.tronc = 3; r.derivation = { x: g.x, y: r.yl }; }
          else if (i > 0) {
            const yp = cote[i - 1].yl;
            r.pts = [S, C, [g.x, yp], [g.x, r.yl], ...fin(r)]; r.tronc = 3; r.derivation = { x: g.x, y: yp };
          } else if (cotes[1 - c].length) { r.pts = [S, C, [g.x, r.yl], ...fin(r)]; r.tronc = 2; r.derivation = { x: g.x, y: g.sy }; }
          else { r.pts = [S, C, [g.x, r.yl], ...fin(r)]; r.tronc = 0; r.derivation = null; }
        });
      });
    }
  }

  /* ----- les tronçons, pour compter les croisements et poser les étiquettes ----- */
  const H = [], V = [];
  for (const r of R) {
    r.segs = [];
    for (let i = 1; i < r.pts.length; i += 1) {
      const a = r.pts[i - 1], b = r.pts[i], hz = a[1] === b[1];
      const sg = hz ? { r, hz, c: a[1], lo: Math.min(a[0], b[0]), hi: Math.max(a[0], b[0]) }
        : { r, hz, c: a[0], lo: Math.min(a[1], b[1]), hi: Math.max(a[1], b[1]) };
      r.segs.push(sg); (hz ? H : V).push(sg);
    }
  }
  // Un croisement : un tronçon horizontal et un vertical de deux flèches, qui se coupent en leur milieu.
  // Compté une fois par POINT : un tronc commun coupé par une flèche ne fait qu'un croisement.
  const points = new Set();
  for (const hs of H) {
    for (const vs of V) {
      if (vs.r !== hs.r && vs.c > hs.lo && vs.c < hs.hi && hs.c > vs.lo && hs.c < vs.hi) points.add(vs.c * 2097152 + hs.c);
    }
  }

  /* ----- les étiquettes : sur le tronçon horizontal le plus long, là où rien ne passe ----- */
  const posees = [];
  for (const r of tri) {
    r.etiquette = null;
    const texte = String(texteDe(r.f) || '');
    if (!texte) continue;
    let p = null;
    for (const sg of r.segs) if (sg.hz && (!p || sg.hi - sg.lo > p.hi - p.lo)) p = sg;
    if (!p) continue;
    const yh = p.c - PL_ETIQ_H / 2 - 2, yb = p.c + PL_ETIQ_H / 2 + 2;
    const pris = [];
    for (const sg of H) if (sg !== p && sg.c > yh && sg.c < yb && sg.hi > p.lo && sg.lo < p.hi) pris.push([sg.lo - 4, sg.hi + 4]);
    for (const sg of V) if (sg.hi > yh && sg.lo < yb && sg.c > p.lo - 5 && sg.c < p.hi + 5) pris.push([sg.c - 5, sg.c + 5]);
    for (const e of posees) if (Math.abs(e.y + e.h / 2 - p.c) < PL_ETIQ_H + 2) pris.push([e.x - 4, e.x + e.w + 4]);
    pris.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const libres = [];
    let debut = p.lo + PL_RAYON + 1;
    const bout = p.hi - PL_RAYON - 1;
    for (const [a, b] of pris) {
      if (a > debut) libres.push([debut, Math.min(a, bout)]);
      if (b > debut) debut = b;
      if (debut >= bout) break;
    }
    if (debut < bout) libres.push([debut, bout]);
    const voulu = (p.lo + p.hi) / 2 + (p === r.segs[2] || p === r.segs[3] ? (r.rangH || 0) * PL_ETIQ_DECALAGE : 0);
    let w = largeurDe(texte), choix = null, ecart = Infinity, large = null;
    for (const [a, b] of libres) {
      if (!large || b - a > large[1] - large[0]) large = [a, b];
      if (b - a < w) continue;
      const c = Math.min(Math.max(voulu, a + w / 2), b - w / 2);
      if (Math.abs(c - voulu) < ecart) { ecart = Math.abs(c - voulu); choix = c; }
    }
    let rendu = texte;
    if (choix == null && large) {
      // Trop longue pour son tronçon : coupée ; même coupée elle ne tient pas : absente (survol seulement).
      for (let k = texte.length - 1; k >= 1 && choix == null; k -= 1) {
        const court = `${texte.slice(0, k).trimEnd()}…`, wc = largeurDe(court);
        if (wc <= large[1] - large[0]) { rendu = court; w = wc; choix = Math.min(Math.max(voulu, large[0] + w / 2), large[1] - w / 2); }
      }
    }
    if (choix == null) continue;
    const ex = Math.round(choix - w / 2);
    r.etiquette = { x: ex, y: p.c - PL_ETIQ_H / 2, w, h: PL_ETIQ_H, texte: rendu, coupee: rendu !== texte, complet: texte };
    posees.push(r.etiquette);
  }

  return {
    largeur: x, hauteur: y, boites,
    traces: R.map((r) => ({
      id: r.f.id, de: r.f.de, issue: r.f.issue, vers: r.f.vers, points: r.pts,
      boucle: r.f.max != null, retour: r.t.col <= r.s.col, inactive: !!r.f.inactive,
      couloirH: r.adj ? null : r.h, etiquette: r.etiquette, tronc: r.tronc, derivation: r.derivation,
    })),
    croisements: points.size, couloirsV, couloirsH, colonnes, lignes,
  };
}

/* Une ligne brisée aux coins arrondis ; le rayon est borné par la moitié du plus court des deux tronçons. */
function plCheminSvg(points, rayon) {
  const pts = points || [];
  if (!pts.length) return '';
  const R = rayon == null ? PL_RAYON : rayon;
  const lg = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let k = 1; k < pts.length - 1; k += 1) {
    const a = pts[k - 1], b = pts[k], e = pts[k + 1];
    const v1 = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])], v2 = [Math.sign(e[0] - b[0]), Math.sign(e[1] - b[1])];
    if (v1[0] === v2[0] && v1[1] === v2[1]) continue;      // un point aligné (la dérivation d'un tronc) : pas de coin
    const r = Math.min(R, lg(a, b) / 2, lg(b, e) / 2);
    d += ` L${b[0] - v1[0] * r} ${b[1] - v1[1] * r} Q${b[0]} ${b[1]} ${b[0] + v2[0] * r} ${b[1] + v2[1] * r}`;
  }
  const f = pts[pts.length - 1];
  return pts.length > 1 ? `${d} L${f[0]} ${f[1]}` : d;
}

/* Ajouter de → vers fermerait-il un cycle ? Les flèches de boucle (`max`) ne comptent pas : ce sont elles
   qui ont le droit de revenir en arrière. */
function plFermeUnCycle(fleches, de, vers) {
  if (de === vers) return true;
  const suiv = new Map();
  for (const f of fleches || []) {
    if (f.max != null) continue;
    if (!suiv.has(f.de)) suiv.set(f.de, []);
    suiv.get(f.de).push(f.vers);
  }
  const vus = new Set([vers]), pile = [vers];
  while (pile.length) {
    for (const w of suiv.get(pile.pop()) || []) {
      if (w === de) return true;
      if (!vus.has(w)) { vus.add(w); pile.push(w); }
    }
  }
  return false;
}

/* ---------- la grille : compacter, poser ---------- */

function plCompacterPositions(pos) {
  const cles = Object.keys(pos);
  const rang = (champ) => new Map([...new Set(cles.map((c) => pos[c][champ]))].sort((a, b) => a - b).map((v, i) => [v, i]));
  const cols = rang('col'), ligs = rang('lig'), out = {};
  for (const c of cles) out[c] = { col: cols.get(pos[c].col), lig: ligs.get(pos[c].lig) };
  return out;
}

/* Les colonnes et les lignes vides disparaissent. */
function plGrilleCompacter(noeuds) {
  const pos = {};
  for (const n of noeuds || []) pos[n.cle] = { col: plEntier(n.col), lig: plEntier(n.lig) };
  return plCompacterPositions(pos);
}

/* Poser un nœud (déjà là, ou nouveau) : sur une case — occupée, une ligne est insérée à cet endroit et ce
   qui est dessous descend — ou sur un couloir, qui devient une colonne ou une ligne. On ne pose donc
   jamais un nœud sur un autre. Sur un couloir, l'autre coordonnée est celle de la cible si elle la donne
   (`lig` pour un couloir 'col', `col` pour un couloir 'lig'), sinon celle que le nœud avait, sinon 0. */
function plGrillePoser(noeuds, cle, cible) {
  const pos = {};
  let moi = null;
  for (const n of noeuds || []) {
    if (n.cle === cle) moi = n; else pos[n.cle] = { col: plEntier(n.col), lig: plEntier(n.lig) };
  }
  const autres = Object.values(pos), c = cible || {};
  const de = (v, champ) => plEntier(v != null ? v : moi ? moi[champ] : 0);
  let col, lig;
  if (c.couloir === 'col') {
    col = plEntier(c.index); lig = de(c.lig, 'lig');
    for (const p of autres) if (p.col >= col) p.col += 1;
  } else if (c.couloir === 'lig') {
    lig = plEntier(c.index); col = de(c.col, 'col');
    for (const p of autres) if (p.lig >= lig) p.lig += 1;
  } else {
    col = de(c.col, 'col'); lig = de(c.lig, 'lig');
    if (autres.some((p) => p.col === col && p.lig === lig)) for (const p of autres) if (p.lig >= lig) p.lig += 1;
  }
  pos[cle] = { col, lig };
  return plCompacterPositions(pos);
}

/* ---------- « Ranger » ---------- */

/* 1. colonne = la plus longue distance depuis un déclencheur, sans les flèches de boucle : toute flèche
      ordinaire va vers la droite (une flèche ordinaire qui fermerait un cycle — pipeline invalide — est
      ignorée comme une boucle, pour finir quand même) ;
   2. ligne = le chemin des premières issues sur la ligne du haut, les branches des autres issues sur les
      lignes du dessous, dans l'ordre des issues ; puis deux passes de barycentre, chacune gardée seulement
      si elle retire des croisements ;
   3. les cases sont compactées.
   Le résultat ne dépend que du graphe (ordre des nœuds, des issues, des flèches), jamais des cases de
   départ : ranger deux fois ne change rien. */
function plRanger(noeuds, fleches) {
  const liste = noeuds || [], rangNoeud = new Map(liste.map((n, i) => [n.cle, i]));
  const succ = new Map(liste.map((n) => [n.cle, []])), pred = new Map(liste.map((n) => [n.cle, []]));
  const aretes = [];
  (fleches || []).forEach((f, doc) => {
    if (f.max != null || f.de === f.vers || !rangNoeud.has(f.de) || !rangNoeud.has(f.vers)) return;
    const ii = (liste[rangNoeud.get(f.de)].issues || []).indexOf(f.issue);
    aretes.push({ de: f.de, vers: f.vers, ii: ii < 0 ? 1e9 : ii, doc });
  });
  aretes.sort((a, b) => a.ii - b.ii || a.doc - b.doc);
  for (const a of aretes) succ.get(a.de).push(a);

  // Les arêtes qui ferment un cycle sont écartées ; l'ordre de fin du parcours donne un ordre topologique.
  const etat = new Map(), topo = [];
  const visiter = (cle) => {
    etat.set(cle, 1);
    for (const a of succ.get(cle)) {
      const e = etat.get(a.vers);
      if (e === 1) a.ecartee = true; else if (!e) visiter(a.vers);
    }
    etat.set(cle, 2); topo.push(cle);
  };
  for (const n of liste) if (!etat.has(n.cle)) visiter(n.cle);
  topo.reverse();
  for (const [cle, as] of succ) succ.set(cle, as.filter((a) => !a.ecartee));
  for (const as of succ.values()) for (const a of as) pred.get(a.vers).push(a);

  const col = new Map(liste.map((n) => [n.cle, 0]));
  for (const cle of topo) for (const a of succ.get(cle)) if (col.get(cle) + 1 > col.get(a.vers)) col.set(a.vers, col.get(cle) + 1);

  const lig = new Map(), prises = new Set(), fixes = new Set();
  const libre = (c, l) => { let k = l; while (prises.has(`${c}:${k}`)) k += 1; return k; };
  const placer = (cle, l, principal) => {
    lig.set(cle, l); prises.add(`${col.get(cle)}:${l}`);
    if (principal) fixes.add(cle);
    let suivante = l, premier = true;
    for (const a of succ.get(cle)) {
      if (lig.has(a.vers)) continue;
      const k = libre(col.get(a.vers), suivante);
      placer(a.vers, k, principal && premier && k === l);
      suivante = k + 1; premier = false;
    }
  };
  let bas = 0, un = true;
  for (const n of liste) {
    if (pred.get(n.cle).length || lig.has(n.cle)) continue;
    const k = libre(0, bas);
    placer(n.cle, k, un); bas = k + 1; un = false;
  }

  const positions = () => liste.map((n) => ({ cle: n.cle, col: col.get(n.cle), lig: lig.get(n.cle), issues: n.issues || [] }));
  const nc = Math.max(0, ...col.values()) + 1;
  let mieux = plRouter(positions(), fleches).croisements;
  for (const voisins of [pred, succ]) {
    if (!mieux) break;
    const avant = new Map(lig);
    for (let i = 0; i < nc; i += 1) {
      const c = voisins === pred ? i : nc - 1 - i;
      const mobiles = liste.filter((n) => col.get(n.cle) === c && !fixes.has(n.cle)).map((n) => {
        const vs = voisins.get(n.cle).map((a) => lig.get(voisins === pred ? a.de : a.vers));
        return { cle: n.cle, l: lig.get(n.cle), b: vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : lig.get(n.cle) };
      });
      const places = mobiles.map((m) => m.l).sort((a, b) => a - b);
      mobiles.sort((a, b) => a.b - b.b || a.l - b.l);
      mobiles.forEach((m, k) => lig.set(m.cle, places[k]));
    }
    const n = plRouter(positions(), fleches).croisements;
    if (n < mieux) mieux = n; else for (const [k, v] of avant) lig.set(k, v);
  }
  return plGrilleCompacter(positions());
}
