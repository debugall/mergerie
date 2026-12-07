'use strict';
/* Live, face « veille » : replay de la dernière journée, carte des dépôts, à l'affiche, ce qui arrive, derniers merges. */
/* QUAND RIEN NE TOURNE, L'ÉCRAN CHANGE DE SUJET — il n'invente rien. Le passé (replay), l'état
   des dépôts (carte), l'avenir (comptes à rebours) : tout vient de la base, et tout bouge à la
   seconde sans relire le serveur. */
const LIVE_REPLAY_S = 60;    // une journée rejouée en une minute, une fois par tour de scènes (scenes.js)
const LIVE_FICHE_S = 7;      // une fiche « à l'affiche » toutes les sept secondes
const liveVeilleEtat = { fiches: [], fiche: 0 };

function liveRendreVeille() {
  const v = liveEtat.veille;
  if (!v) return;
  $('#liveCarte').innerHTML = liveCarteHtml(v.depots);
  liveVeilleEtat.fiches = liveFiches(v, liveEtat.stats || {});
  liveVeilleEtat.fiche %= Math.max(1, liveVeilleEtat.fiches.length);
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
    const sante = d.sante ? tr(d.sante === 'ok' ? 'live.map.health-ok' : 'live.map.health-ko') : '';
    return `<div class="live-noeud" data-projet="${esc(d.project)}" style="left:${p.x}%;top:${p.y}%;--c:${couleur}" title="${esc([d.project, liveStatDepot(d), sante].filter(Boolean).join(' · '))}">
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
    return `<span class="live-point-ev ton-${v.ton}" data-i="${i}" data-pos="${ou(heures[i]).toFixed(2)}" style="left:${ou(heures[i]).toFixed(2)}%" title="${esc(`${fmtHour(e.at)} — ${v.texte}`)}"></span>`;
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
   Des fiches tirées de Mergerie (la semaine, la meilleure note, la merge request à reprendre, les
   tickets — sans appel Jira) et de l'onglet Statistiques, qui ne sert qu'à VARIER. Une fiche sans
   donnée est omise. Ni coût ni nom de personne : l'écran se voit de loin. */
function liveFiches(v, stats) {
  const f = [];
  for (const a of v.affiche || []) {
    if (a.cle === 'semaine') f.push({ titre: tr('live.card.week'), grand: tr('live.card.week-big', { n: a.merges }), sous: tr('live.card.week-sub', { reviews: a.reviews, sessions: a.sessions }), ton: 'accent' });
    if (a.cle === 'meilleure') f.push({ titre: tr('live.card.best'), grand: liveNote(a.note), sous: `${a.mr} — ${a.titre}`, detail: a.project, ton: 'ok' });
    if (a.cle === 'a_reprendre') f.push({ titre: tr('live.card.weak'), grand: a.mr, sous: `« ${a.titre} » — ${liveNote(a.note)}`, detail: a.project, ton: 'warn' });
    if (a.cle === 'reconcilier') f.push({ titre: tr('live.card.reconcile'), grand: a.tickets[0].key, sous: tr('live.card.reconcile-sub', { mr: a.tickets[0].mr, project: a.tickets[0].project }), detail: a.tickets.slice(1).map((x) => x.key).join(' · '), ton: 'warn' });
    if (a.cle === 'livres') f.push({ titre: tr('live.card.delivered'), grand: tr('live.card.delivered-big', { n: a.n }), sous: a.keys.join(' · '), ton: 'ok' });
    if (a.cle === 'ticket_actif') f.push({ titre: tr('live.card.ticket'), grand: a.key, sous: tr('live.card.ticket-sub', { n: a.n }), ton: 'accent' });
  }
  const q = stats.qualite || {};
  const x = stats.flux || {};
  const rec = (q.recurrents || [])[0];
  if (rec) f.push({ titre: tr('live.card.recurring'), grand: `${rec.count}×`, sous: `« ${rec.title} »`, detail: rec.project, ton: 'err' });
  const cross = (q.recurrentsCross || [])[0];
  if (cross) f.push({ titre: tr('live.card.recurring-cross'), grand: tr('live.card.repos', { n: (cross.projects || []).length }), sous: `« ${cross.title} »`, detail: (cross.projects || []).join(' · '), ton: 'err' });
  const notes = (q.scoreTrend || []).map((w) => w.avg).filter((n) => n != null).slice(-4);
  if (notes.length >= 2) {
    const monte = notes[notes.length - 1] >= notes[0];
    f.push({ titre: tr('live.card.trend'), grand: liveNote(notes[notes.length - 1]), sous: tr(monte ? 'live.card.trend-up' : 'live.card.trend-down'), detail: notes.map(liveNote).join(' → '), courbe: notes, ton: monte ? 'ok' : 'warn' });
  }
  if (x.cycle && x.cycle.total_h != null) f.push({ titre: tr('live.card.cycle'), grand: liveHeures(x.cycle.total_h), sous: tr('live.card.cycle-sub'), detail: tr('live.card.cycle-n', { n: x.cycle.n }), ton: 'accent' });
  if (x.commentsPosted) f.push({ titre: tr('live.card.comments'), grand: String(x.commentsPosted), sous: tr('live.card.comments-sub'), ton: 'accent' });
  if (x.tasks && x.tasks.total) f.push({ titre: tr('live.card.sessions'), grand: String(x.tasks.total), sous: tr('live.card.sessions-sub', { mr: x.tasks.mrCreated, merged: x.tasks.mrMerged }), ton: 'accent' });
  return f;
}
function liveCourbeHtml(valeurs) {
  const min = Math.min(...valeurs); const max = Math.max(...valeurs);
  const pts = valeurs.map((v, i) => `${(i / (valeurs.length - 1)) * 100},${max === min ? 50 : 90 - ((v - min) / (max - min)) * 80}`).join(' ');
  return `<svg class="live-courbe" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}"/></svg>`;
}
function liveRendreFiche() {
  const box = $('#liveAffiche');
  const fiches = liveVeilleEtat.fiches;
  if (!fiches.length) { box.innerHTML = `<p class="live-vide">${esc(tr('live.card.empty'))}</p>`; return; }
  const f = fiches[liveVeilleEtat.fiche];
  const points = fiches.map((_, i) => `<span class="live-pt${i === liveVeilleEtat.fiche ? ' is-ici' : ''}"></span>`).join('');
  box.innerHTML = `<article class="live-fiche ton-${f.ton} is-new">
      <p class="live-fiche-titre">${esc(f.titre)}</p>
      <p class="live-fiche-grand">${esc(f.grand)}</p>
      <p class="live-fiche-sous">${esc(f.sous || '')}</p>
      ${f.courbe ? liveCourbeHtml(f.courbe) : ''}
      ${f.detail ? `<p class="live-fiche-detail">${esc(f.detail)}</p>` : ''}
    </article><div class="live-pts" aria-hidden="true">${points}</div>`;
}

