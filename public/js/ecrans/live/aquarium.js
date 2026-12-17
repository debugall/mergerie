'use strict';
/* Live, face « veille » : l'AQUARIUM DES DÉPÔTS — un moteur dans un canvas, sous les noms que `carte.js` garde en
   éléments de page (survol, projecteur, lecteurs d'écran). Chaque dépôt est un poisson, et tout ce qui le distingue
   se lit — c'est `liveAquaSpec` qui le décide, rien d'autre :
   — sa taille suit l'activité de la semaine ;
   — sa nage, la fraîcheur de sa dernière activité : vive et ample s'il a bougé dans les 24 h, tranquille dans la
     semaine, presque sur place sinon ;
   — sa couleur, la santé de sa branche principale (dernière vérification) : verte si elle passe, pâle aux nageoires
     rouges si elle casse (il nage alors un peu plus bas), bleue sans vérification ;
   — le petit banc qui le suit, ses MR ouvertes (un poisson par MR, six au plus), chacun de la couleur de la note de sa
     MR — vert, orange, rouge, comme les pastilles des Reviews — ou neutre sans note ; ternie, des algues sur le dos et à
     la traîne si elle est ouverte depuis plus de cinq jours ; un reflet doré si elle est prête à merger ;
   — un plongeur qui l'accompagne, une session de codage en cours sur le dépôt (les agents du direct) ;
   — un sonar, des anneaux qui partent de lui, une vérification en cours sur le dépôt ; à son verdict, un éclair vert
     ou rouge, et le poisson prend tout de suite la santé qu'elle vient de dire (rouge : il frissonne) ;
   — les bulles qui montent, ses merges de la semaine (une par merge, six au plus, en continu) ;
   — un requin qui tourne autour de lui, une MR en conflit — et qui fonce sur lui toutes les dix secondes environ, le
     poisson sursaute et s'écarte ; le poisson porte alors un halo rouge et son nom dit le conflit ; le conflit résolu,
     le requin s'en va par le bord.
   Le replay du bandeau le fait réagir (`liveAquaReaction`) : un merge, un bond et un chapelet de bulles ; une MR
   ouverte, un petit poisson arrive du bord ; une vérification ou un job en échec, un frisson rouge et il coule un
   peu ; le reste, un coup de nageoire. Sa forme et son motif viennent de son nom : il est le même d'un jour à l'autre,
   et jamais celui d'un autre dépôt à l'écran (`liveAquaDistinguer`).
   Le décor — lumière qui suit l'heure, rayons, reflets sur le sable, algues, corail, anémone, méduse, crabe,
   poissons lointains, particules, une tortue ou une raie de temps en temps — ne veut rien dire.

   Un dépôt garde son poisson d'une relecture à l'autre (`liveAquaEtat.poissons`, par projet) : changer de rang,
   c'est nager vers sa nouvelle place. ~30 images par seconde, en pause quand le Live est fermé ou la page cachée ;
   sous `prefers-reduced-motion`, une seule image, chaque poisson chez lui. Le dessin est dans `aquarium-dessin.js`. */
const LIVE_AQUA_MAX = 6;           // au plus six poissons de banc, six bulles par dépôt
const LIVE_AQUA_IMAGE_MS = 1000 / 30;
const LIVE_AQUA_CHARGE = { tous: [8, 12], duree: 1.1 };   // le requin fonce toutes les 8 à 12 s, pendant 1,1 s au plus
const LIVE_AQUA_NAGES = {          // vitesse (px/s), étendue de la nage (part de l'alvéole), battement de queue
  vif: { v: 58, r: 1, bat: 9 },
  tranquille: { v: 30, r: 0.7, bat: 6 },
  calme: { v: 9, r: 0.28, bat: 3 },
};
const liveAquaEtat = {
  poissons: new Map(), canvas: null, ctx: null, w: 0, h: 0, dpr: 1, decor: null, bulles: [], visiteur: null,
  couleurs: null, theme: null, raf: 0, dernier: 0, t: 0, premier: true, obs: null,
};

