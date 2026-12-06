'use strict';
/* LE ROUTAGE DES FLÈCHES D'UN PIPELINE (pipeline.md, « Routage des flèches », cas U-ROU-01 à 26).
 *
 * `routage.js` est du front sans DOM : il est lu comme du texte et évalué ici, sans navigateur ni
 * serveur. Les garanties (aucun tronçon sous une boîte, aucune superposition, croisements à angle
 * droit hors coin, un point d'entrée par flèche…) sont rejouées sur 500 pipelines tirés d'un
 * générateur à graine fixe : un échec nomme le numéro du tirage, qui se rejoue à l'identique. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lireFichierFront } = require('./helpers/front');

const NOMS = ['plRouter', 'plRanger', 'plGrillePoser', 'plGrilleCompacter', 'plCheminSvg', 'plFermeUnCycle', 'plSimplifier',
  'PL_PAS', 'PL_PAS_H', 'PL_MARGE', 'PL_COULOIR_MIN', 'PL_ETIQ_DECALAGE'];
const P = new Function(`${lireFichierFront('ecrans/pipelines/routage')}; return { ${NOMS.join(', ')} };`)();
const { plRouter, plRanger, plGrillePoser, plGrilleCompacter, plCheminSvg, plFermeUnCycle, plSimplifier } = P;

/* ---------- un générateur à graine fixe ---------- */
function graine(a) {
  let s = a >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ISSUES = ['fait', 'echec', 'oui', 'non'];
function pipelineAuHasard(k, forcer) {
  const rnd = graine(1000 + k), ent = (n) => Math.floor(rnd() * n);
  const nn = forcer ? forcer.noeuds : 1 + ent(30), nf = forcer ? forcer.fleches : ent(61);
  const cols = 1 + ent(Math.min(9, nn) + 1), ligs = Math.max(Math.ceil(nn / cols), 1 + ent(6));
  const cases = [];
  for (let c = 0; c < cols; c += 1) for (let l = 0; l < ligs; l += 1) cases.push([c, l]);
  for (let i = cases.length - 1; i > 0; i -= 1) { const j = ent(i + 1); [cases[i], cases[j]] = [cases[j], cases[i]]; }
  const noeuds = [];
  for (let i = 0; i < nn; i += 1) noeuds.push({ cle: `n${i}`, col: cases[i][0], lig: cases[i][1], issues: ISSUES.slice(0, 1 + ent(4)) });
  const fleches = [];
  for (let i = 0; i < nf; i += 1) {
    const de = noeuds[ent(nn)], f = { id: `f${i}`, de: de.cle, issue: de.issues[ent(de.issues.length)], vers: noeuds[ent(nn)].cle };
    if (rnd() < 0.3) f.max = 1 + ent(5);
    if (rnd() < 0.3) f.libelle = 'libellé '.repeat(1 + ent(8)).trim();
    if (rnd() < 0.1) f.inactive = true;
    fleches.push(f);
  }
  return { noeuds, fleches };
}
const TIRAGES = Array.from({ length: 500 }, (_, k) => {
  const p = pipelineAuHasard(k);
  return { k, ...p, r: plRouter(p.noeuds, p.fleches) };
});

/* ---------- la géométrie des tests ---------- */
const troncons = (t) => t.points.slice(1).map((b, i) => {
  const a = t.points[i], hz = a[1] === b[1];
  return { t, a, b, hz, biais: a[0] !== b[0] && a[1] !== b[1], c: hz ? a[1] : a[0], lo: hz ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]), hi: hz ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]) };
});
const memeIssue = (a, b) => a.de === b.de && a.issue === b.issue;
/* Les croisements entre deux flèches : un horizontal et un vertical qui se touchent, où que ce soit. */
function contacts(r, entre) {
  const segs = r.traces.flatMap(troncons), out = [];
  for (const h of segs) {
    if (!h.hz) continue;
    for (const v of segs) {
      if (v.hz || v.t === h.t || (entre && !entre(h.t, v.t))) continue;
      if (v.c >= h.lo && v.c <= h.hi && h.c >= v.lo && h.c <= v.hi) out.push({ h, v, x: v.c, y: h.c });
    }
  }
  return out;
}
const croisementsEntre = (r, a, b) => contacts(r, (x, y) => (x.id === a && y.id === b) || (x.id === b && y.id === a)).length;
const trace = (r, id) => r.traces.find((t) => t.id === id);
const dans = (v, bande, champ) => v > bande[champ === 'y' ? 'y' : 'x'] && v < bande[champ === 'y' ? 'y' : 'x'] + bande[champ === 'y' ? 'h' : 'w'];
const N = (cle, col, lig, issues = ['fait', 'echec']) => ({ cle, col, lig, issues });
const F = (id, de, vers, plus = {}) => ({ id, de, issue: 'fait', vers, ...plus });

