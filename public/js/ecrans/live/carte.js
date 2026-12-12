'use strict';
/* Live, face « veille » : les dépôts de la semaine, en AQUARIUM — un poisson par dépôt, simulé et dessiné dans un
   canvas par `aquarium.js` et `aquarium-dessin.js`. La carte, elle, garde en éléments de page ce qui se lit et se
   survole : un nœud par dépôt (nom, chiffres, bulle d'information), posé à chaque image sur son poisson.
   Des alvéoles fixes : le dépôt le plus actif au centre, six autour, quatre dans les coins pour
   les plus calmes — onze au plus, les autres sont comptés. Chaque poisson nage autour de la sienne, assez loin
   des autres pour que les étiquettes ne se chevauchent pas.

   LA CARTE BOUGE AVEC CE QUI EST ARRIVÉ :
   — le replay du bandeau la pilote : chaque événement que la tête de lecture traverse fait réagir le poisson de
     son dépôt (`liveAquaReaction`) et monter un « +1 » au-dessus de son nom ;
   — sous chaque nom, les chiffres de la semaine défilent, quatre secondes chacun, décalés d'une
     bulle à l'autre ;
   — un projecteur passe d'un dépôt à l'autre toutes les huit secondes : la bulle grossit, les
     autres s'effacent, une fiche dit le dernier merge, la note, la vérification ;
   — à la relecture (toutes les trois minutes), un dépôt qui change de rang NAGE vers sa nouvelle alvéole : il
     garde son poisson, donc sa position.
   Sous `prefers-reduced-motion`, rien ne nage ni ne réagit : les chiffres et le projecteur tournent
   encore (c'est du contenu), sans transition. */
// Le fond (le sable) garde ses vingt derniers pour cent : les poissons nagent au-dessus.
const LIVE_ALVEOLES = [
  { x: 50, y: 45 },
  { x: 50, y: 17 }, { x: 80, y: 31 }, { x: 80, y: 61 },
  { x: 50, y: 76 }, { x: 20, y: 61 }, { x: 20, y: 31 },
  { x: 87, y: 13 }, { x: 88, y: 85 }, { x: 12, y: 85 }, { x: 13, y: 13 },
];
const LIVE_STAT_S = 4;          // un chiffre sous le nom reste quatre secondes
const LIVE_PROJECTEUR_S = 8;    // le projecteur change de dépôt toutes les huit secondes
const LIVE_IMPULSION_MS = 1800; // la durée d'un « +1 »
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

function liveCarteHtml(tous) {
  if (!tous || !tous.length) return `<p class="live-vide">${esc(tr('live.map.empty'))}</p>`;
  const depots = tous.slice(0, LIVE_ALVEOLES.length);
  const max = Math.max(1, ...depots.map((d) => d.activite));
  const noeuds = depots.map((d, i) => {
    const largeur = Math.round(34 + 62 * Math.sqrt(d.activite / max));   // = `liveAquaSpec(…).longueur`
    const couleur = d.sante === 'ok' ? 'var(--green)' : (d.sante === 'ko' ? 'var(--red)' : 'var(--accent)');
    const info = {
      t: d.project,
      l: [
        [tr('live.tip.activity'), String(d.activite)],
        [tr('live.tip.merges'), String(d.merges)], [tr('live.tip.reviews'), String(d.reviews)],
        [tr('live.tip.sessions'), String(d.sessions)], [tr('live.tip.open'), String(d.mrs_ouvertes)],
        ...(d.conflits ? [[tr('live.tip.conflicts'), String(d.conflits)]] : []),
        ...(d.note != null ? [[tr('live.tip.avg'), liveNote(d.note)]] : []),
        [tr('live.tip.verif'), liveVerifTexte(d)],
        [tr('live.tip.day24'), tr(d.actif ? 'live.tip.day24-yes' : 'live.tip.day24-no')],
      ],
      n: tr('live.tip.map'),
    };
    const stats = liveStatsDepot(d).map((s, k) => `<span class="live-stat${k === 0 ? ' is-vu' : ''}">${esc(s)}</span>`).join('');
    // Le nœud suit son poisson : posé au départ sur son alvéole, puis à chaque image par `liveAquaPlacerNoms`.
    const a = LIVE_ALVEOLES[i];
    return `<div class="live-noeud" data-projet="${esc(d.project)}" data-i="${i}" style="left:${a.x}%;top:${a.y}%;--c:${couleur}"${liveInfoAttr(info)}>
      <div class="live-flotte">
        <span class="live-bassin" style="width:${largeur}px;height:${Math.round(largeur * 0.6)}px"></span>
        <span class="live-etiquette"><b>${esc(liveNomCourt(d.project))}</b><span class="live-stats">${stats}</span></span>
      </div>
    </div>`;
  }).join('');
  const reste = tous.length - depots.length;
  return `<div class="live-carte" role="img" aria-label="${esc(tous.map((d) => `${d.project} : ${liveStatsDepot(d).join(', ')}`).join(' ; '))}">
    <canvas class="live-aqua-canvas" aria-hidden="true"></canvas>${noeuds}${liveAquaLegendeHtml()}
    ${reste > 0 ? `<span class="live-carte-reste">${esc(tr('live.map.more', { n: reste }))}</span>` : ''}
  </div>`;
}
const liveVerifTexte = (d) => tr(d.sante === 'ok' ? 'live.tip.verif-ok' : (d.sante === 'ko' ? 'live.tip.verif-ko' : 'live.tip.verif-none'));

/* LE RENDU. Les nœuds sont réécrits ; les poissons, eux, survivent dans `liveAquaEtat` : un dépôt qui change de
   rang nage vers sa nouvelle alvéole au lieu de sauter. */
function liveRendreCarte(depots) {
  const box = $('#liveCarte');
  liveCarteEtat.depots = (depots || []).slice(0, LIVE_ALVEOLES.length);
  box.innerHTML = liveCarteHtml(depots);
  if (liveCarteEtat.projecteur >= liveCarteEtat.depots.length) liveCarteEtat.projecteur = -1;
  liveCarteProjeter();
  liveCarteStats(liveEtat.tic);
  liveAquaAttacher(liveCarteEtat.depots);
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
  nouveaux.forEach((e) => { if (e.project) liveCarteImpulsion(e.project, liveEvenement(e).ton, e.type); });
}
function liveCarteImpulsion(projet, ton, type) {
  const i = liveCarteEtat.depots.findIndex((d) => d.project === projet);
  const n = i < 0 ? null : $(`#liveCarte .live-noeud[data-i="${i}"]`);
  if (!n) return;
  n.dataset.impulsions = String(Number(n.dataset.impulsions || 0) + 1);
  const ephemere = (parent, html) => {
    parent.insertAdjacentHTML('beforeend', html);
    const el = parent.lastElementChild;
    setTimeout(() => el.remove(), LIVE_IMPULSION_MS);
  };
  ephemere(n.querySelector('.live-flotte'), `<span class="live-plus ton-${ton}" aria-hidden="true">+1</span>`);
  liveAquaReaction(projet, type, ton);
}

// La seconde de la carte. Tant qu'on lit une bulle, le projecteur ne bouge pas.
function liveCarteSeconde(tic, survol) {
  liveCarteStats(tic);
  liveAquaDemarrer();   // la boucle s'arrête quand le Live est fermé ou la page cachée : la seconde la relance
  if (survol || tic % LIVE_PROJECTEUR_S !== 0 || !liveCarteEtat.depots.length) return;
  liveCarteEtat.projecteur = (liveCarteEtat.projecteur + 1) % liveCarteEtat.depots.length;
  liveCarteProjeter();
}
