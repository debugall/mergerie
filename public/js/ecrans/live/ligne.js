'use strict';
/* Live, la ligne du jour : le replay d'hier dessiné en paysage qu'un petit train traverse de l'aube au soir.
   LE SENS D'ABORD, COMME L'AQUARIUM : tout ce qui se distingue veut dire quelque chose. Le ciel suit l'heure rejouée
   (décor) ; chaque événement d'hier est posé le long de la voie à son heure et s'anime quand le train passe :
     — merge request ouverte : un colis au bord de la voie, que le train charge — il gagne un wagon ;
     — mergée : une gare dont le drapeau monte, et un feu d'artifice ;
     — fermée sans merge : une borne grise ;
     — review : un signal qui s'allume, vert à 7 et plus, ambre en dessous ;
     — vérification : une barrière de passage à niveau, levée au vert, baissée avec un feu rouge qui clignote sinon ;
     — session terminée : un réverbère qui s'allume ; en échec : un nuage d'orage au-dessus de la voie.
   Les points de la frise (`veille.js`) restent en page, transparents : ils portent les bulles au survol, la légende
   et les classes `is-passe`. Ici on ne fait que dessiner. Sous `prefers-reduced-motion`, une seule image, le train
   au bout de la journée (`liveReplayPosition` vaut alors 100). */
const LIVE_LIGNE_IMAGE_MS = 1000 / 30;
const LIVE_LIGNE_TEINTES = ['ciel-jour', 'ciel-nuit', 'colline', 'colline-loin', 'ballast', 'accent', 'green', 'red', 'amber', 'purple', 'muted', 'text', 'bg'];
const LIVE_LIGNE_WAGONS = 8;
const liveLigneEtat = {
  canvas: null, raf: 0, dernier: 0, dpr: 1, s: 1, feux: 0, w: 0, h: 0, coul: null, decor: null,
  evs: [], debut: 8, fin: 20, pos: { de: 0, vers: 0, at: 0 }, passes: new Set(), etincelles: [], fumee: [], t: 0,
};

// Appelé par `liveRendreReplay` : la toile neuve, les événements posés, rien d'animé pour ce qui est déjà derrière.
function liveLigneMonter(r, debut, fin, positions) {
  const E = liveLigneEtat;
  E.canvas = document.getElementById('liveLigne');
  if (!E.canvas) return;
  E.debut = debut; E.fin = fin;
  E.evs = r.evenements.map((e, i) => ({ e, i, pos: positions[i], vu: 0, rang: i % 3 }));
  E.coul = liveAquaCouleurs(E.canvas, LIVE_LIGNE_TEINTES);
  E.decor = null; E.w = 0;
  const p = liveReplayPosition(liveEtat.tic);
  E.pos = { de: p, vers: p, at: performance.now() };
  E.passes = new Set(E.evs.filter((v) => v.pos <= p).map((v) => v.i));
  E.evs.forEach((v) => { if (E.passes.has(v.i)) v.vu = -1e9; });
  E.etincelles = []; E.fumee = [];
  liveLigneImage(0);
  liveLigneDemarrer();
}

// À chaque seconde du Live : la nouvelle cible de la tête ; le train y glisse en une seconde.
function liveLigneSeconde(pos) {
  const E = liveLigneEtat;
  if (!E.canvas || !E.canvas.isConnected) return;
  const now = performance.now();
  E.pos = { de: liveLignePos(now), vers: pos, at: now };
  if (liveCalme()) liveLigneImage(0); else liveLigneDemarrer();
}
function liveLignePos(now) {
  const { de, vers, at } = liveLigneEtat.pos;
  return de + (vers - de) * Math.min(1, (now - at) / 1000);
}

function liveLigneDemarrer() {
  const E = liveLigneEtat;
  if (E.raf || !E.canvas || liveCalme()) return;
  E.dernier = performance.now();
  const tour = (now) => {
    E.raf = 0;
    if (!E.canvas || !E.canvas.isConnected || !liveActif() || document.hidden) return;   // relancé par la seconde du Live
    E.raf = requestAnimationFrame(tour);
    if (now - E.dernier < LIVE_LIGNE_IMAGE_MS - 2) return;
    const dt = Math.min(0.1, (now - E.dernier) / 1000);
    E.dernier = now;
    liveLigneImage(dt);
  };
  E.raf = requestAnimationFrame(tour);
}

