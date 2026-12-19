'use strict';
/* Live, face « direct » : agents au travail, vérifications, merge requests qui bougent, fil. */
/* LE NOUVEAU S'ANNONCE. Une ligne de journal, un événement ou une tuile qu'on n'avait pas au
   tour précédent porte `is-new` une fois — c'est elle qui glisse à l'écran, pas tout le panneau
   redessiné toutes les quatre secondes. */
const liveVus = new Set();
function liveNouveau(cle) {
  if (liveVus.has(cle)) return '';
  // Un écran laissé ouvert des semaines : on oublie le passé plutôt que de le garder tout entier.
  if (liveVus.size > 5000) liveVus.clear();
  liveVus.add(cle);
  return ' is-new';
}

/* UNE ZONE SURVOLÉE NE SE REDESSINE PAS. Le direct est relu toutes les quatre secondes : sans
   cette garde, la bulle qu'on lit disparaîtrait avec l'élément sous la souris. La zone reprend
   au tour suivant la sortie de la souris. */
function livePoser(sel, html) {
  const el = $(sel);
  if (!el) return;
  if (liveSurvol() && el.contains(liveInfoEtat.el)) return;
  el.innerHTML = html();
}

function liveRendreDirect() {
  const d = liveEtat.direct;
  if (!d) return;
  livePoser('#liveAgents', () => liveAgentsHtml(d.agents, d.file));
  liveTaper($('#liveAgents'));
  livePoser('#liveVerifs', () => liveVerifsHtml(d.verifs));
  liveRendreMrs(d);
  livePoser('#liveActivite', () => liveActiviteHtml(d.activite, d.pouls));
  livePoser('#liveAttentes', () => liveAttentesHtml(d.attentes));
  liveRendreATraiter(d.a_traiter);
  liveRendreSuite(d);
  liveCompterPouls();
  liveDirectSeconde();
}

// « 0:42 », « 12:05 », « 1 h 07 » : une durée en secondes.
function liveDureeS(s) {
  const v = Math.max(0, Math.round(s));
  return v < 3600 ? `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}` : `${Math.floor(v / 3600)} h ${String(Math.floor((v % 3600) / 60)).padStart(2, '0')}`;
}
const liveEcoule = (depuisIso, jusquaIso) => ((jusquaIso ? Date.parse(jusquaIso) : Date.now()) - Date.parse(depuisIso)) / 1000;
const liveDuree = (depuisIso, jusquaIso) => liveDureeS(liveEcoule(depuisIso, jusquaIso));

function liveStatutHtml(statut) {
  if (statut === 'running' || statut === 'queued') return `<span class="live-statut is-running">${esc(tr('live.status.running'))}</span>`;
  if (statut === 'error') return `<span class="live-statut is-err">${esc(tr('live.status.error'))}</span>`;
  if (statut === 'stopped') return `<span class="live-statut">${esc(tr('live.status.stopped'))}</span>`;
  return `<span class="live-statut is-ok">${esc(tr('live.status.done'))}</span>`;
}

/* L'ESTIMATION, comparée à la durée habituelle du même genre : « fin estimée dans 3:10 » tant
   qu'on est dans les temps, « plus long que d'habitude (+1:20) » au-delà, et une fois fini la
   durée réelle à côté de l'habituelle. Sans historique, rien : on n'invente pas. */
function liveEtaTexte(el) {
  const { depuis, jusqua, habituel } = el.dataset;
  if (!depuis || !habituel) return '';
  const h = Number(habituel);
  const ecoule = liveEcoule(depuis, jusqua || null);
  if (jusqua) return tr('live.eta.took', { t: liveDureeS(ecoule), h: liveDureeS(h) });
  return ecoule <= h ? tr('live.eta.left', { t: liveDureeS(h - ecoule) }) : tr('live.eta.over', { t: liveDureeS(ecoule - h) });
}
// La barre du temps : l'écoulé rapporté à l'habituel, ambre une fois dépassé.
function liveTempsMaj(el) {
  const { depuis, jusqua, habituel } = el.dataset;
  if (!depuis || !habituel) return;
  const k = liveEcoule(depuis, jusqua || null) / Number(habituel);
  el.classList.toggle('is-depasse', k > 1);
  const s = el.querySelector('span');
  if (s) s.style.width = `${Math.round(Math.min(1, k) * 100)}%`;
}
const liveTempsAttrs = (o) => `data-depuis="${esc(o.started_at || '')}" data-jusqua="${esc(o.finished_at || '')}" data-habituel="${o.habituel_s || ''}"`;

