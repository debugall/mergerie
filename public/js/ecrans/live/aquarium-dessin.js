'use strict';
/* Live, l'aquarium : LE DESSIN, dans le canvas que `aquarium.js` anime. Les couleurs viennent du thème (les
   propriétés `--mer-*`, `--sable`… de `live-aquarium.css`, elles-mêmes tirées des jetons du socle), résolues une
   fois par thème en triplets RVB pour pouvoir les mélanger image par image. Aucun dessin n'est emprunté : des
   formes simples, des courbes et des dégradés. */

/* ---------- Couleurs ---------- */
const LIVE_AQUA_TEINTES = ['mer-haut', 'mer-bas', 'sable', 'caillou', 'algue', 'creature', 'accent', 'green', 'red', 'amber', 'purple', 'muted', 'bg'];
// Les teintes nommées, résolues sous `canvas` : l'open space du bandeau (`openspace.js`) s'en sert avec les siennes.
function liveAquaCouleurs(canvas, teintes = LIVE_AQUA_TEINTES) {
  const sonde = document.createElement('span');
  sonde.style.display = 'none';
  (canvas.closest('.live-carte') || canvas.parentElement).appendChild(sonde);
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const out = {};
  for (const nom of teintes) {
    sonde.style.color = `var(--${nom})`;
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = '#000';
    pixel.fillStyle = getComputedStyle(sonde).color;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data;
    out[nom] = [r, g, b];
  }
  sonde.remove();
  return out;
}
const BLANC = [255, 255, 255]; const NOIR = [0, 0, 0];
const liveAquaMix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const liveAquaRgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

// La lumière suit l'heure : claire le matin, chaude au soir, sombre la nuit. Du décor, pas une donnée.
function liveAquaLumiere(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60;
  if (h < 6 || h >= 21.5) return { sombre: 0.38, chaud: 0 };
  if (h < 9) return { sombre: Math.max(0, 0.38 - (h - 6) * 0.15), chaud: 0.05 };
  if (h < 17) return { sombre: -0.06, chaud: 0 };
  return { sombre: Math.min(0.38, (h - 17) * 0.08), chaud: 0.12 };
}

/* ---------- Le décor : tiré une fois par taille, animé par `liveAquaDecorPas` ---------- */
function liveAquaDecor(w, h) {
  const sol = h * 0.86;
  const algues = [];
  for (let k = 0; k < Math.max(8, Math.round(w / 70)); k++) {
    algues.push({ x: liveAquaHasard(0, w), h: liveAquaHasard(0.12, 0.3) * h, seg: 7, phase: Math.random() * 6, epais: liveAquaHasard(3, 6), fond: k % 3 === 0, teinte: Math.random() });
  }
  return {
    sol,
    algues,
    rochers: [0.08, 0.37, 0.71, 0.9].map((x) => ({ x: x * w, rx: liveAquaHasard(16, 34), ry: liveAquaHasard(8, 14) })),
    corail: { x: w * liveAquaHasard(0.55, 0.65), h: h * 0.13 },
    anemone: { x: w * liveAquaHasard(0.22, 0.3) },
    coquillage: { x: w * liveAquaHasard(0.45, 0.5) },
    lointains: Array.from({ length: 6 }, () => ({ x: Math.random() * w, y: liveAquaHasard(0.1, 0.7) * h, v: liveAquaHasard(8, 16), sens: Math.random() < 0.5 ? -1 : 1, L: liveAquaHasard(12, 22), phase: Math.random() * 6 })),
    particules: Array.from({ length: 46 }, () => ({ x: Math.random() * w, y: Math.random() * h, r: liveAquaHasard(0.6, 1.6), phase: Math.random() * 6 })),
    meduse: { x: w * 0.3, y: h * 0.28, phase: 0 },
    crabe: { x: w * 0.1, v: 14, pause: 0 },
    events: [{ x: w * 0.08 }, { x: w * 0.71 }].map((v) => ({ ...v, t: Math.random() })),
    prochainVisiteur: liveAquaEtat.t + liveAquaHasard(15, 45),
  };
}

