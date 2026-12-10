'use strict';
/* Live, face « veille » : la carte des dépôts de la semaine. */
/* Des alvéoles fixes : le dépôt le plus actif au centre, six autour, quatre dans les coins pour
   les plus calmes — onze au plus, les autres sont comptés. Des places fixes plutôt qu'un calcul
   de forces : les étiquettes ne se chevauchent jamais. La taille d'un nœud suit l'activité de la
   semaine, l'anneau autour la répartit (merges, reviews, sessions IA, MR ouvertes), la couleur
   dit le dernier verdict de vérification, un halo pulse sur ceux qui ont bougé dans les
   dernières vingt-quatre heures.

   LA CARTE BOUGE AVEC CE QUI EST ARRIVÉ, JAMAIS AU HASARD :
   — le replay du bandeau la pilote : chaque événement que la tête de lecture traverse fait
     onduler la bulle de son dépôt, monter un « +1 », filer une particule le long du lien ;
   — sous chaque nom, les chiffres de la semaine défilent, quatre secondes chacun, décalés d'une
     bulle à l'autre ;
   — un projecteur passe d'un dépôt à l'autre toutes les huit secondes : la bulle grossit, les
     autres s'effacent, une fiche dit le dernier merge, la note, la vérification ;
   — à la relecture (toutes les trois minutes), un dépôt qui change de rang GLISSE vers sa
     nouvelle alvéole et sa bulle change de taille en douceur, au lieu d'être redessiné.
   Sous `prefers-reduced-motion`, ni onde ni glissement : les chiffres et le projecteur tournent
   encore (c'est du contenu), sans transition. */
const LIVE_ALVEOLES = [
  { x: 50, y: 46 },
  { x: 50, y: 13, lien: 0 }, { x: 80, y: 30, lien: 0 }, { x: 80, y: 64, lien: 0 },
  { x: 50, y: 82, lien: 0 }, { x: 20, y: 64, lien: 0 }, { x: 20, y: 30, lien: 0 },
  { x: 86, y: 8, lien: 2 }, { x: 86, y: 92, lien: 3 }, { x: 14, y: 92, lien: 5 }, { x: 14, y: 8, lien: 6 },
];
const LIVE_STAT_S = 4;          // un chiffre sous le nom reste quatre secondes
const LIVE_PROJECTEUR_S = 8;    // le projecteur change de dépôt toutes les huit secondes
const LIVE_IMPULSION_MS = 1800; // la durée d'une onde, d'un « +1 », d'une particule
const LIVE_IMPULSIONS_MAX = 6;  // au plus par seconde : une rafale ne noie pas la carte
const liveCarteEtat = { depots: [], projecteur: -1, replay: null, vu: -1 };

// Les chiffres de la semaine d'un dépôt, dans l'ordre où ils défilent ; « calme » s'il n'a rien.
function liveStatsDepot(d) {
  const out = [];
  if (d.mrs_ouvertes) out.push(tr('live.map.open', { n: d.mrs_ouvertes }));
  if (d.merges) out.push(tr('live.map.merged', { n: d.merges }));
  if (d.reviews) out.push(tr('live.map.reviews', { n: d.reviews }));
  if (d.sessions) out.push(tr('live.map.sessions', { n: d.sessions }));
  if (d.note != null) out.push(tr('live.map.avg', { v: liveNote(d.note) }));
  return out.length ? out : [tr('live.map.calm')];
}
const liveStatDepot = (d) => liveStatsDepot(d)[0];
// Le nom du dépôt sans son groupe : c'est lui qu'on reconnaît de loin ; le chemin complet est au survol.
const liveNomCourt = (projet) => String(projet).split('/').pop();

/* L'anneau : la part de chaque geste dans l'activité, avec les poids qui font la taille du rond. */
function liveAnneauDepot(d) {
  if (!d.activite) return '';
  const parts = [d.merges * 3, d.reviews * 2, d.sessions, d.mrs_ouvertes];
  let cumul = 0;
  const bornes = parts.map((p) => { cumul += p; return ((cumul / d.activite) * 100).toFixed(1); });
  return `<span class="live-anneau-depot" style="--p1:${bornes[0]}%;--p2:${bornes[1]}%;--p3:${bornes[2]}%"></span>`;
}