/* ---------- le pipeline d'exemple (maquettes/maquette.html) ---------- */
const EX_NOEUDS = [
  N('depart', 0, 0, ['fait']), N('codage', 1, 0, ['fait', 'échec']), N('review', 2, 0, ['fait', 'échec']),
  N('cond', 3, 0, ['oui', 'non']), N('verif', 4, 0, ['vert', 'branche cassée', 'base cassée', 'échec']),
  N('tests', 5, 0, ['écrits', 'couvert', 'rien']), N('mr', 6, 0, ['fait', 'échec']),
  N('retours', 4, 1, ['fait', 'échec']), N('diag', 5, 1, ['corrigé', 'autre cause']), N('approb', 5, 2, ['continuer', 'refuser']),
];
const EX_FLECHES = [
  { id: 'f1', de: 'depart', issue: 'fait', vers: 'codage' }, { id: 'f2', de: 'codage', issue: 'fait', vers: 'review' },
  { id: 'f3', de: 'review', issue: 'fait', vers: 'cond' }, { id: 'f4', de: 'cond', issue: 'oui', vers: 'verif' },
  { id: 'f5', de: 'cond', issue: 'non', vers: 'retours' },
  { id: 'f6', de: 'retours', issue: 'fait', vers: 'review', max: 3 },
  { id: 'f7', de: 'verif', issue: 'vert', vers: 'tests' }, { id: 'f8', de: 'verif', issue: 'branche cassée', vers: 'diag' },
  { id: 'f9', de: 'verif', issue: 'base cassée', vers: 'approb' },
  { id: 'f10', de: 'diag', issue: 'corrigé', vers: 'verif', max: 2 },
  { id: 'f11', de: 'tests', issue: 'écrits', vers: 'verif', max: 2 },
  { id: 'f12', de: 'tests', issue: 'couvert', vers: 'mr' }, { id: 'f13', de: 'approb', issue: 'continuer', vers: 'mr' },
];