function liveAquaDecorPas(dt) {
  const E = liveAquaEtat; const D = E.decor;
  if (!D) return;
  D.lointains.forEach((f) => { f.x += f.v * f.sens * dt; f.phase += dt * 4; if (f.x < -40) f.x = E.w + 40; if (f.x > E.w + 40) f.x = -40; });
  D.particules.forEach((p) => { p.y -= dt * 4; p.x += Math.sin(E.t * 0.4 + p.phase) * dt * 3; if (p.y < -4) { p.y = E.h + 4; p.x = Math.random() * E.w; } });
  D.meduse.phase += dt;
  const c = D.crabe;
  if (c.pause > 0) c.pause -= dt;
  else {
    c.x += c.v * dt;
    if (c.x < 20 || c.x > E.w - 20) c.v = -c.v;
    if (Math.random() < dt * 0.15) c.pause = liveAquaHasard(1.5, 4);
  }
  // Les bulles du fond, par deux évents entre les rochers.
  D.events.forEach((ev) => {
    ev.t -= dt;
    if (ev.t <= 0 && E.bulles.length < 90) {
      E.bulles.push({ x: ev.x + liveAquaHasard(-4, 4), y: D.sol, r: liveAquaHasard(1.4, 3), vy: liveAquaHasard(-38, -24), phase: Math.random() * 6, eclat: 0, merge: false });
      ev.t = liveAquaHasard(0.5, 1.6);
    }
  });
  // Un visiteur rare — une tortue ou une raie — traverse lentement.
  if (!E.visiteur && E.t > D.prochainVisiteur) {
    const sens = Math.random() < 0.5 ? 1 : -1;
    E.visiteur = { genre: Math.random() < 0.5 ? 'tortue' : 'raie', sens, x: sens > 0 ? -80 : E.w + 80, y: liveAquaHasard(0.25, 0.6) * E.h, phase: 0 };
  }
  if (E.visiteur) {
    const v = E.visiteur;
    v.x += v.sens * 20 * dt; v.y += Math.sin(E.t * 0.5) * 4 * dt; v.phase += dt;
    if (v.x < -120 || v.x > E.w + 120) { E.visiteur = null; D.prochainVisiteur = E.t + liveAquaHasard(50, 110); }
  }
}

/* ---------- Une image ---------- */
function liveAquaDessiner() {
  const E = liveAquaEtat; const ctx = E.ctx; const C = E.couleurs; const D = E.decor;
  if (!ctx || !C || !D) return;
  const { w, h, t } = E;
  ctx.setTransform(E.dpr, 0, 0, E.dpr, 0, 0);
  const lum = liveAquaLumiere();
  const eau = (c) => liveAquaMix(liveAquaMix(c, NOIR, Math.max(0, lum.sombre)), lum.sombre < 0 ? BLANC : C.amber, lum.sombre < 0 ? -lum.sombre : lum.chaud);
  const haut = eau(C['mer-haut']); const bas = eau(C['mer-bas']);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, liveAquaRgb(haut)); g.addColorStop(1, liveAquaRgb(bas));
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  // Les rayons de lumière, qui oscillent.
  [0.14, 0.45, 0.76].forEach((x, k) => {
    const a = (0.06 + 0.04 * Math.sin(t * 0.4 + k * 2)) * (1 - Math.max(0, lum.sombre) * 2);
    if (a <= 0) return;
    const cx = x * w + Math.sin(t * 0.15 + k) * 20;
    const rg = ctx.createLinearGradient(0, 0, 0, h * 0.85);
    rg.addColorStop(0, liveAquaRgb(BLANC, a)); rg.addColorStop(1, liveAquaRgb(BLANC, 0));
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.moveTo(cx - 18, 0); ctx.lineTo(cx + 30, 0); ctx.lineTo(cx + 110, h * 0.85); ctx.lineTo(cx + 20, h * 0.85); ctx.closePath(); ctx.fill();
  });
  // Le lointain : de petites silhouettes pâles, et des particules en suspension.
  const lointain = liveAquaMix(bas, C.muted, 0.35);
  D.lointains.forEach((f) => liveAquaPetit(ctx, f.x, f.y, f.L, f.sens, f.phase, liveAquaRgb(lointain, 0.4)));
  ctx.fillStyle = liveAquaRgb(BLANC, 0.22);
  D.particules.forEach((p) => { ctx.globalAlpha = 0.5 + 0.5 * Math.sin(t + p.phase); ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill(); });
  ctx.globalAlpha = 1;
  D.algues.filter((a) => a.fond).forEach((a) => liveAquaAlgue(ctx, a, liveAquaMix(C.algue, bas, 0.45), t));
  liveAquaMeduse(ctx, D.meduse, C, t, w, h);
  liveAquaSol(ctx, D, C, bas, t, w, h);
  D.algues.filter((a) => !a.fond).forEach((a) => liveAquaAlgue(ctx, a, liveAquaMix(C.algue, a.teinte < 0.5 ? C.green : C.amber, a.teinte * 0.25), t));
  if (E.visiteur) liveAquaVisiteur(ctx, E.visiteur, C, bas);
  // Les poissons : le dépôt survolé s'éclaire, les autres s'effacent un peu.
  const proj = liveCarteEtat.depots[liveCarteEtat.projecteur];
  const vedette = proj ? proj.project : null;
  const ordre = [...E.poissons.values()].sort((a, b) => (a.projet === vedette) - (b.projet === vedette) || a.spec.longueur - b.spec.longueur);
  for (const p of ordre) {
    ctx.globalAlpha = vedette && p.projet !== vedette ? 0.45 : 1;
    /* Le banc : la couleur de la note de chaque MR, rejointe en fondu quand une review la change ; un arrivant (MR tout
       juste ouverte) est neutre. */
    [...p.banc, ...(p.visiteurs || [])].forEach((b) => {
      // Une MR qui pourrit : sa couleur ternie, tirée vers le gris du fond.
      let cible = liveAquaTonBanc(b.ton || 'neutre', C, haut);
      if (b.vieille) cible = liveAquaMix(cible, liveAquaMix(C.caillou, bas, 0.3), 0.5);
      b.c = b.c && !liveCalme() ? liveAquaMix(b.c, cible, 0.08) : cible;
      if (b.prete) liveAquaReflet(ctx, b, C, t);
      liveAquaPetit(ctx, b.x, b.y, 13, b.sens, b.phase, liveAquaRgb(b.c));
      if (b.vieille) liveAquaAlguesSur(ctx, b, C, t);
    });
    if (p.plongeur) liveAquaPlongeur(ctx, p.plongeur, C, t);
    if (p.sonar) liveAquaSonar(ctx, p, C, t);
    if (p.eclair) liveAquaEclair(ctx, p, C);
    liveAquaPoissonDe(ctx, p, C, bas, p.projet === vedette, t);
    if (p.requin) liveAquaRequin(ctx, p, C);
  }
  ctx.globalAlpha = 1;
  // Les bulles : celles des merges plus nettes que celles du fond ; elles éclatent en surface.
  E.bulles.forEach((b) => {
    ctx.strokeStyle = liveAquaRgb(BLANC, b.eclat ? 0.8 * (1 - b.eclat / 0.35) : (b.merge ? 0.85 : 0.4));
    ctx.lineWidth = b.merge ? 1.6 : 1;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.eclat ? b.r + b.eclat * 30 : b.r, 0, 7); ctx.stroke();
    if (b.merge && !b.eclat) { ctx.fillStyle = liveAquaRgb(BLANC, 0.5); ctx.beginPath(); ctx.arc(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.3, 0, 7); ctx.fill(); }
  });
  liveAquaCrabe(ctx, D.crabe, C, D.sol, t);
}

