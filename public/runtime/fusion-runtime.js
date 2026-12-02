'use strict';
/* LA FUSION À TROIS d'un fichier en conflit — le moteur de l'outil « Dépôt local → Résoudre »,
   à la manière d'IntelliJ : ta version à gauche, la leur à droite, le RÉSULTAT au milieu, qui part
   de l'ancêtre commun. Le même code tourne dans le navigateur (`window.FUSION`) et dans Node,
   où les tests le prennent sans démarrer l'application (même montage que ansi-runtime.js).

   Trois étages, tous purs :
     diff(a, b)               → les blocs de lignes qui diffèrent (Myers), en coordonnées a et b ;
     decouper(base, g, d)     → les CHANGEMENTS de la fusion : chacun a une plage dans la base, à
                                gauche, à droite, et dit d'où il vient (gauche, droite, les deux à
                                l'identique, ou conflit) ;
     creer / accepter / ignorer / editer
                              → l'état de l'outil : le texte du résultat et, pour chaque changement,
                                sa plage DANS le résultat et ce qu'on en a fait. La plage suit les
                                éditions à la main : c'est elle qui place couleurs, bandes et flèches.

   Un changement « des deux côtés à l'identique » n'est pas un conflit (IntelliJ non plus) : les
   deux branches ont fait la même chose. Deux changements qui se TOUCHENT en sont un, comme pour git. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FUSION = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const lignes = (t) => String(t == null ? '' : t).split('\n');
  const cle = (l, espaces) => (espaces ? l.replace(/\s+/g, ' ').trim() : l);
  // Au-delà, Myers coûte trop (mémoire en D²) : la zone qui diffère devient un seul bloc.
  const LIMITE_D = 2500;

  /* Myers sur deux tableaux d'entiers ; renvoie les blocs différents, ou null si trop coûteux. */
  function myers(a, b) {
    const n = a.length; const m = b.length;
    if (!n && !m) return [];
    if (!n || !m) return [{ a0: 0, a1: n, b0: 0, b1: m }];
    const max = n + m; const off = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace = [];
    let fin = -1;
    for (let d = 0; d <= max && fin < 0; d++) {
      if (d > LIMITE_D) return null;
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) { fin = d; break; }
      }
      trace.push(v.slice(off - d, off + d + 1));
    }
    // Remonter le chemin : on garde les diagonales, c'est-à-dire les lignes appariées.
    const paires = [];
    let x = n; let y = m;
    for (let d = fin; d > 0; d--) {
      const prec = trace[d - 1];
      const pv = (k) => prec[k + d - 1];
      const k = x - y;
      const bas = k === -d || (k !== d && pv(k - 1) < pv(k + 1));
      const pk = bas ? k + 1 : k - 1;
      const px = pv(pk); const py = px - pk;
      const sx = bas ? px : px + 1; const sy = bas ? py + 1 : py;
      while (x > sx && y > sy) { x--; y--; paires.push([x, y]); }
      x = px; y = py;
    }
    while (x > 0 && y > 0) { x--; y--; paires.push([x, y]); }
    paires.reverse();
    const blocs = [];
    let ia = 0; let ib = 0;
    for (const [pa, pb] of paires.concat([[n, m]])) {
      if (pa > ia || pb > ib) blocs.push({ a0: ia, a1: pa, b0: ib, b1: pb });
      ia = pa + 1; ib = pb + 1;
    }
    return blocs;
  }

  /* Les blocs de lignes qui diffèrent entre a et b (tableaux de lignes). `espaces` : deux lignes
     qui ne diffèrent que par les blancs sont égales. */
  function diff(a, b, { espaces = false } = {}) {
    const dico = new Map();
    const id = (s) => { const k = cle(s, espaces); let n = dico.get(k); if (n === undefined) { n = dico.size; dico.set(k, n); } return n; };
    const A = a.map(id); const B = b.map(id);
    let p = 0;
    while (p < A.length && p < B.length && A[p] === B[p]) p++;
    let s = 0;
    while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
    const x = A.slice(p, A.length - s); const y = B.slice(p, B.length - s);
    const blocs = myers(x, y) || [{ a0: 0, a1: x.length, b0: 0, b1: y.length }];
    return blocs.map((h) => ({ a0: h.a0 + p, a1: h.a1 + p, b0: h.b0 + p, b1: h.b1 + p }));
  }

  const egales = (a, b, espaces) => a.length === b.length && a.every((l, i) => cle(l, espaces) === cle(b[i], espaces));

  /* Les changements de la fusion, dans l'ordre du fichier. Chacun : `base`, `g`, `d` = [début, fin[
     en lignes, et `type` ∈ gauche | droite | deux | conflit. */
  function decouper(base, gauche, droite, { espaces = false } = {}) {
    const B = lignes(base); const G = lignes(gauche); const D = lignes(droite);
    const tous = diff(B, G, { espaces }).map((h) => ({ ...h, cote: 'g' }))
      .concat(diff(B, D, { espaces }).map((h) => ({ ...h, cote: 'd' })))
      .sort((x, y) => x.a0 - y.a0 || x.a1 - y.a1);
    const changes = [];
    const decal = { g: 0, d: 0 };          // écart de lignes de chaque côté, avant la position courante
    let i = 0;
    while (i < tous.length) {
      const groupe = [tous[i]];
      let a0 = tous[i].a0; let a1 = tous[i].a1;
      i += 1;
      // Se chevauchent ou se touchent : un seul changement.
      while (i < tous.length && tous[i].a0 <= a1) {
        a1 = Math.max(a1, tous[i].a1);
        groupe.push(tous[i]); i += 1;
      }
      const plage = (cote) => {
        const hs = groupe.filter((h) => h.cote === cote);
        if (!hs.length) return [a0 + decal[cote], a1 + decal[cote]];
        const premier = hs[0]; const dernier = hs[hs.length - 1];
        return [premier.b0 - (premier.a0 - a0), dernier.b1 + (a1 - dernier.a1)];
      };
      const g = plage('g'); const d = plage('d');
      const aG = groupe.some((h) => h.cote === 'g'); const aD = groupe.some((h) => h.cote === 'd');
      let type = aG ? 'gauche' : 'droite';
      if (aG && aD) type = egales(G.slice(g[0], g[1]), D.slice(d[0], d[1]), espaces) ? 'deux' : 'conflit';
      changes.push({ id: changes.length, type, base: [a0, a1], g, d });
      decal.g = g[1] - a1; decal.d = d[1] - a1;
    }
    return { B, G, D, changes };
  }

  /* ---------- L'état de l'outil ---------- */

  // Le côté qu'un changement attend : un changement d'un seul côté n'attend que celui-là.
  const cotesDe = (c) => (c.type === 'gauche' ? ['g'] : c.type === 'droite' ? ['d'] : ['g', 'd']);
  const resolu = (c) => c.edite || (c.type === 'deux' ? !!(c.pris.g || c.pris.d) : cotesDe(c).every((k) => c.pris[k]));

  function creer(base, gauche, droite, opts = {}) {
    const { B, G, D, changes } = decouper(base, gauche, droite, opts);
    for (const c of changes) { c.r = [c.base[0], c.base[1]]; c.pris = { g: null, d: null }; c.edite = false; }
    return { G, D, R: B.slice(), changes };
  }

  function decaler(etat, apres, delta, sauf) {
    if (!delta) return;
    for (const c of etat.changes) {
      if (c === sauf) continue;
      if (c.r[0] >= apres) { c.r[0] += delta; c.r[1] += delta; }
    }
  }

  /* Prendre un côté (flèche » ou «). Sur un conflit dont l'autre côté est déjà pris, ses lignes
     s'AJOUTENT à la suite : c'est « les deux », dans l'ordre où on les a prises. */
  function accepter(etat, id, cote) {
    const c = etat.changes[id]; if (!c || !cotesDe(c).includes(cote) || c.pris[cote] === 'pris') return false;
    const src = (cote === 'g' ? etat.G : etat.D).slice(...c[cote]);
    const autre = cote === 'g' ? 'd' : 'g';
    if (c.type === 'conflit' && c.pris[autre] === 'pris') {
      etat.R.splice(c.r[1], 0, ...src);
      const fin = c.r[1];
      c.r[1] += src.length;
      decaler(etat, fin, src.length, c);
    } else {
      const avant = c.r[1] - c.r[0];
      etat.R.splice(c.r[0], avant, ...src);
      const fin = c.r[1];
      c.r[1] = c.r[0] + src.length;
      decaler(etat, fin, src.length - avant, c);
    }
    c.pris[cote] = 'pris';
    if (c.type === 'deux') c.pris[autre] = 'pris';
    return true;
  }

  // Ignorer un côté (×) : le résultat ne bouge pas, le changement est tranché de ce côté.
  function ignorer(etat, id, cote) {
    const c = etat.changes[id]; if (!c || !cotesDe(c).includes(cote) || c.pris[cote]) return false;
    c.pris[cote] = 'ignore';
    if (c.type === 'deux') c.pris[cote === 'g' ? 'd' : 'g'] = 'ignore';
    return true;
  }

  // La baguette : tout ce qui n'est pas en conflit, d'un côté ('g' | 'd') ou des deux ('tout').
  function appliquerSansConflit(etat, quoi = 'tout') {
    let n = 0;
    for (const c of etat.changes) {
      if (resolu(c) || c.type === 'conflit') continue;
      if (c.type === 'deux' || (c.type === 'gauche' && quoi !== 'd') || (c.type === 'droite' && quoi !== 'g')) {
        if (accepter(etat, c.id, c.type === 'droite' ? 'd' : 'g')) n += 1;
      }
    }
    return n;
  }

  /* Une édition à la main : le nouveau texte complet du résultat. On retrouve la zone touchée
     (préfixe et suffixe communs) et on recale les plages ; un changement touché passe « édité ». */
  function editer(etat, texte) {
    const N = lignes(texte); const A = etat.R;
    let p = 0;
    while (p < A.length && p < N.length && A[p] === N[p]) p++;
    let s = 0;
    while (s < A.length - p && s < N.length - p && A[A.length - 1 - s] === N[N.length - 1 - s]) s++;
    const finAncien = A.length - s; const delta = N.length - A.length;
    if (p === A.length && p === N.length) return false;
    for (const c of etat.changes) {
      const [a, b] = c.r;
      const vide = a === b;
      if (b < p || (b === p && !vide)) continue;                                        // avant la zone
      if (a >= finAncien && (a > p || (finAncien === p && !vide))) { c.r[0] += delta; c.r[1] += delta; continue; }   // après
      c.r = [Math.min(a, p), Math.max(b, finAncien) + delta];
      c.edite = true;
    }
    etat.R = N;
    return true;
  }

  const texte = (etat) => etat.R.join('\n');

  function compter(etat) {
    let changements = 0; let conflits = 0;
    for (const c of etat.changes) if (!resolu(c)) { if (c.type === 'conflit') conflits += 1; else changements += 1; }
    return { changements, conflits };
  }

  // Le prochain changement non tranché après (sens 1) ou avant (sens -1) une ligne du résultat.
  function prochain(etat, ligne, sens = 1) {
    const restants = etat.changes.filter((c) => !resolu(c));
    if (!restants.length) return null;
    if (sens > 0) return restants.find((c) => c.r[0] > ligne) || restants[0];
    return [...restants].reverse().find((c) => c.r[0] < ligne) || restants[restants.length - 1];
  }

  /* Faire correspondre une ligne d'un volet ('g' | 'r' | 'd') à un autre : 1 pour 1 hors des
     changements, en proportion dedans. C'est ce qui synchronise le défilement des trois volets. */
  function correspondance(etat, ligne, de, vers) {
    let finDe = 0; let finVers = 0;
    for (const c of etat.changes) {
      const [d0, d1] = c[de]; const [v0, v1] = c[vers];
      if (ligne < d0) return finVers + (ligne - finDe);
      if (ligne < d1) return v0 + ((ligne - d0) * (v1 - v0)) / Math.max(1, d1 - d0);
      finDe = d1; finVers = v1;
    }
    return finVers + (ligne - finDe);
  }

  const instantane = (etat) => JSON.stringify({ R: etat.R, c: etat.changes.map((c) => [c.r, c.pris, c.edite]) });
  function restaurer(etat, snap) {
    const o = JSON.parse(snap);
    etat.R = o.R;
    o.c.forEach(([r, pris, edite], i) => { Object.assign(etat.changes[i], { r, pris, edite }); });
  }

  return {
    lignes, diff, decouper, creer, accepter, ignorer, appliquerSansConflit, editer, texte,
    compter, prochain, correspondance, resolu, cotesDe, instantane, restaurer,
  };
}));
