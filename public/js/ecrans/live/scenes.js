'use strict';
/* Live, bandeau du haut en veille : une rotation de scènes — le replay, puis des graphiques des Statistiques. */
/* LE REPLAY NE BOUCLE PLUS SUR LUI-MÊME. Rejouer la même journée sans fin finissait par se voir :
   le bandeau enchaîne donc des SCÈNES — le replay joué une fois, puis les graphiques de l'onglet
   Statistiques (reviews par semaine, note moyenne semaine par semaine, taux de vert par dépôt, délai
   de cycle, note par dépôt), puis le replay revient. Une scène sans donnée est sautée ; s'il ne reste
   que le replay, il reboucle. Les chiffres sont ceux de `/api/stats`, déjà lus pour les fiches : rien
   de plus n'est demandé au serveur. */
const LIVE_SCENE_S = 15;     // une scène de statistiques reste quinze secondes
const LIVE_PAUSE_REPLAY_S = 4;   // le replay fini reste affiché un instant avant la scène suivante
const liveScenes = { liste: ['replay'], ici: 0, debut: 0 };

/* Les scènes disponibles, d'après les données du moment. */
function liveScenesDisponibles(v, stats) {
  const q = stats.qualite || {};
  const x = stats.flux || {};
  const out = [];
  if (v.replay && v.replay.evenements.length) out.push('replay');
  if ((x.weekly || []).filter((w) => w.count).length >= 2) out.push('reviews');
  if ((q.scoreTrend || []).filter((w) => w.avg != null).length >= 2) out.push('notes');
  const f = q.funnel || x.funnel;
  if (f && f.to_review + f.reviewed + f.done > 0) out.push('entonnoir');
  if ((q.verifsParDepot || []).length) out.push('vert');
  if (q.notes && q.notes.buckets && q.notes.buckets.some((b) => b.count)) out.push('repartition');
  if (x.cycle && (x.cycle.projets || []).some((p) => p.total_h != null)) out.push('cycle');
  if ((x.projects || []).filter((p) => p.avg != null).length >= 2) out.push('depots');
  // Les deux scènes de Mergerie lui-même : la semaine heure par heure, et son circuit.
  if ((v.semaine_heures || []).some((h) => h.n)) out.push('semaine');
  if (v.circuit && Object.values(v.circuit).some(Boolean)) out.push('circuit');
  return out.length ? out : ['replay'];
}

function liveScenesPreparer() {
  const v = liveEtat.veille;
  const avant = liveScenes.liste[liveScenes.ici];
  liveScenes.liste = liveScenesDisponibles(v, liveEtat.stats || {});
  // Une relecture de la veille ne coupe pas la scène en cours si elle existe toujours.
  const garde = liveScenes.liste.indexOf(avant);
  if (garde < 0) { liveScenes.ici = 0; liveScenes.debut = liveEtat.tic; }
  else liveScenes.ici = garde;
  liveRendreScene();
}

function liveSceneSuivante() {
  liveScenes.ici = (liveScenes.ici + 1) % liveScenes.liste.length;
  liveScenes.debut = liveEtat.tic;
  liveRendreScene();
}

function liveRendreScene() {
  const scene = liveScenes.liste[liveScenes.ici];
  // Une barre par scène, la courante se remplit du temps qui lui reste (liveScenesSeconde).
  const points = liveScenes.liste.length > 1 ? liveSegmentsHtml(liveScenes.liste.length, liveScenes.ici, 'live-scenes-pts') : '';
  $('#liveVue .live-zone-bandeau').dataset.scene = scene;
  if (scene === 'replay') { liveRendreReplay(liveEtat.veille.replay, points); return; }
  const { titre, html } = liveSceneStat(scene, liveEtat.stats || {}, liveEtat.veille);
  $('#liveReplayTitre').textContent = titre;
  $('#liveReplay').innerHTML = `<div class="live-scene is-new" data-scene="${scene}">${html}</div>${points}`;
  liveCompter($('#liveReplay'));
  liveScenesProgression(liveEtat.tic);
}

// La position de la tête du replay : une seule traversée, depuis le début de la scène.
function liveReplayPosition(tic) {
  if (liveCalme()) return 100;
  return Math.min(100, ((tic - liveScenes.debut) / LIVE_REPLAY_S) * 100);
}