function liveInfoAgent(a) {
  const l = [[tr('live.tip.type'), jobKindLabel(a.kind)]];
  if (a.jira_key) l.push([tr('live.tip.ticket-key'), a.jira_key]);
  if (a.mr) l.push([tr('live.tip.mr'), a.mr]);
  if (a.projets.length) l.push([tr('live.tip.repos'), a.projets.join(', ')]);
  if (a.started_at) l.push([tr('live.tip.started'), fmtHour(a.started_at)]);
  if (a.total > 1) l.push([tr('live.tip.step'), `${a.fait} / ${a.total}`]);
  l.push([tr('live.tip.usual'), a.habituel_s ? liveDureeS(a.habituel_s) : tr('live.tip.usual-none')]);
  return { t: a.titre, l, n: tr('live.tip.agent') };
}

function liveAgentsHtml(agents, file) {
  if (!agents.length) return '';
  const tuiles = agents.map((a) => {
    // La dernière ligne arrivée s'écrit lettre à lettre (liveTaper) ; les autres apparaissent.
    const lignes = a.lignes.map((l, k) => {
      const nouv = liveNouveau(`${a.job_id}:${l}`);
      return `<li class="live-log-ligne${nouv}"${nouv && k === a.lignes.length - 1 ? ' data-tape' : ''}>${esc(l)}</li>`;
    }).join('');
    const etapes = a.total > 1;
    const barre = etapes
      ? `<div class="live-barre" role="progressbar" aria-valuemin="0" aria-valuemax="${a.total}" aria-valuenow="${a.fait}"><span style="width:${Math.round((a.fait / a.total) * 100)}%"></span></div>`
      : (a.habituel_s && a.started_at ? `<div class="live-barre is-temps" ${liveTempsAttrs(a)} aria-hidden="true"><span></span></div>` : '');
    const eta = a.habituel_s && a.started_at ? `<div class="live-eta" ${liveTempsAttrs(a)}></div>` : '';
    const lie = a.bureau && a.bureau === liveOsEtat.lien ? ' is-lie' : '';
    return `<article class="live-agent${a.statut === 'running' ? ' is-running' : ''}${lie}${liveNouveau(`agent:${a.job_id}`)}" data-job="${a.job_id}"${a.bureau ? ` data-bureau="${esc(a.bureau)}"` : ''}${liveInfoAttr(liveInfoAgent(a))}>
      <header class="live-agent-tete">
        <span class="live-agent-kind"><svg class="ico"><use href="#i-bot"/></svg>${esc(jobKindLabel(a.kind))}</span>
        ${a.jira_key ? `<span class="live-cle">${esc(a.jira_key)}</span>` : ''}
        ${liveStatutHtml(a.statut)}
        ${etapes ? `<span class="live-agent-pas">${a.fait}/${a.total}</span>` : ''}
        <span class="live-chrono" data-depuis="${esc(a.started_at || '')}" data-jusqua="${esc(a.finished_at || '')}">${a.started_at ? esc(liveDuree(a.started_at, a.finished_at)) : ''}</span>
      </header>
      <div class="live-agent-titre">${a.mr ? `<b>${esc(a.mr)}</b> ` : ''}${esc(a.titre)}</div>
      ${!a.depots && a.projets.length ? `<div class="live-agent-projets">${a.projets.map((p) => `<span>${esc(p)}</span>`).join('')}</div>` : ''}
      ${barre}${eta}
      ${a.depots ? `<div class="live-agent-suivi is-depots">${liveAnneauConvHtml(a.convergence)}${liveDepotsHtml(a)}</div>`
    : (a.convergence || a.deroule ? `<div class="live-agent-suivi">${liveAnneauConvHtml(a.convergence)}${liveDerouleHtml(a)}</div>` : '')}
      <ol class="live-log">${lignes || `<li class="live-log-ligne">${esc(tr('live.agent.starting'))}</li>`}</ol>
    </article>`;
  }).join('');
  const attente = file ? `<p class="live-attente">${esc(tr('live.queued', { n: file }))}</p>` : '';
  return `<div class="live-agents">${tuiles}</div>${attente}`;
}