/* LE REQUIN d'une MR en conflit : il doit se voir de loin, sur une eau sombre comme claire. Dos ardoise, ventre clair,
   aileron haut, œil rouge, 1,3 fois le poisson qu'il menace, et un liseré clair (une ombre portée blanche) qui le
   détache du fond. */
function liveAquaRequin(ctx, p, C) {
  const q = p.requin;
  const corps = liveAquaMix(C.muted, NOIR, 0.45);
  ctx.save();
  ctx.shadowColor = liveAquaRgb(BLANC, 0.55); ctx.shadowBlur = 5;
  liveAquaCorps(ctx, q.x, q.y, Math.max(70, p.spec.longueur * 1.3), q.vx >= 0 ? 1 : -1, Math.max(-0.3, Math.min(0.3, Math.atan2(q.vy, Math.abs(q.vx) + 1) * 0.5)),
    q.phase, 'requin', 0, { corps, nageoire: liveAquaMix(corps, NOIR, 0.25), oeil: C.red }, 0);
  ctx.restore();
}

// Le poisson d'un dépôt, avec ses couleurs (qui glissent vers la nouvelle quand la santé change) et ses réactions.
function liveAquaPoissonDe(ctx, p, C, eauBas, vedette, t) {
  const s = p.spec;
  const base = s.sante === 'ok' ? C.green : (s.sante === 'ko' ? liveAquaMix(C.muted, eauBas, 0.3) : C.accent);
  p.couleur = p.couleur ? liveAquaMix(p.couleur, base, 0.05) : base;
  let corps = p.couleur; let dx = 0;
  const r = p.reaction;
  if (r && r.genre === 'frisson') { const k = 1 - (t - r.t0) / 1.6; corps = liveAquaMix(corps, C.red, Math.max(0, k) * 0.7); dx = Math.sin(t * 60) * 3 * Math.max(0, k); }
  const nageoire = s.sante === 'ko' ? C.red : liveAquaMix(p.couleur, NOIR, 0.25);
  const tour = Math.sign(p.tour || 1) * Math.max(0.12, Math.abs(p.tour));
  // Menacé par un requin (une MR en conflit) : un halo rouge qui pulse sous lui — fixe sous `prefers-reduced-motion`.
  if (s.requin) {
    const a = liveCalme() ? 0.4 : 0.32 + 0.16 * Math.sin(t * 2.4);
    const R = s.longueur * 0.9;
    const g = ctx.createRadialGradient(p.x, p.y, R * 0.15, p.x, p.y, R);
    g.addColorStop(0, liveAquaRgb(C.red, a)); g.addColorStop(1, liveAquaRgb(C.red, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(p.x, p.y, R, R * 0.62, 0, 0, 7); ctx.fill();
  }
  ctx.save();
  if (vedette) { ctx.shadowColor = liveAquaRgb(base, 0.9); ctx.shadowBlur = 22; }
  liveAquaCorps(ctx, p.x + dx, p.y, s.longueur * (vedette ? 1.15 : 1), tour, p.assiette || 0, p.phase, s.forme, s.motif,
    { corps, nageoire, motif: s.motif === 1 ? liveAquaMix(corps, NOIR, 0.35) : liveAquaMix(corps, BLANC, 0.45) }, r && r.genre === 'frisson' ? 1 : 0);
  ctx.restore();
}

/* UN CORPS QUI ONDULE : une colonne de onze points de la queue au museau, une onde qui la parcourt (plus ample vers
   la queue), une épaisseur selon la forme. Puis la nageoire caudale, la dorsale, la pectorale qui bat, l'ouïe, l'œil.
   `tour` = 1 vers la droite, -1 vers la gauche, entre les deux pendant un demi-tour. */
const LIVE_AQUA_FORMES = { 0: [0.34, 0.85], 1: [0.5, 0.7], 2: [0.23, 0.9], 3: [0.44, 1.25], requin: [0.2, 0.9] };
function liveAquaCorps(ctx, x, y, L, tour, assiette, phase, forme, motif, teintes, tremble) {
  const [H, pente] = LIVE_AQUA_FORMES[forme];
  const N = 10;
  const pts = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const amp = L * (forme === 'requin' ? 0.05 : 0.075) * (1 + tremble);
    pts.push({
      x: -L / 2 + L * u,
      y: amp * Math.sin(phase - i * 0.55) * Math.pow(1 - u, 1.6),
      e: L * H * Math.pow(Math.sin(Math.PI * Math.min(0.97, Math.max(0.05, Math.pow(u, 0.85)))), pente),
    });
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(assiette * Math.sign(tour));
  ctx.scale(tour, 1);
  // La caudale : fourchue (en croissant pour le requin), qui bat avec la colonne.
  const q0 = pts[0]; const q1 = pts[1];
  const dxq = q0.x - q1.x; const dyq = q0.y - q1.y; const nq = Math.hypot(dxq, dyq) || 1;
  const ux = dxq / nq; const uy = dyq / nq;
  const T = L * (forme === 'requin' ? 0.28 : 0.2); const S = L * Math.max(0.13, H * 0.62);
  const nx = -uy; const ny = ux;   // la perpendiculaire, vers le dos
  const haut = forme === 'requin' ? 1.25 : 1; const bas = forme === 'requin' ? 0.55 : 1;
  const bat = 1 + 0.12 * Math.sin(phase * 1.1);
  ctx.fillStyle = liveAquaRgb(teintes.nageoire);
  ctx.beginPath();
  ctx.moveTo(q0.x - ux * 3, q0.y - uy * 3);
  ctx.quadraticCurveTo(q0.x + ux * T * 0.45 + nx * S * 0.35, q0.y + uy * T * 0.45 + ny * S * 0.35, q0.x + ux * T + nx * S * haut * bat, q0.y + uy * T + ny * S * haut * bat);
  ctx.lineTo(q0.x + ux * T * 0.62, q0.y + uy * T * 0.62);
  ctx.lineTo(q0.x + ux * T - nx * S * bas * bat, q0.y + uy * T - ny * S * bas * bat);
  ctx.quadraticCurveTo(q0.x + ux * T * 0.45 - nx * S * 0.35, q0.y + uy * T * 0.45 - ny * S * 0.35, q0.x - ux * 3, q0.y - uy * 3);
  ctx.closePath(); ctx.fill();
  // La dorsale.
  const d = pts[Math.round(N * 0.55)];
  ctx.beginPath();
  ctx.moveTo(d.x + L * 0.06, d.y - d.e / 2 + 1);
  ctx.quadraticCurveTo(d.x - L * 0.02, d.y - d.e / 2 - L * (forme === 'requin' ? 0.24 : H * 0.42), d.x - L * (forme === 'requin' ? 0.1 : 0.2), d.y - d.e / 2 - (forme === 'requin' ? L * 0.22 : L * H * 0.15));
  ctx.lineTo(d.x - L * 0.16, d.y - d.e / 2 + 2);
  ctx.closePath(); ctx.fill();
  // Le corps : dos sombre, flanc, ventre clair.
  const g = ctx.createLinearGradient(0, -L * H / 2, 0, L * H / 2);
  g.addColorStop(0, liveAquaRgb(liveAquaMix(teintes.corps, NOIR, 0.3)));
  g.addColorStop(0.5, liveAquaRgb(teintes.corps));
  g.addColorStop(1, liveAquaRgb(liveAquaMix(teintes.corps, BLANC, 0.5)));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y - pts[0].e / 2);
  for (let i = 1; i <= N; i++) ctx.quadraticCurveTo(pts[i - 1].x, pts[i - 1].y - pts[i - 1].e / 2, (pts[i - 1].x + pts[i].x) / 2, (pts[i - 1].y - pts[i - 1].e / 2 + pts[i].y - pts[i].e / 2) / 2);
  const nez = pts[N];
  ctx.quadraticCurveTo(nez.x + L * 0.04, nez.y, nez.x, nez.y + nez.e / 2);
  for (let i = N - 1; i >= 0; i--) ctx.quadraticCurveTo(pts[i + 1].x, pts[i + 1].y + pts[i + 1].e / 2, (pts[i + 1].x + pts[i].x) / 2, (pts[i + 1].y + pts[i + 1].e / 2 + pts[i].y + pts[i].e / 2) / 2);
  ctx.closePath();
  ctx.fill();
  // Le motif du dépôt, dans le corps : rayures ou taches.
  if (motif && teintes.motif) {
    ctx.save(); ctx.clip();
    ctx.fillStyle = liveAquaRgb(teintes.motif, 0.45);
    if (motif === 1) {
      [0.35, 0.52, 0.69].forEach((u) => { const p = pts[Math.round(u * N)]; ctx.beginPath(); ctx.ellipse(p.x, p.y, L * 0.035, p.e / 2 + 2, 0, 0, 7); ctx.fill(); });
    } else {
      [[0.3, -0.1], [0.42, 0.18], [0.55, -0.2], [0.62, 0.12], [0.75, -0.05], [0.47, -0.02]].forEach(([u, v]) => {
        const p = pts[Math.round(u * N)]; ctx.beginPath(); ctx.arc(p.x, p.y + v * p.e, L * 0.03, 0, 7); ctx.fill();
      });
    }
    ctx.restore();
  }
  // La pectorale, qui bat.
  const pe = pts[Math.round(N * 0.68)];
  ctx.save();
  ctx.translate(pe.x, pe.y + pe.e * 0.12);
  ctx.rotate(0.5 + 0.35 * Math.sin(phase * 1.3));
  ctx.fillStyle = liveAquaRgb(teintes.nageoire, 0.9);
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(-L * 0.06, L * 0.1, -L * 0.15, L * 0.05); ctx.closePath(); ctx.fill();
  ctx.restore();
  // L'ouïe et l'œil.
  const o = pts[Math.round(N * 0.78)];
  ctx.strokeStyle = liveAquaRgb(liveAquaMix(teintes.corps, NOIR, 0.4), 0.7);
  ctx.lineWidth = Math.max(1, L * 0.018);
  if (forme === 'requin') {
    for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.moveTo(o.x - k * L * 0.03, o.y - o.e * 0.25); ctx.lineTo(o.x - k * L * 0.03 - 1, o.y + o.e * 0.2); ctx.stroke(); }
  } else {
    ctx.beginPath(); ctx.arc(o.x - o.e * 0.3, o.y, o.e * 0.42, -0.9, 0.9); ctx.stroke();
  }
  const oe = pts[Math.round(N * 0.88)];
  const r = Math.max(1.4, L * (forme === 'requin' ? 0.022 : 0.045));
  if (forme !== 'requin') { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(oe.x, oe.y - oe.e * 0.14, r, 0, 7); ctx.fill(); }
  ctx.fillStyle = teintes.oeil ? liveAquaRgb(teintes.oeil) : '#000';
  ctx.beginPath(); ctx.arc(oe.x + r * 0.2, oe.y - oe.e * 0.14, r * (teintes.oeil ? 0.9 : 0.55), 0, 7); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(oe.x + r * 0.05, oe.y - oe.e * 0.14 - r * 0.3, r * 0.2, 0, 7); ctx.fill();
  ctx.restore();
}

