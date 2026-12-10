'use strict';
/* Live : les animations qui racontent — barres de progression des scènes et des pages, anneau de convergence,
   déroulé qui se coche, journal tapé, coche d'un verdict vert, la semaine en points, le circuit de la semaine. */
/* TOUT BOUGE SUR DES DONNÉES VRAIES. Une barre se remplit au rythme du temps qui reste vraiment avant la scène
   suivante ; l'anneau a une case par review permise, colorée par sa note ; une coche se dessine quand l'étape
   est faite, pas avant ; un point de la semaine brille selon le nombre d'événements de son heure. Sous
   `prefers-reduced-motion`, tout est à sa place sans mouvement (live.css coupe les animations, `liveCalme()`
   coupe la frappe). */

/* ---------- Des segments qui se remplissent, à la façon des « stories » ----------
   `n` segments, `ici` le courant ; `liveSegmentsAvancer` le remplit d'une fraction (0 → 1). Les passés sont pleins. */
function liveSegmentsHtml(n, ici, cls = '') {
  return `<div class="live-pts live-segs ${cls}" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<span class="live-pt${i === ici ? ' is-ici' : ''}${i < ici ? ' is-fait' : ''}"><i></i></span>`).join('')}</div>`;
}
function liveSegmentsAvancer(racine, k) {
  const seg = racine && racine.querySelector('.live-segs .live-pt.is-ici i');
  if (seg) seg.style.width = `${(Math.max(0, Math.min(1, k)) * 100).toFixed(1)}%`;
}

/* ---------- L'anneau de convergence ----------
   Une case par review permise (la review initiale, puis une par passe) ; une case faite prend la couleur de sa
   note face à la note visée, la case en cours respire, les suivantes attendent en pointillé. Au centre, la
   meilleure note et la note visée ; dessous, la passe et ce qu'elle fait. */
function liveAnneauConvHtml(c) {
  if (!c) return '';
  const cases = c.max + 1;
  const R = 46; const C = 2 * Math.PI * R;
  const ecart = cases > 1 ? 3 : 0;
  const long = C / cases - ecart;
  const tourne = c.statut === 'running';
  const segments = Array.from({ length: cases }, (_, k) => {
    const note = c.notes[k];
    let etat = 'a_venir';
    if (note != null) etat = note >= c.seuil ? 'ok' : 'bas';
    else if (tourne && k === c.notes.length) etat = 'cours';
    const titre = note != null ? `${k === 0 ? tr('live.conv.initial') : tr('live.conv.pass', { k })} : ${liveNote(note)}` : '';
    return `<circle class="live-conv-seg is-${etat}" r="${R}" cx="60" cy="60" style="--i:${k};stroke-dasharray:${long.toFixed(2)} ${(C - long).toFixed(2)};stroke-dashoffset:${(-(k * C) / cases).toFixed(2)}">${titre ? `<title>${esc(titre)}</title>` : ''}</circle>`;
  }).join('');
  const derniere = [...c.notes].reverse().find((n) => n != null);
  const centre = c.meilleure != null ? c.meilleure : derniere;
  let sous;
  if (tourne) sous = c.passes === 0 && c.phase !== 'fix' ? tr('live.conv.initial') : tr('live.conv.pass-phase', { k: c.phase === 'fix' ? c.passes + 1 : c.passes, max: c.max, phase: tr(c.phase === 'fix' ? 'live.conv.fix' : 'live.conv.review') });
  else sous = tr(`converge.status.${c.statut}`, { note: centre == null ? '—' : liveNote(centre), passes: c.passes, threshold: c.seuil });
  const info = {
    t: c.projet ? `${tr('live.conv.title')} · ${c.projet}` : tr('live.conv.title'),
    l: [[tr('live.conv.target'), liveNote(c.seuil)], [tr('live.conv.passes'), `${c.passes} / ${c.max}`],
      ...c.notes.map((n, k) => [k === 0 ? tr('live.conv.initial') : tr('live.conv.pass', { k }), n == null ? '—' : liveNote(n)])],
    n: tr('live.tip.conv'),
  };
  return `<div class="live-conv is-${esc(c.statut)}${centre != null && centre >= c.seuil ? ' is-atteint' : ''}"${liveInfoAttr(info)}>
    <svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(-90 60 60)">${segments}</g></svg>
    <div class="live-conv-centre"><b>${centre == null ? '…' : esc(liveNote(centre))}</b><span>${esc(tr('live.conv.aim', { n: liveNote(c.seuil) }))}</span></div>
    <p class="live-conv-sous">${c.projet ? `<b>${esc(liveNomCourt(c.projet))}</b> · ` : ''}${esc(sous)}</p>
  </div>`;
}

/* ---------- Le déroulé qui se coche ----------
   Les phases de la session (celles de la frise des cartes), dans l'ordre. Plusieurs dépôts : une phase par nom,
   son état le plus grave — la tuile dit où en est la session, la carte dit chaque dépôt. Une coche se dessine la
   première fois qu'une phase est vue faite. */
const LIVE_COCHE = '<svg class="live-coche" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function liveDerouleHtml(a) {
  if (!a.deroule || !a.deroule.length) return '';
  const parCle = new Map();
  a.deroule.forEach((e, i) => {
    const cle = PHASE_DE[e.cle] || 'code';
    if (!parCle.has(cle)) parCle.set(cle, []);
    parCle.get(cle).push([e, i]);
  });
  const phases = [...parCle].map(([cle, items]) => ({ cle, items, etat: etatPhase(items) }));
  return `<ol class="live-deroule">${phases.map((ph) => {
    const nouveau = ph.etat === 'fait' ? liveNouveau(`deroule:${a.job_id}:${ph.cle}`) : '';
    const ico = ph.etat === 'fait' ? LIVE_COCHE
      : (ph.etat === 'echec' ? svgIco('close') : (ph.etat === 'a_toi' ? '!' : ''));
    return `<li class="live-ph is-${esc(ph.etat)}${nouveau}"><span class="live-ph-ico">${ico}</span><span>${esc(titrePhase(ph.cle, ph.items))}</span></li>`;
  }).join('')}</ol>`;
}

/* ---------- Le journal tapé ----------
   La ligne du journal qui vient d'arriver s'écrit lettre à lettre, en deux secondes au plus : le direct est relu
   toutes les quatre, elle a fini avant. */
function liveTaper(racine) {
  if (!racine || liveCalme()) return;
  racine.querySelectorAll('[data-tape]').forEach((el) => {
    const texte = el.textContent;
    el.removeAttribute('data-tape');
    if (texte.length < 2) return;
    el.textContent = '';
    el.classList.add('is-tape');
    const pas = Math.max(8, Math.min(40, 2000 / texte.length));
    let n = 0;
    const id = setInterval(() => {
      n += 1;
      if (!el.isConnected || n >= texte.length) { clearInterval(id); el.textContent = texte; el.classList.remove('is-tape'); return; }
      el.textContent = texte.slice(0, n);
    }, pas);
  });
}

/* ---------- La semaine en points ----------
   Sept lignes (les jours, aujourd'hui en bas), vingt-quatre colonnes (les heures locales) : un point par heure,
   d'autant plus grand et plus vif qu'il s'y est passé de choses. Il s'allume colonne par colonne. */
function liveSemaineGrille(heures) {
  const jours = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const minuit = new Date(); minuit.setHours(0, 0, 0, 0);
  for (const h of heures || []) {
    const d = new Date(h.at);
    // round, pas floor : un jour de changement d'heure dure 23 ou 25 h.
    const j = 6 - Math.round((minuit - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    if (j >= 0 && j < 7) jours[j][d.getHours()] += h.n;
  }
  return jours;
}
function liveSemaineHtml(heures) {
  const jours = liveSemaineGrille(heures);
  const max = Math.max(1, ...jours.flat());
  const nomJour = (j) => { const d = new Date(); d.setDate(d.getDate() - (6 - j)); return d.toLocaleDateString(I18Nrt.currentLocale(), { weekday: 'short' }); };
  const lignes = jours.map((hs, j) => `<div class="live-sem-ligne"><span class="live-sem-jour">${esc(nomJour(j))}</span>${hs.map((n, h) => {
    const k = n ? 0.35 + 0.65 * Math.sqrt(n / max) : 0;
    const info = n ? liveInfoAttr({ t: `${nomJour(j)} · ${h} h`, l: [[tr('live.tip.events'), String(n)]], n: tr('live.tip.week-grid') }) : '';
    return `<span class="live-sem-p${n ? ' is-actif' : ''}" style="--k:${k.toFixed(2)};--h:${h}"${info}></span>`;
  }).join('')}</div>`).join('');
  const axe = [0, 6, 12, 18].map((h) => `<span style="--h:${h}">${h} h</span>`).join('');
  const total = jours.flat().reduce((a, b) => a + b, 0);
  return `<div class="live-semaine">${lignes}<div class="live-sem-axe">${axe}</div>
    <p class="live-sem-total">${esc(tr('live.week-grid.total', { n: total }))}</p></div>`;
}

/* ---------- Le circuit de la semaine ----------
   Quatre étapes reliées : MR ouvertes → reviews → vérifications → merges. Sur chaque lien des étincelles
   circulent, plus nombreuses et plus rapides quand l'étape d'où elles partent a été nourrie. */
const LIVE_CIRCUIT = [['ouvertes', 'accent', 'branch'], ['reviews', 'purple', 'eye'], ['verifs', 'warn', 'check'], ['merges', 'ok', 'merge']];
function liveCircuitHtml(c) {
  const noeuds = LIVE_CIRCUIT.map(([cle, ton, ico], i) => `<div class="live-circ-n ton-${ton}" style="--i:${i}"${liveInfoAttr({ t: tr(`live.circuit.${cle}`), l: [[tr('live.tip.last7'), String(c[cle])]], n: tr('live.tip.circuit') })}>
      <span class="live-circ-ico"><svg class="ico"><use href="#i-${ico}"/></svg></span>
      <b>${liveChiffre(c[cle], String(c[cle]))}</b><span>${esc(tr(`live.circuit.${cle}`))}</span>
    </div>`);
  const liens = LIVE_CIRCUIT.slice(0, -1).map(([cle], i) => {
    const n = c[cle];
    const etincelles = n ? Math.min(6, 1 + Math.floor(Math.log2(n + 1))) : 0;
    const duree = Math.max(1.2, 4 - Math.log2(n + 1) * 0.5).toFixed(2);
    return `<div class="live-circ-lien${n ? '' : ' is-vide'}" style="--d:${duree}s">${Array.from({ length: etincelles }, (_, k) => `<i style="--k:${k};--n:${etincelles}"></i>`).join('')}</div>`;
  });
  return `<div class="live-circuit">${noeuds.map((nd, i) => nd + (liens[i] || '')).join('')}</div>`;
}