/* Les pastilles d'un vérificateur : ses cinq passes précédentes, la plus récente à droite, puis
   la passe en cours (cerclée) — verte, rouge, ou qui respire tant qu'elle tourne. */
function liveHistoriqueHtml(v, fini) {
  const actuelle = fini ? (v.verdict === 'verified_pass' ? 'ok' : 'ko') : 'cours';
  return `<span class="live-histo" aria-hidden="true">${v.historique.map((h) => `<i class="is-${h}"></i>`).join('')}<i class="is-${actuelle} is-actuelle"></i></span>`;
}
function liveInfoVerif(v, fini) {
  const l = [];
  if (v.projets.length) l.push([tr('live.tip.repos'), v.projets.join(', ')]);
  if (v.started_at) l.push([tr('live.tip.started'), fmtHour(v.started_at)]);
  if (v.started_at) l.push([tr('live.tip.elapsed'), liveDuree(v.started_at, v.finished_at)]);
  l.push([tr('live.tip.usual'), v.habituel_s ? liveDureeS(v.habituel_s) : tr('live.tip.usual-none')]);
  if (v.historique.length) l.push([tr('live.tip.history'), tr('live.tip.history-n', { ok: v.historique.filter((h) => h === 'ok').length, n: v.historique.length })]);
  if (fini) l.push([tr('live.tip.verdict'), tr(v.verdict === 'verified_pass' ? 'live.tip.verif-ok' : 'live.tip.verif-ko')]);
  return { t: v.nom, l, n: tr('live.tip.verif-run') };
}
function liveVerifsHtml(verifs) {
  if (!verifs.length) return '';
  return `<div class="live-verifs">${verifs.map((v) => {
    const fini = v.statut === 'done' || v.statut === 'error';
    const ton = !fini ? 'is-running' : (v.verdict === 'verified_pass' ? 'is-ok' : 'is-err');
    const etat = !fini ? tr('live.status.running') : tr(v.verdict === 'verified_pass' ? 'live.verif.pass' : 'live.verif.fail');
    // Une durée habituelle connue remplace le balayage indéfini par une vraie progression.
    const temps = v.habituel_s && v.started_at;
    return `<div class="live-verif ${ton}${temps ? ' a-duree' : ''}${liveNouveau(`verif:${v.id}:${v.statut}`)}"${liveInfoAttr(liveInfoVerif(v, fini))}>
      <span class="live-verif-nom">${esc(v.nom)}</span>
      <span class="live-verif-cible">${esc(v.projets.join(', '))}</span>
      <span class="live-verif-pied"><span class="live-verif-etat">${fini && v.verdict === 'verified_pass' ? LIVE_COCHE : ''}${esc(etat)}</span>${liveHistoriqueHtml(v, fini)}</span>
      ${temps ? `<div class="live-eta" ${liveTempsAttrs(v)}></div><div class="live-barre is-temps live-verif-temps" ${liveTempsAttrs(v)} aria-hidden="true"><span></span></div>` : ''}
    </div>`;
  }).join('')}</div>`;
}