describe('Pipelines — routage des flèches : les garanties, sur 500 pipelines au hasard', () => {
  test('le tirage couvre ce qu\'il annonce (30 nœuds, 60 flèches, boucles, vers soi-même, même issue, étiquettes)', () => {
    assert.equal(Math.max(...TIRAGES.map((t) => t.noeuds.length)), 30);
    assert.equal(Math.max(...TIRAGES.map((t) => t.fleches.length)), 60);
    assert.ok(TIRAGES.some((t) => t.fleches.some((f) => f.de === f.vers)));
    assert.ok(TIRAGES.some((t) => t.r.traces.some((x) => x.tronc > 0)));
    assert.ok(TIRAGES.filter((t) => t.r.traces.some((x) => x.etiquette)).length > 200);
    assert.ok(TIRAGES.some((t) => t.r.traces.some((x) => x.etiquette && x.etiquette.coupee)));
    for (const t of TIRAGES) assert.equal(t.r.traces.length, t.fleches.length, `tirage ${t.k}`);
  });

  test('U-ROU-01 aucun tronçon ne traverse une boîte', () => {
    for (const { k, r } of TIRAGES) {
      const boites = Object.values(r.boites);
      for (const s of r.traces.flatMap(troncons)) {
        const [x1, x2, y1, y2] = s.hz ? [s.lo, s.hi, s.c, s.c] : [s.c, s.c, s.lo, s.hi];
        for (const b of boites) {
          assert.ok(!(x2 > b.x && x1 < b.x + b.w && y2 > b.y && y1 < b.y + b.h), `tirage ${k}, flèche ${s.t.id} sous une boîte`);
        }
      }
    }
  });

  test('U-ROU-02 deux flèches ne partagent aucun tronçon (hors tronc commun d\'une même issue)', () => {
    for (const { k, r } of TIRAGES) {
      const segs = r.traces.flatMap(troncons);
      for (let i = 0; i < segs.length; i += 1) {
        for (let j = i + 1; j < segs.length; j += 1) {
          const a = segs[i], b = segs[j];
          if (a.t === b.t || a.hz !== b.hz || a.c !== b.c || memeIssue(a.t, b.t)) continue;
          assert.ok(a.hi < b.lo || b.hi < a.lo, `tirage ${k} : ${a.t.id} et ${b.t.id} se superposent`);
        }
      }
    }
  });

  test('U-ROU-03 tout croisement est à angle droit, hors coin (à un demi-pas au moins)', () => {
    let total = 0;
    for (const { k, r } of TIRAGES) {
      for (const c of contacts(r, (a, b) => !memeIssue(a, b))) {
        total += 1;
        const marge = Math.min(c.x - c.h.lo, c.h.hi - c.x, c.y - c.v.lo, c.v.hi - c.y);
        assert.ok(marge >= P.PL_PAS / 2, `tirage ${k} : ${c.h.t.id} × ${c.v.t.id} se touchent à ${marge}px d'un coin`);
      }
      // Des flèches d'une même issue ne se touchent qu'en leur tronc ou en un vrai croisement.
      for (const c of contacts(r, memeIssue)) {
        const coin = Math.min(c.x - c.h.lo, c.h.hi - c.x, c.y - c.v.lo, c.v.hi - c.y) === 0;
        if (coin) assert.ok(c.h.t.tronc > 0 && c.v.t.tronc > 0, `tirage ${k}`);
      }
    }
    assert.ok(total > 1000, 'le tirage produit des croisements');
  });

  test('U-ROU-04 deux flèches n\'arrivent jamais au même point d\'entrée', () => {
    for (const { k, r } of TIRAGES) {
      const vus = new Set();
      for (const t of r.traces) {
        const fin = t.points[t.points.length - 1], cle = fin.join(',');
        assert.ok(!vus.has(cle), `tirage ${k} : entrée partagée en ${cle}`);
        vus.add(cle);
        assert.deepEqual(r.boites[t.vers].entrees[t.id], { x: fin[0], y: fin[1] });
      }
    }
  });

  test('U-ROU-05 aucun tronçon en biais ; chaque tracé part d\'une sortie à droite et finit sur une entrée à gauche', () => {
    for (const { k, r } of TIRAGES) {
      for (const t of r.traces) {
        const p = t.points, n = p.length, de = r.boites[t.de], vers = r.boites[t.vers];
        assert.ok(troncons(t).every((s) => !s.biais && s.hi > s.lo), `tirage ${k}, ${t.id}`);
        assert.deepEqual(p[0], [de.x + de.w, de.sorties[t.issue].y], `tirage ${k}, ${t.id} : sortie`);
        assert.ok(p[1][1] === p[0][1] && p[1][0] > p[0][0], `tirage ${k}, ${t.id} : part vers la droite`);
        assert.equal(p[n - 1][0], vers.x, `tirage ${k}, ${t.id} : bord gauche`);
        assert.ok(p[n - 1][1] > vers.y && p[n - 1][1] < vers.y + vers.h);
        assert.ok(p[n - 2][1] === p[n - 1][1] && p[n - 2][0] < p[n - 1][0], `tirage ${k}, ${t.id} : entre par la gauche`);
        assert.ok(p.every(([x, y]) => x >= 0 && y >= 0 && x <= r.largeur && y <= r.hauteur));
      }
    }
  });

  test('U-ROU-06 déterministe : deux appels, puis un appel après mélange de l\'ordre des nœuds', () => {
    for (const { k, noeuds, fleches, r } of TIRAGES.slice(0, 150)) {
      assert.deepEqual(plRouter(noeuds, fleches), r, `tirage ${k} : deux appels`);
      const rnd = graine(k), melange = noeuds.slice();
      for (let i = melange.length - 1; i > 0; i -= 1) { const j = Math.floor(rnd() * (i + 1)); [melange[i], melange[j]] = [melange[j], melange[i]]; }
      assert.deepEqual(plRouter(melange, fleches), r, `tirage ${k} : nœuds mélangés`);
    }
  });

  test('U-ROU-20 aucun croisement ne tombe sur une étiquette ni sur un point d\'attache ; U-ROU-19 étiquettes disjointes', () => {
    for (const { k, r } of TIRAGES) {
      const etiqs = r.traces.filter((t) => t.etiquette);
      const attaches = new Set(r.traces.flatMap((t) => [t.points[0].join(','), t.points[t.points.length - 1].join(',')]));
      for (const c of contacts(r)) {
        assert.ok(!attaches.has(`${c.x},${c.y}`), `tirage ${k} : croisement sur un point d'attache`);
        for (const { etiquette: e, id } of etiqs) {
          assert.ok(!(c.x >= e.x && c.x <= e.x + e.w && c.y >= e.y && c.y <= e.y + e.h), `tirage ${k} : croisement sous l'étiquette de ${id}`);
        }
      }
      for (let i = 0; i < etiqs.length; i += 1) {
        const a = etiqs[i].etiquette;
        // Chacune sur un tronçon horizontal de SA flèche, sans en déborder.
        assert.ok(troncons(etiqs[i]).some((s) => s.hz && s.c === a.y + a.h / 2 && a.x >= s.lo && a.x + a.w <= s.hi), `tirage ${k}, ${etiqs[i].id}`);
        assert.ok(a.texte && (a.coupee ? a.texte.endsWith('…') : a.texte === a.complet));
        for (let j = i + 1; j < etiqs.length; j += 1) {
          const b = etiqs[j].etiquette;
          assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `tirage ${k} : étiquettes ${etiqs[i].id} et ${etiqs[j].id}`);
        }
        // Aucune autre flèche ne passe dessous.
        for (const s of r.traces.filter((t) => t !== etiqs[i]).flatMap(troncons)) {
          const [x1, x2, y1, y2] = s.hz ? [s.lo, s.hi, s.c, s.c] : [s.c, s.c, s.lo, s.hi];
          assert.ok(!(x2 > a.x && x1 < a.x + a.w && y2 > a.y && y1 < a.y + a.h), `tirage ${k} : ${s.t.id} passe sous l'étiquette de ${etiqs[i].id}`);
        }
      }
    }
  });

  test('U-ROU-13 30 nœuds et 60 flèches routés en moins de 10 ms', () => {
    let pire = 0;
    for (let k = 0; k < 5; k += 1) {
      const p = pipelineAuHasard(9000 + k, { noeuds: 30, fleches: 60 });
      assert.equal(plRouter(p.noeuds, p.fleches).traces.length, 60);
      for (let i = 0; i < 60; i += 1) plRouter(p.noeuds, p.fleches);          // à chaud
      // Le meilleur de 40 appels : la mesure du calcul, pas celle d'une machine occupée ailleurs.
      let mieux = Infinity;
      for (let i = 0; i < 40; i += 1) {
        const t0 = process.hrtime.bigint();
        plRouter(p.noeuds, p.fleches);
        mieux = Math.min(mieux, Number(process.hrtime.bigint() - t0) / 1e6);
      }
      pire = Math.max(pire, mieux);
    }
    assert.ok(pire < 10, `${pire.toFixed(2)} ms`);
  });
});

