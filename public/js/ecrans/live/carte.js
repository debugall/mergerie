'use strict';
/* Live, face « veille » : les dépôts de la semaine, en AQUARIUM — un poisson par dépôt, simulé et dessiné dans un
   canvas par `aquarium.js` et `aquarium-dessin.js`. La carte, elle, garde en éléments de page ce qui se lit et se
   survole : un nœud par dépôt (nom, chiffres, bulle d'information), posé à chaque image sur son poisson.
   Des alvéoles fixes : le dépôt le plus actif au centre, six autour, quatre dans les coins pour
   les plus calmes — onze au plus, les autres sont comptés. Lesquels : les plus actifs, ou ceux qu'on a choisis
   parmi tous les dépôts suivis (`aquarium-choix.js`, le temps de la page). Chaque poisson nage autour de la sienne, assez loin
   des autres pour que les étiquettes ne se chevauchent pas.

   LA CARTE BOUGE AVEC CE QUI EST ARRIVÉ :
   — le replay du bandeau la pilote : chaque événement que la tête de lecture traverse fait réagir le poisson de
     son dépôt (`liveAquaReaction`) et monter un « +1 » au-dessus de son nom ;
   — sous chaque nom, les chiffres de la semaine défilent, quatre secondes chacun, décalés d'une
     bulle à l'autre ;
   — survoler un dépôt l'éclaire (son poisson grossit et luit, les autres s'effacent) et ouvre sa bulle : le dernier
     merge, la note, la vérification… Rien ne s'ouvre tout seul ;
   — à la relecture (toutes les trois minutes), un dépôt qui change de rang NAGE vers sa nouvelle alvéole : il
     garde son poisson, donc sa position.
   Sous `prefers-reduced-motion`, rien ne nage ni ne réagit : les chiffres tournent encore (c'est du contenu), sans
   transition. */
// Le fond (le sable) garde ses vingt derniers pour cent : les poissons nagent au-dessus.
const LIVE_ALVEOLES = [
  { x: 50, y: 45 },
  { x: 50, y: 17 }, { x: 80, y: 31 }, { x: 80, y: 61 },
  { x: 50, y: 76 }, { x: 20, y: 61 }, { x: 20, y: 31 },
  { x: 87, y: 13 }, { x: 88, y: 85 }, { x: 12, y: 85 }, { x: 13, y: 13 },
];
/* EN PLEIN ÉCRAN, PLUS DE PLACES : une grille de 6 × 4 légèrement décalée d'une rangée à l'autre, rangée du centre
   vers les bords — le plus actif au milieu, comme dans l'aquarium de la zone. */
const LIVE_ALVEOLES_PLEIN = (() => {
  const cols = 6; const rangs = 4; const out = [];
  for (let r = 0; r < rangs; r++) {
    for (let c = 0; c < cols; c++) {
      out.push({ x: Math.round((8 + (c + (r % 2 ? 0.75 : 0.25)) * (84 / cols)) * 10) / 10, y: Math.round((12 + r * (66 / (rangs - 1))) * 10) / 10 });
    }
  }
  return out.sort((a, b) => Math.hypot(a.x - 50, (a.y - 45) * 1.6) - Math.hypot(b.x - 50, (b.y - 45) * 1.6));
})();
// Les places de l'aquarium, selon qu'il est en plein écran (`liveAquaPlein`) ou dans sa zone.
const liveAlveoles = () => (liveCarteEtat.plein ? LIVE_ALVEOLES_PLEIN : LIVE_ALVEOLES);
const LIVE_STAT_S = 4;          // un chiffre sous le nom reste quatre secondes
const LIVE_IMPULSION_MS = 1800; // la durée d'un « +1 »
const LIVE_IMPULSIONS_MAX = 6;  // au plus par seconde : une rafale ne noie pas la carte
const liveCarteEtat = { plein: false, tous: [], depots: [], projecteur: -1, replay: null, vu: -1 };   // `tous` : chaque dépôt suivi ; `depots` : ceux de l'aquarium

