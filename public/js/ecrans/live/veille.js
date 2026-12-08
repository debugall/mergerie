'use strict';
/* Live, face « veille » : replay de la dernière journée, carte des dépôts, à l'affiche, ce qui arrive, derniers merges. */
/* QUAND RIEN NE TOURNE, L'ÉCRAN CHANGE DE SUJET — il n'invente rien. Le passé (replay), l'état
   des dépôts (carte), l'avenir (comptes à rebours) : tout vient de la base, et tout bouge à la
   seconde sans relire le serveur. */
const LIVE_REPLAY_S = 60;    // une journée rejouée en une minute, une fois par tour de scènes (scenes.js)
const LIVE_FICHE_S = 10;     // une page de quatre tuiles « à l'affiche » toutes les dix secondes
const LIVE_TUILES = 4;
const liveVeilleEtat = { fiches: [], fiche: 0 };   // `fiche` = la page affichée

function liveRendreVeille() {
  const v = liveEtat.veille;
  if (!v) return;
  $('#liveCarte').innerHTML = liveCarteHtml(v.depots);
  liveVeilleEtat.fiches = liveFiches(v, liveEtat.stats || {});
  liveVeilleEtat.fiche %= liveNbPages();
  liveRendreFiche();
  liveRendreAVenir();
  $('#liveRuban').innerHTML = liveRubanHtml(v.merges);
  // Le bandeau du haut : le replay et les graphiques des Statistiques, à tour de rôle.
  liveScenesPreparer();
}

/* ---------- La carte des dépôts ----------
   Des alvéoles fixes : le dépôt le plus actif au centre, six autour, quatre dans les coins pour
   les plus calmes — onze au plus, les autres sont comptés. Des places fixes plutôt qu'un calcul
   de forces : les étiquettes ne se chevauchent jamais, et un dépôt ne saute pas d'un bout à
   l'autre de la carte quand son activité change d'un cran. La taille d'un nœud suit l'activité
   de la semaine, sa couleur le dernier verdict de vérification, un halo pulse sur ceux qui ont
   bougé dans les dernières vingt-quatre heures. Le nom s'affiche en clair. */
const LIVE_ALVEOLES = [
  { x: 50, y: 46 },
  { x: 50, y: 13, lien: 0 }, { x: 80, y: 30, lien: 0 }, { x: 80, y: 64, lien: 0 },
  { x: 50, y: 82, lien: 0 }, { x: 20, y: 64, lien: 0 }, { x: 20, y: 30, lien: 0 },
  { x: 86, y: 8, lien: 2 }, { x: 86, y: 92, lien: 3 }, { x: 14, y: 92, lien: 5 }, { x: 14, y: 8, lien: 6 },
];
function liveStatDepot(d) {
  if (d.mrs_ouvertes) return tr('live.map.open', { n: d.mrs_ouvertes });
  if (d.merges) return tr('live.map.merged', { n: d.merges });
  if (d.reviews) return tr('live.map.reviews', { n: d.reviews });
  if (d.sessions) return tr('live.map.sessions', { n: d.sessions });
  return tr('live.map.calm');
}
// Le nom du dépôt sans son groupe : c'est lui qu'on reconnaît de loin ; le chemin complet est au survol.
const liveNomCourt = (projet) => String(projet).split('/').pop();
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
        [tr('live.tip.verif'), tr(d.sante === 'ok' ? 'live.tip.verif-ok' : (d.sante === 'ko' ? 'live.tip.verif-ko' : 'live.tip.verif-none'))],
        [tr('live.tip.day24'), tr(d.actif ? 'live.tip.day24-yes' : 'live.tip.day24-no')],
      ],
      n: tr('live.tip.map'),
    };
    return `<div class="live-noeud" data-projet="${esc(d.project)}" style="left:${p.x}%;top:${p.y}%;--c:${couleur}"${liveInfoAttr(info)}>
      <div class="live-flotte" style="animation-delay:${(-i * 1.3).toFixed(1)}s">
        <span class="live-bulle" style="width:${taille}px;height:${taille}px">${d.actif ? '<span class="live-halo"></span>' : ''}</span>
        <span class="live-etiquette"><b>${esc(liveNomCourt(d.project))}</b><span>${esc(liveStatDepot(d))}</span></span>
      </div>
    </div>`;
  }).join('');
  const reste = tous.length - depots.length;
  return `<div class="live-carte" role="img" aria-label="${esc(tous.map((d) => `${d.project} : ${liveStatDepot(d)}`).join(' ; '))}">
    <svg class="live-liens" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${liens}</svg>${noeuds}
    ${reste > 0 ? `<span class="live-carte-reste">${esc(tr('live.map.more', { n: reste }))}</span>` : ''}
  </div>`;
}

