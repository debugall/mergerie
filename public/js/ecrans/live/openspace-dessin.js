'use strict';
/* Live, l'open space des agents : LE DESSIN, dans le canvas que `openspace.js` anime. Les couleurs viennent du thème
   (`--os-*` de `live-openspace.css`, tirées des jetons du socle), résolues une fois par thème. Des formes simples :
   des personnages vus de dos, sans visage, sans peau — des silhouettes, pas des gens. Un bureau qui bouge (session qui
   écrit, sa merge request qui vient de bouger) est éclairé par une lumière au sol. */
const LIVE_OS_TEINTES = ['os-mur', 'os-sol', 'os-bureau', 'os-tete', 'os-chaise', 'os-ecran', 'accent', 'green', 'red', 'amber', 'purple', 'muted', 'text'];
const LIVE_OS_HAUTS = ['accent', 'purple', 'green', 'amber'];

function liveOsDessiner() {
  const E = liveOsEtat; const ctx = E.ctx; const C = E.couleurs;
  if (!ctx || !C) return;
  const { w, h, t } = E;
  ctx.setTransform(E.dpr, 0, 0, E.dpr, 0, 0);
  const lum = liveAquaLumiere();
  // Personne au bureau depuis hier : la nuit, lumières éteintes, quelle que soit l'heure.
  const vide = !E.bureaux.length;
  const sombre = vide ? 0.55 : Math.max(0, lum.sombre) * 0.8;
  const ombre = (c) => liveAquaMix(c, NOIR, sombre);
  const places = liveOsPlaces();
  const yBureau = places[0].y; const s = places[0].s;
  const plinthe = yBureau + 40 * s;

  // Le mur et le sol.
  ctx.fillStyle = liveAquaRgb(ombre(C['os-mur'])); ctx.fillRect(0, 0, w, plinthe);
  const g = ctx.createLinearGradient(0, plinthe, 0, h);
  g.addColorStop(0, liveAquaRgb(ombre(C['os-sol']))); g.addColorStop(1, liveAquaRgb(ombre(liveAquaMix(C['os-sol'], NOIR, 0.25))));
  ctx.fillStyle = g; ctx.fillRect(0, plinthe, w, h - plinthe);
  ctx.fillStyle = liveAquaRgb(ombre(liveAquaMix(C['os-mur'], NOIR, 0.2))); ctx.fillRect(0, plinthe - 3, w, 3);

  // Les fenêtres : le ciel de l'heure, une ville au loin, ses lumières le soir.
  const nuit = vide || lum.sombre > 0.25;
  // Un ciel adouci par la pièce : il éclaire le mur sans éblouir sous le replay quand la scène est en fond.
  const ciel = nuit ? liveAquaMix(C['os-ecran'], NOIR, 0.55) : liveAquaMix(liveAquaMix(C.accent, BLANC, lum.chaud ? 0.35 : 0.55), C['os-mur'], 0.45);
  const fenetres = Math.max(2, Math.round(w / 260));
  for (let k = 0; k < fenetres; k++) {
    const fw = Math.min(150, w / fenetres * 0.55); const fx = (w / fenetres) * (k + 0.5) - fw / 2; const fy = 8; const fh = yBureau - 62 * s - fy;
    if (fh < 18) continue;   // trop bas : pas de fenêtre
    const gc = ctx.createLinearGradient(0, fy, 0, fy + fh);
    gc.addColorStop(0, liveAquaRgb(ciel)); gc.addColorStop(1, liveAquaRgb(lum.chaud && !nuit ? liveAquaMix(ciel, C.amber, 0.4) : liveAquaMix(ciel, BLANC, nuit ? 0.05 : 0.25)));
    ctx.fillStyle = gc; ctx.fillRect(fx, fy, fw, fh);
    // La ville : des immeubles, quelques fenêtres allumées la nuit.
    ctx.fillStyle = liveAquaRgb(liveAquaMix(ciel, NOIR, nuit ? 0.5 : 0.3));
    for (let b = 0; b < 6; b++) {
      const bh = fh * (0.25 + ((liveAquaGraine(`${k}-${b}`) % 40) / 100));
      ctx.fillRect(fx + (fw / 6) * b, fy + fh - bh, fw / 6 - 2, bh);
      if (nuit && (k + b) % 2 === 0) {
        ctx.fillStyle = liveAquaRgb(C.amber, 0.7); ctx.fillRect(fx + (fw / 6) * b + 3, fy + fh - bh + 4, 2, 2);
        ctx.fillStyle = liveAquaRgb(liveAquaMix(ciel, NOIR, 0.5));
      }
    }
    if (nuit && k === 0) { ctx.fillStyle = liveAquaRgb(BLANC, 0.85); ctx.beginPath(); ctx.arc(fx + fw * 0.78, fy + fh * 0.25, 5, 0, 7); ctx.fill(); }
    ctx.strokeStyle = liveAquaRgb(ombre(liveAquaMix(C['os-mur'], NOIR, 0.35))); ctx.lineWidth = 3;
    ctx.strokeRect(fx, fy, fw, fh); ctx.beginPath(); ctx.moveTo(fx + fw / 2, fy); ctx.lineTo(fx + fw / 2, fy + fh); ctx.stroke();
  }
  // Une plante au bout de la pièce : du décor.
  const dernier = places[places.length - 1];
  if (dernier.x + 56 * dernier.s < w - 40) liveOsPlante(ctx, w - 26, plinthe, ombre(C.green), t);

  const n = liveOsNombre();
  places.forEach((p, k) => liveOsBureau(ctx, p, k < n ? E.bureaux[k] : null, C, ombre, t));
}