const liveFmtNote = (n) => String(n).replace('.', I18Nrt.currentLocale().startsWith('fr') ? ',' : '.');
// La bulle d'une merge request qui bouge — sur son bureau de l'open space (`openspace.js`).
function liveInfoMr(m) {
  const l = [[tr('live.tip.repo'), m.project]];
  if (m.ouverte_at) l.push([tr('live.tip.opened'), fmtDateHour(m.ouverte_at)]);
  if (m.notes.length) l.push([tr('live.tip.notes'), m.notes.map(liveFmtNote).join(' → ')]);
  l.push([tr('live.tip.step'), tr(`live.step.${m.etape}`)]);
  if (m.at) l.push([tr('live.tip.since'), fmtHour(m.at)]);
  const n = [m.agent ? tr('live.office.by-agent') : '', m.notes.length > 1 ? tr('live.tip.mr-live') : ''].filter(Boolean).join(' ');
  return { t: `${m.mr} ${m.titre}`, l, n };
}

/* LES MERGE REQUESTS QUI BOUGENT : la moitié haute de leur zone, à la place d'« À l'affiche » le temps qu'elles bougent ;
   l'open space des agents garde la moitié basse. Une carte compacte, lisible de loin : numéro, dépôt, la marque d'un
   agent si une session l'a ouverte (son bureau, en bas, joue la même étape), sa courbe de notes, sa note ; son titre ;
   ses étapes. Autant que la demi-zone en tient (`liveAjusterMrs`), les autres comptées. */
const LIVE_ETAPES_MR = ['opened', 'reviewing', 'reviewed', 'merged'];
function liveMrsHtml(mrs) {
  if (!mrs.length) return '';
  return `<div class="live-mrs">${mrs.map((m) => {
    const rang = m.etape === 'closed' ? -1 : LIVE_ETAPES_MR.indexOf(m.etape);
    const etapes = LIVE_ETAPES_MR.map((e, i) => `<span class="live-etape${i < rang ? ' is-fait' : ''}${i === rang ? ' is-ici' : ''}">${esc(tr(`live.step.${e}`))}</span>`).join('');
    const courbe = m.notes.length > 1 ? `<span class="live-mr-courbe">${liveSparkHtml(m.notes, { zero: false })}</span>` : '';
    const agent = m.agent ? `<span class="live-mr-agent" title="${esc(tr('live.office.by-agent'))}"><svg class="ico"><use href="#i-bot"/></svg>${esc(tr('live.mr.agent'))}</span>` : '';
    return `<article class="live-mr${m.agent ? ' is-agent' : ''}${liveNouveau(`mr:${m.project}${m.mr}:${m.etape}`)}"${liveInfoAttr(liveInfoMr(m))}>
      <div class="live-mr-tete"><b>${esc(m.mr)}</b><span class="live-mr-projet">${esc(liveNomCourt(m.project))}</span>${agent}<span class="live-mr-titre">${esc(m.titre)}</span>${courbe}${m.note != null ? `<span class="live-note">${esc(liveNote(m.note))}</span>` : ''}<span class="live-mr-etape">${esc(tr(`live.step.${m.etape}`))}</span></div>
      <div class="live-etapes">${m.etape === 'closed' ? `<span class="live-etape is-ici">${esc(tr('live.step.closed'))}</span>` : etapes}</div>
    </article>`;
  }).join('')}<p class="live-mrs-reste" hidden></p></div>`;
}
// Autant de cartes que la demi-zone en tient (une au moins) ; les autres comptées en dessous.
function liveAjusterMrs() {
  const box = $('#liveMrs');
  const liste = box && box.querySelector('.live-mrs');
  if (!liste) return;
  const cartes = [...liste.querySelectorAll('.live-mr')];
  const reste = liste.querySelector('.live-mrs-reste');
  cartes.forEach((c) => { c.hidden = false; });
  reste.hidden = true;
  let caches = 0;
  for (let k = cartes.length - 1; k > 0 && box.scrollHeight > box.clientHeight + 1; k -= 1) {
    cartes[k].hidden = true; caches += 1;
    reste.hidden = false; reste.textContent = tr('live.mr.more', { n: caches, count: caches });
  }
}
// La moitié haute bascule : les MR qui bougent prennent la place d'« À l'affiche », et la zone s'allume en les recevant.
function liveRendreMrs(d) {
  const zone = $('#liveVue .live-zone[data-zone="mrs"]');
  if (!zone) return;
  livePoser('#liveMrs', () => liveMrsHtml(d.mrs || []));
  const avant = zone.dataset.mrs;
  zone.dataset.mrs = (d.mrs || []).length ? 'oui' : 'non';
  if (zone.dataset.mrs === 'oui' && avant === 'non' && liveEtat.bascule) {
    zone.classList.remove('is-allume'); void zone.offsetWidth; zone.classList.add('is-allume');
    clearTimeout(zone._allume);
    zone._allume = setTimeout(() => zone.classList.remove('is-allume'), LIVE_ALLUME_MS);
  }
  liveAjusterMrs();
}