/* ---------- Le replay ----------
   La dernière journée active, de 8 h à 20 h au moins, rejouée en une minute : une tête de lecture
   traverse la frise, chaque événement s'allume à son passage et la légende le raconte. */
function liveHeureDe(iso) { const d = new Date(iso); return d.getHours() + d.getMinutes() / 60; }
function liveRendreReplay(r, pointsScenes = '') {
  const box = $('#liveReplay');
  const titre = $('#liveReplayTitre');
  if (!r || !r.evenements.length) {
    titre.textContent = tr('live.zone.replay');
    box.innerHTML = `<p class="live-vide">${esc(tr('live.replay.empty'))}</p>${pointsScenes}`;
    return;
  }
  titre.textContent = r.jours === 1 ? tr('live.zone.replay')
    : tr('live.zone.replay-day', { jour: new Date(r.jour).toLocaleDateString(I18Nrt.currentLocale(), { weekday: 'long', day: 'numeric', month: 'long' }) });
  const heures = r.evenements.map((e) => liveHeureDe(e.at));
  const debut = Math.min(8, Math.floor(Math.min(...heures)));
  const fin = Math.max(20, Math.ceil(Math.max(...heures) + 0.01));
  const ou = (h) => ((h - debut) / (fin - debut)) * 100;
  const graduations = [];
  for (let h = debut; h <= fin; h += 2) graduations.push(`<span class="live-grad${h === fin ? ' is-fin' : ''}" style="left:${ou(h)}%">${h} h</span>`);
  const points = r.evenements.map((e, i) => {
    const v = liveEvenement(e);
    return `<span class="live-point-ev ton-${v.ton}" data-i="${i}" data-pos="${ou(heures[i]).toFixed(2)}" style="left:${ou(heures[i]).toFixed(2)}%"${liveInfoAttr({ t: v.texte, l: [[tr('live.tip.time'), fmtHour(e.at)], ...(e.project ? [[tr('live.tip.repo'), e.project]] : [])] })}></span>`;
  }).join('');
  const compte = (types) => r.evenements.filter((e) => types.includes(e.type)).length;
  const resume = [
    [compte(['mr_merged']), 'live.replay.merges'], [compte(['review']), 'live.replay.reviews'],
    [compte(['verification']), 'live.replay.verifs'], [compte(['job']), 'live.replay.sessions'], [compte(['mr_opened']), 'live.replay.opened'],
  ].filter(([n]) => n).map(([n, k]) => `<span class="live-puce">${esc(tr(k, { n }))}</span>`).join('');
  box.innerHTML = `<div class="live-replay">
    <div class="live-frise">${graduations.join('')}${points}<span class="live-tete-lecture" id="liveReplayTete"></span></div>
    <div class="live-replay-bas"><p class="live-legende" id="liveReplayLegende" aria-live="off"></p><div class="live-puces">${resume}</div></div>
  </div>${pointsScenes}`;
  liveReplaySeconde(liveEtat.tic);
}
function liveReplaySeconde(tic) {
  const r = liveEtat.veille && liveEtat.veille.replay;
  const tete = $('#liveReplayTete');
  if (!r || !r.evenements.length || !tete) return;
  const pos = liveReplayPosition(tic);
  tete.style.left = `${pos}%`;
  let dernier = -1;
  $$('#liveReplay .live-point-ev').forEach((p) => {
    const passe = Number(p.dataset.pos) <= pos;
    p.classList.toggle('is-passe', passe);
    if (passe) dernier = Math.max(dernier, Number(p.dataset.i));
  });
  const legende = $('#liveReplayLegende');
  if (dernier < 0) { legende.textContent = tr('live.replay.start'); return; }
  const e = r.evenements[dernier];
  const texte = `${fmtHour(e.at)} — ${liveEvenement(e).texte}${e.project ? ` · ${e.project}` : ''}`;
  if (legende.textContent !== texte) {
    legende.textContent = texte;
    legende.classList.remove('is-new'); void legende.offsetWidth; legende.classList.add('is-new');
  }
}