/* ---------- Une image ---------- */
function liveLigneTaille() {
  const E = liveLigneEtat; const c = E.canvas;
  const w = c.clientWidth; const h = c.clientHeight;
  if (!w || !h) return false;
  if (w !== E.w || h !== E.h || !E.decor) {
    E.dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(w * E.dpr); c.height = Math.round(h * E.dpr);
    E.w = w; E.h = h;
    E.decor = liveLigneDecor(w, h);
    E.s = Math.min(1.7, Math.max(1, h / 110));   // les objets grandissent avec le bandeau
  }
  return true;
}
function liveLigneDecor(w, h) {
  const graine = (k) => { const x = Math.sin(k * 127.1 + w * 0.013) * 43758.5453; return x - Math.floor(x); };
  const collines = (n, base, ampl, k0) => Array.from({ length: n + 1 }, (_, k) => ({ x: (k / n) * w, y: base - graine(k + k0) * ampl }));
  return {
    rail: h * 0.74,
    loin: collines(Math.max(6, Math.round(w / 110)), h * 0.6, h * 0.22, 1),
    pres: collines(Math.max(5, Math.round(w / 160)), h * 0.7, h * 0.16, 40),
    etoiles: Array.from({ length: Math.round(w / 18) }, (_, k) => ({ x: graine(k + 90) * w, y: graine(k + 300) * h * 0.5, p: graine(k + 600) * 6 })),
  };
}
const liveLigneHeure = (pos) => liveLigneEtat.debut + (pos / 100) * (liveLigneEtat.fin - liveLigneEtat.debut);
// La nuit (0) au plein jour (1), et la part de lumière chaude de l'aube et du soir.
function liveLigneJour(h) {
  const jour = h < 5.5 || h > 21.5 ? 0 : h < 8 ? (h - 5.5) / 2.5 : h > 19 ? (21.5 - h) / 2.5 : 1;
  const chaud = h >= 5.5 && h < 9 ? 1 - Math.abs(h - 7) / 2 : h > 17.5 && h <= 21.5 ? 1 - Math.abs(h - 19.5) / 2 : 0;
  return { jour, chaud: Math.max(0, chaud) };
}