// La part écoulée de la scène en cours : sa barre se remplit d'autant.
const liveSceneDuree = (scene) => (scene === 'replay' ? LIVE_REPLAY_S + LIVE_PAUSE_REPLAY_S : LIVE_SCENE_S);
function liveScenesProgression(tic) {
  const scene = liveScenes.liste[liveScenes.ici];
  liveSegmentsAvancer($('#liveReplay'), (tic - liveScenes.debut) / liveSceneDuree(scene));
}
function liveScenesSeconde(tic) {
  const scene = liveScenes.liste[liveScenes.ici];
  const ecoule = tic - liveScenes.debut;
  liveScenesProgression(tic);
  if (scene === 'replay') {
    liveReplaySeconde(tic);
    if (ecoule >= LIVE_REPLAY_S + LIVE_PAUSE_REPLAY_S) {
      if (liveScenes.liste.length > 1) liveSceneSuivante();
      else { liveScenes.debut = tic; liveReplaySeconde(tic); }   // seul : il reboucle
    }
  } else if (ecoule >= LIVE_SCENE_S) liveSceneSuivante();
}

/* ---------- Les graphiques ----------
   Faits pour être vus de loin : dégradés, lueurs, une courbe qui se dessine, des anneaux qui se
   remplissent, des chiffres qui défilent jusqu'à leur valeur. Tout est en HTML et en SVG à
   `viewBox` 0–100 étiré : les textes restent en HTML, posés en pourcentage, pour ne pas être
   déformés. Sous `prefers-reduced-motion`, tout arrive à sa place sans mouvement. */
const liveSemaine = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(I18Nrt.currentLocale(), { day: '2-digit', month: '2-digit' });

// Les chiffres défilent de zéro à leur valeur, en une seconde.
function liveCompter(racine) {
  const els = [...racine.querySelectorAll('[data-compte]')];
  const fin = (el) => { el.textContent = el.dataset.texte; };
  if (liveCalme()) { els.forEach(fin); return; }
  const t0 = performance.now();
  const pas = (t) => {
    const k = Math.min(1, (t - t0) / 1000);
    const e = 1 - (1 - k) ** 3;
    els.forEach((el) => {
      const v = Number(el.dataset.compte) * e;
      el.textContent = k >= 1 ? el.dataset.texte : (el.dataset.decimales === '1' ? v.toFixed(1).replace('.', ',') : String(Math.round(v)));
    });
    if (k < 1) requestAnimationFrame(pas);
  };
  requestAnimationFrame(pas);
}
const liveChiffre = (v, texte, { decimales = false } = {}) => `<span data-compte="${v}" data-texte="${esc(texte)}"${decimales ? ' data-decimales="1"' : ''}>${esc(texte)}</span>`;

// Des colonnes en dégradé, lumineuses ; la moyenne en pointillé traverse les pistes à la même hauteur.
function liveColonnesHtml(points, { format = String, max: plafond = null, decimales = false, moyenne = true } = {}) {
  const max = plafond || Math.max(1, ...points.map((p) => p.v || 0));
  const vals = points.filter((p) => p.v);
  const moy = moyenne && vals.length ? vals.reduce((a, p) => a + p.v, 0) / vals.length : 0;
  return `<div class="live-colonnes">${points.map((p, i) => `<div class="live-col${p.ton ? ` ton-${p.ton}` : ''}" style="--i:${i}"${p.info ? liveInfoAttr(p.info) : ''}>
      <span class="live-col-v">${p.v ? liveChiffre(p.v, format(p.v), { decimales }) : ''}</span>
      <span class="live-col-piste">
        <span class="live-col-barre" style="height:${((p.v || 0) / max) * 100}%"></span>
        ${moy ? `<span class="live-moyenne" style="bottom:${(moy / max) * 100}%">${i === points.length - 1 ? `<span>${esc(tr('live.chart.avg', { v: format(Math.round(moy * 10) / 10) }))}</span>` : ''}</span>` : ''}
      </span>
      <span class="live-col-l">${esc(p.l)}</span>
    </div>`).join('')}</div>`;
}

/* Une courbe lissée (Catmull-Rom → Bézier) sur une aire en dégradé, qui se dessine de gauche à
   droite ; un seuil en pointillé ; chaque point brille et porte sa valeur. */