// La teinte d'un petit poisson du banc : la couleur de la note, un peu baignée par l'eau ; neutre = gris-bleu pâle.
function liveAquaTonBanc(ton, C, haut) {
  if (ton === 'neutre') return liveAquaMix(liveAquaMix(C.muted, BLANC, 0.25), haut, 0.3);
  return liveAquaMix(C[ton], haut, 0.12);
}

/* LE SONAR d'une vérification en cours : trois anneaux qui partent du poisson et s'effacent en s'élargissant, un toutes
   les 0,8 s. Sous `prefers-reduced-motion`, un seul anneau, fixe. */
function liveAquaSonar(ctx, p, C, t) {
  const L = p.spec.longueur;
  const teinte = liveAquaMix(C.accent, BLANC, 0.35);
  const portee = L * 0.9 + 46;
  ctx.lineWidth = 2;
  if (liveCalme()) {
    ctx.strokeStyle = liveAquaRgb(teinte, 0.6);
    ctx.beginPath(); ctx.ellipse(p.x, p.y, L * 0.75, L * 0.42, 0, 0, 7); ctx.stroke();
    return;
  }
  for (let k = 0; k < 3; k++) {
    const f = (((t - p.sonar.t0) / 2.4) + k / 3) % 1;   // 0 → 1 : de la peau du poisson à la portée
    const r = L * 0.45 + f * portee;
    ctx.strokeStyle = liveAquaRgb(teinte, 0.7 * (1 - f));
    ctx.beginPath(); ctx.ellipse(p.x, p.y, r, r * 0.55, 0, 0, 7); ctx.stroke();
  }
}

