'use strict';
/* Live, zone des merge requests : L'OPEN SPACE DES AGENTS — la moitié basse de la zone, toujours là ; la moitié haute
   montre « À l'affiche » (une rangée de deux fiches) ou, quand il y en a, les merge requests qui bougent.

   Un bureau par session d'agent, et seulement (`/api/live` → `open_space`, décidé par `bureaux()` côté serveur) : la
   merge request d'un collègue a sa carte, pas de bureau. Vu de dos devant son écran, ce que fait le personnage EST un
   état, rien d'autre :
   — il écrit (`code`) : ses épaules tapent, le code défile à l'écran ;
   — il lève la main (`question`) : il attend une réponse, ou la validation de son plan ;
   — il boit un café (`pause`) : son travail est livré, il attend sa relecture ou son merge ;
   — SA merge request bouge (sa carte, en haut, porte la marque d'un agent) — elle vient d'être ouverte (`ouverte`) :
     il s'installe devant son diff ;
   — il relit (`relit`) : la loupe parcourt le diff, sa tête suit les lignes ;
   — la note est tombée (`note`) : elle s'affiche en grand, verte au-dessus de 7, ambre en dessous ;
   — il lève les bras sous des confettis (`merge`) : la merge request est mergée ;
   — sa lampe clignote en rouge, son écran aussi (`erreur`) ;
   — il explore (`explore`, une exploration) : une arborescence de fichiers à l'écran, une ligne surlignée qui la
     parcourt, sa tête qui suit, une pile de feuilles à côté ;
   — il réfléchit (`reflechit`, une question libre) : la main sous le menton, une bulle de pensée « … », un curseur
     qui clignote ;
   — il a répondu (`repondu`) : une ampoule allumée à l'écran, une feuille posée sur la table, adossé ;
   — sa chaise est vide, son écran éteint (`parti`, ou `fermee` pour une MR fermée).
   Ce qui bouge en ce moment est éclairé par une lumière au sol. Chaque nom porte une bulle : sa session, ou sa merge
   request (dépôt, numéro et titre, notes successives, étape et depuis quand). Sans rien de récent : la nuit.
   La fenêtre suit l'heure (`liveAquaLumiere`) ; le reste du décor ne veut rien dire.
   Survoler une session dans « Agents au travail » éclaire son bureau ; survoler un bureau éclaire sa ligne (`liveOsLier`).

   ~30 images par seconde ; en pause Live fermé ou page cachée ; sous `prefers-reduced-motion`, une image fixe
   redessinée quand les données changent. Le dessin est dans `openspace-dessin.js`. */
const LIVE_OS_IMAGE_MS = 1000 / 30;
const LIVE_OS_ETATS = ['code', 'explore', 'reflechit', 'ouverte', 'relit', 'note', 'question', 'pause', 'repondu', 'merge', 'erreur', 'fermee', 'parti'];
const liveOsEtat = {
  canvas: null, ctx: null, w: 0, h: 0, dpr: 1, couleurs: null, theme: null, raf: 0, dernier: 0, t: 0,
  bureaux: [], source: null, obs: null,
  lien: null,   // la clé du bureau désigné par un survol (le sien, ou la ligne de son agent)
};

// Sous 480 px de large, six personnages seraient trop petits pour être lus de loin : quatre. Le résumé compte tout.
const liveOsNombre = () => Math.min(liveOsEtat.bureaux.length, liveOsEtat.w && liveOsEtat.w < 480 ? 4 : 6);

/* Les bureaux d'après la dernière lecture du direct. Un bureau garde son personnage (teinte, phase) d'une lecture à
   l'autre : la même session, le même collègue. */
function liveOsSynchroniser() {
  const E = liveOsEtat;
  const os = (liveEtat.direct && liveEtat.direct.open_space) || { total: 0, bureaux: [] };
  if (os === E.source) return false;
  E.source = os;
  const avant = new Map(E.bureaux.map((b) => [b.cle, b]));
  E.bureaux = os.bureaux.filter((b) => LIVE_OS_ETATS.includes(b.etat)).map((b) => {
    const g = liveAquaGraine(b.cle);
    const deja = avant.get(b.cle);
    return {
      ...b,
      teinte: g % 4, coiffure: (g >>> 4) % 3, phase: deja ? deja.phase : (g % 100) / 10,
      // Un changement d'état se voit : le personnage réagit pendant une seconde et demie.
      depuisT: deja && deja.etat === b.etat ? deja.depuisT : E.t,
    };
  });
  liveOsNoms();
  return true;
}