function liveInfoEvenement(e, texte) {
  const l = [[tr('live.tip.time'), fmtHour(e.at)]];
  if (e.project) l.push([tr('live.tip.repo'), e.project]);
  if (e.mr) l.push([tr('live.tip.mr'), e.mr]);
  if (e.note != null) l.push([tr('live.tip.score'), liveNote(e.note)]);
  if (e.jira_key) l.push([tr('live.tip.ticket-key'), e.jira_key]);
  return { t: texte, l };
}
function liveLigneEvenementHtml(e, { nouveau = true } = {}) {
  const v = liveEvenement(e);
  return `<li class="live-ev ton-${v.ton}${nouveau ? liveNouveau(`ev:${e.id}`) : ''}"${liveInfoAttr(liveInfoEvenement(e, v.texte))}>
    <span class="live-ev-heure">${esc(fmtHour(e.at))}</span>
    <svg class="ico"><use href="#${v.ico}"/></svg>
    <span class="live-ev-texte">${esc(v.texte)}${e.project ? ` <span class="live-ev-projet">${esc(e.project)}</span>` : ''}</span>
  </li>`;
}

/* LE POULS DU FIL : dix barres, une par minute, et les compteurs du jour qui montent quand un
   événement tombe (le chiffre ne s'anime que s'il a changé depuis la lecture précédente). */
const liveJourVu = {};
const LIVE_COMPTEURS = ['merges', 'reviews', 'verifs'];
function livePoulsHtml(p) {
  if (!p) return '';
  const max = Math.max(1, ...p.minutes);
  const barres = p.minutes.map((n, i) => {
    const age = 9 - i;
    const quand = age ? tr('live.tip.min-ago', { n: age }) : tr('live.tip.min-now');
    return `<span class="live-pouls-b${age ? '' : ' is-maintenant'}" style="--h:${Math.round((n / max) * 100)}%"${liveInfoAttr({ t: quand, l: [[tr('live.tip.events'), String(n)]] })}></span>`;
  }).join('');
  const compteurs = LIVE_COMPTEURS.map((k) => `<span class="live-jour-c" data-cle="${k}"${liveInfoAttr({ t: tr('live.today'), l: [[tr(`live.today.${k}`), String(p.jour[k])]], n: tr('live.tip.today') })}>
      <b class="live-jour-v">${esc(String(p.jour[k]))}</b><span>${esc(tr(`live.today.${k}`))}</span></span>`).join('');
  return `<div class="live-pouls-fil">
    <div class="live-pouls-barres"${liveInfoAttr({ t: tr('live.tip.pulse-t'), l: [[tr('live.tip.events'), String(p.minutes.reduce((a, b) => a + b, 0))]], n: tr('live.tip.pulse') })}>${barres}</div>
    <div class="live-jour"><span class="live-jour-titre">${esc(tr('live.today'))}</span>${compteurs}</div>
  </div>`;
}
function liveCompterPouls() {
  const p = liveEtat.direct && liveEtat.direct.pouls;
  if (!p) return;
  for (const k of LIVE_COMPTEURS) {
    const el = $(`#liveActivite .live-jour-c[data-cle="${k}"]`);
    const v = p.jour[k];
    if (el && liveJourVu[k] != null && v > liveJourVu[k] && !el.classList.contains('is-monte')) {
      const b = el.querySelector('.live-jour-v');
      b.innerHTML = liveChiffre(v, String(v));
      liveCompter(b);
      el.classList.add('is-monte');
    }
    liveJourVu[k] = v;
  }
}
function liveActiviteHtml(evs, pouls) {
  if (!evs.length) return '';
  return `${livePoulsHtml(pouls)}<ol class="live-fil">${evs.map((e) => liveLigneEvenementHtml(e)).join('')}</ol>`;
}