/* ---------- À l'affiche ----------
   Une mosaïque de quatre tuiles, qui change de page toutes les dix secondes. Chaque tuile porte un
   chiffre qui défile jusqu'à sa valeur et, quand Mergerie le sait, de quoi le lire d'un coup
   d'œil : la tendance face à la semaine d'avant, la courbe des sept derniers jours, un anneau
   pour une note, des pastilles pour des tickets. Les tuiles viennent de Mergerie (la semaine,
   la meilleure note, la merge request à reprendre, les tickets — sans appel Jira) et de l'onglet
   Statistiques, qui ne sert qu'à VARIER. Une tuile sans donnée est omise. Ni coût ni nom de
   personne : l'écran se voit de loin. */
function liveTendance(n, precedent) {
  if (!n && !precedent) return null;
  return { delta: n - precedent };
}
function liveFiches(v, stats) {
  const f = [];
  for (const a of v.affiche || []) {
    if (a.cle === 'semaine') {
      const d = a.detail || {};
      for (const [cle, ton] of [['merges', 'ok'], ['reviews', 'accent'], ['sessions', 'purple']]) {
        const c = d[cle] || { n: a[cle], precedent: 0, jours: null };
        const jours = (c.jours || []).map((n, k) => [k === 6 ? tr('live.tip.last24') : tr('live.tip.days-ago', { n: 6 - k }), String(n)]).reverse();
        f.push({ titre: tr(`live.card.week-${cle}`), compte: c.n, grand: String(c.n), sous: tr('live.card.week-days'), tendance: liveTendance(c.n, c.precedent), spark: c.jours, ton,
          info: { t: tr(`live.card.week-${cle}`), l: [...jours, [tr('live.tip.prev-week'), String(c.precedent)]], n: tr(`live.tip.week-${cle}`) } });
      }
    }
    if (a.cle === 'meilleure') f.push({ titre: tr('live.card.best'), grand: liveNote(a.note), anneau: a.note, sous: `${a.mr} — ${a.titre}`, detail: a.project, ton: 'ok',
      info: { t: `${a.mr} — ${a.titre}`, l: [[tr('live.tip.repo'), a.project], [tr('live.tip.score'), liveNote(a.note)]], n: tr('live.tip.best') } });
    if (a.cle === 'a_reprendre') f.push({ titre: tr('live.card.weak'), grand: a.mr, anneau: a.note, sous: `« ${a.titre} »`, detail: [a.project, a.depuis ? tr('live.card.weak-age', { depuis: depuis(a.depuis) }) : ''].filter(Boolean).join(' · '), ton: 'warn',
      info: { t: `${a.mr} — ${a.titre}`, l: [[tr('live.tip.repo'), a.project], [tr('live.tip.score'), liveNote(a.note)], ...(a.depuis ? [[tr('live.tip.opened'), fmtDateHour(a.depuis)]] : [])], n: tr('live.tip.weak') } });
    if (a.cle === 'reconcilier') f.push({ titre: tr('live.card.reconcile'), grand: a.tickets[0].key, sous: tr('live.card.reconcile-sub', { mr: a.tickets[0].mr, project: a.tickets[0].project }), pastilles: a.tickets.slice(1).map((x) => x.key), ton: 'warn',
      info: { t: tr('live.card.reconcile'), l: a.tickets.map((x) => [x.key, `${x.mr} · ${x.project}`]), n: tr('live.tip.reconcile') } });
    if (a.cle === 'livres') f.push({ titre: tr('live.card.delivered'), compte: a.n, grand: tr('live.card.delivered-big', { n: a.n }), pastilles: a.keys, ton: 'ok', info: { t: tr('live.card.delivered'), l: [[tr('live.tip.tickets'), a.keys.join(', ')]], n: tr('live.tip.delivered') } });
    if (a.cle === 'ticket_actif') f.push({ titre: tr('live.card.ticket'), grand: a.key, sous: tr('live.card.ticket-sub', { n: a.n }), ton: 'accent', info: { t: a.key, l: [[tr('live.tip.sessions'), String(a.n)]], n: tr('live.tip.ticket') } });
  }
  const q = stats.qualite || {};
  const x = stats.flux || {};
  const rec = (q.recurrents || [])[0];
  if (rec) f.push({ titre: tr('live.card.recurring'), compte: rec.count, grand: `${rec.count}×`, sous: `« ${rec.title} »`, detail: rec.project, ton: 'err', info: { t: rec.title, l: [[tr('live.tip.repo'), rec.project], [tr('live.tip.mrs'), String(rec.count)]], n: tr('live.tip.recurring') } });
  const cross = (q.recurrentsCross || [])[0];
  if (cross) f.push({ titre: tr('live.card.recurring-cross'), grand: tr('live.card.repos', { n: (cross.projects || []).length }), sous: `« ${cross.title} »`, pastilles: (cross.projects || []).map(liveNomCourt), ton: 'err', info: { t: cross.title, l: [[tr('live.tip.mrs'), String(cross.count)], [tr('live.tip.repos'), (cross.projects || []).join(', ')]], n: tr('live.tip.recurring-cross') } });
  const notes = (q.scoreTrend || []).map((w) => w.avg).filter((n) => n != null).slice(-6);
  if (notes.length >= 2) {
    const monte = notes[notes.length - 1] >= notes[0];
    f.push({ titre: tr('live.card.trend'), grand: liveNote(notes[notes.length - 1]), sous: tr(monte ? 'live.card.trend-up' : 'live.card.trend-down'), spark: notes, ton: monte ? 'ok' : 'warn', info: { t: tr('live.card.trend'), l: [[tr('live.tip.last-weeks'), notes.map(liveNote).join(' → ')]], n: tr('live.tip.trend') } });
  }
  if (x.cycle && x.cycle.total_h != null) f.push({ titre: tr('live.card.cycle'), grand: liveHeures(x.cycle.total_h), sous: tr('live.card.cycle-sub'), detail: tr('live.card.cycle-n', { n: x.cycle.n }), ton: 'accent', info: { t: tr('live.card.cycle'), l: [[tr('live.tip.median'), liveHeures(x.cycle.total_h)], [tr('live.tip.mrs'), String(x.cycle.n)]], n: tr('live.tip.cycle') } });
  if (x.commentsPosted) f.push({ titre: tr('live.card.comments'), compte: x.commentsPosted, grand: String(x.commentsPosted), sous: tr('live.card.comments-sub'), ton: 'accent', info: { t: tr('live.card.comments'), n: tr('live.tip.comments') } });
  if (x.tasks && x.tasks.total) f.push({ titre: tr('live.card.sessions'), compte: x.tasks.total, grand: String(x.tasks.total), sous: tr('live.card.sessions-sub', { mr: x.tasks.mrCreated, merged: x.tasks.mrMerged }), ton: 'purple',
    info: { t: tr('live.card.sessions'), l: [[tr('live.tip.sessions'), String(x.tasks.total)], [tr('live.tip.mr-created'), String(x.tasks.mrCreated)], [tr('live.tip.mr-merged'), String(x.tasks.mrMerged)]], n: tr('live.tip.sessions-stats') } });
  return f;
}
const liveNbPages = () => Math.max(1, Math.ceil(liveVeilleEtat.fiches.length / LIVE_TUILES));