/* LE VERDICT : un éclair vert ou rouge qui s'ouvre et s'éteint en 1,2 s. Fini, il s'efface de l'état. Sous
   `prefers-reduced-motion`, un halo fixe, jusqu'à l'image suivante (la relecture du direct, quatre secondes plus tard). */
function liveAquaEclair(ctx, p, C) {
  const ecoule = (Date.now() - p.eclair.at) / 1200;
  if (ecoule >= 1 && !(liveCalme() && !p.eclair.montre)) { p.eclair = null; return; }
  p.eclair.montre = true;
  const d = liveCalme() ? 0.5 : Math.min(ecoule, 0.99);
  const L = p.spec.longueur;
  const r = L * (0.5 + d * 0.9);
  const g = ctx.createRadialGradient(p.x, p.y, L * 0.2, p.x, p.y, r);
  const c = p.eclair.ok ? C.green : C.red;
  g.addColorStop(0, liveAquaRgb(c, 0));
  g.addColorStop(0.7, liveAquaRgb(c, 0.55 * (1 - d)));
  g.addColorStop(1, liveAquaRgb(c, 0));
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(p.x, p.y, r, r * 0.6, 0, 0, 7); ctx.fill();
}

/* Prête à merger : un reflet doré qui respire autour du petit poisson (fixe sous `prefers-reduced-motion`). */
function liveAquaReflet(ctx, b, C, t) {
  const or = liveAquaMix(C.amber, BLANC, 0.35);
  const pouls = liveCalme() ? 0.5 : 0.5 + 0.5 * Math.sin(t * 2.4 + b.phase);
  const r = 13 + 3 * pouls;
  const g = ctx.createRadialGradient(b.x, b.y, 2, b.x, b.y, r);
  g.addColorStop(0, liveAquaRgb(or, 0.55 + 0.25 * pouls));
  g.addColorStop(1, liveAquaRgb(or, 0));
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(b.x, b.y, r, 0, 7); ctx.fill();
}