function liveLigneImage(dt) {
  const E = liveLigneEtat;
  if (!E.canvas || !E.canvas.isConnected || !liveLigneTaille()) return;
  E.t += dt;
  const ctx = E.canvas.getContext('2d');
  ctx.setTransform(E.dpr, 0, 0, E.dpr, 0, 0);
  const { w, h, coul: C, decor: D } = E;
  const pos = liveCalme() ? E.pos.vers : liveLignePos(performance.now());
  const heure = liveLigneHeure(pos);
  const { jour, chaud } = liveLigneJour(heure);
  const R = liveAquaRgb; const M = liveAquaMix;
  // Les événements que le train vient de dépasser : leur instant de passage lance leur animation.
  for (const v of E.evs) {
    if (v.pos <= pos && !E.passes.has(v.i)) {
      E.passes.add(v.i); v.vu = E.t;
      if (v.e.type === 'mr_merged') liveLigneFeu(v.pos / 100 * w, h * 0.22);
    }
  }
  // Le ciel et l'astre.
  const ciel = M(C['ciel-nuit'], C['ciel-jour'], jour);
  const horizon = M(ciel, C.amber, chaud * 0.55);
  const g = ctx.createLinearGradient(0, 0, 0, D.rail);
  g.addColorStop(0, R(ciel)); g.addColorStop(1, R(horizon));
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  if (jour < 0.6) {
    D.etoiles.forEach((s) => { ctx.fillStyle = R(C.text, (0.6 - jour) * (0.5 + 0.5 * Math.sin(E.t * 2 + s.p))); ctx.fillRect(s.x, s.y, 1.5, 1.5); });
  }
  const arc = Math.min(1, Math.max(0, (heure - 5) / 17));
  const ax = arc * w; const ay = D.rail * 0.9 - Math.sin(arc * Math.PI) * D.rail * 0.75;
  ctx.beginPath(); ctx.arc(ax, ay, 9, 0, Math.PI * 2);
  ctx.fillStyle = jour > 0.15 ? R(M(M(C.amber, [255, 245, 200], 0.5), C.amber, chaud)) : R(M(C.text, C['ciel-nuit'], 0.15));
  ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 18; ctx.fill(); ctx.shadowBlur = 0;
  // Les collines, assombries la nuit.
  const colline = (pts, c) => {
    ctx.beginPath(); ctx.moveTo(0, D.rail);
    pts.forEach((p, k) => { const n = pts[k + 1]; if (n) ctx.quadraticCurveTo(p.x, p.y, (p.x + n.x) / 2, (p.y + n.y) / 2); });
    ctx.lineTo(w, D.rail); ctx.closePath(); ctx.fillStyle = R(M(c, C['ciel-nuit'], (1 - jour) * 0.5)); ctx.fill();
  };
  colline(D.loin, C['colline-loin']); colline(D.pres, C.colline);
  // Le ballast et la voie.
  ctx.fillStyle = R(M(C.ballast, C['ciel-nuit'], (1 - jour) * 0.4)); ctx.fillRect(0, D.rail, w, h - D.rail);
  ctx.fillStyle = R(C.muted, 0.55);
  for (let x = 2; x < w; x += 9) ctx.fillRect(x, D.rail - 1, 3, 5);
  ctx.fillStyle = R(C.muted); ctx.fillRect(0, D.rail - 2, w, 1.5); ctx.fillRect(0, D.rail + 2, w, 1.5);
  // Les objets du jour, puis le train par-dessus.
  for (const v of E.evs) liveLigneObjet(ctx, v, v.pos / 100 * w, D.rail, E.passes.has(v.i), E.t - v.vu, jour);
  const charges = E.evs.filter((v) => v.e.type === 'mr_opened' && E.passes.has(v.i)).length;
  liveLigneTrain(ctx, pos / 100 * w, D.rail, Math.min(LIVE_LIGNE_WAGONS, charges), jour, dt);
  liveLigneParticules(ctx, dt);
}