// La courbe des derniers jours, en aire : `non-scaling-stroke` garde un trait net une fois étirée.
// `zero` : l'axe part de zéro (des comptes) ; sinon il serre les valeurs (des notes, qui bougent peu).
function liveSparkHtml(valeurs, { zero = true } = {}) {
  if (!valeurs || valeurs.length < 2) return '';
  const max = Math.max(...valeurs); const min = zero ? Math.min(0, ...valeurs) : Math.min(...valeurs);
  const y = (v) => (max === min ? 20 : 28 - ((v - min) / (max - min)) * 24).toFixed(1);
  const pts = valeurs.map((v, i) => `${((i / (valeurs.length - 1)) * 100).toFixed(1)},${y(v)}`);
  return `<svg class="live-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
    <polygon points="0,30 ${pts.join(' ')} 100,30"/><polyline points="${pts.join(' ')}"/></svg>`;
}
function liveTendanceHtml(t) {
  if (!t) return '';
  const sens = t.delta > 0 ? 'up' : (t.delta < 0 ? 'down' : 'same');
  return `<span class="live-tendance is-${sens}">${esc(tr(`live.card.trend-${sens}-n`, { n: Math.abs(t.delta) }))}</span>`;
}
function liveTuileHtml(f, i) {
  const grand = f.compte != null ? liveChiffre(f.compte, f.grand) : esc(f.grand);
  const anneau = f.anneau != null ? `<svg class="live-tuile-anneau" viewBox="0 0 36 36" aria-hidden="true"><circle class="live-anneau-fond" cx="18" cy="18" r="15.9"/><circle class="live-anneau-arc" cx="18" cy="18" r="15.9" pathLength="100" style="--p:${Math.round(f.anneau * 10)}"/></svg>` : '';
  return `<article class="live-tuile ton-${f.ton}" style="--i:${i}"${f.info ? liveInfoAttr(f.info) : ''}>
      <p class="live-tuile-titre">${esc(f.titre)}</p>
      <div class="live-tuile-tete"><p class="live-tuile-grand${f.compte == null && !/^[\d,.]+(\/10)?$/.test(f.grand) ? ' is-texte' : ''}" title="${esc(f.grand)}">${grand}</p>${anneau}${liveTendanceHtml(f.tendance)}</div>
      ${f.sous ? `<p class="live-tuile-sous">${esc(f.sous)}</p>` : ''}
      ${f.pastilles && f.pastilles.length ? `<p class="live-tuile-pastilles">${f.pastilles.slice(0, 5).map((k) => `<span>${esc(k)}</span>`).join('')}</p>` : ''}
      ${f.detail ? `<p class="live-tuile-detail">${esc(f.detail)}</p>` : ''}
      ${liveSparkHtml(f.spark)}
    </article>`;
}
function liveRendreFiche() {
  const box = $('#liveAffiche');
  const fiches = liveVeilleEtat.fiches;
  if (!fiches.length) { box.innerHTML = `<p class="live-vide">${esc(tr('live.card.empty'))}</p>`; return; }
  const page = liveVeilleEtat.fiche;
  const tuiles = fiches.slice(page * LIVE_TUILES, (page + 1) * LIVE_TUILES);
  const pages = liveNbPages();
  const points = pages > 1 ? `<div class="live-pts" aria-hidden="true">${Array.from({ length: pages }, (_, i) => `<span class="live-pt${i === page ? ' is-ici' : ''}"></span>`).join('')}</div>` : '';
  box.innerHTML = `<div class="live-mosaique" data-page="${page}">${tuiles.map(liveTuileHtml).join('')}</div>${points}`;
  liveCompter(box);
}