// Les chronos, estimations et barres de temps avancent à la seconde, sans attendre la lecture suivante.
function liveDirectSeconde() {
  $$('#liveAgents .live-chrono').forEach((c) => {
    if (c.dataset.depuis && !c.dataset.jusqua) c.textContent = liveDuree(c.dataset.depuis, null);
  });
  $$('#liveVue .live-eta').forEach((el) => { el.textContent = liveEtaTexte(el); });
  $$('#liveVue .live-barre.is-temps').forEach(liveTempsMaj);
  liveSuiteSeconde();
  $$('#liveATraiter .live-at-age, #liveAttentes .live-at-age').forEach((el) => {
    el.textContent = liveAge(el.dataset.at);
    el.className = `live-at-age${liveAgeTon(el.dataset.at)}`;
  });
}

/* ---------- À traiter : la file des merge requests qui attendent ----------
   Sous les deux faces de la zone « En ce moment / Ce qui arrive » : c'est un stock, il compte au
   repos comme en pleine activité. Les cinq qui attendent depuis le plus longtemps, leur âge qui
   avance à la seconde ; une MR qui entre s'allume, une MR traitée s'efface à sa place avant de
   laisser la sienne aux autres. */
const liveATraiterEtat = { avant: [] };
const liveCleMr = (m) => `${m.project}${m.mr}`;
// « 4:05 » sous l'heure, « 5 h 12 » sous deux jours, « 3 j 4 h » au-delà.
function liveAge(iso) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const h = Math.floor(s / 3600);
  if (h < 48) return tr('live.queue.age-h', { h, m: String(Math.floor((s % 3600) / 60)).padStart(2, '0') });
  return tr('live.queue.age-d', { j: Math.floor(h / 24), h: h % 24 });
}
/* L'URGENCE D'UNE MR EN ATTENTE, par son âge : neutre sous deux jours, ambre de deux à cinq, rouge au-delà.
   La file se lit alors d'un coup d'œil — quinze MR dont une de six jours, ce n'est pas quinze MR d'hier. */
