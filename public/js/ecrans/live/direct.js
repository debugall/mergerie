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

function liveRendreDirect() {
  const d = liveEtat.direct;
  if (!d) return;
  $('#liveAgents').innerHTML = liveAgentsHtml(d.agents, d.file);
  $('#liveVerifs').innerHTML = liveVerifsHtml(d.verifs);
  $('#liveMrs').innerHTML = liveMrsHtml(d.mrs);
  $('#liveActivite').innerHTML = liveActiviteHtml(d.activite);
}

function liveDuree(depuisIso, jusquaIso) {
  const s = Math.max(0, Math.round(((jusquaIso ? Date.parse(jusquaIso) : Date.now()) - Date.parse(depuisIso)) / 1000));
  return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}

function liveStatutHtml(statut) {
  if (statut === 'running' || statut === 'queued') return `<span class="live-statut is-running">${esc(tr('live.status.running'))}</span>`;
  if (statut === 'error') return `<span class="live-statut is-err">${esc(tr('live.status.error'))}</span>`;
  if (statut === 'stopped') return `<span class="live-statut">${esc(tr('live.status.stopped'))}</span>`;
  return `<span class="live-statut is-ok">${esc(tr('live.status.done'))}</span>`;
}

function liveAgentsHtml(agents, file) {
  if (!agents.length) return '';
  const tuiles = agents.map((a) => {
    const lignes = a.lignes.map((l) => `<li class="live-log-ligne${liveNouveau(`${a.job_id}:${l}`)}">${esc(l)}</li>`).join('');
    const progression = a.total > 1 ? `<div class="live-barre" role="progressbar" aria-valuemin="0" aria-valuemax="${a.total}" aria-valuenow="${a.fait}"><span style="width:${Math.round((a.fait / a.total) * 100)}%"></span></div>` : '';
    return `<article class="live-agent${a.statut === 'running' ? ' is-running' : ''}${liveNouveau(`agent:${a.job_id}`)}" data-job="${a.job_id}">
      <header class="live-agent-tete">
        <span class="live-agent-kind"><svg class="ico"><use href="#i-bot"/></svg>${esc(jobKindLabel(a.kind))}</span>
        ${a.jira_key ? `<span class="live-cle">${esc(a.jira_key)}</span>` : ''}
        ${liveStatutHtml(a.statut)}
        <span class="live-chrono" data-depuis="${esc(a.started_at || '')}" data-jusqua="${esc(a.finished_at || '')}">${a.started_at ? esc(liveDuree(a.started_at, a.finished_at)) : ''}</span>
      </header>
      <div class="live-agent-titre">${a.mr ? `<b>${esc(a.mr)}</b> ` : ''}${esc(a.titre)}</div>
      ${a.projets.length ? `<div class="live-agent-projets">${a.projets.map((p) => `<span>${esc(p)}</span>`).join('')}</div>` : ''}
      ${progression}
      <ol class="live-log">${lignes || `<li class="live-log-ligne">${esc(tr('live.agent.starting'))}</li>`}</ol>
    </article>`;
  }).join('');
  const attente = file ? `<p class="live-attente">${esc(tr('live.queued', { n: file }))}</p>` : '';
  return `<div class="live-agents">${tuiles}</div>${attente}`;
}

function liveVerifsHtml(verifs) {
  if (!verifs.length) return '';
  return `<div class="live-verifs">${verifs.map((v) => {
    const fini = v.statut === 'done' || v.statut === 'error';
    const ton = !fini ? 'is-running' : (v.verdict === 'verified_pass' ? 'is-ok' : 'is-err');
    const etat = !fini ? tr('live.status.running') : tr(v.verdict === 'verified_pass' ? 'live.verif.pass' : 'live.verif.fail');
    return `<div class="live-verif ${ton}${liveNouveau(`verif:${v.id}:${v.statut}`)}">
      <span class="live-verif-nom">${esc(v.nom)}</span>
      <span class="live-verif-cible">${esc(v.projets.join(', '))}</span>
      <span class="live-verif-etat">${esc(etat)}</span>
    </div>`;
  }).join('')}</div>`;
}

// Les étapes d'une merge request, dans l'ordre : on allume jusqu'à celle où elle en est.
const LIVE_ETAPES_MR = ['opened', 'reviewing', 'reviewed', 'merged'];
function liveMrsHtml(mrs) {
  if (!mrs.length) return '';
  return `<div class="live-mrs">${mrs.map((m) => {
    const rang = m.etape === 'closed' ? -1 : LIVE_ETAPES_MR.indexOf(m.etape);
    const etapes = LIVE_ETAPES_MR.map((e, i) => `<span class="live-etape${i < rang ? ' is-fait' : ''}${i === rang ? ' is-ici' : ''}">${esc(tr(`live.step.${e}`))}</span>`).join('');
    return `<article class="live-mr${liveNouveau(`mr:${m.project}${m.mr}:${m.etape}`)}">
      <div class="live-mr-tete"><b>${esc(m.mr)}</b><span class="live-mr-projet">${esc(m.project)}</span>${m.note != null ? `<span class="live-note">${esc(liveNote(m.note))}</span>` : ''}</div>
      <div class="live-mr-titre">${esc(m.titre)}</div>
      <div class="live-etapes">${m.etape === 'closed' ? `<span class="live-etape is-ici">${esc(tr('live.step.closed'))}</span>` : etapes}</div>
    </article>`;
  }).join('')}</div>`;
}

function liveLigneEvenementHtml(e, { nouveau = true } = {}) {
  const v = liveEvenement(e);
  return `<li class="live-ev ton-${v.ton}${nouveau ? liveNouveau(`ev:${e.id}`) : ''}">
    <span class="live-ev-heure">${esc(fmtHour(e.at))}</span>
    <svg class="ico"><use href="#${v.ico}"/></svg>
    <span class="live-ev-texte">${esc(v.texte)}${e.project ? ` <span class="live-ev-projet">${esc(e.project)}</span>` : ''}</span>
  </li>`;
}
function liveActiviteHtml(evs) {
  if (!evs.length) return '';
  return `<ol class="live-fil">${evs.map((e) => liveLigneEvenementHtml(e)).join('')}</ol>`;
}

// Les chronos des tuiles avancent à la seconde, sans attendre la lecture suivante.
function liveDirectSeconde() {
  $$('#liveAgents .live-chrono').forEach((c) => {
    if (c.dataset.depuis && !c.dataset.jusqua) c.textContent = liveDuree(c.dataset.depuis, null);
  });
}