// Un bureau : la table, l'écran, et devant lui son occupant vu de dos (ou sa chaise vide).
function liveOsBureau(ctx, p, b, C, ombre, t) {
  const { x, y, s } = p;
  const etat = b ? b.etat : 'parti';
  const ph = b ? b.phase : 0;
  const neuf = b ? Math.max(0, 1 - (t - b.depuisT) / 1.5) : 0;   // un changement d'état : un petit sursaut
  const vide = etat === 'parti' || etat === 'fermee';

  // Ce qui bouge maintenant : une lumière au sol, qui respire.
  if (b && b.bouge) {
    const a = 0.22 + 0.1 * Math.sin(t * 2.2 + ph);
    const g = ctx.createRadialGradient(x, y + 40 * s, 4 * s, x, y + 40 * s, 62 * s);
    g.addColorStop(0, liveAquaRgb(C.accent, a)); g.addColorStop(1, liveAquaRgb(C.accent, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(x, y + 40 * s, 62 * s, 14 * s, 0, 0, 7); ctx.fill();
  }

  // Désigné par un survol (sa ligne dans « Agents au travail », ou son nom) : un cadre autour du bureau.
  if (b && b.cle === liveOsEtat.lien) {
    ctx.strokeStyle = liveAquaRgb(C.accent, 0.9); ctx.lineWidth = 2;
    liveOsRond(ctx, x - 60 * s, y - 62 * s, 120 * s, 104 * s, 8 * s); ctx.stroke();
  }
  // La table et ses pieds.
  ctx.fillStyle = liveAquaRgb(ombre(liveAquaMix(C['os-bureau'], NOIR, 0.3)));
  ctx.fillRect(x - 50 * s, y + 4 * s, 4 * s, 36 * s); ctx.fillRect(x + 46 * s, y + 4 * s, 4 * s, 36 * s);
  ctx.fillStyle = liveAquaRgb(ombre(C['os-bureau'])); ctx.fillRect(x - 56 * s, y, 112 * s, 6 * s);

  // L'écran et ce qu'il montre.
  const ex = x - 34 * s; const ey = y - 50 * s; const ew = 68 * s; const eh = 42 * s;
  ctx.fillStyle = liveAquaRgb(ombre(liveAquaMix(C['os-chaise'], NOIR, 0.2)));
  ctx.fillRect(x - 3 * s, y - 9 * s, 6 * s, 9 * s); ctx.fillRect(x - 14 * s, y - 2 * s, 28 * s, 2 * s);
  ctx.fillStyle = liveAquaRgb(liveAquaMix(C['os-chaise'], NOIR, 0.4)); ctx.fillRect(ex - 2 * s, ey - 2 * s, ew + 4 * s, eh + 4 * s);
  liveOsEcran(ctx, ex, ey, ew, eh, s, etat, C, t, ph, b);

  // La lampe rouge d'une session en erreur, qui clignote.
  if (etat === 'erreur') {
    const a = 0.45 + 0.55 * Math.abs(Math.sin(t * 3));
    ctx.fillStyle = liveAquaRgb(C.red, a); ctx.shadowColor = liveAquaRgb(C.red, a); ctx.shadowBlur = 14 * s;
    ctx.beginPath(); ctx.arc(x + 44 * s, y - 6 * s, 5 * s, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
    ctx.fillStyle = liveAquaRgb(ombre(C['os-chaise'])); ctx.fillRect(x + 41 * s, y - 2 * s, 6 * s, 2 * s);
  }
  // La pile de feuilles de l'exploration ; la feuille de la réponse.
  if (etat === 'explore') {
    for (const k of [0, 1, 2]) {
      ctx.fillStyle = liveAquaRgb(ombre(liveAquaMix(C['os-tete'], BLANC, 0.6 + k * 0.1)));
      ctx.fillRect(x + (36 + k) * s, y - (3 + k * 3) * s, 14 * s, 3 * s);
    }
  }
  if (etat === 'repondu') {
    ctx.fillStyle = liveAquaRgb(ombre(liveAquaMix(C['os-tete'], BLANC, 0.85)));
    ctx.fillRect(x + 34 * s, y - 3 * s, 16 * s, 3 * s);
    ctx.fillStyle = liveAquaRgb(C.green, 0.8); ctx.fillRect(x + 36 * s, y - 2.4 * s, 9 * s, 1.2 * s);
  }
  // Le café de la pause, qui fume.
  if (etat === 'pause') {
    ctx.fillStyle = liveAquaRgb(ombre(liveAquaMix(C['os-tete'], BLANC, 0.5)));
    ctx.fillRect(x + 38 * s, y - 9 * s, 8 * s, 9 * s);
    ctx.strokeStyle = liveAquaRgb(ombre(liveAquaMix(C['os-tete'], BLANC, 0.5))); ctx.lineWidth = 1.5 * s;
    ctx.beginPath(); ctx.arc(x + 47 * s, y - 5 * s, 2.5 * s, -1.4, 1.4); ctx.stroke();
    ctx.strokeStyle = liveAquaRgb(BLANC, 0.35); ctx.lineWidth = 1.2 * s;
    for (const k of [0, 1]) {
      const o = Math.sin(t * 2 + k * 2) * 2 * s;
      ctx.beginPath(); ctx.moveTo(x + (40 + k * 4) * s, y - 11 * s);
      ctx.quadraticCurveTo(x + (40 + k * 4) * s + o, y - 16 * s, x + (40 + k * 4) * s - o, y - 21 * s); ctx.stroke();
    }
  }

  // L'occupant : torse, tête, bras selon ce qu'il fait. Parti (ou MR fermée) : la chaise seule.
  if (!vide) {
    const haut = ombre(C[LIVE_OS_HAUTS[b.teinte]]);
    const tape = etat === 'code' ? Math.sin(t * 14 + ph) * 1.2 * s : 0;
    const bond = (etat === 'merge' ? Math.abs(Math.sin(t * 4 + ph)) * 4 * s : 0) + neuf * Math.sin(t * 18) * 2 * s;
    const recul = etat === 'pause' || etat === 'repondu' ? -3 * s : 0;
    const penche = etat === 'erreur' ? 5 * s : 0;
    const ty = y - 6 * s - bond;
    // Les bras levés passent derrière la tête : dessinés d'abord.
    ctx.strokeStyle = liveAquaRgb(haut); ctx.lineCap = 'round'; ctx.lineWidth = 7 * s;
    const main = (mx, my) => { ctx.fillStyle = liveAquaRgb(ombre(C['os-tete'])); ctx.beginPath(); ctx.arc(mx, my, 3.6 * s, 0, 7); ctx.fill(); };
    if (etat === 'question') {
      const ondule = Math.sin(t * 5 + ph) * 3 * s;
      ctx.beginPath(); ctx.moveTo(x + 13 * s, ty - 2 * s); ctx.lineTo(x + 20 * s + ondule, ty - 32 * s); ctx.stroke();
      main(x + 20 * s + ondule, ty - 35 * s);
      liveOsBulle(ctx, x + 30 * s, ty - 52 * s, s, '?', C);
    }
    // Il réfléchit : le coude sur la table, la main sous le menton, et une pensée au-dessus de lui.
    if (etat === 'reflechit') {
      ctx.beginPath(); ctx.moveTo(x + 14 * s, ty + 4 * s); ctx.lineTo(x + 17 * s, ty - 4 * s); ctx.lineTo(x + 9 * s, ty - 11 * s); ctx.stroke();
      liveOsPensee(ctx, x + 24 * s, ty - 50 * s, s, C, t, ph);
    }
    if (etat === 'merge') {
      for (const c of [-1, 1]) {
        ctx.beginPath(); ctx.moveTo(x + c * 13 * s, ty - 2 * s); ctx.lineTo(x + c * 22 * s, ty - 30 * s); ctx.stroke();
        main(x + c * 22 * s, ty - 33 * s);
      }
      liveOsConfettis(ctx, x, ty - 40 * s, s, C, t, ph);
    }
    // Le torse.
    ctx.fillStyle = liveAquaRgb(haut);
    ctx.beginPath(); ctx.moveTo(x - 18 * s + tape, ty + 30 * s); ctx.quadraticCurveTo(x - 19 * s, ty - 4 * s, x - 8 * s + recul, ty - 6 * s + penche);
    ctx.lineTo(x + 8 * s + recul, ty - 6 * s + penche); ctx.quadraticCurveTo(x + 19 * s, ty - 4 * s, x + 18 * s - tape, ty + 30 * s); ctx.closePath(); ctx.fill();
    // La tête, de dos, et ses cheveux.
    // Il relit : la tête suit les lignes, de gauche à droite.
    // Il explore : la tête suit, lentement, la ligne qui parcourt l'arborescence.
    const hx = x + recul + (etat === 'relit' ? Math.sin(t * 1.6 + ph) * 3 * s : 0) + (etat === 'explore' ? Math.sin(t * 0.7 + ph) * 2 * s : 0);
    const hy = ty - 15 * s + penche + (etat === 'code' ? Math.sin(t * 2 + ph) * 0.8 * s : 0) + (etat === 'reflechit' ? 1.5 * s : 0);
    ctx.fillStyle = liveAquaRgb(ombre(C['os-tete'])); ctx.beginPath(); ctx.arc(hx, hy, 10 * s, 0, 7); ctx.fill();
    ctx.fillStyle = liveAquaRgb(ombre(liveAquaMix(C['os-tete'], NOIR, 0.55)));
    ctx.beginPath();
    if (b.coiffure === 0) ctx.arc(hx, hy - 1 * s, 10.5 * s, Math.PI * 0.95, Math.PI * 2.05);
    else if (b.coiffure === 1) { ctx.arc(hx, hy, 10.5 * s, Math.PI * 0.8, Math.PI * 2.2); ctx.arc(hx, hy + 9 * s, 4 * s, 0, 7); }
    else ctx.arc(hx, hy - 3 * s, 9 * s, Math.PI, Math.PI * 2);
    ctx.fill();
    // En erreur, la tête dans les mains.
    if (etat === 'erreur') { main(hx - 10 * s, hy + 2 * s); main(hx + 10 * s, hy + 2 * s); }
  }
  // Le dossier de la chaise, devant le personnage.
  ctx.fillStyle = liveAquaRgb(ombre(C['os-chaise']));
  liveOsRond(ctx, x - 15 * s, y + 8 * s, 30 * s, 22 * s, 5 * s); ctx.fill();
  ctx.fillRect(x - 2 * s, y + 30 * s, 4 * s, 8 * s); ctx.fillRect(x - 12 * s, y + 37 * s, 24 * s, 3 * s);
}

// L'écran : du code qui défile, une question en attente, un diff relu, une note, un merge, une erreur, ou rien.
function liveOsEcran(ctx, x, y, w, h, s, etat, C, t, ph, b) {
  const eteint = etat === 'parti' || etat === 'fermee';
  const fond = eteint ? liveAquaMix(C['os-ecran'], NOIR, 0.7) : (etat === 'erreur' ? liveAquaMix(C['os-ecran'], C.red, 0.35) : C['os-ecran']);
  ctx.fillStyle = liveAquaRgb(fond); ctx.fillRect(x, y, w, h);
  // La note d'une review, en grand : verte au-dessus du seuil (7), ambre en dessous.
  const note = b && b.mr ? b.mr.note : null;
  if (etat === 'note' && note != null) {
    ctx.fillStyle = liveAquaRgb(note >= 7 ? C.green : C.amber);
    ctx.font = `bold ${Math.round(20 * s)}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(liveFmtNote(note), x + w / 2, y + h / 2 + 1 * s);
    return;
  }
  if (eteint) { ctx.fillStyle = liveAquaRgb(C.green, 0.6); ctx.beginPath(); ctx.arc(x + w - 4 * s, y + h - 4 * s, 1.4 * s, 0, 7); ctx.fill(); return; }
  // Il réfléchit : la question en deux lignes pâles, un curseur qui clignote en dessous.
  if (etat === 'reflechit') {
    ctx.fillStyle = liveAquaRgb(C.muted, 0.6);
    ctx.fillRect(x + 4 * s, y + 5 * s, w * 0.6, 2 * s); ctx.fillRect(x + 4 * s, y + 10 * s, w * 0.4, 2 * s);
    if (Math.floor(t * 2 + ph) % 2) { ctx.fillStyle = liveAquaRgb(C.accent); ctx.fillRect(x + 4 * s, y + 17 * s, 2 * s, 5 * s); }
    return;
  }
  // Il a répondu : une ampoule allumée, sur ce qu'il a lu.
  if (etat === 'repondu') {
    for (let k = 0; k < 6; k++) { ctx.fillStyle = liveAquaRgb(C.muted, 0.35); ctx.fillRect(x + 4 * s, y + (4 + k * 6) * s, (14 + liveAquaGraine(`r${k}`) % 40) * s, 2 * s); }
    liveOsAmpoule(ctx, x + w - 13 * s, y + 13 * s, s, C, t);   // en haut à droite : la tête cache le milieu
    return;
  }
  // Il explore : une arborescence — dossiers et fichiers en retrait —, une ligne surlignée qui la descend.
  if (etat === 'explore') {
    const pas = 6 * s; const n = Math.max(1, Math.floor((h - 4 * s) / pas));
    const ici = Math.floor(t * 0.9 + ph * 10) % n;
    ctx.fillStyle = liveAquaRgb(C.accent, 0.28); ctx.fillRect(x + 1 * s, y + 2 * s + ici * pas, w - 2 * s, pas);
    for (let k = 0; k < n; k++) {
      const g = liveAquaGraine(`a${k + Math.round(ph * 10)}`);
      const retrait = (k === 0 ? 0 : 1 + g % 3) * 5 * s; const dossier = g % 3 === 0 || k === 0;
      ctx.fillStyle = liveAquaRgb(dossier ? C.amber : C.muted, 0.85); ctx.fillRect(x + 3 * s + retrait, y + 3.5 * s + k * pas, 3 * s, 3 * s);
      ctx.fillStyle = liveAquaRgb(k === ici ? BLANC : C.text, k === ici ? 0.9 : 0.5);
      ctx.fillRect(x + 8 * s + retrait, y + 4 * s + k * pas, Math.min((10 + (g >>> 3) % 22) * s, w - 11 * s - retrait), 2 * s);
    }
    return;
  }
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  const pas = 5 * s;
  // Le code défile vite quand il écrit, le diff lentement quand il relit.
  const vitesse = etat === 'code' ? 14 : (etat === 'relit' ? 4 : 0);
  const defile = (t * vitesse * s) % pas;
  const diff = etat === 'pause' || etat === 'relit' || etat === 'ouverte' || etat === 'note';
  const tons = [C.accent, C.green, C.purple, C.muted, C.amber];
  for (let k = -1; k < h / pas + 1; k++) {
    const ligne = k + Math.floor(t * vitesse * s / pas) + Math.round(ph * 10);
    const g = liveAquaGraine(`l${ligne}`);
    const retrait = (g % 4) * 4 * s; const long = (10 + (g >>> 3) % 36) * s;
    let ton = tons[g % tons.length];
    if (diff && g % 3 === 0) ton = g % 2 ? C.green : C.red;   // une merge request : du diff
    ctx.fillStyle = liveAquaRgb(ton, etat === 'question' ? 0.45 : 0.8);
    ctx.fillRect(x + 3 * s + retrait, y + 3 * s + k * pas - defile, Math.min(long, w - 6 * s - retrait), 2 * s);
  }
  ctx.restore();
  if (etat === 'merge') liveOsPictogramme(ctx, x + w / 2, y + h / 2, s, 'ok', C);
  if (etat === 'erreur') liveOsPictogramme(ctx, x + w / 2, y + h / 2, s, 'ko', C);
  if (etat === 'relit') liveOsLoupe(ctx, x + w * 0.7 + Math.sin(t * 1.6 + ph) * 8 * s, y + h * 0.45, s, C);
}

// La loupe de la relecture, qui parcourt le diff.
function liveOsLoupe(ctx, x, y, s, C) {
  ctx.strokeStyle = liveAquaRgb(BLANC, 0.9); ctx.lineWidth = 2 * s; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(x, y, 6 * s, 0, 7); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x + 4.5 * s, y + 4.5 * s); ctx.lineTo(x + 10 * s, y + 10 * s); ctx.stroke();
  ctx.fillStyle = liveAquaRgb(C.accent, 0.25); ctx.beginPath(); ctx.arc(x, y, 5 * s, 0, 7); ctx.fill();
}

function liveOsPictogramme(ctx, x, y, s, genre, C) {
  const c = genre === 'ok' ? C.green : C.red;
  ctx.fillStyle = liveAquaRgb(liveAquaMix(c, NOIR, 0.2)); ctx.beginPath(); ctx.arc(x, y, 10 * s, 0, 7); ctx.fill();
  ctx.strokeStyle = liveAquaRgb(BLANC); ctx.lineWidth = 2.4 * s; ctx.lineCap = 'round'; ctx.beginPath();
  if (genre === 'ok') { ctx.moveTo(x - 4.5 * s, y); ctx.lineTo(x - 1 * s, y + 3.5 * s); ctx.lineTo(x + 5 * s, y - 3.5 * s); }
  else { ctx.moveTo(x, y - 5 * s); ctx.lineTo(x, y + 1 * s); ctx.moveTo(x, y + 4.5 * s); ctx.lineTo(x, y + 4.6 * s); }
  ctx.stroke();
}

function liveOsBulle(ctx, x, y, s, texte, C) {
  ctx.fillStyle = liveAquaRgb(BLANC, 0.92);
  liveOsRond(ctx, x - 8 * s, y - 8 * s, 16 * s, 15 * s, 4 * s); ctx.fill();
  ctx.beginPath(); ctx.moveTo(x - 4 * s, y + 6 * s); ctx.lineTo(x - 8 * s, y + 11 * s); ctx.lineTo(x + 1 * s, y + 6 * s); ctx.fill();
  ctx.fillStyle = liveAquaRgb(C.accent); ctx.font = `bold ${Math.round(12 * s)}px system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(texte, x, y);
}

// La pensée de qui réfléchit : deux petits ronds qui montent de la tête, une bulle et ses points qui viennent un à un.
function liveOsPensee(ctx, x, y, s, C, t, ph) {
  ctx.fillStyle = liveAquaRgb(BLANC, 0.9);
  ctx.beginPath(); ctx.arc(x - 12 * s, y + 18 * s, 2 * s, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(x - 7 * s, y + 11 * s, 3 * s, 0, 7); ctx.fill();
  liveOsRond(ctx, x - 11 * s, y - 7 * s, 22 * s, 13 * s, 6 * s); ctx.fill();
  const vus = Math.floor(t * 2.5 + ph) % 4;
  for (let k = 0; k < 3; k++) {
    ctx.fillStyle = liveAquaRgb(C.accent, k < vus ? 1 : 0.2);
    ctx.beginPath(); ctx.arc(x + (k - 1) * 5.5 * s, y - 0.5 * s, 1.6 * s, 0, 7); ctx.fill();
  }
}

// L'ampoule de la réponse, qui luit.
function liveOsAmpoule(ctx, x, y, s, C, t) {
  const a = 0.75 + 0.25 * Math.sin(t * 2);
  ctx.fillStyle = liveAquaRgb(C.amber, a); ctx.shadowColor = liveAquaRgb(C.amber, a); ctx.shadowBlur = 12 * s;
  ctx.beginPath(); ctx.arc(x, y - 3 * s, 8 * s, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
  ctx.fillStyle = liveAquaRgb(C.muted); ctx.fillRect(x - 4 * s, y + 5 * s, 8 * s, 2 * s); ctx.fillRect(x - 3 * s, y + 8 * s, 6 * s, 2 * s);
}

function liveOsConfettis(ctx, x, y, s, C, t, ph) {
  const tons = [C.green, C.amber, C.accent, C.purple, C.red];
  for (let k = 0; k < 14; k++) {
    const g = liveAquaGraine(`c${k}`);
    const cycle = ((t * 0.6 + (g % 100) / 100 + ph) % 1);
    const cx = x + ((g % 60) - 30) * s + Math.sin(t * 3 + k) * 3 * s;
    const cy = y - 12 * s + cycle * 46 * s;
    ctx.fillStyle = liveAquaRgb(tons[k % tons.length], 1 - cycle * 0.8);
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 4 + k); ctx.fillRect(-1.6 * s, -1 * s, 3.2 * s, 2 * s); ctx.restore();
  }
}

function liveOsPlante(ctx, x, sol, couleur, t) {
  ctx.fillStyle = liveAquaRgb(liveAquaMix(couleur, NOIR, 0.5)); ctx.fillRect(x - 8, sol - 16, 16, 16);
  ctx.strokeStyle = liveAquaRgb(couleur); ctx.lineWidth = 3; ctx.lineCap = 'round';
  for (let k = 0; k < 5; k++) {
    const a = -Math.PI / 2 + (k - 2) * 0.4 + Math.sin(t * 0.8 + k) * 0.04;
    ctx.beginPath(); ctx.moveTo(x, sol - 16); ctx.quadraticCurveTo(x + Math.cos(a) * 14, sol - 16 + Math.sin(a) * 22, x + Math.cos(a) * 20, sol - 16 + Math.sin(a) * 30); ctx.stroke();
  }
}

function liveOsRond(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