/* ---------- Les objets le long de la voie ---------- */
function liveLigneObjet(ctx, v, x, y, passe, depuis, jour) {
  const C = liveLigneEtat.coul; const R = liveAquaRgb; const e = v.e;
  const anim = Math.min(1, Math.max(0, depuis / 0.8));   // 0 → 1 dans la seconde qui suit le passage
  // Autour de son pied sur la voie, à l'échelle du bandeau ; le nuage d'orage, lui, reste dans le ciel.
  const s = e.type === 'job' && e.statut === 'error' ? 1 : liveLigneEtat.s;
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s); ctx.translate(0, -y);
  switch (e.type) {
    case 'mr_opened': {   // un colis sur le quai, chargé au passage
      if (passe && anim >= 1) break;
      ctx.globalAlpha = passe ? 1 - anim : 1;
      const lev = passe ? anim * 10 : 0;
      ctx.fillStyle = R(C.accent); ctx.fillRect(-5, y - 22 - lev, 10, 9);
      ctx.fillStyle = R(C.bg, 0.6); ctx.fillRect(-0.75, y - 22 - lev, 1.5, 9);
      break;
    }
    case 'mr_merged': {   // la gare et son mât : le drapeau monte au passage
      const base = y - 8;
      ctx.fillStyle = R(liveAquaMix(C.muted, C.bg, 0.3)); ctx.fillRect(-16, base - 14, 22, 14);
      ctx.beginPath(); ctx.moveTo(-19, base - 14); ctx.lineTo(-5, base - 24); ctx.lineTo(9, base - 14); ctx.closePath();
      ctx.fillStyle = R(C.red, 0.75); ctx.fill();
      ctx.fillStyle = jour < 0.5 ? R(C.amber) : R(C.bg, 0.7); ctx.fillRect(-11, base - 10, 4, 4); ctx.fillRect(-2, base - 10, 4, 4);
      ctx.fillStyle = R(C.text, 0.7); ctx.fillRect(12, base - 36, 1.5, 36);
      const haut = passe ? anim : 0;
      const fy = base - 8 - haut * 26; const ond = Math.sin(liveLigneEtat.t * 6) * 2 * haut;
      ctx.beginPath(); ctx.moveTo(13.5, fy); ctx.lineTo(25, fy + 3 + ond); ctx.lineTo(13.5, fy + 7); ctx.closePath();
      ctx.fillStyle = R(passe ? C.green : C.muted); ctx.fill();
      break;
    }
    case 'mr_closed':   // une borne grise
      ctx.fillStyle = R(C.muted, 0.8); ctx.beginPath(); ctx.roundRect(-3, y - 16, 6, 10, [3, 3, 0, 0]); ctx.fill();
      break;
    case 'review': {   // un signal : éteint, puis vert ou ambre
      const c = e.note != null && e.note < 7 ? C.amber : C.green;
      ctx.fillStyle = R(C.text, 0.6); ctx.fillRect(-0.75, y - 34, 1.5, 30);
      ctx.fillStyle = R(liveAquaMix(C.bg, C.text, 0.15)); ctx.beginPath(); ctx.roundRect(-4.5, y - 44, 9, 14, 3); ctx.fill();
      ctx.beginPath(); ctx.arc(0, y - 37, 2.8, 0, Math.PI * 2);
      ctx.fillStyle = passe ? R(c) : R(C.muted, 0.5);
      if (passe) { ctx.shadowColor = R(c); ctx.shadowBlur = 10; }
      ctx.fill(); ctx.shadowBlur = 0;
      break;
    }
    case 'verification': {   // la barrière : levée au vert, baissée et un feu rouge qui clignote sinon
      const ok = e.verdict === 'verified_pass';
      const angle = passe && ok ? -anim * Math.PI * 0.45 : 0;
      ctx.fillStyle = R(C.text, 0.6); ctx.fillRect(-7, y - 20, 3, 16);
      ctx.save(); ctx.translate(-5.5, y - 18); ctx.rotate(angle);
      for (let k = 0; k < 4; k++) { ctx.fillStyle = k % 2 ? R(C.bg) : R(C.red); ctx.fillRect(k * 5, -1.5, 5, 3); }
      ctx.restore();
      if (passe) {
        const allume = ok || Math.sin(liveLigneEtat.t * 7) > 0;
        ctx.beginPath(); ctx.arc(-5.5, y - 24, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = R(ok ? C.green : C.red, allume ? 1 : 0.25);
        if (allume) { ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 10; }
        ctx.fill(); ctx.shadowBlur = 0;
      }
      break;
    }
    case 'job': {
      if (e.statut === 'error') {   // un nuage d'orage, qui gronde une fois passé
        const cy = 14 + v.rang * 10;
        ctx.fillStyle = R(liveAquaMix(C.muted, C['ciel-nuit'], 0.4), passe ? 0.95 : 0.55);
        [[-8, 0, 7], [0, -4, 9], [9, 0, 7]].forEach(([dx, dy, r]) => { ctx.beginPath(); ctx.arc(dx, cy + dy, r, 0, Math.PI * 2); ctx.fill(); });
        if (passe) {
          ctx.strokeStyle = R(C.accent, 0.5); ctx.lineWidth = 1;
          for (let k = -1; k <= 1; k++) { const dy = (liveLigneEtat.t * 30 + k * 7) % 14; ctx.beginPath(); ctx.moveTo(k * 6, cy + 8 + dy); ctx.lineTo(k * 6 - 1.5, cy + 12 + dy); ctx.stroke(); }
          if (Math.sin(liveLigneEtat.t * 1.7 + v.i) > 0.94) {
            ctx.strokeStyle = R(C.amber); ctx.lineWidth = 1.8; ctx.beginPath();
            ctx.moveTo(1, cy + 6); ctx.lineTo(-3, cy + 14); ctx.lineTo(2, cy + 14); ctx.lineTo(-2, cy + 23); ctx.stroke();
          }
        }
      } else {   // un réverbère qui s'allume
        ctx.fillStyle = R(C.text, 0.6); ctx.fillRect(-0.75, y - 30, 1.5, 26); ctx.fillRect(-0.75, y - 30, 6, 1.5);
        ctx.beginPath(); ctx.arc(5, y - 27, 2.8, 0, Math.PI * 2);
        ctx.fillStyle = passe ? R(C.amber) : R(C.muted, 0.5);
        if (passe) { ctx.shadowColor = R(C.amber); ctx.shadowBlur = 12; }
        ctx.fill(); ctx.shadowBlur = 0;
      }
      break;
    }
    default: break;
  }
  ctx.restore();
}