/* ---------- Ce qui arrive ---------- */
const LIVE_ICO_A_VENIR = { recurrence: 'i-repeat', programmation: 'i-clock', relance: 'i-clock', decouverte: 'i-refresh' };
function liveRendreAVenir() {
  const v = liveEtat.veille;
  const items = [...(v.a_venir || [])];
  const releve = liveProchaineReleve();
  if (releve) items.push({ type: 'decouverte', at: new Date(releve).toISOString(), titre: tr('live.next.discovery-title') });
  items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  $('#liveAVenir').innerHTML = items.length ? `<ol class="live-a-venir">${items.map((it) => `<li class="live-rdv">
      <svg class="ico"><use href="#${LIVE_ICO_A_VENIR[it.type] || 'i-clock'}"/></svg>
      <span class="live-rdv-texte"><span class="live-rdv-type">${esc(tr(`live.next.${it.type}`))}</span><b>${esc(it.titre)}</b>${it.projets && it.projets.length ? `<span class="live-rdv-projets">${esc(it.projets.join(', '))}</span>` : ''}</span>
      <span class="live-compte" data-at="${esc(it.at)}">${esc(liveCompte(Date.parse(it.at)))}</span>
    </li>`).join('')}</ol>` : `<p class="live-vide">${esc(tr('live.next.empty'))}</p>`;
}

/* ---------- Le ruban des derniers merges ----------
   Le contenu est écrit deux fois : la seconde copie prend la place de la première quand elle sort,
   et le défilement boucle sans saut. */
function liveRubanHtml(merges) {
  if (!merges || !merges.length) return '';
  const items = merges.map((m) => `<span class="live-ruban-item"><svg class="ico"><use href="#i-merge"/></svg><b>${esc(m.mr || '')}</b> ${esc(m.project)} — ${esc(m.titre)} <span class="live-ruban-quand">${esc(depuis(m.at))}</span></span>`).join('');
  return `<span class="live-ruban-label">${esc(tr('live.ribbon'))}</span><div class="live-ruban-piste"><div class="live-ruban-defile">${items}<span aria-hidden="true" class="live-ruban-copie">${items}</span></div></div>`;
}

function liveVeilleSeconde(tic) {
  if (!liveEtat.veille) return;
  liveScenesSeconde(tic);
  $$('#liveAVenir .live-compte').forEach((c) => { c.textContent = liveCompte(Date.parse(c.dataset.at)); });
  if (tic % LIVE_FICHE_S === 0 && liveVeilleEtat.fiches.length > 1) {
    liveVeilleEtat.fiche = (liveVeilleEtat.fiche + 1) % liveVeilleEtat.fiches.length;
    liveRendreFiche();
  }
}