function liveCarteHtml(tous) {
  if (!tous || !tous.length) return `<p class="live-vide">${esc(tr('live.map.empty'))}</p>`;
  const depots = tous.slice(0, LIVE_ALVEOLES.length);
  const max = Math.max(1, ...depots.map((d) => d.activite));
  const liens = depots.map((_, i) => LIVE_ALVEOLES[i]).filter((p) => p.lien != null)
    .map((p) => `<line x1="${LIVE_ALVEOLES[p.lien].x}" y1="${LIVE_ALVEOLES[p.lien].y}" x2="${p.x}" y2="${p.y}"/>`).join('');
  const noeuds = depots.map((d, i) => {
    const p = LIVE_ALVEOLES[i];
    const taille = Math.round(14 + 34 * Math.sqrt(d.activite / max));
    const couleur = d.sante === 'ok' ? 'var(--green)' : (d.sante === 'ko' ? 'var(--red)' : 'var(--accent)');
    const info = {
      t: d.project,
      l: [
        [tr('live.tip.activity'), String(d.activite)],
        [tr('live.tip.merges'), String(d.merges)], [tr('live.tip.reviews'), String(d.reviews)],
        [tr('live.tip.sessions'), String(d.sessions)], [tr('live.tip.open'), String(d.mrs_ouvertes)],
        ...(d.note != null ? [[tr('live.tip.avg'), liveNote(d.note)]] : []),
        [tr('live.tip.verif'), liveVerifTexte(d)],
        [tr('live.tip.day24'), tr(d.actif ? 'live.tip.day24-yes' : 'live.tip.day24-no')],
      ],
      n: tr('live.tip.map'),
    };
    const stats = liveStatsDepot(d).map((s, k) => `<span class="live-stat${k === 0 ? ' is-vu' : ''}">${esc(s)}</span>`).join('');
    return `<div class="live-noeud" data-projet="${esc(d.project)}" data-i="${i}" style="left:${p.x}%;top:${p.y}%;--c:${couleur}"${liveInfoAttr(info)}>
      <div class="live-flotte" style="animation-delay:${(-i * 1.3).toFixed(1)}s">
        <span class="live-bulle" style="width:${taille}px;height:${taille}px">${liveAnneauDepot(d)}${d.actif ? '<span class="live-halo"></span>' : ''}</span>
        <span class="live-etiquette"><b>${esc(liveNomCourt(d.project))}</b><span class="live-stats">${stats}</span></span>
      </div>
    </div>`;
  }).join('');
  const reste = tous.length - depots.length;
  return `<div class="live-carte" role="img" aria-label="${esc(tous.map((d) => `${d.project} : ${liveStatsDepot(d).join(', ')}`).join(' ; '))}">
    <svg class="live-liens" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${liens}</svg>${noeuds}
    ${reste > 0 ? `<span class="live-carte-reste">${esc(tr('live.map.more', { n: reste }))}</span>` : ''}
  </div>`;
}
const liveVerifTexte = (d) => tr(d.sante === 'ok' ? 'live.tip.verif-ok' : (d.sante === 'ko' ? 'live.tip.verif-ko' : 'live.tip.verif-none'));

/* LE RENDU, AVEC GLISSEMENT. Avant de réécrire la carte, on note où était chaque bulle et sa
   taille ; après, une bulle qui a bougé part de son ancienne place (propriété `translate`,
   distincte du `transform` qui la centre) et y revient en douceur. Un dépôt nouveau surgit. */
function liveRendreCarte(depots) {
  const box = $('#liveCarte');
  const avant = new Map();
  box.querySelectorAll('.live-noeud').forEach((n) => {
    const b = n.querySelector('.live-bulle');
    const r = b.getBoundingClientRect();
    avant.set(n.dataset.projet, { x: r.left + r.width / 2, y: r.top + r.height / 2, t: b.offsetWidth });
  });
  liveCarteEtat.depots = (depots || []).slice(0, LIVE_ALVEOLES.length);
  box.innerHTML = liveCarteHtml(depots);
  if (liveCarteEtat.projecteur >= liveCarteEtat.depots.length) liveCarteEtat.projecteur = -1;
  liveCarteProjeter();
  liveCarteStats(liveEtat.tic);
  if (!avant.size || liveCalme()) return;
  box.querySelectorAll('.live-noeud').forEach((n) => {
    const a = avant.get(n.dataset.projet);
    if (!a) { n.classList.add('is-nouveau'); return; }
    const b = n.querySelector('.live-bulle');
    const r = b.getBoundingClientRect();
    const dx = a.x - (r.left + r.width / 2); const dy = a.y - (r.top + r.height / 2);
    const taille = b.offsetWidth;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && a.t === taille) return;
    n.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
    b.style.width = `${a.t}px`; b.style.height = `${a.t}px`;
    void n.offsetWidth;
    n.classList.add('is-glisse');
    n.style.translate = '0px 0px';
    b.style.width = `${taille}px`; b.style.height = `${taille}px`;
    setTimeout(() => { n.classList.remove('is-glisse'); n.style.translate = ''; }, 1000);
  });
}

/* Les chiffres sous les noms : chaque bulle passe au suivant toutes les quatre secondes, décalée
   d'une seconde sur sa voisine — la carte ne clignote jamais d'un seul coup. */
function liveCarteStats(tic) {
  $$('#liveCarte .live-noeud').forEach((n) => {
    const stats = n.querySelectorAll('.live-stat');
    if (stats.length < 2) return;
    const ici = Math.floor((tic + Number(n.dataset.i)) / LIVE_STAT_S) % stats.length;
    stats.forEach((s, k) => s.classList.toggle('is-vu', k === ici));
  });
}