// Un nombre stable tiré d'un nom : la forme et le motif d'un dépôt ne changent pas d'un jour à l'autre.
function liveAquaGraine(s) {
  let h = 2166136261;
  for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const liveAquaHasard = (a, b) => a + Math.random() * (b - a);

// CE QUE MONTRE UN POISSON, d'après son dépôt : la seule traduction des données en dessin.
function liveAquaSpec(d, max, maintenant = Date.now()) {
  const age = d.dernier_at ? maintenant - Date.parse(d.dernier_at) : Infinity;
  const graine = liveAquaGraine(d.project);
  return {
    projet: d.project,
    longueur: Math.round(34 + 62 * Math.sqrt((d.activite || 0) / Math.max(1, max))),
    nage: d.actif ? 'vif' : (age <= 7 * 24 * 3600 * 1000 ? 'tranquille' : 'calme'),
    sante: d.sante === 'ok' || d.sante === 'ko' ? d.sante : 'neutre',
    banc: Math.min(d.mrs_ouvertes || 0, LIVE_AQUA_MAX),
    bancMrs: (d.banc_mrs || []).slice(0, LIVE_AQUA_MAX),   // chaque MR du banc : note (0 à 1, `null`), depuis, conflit, brouillon
    bulles: Math.min(d.merges || 0, LIVE_AQUA_MAX),
    requin: (d.conflits || 0) > 0,
    forme: graine % 4,
    motif: (graine >>> 3) % 3,   // `>>>` : un décalage signé rendait un motif négatif, jamais dessiné
  };
}

/* DEUX DÉPÔTS, DEUX POISSONS. Quatre formes et trois motifs font douze dessins : tirés du nom, deux dépôts tombent
   souvent sur le même (trois chances sur quatre parmi six). Chacun garde le sien ; en cas de collision, le second
   dans l'ordre des noms prend le prochain dessin libre — le même tant que les dépôts montrés ne changent pas. */
const LIVE_AQUA_DESSINS = 12;
function liveAquaDistinguer(specs) {
  const pris = new Set();
  [...specs].sort((a, b) => a.projet.localeCompare(b.projet)).forEach((s) => {
    let k = ((s.forme * 3 + s.motif) % LIVE_AQUA_DESSINS + LIVE_AQUA_DESSINS) % LIVE_AQUA_DESSINS;
    for (let n = 0; n < LIVE_AQUA_DESSINS && pris.has(k); n++) k = (k + 1) % LIVE_AQUA_DESSINS;
    pris.add(k);
    s.forme = Math.floor(k / 3); s.motif = k % 3;
  });
  return specs;
}

// La place d'un poisson, en pixels : son alvéole, un peu plus bas s'il est malade.
function liveAquaChezLui(p) {
  const alv = liveAlveoles();
  const a = alv[p.rang] || alv[0];
  return { x: (a.x / 100) * liveAquaEtat.w, y: (Math.min(80, a.y + (p.spec.sante === 'ko' ? 3 : 0)) / 100) * liveAquaEtat.h };
}

/* LA RELECTURE : chaque dépôt retrouve son poisson (et sa position) ; un nouveau entre par le bord, sauf au tout
   premier rendu où chacun est déjà chez lui ; un disparu s'efface. */
function liveAquaSynchroniser(depots) {
  const E = liveAquaEtat;
  const max = Math.max(1, ...depots.map((d) => d.activite || 0));
  const vus = new Set();
  const specs = liveAquaDistinguer(depots.map((d) => liveAquaSpec(d, max)));
  depots.forEach((d, rang) => {
    vus.add(d.project);
    const spec = specs[rang];
    let p = E.poissons.get(d.project);
    if (!p) {
      p = { projet: d.project, x: 0, y: 0, vx: 0, vy: 0, cible: null, prochain: 0, phase: Math.random() * 6, sens: 1, tour: 1,
        banc: [], requin: null, bulleT: Math.random() * 3, reaction: null, couleur: null, neuf: !E.premier };
      E.poissons.set(d.project, p);
    }
    p.rang = rang;
    p.spec = spec;
    if (p.santeVue && Date.now() < p.santeVue.fin) spec.sante = p.santeVue.sante;   // un verdict tout juste rendu (`liveAquaVerifs`)
    liveAquaBanc(p);
    if (spec.requin && (!p.requin || p.requin.part)) p.requin = { x: p.x + 80, y: p.y - 40, vx: 0, vy: 0, theta: Math.random() * 6, phase: 0, part: false, charge: null, prochaine: liveAquaEtat.t + liveAquaHasard(3, 6) };
    if (!spec.requin && p.requin) { if (liveCalme()) p.requin = null; else p.requin.part = true; }
  });
  for (const nom of [...E.poissons.keys()]) if (!vus.has(nom)) E.poissons.delete(nom);
}

// Le banc suit le nombre de MR ouvertes : un arrivant vient du bord le plus proche, un partant s'en va.
function liveAquaBanc(p) {
  while (p.banc.length < p.spec.banc) {
    const gauche = p.x < liveAquaEtat.w / 2;
    p.banc.push({ x: gauche ? -20 : liveAquaEtat.w + 20, y: liveAquaHasard(0.15, 0.75) * liveAquaEtat.h, vx: 0, vy: 0, phase: Math.random() * 6, sens: 1 });
  }
  p.banc.length = Math.min(p.banc.length, p.spec.banc);
  // Chaque petit poisson porte SA MR : la plus mauvaise note nage au plus près, les non notées ferment la marche.
  p.banc.forEach((b, k) => Object.assign(b, liveAquaMrDuBanc(p.spec.bancMrs[k], p.spec.sante)));
}

/* CE QU'UN PETIT POISSON DIT DE SA MR :
   — `ton`, la couleur de sa note ;
   — `vieille`, ouverte depuis plus de cinq jours (le rouge de la file « À traiter ») : ternie, des algues sur le dos,
     elle traîne en queue de banc ;
   — `prete`, bien notée, sans conflit, pas en brouillon, sur un dépôt dont la vérification ne casse pas : un reflet doré —
     il ne reste qu'à la merger. */
function liveAquaMrDuBanc(m, sante) {
  if (!m) return { ton: 'neutre', vieille: false, prete: false };
  const ton = liveAquaTonNote(m.note);
  const age = m.depuis ? (Date.now() - Date.parse(m.depuis)) / 86400000 : 0;
  return { ton, vieille: age >= LIVE_AGE_ROUGE_J, prete: ton === 'green' && !m.conflit && !m.brouillon && sante !== 'ko' };
}

/* La couleur d'une MR du banc : les seuils des pastilles de note (`noteClass`, onglet Reviews) — vert, orange, rouge —,
   neutre tant qu'aucune review ne l'a notée. */
function liveAquaTonNote(note) {
  if (note == null) return 'neutre';
  return { good: 'green', mid: 'amber', bad: 'red' }[noteClass({ value: note })] || 'neutre';
}

// À la première image (ou quand la taille change), un poisson sans position est posé chez lui, son banc derrière.
function liveAquaPoser(p, force) {
  if (!force && (p.x || p.y)) return;
  const c = liveAquaChezLui(p);
  if (p.neuf && !force) { p.x = c.x < liveAquaEtat.w / 2 ? -60 : liveAquaEtat.w + 60; p.y = c.y; p.neuf = false; } else { p.x = c.x; p.y = c.y; }
  // Une MR qui pourrit traîne aussi au repos (même écart que dans `liveAquaAvancer`).
  p.banc.forEach((b, k) => {
    const trainee = b.vieille ? p.spec.longueur * 0.55 + 18 : 0;
    b.x = p.x - (p.spec.longueur * 0.6 + 12 + k * 11 + trainee); b.y = p.y + ((k % 3) - 1) * 12 + (b.vieille ? 10 : 0);
  });
  if (p.requin) { p.requin.x = p.x + p.spec.longueur; p.requin.y = p.y - 30; }
}

/* Le replay : le geste qui dit l'événement. `type` est celui du flux (`mr_merged`, `mr_opened`, `verification`,
   `job`…), `ton` celui de `liveEvenement`. */
function liveAquaReaction(projet, type, ton) {
  const p = liveAquaEtat.poissons.get(projet);
  if (!p) return;
  const t = liveAquaEtat.t;
  if (type === 'mr_merged') {
    p.reaction = { genre: 'bond', t0: t };
    p.vy -= 70; p.vx += 40 * p.sens;
    for (let k = 0; k < 7; k++) liveAquaBulle(p, 1 + k * 0.08);
  } else if (type === 'mr_opened') {
    const gauche = p.x < liveAquaEtat.w / 2;
    p.visiteurs = [...(p.visiteurs || []), { x: gauche ? -20 : liveAquaEtat.w + 20, y: p.y + liveAquaHasard(-40, 40), vx: 0, vy: 0, phase: 0, sens: 1, t0: t }];
  } else if (ton === 'err') {
    p.reaction = { genre: 'frisson', t0: t };
    p.vy += 35;
  } else {
    p.reaction = { genre: 'elan', t0: t };
    p.vx += 55 * p.sens;
  }
}

function liveAquaBulle(p, taille = 1) {
  const E = liveAquaEtat;
  if (E.bulles.length > 90) return;
  const L = p.spec.longueur;
  E.bulles.push({ x: p.x + p.sens * L * 0.48, y: p.y - L * 0.08, r: liveAquaHasard(2.5, 4.5) * taille, vy: liveAquaHasard(-46, -30), phase: Math.random() * 6, eclat: 0, merge: true });
}

/* ---------- La simulation ---------- */

// Un ressort amorti vers une cible : la façon de nager de tout ce qui suit quelqu'un (banc, requin, visiteurs).
function liveAquaSuivre(o, cx, cy, raideur, amorti, dt) {
  o.vx += ((cx - o.x) * raideur - o.vx * amorti) * dt;
  o.vy += ((cy - o.y) * raideur - o.vy * amorti) * dt;
  o.x += o.vx * dt; o.y += o.vy * dt;
  if (Math.abs(o.vx) > 6) o.sens = o.vx > 0 ? 1 : -1;
  o.phase += dt * (5 + Math.hypot(o.vx, o.vy) / 10);
}

function liveAquaAvancer(p, dt) {
  const E = liveAquaEtat;
  const n = LIVE_AQUA_NAGES[p.spec.nage];
  const chez = liveAquaChezLui(p);
  // Une nouvelle destination de temps en temps, dans l'ellipse autour de chez lui : plus loin et plus souvent s'il est vif.
  if (!p.cible || E.t > p.prochain || Math.hypot(p.cible.x - p.x, p.cible.y - p.y) < 12) {
    const a = Math.random() * Math.PI * 2; const r = Math.sqrt(Math.random());
    p.cible = {
      x: Math.max(30, Math.min(E.w - 30, chez.x + Math.cos(a) * r * E.w * 0.12 * n.r)),
      y: Math.max(24, Math.min(E.h * 0.8, chez.y + Math.sin(a) * r * E.h * 0.06 * n.r)),
    };
    p.prochain = E.t + liveAquaHasard(2.5, 6) / (0.6 + n.r * 0.6);
  }
  const dx = p.cible.x - p.x; const dy = p.cible.y - p.y; const dist = Math.hypot(dx, dy) || 1;
  let vmax = n.v * Math.min(1, 0.3 + dist / 80) * (1 + 0.15 * Math.sin(E.t * 0.7 + p.phase * 0.1));
  // Loin de chez lui (nouveau rang, entrée par le bord) : il y va franchement, quelle que soit sa nage.
  const loin = Math.hypot(chez.x - p.x, chez.y - p.y);
  if (loin > E.w * 0.2) vmax = Math.max(vmax, 70);
  // Survolé (sa bulle d'information est ouverte) : il s'arrête, pour qu'on puisse le lire.
  const lu = liveInfoEtat.el && liveInfoEtat.el.dataset && liveInfoEtat.el.dataset.projet === p.projet;
  if (lu) vmax = 0;
  const virage = Math.min(1, dt * 1.6);
  p.vx += ((dx / dist) * vmax - p.vx) * virage;
  p.vy += ((dy / dist) * vmax * 0.6 - p.vy) * virage;
  if (p.reaction && E.t - p.reaction.t0 > 1.6) p.reaction = null;
  p.x += p.vx * dt; p.y += p.vy * dt;
  if (Math.abs(p.vx) > 4) p.sens = p.vx > 0 ? 1 : -1;
  p.tour += (p.sens - p.tour) * Math.min(1, dt * 4);
  // L'assiette : le nez suit la pente de la nage, sans jamais piquer plus de 17°, et sans à-coup.
  const pente = Math.max(-0.3, Math.min(0.3, Math.atan2(p.vy, Math.abs(p.vx) + 8) * 0.5));
  p.assiette = (p.assiette || 0) + (pente - (p.assiette || 0)) * Math.min(1, dt * 3);   // le demi-tour se voit : le corps s'amincit, puis se retourne
  p.phase += dt * (n.bat + Math.hypot(p.vx, p.vy) / 12);
  // Le banc : chacun vise sa place derrière la queue, s'écarte du requin s'il passe trop près.
  const L = p.spec.longueur;
  p.banc.forEach((b, k) => {
    // Une MR qui pourrit traîne derrière, un peu plus bas, et suit mollement.
    const trainee = b.vieille ? L * 0.55 + 18 : 0;
    let cx = p.x - p.sens * (L * 0.6 + 14 + k * 11 + trainee) + Math.sin(E.t * (b.vieille ? 0.6 : 1.3) + k) * 4;
    let cy = p.y + ((k % 3) - 1) * 13 + Math.cos(E.t * 1.1 + k * 2) * 4 + (b.vieille ? 10 : 0);
    if (p.requin) {
      const rx = b.x - p.requin.x; const ry = b.y - p.requin.y; const rd = Math.hypot(rx, ry);
      if (rd < 55) { cx += (rx / rd) * 50; cy += (ry / rd) * 50; }
    }
    liveAquaSuivre(b, cx, cy, b.vieille ? 3 : 7, b.vieille ? 3.4 : 4.6, dt);
  });
  // Les nouveaux venus du replay rejoignent le banc, puis se fondent dedans après quelques secondes.
  if (p.visiteurs) {
    p.visiteurs.forEach((b) => liveAquaSuivre(b, p.x - p.sens * (L * 0.7 + 10), p.y + 16, 3, 3, dt));
    p.visiteurs = p.visiteurs.filter((b) => E.t - b.t0 < 7);
  }
  // Le requin tourne autour, avec du retard ; parti, il file vers le bord le plus proche et disparaît.
  if (p.requin) {
    const q = p.requin;
    if (q.part) {
      liveAquaSuivre(q, q.x < E.w / 2 ? -200 : E.w + 200, q.y - 40, 1.2, 1.4, dt);
      if (q.x < -120 || q.x > E.w + 120) p.requin = null;
    } else if (q.charge) {
      // La charge : droit sur le poisson ; au contact (ou à bout de souffle), le poisson sursaute et s'écarte.
      liveAquaSuivre(q, p.x, p.y, 9, 3, dt);
      const contact = Math.hypot(q.x - p.x, q.y - p.y) < L * 0.55;
      if (contact || E.t - q.charge > LIVE_AQUA_CHARGE.duree) {
        if (contact) {
          const d = Math.hypot(p.x - q.x, p.y - q.y) || 1;
          p.vx += ((p.x - q.x) / d) * 140; p.vy += ((p.y - q.y) / d) * 90;
          p.reaction = { genre: 'frisson', t0: E.t };
        }
        q.charge = null; q.prochaine = E.t + liveAquaHasard(...LIVE_AQUA_CHARGE.tous);
        q.theta = Math.atan2((q.y - p.y) / 0.55, q.x - p.x);   // il reprend sa ronde d'où il est
      }
    } else {
      q.theta += dt * 0.45;
      const R = L * 0.9 + 34;
      liveAquaSuivre(q, p.x + Math.cos(q.theta) * R, p.y + Math.sin(q.theta) * R * 0.55, 1.8, 2, dt);
      if (E.t > q.prochaine && !lu) q.charge = E.t;   // un poisson qu'on lit n'est pas attaqué
    }
  }
  // Les bulles des merges, en continu : autant par cycle de quatre secondes que de merges.
  if (p.spec.bulles) {
    p.bulleT -= dt;
    if (p.bulleT <= 0) { liveAquaBulle(p); p.bulleT = 4 / p.spec.bulles + liveAquaHasard(-0.3, 0.3); }
  }
}

/* LE PLONGEUR : une session de codage tourne sur le dépôt. Lu dans les agents du direct (relus toutes les 4 s) : un job
   qui tourne ET qui fait tourner une session (`bureau`), pas une review ni une vérification. Une session hors dépôt n'a
   pas de dépôt à désigner. Arrivé par le haut, il repart par le haut quand la session s'arrête. */
function liveAquaDepotsAuTravail() {
  const agents = (liveEtat.direct && liveEtat.direct.agents) || [];
  return new Set(agents.filter((a) => a.statut === 'running' && a.bureau).flatMap((a) => a.projets || []));
}
function liveAquaPlongeurs() {
  const E = liveAquaEtat;
  const auTravail = liveAquaDepotsAuTravail();
  E.poissons.forEach((p) => {
    if (auTravail.has(p.projet)) {
      if (!p.plongeur || p.plongeur.part) {
        p.plongeur = p.plongeur || { x: p.x, y: -40, vx: 0, vy: 0, phase: Math.random() * 6, sens: 1, bulleT: 0 };
        p.plongeur.part = false;
      }
    } else if (p.plongeur) {
      if (liveCalme()) p.plongeur = null; else p.plongeur.part = true;
    }
  });
}
/* LE SONAR : une vérification tourne sur le dépôt (les vérifications du direct, relues toutes les 4 s). Le poisson garde
   sa couleur pendant l'examen — rien n'annonce un verdict qui n'existe pas encore. Une vérification finie depuis moins
   d'une minute (le maintien du direct) donne son verdict une fois (`p.verdictVu`) : un éclair, la santé mise à jour
   sans attendre la relecture des dépôts, un frisson si elle casse. */
function liveAquaVerifs() {
  const E = liveAquaEtat;
  const verifs = (liveEtat.direct && liveEtat.direct.verifs) || [];
  const enCours = new Set(verifs.filter((v) => v.statut === 'running').flatMap((v) => v.projets || []));
  const finies = new Map();   // la plus récente par dépôt (le direct les rend de la plus récente à la plus ancienne)
  verifs.filter((v) => v.finished_at && v.verdict).forEach((v) => (v.projets || []).forEach((n) => { if (!finies.has(n)) finies.set(n, v); }));
  E.poissons.forEach((p) => {
    if (enCours.has(p.projet)) { if (!p.sonar) p.sonar = { t0: E.t }; } else p.sonar = null;
    const v = finies.get(p.projet);
    if (!v || p.verdictVu === v.id) return;
    const premiere = p.verdictVu === undefined && !p.sonarVu;
    p.verdictVu = v.id;
    const ok = v.verdict === 'verified_pass';
    /* La relecture des dépôts peut avoir jusqu'à cinq minutes de retard (cache de la veille, relue toutes les trois) :
       la santé dite par ce verdict tient jusque-là, sans quoi la carte redessinée rendrait l'ancienne couleur. */
    p.santeVue = { sante: ok ? 'ok' : 'ko', fin: Date.now() + 6 * 60000 };
    p.spec.sante = p.santeVue.sante;
    // À l'ouverture du Live, une vérification déjà finie ne rejoue pas son éclair : il dit ce qui ARRIVE.
    if (premiere && E.premier) return;
    p.eclair = { at: Date.now(), ok };   // à l'horloge : sous mouvement réduit, `E.t` n'avance pas
    if (!ok) p.reaction = { genre: 'frisson', t0: E.t };
  });
  E.poissons.forEach((p) => { if (p.sonar) p.sonarVu = true; });
}

// Au-dessus et un peu derrière son poisson ; sous `prefers-reduced-motion`, posé là, sans nager.
function liveAquaPlaceDuPlongeur(p) {
  const L = p.spec.longueur;
  return { x: p.x - p.sens * (L * 0.3), y: Math.max(26, p.y - L * 0.55 - 22) };
}
function liveAquaPlongeurPas(p, dt) {
  const q = p.plongeur;
  if (!q) return;
  if (q.part) {
    liveAquaSuivre(q, q.x, -80, 1.4, 1.6, dt);
    if (q.y < -50) p.plongeur = null;
    return;
  }
  const c = liveAquaPlaceDuPlongeur(p);
  liveAquaSuivre(q, c.x + Math.sin(liveAquaEtat.t * 0.8 + q.phase) * 10, c.y + Math.cos(liveAquaEtat.t * 0.6 + q.phase) * 5, 2.2, 2.4, dt);
  // Ses bulles : un filet régulier qui monte de son détendeur.
  q.bulleT -= dt;
  if (q.bulleT <= 0 && liveAquaEtat.bulles.length < 90) {
    liveAquaEtat.bulles.push({ x: q.x + q.sens * 9, y: q.y - 6, r: liveAquaHasard(1.5, 2.8), vy: liveAquaHasard(-40, -28), phase: Math.random() * 6, eclat: 0, merge: false });
    q.bulleT = liveAquaHasard(0.35, 0.8);
  }
}

function liveAquaPas(dt) {
  const E = liveAquaEtat;
  E.t += dt;
  E.poissons.forEach((p) => { liveAquaPoser(p); liveAquaAvancer(p, dt); liveAquaPlongeurPas(p, dt); });
  E.bulles.forEach((b) => {
    if (b.eclat) { b.eclat += dt; return; }
    b.y += b.vy * dt; b.x += Math.sin(E.t * 3 + b.phase) * 12 * dt;
    if (b.y < 10) b.eclat = 0.001;
  });
  E.bulles = E.bulles.filter((b) => b.eclat < 0.35);
  liveAquaDecorPas(dt);
}

/* ---------- La boucle ---------- */

function liveAquaAttacher(depots) {
  const E = liveAquaEtat;
  const canvas = $('#liveCarte .live-aqua-canvas');
  liveAquaSynchroniser(depots || []);
  E.noeuds = new Map([...$$('#liveCarte .live-noeud')].map((n) => [n.dataset.projet, n]));
  if (!canvas) return;
  if (E.canvas !== canvas) {
    E.canvas = canvas;
    E.ctx = canvas.getContext('2d');
    /* Une toile neuve (la carte se redessine à chaque relève) naît en 300 × 150 : sans ce zéro, la taille CSS
       inchangée ne la redimensionnerait pas, et l'on verrait son coin agrandi — poissons hors champ, bulles
       énormes, noms seuls. Les poissons gardent leur place (`reposer` vaut faux). */
    E.w = 0; E.h = 0;
    if (E.obs) E.obs.disconnect();
    if (window.ResizeObserver) { E.obs = new ResizeObserver(() => liveAquaTaille()); E.obs.observe(canvas); }
  }
  liveAquaTaille();
  E.premier = false;
  liveAquaDemarrer();
}

function liveAquaTaille() {
  const E = liveAquaEtat;
  if (!E.canvas) return;
  const w = E.canvas.clientWidth; const h = E.canvas.clientHeight;
  if (!w || !h) return;
  if (w !== E.w || h !== E.h) {
    const reposer = E.w > 0;
    E.w = w; E.h = h; E.dpr = Math.min(2, window.devicePixelRatio || 1);
    E.canvas.width = Math.round(w * E.dpr); E.canvas.height = Math.round(h * E.dpr);
    E.decor = liveAquaDecor(w, h);
    E.poissons.forEach((p) => { p.cible = null; if (reposer) liveAquaPoser(p, true); });
  }
  liveAquaImage();
}

// Une image : le pas de simulation (sauf mouvement réduit), le dessin, puis les noms posés sur leurs poissons.
function liveAquaImage(dt = 0) {
  const E = liveAquaEtat;
  if (!E.ctx || !E.w) return;
  const theme = document.documentElement.dataset.theme || '';
  if (!E.couleurs || E.theme !== theme) { E.couleurs = liveAquaCouleurs(E.canvas); E.theme = theme; }
  liveAquaPlongeurs();
  liveAquaVerifs();
  if (liveCalme()) {
    E.poissons.forEach((p) => {
      liveAquaPoser(p, true);
      if (p.plongeur) Object.assign(p.plongeur, liveAquaPlaceDuPlongeur(p));
    });
  } else { E.poissons.forEach((p) => liveAquaPoser(p)); if (dt) liveAquaPas(dt); }
  liveAquaDessiner();
  liveAquaPlacerNoms();
}

function liveAquaPlacerNoms() {
  const E = liveAquaEtat;
  if (!E.noeuds) return;
  E.poissons.forEach((p) => {
    const n = E.noeuds.get(p.projet);
    if (!n || !n.isConnected) return;
    if (!n._taille) {
      const b = n.querySelector('.live-bassin');
      n._taille = { w: n.offsetWidth, h: b ? b.offsetHeight : 0, H: n.offsetHeight };
      n.style.left = '0'; n.style.top = '0';   // désormais posé en pixels, sur son poisson
    }
    // Le nom suit son poisson sans jamais sortir de l'aquarium.
    const x = Math.max(2, Math.min(E.w - n._taille.w - 2, p.x - n._taille.w / 2));
    const y = Math.max(2, Math.min(E.h - n._taille.H - 2, p.y - n._taille.h / 2));
    n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  });
}

function liveAquaDemarrer() {
  const E = liveAquaEtat;
  if (E.raf || !E.canvas || liveCalme()) return;
  E.dernier = performance.now();
  const tour = (now) => {
    E.raf = 0;
    if (!E.canvas || !E.canvas.isConnected || !liveActif() || document.hidden) return;   // relancé par la seconde du Live
    E.raf = requestAnimationFrame(tour);
    if (now - E.dernier < LIVE_AQUA_IMAGE_MS - 2) return;
    const dt = Math.min(0.1, (now - E.dernier) / 1000);
    E.dernier = now;
    liveAquaImage(dt);
  };
  E.raf = requestAnimationFrame(tour);
}

// Le « i » de l'aquarium : la légende, dans la bulle d'information commune (`bulle.js`).
function liveAquaLegendeHtml() {
  const info = {
    t: tr('live.aqua.legend.title'),
    l: ['size', 'swim', 'colour', 'school', 'bubbles', 'shark', 'diver', 'sonar', 'name'].map((k) => [tr(`live.aqua.legend.${k}`), tr(`live.aqua.legend.${k}-means`)]),
    n: tr('live.aqua.legend.note'),
    large: true,
  };
  return `<span class="live-aqua-i" role="note" tabindex="0" aria-label="${esc(tr('live.aqua.legend.title'))}"${liveInfoAttr(info)}>i</span>`;
}