// Les chiffres de la semaine d'un dépôt, dans l'ordre où ils défilent ; « calme » s'il n'a rien.
function liveStatsDepot(d) {
  // Une MR en conflit passe avant tout : c'est elle qu'il faut voir de loin, seule sous le nom.
  if (d.conflits) return [tr('live.map.conflict', { n: d.conflits, count: d.conflits })];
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
  const depots = liveAquaMontres(tous);   // les plus actifs, ou ceux qu'on a choisis (`aquarium-choix.js`)
  const max = Math.max(1, ...depots.map((d) => d.activite));
  const noeuds = depots.map((d, i) => {
    const largeur = Math.round(34 + 62 * Math.sqrt(d.activite / max));   // = `liveAquaSpec(…).longueur`
    const couleur = d.sante === 'ok' ? 'var(--green)' : (d.sante === 'ko' ? 'var(--red)' : 'var(--accent)');
    const info = {
      t: d.project,
      l: [
        [tr('live.tip.activity'), String(d.activite)],
        [tr('live.tip.merges'), String(d.merges)], [tr('live.tip.reviews'), String(d.reviews)],
        [tr('live.tip.sessions'), String(d.sessions)], [tr('live.tip.open'), liveBancTexte(d)],
        ...(d.conflits ? [[tr('live.tip.conflicts'), String(d.conflits)]] : []),
        ...(d.note != null ? [[tr('live.tip.avg'), liveNote(d.note)]] : []),
        [tr('live.tip.verif'), liveVerifTexte(d)],
        [tr('live.spot.last-merge'), d.dernier_merge
          ? `${d.dernier_merge.mr ? `${d.dernier_merge.mr} ` : ''}${d.dernier_merge.titre} · ${depuis(d.dernier_merge.at)}` : tr('live.spot.no-merge')],
        [tr('live.tip.day24'), tr(d.actif ? 'live.tip.day24-yes' : 'live.tip.day24-no')],
      ],
      n: tr('live.tip.map'),
    };
    const stats = liveStatsDepot(d).map((s, k) => `<span class="live-stat${k === 0 ? ' is-vu' : ''}">${esc(s)}</span>`).join('');
    // Le nœud suit son poisson : posé au départ sur son alvéole, puis à chaque image par `liveAquaPlacerNoms`.
    const a = liveAlveoles()[i];
    return `<div class="live-noeud${d.conflits ? ' is-conflit' : ''}" data-projet="${esc(d.project)}" data-i="${i}" style="left:${a.x}%;top:${a.y}%;--c:${couleur}"${liveInfoAttr(info)}>
      <div class="live-flotte">
        <span class="live-bassin" style="width:${largeur}px;height:${Math.round(largeur * 0.6)}px"></span>
        <span class="live-etiquette"><b>${esc(liveNomCourt(d.project))}</b><span class="live-stats">${stats}</span></span>
      </div>
    </div>`;
  }).join('');
  const reste = tous.length - depots.length;
  const ouvert = !!$('#liveAquaChoix') && !$('#liveAquaChoix').hidden;
  return `<div class="live-carte" role="img" aria-label="${esc(depots.map((d) => `${d.project} : ${liveStatsDepot(d).join(', ')}`).join(' ; '))}">
    <canvas class="live-aqua-canvas" aria-hidden="true"></canvas>${noeuds}
    ${depots.length ? '' : `<p class="live-vide live-aqua-aucun">${esc(tr('live.aqua.pick.none'))}</p>`}
    <div class="live-aqua-outils">
      <button type="button" class="live-aqua-bouton live-aqua-plein" aria-pressed="${liveCarteEtat.plein}" title="${esc(tr(liveCarteEtat.plein ? 'live.aqua.full.exit' : 'live.aqua.full.enter', { n: LIVE_ALVEOLES_PLEIN.length }))}">${svgIco(liveCarteEtat.plein ? 'minimize' : 'expand')} ${esc(tr(liveCarteEtat.plein ? 'live.aqua.full.exit-btn' : 'live.aqua.full.btn'))}</button>
      <button type="button" class="live-aqua-bouton live-aqua-choisir" aria-haspopup="dialog" aria-controls="liveAquaChoix" aria-expanded="${ouvert}" title="${esc(tr('live.aqua.pick.tip'))}">${svgIco('eye')} ${esc(tr('live.aqua.pick.btn'))}</button>${liveAquaLegendeHtml()}
    </div>
    ${reste > 0 ? `<button type="button" class="live-carte-reste" aria-controls="liveAquaChoix" title="${esc(tr('live.aqua.pick.tip'))}">${esc(tr('live.map.more', { n: reste }))}</button>` : ''}
  </div>`;
}
/* « 4 (2 vertes, 1 orange, 1 sans note, 1 prête à merger, 2 ouvertes depuis plus de 5 j) » : le banc détaillé, dans la bulle du dépôt. Les MR au-delà des six du banc
   ne sont que comptées. */