// Ouverte depuis trop longtemps : deux brins d'algue accrochés au dos, qui ondulent avec l'eau.
function liveAquaAlguesSur(ctx, b, C, t) {
  ctx.save();
  ctx.translate(b.x, b.y); ctx.scale(b.sens || 1, 1);
  ctx.strokeStyle = liveAquaRgb(liveAquaMix(C.algue, C.green, 0.3), 0.9);
  ctx.lineWidth = 1.4; ctx.lineCap = 'round';
  [-2, 2].forEach((dx, k) => {
    const o = liveCalme() ? 0 : Math.sin(t * 2 + b.phase + k) * 2.5;
    ctx.beginPath(); ctx.moveTo(dx, -2);
    ctx.quadraticCurveTo(dx - 3 + o, -7, dx - 5 + o * 1.4, -11 - k * 2);
    ctx.stroke();
  });
  ctx.restore();
}

/* Le plongeur d'une session de codage : couché, palmes qui battent, bouteille jaune sur le dos, masque clair. Ni nom
   ni visage : il dit qu'un agent travaille sur ce dépôt, pas lequel. */
function liveAquaPlongeur(ctx, q, C, t) {
  const combi = liveAquaMix(C.purple, NOIR, 0.35);
  const palme = Math.sin(liveCalme() ? 0 : t * 5 + q.phase) * 5;
  ctx.save();
  ctx.translate(q.x, q.y); ctx.scale(q.sens || 1, 1);
  ctx.fillStyle = liveAquaRgb(combi);
  // Jambes et palmes, derrière.
  ctx.beginPath(); ctx.ellipse(-14, 1, 7, 3, 0, 0, 7); ctx.fill();
  ctx.fillStyle = liveAquaRgb(liveAquaMix(C.accent, NOIR, 0.2));
  ctx.beginPath(); ctx.moveTo(-20, 0); ctx.lineTo(-29, -4 + palme); ctx.lineTo(-29, 4 + palme); ctx.closePath(); ctx.fill();
  // Le corps, puis la bouteille sur le dos.
  ctx.fillStyle = liveAquaRgb(combi);
  ctx.beginPath(); ctx.ellipse(-2, 0, 11, 4.5, 0, 0, 7); ctx.fill();
  ctx.fillStyle = liveAquaRgb(liveAquaMix(C.amber, BLANC, 0.2));
  ctx.beginPath(); ctx.ellipse(-3, -5.5, 8, 2.6, 0, 0, 7); ctx.fill();
  // Le bras tendu devant, la tête et son masque.
  ctx.strokeStyle = liveAquaRgb(combi); ctx.lineWidth = 2.4; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(6, 1); ctx.lineTo(14, 3 + palme * 0.2); ctx.stroke();
  ctx.fillStyle = liveAquaRgb(combi);
  ctx.beginPath(); ctx.arc(11, -1, 4, 0, 7); ctx.fill();
  ctx.fillStyle = liveAquaRgb(liveAquaMix(BLANC, C.accent, 0.35), 0.9);
  ctx.beginPath(); ctx.ellipse(13.5, -1.5, 2, 1.6, 0, 0, 7); ctx.fill();
  ctx.restore();
}