// La disposition : une rangée de bureaux, à l'échelle de la place, au-dessus du résumé.
function liveOsPlaces() {
  const E = liveOsEtat;
  const n = Math.max(3, liveOsNombre());
  const haut = 6; const bas = 30; const nom = 32;   // le résumé en bas ; un nom (deux lignes) sous chaque chaise
  const dispo = Math.max(60, E.h - haut - bas);
  const col = E.w / n;
  // Du haut de l'écran (54 au-dessus du plateau) au haut du nom (42 en dessous) : 96 unités, plus le nom.
  const s = Math.max(0.4, Math.min(1.5, col / 118, (dispo - nom) / 96));
  const y = E.h - bas - nom - 42 * s;
  return Array.from({ length: n }, (_, k) => ({ x: col * (k + 0.5), y, s, col }));
}

// Le nom d'un bureau : son dépôt ; hors dépôt, son premier dossier (« +2 » s'il en a d'autres), sinon « hors dépôt » ;
// une question libre, rien de plus (jamais son texte).
function liveOsNom(b) {
  if (b.projet) return liveNomCourt(b.projet);
  if (b.saveur === 'ask') return tr('live.office.ask');
  const d = b.dossiers || [];
  if (!d.length) return tr('live.office.local');
  return d.length > 1 ? `${d[0]} +${d.length - 1}` : d[0];
}
// Ce qu'un bureau fait, en deux ou trois mots ; une note tombée se lit directement.
function liveOsLibelle(b) {
  if (b.etat === 'note' && b.mr && b.mr.note != null) return tr('live.office.note-n', { n: liveFmtNote(b.mr.note) });
  return tr(`live.office.${b.etat}`);
}
// La bulle d'un bureau : sa merge request s'il en a une (comme l'ancienne carte), sinon sa session.
function liveOsInfo(b) {
  if (b.mr) {
    return liveInfoMr({ ...b.mr, mr: b.mr.numero, project: b.projet, agent: true });
  }
  const l = b.projet ? [[tr('live.tip.repo'), b.projet]]
    : b.saveur === 'ask' ? [[tr('live.office.where'), tr('live.office.ask-long')]]
      : [[tr('live.office.where'), tr('live.office.local')], ...((b.dossiers || []).length ? [[tr('live.office.folders'), b.dossiers.join(', ')]] : [])];
  l.push([tr('live.tip.step'), liveOsLibelle(b)]);
  if (b.depuis) l.push([tr('live.tip.since'), fmtDateHour(b.depuis)]);
  return { t: tr(b.saveur === 'explore' ? 'live.office.exploration' : 'live.office.session'), l };
}

// Les noms : un par bureau occupé, posé sous sa chaise : le dépôt (et la MR), puis ce qu'il fait.
function liveOsNoms() {
  const boite = $('#liveOsNoms');
  if (!boite) return;
  // On lit une bulle : on ne réécrit pas le nom qu'elle désigne sous le pointeur (la prochaine lecture le fera).
  if (liveSurvol() && boite.contains(liveInfoEtat.el)) return;
  const E = liveOsEtat;
  const places = liveOsPlaces();
  const html = E.bureaux.slice(0, liveOsNombre()).map((b, k) => {
    const p = places[k];
    const nom = `${liveOsNom(b)}${b.mr ? ` ${b.mr.numero}` : ''}`;
    // Hors dépôt : une icône dossier devant le nom, qui le distingue d'un dépôt ; une question libre, une bulle.
    const ico = b.projet ? '' : `<svg class="ico" aria-hidden="true"><use href="#${b.saveur === 'ask' ? 'i-bulle' : 'i-folder'}"/></svg>`;
    const bas = b.etat === 'note' && b.mr && b.mr.note != null && b.mr.note < 7 ? ' is-bas' : '';
    return `<span class="live-os-nom is-${b.etat}${bas}${b.bouge ? ' is-bouge' : ''}${b.cle === E.lien ? ' is-lie' : ''}" data-cle="${esc(b.cle)}" style="left:${p.x.toFixed(0)}px;top:${(p.y + 42 * p.s).toFixed(0)}px;max-width:${Math.floor(p.col - 6)}px"${liveInfoAttr(liveOsInfo(b))}>
      <b>${ico}${esc(nom)}</b><i>${esc(liveOsLibelle(b))}</i></span>`;
  }).join('');
  if (boite._html !== html) { boite.innerHTML = html; boite._html = html; }
}