function liveCourbeAireHtml(points, { max = 10, seuil = null, format = String } = {}) {
  /* Les points en pourcentage (pour les étiquettes HTML), le tracé dans un repère 1000×170 proche des
     proportions réelles : `non-scaling-stroke` casserait le dessin par `pathLength` dans Chromium. */
  const pts = points.map((p, i) => ({ ...p, x: points.length > 1 ? (i / (points.length - 1)) * 100 : 50, y: p.v == null ? null : 92 - (p.v / max) * 84 }));
  const X = (x) => (x * 10).toFixed(1);
  const Y = (y) => (y * 1.7).toFixed(1);
  const vus = pts.filter((p) => p.y != null);
  let d = `M ${X(vus[0].x)} ${Y(vus[0].y)}`;
  for (let i = 0; i < vus.length - 1; i += 1) {
    const a = vus[i - 1] || vus[i]; const b = vus[i]; const c = vus[i + 1]; const e = vus[i + 2] || c;
    d += ` C ${X(b.x + (c.x - a.x) / 6)} ${Y(b.y + (c.y - a.y) / 6)}, ${X(c.x - (e.x - b.x) / 6)} ${Y(c.y - (e.y - b.y) / 6)}, ${X(c.x)} ${Y(c.y)}`;
  }
  const aire = `${d} L ${X(vus[vus.length - 1].x)} 170 L ${X(vus[0].x)} 170 Z`;
  const ySeuil = seuil == null ? null : 92 - (seuil / max) * 84;
  return `<div class="live-courbe-aire">
    <svg viewBox="0 0 1000 170" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="liveDegradeAire" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" style="stop-color:var(--green);stop-opacity:.45"/><stop offset="1" style="stop-color:var(--green);stop-opacity:0"/>
      </linearGradient></defs>
      ${ySeuil == null ? '' : `<line class="live-seuil" x1="0" x2="1000" y1="${Y(ySeuil)}" y2="${Y(ySeuil)}"/>`}
      <path class="live-aire" d="${aire}"/>
      <path class="live-trait" d="${d}" pathLength="1"/>
    </svg>
    ${ySeuil == null ? '' : `<span class="live-seuil-l" style="top:${ySeuil}%">${esc(tr('live.chart.threshold', { v: format(seuil) }))}</span>`}
    ${vus.map((p, i) => `<span class="live-point-courbe" style="left:${p.x}%;top:${p.y}%;--i:${i}"${p.info ? liveInfoAttr(p.info) : ''}><b>${esc(format(p.v))}</b></span>`).join('')}
    <div class="live-axe">${pts.map((p) => `<span style="left:${p.x}%">${esc(p.l)}</span>`).join('')}</div>
  </div>`;
}

// Des anneaux qui se remplissent : un par dépôt, le pourcentage au centre.
function liveAnneauxHtml(items) {
  return `<div class="live-anneaux">${items.map((it, i) => `<div class="live-anneau ton-${it.ton}" style="--i:${i};--p:${it.v}"${liveInfoAttr(it.info)}>
      <svg viewBox="0 0 36 36" aria-hidden="true"><circle class="live-anneau-fond" cx="18" cy="18" r="15.9"/><circle class="live-anneau-arc" cx="18" cy="18" r="15.9" pathLength="100"/></svg>
      <span class="live-anneau-v">${liveChiffre(it.v, `${it.v} %`)}</span>
      <span class="live-anneau-nom">${esc(it.nom)}</span>
    </div>`).join('')}</div>`;
}

// Des barres couchées en dégradé : une par dépôt, le nom en clair.
function liveBarresHtml(lignes, { format = String, max = null } = {}) {
  const haut = max || Math.max(1, ...lignes.map((l) => l.v || 0));
  return `<div class="live-barres">${lignes.map((l, i) => `<div class="live-barre-l ton-${l.ton || 'accent'}" style="--i:${i}"${liveInfoAttr(l.info)}>
      <span class="live-barre-nom">${esc(l.nom)}</span>
      <span class="live-barre-piste"><span style="width:${Math.max(2, Math.round(((l.v || 0) / haut) * 100))}%"></span></span>
      <span class="live-barre-v">${esc(format(l.v))}</span>
    </div>`).join('')}</div>`;
}