/* ---------- Le train : une locomotive, un wagon par merge request ouverte chargée ---------- */
function liveLigneTrain(ctx, x, y, wagons, jour, dt) {
  const E = liveLigneEtat; const C = E.coul; const R = liveAquaRgb;
  const roule = E.pos.vers > liveLignePos(performance.now()) + 0.01 && !liveCalme();
  ctx.save(); ctx.translate(x, y); ctx.scale(E.s, E.s); ctx.translate(-x, -y);
  const caisse = R(C.accent); const sombre = R(liveAquaMix(C.accent, C['ciel-nuit'], 0.45));
  const roue = (rx) => {
    ctx.beginPath(); ctx.arc(rx, y - 4, 3, 0, Math.PI * 2); ctx.fillStyle = R(C.text, 0.85); ctx.fill();
    const a = E.t * (roule ? 9 : 0);
    ctx.strokeStyle = R(C.bg); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(rx, y - 4); ctx.lineTo(rx + Math.cos(a) * 2.5, y - 4 + Math.sin(a) * 2.5); ctx.stroke();
  };
  // Les wagons, derrière (à gauche) ; la tête du train est sur la tête de lecture.
  for (let k = 0; k < wagons; k++) {
    const wx = x - 30 - (k + 1) * 17;
    ctx.fillStyle = k % 2 ? sombre : caisse;
    ctx.beginPath(); ctx.roundRect(wx, y - 15, 15, 9, 2); ctx.fill();
    ctx.fillStyle = R(C.amber, 0.9); ctx.fillRect(wx + 3, y - 18, 9, 3);   // le chargement
    roue(wx + 4); roue(wx + 11);
  }
  // La locomotive : chaudière, cabine, cheminée, phare la nuit.
  ctx.fillStyle = caisse; ctx.beginPath(); ctx.roundRect(x - 28, y - 22, 11, 16, 2); ctx.fill();
  ctx.fillStyle = sombre; ctx.beginPath(); ctx.roundRect(x - 18, y - 16, 16, 10, [2, 5, 5, 2]); ctx.fill();
  ctx.fillStyle = R(C.text, 0.8); ctx.fillRect(x - 8, y - 23, 4, 7);
  ctx.fillStyle = R(jour < 0.5 ? C.amber : C.bg, 0.9); ctx.fillRect(x - 25, y - 19, 5, 4);
  roue(x - 23); roue(x - 13); roue(x - 6);
  if (jour < 0.5) {
    const g = ctx.createRadialGradient(x, y - 11, 1, x + 30, y - 11, 40);
    g.addColorStop(0, R(C.amber, 0.55 * (1 - jour * 2))); g.addColorStop(1, R(C.amber, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(x, y - 12); ctx.lineTo(x + 60, y - 26); ctx.lineTo(x + 60, y + 4); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  // La fumée, tant que le train roule.
  if (roule && dt && Math.random() < dt * 9) E.fumee.push({ x: x - 6 * E.s, y: y - 24 * E.s, r: 2.5 * E.s, vie: 1.6, age: 0 });
}

/* ---------- Fumée et feux d'artifice ---------- */
function liveLigneFeu(x, y) {
  liveLigneEtat.feux += 1;
  const C = liveLigneEtat.coul; const teintes = [C.green, C.amber, C.accent, C.purple];
  for (let k = 0; k < 28; k++) {
    const a = (k / 28) * Math.PI * 2; const v = 30 + Math.random() * 30;
    liveLigneEtat.etincelles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vie: 1.4, age: 0, c: teintes[k % teintes.length] });
  }
}
function liveLigneParticules(ctx, dt) {
  const E = liveLigneEtat; const R = liveAquaRgb;
  E.fumee = E.fumee.filter((f) => (f.age += dt) < f.vie);
  E.fumee.forEach((f) => {
    const t = f.age / f.vie;
    ctx.beginPath(); ctx.arc(f.x - t * 14, f.y - t * 16, f.r + t * 5, 0, Math.PI * 2);
    ctx.fillStyle = R(E.coul.muted, 0.45 * (1 - t)); ctx.fill();
  });
  E.etincelles = E.etincelles.filter((p) => (p.age += dt) < p.vie);
  E.etincelles.forEach((p) => {
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 25 * dt;
    ctx.fillStyle = R(p.c, 1 - p.age / p.vie); ctx.fillRect(p.x - 1, p.y - 1, 2.2, 2.2);
  });
}

/* ---------- Les voies des vérifications en cours ----------
   Une voie par vérification, sous sa carte (`liveVerifsHtml`). Le train y avance au temps écoulé rapporté à la durée
   habituelle du vérificateur ; au-delà, il attend à l'entrée de la gare, feu ambre. Sans durée habituelle, il fait la
   navette : on ne sait pas où il en est, on n'invente pas. Les cinq verdicts précédents sont des feux le long de la voie.
   À l'arrivée, la gare s'éclaire en vert, ou de la fumée rouge s'en élève. Tout vient des `data-*` de la toile : les
   cartes sont réécrites toutes les quatre secondes, la boucle relit le DOM à chaque image. */
const LIVE_VOIE_TEINTES = ['accent', 'green', 'red', 'amber', 'muted', 'text', 'bg'];
const liveVoiesEtat = { raf: 0, dernier: 0, coul: null, theme: null, t: 0 };

function liveVoiesSeconde() {
  if (liveCalme()) { liveVoiesImage(); return; }
  const E = liveVoiesEtat;
  if (E.raf || !document.querySelector('#liveVerifs .live-verif-voie')) return;
  E.dernier = performance.now();
  const tour = (now) => {
    E.raf = 0;
    if (!liveActif() || document.hidden || !document.querySelector('#liveVerifs .live-verif-voie')) return;   // relancé par la seconde du Live
    E.raf = requestAnimationFrame(tour);
    if (now - E.dernier < LIVE_LIGNE_IMAGE_MS - 2) return;
    E.t += Math.min(0.1, (now - E.dernier) / 1000);
    E.dernier = now;
    liveVoiesImage();
  };
  E.raf = requestAnimationFrame(tour);
}

function liveVoiesImage() {
  const E = liveVoiesEtat;
  const toiles = $$('#liveVerifs .live-verif-voie');
  if (!toiles.length) return;
  const theme = document.documentElement.dataset.theme || '';
  if (!E.coul || E.theme !== theme) { E.coul = liveAquaCouleurs(toiles[0], LIVE_VOIE_TEINTES); E.theme = theme; }
  toiles.forEach(liveVoieDessin);
}

// Où en est le train d'une voie : 0 → 1 jusqu'à la gare ; `attend` au-delà de l'habituel ; `navette` sans habituel.
function liveVoieAvance(d, t) {
  const fini = d.statut === 'done' || d.statut === 'error';
  if (fini) return { k: 1, fini };
  if (!d.depuis || !d.habituel) return { k: (t * 0.12) % 1, navette: true };
  const k = liveEcoule(d.depuis, null) / Number(d.habituel);
  return { k: Math.min(1, k) * 0.86, attend: k > 1 };
}

function liveVoieDessin(c) {
  const E = liveVoiesEtat; const C = E.coul; const R = liveAquaRgb; const M = liveAquaMix;
  const w = c.clientWidth; const h = c.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const d = c.dataset; const y = h - 6; const gare = w - 16;
  const { k, fini, attend, navette } = liveVoieAvance(d, E.t);
  // La voie.
  ctx.fillStyle = R(C.muted, 0.45);
  for (let x = 1; x < gare; x += 7) ctx.fillRect(x, y - 1, 2, 4);
  ctx.fillStyle = R(C.muted); ctx.fillRect(0, y - 2, gare, 1); ctx.fillRect(0, y + 1, gare, 1);
  // Les feux des passes précédentes, du plus ancien au plus récent.
  const histo = (d.histo || '').split(',').filter(Boolean);
  histo.forEach((v, i) => {
    const hx = ((i + 1) / (histo.length + 1)) * (gare - 30) + 6;
    ctx.fillStyle = R(C.text, 0.4); ctx.fillRect(hx - 0.5, y - 21, 1, 19);   // au-dessus du train qui passe
    ctx.beginPath(); ctx.arc(hx, y - 22, 2.4, 0, Math.PI * 2); ctx.fillStyle = R(v === 'ok' ? C.green : C.red, 0.9); ctx.fill();
  });
  // La gare : éclairée en vert à l'arrivée, ou fumée rouge.
  const ok = fini && d.verdict === 'verified_pass';
  const ko = fini && !ok;
  ctx.fillStyle = R(M(C.muted, C.bg, 0.25)); ctx.fillRect(gare - 2, y - 13, 16, 13);
  ctx.beginPath(); ctx.moveTo(gare - 4, y - 13); ctx.lineTo(gare + 6, y - 20); ctx.lineTo(gare + 16, y - 13); ctx.closePath();
  ctx.fillStyle = R(ok ? C.green : ko ? C.red : C.muted, ok || ko ? 0.95 : 0.6); ctx.fill();
  ctx.fillStyle = ok ? R(C.green) : R(C.bg, 0.7);
  if (ok) { ctx.shadowColor = R(C.green); ctx.shadowBlur = 10; }
  ctx.fillRect(gare + 1, y - 10, 4, 4); ctx.fillRect(gare + 7, y - 10, 4, 4); ctx.shadowBlur = 0;
  if (ko) {
    for (let p = 0; p < 4; p++) {
      const t = ((E.t * 0.5 + p / 4) % 1);
      ctx.beginPath(); ctx.arc(gare + 6 - t * 6, y - 22 - t * 14, 2 + t * 4, 0, Math.PI * 2);
      ctx.fillStyle = R(C.red, 0.5 * (1 - t)); ctx.fill();
    }
  }
  // Le train : une locomotive et un wagon, posés au temps écoulé.
  const x = fini ? gare - 4 : 26 + k * (gare - 34);
  const caisse = R(C.accent); const sombre = R(M(C.accent, C.bg, 0.4));
  ctx.fillStyle = sombre; ctx.beginPath(); ctx.roundRect(x - 34, y - 9, 11, 7, 2); ctx.fill();
  ctx.fillStyle = caisse; ctx.beginPath(); ctx.roundRect(x - 21, y - 14, 7, 12, 2); ctx.fill();
  ctx.fillStyle = sombre; ctx.beginPath(); ctx.roundRect(x - 15, y - 10, 12, 8, [2, 4, 4, 2]); ctx.fill();
  ctx.fillStyle = R(C.text, 0.8); ctx.fillRect(x - 7, y - 14, 3, 4);
  [x - 31, x - 26, x - 18, x - 7].forEach((rx) => { ctx.beginPath(); ctx.arc(rx, y - 2, 2, 0, Math.PI * 2); ctx.fillStyle = R(C.text, 0.85); ctx.fill(); });
  // En retard sur l'habituel : un feu ambre qui clignote devant la gare. Sans habituel : la fumée seule dit qu'il roule.
  if (attend && Math.sin(E.t * 6) > 0) {
    ctx.beginPath(); ctx.arc(gare - 6, y - 18, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = R(C.amber); ctx.shadowColor = R(C.amber); ctx.shadowBlur = 8; ctx.fill(); ctx.shadowBlur = 0;
  }
  if (!fini && !attend) {
    for (let p = 0; p < 3; p++) {
      const t = ((E.t * (navette ? 1.4 : 1) + p / 3) % 1);
      ctx.beginPath(); ctx.arc(x - 6 - t * 10, y - 16 - t * 8, 1.5 + t * 3, 0, Math.PI * 2);
      ctx.fillStyle = R(C.muted, 0.5 * (1 - t)); ctx.fill();
    }
  }
}
