'use strict';
/* Live : une session à plusieurs dépôts, dépôt par dépôt — sur la tuile de l'agent, et dans « Ensuite ». */
/* LES DÉPÔTS PASSENT L'UN APRÈS L'AUTRE. Le serveur dit lequel tourne (le journal l'a ouvert en dernier), lesquels
   attendent et dans quel ordre, et, d'après la durée habituelle d'un dépôt, vers quelle heure chacun partira. La
   tuile en fait une ligne par dépôt ; le bloc « Ensuite », sous la zone d'activité, annonce ceux qui attendent et
   les sessions encore dans la file — sur les deux faces de la zone, comme « À traiter » : une session qui tourne
   remplit souvent « En ce moment », et c'est justement là qu'on veut savoir ce qui vient. */

const liveRang = (n) => tr(n === 1 ? 'live.dep.rank-1' : 'live.dep.rank-n', { n });

// Ce que dit la ligne d'un dépôt : sa phase et depuis quand s'il tourne, son tour s'il attend.
function liveDepotEtatHtml(d) {
  if (d.etat === 'en_cours') {
    const phases = phasesDe(d.etapes.map((e, i) => [e, i]));
    const ph = phases.find((p) => GRAVITE.includes(p.etat)) || phases.find((p) => p.etat !== 'fait') || phases[phases.length - 1];
    const notes = d.etapes.filter((e) => e.cle === 'review' && e.note != null).map((e) => e.note);
    const seuil = (d.etapes.find((e) => e.seuil != null) || {}).seuil;
    const conv = ph && ph.cle === 'convergence' && notes.length && seuil != null
      ? ` · ${tr('live.dep.score', { n: liveNote(Math.max(...notes)), s: liveNote(seuil) })}` : '';
    return `${esc(ph ? titrePhase(ph.cle, ph.items) : tr('live.status.running'))}${esc(conv)}${d.depuis ? ` · <span class="live-chrono" data-depuis="${esc(d.depuis)}">${esc(liveDuree(d.depuis, null))}</span>` : ''}`;
  }
  if (d.etat === 'attente') {
    const quand = d.prevu_at ? ` · ${tr('live.dep.around', { h: fmtHour(d.prevu_at) })}` : '';
    return esc(`${tr('live.dep.wait')} · ${liveRang(d.rang)}${quand}`);
  }
  return esc(tr(`live.dep.${d.etat}`));
}

function liveDepotIco(d) {
  if (d.etat === 'fait') return LIVE_COCHE;
  if (d.etat === 'echec') return svgIco('close');
  if (d.etat === 'a_toi') return '!';
  if (d.etat === 'attente') return String(d.rang);
  return '';
}

/* La tuile d'un agent à plusieurs dépôts : une ligne par dépôt — son nom, ses phases en points, où il en est —
   puis les étapes de l'ensemble (passe commune, vérifications, validée), qui se cochent comme le déroulé. */
function liveDepotsHtml(a) {
  const lignes = a.depots.map((d) => {
    const points = phasesDe(d.etapes.map((e, i) => [e, i])).map((ph) => `<span class="frise-mini-p is-${esc(ph.etat)}" title="${esc(`${titrePhase(ph.cle, ph.items)} — ${tr(`cockpit.wf.etat.${ph.etat}`)}`)}"></span>`).join('');
    const nouveau = d.etat === 'fait' ? liveNouveau(`dep:${a.job_id}:${d.cible}`) : '';
    return `<li class="live-dep is-${esc(d.etat)}${nouveau}" data-cible="${d.cible}">
      <span class="live-ph-ico">${liveDepotIco(d)}</span>
      <b title="${esc(d.projet)}">${esc(liveNomCourt(d.projet))}</b>
      <span class="frise-mini" aria-hidden="true">${points}</span>
      <span class="live-dep-etat">${liveDepotEtatHtml(d)}</span>
    </li>`;
  }).join('');
  const communes = a.communes && a.communes.length ? liveDerouleHtml({ job_id: `${a.job_id}:ensemble`, deroule: a.communes }) : '';
  return `<div class="live-depots-bloc"><ol class="live-depots">${lignes}</ol>${communes ? `<div class="live-depots-ensemble"><span>${esc(tr('live.dep.together'))}</span>${communes}</div>` : ''}</div>`;
}

/* « ENSUITE » : les dépôts qui attendent leur tour dans les sessions qui tournent (avec l'heure prévue et un compte
   à rebours quand la durée habituelle le permet), puis les jobs encore dans la file. Rien à annoncer : le bloc
   disparaît. */
function liveSuiteItems(d) {
  const items = [];
  for (const a of d.agents || []) {
    if (a.statut !== 'running' || !a.depots) continue;
    const enCours = a.depots.find((x) => x.etat === 'en_cours');
    for (const x of a.depots.filter((y) => y.etat === 'attente').sort((p, q) => p.rang - q.rang)) {
      items.push({ cle: `dep:${a.job_id}:${x.cible}`, type: 'depot', titre: liveNomCourt(x.projet), complet: x.projet, session: a.titre, rang: x.rang, at: x.prevu_at || null, apres: enCours ? liveNomCourt(enCours.projet) : null });
    }
  }
  (d.en_file || []).forEach((j, i) => items.push({ cle: `file:${j.job_id}`, type: 'file', titre: j.titre, complet: j.titre, session: j.projets.join(', '), rang: i + 1, at: null, kind: j.kind }));
  return items;
}
function liveSuiteHtml(d) {
  const items = liveSuiteItems(d);
  if (!items.length) return '';
  return `<p class="live-titre">${esc(tr('live.next-up.title'))}</p><ol class="live-suite">${items.slice(0, 6).map((it) => {
    const quoi = it.type === 'depot'
      ? tr('live.next-up.repo', { rang: liveRang(it.rang) }) + (it.apres && it.rang === 1 ? ` · ${tr('live.next-up.after', { p: it.apres })}` : '')
      : `${jobKindLabel(it.kind)} · ${tr('live.next-up.queued', { rang: liveRang(it.rang) })}`;
    const info = { t: it.complet, l: [[tr('live.tip.type'), quoi], ...(it.session ? [[tr(it.type === 'depot' ? 'live.tip.session' : 'live.tip.repos'), it.session]] : []), ...(it.at ? [[tr('live.tip.expected'), fmtHour(it.at)]] : [])], n: tr(it.type === 'depot' ? 'live.tip.next-up-repo' : 'live.tip.next-up-queue') };
    return `<li class="live-suite-l type-${it.type}${liveNouveau(`suite:${it.cle}`)}" data-cle="${esc(it.cle)}"${liveInfoAttr(info)}>
      <span class="live-suite-rang">${it.rang}</span>
      <span class="live-suite-texte"><b>${esc(it.titre)}</b><span>${esc(quoi)}${it.session && it.type === 'depot' ? ` — ${esc(it.session)}` : ''}</span></span>
      ${it.at ? `<span class="live-compte" data-at="${esc(it.at)}">${esc(liveCompte(Date.parse(it.at)))}</span>` : ''}
    </li>`;
  }).join('')}</ol>`;
}
function liveRendreSuite(d) {
  const box = $('#liveSuite');
  if (!box) return;
  if (liveSurvol() && box.contains(liveInfoEtat.el)) return;
  const html = liveSuiteHtml(d);
  box.hidden = !html;
  box.innerHTML = html;
  liveAjusterActivite();
}
// Les comptes à rebours de « Ensuite », à la seconde.
function liveSuiteSeconde() {
  $$('#liveSuite .live-compte').forEach((c) => { c.textContent = liveCompte(Date.parse(c.dataset.at)); });
}