// Le résumé, en clair : ce que l'écran montre, pour qui le regarde de loin ou ne voit pas le dessin.
function liveOsResume() {
  const E = liveOsEtat;
  if (!E.bureaux.length) return tr('live.office.empty');
  // Les comptes portent sur TOUS les bureaux, pas seulement ceux qui sont dessinés.
  const n = (E.source && E.source.etats) || {};
  return LIVE_OS_ETATS.filter((e) => n[e]).map((e) => tr(`live.office.sum.${e}`, { n: n[e], count: n[e] })).join(' · ');
}

/* ---------- Le lien entre une ligne d'« Agents au travail » et son bureau ----------
   Les deux zones montrent la même session en cours, chacune à sa façon (le journal et la fin estimée ; le geste) :
   survoler l'une désigne l'autre — la ligne s'encadre, le bureau aussi, sur la toile comme sous son nom. Rien si le
   bureau n'est pas dessiné (au-delà des six) ou si le job ne fait pas tourner de session (review, explication…). */
function liveOsLier(cle) {
  const E = liveOsEtat;
  if (E.lien === cle) return;
  E.lien = cle;
  $$('#liveVue .live-agent[data-bureau]').forEach((el) => el.classList.toggle('is-lie', !!cle && el.dataset.bureau === cle));
  $$('#liveOsNoms .live-os-nom').forEach((el) => el.classList.toggle('is-lie', !!cle && el.dataset.cle === cle));
  if (liveCalme()) liveOsImage();
}
document.addEventListener('pointerover', (e) => {
  const cible = e.target.closest && e.target.closest('#liveVue .live-agent[data-bureau], #liveOsNoms .live-os-nom[data-cle]');
  liveOsLier(cible ? (cible.dataset.bureau || cible.dataset.cle) : null);
});

/* ---------- La boucle ---------- */
function liveOsAttacher() {
  const E = liveOsEtat;
  const canvas = $('#liveOsCanvas');
  if (!canvas) return;
  if (E.canvas !== canvas) {
    E.canvas = canvas; E.ctx = canvas.getContext('2d'); E.w = 0; E.h = 0;
    if (E.obs) E.obs.disconnect();
    if (window.ResizeObserver) { E.obs = new ResizeObserver(() => liveOsTaille()); E.obs.observe(canvas); }
  }
  liveOsTaille();
}

function liveOsTaille() {
  const E = liveOsEtat;
  if (!E.canvas) return;
  const w = E.canvas.clientWidth; const h = E.canvas.clientHeight;
  if (!w || !h) return;
  if (w !== E.w || h !== E.h) {
    E.w = w; E.h = h; E.dpr = Math.min(2, window.devicePixelRatio || 1);
    E.canvas.width = Math.round(w * E.dpr); E.canvas.height = Math.round(h * E.dpr);
    E.source = null;   // la largeur change le nombre de bureaux montrés : on repose noms et résumé
  }
  liveOsImage();
}

function liveOsImage(dt = 0) {
  const E = liveOsEtat;
  if (!E.ctx || !E.w) return;
  const theme = document.documentElement.dataset.theme || '';
  if (!E.couleurs || E.theme !== theme) { E.couleurs = liveAquaCouleurs(E.canvas, LIVE_OS_TEINTES); E.theme = theme; }
  if (liveOsSynchroniser()) {
    const r = $('#liveOsResume');
    if (r) { r.textContent = liveOsResume(); r.title = r.textContent; }
  }
  E.canvas.closest('.live-os-bloc').dataset.vide = E.bureaux.length ? 'non' : 'oui';
  if (!liveCalme()) E.t += dt;
  liveOsDessiner();
}

function liveOsDemarrer() {
  const E = liveOsEtat;
  if (E.raf || !E.canvas || liveCalme()) return;
  E.dernier = performance.now();
  const tour = (now) => {
    E.raf = 0;
    if (!E.canvas || !E.canvas.isConnected || !liveActif() || document.hidden) return;   // relancé par la seconde du Live
    E.raf = requestAnimationFrame(tour);
    if (now - E.dernier < LIVE_OS_IMAGE_MS - 2) return;
    const dt = Math.min(0.15, (now - E.dernier) / 1000);
    E.dernier = now;
    liveOsImage(dt);
  };
  E.raf = requestAnimationFrame(tour);
}

// Chaque seconde du Live : rattache la toile si besoin, relance la boucle, et en mouvement réduit suit les données.
function liveOsSeconde() {
  if (!liveOsEtat.canvas || !liveOsEtat.canvas.isConnected || !liveOsEtat.w) liveOsAttacher();
  if (liveCalme()) liveOsImage();
  else liveOsDemarrer();
}