/* LE PROJECTEUR : un dépôt à la fois, sa fiche à côté de sa bulle, du côté où il y a de la place. */
function liveCarteFicheHtml(d) {
  const p = LIVE_ALVEOLES[liveCarteEtat.depots.indexOf(d)];
  const m = d.dernier_merge;
  const lignes = [
    [tr('live.spot.last-merge'), m ? `${m.mr ? `${m.mr} ` : ''}${m.titre}` : tr('live.spot.no-merge'), m ? depuis(m.at) : ''],
    ...(d.note != null ? [[tr('live.tip.avg'), liveNote(d.note), '']] : []),
    [tr('live.tip.verif'), liveVerifTexte(d), ''],
    [tr('live.tip.open'), String(d.mrs_ouvertes), ''],
    [tr('live.tip.sessions'), String(d.sessions), ''],
  ];
  const cote = p.x > 50 ? 'is-gauche' : 'is-droite';
  const y = Math.min(78, Math.max(22, p.y));
  return `<div class="live-carte-fiche ${cote}" style="left:${p.x}%;top:${y}%;--c:var(${d.sante === 'ok' ? '--green' : (d.sante === 'ko' ? '--red' : '--accent')})">
    <p class="live-carte-fiche-titre">${esc(d.project)}</p>
    <dl>${lignes.map(([k, v, q]) => `<dt>${esc(k)}</dt><dd>${esc(v)}${q ? ` <span>${esc(q)}</span>` : ''}</dd>`).join('')}</dl>
  </div>`;
}
function liveCarteProjeter() {
  const carte = $('#liveCarte .live-carte');
  if (!carte) return;
  const ancien = carte.querySelector('.live-carte-fiche');
  if (ancien) ancien.remove();
  const d = liveCarteEtat.depots[liveCarteEtat.projecteur];
  carte.classList.toggle('has-projecteur', !!d);
  carte.querySelectorAll('.live-noeud').forEach((n) => n.classList.toggle('is-projecteur', !!d && n.dataset.projet === d.project));
  if (d) carte.insertAdjacentHTML('beforeend', liveCarteFicheHtml(d));
}

/* LE REPLAY PILOTE LA CARTE. `dernier` = le dernier événement que la tête a passé. Une autre
   journée (relecture) ne déclenche rien de son arriéré ; une tête revenue au début repart de zéro. */
function liveCarteReplay(r, dernier) {
  const cle = `${r.jour}:${r.evenements.length}`;
  if (liveCarteEtat.replay !== cle || liveCalme()) { liveCarteEtat.replay = cle; liveCarteEtat.vu = dernier; return; }
  if (dernier < liveCarteEtat.vu) liveCarteEtat.vu = -1;
  const nouveaux = r.evenements.slice(liveCarteEtat.vu + 1, dernier + 1).slice(-LIVE_IMPULSIONS_MAX);
  liveCarteEtat.vu = dernier;
  nouveaux.forEach((e) => { if (e.project) liveCarteImpulsion(e.project, liveEvenement(e).ton); });
}
function liveCarteImpulsion(projet, ton) {
  const i = liveCarteEtat.depots.findIndex((d) => d.project === projet);
  const n = i < 0 ? null : $(`#liveCarte .live-noeud[data-i="${i}"]`);
  if (!n) return;
  n.dataset.impulsions = String(Number(n.dataset.impulsions || 0) + 1);
  const ephemere = (parent, html) => {
    parent.insertAdjacentHTML('beforeend', html);
    const el = parent.lastElementChild;
    setTimeout(() => el.remove(), LIVE_IMPULSION_MS);
  };
  ephemere(n.querySelector('.live-bulle'), `<span class="live-onde ton-${ton}" aria-hidden="true"></span>`);
  ephemere(n.querySelector('.live-flotte'), `<span class="live-plus ton-${ton}" aria-hidden="true">+1</span>`);
  const p = LIVE_ALVEOLES[i];
  if (p.lien == null) return;
  const o = LIVE_ALVEOLES[p.lien];
  ephemere($('#liveCarte .live-carte'), `<span class="live-particule ton-${ton}" aria-hidden="true" style="--x0:${o.x}%;--y0:${o.y}%;--x1:${p.x}%;--y1:${p.y}%"></span>`);
}

// La seconde de la carte. Tant qu'on lit une bulle, le projecteur ne bouge pas.
function liveCarteSeconde(tic, survol) {
  liveCarteStats(tic);
  if (survol || tic % LIVE_PROJECTEUR_S !== 0 || !liveCarteEtat.depots.length) return;
  liveCarteEtat.projecteur = (liveCarteEtat.projecteur + 1) % liveCarteEtat.depots.length;
  liveCarteProjeter();
}