// Un petit poisson (banc, lointain) : un fuseau et une queue qui frétille.
function liveAquaPetit(ctx, x, y, L, sens, phase, couleur) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(sens || 1, 1);
  ctx.fillStyle = couleur;
  const q = Math.sin(phase) * L * 0.12;
  ctx.beginPath(); ctx.moveTo(-L * 0.35, 0); ctx.lineTo(-L * 0.65, -L * 0.25 + q); ctx.lineTo(-L * 0.6, L * 0.25 + q); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.ellipse(0, 0, L * 0.45, L * 0.2, 0, 0, 7); ctx.fill();
  ctx.restore();
}

function liveAquaAlgue(ctx, a, couleur, t) {
  ctx.strokeStyle = liveAquaRgb(couleur, a.fond ? 0.7 : 0.9);
  ctx.lineCap = 'round';
  let x = a.x; let y = liveAquaEtat.decor.sol + 6; let ang = -Math.PI / 2;
  const pas = a.h / a.seg;
  for (let k = 0; k < a.seg; k++) {
    ang += Math.sin(t * 0.8 + a.phase + k * 0.55) * 0.07 * (k + 1) / a.seg * 2;
    const nx = x + Math.cos(ang) * pas; const ny = y + Math.sin(ang) * pas;
    ctx.lineWidth = a.epais * (1 - k / a.seg * 0.7);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(nx, ny); ctx.stroke();
    x = nx; y = ny;
  }
}

// Le sable et ses reflets mouvants, les rochers, le corail, l'anémone, le coquillage.
function liveAquaSol(ctx, D, C, bas, t, w, h) {
  const sable = liveAquaMix(C.sable, bas, 0.15);
  ctx.fillStyle = liveAquaRgb(sable);
  ctx.beginPath(); ctx.moveTo(0, h);
  for (let x = 0; x <= w + 20; x += 20) ctx.lineTo(x, D.sol + Math.sin(x / 90) * 5 + Math.sin(x / 37) * 2);
  ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
  for (let k = 0; k < 7; k++) {
    const cx = ((k + 0.5) / 7) * w + Math.sin(t * 0.3 + k * 1.7) * 30;
    ctx.fillStyle = liveAquaRgb(BLANC, 0.05 + 0.04 * Math.sin(t * 0.9 + k));
    ctx.beginPath(); ctx.ellipse(cx, D.sol + 10 + (k % 3) * 7, 26 + 8 * Math.sin(t * 0.7 + k), 4, 0, 0, 7); ctx.fill();
  }
  ctx.fillStyle = liveAquaRgb(C.caillou);
  D.rochers.forEach((r) => { ctx.beginPath(); ctx.ellipse(r.x, D.sol + 4, r.rx, r.ry, 0, Math.PI, 0); ctx.fill(); });
  // Le corail, en branches.
  const co = D.corail;
  ctx.strokeStyle = liveAquaRgb(liveAquaMix(C.red, C.amber, 0.5), 0.85); ctx.lineCap = 'round';
  const branche = (x, y, ang, long, n) => {
    if (n === 0 || long < 4) return;
    const nx = x + Math.cos(ang) * long; const ny = y + Math.sin(ang) * long;
    ctx.lineWidth = n * 1.6; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(nx, ny); ctx.stroke();
    branche(nx, ny, ang - 0.45, long * 0.72, n - 1); branche(nx, ny, ang + 0.4, long * 0.7, n - 1);
  };
  branche(co.x, D.sol + 4, -Math.PI / 2, co.h * 0.38, 4);
  // L'anémone, dont les tentacules ondulent.
  const an = D.anemone;
  ctx.strokeStyle = liveAquaRgb(liveAquaMix(C.purple, C.red, 0.3), 0.85);
  for (let k = 0; k < 11; k++) {
    const a0 = -Math.PI / 2 + (k - 5) * 0.2;
    ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(an.x, D.sol + 2);
    ctx.quadraticCurveTo(an.x + Math.cos(a0) * 14 + Math.sin(t * 1.5 + k) * 4, D.sol + 2 + Math.sin(a0) * 14, an.x + Math.cos(a0) * 24 + Math.sin(t * 1.5 + k + 1) * 6, D.sol + 2 + Math.sin(a0) * 24);
    ctx.stroke();
  }
  ctx.fillStyle = liveAquaRgb(liveAquaMix(C.purple, NOIR, 0.2)); ctx.beginPath(); ctx.ellipse(an.x, D.sol + 4, 9, 5, 0, 0, 7); ctx.fill();
  // Le coquillage, en éventail.
  const cq = D.coquillage;
  ctx.fillStyle = liveAquaRgb(liveAquaMix(C.sable, BLANC, 0.4));
  ctx.beginPath(); ctx.moveTo(cq.x, D.sol + 8); ctx.arc(cq.x, D.sol + 8, 10, Math.PI * 1.1, Math.PI * 1.9); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = liveAquaRgb(liveAquaMix(C.sable, NOIR, 0.25)); ctx.lineWidth = 1;
  for (let k = 0; k < 5; k++) { const a = Math.PI * (1.15 + k * 0.17); ctx.beginPath(); ctx.moveTo(cq.x, D.sol + 8); ctx.lineTo(cq.x + Math.cos(a) * 10, D.sol + 8 + Math.sin(a) * 10); ctx.stroke(); }
}