// L'entonnoir des merge requests : trois étages qui se resserrent.
function liveEntonnoirHtml(f) {
  const etages = [['to_review', 'accent'], ['reviewed', 'purple'], ['done', 'ok']];
  const max = Math.max(1, f.to_review, f.reviewed, f.done);
  return `<div class="live-entonnoir">${etages.map(([cle, ton], i) => `<div class="live-etage ton-${ton}" style="--i:${i};--l:${Math.max(18, (f[cle] / max) * 100)}%"${liveInfoAttr({ t: tr(`live.funnel.${cle}`), l: [[tr('live.tip.mrs'), String(f[cle])]], n: tr(`live.tip.funnel-${cle}`) })}>
      <span class="live-etage-n">${liveChiffre(f[cle], String(f[cle]))}</span><span class="live-etage-l">${esc(tr(`live.funnel.${cle}`))}</span>
    </div>`).join('')}</div>`;
}

function liveSceneStat(scene, stats, v = {}) {
  if (scene === 'semaine') return { titre: tr('live.scene.week-grid'), html: liveSemaineHtml(v.semaine_heures) };
  if (scene === 'circuit') return { titre: tr('live.scene.circuit'), html: liveCircuitHtml(v.circuit) };
  const q = stats.qualite || {};
  const x = stats.flux || {};
  if (scene === 'reviews') {
    const pts = (x.weekly || []).map((w) => ({ l: liveSemaine(w.week), v: w.count, info: { t: tr('live.tip.week-of', { d: liveSemaine(w.week) }), l: [[tr('live.tip.reviews'), String(w.count)]] } }));
    return { titre: tr('live.scene.reviews'), html: liveColonnesHtml(pts) };
  }
  if (scene === 'notes') {
    const pts = (q.scoreTrend || []).map((w) => ({ l: liveSemaine(w.week), v: w.avg, info: { t: tr('live.tip.week-of', { d: liveSemaine(w.week) }), l: [[tr('live.tip.avg'), liveNote(w.avg)], [tr('live.tip.reviews-scored'), String(w.count || 0)]], n: tr('live.tip.threshold') } }));
    return { titre: tr('live.scene.notes'), html: liveCourbeAireHtml(pts, { max: 10, seuil: 7, format: liveNote }) };
  }
  if (scene === 'entonnoir') return { titre: tr('live.scene.funnel'), html: liveEntonnoirHtml(q.funnel || x.funnel) };
  if (scene === 'vert') {
    const items = (q.verifsParDepot || []).slice(0, 6).map((d) => ({
      nom: liveNomCourt(d.project), v: d.taux,
      info: { t: d.project, l: [[tr('live.tip.green-ratio'), `${d.verts} / ${d.total}`], [tr('live.tip.rate'), `${d.taux} %`]], n: tr('live.tip.green') },
      ton: d.taux >= 80 ? 'ok' : (d.taux >= 50 ? 'warn' : 'err'),
    }));
    return { titre: tr('live.scene.green'), html: liveAnneauxHtml(items) };
  }
  if (scene === 'repartition') {
    const tons = ['err', 'err', 'warn', 'accent', 'ok'];
    const pts = q.notes.buckets.map((b, i) => ({ l: b.label, v: b.count, ton: tons[i] || 'ok', info: { t: tr('live.tip.bucket', { b: b.label }), l: [[tr('live.tip.reviews'), String(b.count)]] } }));
    return { titre: tr('live.scene.distribution'), html: liveColonnesHtml(pts, { moyenne: false }) };
  }
  if (scene === 'cycle') {
    const lignes = (x.cycle.projets || []).filter((p) => p.total_h != null).slice(0, 6)
      .map((p) => ({ nom: liveNomCourt(p.project), v: p.total_h, info: { t: p.project, l: [[tr('live.tip.median'), liveHeures(p.total_h)], [tr('live.tip.mrs'), String(p.n)]], n: tr('live.tip.cycle') } }));
    return { titre: tr('live.scene.cycle'), html: liveBarresHtml(lignes, { format: liveHeures }) };
  }
  const lignes = (x.projects || []).filter((p) => p.avg != null).slice(-6).reverse()
    .map((p) => ({ nom: liveNomCourt(p.project), v: p.avg, ton: p.avg >= 7 ? 'ok' : 'warn',
      info: { t: p.project, l: [[tr('live.tip.avg'), liveNote(p.avg)], ...(p.worst != null ? [[tr('live.tip.worst'), liveNote(p.worst)]] : []), [tr('live.tip.reviewed'), String(p.reviewed)], [tr('live.tip.pending'), String(p.pending || 0)]] } }));
  return { titre: tr('live.scene.projects'), html: liveBarresHtml(lignes, { format: liveNote, max: 10 }) };
}