describe('Pipelines — routage des flèches : les formes de tracé', () => {
  test('U-ROU-07 colonne suivante : 3 tronçons sur une autre ligne comme sur la même, 1 seul à hauteur égale', () => {
    const r = plRouter([N('a', 0, 0), N('b', 1, 0), N('c', 1, 1)], [F('f1', 'a', 'b'), F('f2', 'a', 'c', { issue: 'echec' })]);
    assert.equal(trace(r, 'f1').points.length, 4);
    assert.equal(trace(r, 'f2').points.length, 4);
    for (const t of r.traces) assert.ok(dans(t.points[1][0], r.couloirsV[1], 'x'), 'la voie est dans le couloir entre les deux colonnes');
    // Sorties (zone des issues) et entrées (zone de l'en-tête) ne sont jamais à la même hauteur dans la grille :
    // le tracé en un tronçon est la réduction d'un tracé dont sortie et entrée s'alignent.
    assert.deepEqual(plSimplifier([[190, 47], [209, 47], [209, 47], [228, 47]]), [[190, 47], [228, 47]]);
    assert.equal(plCheminSvg([[190, 47], [228, 47]]), 'M190 47 L228 47');
  });

  test('U-ROU-08 plus loin à droite : 5 tronçons, par le couloir horizontal attendu', () => {
    const r = plRouter([N('a', 0, 0), N('b', 1, 0), N('c', 2, 0), N('d', 2, 1), N('e', 0, 1)],
      [F('meme', 'a', 'c'), F('bas', 'a', 'd', { issue: 'echec' }), F('haut', 'e', 'c')]);
    for (const [id, couloir] of [['meme', 0], ['bas', 1], ['haut', 1]]) {
      const t = trace(r, id);
      assert.equal(t.points.length, 6, id);
      assert.equal(t.couloirH, couloir);
      assert.ok(dans(t.points[2][1], r.couloirsH[couloir], 'y') && t.points[2][1] === t.points[3][1], `${id} : couloir horizontal ${couloir}`);
      assert.ok(dans(t.points[1][0], r.couloirsV[1], 'x'), `${id} : départ juste après la source`);
      assert.ok(dans(t.points[4][0], r.couloirsV[2], 'x'), `${id} : arrivée juste avant la cible`);
      assert.equal(t.retour, false);
    }
  });

  test('U-ROU-09 largeur d\'un couloir : 0, 1, 4 voies', () => {
    const noeuds = [N('a', 0, 0, ['i1', 'i2', 'i3', 'i4']), N('b', 1, 0), N('c', 1, 1), N('d', 1, 2), N('e', 1, 3)];
    const fl = (n) => ['b', 'c', 'd', 'e'].slice(0, n).map((v, i) => ({ id: `f${i}`, de: 'a', issue: `i${i + 1}`, vers: v }));
    assert.equal(P.PL_COULOIR_MIN, 38);
    assert.equal(plRouter(noeuds, fl(0)).couloirsV[1].w, 38);
    assert.equal(plRouter(noeuds, fl(1)).couloirsV[1].w, 38);
    const r4 = plRouter(noeuds, fl(4));
    assert.equal(r4.couloirsV[1].voies, 4);
    assert.equal(r4.couloirsV[1].w, P.PL_MARGE + 3 * P.PL_PAS + P.PL_MARGE);
    // Voies horizontales : pas de 14.
    const h = plRouter([N('a', 0, 0), N('b', 1, 0), N('c', 2, 0), N('d', 3, 0)], [F('f1', 'd', 'a', { max: 1 }), F('f2', 'c', 'b', { max: 1 }), F('f3', 'd', 'b', { issue: 'echec', max: 1 })]);
    assert.equal(h.couloirsH[1].w, undefined);
    assert.equal(h.couloirsH[1].h, 2 * P.PL_MARGE + 2 * P.PL_PAS_H);
    assert.equal(h.couloirsH[0].h, 38);
  });

  test('U-ROU-10 ajouter une flèche dans un couloir : il s\'élargit, les colonnes à droite se décalent', () => {
    const noeuds = [N('a', 0, 0, ['i1', 'i2', 'i3']), N('b', 1, 0), N('c', 1, 1), N('d', 1, 2), N('z', 2, 0)];
    const f2 = [{ id: 'f1', de: 'a', issue: 'i1', vers: 'b' }, { id: 'f2', de: 'a', issue: 'i2', vers: 'c' }];
    const avant = plRouter(noeuds, f2), apres = plRouter(noeuds, [...f2, { id: 'f3', de: 'a', issue: 'i3', vers: 'd' }]);
    assert.equal(apres.couloirsV[1].w, avant.couloirsV[1].w + P.PL_PAS);
    assert.equal(apres.boites.a.x, avant.boites.a.x);
    for (const cle of ['b', 'z']) assert.equal(apres.boites[cle].x, avant.boites[cle].x + P.PL_PAS);
    assert.equal(apres.largeur, avant.largeur + P.PL_PAS);
  });

  test('U-ROU-11 points d\'entrée de trois flèches sur un nœud : distincts, de haut en bas selon l\'origine', () => {
    const r = plRouter([N('haut', 0, 0), N('direct', 1, 1), N('t', 2, 1), N('boucle', 3, 1)],
      [F('z-bas', 'boucle', 't', { max: 2 }), F('m-direct', 'direct', 't'), F('a-haut', 'haut', 't')]);
    const e = r.boites.t.entrees;
    assert.ok(e['a-haut'].y < e['m-direct'].y && e['m-direct'].y < e['z-bas'].y);
    assert.equal(e['m-direct'].y - e['a-haut'].y, 10);
    assert.equal(e['m-direct'].y, r.boites.t.y + 18, 'autour de l\'en-tête');
    assert.ok(Object.values(e).every((p) => p.x === r.boites.t.x));
    // L'ordre ne vient pas des identifiants : les mêmes flèches, renommées à l'envers.
    const r2 = plRouter([N('haut', 0, 0), N('direct', 1, 1), N('t', 2, 1), N('boucle', 3, 1)],
      [F('a', 'boucle', 't', { max: 2 }), F('m', 'direct', 't'), F('z', 'haut', 't')]);
    assert.ok(r2.boites.t.entrees.z.y < r2.boites.t.entrees.m.y && r2.boites.t.entrees.m.y < r2.boites.t.entrees.a.y);
    assert.equal(r.croisements, 0);
  });

  test('U-ROU-12 ordre des voies : deux flèches qui descendent du même nœud ne se croisent pas', () => {
    const noeuds = [N('a', 0, 0, ['i1', 'i2']), N('b', 1, 1), N('c', 1, 2), N('d', 2, 1), N('e', 2, 2)];
    const r = plRouter(noeuds, [{ id: 'f1', de: 'a', issue: 'i1', vers: 'b' }, { id: 'f2', de: 'a', issue: 'i2', vers: 'c' }]);
    assert.equal(r.croisements, 0);
    assert.equal(croisementsEntre(r, 'f1', 'f2'), 0);
    assert.ok(trace(r, 'f2').points[1][0] < trace(r, 'f1').points[1][0], 'la source la plus basse à gauche');
    // Et par les couloirs horizontaux (tracés en 5).
    const l = plRouter(noeuds, [{ id: 'f1', de: 'a', issue: 'i1', vers: 'd' }, { id: 'f2', de: 'a', issue: 'i2', vers: 'e' }]);
    assert.equal(l.croisements, 0);
  });

  test('U-ROU-14 la boîte grandit quand elle reçoit plus de flèches que son en-tête n\'en loge', () => {
    const noeuds = [N('s', 0, 0, ['i1', 'i2', 'i3', 'i4', 'i5', 'i6']), N('t', 1, 0), N('dessous', 1, 1)];
    const fl = (n) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, de: 's', issue: `i${i + 1}`, vers: 't' }));
    const peu = plRouter(noeuds, fl(3)), trop = plRouter(noeuds, fl(6));
    assert.equal(peu.boites.t.h, 36 + 2 * 22);
    assert.equal(peu.boites.t.entete, 36);
    assert.equal(trop.boites.t.entete, 5 * 10 + 16);
    assert.equal(trop.boites.t.h, trop.boites.t.entete + 2 * 22);
    assert.equal(trop.boites.dessous.y - peu.boites.dessous.y, trop.boites.t.entete - 36, 'la ligne du dessous descend d\'autant');
    const ys = Object.values(trop.boites.t.entrees).map((p) => p.y).sort((a, b) => a - b);
    assert.equal(new Set(ys).size, 6);
    assert.ok(ys[0] > trop.boites.t.y && ys[5] < trop.boites.t.y + trop.boites.t.entete, 'les six entrées tiennent dans l\'en-tête');
    // Les issues commencent sous l'en-tête agrandi.
    assert.equal(trop.boites.t.sorties.fait.y, trop.boites.t.y + trop.boites.t.entete + 11);
  });

  test('U-ROU-15 retour : couloir du dessous sur une même ligne, couloir entre les deux sur des lignes différentes', () => {
    const r = plRouter([N('a', 0, 0), N('b', 1, 0), N('c', 2, 0), N('d', 2, 1), N('e', 1, 2)],
      [F('meme', 'c', 'a', { max: 3 }), F('monte', 'd', 'b', { max: 2 }), F('colonne', 'b', 'e'), F('descend', 'c', 'e', { issue: 'echec' })]);
    for (const [id, couloir] of [['meme', 1], ['monte', 1], ['colonne', 2], ['descend', 2]]) {
      const t = trace(r, id);
      assert.equal(t.retour, true, id);
      assert.equal(t.points.length, 6, id);
      assert.ok(dans(t.points[2][1], r.couloirsH[couloir], 'y'), `${id} : couloir horizontal ${couloir}`);
      assert.ok(t.points[3][0] < t.points[2][0], `${id} : parcouru vers la gauche`);
    }
    assert.equal(trace(r, 'meme').boucle, true);
    assert.equal(trace(r, 'colonne').boucle, false);
  });

  test('U-ROU-16 flèche d\'un nœud vers lui-même : la forme « retour », sans traverser sa boîte', () => {
    const r = plRouter([N('a', 0, 0), N('b', 1, 0)], [F('soi', 'b', 'b', { max: 4 }), F('f', 'a', 'b')]);
    const t = trace(r, 'soi'), b = r.boites.b;
    assert.equal(t.points.length, 6);
    assert.equal(t.retour, true);
    assert.ok(dans(t.points[2][1], r.couloirsH[1], 'y'), 'par le couloir du dessous');
    assert.ok(t.points[1][0] > b.x + b.w && t.points[4][0] < b.x, 'contourne la boîte : à droite, dessous, à gauche');
    assert.ok(t.points[2][1] > b.y + b.h);
    assert.deepEqual(t.points[5], [b.x, b.entrees.soi.y]);
    assert.ok(b.entrees.f.y < b.entrees.soi.y, 'la boucle entre sous la liaison directe');
  });

  test('U-ROU-17 deux boucles dont l\'une contient l\'autre : emboîtées, aucun croisement entre elles', () => {
    const noeuds = [N('a', 0, 0), N('b', 1, 0), N('c', 2, 0), N('d', 3, 0)];
    const r = plRouter(noeuds, [F('grande', 'd', 'a', { max: 3 }), F('petite', 'c', 'b', { max: 2 })]);
    const g = trace(r, 'grande'), p = trace(r, 'petite');
    assert.equal(croisementsEntre(r, 'grande', 'petite'), 0);
    assert.equal(r.croisements, 0);
    assert.ok(p.points[2][1] < g.points[2][1], 'la plus courte au plus près de la ligne');
    assert.equal(g.points[2][1] - p.points[2][1], P.PL_PAS_H);
    assert.ok(g.points[3][0] < p.points[3][0] && p.points[2][0] < g.points[2][0], 'l\'une contient l\'autre');
    // Même chose au-dessus d'une ligne, pour deux flèches qui sautent des colonnes.
    const h = plRouter([...noeuds, N('e', 4, 0)], [F('grande', 'a', 'e'), F('petite', 'b', 'd')]);
    assert.equal(h.croisements, 0);
    assert.ok(trace(h, 'petite').points[2][1] > trace(h, 'grande').points[2][1]);
  });

  test('U-ROU-18 plusieurs flèches depuis la même issue : un tronc commun, puis une dérivation', () => {
    const noeuds = [N('a', 0, 1), N('b', 1, 0), N('c', 1, 1), N('d', 1, 2), N('e', 3, 2), N('x', 0, 2)];
    const r = plRouter(noeuds, [F('f1', 'a', 'b'), F('f2', 'a', 'c'), F('f3', 'a', 'd'), F('f4', 'a', 'e'), F('seule', 'x', 'd')]);
    const groupe = ['f1', 'f2', 'f3', 'f4'].map((id) => trace(r, id));
    const xTronc = groupe[0].points[1][0];
    for (const t of groupe) {
      assert.ok(t.tronc >= 2 && t.derivation, t.id);
      assert.deepEqual(t.points[0], groupe[0].points[0], 'même point de sortie');
      assert.equal(t.points[1][0], xTronc, 'même voie de départ');
      assert.deepEqual(t.points[t.tronc - 1], [t.derivation.x, t.derivation.y], 'le tronc finit à la dérivation');
      assert.equal(t.derivation.x, xTronc, 'la dérivation est sur le tronc');
      // Chaque point du tronc est sur le tracé d'une autre flèche du groupe.
      for (const [x, y] of t.points.slice(0, t.tronc)) {
        assert.ok(groupe.some((u) => u !== t && troncons(u).some((s) => (s.hz ? s.c === y && x >= s.lo && x <= s.hi : s.c === x && y >= s.lo && y <= s.hi))), t.id);
      }
    }
    assert.equal(new Set(groupe.map((t) => t.points[t.points.length - 1].join(','))).size, 4, 'quatre entrées distinctes');
    assert.equal(r.couloirsV[1].voies, 2, 'une seule voie pour les quatre départs, une pour la flèche seule');
    assert.deepEqual([trace(r, 'seule').tronc, trace(r, 'seule').derivation], [0, null]);
    // Seul partage admis : hors de cette issue, aucun tronçon commun.
    const segs = r.traces.flatMap(troncons);
    let partages = 0;
    for (const a of segs) {
      for (const b of segs) {
        if (a.t === b.t || a.hz !== b.hz || a.c !== b.c || a.hi <= b.lo || b.hi <= a.lo) continue;
        partages += 1;
        assert.ok(memeIssue(a.t, b.t), `${a.t.id} et ${b.t.id}`);
      }
    }
    assert.ok(partages > 0);
    assert.match(plCheminSvg(trace(r, 'f4').points), /^M[\d. ]+( L[\d. ]+ Q[\d. ]+)+ L[\d. ]+$/);
  });

  test('U-ROU-19 étiquettes de boucles sur des voies voisines : rectangles disjoints, chacune dans son tronçon', () => {
    const noeuds = [N('a', 0, 0), N('b', 1, 0), N('c', 2, 0), N('d', 3, 0)];
    const r = plRouter(noeuds, [F('g', 'd', 'a', { max: 3 }), F('p', 'c', 'b', { max: 2 }), F('m', 'd', 'b', { issue: 'echec', max: 5, libelle: 'encore' })]);
    const [g, p, m] = ['g', 'p', 'm'].map((id) => trace(r, id));
    assert.deepEqual([g, p, m].map((t) => t.etiquette.texte), ['↺ ×3', '↺ ×2', '↺ ×5 encore']);
    for (const t of [g, p, m]) {
      const e = t.etiquette, x1 = Math.min(t.points[2][0], t.points[3][0]), x2 = Math.max(t.points[2][0], t.points[3][0]);
      assert.equal(e.y + e.h / 2, t.points[2][1], 'posée sur le tronçon horizontal le plus long');
      assert.ok(e.x > x1 && e.x + e.w < x2, 'ne déborde pas');
    }
    for (const [a, b] of [[g, p], [g, m], [p, m]]) {
      const ea = a.etiquette, eb = b.etiquette;
      assert.ok(ea.x + ea.w <= eb.x || eb.x + eb.w <= ea.x || ea.y + ea.h <= eb.y || eb.y + eb.h <= ea.y);
    }
    // Trop longue : coupée ; sans place du tout (liaison directe) : absente. Le texte vient de l'appelant s'il le fournit.
    const long = plRouter(noeuds, [F('l', 'c', 'a', { max: 2, libelle: 'x'.repeat(200) }), F('d', 'a', 'b', { libelle: 'trop long pour une liaison directe' })]);
    assert.equal(trace(long, 'l').etiquette.coupee, true);
    assert.match(trace(long, 'l').etiquette.texte, /^↺ ×2 x+…$/);
    assert.equal(trace(long, 'd').etiquette, null);
    const compte = plRouter(noeuds, [F('g', 'd', 'a', { max: 3 })], { etiquette: (f) => `↺ 2/${f.max}` });
    assert.equal(trace(compte, 'g').etiquette.texte, '↺ 2/3');
  });

  test('U-ROU-21 le pipeline d\'exemple : 6 croisements au plus (compte figé)', () => {
    const r = plRouter(EX_NOEUDS, EX_FLECHES);
    assert.equal(r.traces.length, 13);
    assert.equal(r.traces.filter((t) => t.boucle).length, 3);
    assert.ok(r.croisements <= 6, `${r.croisements} croisements`);
    assert.equal(r.croisements, new Set(contacts(r).map((c) => `${c.x},${c.y}`)).size, 'le compte rendu est celui des points de croisement');
    assert.deepEqual(r.traces.filter((t) => t.etiquette).map((t) => t.etiquette.texte), ['↺ ×3', '↺ ×2', '↺ ×2']);
  });
});