const LIVE_AGE_AMBRE_J = 2;
const LIVE_AGE_ROUGE_J = 5;
function liveAgeTon(depuis) {
  const j = (Date.now() - Date.parse(depuis)) / 86400000;
  if (!(j >= LIVE_AGE_AMBRE_J)) return ' is-frais';
  return j >= LIVE_AGE_ROUGE_J ? ' is-vieux' : '';
}
function liveATraiterLigne(m, { sortie = false } = {}) {
  const info = {
    t: m.titre,
    l: [[tr('live.tip.mr'), m.mr], [tr('live.tip.repo'), m.project],
      ...(m.depuis ? [[tr('live.tip.opened'), fmtDateHour(m.depuis)]] : []),
      ...(m.note != null ? [[tr('live.tip.last-score'), liveNote(m.note)]] : [])],
    n: tr('live.tip.queue'),
  };
  const marques = [
    m.brouillon ? `<span class="live-at-marque">${esc(tr('live.queue.draft'))}</span>` : '',
    m.conflits ? `<span class="live-at-marque is-err">${esc(tr('live.queue.conflicts'))}</span>` : '',
    m.note != null ? `<span class="live-at-note ${m.note >= 7 ? 'is-ok' : 'is-warn'}">${esc(liveNote(m.note))}</span>` : '',
  ].join('');
  const classe = sortie ? ' is-sortie' : liveNouveau(`a-traiter:${liveCleMr(m)}`);
  return `<li class="live-at${classe}" data-cle="${esc(liveCleMr(m))}"${sortie ? ' aria-hidden="true"' : liveInfoAttr(info)}>
    <span class="live-at-mr">${esc(m.mr)}</span>
    <span class="live-at-texte"><b>${esc(m.titre)}</b><span>${esc(liveNomCourt(m.project))}</span></span>
    ${marques}
    ${m.depuis ? `<span class="live-at-age${liveAgeTon(m.depuis)}" data-at="${esc(m.depuis)}">${esc(liveAge(m.depuis))}</span>` : ''}
  </li>`;
}
/* ---------- Ce qui t'attend : la liste commune (`jobs/attentes.js`) ----------
   Au-dessus de la file des merge requests, la même liste que Supervision, la pastille de Dev IA et le brief : ce qui
   s'est arrêté sur une personne. Sa nature et depuis quand, jamais son texte ; rien du tout quand rien n'attend. */
function liveAttentesHtml(a) {
  if (!a || !a.total) return '';
  const reste = a.total - a.items.length;
  return `<p class="live-at-tete"><span class="live-titre">${esc(tr('live.attentes.title'))}</span>
      <b class="live-at-total">${esc(tr('live.attentes.total', { n: a.total, count: a.total }))}</b></p>
    <ol class="live-at-liste">${a.items.map((x) => `<li class="live-at live-attente is-${esc(x.genre)}" data-attente="${esc(`${x.source}:${x.id}`)}">
      <span class="live-at-texte"><b>${esc(tr(`live.attentes.genre.${x.genre}`))}</b><span>${esc(tr(`live.attentes.source.${x.source}`))}</span></span>
      ${x.depuis ? `<span class="live-at-age${liveAgeTon(x.depuis)}" data-at="${esc(x.depuis)}">${esc(liveAge(x.depuis))}</span>` : ''}
    </li>`).join('')}</ol>
    ${reste > 0 ? `<p class="live-at-reste">${esc(tr('live.attentes.more', { n: reste, count: reste }))}</p>` : ''}`;
}
function liveRendreATraiter(q) {
  const box = $('#liveATraiter');
  if (!box || !q) return;
  if (liveSurvol() && box.contains(liveInfoEtat.el)) return;
  const cles = new Set(q.mrs.map(liveCleMr));
  // Les sorties reprennent leur ancienne place, le temps de s'effacer.
  const lignes = q.mrs.map((m) => liveATraiterLigne(m));
  liveATraiterEtat.avant.forEach((m, i) => {
    if (!cles.has(liveCleMr(m))) lignes.splice(Math.min(i, lignes.length), 0, liveATraiterLigne(m, { sortie: true }));
  });
  liveATraiterEtat.avant = q.mrs;
  const reste = q.total - q.mrs.length;
  box.innerHTML = `<p class="live-at-tete"><span class="live-titre">${esc(tr('live.queue.title'))}</span>
      <b class="live-at-total">${esc(tr('live.queue.total', { n: q.total }))}</b></p>
    ${q.total || lignes.length ? `<ol class="live-at-liste">${lignes.join('')}</ol>` : `<p class="live-vide">${esc(tr('live.queue.empty'))}</p>`}
    <p class="live-at-reste" data-n="${reste}"${reste > 0 ? '' : ' hidden'}>${reste > 0 ? esc(tr('live.queue.more', { n: reste })) : ''}</p>`;
  liveAjusterActivite();
  // Une sortie a fini de s'effacer : elle quitte la liste.
  box.querySelectorAll('.live-at.is-sortie').forEach((li) => setTimeout(() => { li.replaceWith(); liveAjusterActivite(); }, 900));
}