function liveAquaMeduse(ctx, m, C, t, w, h) {
  const x = m.x + Math.sin(t * 0.12) * w * 0.05; const y = m.y + Math.sin(t * 0.21) * h * 0.08;
  const pouls = 1 + 0.12 * Math.sin(t * 2.6);
  ctx.fillStyle = liveAquaRgb(C.creature, 0.5); ctx.strokeStyle = liveAquaRgb(C.creature, 0.55); ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.ellipse(x, y, 13 * pouls, 11 / pouls, 0, Math.PI, 0); ctx.closePath(); ctx.fill();
  for (let k = 0; k < 4; k++) {
    const bx = x - 9 + k * 6;
    ctx.beginPath(); ctx.moveTo(bx, y);
    ctx.bezierCurveTo(bx + Math.sin(t * 2 + k) * 4, y + 9, bx - Math.sin(t * 2 + k) * 4, y + 17, bx + Math.sin(t * 2.4 + k) * 3, y + 26);
    ctx.stroke();
  }
}

function liveAquaCrabe(ctx, c, C, sol, t) {
  const coul = liveAquaMix(C.red, C.sable, 0.4);
  const y = sol + 8; const marche = c.pause > 0 ? 0 : Math.sin(t * 14) * 2;
  ctx.strokeStyle = liveAquaRgb(coul); ctx.fillStyle = liveAquaRgb(coul); ctx.lineWidth = 1.6; ctx.lineCap = 'round';
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) {
    ctx.beginPath(); ctx.moveTo(c.x + s * 6, y + 1); ctx.lineTo(c.x + s * (11 + k * 2), y + 6 + (k % 2 ? marche : -marche)); ctx.stroke();
  }
  ctx.beginPath(); ctx.ellipse(c.x, y, 10, 6, 0, 0, 7); ctx.fill();
  for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(c.x + s * 13, y - 7, 3.2, 0, 7); ctx.fill(); }
  ctx.fillStyle = '#000';
  for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(c.x + s * 3, y - 5, 1.3, 0, 7); ctx.fill(); }
}

function liveAquaVisiteur(ctx, v, C, bas) {
  ctx.save();
  ctx.translate(v.x, v.y); ctx.scale(v.sens, 1);
  if (v.genre === 'tortue') {
    const coul = liveAquaMix(C.green, C.amber, 0.35);
    ctx.fillStyle = liveAquaRgb(liveAquaMix(coul, BLANC, 0.2));
    for (const [px, py, s] of [[12, -12, 1], [12, 12, -1], [-14, -10, 1], [-14, 10, -1]]) {
      ctx.save(); ctx.translate(px, py); ctx.rotate(s * (0.4 + 0.4 * Math.sin(v.phase * 2)));
      ctx.beginPath(); ctx.ellipse(0, s * -6, 4, 9, 0, 0, 7); ctx.fill(); ctx.restore();
    }
    ctx.beginPath(); ctx.ellipse(28, 0, 7, 5, 0, 0, 7); ctx.fill();
    ctx.fillStyle = liveAquaRgb(coul); ctx.beginPath(); ctx.ellipse(0, 0, 22, 15, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = liveAquaRgb(liveAquaMix(coul, NOIR, 0.3)); ctx.lineWidth = 1;
    [[-8, -4], [4, -5], [-2, 6], [10, 4]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.stroke(); });
    ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(31, -1.5, 1.2, 0, 7); ctx.fill();
  } else {
    const coul = liveAquaMix(C.muted, bas, 0.2); const aile = Math.sin(v.phase * 1.6) * 8;
    ctx.fillStyle = liveAquaRgb(coul);
    ctx.beginPath(); ctx.moveTo(26, 0); ctx.quadraticCurveTo(4, -10, -6, -30 - aile); ctx.quadraticCurveTo(-8, -8, -18, 0);
    ctx.quadraticCurveTo(-8, 8, -6, 30 + aile); ctx.quadraticCurveTo(4, 10, 26, 0); ctx.fill();
    ctx.strokeStyle = liveAquaRgb(coul); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(-18, 0); ctx.quadraticCurveTo(-36, Math.sin(v.phase * 3) * 4, -52, 0); ctx.stroke();
  }
  ctx.restore();
}