describe('Pipelines — Ranger, poser, compacter', () => {
  const appliquer = (noeuds, pos) => noeuds.map((n) => ({ ...n, ...pos[n.cle] }));
  const eparpille = (noeuds, k) => { const rnd = graine(k); return noeuds.map((n, i) => ({ ...n, col: Math.floor(rnd() * 6), lig: i })); };

  test('U-ROU-22 Ranger : colonne = plus long chemin depuis le déclencheur, sans les boucles — toute flèche ordinaire va vers la droite', () => {
    const pos = plRanger(eparpille(EX_NOEUDS, 1), EX_FLECHES);
    assert.deepEqual(['depart', 'codage', 'review', 'cond', 'verif', 'tests', 'mr'].map((c) => pos[c].col), [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual([pos.retours.col, pos.diag.col, pos.approb.col], [4, 5, 5]);
    for (const f of EX_FLECHES) if (f.max == null) assert.ok(pos[f.vers].col > pos[f.de].col, f.id);
    // Le plus LONG chemin : un raccourci ne ramène pas sa cible à gauche.
    const p2 = plRanger([N('a', 0, 0), N('b', 0, 0), N('c', 0, 0)], [F('f1', 'a', 'b'), F('f2', 'b', 'c'), F('f3', 'a', 'c', { issue: 'echec' })]);
    assert.deepEqual([p2.a.col, p2.b.col, p2.c.col], [0, 1, 2]);
    // Sur des graphes au hasard rendus sans cycle : même garantie, et une case par nœud.
    for (const { k, noeuds, fleches } of TIRAGES.slice(0, 200)) {
      const rang = new Map(noeuds.map((n, i) => [n.cle, i]));
      const fl = fleches.map((f) => (rang.get(f.de) < rang.get(f.vers) || f.max != null ? f : { ...f, max: 1 }));
      const p = plRanger(noeuds, fl);
      for (const f of fl) if (f.max == null) assert.ok(p[f.vers].col > p[f.de].col, `tirage ${k}, ${f.id}`);
      assert.equal(new Set(noeuds.map((n) => `${p[n.cle].col}:${p[n.cle].lig}`)).size, noeuds.length, `tirage ${k} : une case par nœud`);
      // Un pipeline invalide (cycle de flèches ordinaires) se range quand même, sans superposition.
      const q = plRanger(noeuds, fleches);
      assert.equal(new Set(noeuds.map((n) => `${q[n.cle].col}:${q[n.cle].lig}`)).size, noeuds.length, `tirage ${k} (cycles)`);
    }
  });

  test('U-ROU-23 Ranger : le chemin des premières issues est sur la ligne du haut', () => {
    const pos = plRanger(eparpille(EX_NOEUDS, 2), EX_FLECHES);
    for (const cle of ['depart', 'codage', 'review', 'cond', 'verif', 'tests', 'mr']) assert.equal(pos[cle].lig, 0, cle);
    for (const cle of ['retours', 'diag', 'approb']) assert.ok(pos[cle].lig > 0, cle);
    assert.ok(pos.diag.lig < pos.approb.lig, 'les branches dans l\'ordre des issues');
    const range = plRouter(appliquer(EX_NOEUDS, pos), EX_FLECHES);
    assert.ok(range.croisements <= 6, `${range.croisements} croisements une fois rangé`);
  });

  test('U-ROU-24 Ranger deux fois : même résultat', () => {
    for (const { k, noeuds, fleches } of [{ k: 'exemple', noeuds: eparpille(EX_NOEUDS, 3), fleches: EX_FLECHES }, ...TIRAGES.slice(0, 200)]) {
      const un = plRanger(noeuds, fleches);
      assert.deepEqual(plRanger(appliquer(noeuds, un), fleches), un, `tirage ${k}`);
      assert.deepEqual(plGrilleCompacter(appliquer(noeuds, un)), un, `tirage ${k} : déjà compacté`);
    }
  });

  test('U-ROU-25 poser un nœud sur une case occupée insère une ligne, sur un couloir une colonne ou une ligne ; rien ne se superpose', () => {
    const noeuds = [N('a', 0, 0), N('b', 1, 0), N('c', 1, 1), N('d', 2, 1)];
    // Case occupée (celle de b) : une ligne s'insère là, b et tout ce qui est dessous descendent.
    assert.deepEqual(plGrillePoser(noeuds, 'd', { col: 1, lig: 0 }), { a: { col: 0, lig: 1 }, b: { col: 1, lig: 1 }, c: { col: 1, lig: 2 }, d: { col: 1, lig: 0 } });
    // Case libre : un simple déplacement.
    assert.deepEqual(plGrillePoser(noeuds, 'd', { col: 0, lig: 1 }), { a: { col: 0, lig: 0 }, b: { col: 1, lig: 0 }, c: { col: 1, lig: 1 }, d: { col: 0, lig: 1 } });
    // Couloir vertical : une colonne s'insère avant la colonne 1.
    assert.deepEqual(plGrillePoser(noeuds, 'a', { couloir: 'col', index: 1 }), { a: { col: 0, lig: 0 }, b: { col: 1, lig: 0 }, c: { col: 1, lig: 1 }, d: { col: 2, lig: 1 } });
    assert.deepEqual(plGrillePoser(noeuds, 'd', { couloir: 'col', index: 1 }), { a: { col: 0, lig: 0 }, b: { col: 2, lig: 0 }, c: { col: 2, lig: 1 }, d: { col: 1, lig: 1 } });
    // Couloir horizontal : une ligne s'insère avant la ligne 1.
    assert.deepEqual(plGrillePoser(noeuds, 'a', { couloir: 'lig', index: 1 }), { a: { col: 0, lig: 1 }, b: { col: 1, lig: 0 }, c: { col: 1, lig: 2 }, d: { col: 2, lig: 2 } });
    // Un nœud nouveau, sur une case occupée puis sur un couloir.
    assert.deepEqual(plGrillePoser(noeuds, 'n', { col: 1, lig: 1 }).n, { col: 1, lig: 1 });
    assert.deepEqual(plGrillePoser(noeuds, 'n', { col: 1, lig: 1 }).c, { col: 1, lig: 2 });
    assert.deepEqual(plGrillePoser(noeuds, 'n', { couloir: 'col', index: 0, lig: 1 }).n, { col: 0, lig: 1 });
    // Au hasard : jamais deux nœuds sur une case, grille toujours compacte.
    for (const { k, noeuds: ns } of TIRAGES.slice(0, 200)) {
      const rnd = graine(k), ent = (n) => Math.floor(rnd() * n);
      const cle = rnd() < 0.2 ? 'nouveau' : ns[ent(ns.length)].cle;
      const cible = [{ col: ent(8), lig: ent(6) }, { couloir: 'col', index: ent(8) }, { couloir: 'lig', index: ent(6) }][ent(3)];
      const pos = plGrillePoser(ns, cle, cible), cles = Object.keys(pos);
      assert.equal(cles.length, ns.length + (cle === 'nouveau' ? 1 : 0), `tirage ${k}`);
      assert.equal(new Set(cles.map((c) => `${pos[c].col}:${pos[c].lig}`)).size, cles.length, `tirage ${k} : superposition`);
      for (const champ of ['col', 'lig']) {
        const vals = new Set(cles.map((c) => pos[c][champ]));
        assert.equal(Math.max(...vals), vals.size - 1, `tirage ${k} : ${champ} vide`);
      }
    }
  });

  test('U-ROU-26 retirer le dernier nœud d\'une ligne ou d\'une colonne : elle disparaît', () => {
    const noeuds = [N('a', 0, 0), N('b', 1, 1), N('c', 2, 2), N('d', 2, 0)];
    assert.deepEqual(plGrilleCompacter(noeuds.filter((n) => n.cle !== 'b')), { a: { col: 0, lig: 0 }, c: { col: 1, lig: 1 }, d: { col: 1, lig: 0 } });
    assert.deepEqual(plGrilleCompacter(noeuds), { a: { col: 0, lig: 0 }, b: { col: 1, lig: 1 }, c: { col: 2, lig: 2 }, d: { col: 2, lig: 0 } });
    // Déplacer le seul nœud d'une colonne et d'une ligne : les deux se referment.
    assert.deepEqual(plGrillePoser(noeuds, 'b', { col: 0, lig: 2 }), { a: { col: 0, lig: 0 }, b: { col: 0, lig: 1 }, c: { col: 1, lig: 1 }, d: { col: 1, lig: 0 } });
    assert.deepEqual(plGrilleCompacter([]), {});
  });

  test('fermer un cycle : les flèches de boucle ne comptent pas', () => {
    assert.equal(plFermeUnCycle(EX_FLECHES, 'mr', 'depart'), true);
    assert.equal(plFermeUnCycle(EX_FLECHES, 'verif', 'verif'), true);
    assert.equal(plFermeUnCycle(EX_FLECHES, 'diag', 'mr'), false);
    assert.equal(plFermeUnCycle(EX_FLECHES, 'review', 'retours'), false, 'retours → review est une boucle (max) : elle ne ferme rien');
    assert.equal(plFermeUnCycle(EX_FLECHES, 'retours', 'cond'), true);
    assert.equal(plFermeUnCycle([], 'a', 'b'), false);
  });

  test('chemin SVG : coins arrondis, rayon réduit sur un tronçon court', () => {
    assert.equal(plCheminSvg([[0, 0], [20, 0], [20, 40], [60, 40]]), 'M0 0 L13 0 Q20 0 20 7 L20 33 Q20 40 27 40 L60 40');
    assert.equal(plCheminSvg([[0, 0], [20, 0], [20, 6], [60, 6]]), 'M0 0 L17 0 Q20 0 20 3 L20 3 Q20 6 23 6 L60 6');
    assert.equal(plCheminSvg([[0, 0], [20, 0], [20, 40]], 0), 'M0 0 L20 0 Q20 0 20 0 L20 40');
    assert.equal(plCheminSvg([[0, 0], [0, 10], [0, 30], [9, 30]]), 'M0 0 L0 25.5 Q0 30 4.5 30 L9 30');
    assert.equal(plCheminSvg([]), '');
  });
});