function liveBancTexte(d) {
  const n = d.mrs_ouvertes || 0;
  const mrs = (d.banc_mrs || []).map((m) => liveAquaMrDuBanc(m, d.sante));
  if (!n || !mrs.length) return String(n);
  const parts = ['green', 'amber', 'red', 'neutre'].map((ton) => [ton, mrs.filter((x) => x.ton === ton).length]).filter(([, k]) => k)
    .map(([ton, k]) => tr(`live.tip.open-${ton}`, { n: k, count: k }));
  const pretes = mrs.filter((x) => x.prete).length; const vieilles = mrs.filter((x) => x.vieille).length;
  if (pretes) parts.push(tr('live.tip.open-ready', { n: pretes, count: pretes }));
  if (vieilles) parts.push(tr('live.tip.open-old', { n: vieilles, count: vieilles }));
  return `${n} (${parts.join(', ')})`;
}
const liveVerifTexte = (d) => tr(d.sante === 'ok' ? 'live.tip.verif-ok' : (d.sante === 'ko' ? 'live.tip.verif-ko' : 'live.tip.verif-none'));

/* LE RENDU. Les nœuds sont réécrits ; les poissons, eux, survivent dans `liveAquaEtat` : un dépôt qui change de
   rang nage vers sa nouvelle alvéole au lieu de sauter. */
function liveRendreCarte(depots) {
  const box = $('#liveCarte');
  liveCarteEtat.tous = depots || [];
  liveCarteEtat.depots = liveAquaMontres(liveCarteEtat.tous);
  box.innerHTML = liveCarteHtml(depots);
  liveAquaChoixRendre();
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

/* LE PROJECTEUR suit la souris : le dépôt survolé s'éclaire (son nœud, et son poisson dans `aquarium-dessin.js`), les
   autres s'effacent ; la souris partie, plus personne. Sa bulle, elle, est celle de tout le Live (`data-info`). */
function liveCarteProjeter() {
  const carte = $('#liveCarte .live-carte');
  if (!carte) return;
  const d = liveCarteEtat.depots[liveCarteEtat.projecteur];
  carte.classList.toggle('has-projecteur', !!d);
  carte.querySelectorAll('.live-noeud').forEach((n) => n.classList.toggle('is-projecteur', !!d && n.dataset.projet === d.project));
}
document.addEventListener('pointerover', (e) => {
  const n = e.target.closest && e.target.closest('#liveCarte .live-noeud');
  const i = n ? Number(n.dataset.i) : -1;
  if (i === liveCarteEtat.projecteur) return;
  liveCarteEtat.projecteur = i;
  liveCarteProjeter();
});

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

// La seconde de la carte.
function liveCarteSeconde(tic) {
  liveCarteStats(tic);
  liveAquaDemarrer();   // la boucle s'arrête quand le Live est fermé ou la page cachée : la seconde la relance
}