/* ---------- Ce qui arrive ----------
   Trois étages : le prochain rendez-vous en vedette (un compte à rebours à la seconde et une barre
   qui se remplit à l'approche), la frise des sept prochains jours (le replay, mais vers
   l'avenir), puis les suivants. Les sources : sessions programmées et récurrentes, pipelines
   sur horaire, todos à échéance, prochaine relève des forges. */
const LIVE_ICO_A_VENIR = { recurrence: 'i-repeat', programmation: 'i-clock', relance: 'i-clock', decouverte: 'i-refresh', pipeline: 'i-zap', todo: 'i-check' };
const LIVE_HORIZON_MS = 7 * 86400000;
function liveItemsAVenir() {
  const v = liveEtat.veille;
  const items = [...(v.a_venir || [])];
  const releve = liveProchaineReleve();
  if (releve) items.push({ type: 'decouverte', at: new Date(releve).toISOString(), titre: tr('live.next.discovery-title') });
  return items.filter((it) => Date.parse(it.at) > Date.now() - 60000).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
const liveTitreRdv = (it) => it.titre || tr(`live.next.todo-${it.priorite || 'normal'}`);
// Moins d'un jour : un vrai compte à rebours, à la seconde ; au-delà, « dans 6 jours ».
function liveRebours(at) {
  const s = Math.round((at - Date.now()) / 1000);
  if (s <= 0) return tr('live.now');
  if (s >= 86400) return liveCompte(at);
  const deux = (n) => String(n).padStart(2, '0');
  return `${deux(Math.floor(s / 3600))}:${deux(Math.floor(s / 60) % 60)}:${deux(s % 60)}`;
}
function liveApproche(at) {
  const reste = at - Date.now();
  const horizon = reste < 86400000 ? 86400000 : LIVE_HORIZON_MS;
  return Math.max(0, Math.min(100, (1 - reste / horizon) * 100));
}
function liveFriseHtml(items) {
  const now = Date.now();
  const ou = (ms) => ((ms - now) / LIVE_HORIZON_MS) * 100;
  const jours = [];
  const m = new Date(now); m.setHours(24, 0, 0, 0);
  for (let k = 0; k < 7; k += 1) {
    const t = m.getTime() + k * 86400000;
    if (ou(t) < 5) continue;   // collé à « maintenant » : l'étiquette déborderait à gauche
    jours.push(`<span class="live-frise-jour" style="left:${ou(t).toFixed(2)}%">${esc(new Date(t).toLocaleDateString(I18Nrt.currentLocale(), { weekday: 'short' }))}</span>`);
  }
  // Deux rendez-vous proches s'empilent au lieu de se cacher l'un l'autre.
  let precedent = -100; let etage = 0;
  const points = items.filter((it) => Date.parse(it.at) - now < LIVE_HORIZON_MS).map((it, i) => {
    const x = Math.max(0, ou(Date.parse(it.at)));
    etage = x - precedent < 2.5 ? etage + 1 : 0;
    precedent = x;
    return { it, i, x, etage };
  }).map(({ it, i, x, etage: e }) => `<span class="live-frise-rdv type-${it.type}${i === 0 ? ' is-prochain' : ''}" style="left:${x.toFixed(2)}%;--i:${i};--e:${Math.min(e, 2)}"${liveInfoAttr(liveInfoRdv(it))}></span>`).join('');
  return `<div class="live-frise-avenir" aria-hidden="true"><span class="live-frise-maintenant"></span>${jours.join('')}${points}</div>`;
}
function liveInfoRdv(it) {
  return { t: liveTitreRdv(it), l: [[tr('live.tip.type'), tr(`live.next.${it.type}`)], ...(it.projets && it.projets.length ? [[tr('live.tip.repos'), it.projets.join(', ')]] : [])], at: it.at };
}
function liveRdvHtml(it) {
  return `<li class="live-rdv type-${it.type}"${liveInfoAttr(liveInfoRdv(it))}>
      <svg class="ico"><use href="#${LIVE_ICO_A_VENIR[it.type] || 'i-clock'}"/></svg>
      <span class="live-rdv-texte"><span class="live-rdv-type">${esc(tr(`live.next.${it.type}`))}</span><b>${esc(liveTitreRdv(it))}</b>${it.projets && it.projets.length ? `<span class="live-rdv-projets">${esc(it.projets.join(', '))}</span>` : ''}</span>
      <span class="live-compte" data-at="${esc(it.at)}">${esc(liveCompte(Date.parse(it.at)))}</span>
    </li>`;
}
function liveRendreAVenir() {
  const items = liveItemsAVenir();
  const box = $('#liveAVenir');
  if (!items.length) {
    box.innerHTML = `${liveFriseHtml([])}<p class="live-vide">${esc(tr('live.next.empty'))}</p>`;
    return;
  }
  const [premier, ...suite] = items;
  const at = Date.parse(premier.at);
  box.innerHTML = `<div class="live-vedette type-${premier.type}"${liveInfoAttr(liveInfoRdv(premier))}>
      <p class="live-vedette-type"><svg class="ico"><use href="#${LIVE_ICO_A_VENIR[premier.type] || 'i-clock'}"/></svg>${esc(tr(`live.next.${premier.type}`))}</p>
      <p class="live-vedette-titre">${esc(liveTitreRdv(premier))}</p>
      <p class="live-vedette-rebours" id="liveRebours" data-at="${esc(premier.at)}">${esc(liveRebours(at))}</p>
      <span class="live-vedette-barre"><span id="liveApproche" style="width:${liveApproche(at).toFixed(1)}%"></span></span>
    </div>
    ${liveFriseHtml(items)}
    ${suite.length ? `<ol class="live-a-venir">${suite.slice(0, 4).map(liveRdvHtml).join('')}</ol>` : ''}`;
}
function liveAVenirSeconde() {
  $$('#liveAVenir .live-compte').forEach((c) => { c.textContent = liveCompte(Date.parse(c.dataset.at)); });
  const r = $('#liveRebours');
  if (!r) return;
  const at = Date.parse(r.dataset.at);
  // Le rendez-vous est passé : le suivant prend la vedette.
  if (at < Date.now() - 60000) { liveRendreAVenir(); return; }
  r.textContent = liveRebours(at);
  const b = $('#liveApproche');
  if (b) b.style.width = `${liveApproche(at).toFixed(1)}%`;
}

/* ---------- Le ruban des derniers merges ----------
   Le contenu est écrit deux fois : la seconde copie prend la place de la première quand elle sort,
   et le défilement boucle sans saut. */
function liveRubanHtml(merges) {
  if (!merges || !merges.length) return '';
  const items = merges.map((m) => `<span class="live-ruban-item"${liveInfoAttr({ t: m.titre, l: [...(m.mr ? [[tr('live.tip.mr'), m.mr]] : []), [tr('live.tip.repo'), m.project], [tr('live.tip.merged-at'), fmtDateHour(m.at)]] })}><svg class="ico"><use href="#i-merge"/></svg><b>${esc(m.mr || '')}</b> ${esc(m.project)} — ${esc(m.titre)} <span class="live-ruban-quand">${esc(depuis(m.at))}</span></span>`).join('');
  return `<span class="live-ruban-label">${esc(tr('live.ribbon'))}</span><div class="live-ruban-piste"><div class="live-ruban-defile">${items}<span aria-hidden="true" class="live-ruban-copie">${items}</span></div></div>`;
}

function liveVeilleSeconde(tic) {
  if (!liveEtat.veille) return;
  liveInfoSeconde();
  // On lit une bulle : l'écran retient son souffle — la scène garde sa place, la page ses tuiles.
  const survol = liveSurvol();
  if (survol) liveScenes.debut += 1;
  liveScenesSeconde(tic);
  liveAVenirSeconde();
  if (!survol && tic % LIVE_FICHE_S === 0 && liveNbPages() > 1) {
    liveVeilleEtat.fiche = (liveVeilleEtat.fiche + 1) % liveNbPages();
    liveRendreFiche();
  }
}
