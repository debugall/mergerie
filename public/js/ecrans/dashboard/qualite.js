'use strict';
/* Statistiques → Qualité : les notes (par projet, répartition, tendance), la fiabilité des reviews (contrôle des constats, retouches), où agir (vérifications, constats qui reviennent). */
/* ---------- Qualité ----------
   « Ce qu'on dit est-il juste et utile ? » Sept cartes empilées ne se lisaient pas : on ne savait ni par où
   commencer ni ce que chacune prouvait. L'onglet se lit maintenant de haut en bas, du chiffre au détail :
   — QUATRE CHIFFRES en tête, un par question, chacun menant à la carte qui le détaille ;
   — TROIS SECTIONS titrées par leur question : les notes (que valent les merge requests ?), la fiabilité
     (peut-on se fier à la review et à sa note ?), où agir (les dépôts qui cassent, les constats à mettre en règle) ;
   — une carte dit sa QUESTION en une phrase ; le mode d'emploi long est replié sous « Comment lire ces chiffres ». */
const dashPct = (v) => (v == null ? '—' : `${Number(v).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 })} %`);
const dashSection = (cle, corps) => `<section class="dash-section" data-qual-section="${cle}">
    <h2 class="dash-section-titre">${esc(tr(`stats.qual.sec.${cle}`))}</h2>
    <p class="dash-section-aide">${esc(tr(`stats.qual.sec.${cle}.aide`))}</p>${corps}</section>`;
/* La question en légende, le mode d'emploi replié : un pavé de quatre lignes sous le titre cachait le chiffre. */
const dashLire = (question, modeDEmploi, suite = '') => `${dashCap(question)}<details class="dash-lire"><summary>${esc(tr('stats.lire'))}</summary><p>${tr(modeDEmploi)}</p>${suite}</details>`;

/* LES QUATRE CHIFFRES. Chacun répond à une question de l'onglet et mène à sa carte ; « — » quand la mesure
   n'existe pas encore (aucune review notée, contrôle jamais passé, retouches désactivées, moins de deux vérifications). */
function dashQualiteBref(s) {
  const fc = s.findingsCheck; const fx = s.fixLinks; const vpd = s.verifsParDepot || [];
  const verts = vpd.reduce((n, v) => n + v.verts, 0); const total = vpd.reduce((n, v) => n + v.total, 0);
  const tuile = (cle, valeur, cible) => `<button type="button" class="stat-tile stat-tile-porte" data-qual-go="${cible}" data-qual-kpi="${cle}" title="${esc(tr(`stats.qual.kpi.${cle}.title`))}"><span class="stat-val">${esc(valeur)}</span><span class="stat-lbl">${esc(tr(`stats.qual.kpi.${cle}`))}</span></button>`;
  return `<div class="stat-row dash-kpi" id="dashQualiteBref">
    ${tuile('note', s.notes.avg != null ? `${s.notes.avg}/10` : '—', 'dashProjets')}
    ${tuile('rejet', fc && fc.total ? dashPct(fc.rate.rejected) : '—', 'dashControle')}
    ${tuile('retouche', fx && fx.enabled && fx.merged ? dashPct(fx.share || 0) : '—', 'dashFix')}
    ${tuile('vert', total ? dashPct(Math.round((verts / total) * 1000) / 10) : '—', 'dashVerifs')}
  </div>`;
}

function dashQualiteHtml(s) {
  const projets = s.projects || [];
  // Taux de résolution : la mesure la plus parlante de ce que l'outil apporte.
  const rateCell = (res) => (res && res.rate != null)
    ? `<span class="res-rate ${res.rate >= 70 ? 'good' : res.rate >= 40 ? 'mid' : 'bad'}" title="${esc(tr('stats.resolution.detail', { resolved: res.resolved, prior: res.prior }))}">${res.rate}%</span>`
    : '<span class="note none">—</span>';
  const trendCell = (pt) => !pt ? '<span class="note none">—</span>'
    : `<span class="proj-trend ${pt.dir}" title="${esc(tr('stats.trend.delta', { delta: (pt.delta > 0 ? '+' : '') + pt.delta }))}">${pt.dir === 'up' ? '▲' : pt.dir === 'down' ? '▼' : '→'} ${pt.delta > 0 ? '+' : ''}${pt.delta}</span>`;
  const projHtml = `<div class="dash-card" id="dashProjets"><h3>${tr('stats.proj.title')} <span class="muted">${tr('stats.proj.subtitle')}</span>
    ${/* CE TABLEAU FINIT SOUVENT DANS UN TABLEUR : « où en est-on par projet » se présente, se
          trie autrement, se garde d'un mois sur l'autre. Il n'existait aucun export dans tout
          l'onglet — on recopiait à la main ou on faisait une capture d'écran. */''}
    <button type="button" id="statsExport" class="btn btn-sm btn-ghost" title="${esc(tr('stats.export.title'))}">${svgIco('download')}<span>${esc(tr('stats.export.btn'))}</span></button></h3>${dashCap('stats.help.proj')}
    <div class="md-tablewrap dash-defile"><table class="md-table"><thead><tr><th>${tr('stats.col.project')}</th><th>${tr('stats.col.reviewed')}</th><th>${tr('stats.col.pending')}</th><th>${tr('stats.col.avg')}</th><th>${tr('stats.col.worst')}</th><th title="${esc(tr('stats.col.resolution-hint'))}">${tr('stats.col.resolution')}</th><th title="${esc(tr('stats.col.trend-hint'))}">${tr('stats.col.trend')}</th><th>${tr('stats.col.last-commit')}</th></tr></thead>
    ${/* CHAQUE NOMBRE EST UNE PORTE. Un tableau qui décrit sans donner de chemin fait relire
          des chiffres qu'on ne peut pas suivre : « pire 5,5 » et « en attente 3 » ouvrent
          Reviews sur CE projet, au bon stade. Les statistiques déclenchent le travail. */''}
    <tbody>${projets.length ? projets.map((p) => `<tr><td>${esc(p.project)}</td><td>${p.reviewed}</td><td>${p.pending ? `<button type="button" class="stat-porte" data-stat-projet="${esc(p.project)}" data-stat-seg="to_review" title="${esc(tr('stats.go.pending'))}">${p.pending}</button>` : ''}</td><td>${dashNoteBadge(p.avg)}</td><td>${p.worst != null ? `<button type="button" class="stat-porte" data-stat-projet="${esc(p.project)}" data-stat-seg="reviewed" title="${esc(tr('stats.go.worst'))}">${dashNoteBadge(p.worst)}</button>` : dashNoteBadge(p.worst)}</td><td>${rateCell(p.resolution)}</td><td>${trendCell(p.trend)}</td><td class="dash-lastcommit" data-project="${esc(p.project)}"><span class="muted">…</span></td></tr>`).join('') : `<tr><td colspan="8" class="muted">${tr('stats.empty')}</td></tr>`}</tbody></table></div>
    ${s.resolution ? `<p class="muted stats-res-global">${tr('stats.resolution.global', { rate: s.resolution.rate, resolved: s.resolution.resolved, prior: s.resolution.prior })}</p>` : ''}</div>`;


  const noteColors = ['#e05a5a', '#e0863a', '#e0a838', '#8fce7f', '#35c07f'];
  const maxB = Math.max(1, ...s.notes.buckets.map((b) => b.count), s.notes.noNote);
  const notesHtml = `<div class="dash-card" id="dashNotes"><h3>${tr('stats.notes.title')} ${s.notes.avg != null ? `<span class="muted">${tr('stats.notes.avg', { avg: s.notes.avg })}</span>` : ''}</h3>${dashCap('stats.help.notes')}
    <div class="hbars">
      ${/* `is-zero` retire le `min-width` : à 0, la barre dessinait un moignon coloré de 2 px,
           qui se lit comme « il y en a un peu » alors qu'il n'y en a aucun. */''}
      ${s.notes.buckets.map((b, i) => `<div class="hbar"><span class="hbar-lbl">${b.label}</span><div class="hbar-track"><div class="hbar-fill${b.count ? '' : ' is-zero'}" style="width:${(b.count / maxB) * 100}%;background:${noteColors[i]}"></div></div><span class="hbar-val">${b.count}</span></div>`).join('')}
      <div class="hbar"><span class="hbar-lbl muted">${tr('stats.notes.none')}</span><div class="hbar-track"><div class="hbar-fill${s.notes.noNote ? '' : ' is-zero'}" style="width:${(s.notes.noNote / maxB) * 100}%;background:var(--line)"></div></div><span class="hbar-val">${s.notes.noNote}</span></div>
    </div></div>`;

  // Tendance de la note : l'évolution hebdo, la question « la qualité progresse-t-elle ? ».
  // Défensif : si le serveur ne renvoie pas encore ce champ (version antérieure),
  // le bloc est simplement omis plutôt que de faire planter tout le dashboard.
  const scoreTrend = s.scoreTrend || [];
  const trendHtml = !scoreTrend.length ? '' : `<div class="dash-card"><h3>${tr('stats.trend.title')}</h3>${dashCap('stats.help.trend')}
    <div class="vbars">${scoreTrend.map((w) => w.avg == null
      ? `<div class="vbar vbar-empty" title="${tr('stats.trend.no-data', { week: w.week })}"></div>`
      : `<div class="vbar" title="${tr('stats.trend.tooltip', { week: w.week, avg: w.avg, count: w.count })}"><div class="vbar-fill ${w.avg >= 7 ? 'vf-good' : w.avg >= 4 ? 'vf-mid' : 'vf-bad'}" style="height:${(w.avg / 10) * 100}%"></div><span class="vbar-val">${w.avg}</span></div>`).join('')}</div>
    ${/* Une semaine sans review n'est pas une semaine à zéro : sa date passe en gris pâle et
          le dit avec des mots, plutôt que de laisser une colonne vide se lire comme un creux. */''}
    <div class="vbars-x">${scoreTrend.map((w) => `<span${w.avg == null ? ` class="no-data" title="${esc(tr('stats.trend.no-data', { week: w.week }))}"` : ''}>${w.week.slice(8, 10)}-${w.week.slice(5, 7)}</span>`).join('')}</div></div>`;

  /* LES RETOUCHES — « combien de défauts passent malgré un rapport au vert », avec un chiffre : par
     tranche de note, la part des MR mergées dont une autre MR a réécrit le code dans les N jours. La
     phrase d'en-tête dit sa fenêtre et sa nature de plancher ; le dénominateur exclut les MR mergées
     depuis moins de N jours ; jamais une colonne par auteur. Chaque ligne de la liste est une porte. */
  const fx = s.fixLinks || null;
  const pct = (v) => (v == null ? '—' : `${Number(v).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 })} %`);
  const nombre = (v) => (v == null ? '—' : String(v));
  const joursF = (d) => (d == null ? '—' : tr('stats.cycle.days', { n: d }));
  const ligneFix = (r, libelle) => `<tr><td>${libelle}</td><td>${r.merged}</td><td>${r.touched}</td><td>${r.bug}</td><td>${pct(r.share)}</td><td>${joursF(r.median_days)}</td><td>${nombre(r.median_lines)}</td></tr>`;
  const enteteFix = `<thead><tr><th>${esc(tr('stats.fix.col.tranche'))}</th><th>${esc(tr('stats.fix.col.merged'))}</th><th>${esc(tr('stats.fix.col.touched'))}</th><th>${esc(tr('stats.fix.col.bug'))}</th><th>${esc(tr('stats.fix.col.share'))}</th><th>${esc(tr('stats.fix.col.median-days'))}</th><th>${esc(tr('stats.fix.col.median-lines'))}</th></tr></thead>`;
  const refFix = (p) => (p.fix.id ? `!${p.fix.iid}` : `${String(p.fix.sha || '').slice(0, 7)} · ${tr('stats.fix.list.hotfix')}`);
  const kindFix = (p) => (p.status === 'dismissed' ? tr('mr.fix.dismissed') : p.kind === 'revert' ? tr('mr.fix.signal.revert') : p.kind === 'manual' ? tr('mr.fix.signal.manual') : tr('mr.fix.signal.rewrites'));
  const fixHtml = !fx ? '' : `<div class="dash-card" id="dashFix"><h3>${tr('stats.fix.title')}</h3>${dashLire('stats.fix.question', 'stats.fix.help')}
    ${!fx.enabled ? `<p class="muted">${esc(tr('stats.fix.disabled'))}</p>` : !fx.merged ? `<p class="muted">${esc(tr('stats.fix.empty'))}</p>` : `
    <p class="stats-fix-summary">${esc(tr('stats.fix.summary', {
    merged: fx.merged, touched: fx.touched, bug: fx.bug, window: fx.window,
    share: Number(fx.share || 0).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 }),
    bugShare: Number(fx.bug_share || 0).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 }),
    period: statsJours ? tr('stats.fix.summary-period', { from: fmtDate(new Date(Date.now() - statsJours * 86400000).toISOString()) }) : tr('stats.fix.summary-all'),
  }))}</p>
    <p class="muted dash-floor">${esc(tr('stats.fix.floor'))}${fx.pending ? ` ${esc(tr('stats.fix.pending', { n: fx.pending, count: fx.pending, window: fx.window }))}` : ''}${fx.unscanned ? ` ${esc(tr('stats.fix.unscanned', { n: fx.unscanned, count: fx.unscanned }))}` : ''}</p>
    <h4>${esc(tr('stats.fix.table.title'))}</h4>
    <div class="md-tablewrap"><table class="md-table stats-fix-table">${enteteFix}<tbody>${fx.tranches.map((r) => ligneFix(r, esc(tr(`stats.fix.tranche.${r.tranche}`)))).join('')}</tbody></table></div>
    ${fx.repos.length ? `<details class="stats-fix-repos"><summary>${esc(tr('stats.fix.by-repo'))}</summary>
      <div class="md-tablewrap dash-defile"><table class="md-table">${enteteFix}<tbody>${fx.repos.map((r) => ligneFix(r, `<button type="button" class="stat-porte" data-stat-projet="${esc(r.project)}" data-stat-seg="reviewed" title="${esc(tr('stats.fix.go'))}">${esc(r.project)}</button>`)).join('')}</tbody></table></div></details>` : ''}
    <h4>${esc(tr('stats.fix.list.title'))}</h4>
    ${fx.links.length ? `<div class="md-tablewrap dash-defile"><table class="md-table stats-fix-list"><tbody>${fx.links.map((p) => `<tr>
        <td><button type="button" class="lien-reglage" data-stat-mr="${p.origin.id}" title="${esc(tr('stats.fix.go'))}">!${esc(String(p.origin.iid))}</button> ${esc(p.origin.title)}<div class="muted">${esc(p.origin.project)}${p.origin.note != null ? ` · ${esc(fmtNote10(p.origin.note * 10))}` : ''}</div></td>
        <td>${esc(refFix(p))}<div class="fix-kind">${esc(kindFix(p))}${p.bug_qualified ? ` · ${esc(tr('stats.fix.col.bug'))}` : ''}${p.large ? ` · ${esc(tr('mr.fix.large'))}` : ''}</div></td>
        <td class="stats-top-tok">${esc(joursF(p.days))}</td>
        <td class="muted">${p.lines ? esc(tr('mr.fix.panel.lines', { n: p.lines, files: p.files, count: p.lines })) : ''}</td>
      </tr>`).join('')}</tbody></table></div>` : `<p class="muted">${esc(tr('stats.fix.list.empty'))}</p>`}`}
  </div>`;

  /* A/Stats 3 — LE TAUX DE VERT PAR DÉPÔT. Un verdict se lit une merge request à la fois ;
     « quel dépôt casse le plus ? » n'avait pas de réponse. Les moins verts en tête : c'est
     là qu'il y a quelque chose à faire. */
  const vpd = s.verifsParDepot || [];
  const vpdHtml = `<div class="dash-card" id="dashVerifs"><h3>${tr('stats.verifs.title')}</h3>${dashCap('stats.verifs.help')}
    ${vpd.length ? `<div class="md-tablewrap dash-defile"><table class="md-table"><tbody>${vpd.map((v) => `<tr>
        <td>${esc(v.project)}</td>
        <td class="stats-top-tok">${esc(String(v.taux))} %</td>
        <td class="muted">${esc(tr('stats.verifs.detail', { verts: v.verts, total: v.total }))}</td>
      </tr>`).join('')}</tbody></table></div>`
    : `<p class="muted">${esc(tr('stats.verifs.empty'))}</p>`}</div>`;

  /* LES CONSTATS QUI REVIENNENT — et le geste qui les fait cesser : en faire une règle de
     review, écrite une fois, plutôt que de la retaper dans chaque merge request. */
  const rec = s.recurrents || [];
  const recHtml = `<div class="dash-card"><h3>${tr('stats.recurring.title')}</h3>${dashCap('stats.recurring.help')}
    ${rec.length ? `<div class="md-tablewrap"><table class="md-table"><tbody>${rec.map((r) => `<tr>
        <td>${esc(r.project)}</td>
        <td>${esc(r.title)}<div class="muted stats-rec-files">${r.files.map((f) => `<code>${esc(f)}</code>`).join(' ')}</div></td>
        <td>${esc(tr('stats.recurring.count', { n: r.count, count: r.count }))}</td>
        <td><button type="button" class="btn btn-sm" data-rec-rule="${esc(r.title)}" data-rec-files="${esc(r.files.join(','))}" data-rec-project="${esc(r.project)}">${esc(tr('stats.recurring.rule'))}</button></td>
      </tr>`).join('')}</tbody></table></div>`
    : `<p class="muted">${esc(tr('stats.recurring.empty'))}</p>`}</div>`;

  /* LES MÊMES CONSTATS, TOUS DÉPÔTS CONFONDUS — un constat qui n'atteint 3 dans AUCUN dépôt
     pris seul mais s'y répète collectivement. Pas de fichiers ni de `path_match` proposé (ils
     n'ont pas de préfixe commun entre deux dépôts) : le bouton prépare une règle GLOBALE. */
  const recCross = s.recurrentsCross || [];
  const recCrossHtml = `<div class="dash-card"><h3>${tr('stats.recurring-cross.title')}</h3>${dashCap('stats.recurring-cross.help')}
    ${recCross.length ? `<div class="md-tablewrap"><table class="md-table"><tbody>${recCross.map((r) => `<tr>
        <td>${esc(r.title)}<div class="muted stats-rec-files">${r.projects.map((p) => `<code>${esc(p)}</code>`).join(' ')}</div></td>
        <td>${esc(tr('stats.recurring.count', { n: r.count, count: r.count }))} · ${esc(tr('stats.recurring-cross.repos', { n: r.projects.length, count: r.projects.length }))}</td>
        <td><button type="button" class="btn btn-sm" data-rec-rule="${esc(r.title)}">${esc(tr('stats.recurring.rule'))}</button></td>
      </tr>`).join('')}</tbody></table></div>`
    : `<p class="muted">${esc(tr('stats.recurring-cross.empty'))}</p>`}</div>`;

  /* LES CONSTATS DÉMENTIS, MOTIF PAR MOTIF — le pendant des constats qui reviennent : ce que la review affirme
     à tort, et la règle qui lui évite de le redire. Un motif vu sur UNE seule merge request est le plus souvent
     du bruit : il reste lisible, replié. Le bouton prépare une règle NÉGATIVE. La raison n'y entre que si un HUMAIN l'a écrite (un rejet) : celle du
     contrôleur vient d'un agent qui a lu la MR — elle se lit à côté, elle ne devient pas une consigne de review toute seule. */
  const dem = s.dementis || [];
  const demLigne = (r) => `<tr data-dem-n="${r.count}">
      <td>${esc(r.title)}<div class="muted stats-rec-files">${r.projects.map((x) => `<code>${esc(x)}</code>`).join(' ')} ${r.files.map((f) => `<code>${esc(f)}</code>`).join(' ')}</div>
        ${r.reason ? `<div class="dem-raison">${esc(r.reason)}</div>` : ''}</td>
      <td>${esc(tr('stats.recurring.count', { n: r.count, count: r.count }))}<div class="muted">${[
    r.check ? esc(tr('stats.refuted.src.check', { n: r.check })) : '',
    r.rejected ? esc(r.by ? tr('stats.refuted.src.rejected-by', { n: r.rejected, name: r.by }) : tr('stats.refuted.src.rejected', { n: r.rejected })) : '',
  ].filter(Boolean).join(' · ')}</div></td>
      <td><button type="button" class="lien-reglage" data-stat-mr="${r.mr.id}" title="${esc(tr('stats.fix.go'))}">!${esc(String(r.mr.iid))}</button></td>
      <td><button type="button" class="btn btn-sm" data-rec-rule="${esc(r.title)}" data-rec-content="${esc(tr(r.human && r.reason ? 'stats.refuted.draft' : 'stats.refuted.draft-bare', { title: r.title, reason: r.reason }))}"${r.projects.length === 1 && r.files.length ? ` data-rec-files="${esc(r.files.join(','))}" data-rec-project="${esc(r.projects[0])}"` : ''}>${esc(tr('stats.recurring.rule'))}</button></td>
    </tr>`;
  const demTable = (lignes) => `<div class="md-tablewrap dash-defile"><table class="md-table"><tbody>${lignes.map(demLigne).join('')}</tbody></table></div>`;
  const demFreq = dem.filter((r) => r.count >= 2); const demSeuls = dem.filter((r) => r.count < 2);
  const demHtml = `<div class="dash-card" id="dashDementis"><h3>${tr('stats.refuted.title')}</h3>${dashCap('stats.refuted.help')}
    ${demFreq.length ? demTable(demFreq) : `<p class="muted">${esc(tr(dem.length ? 'stats.refuted.none-twice' : 'stats.refuted.empty'))}</p>`}
    ${demSeuls.length ? `<details class="dem-seuls"><summary>${esc(tr('stats.refuted.once', { n: demSeuls.length, count: demSeuls.length }))}</summary>${demTable(demSeuls)}</details>` : ''}</div>`;

  /* L'ordre est celui des questions : d'abord ce que valent les merge requests, puis ce que vaut la review qui
     les note (le contrôle AVANT les retouches : « invente-t-elle ? » précède « sa note tient-elle ? »), enfin
     les deux listes qui se terminent par un geste. */
  return dashQualiteBref(s)
    + dashSection('notes', `${projHtml}<div class="dash-grid">${notesHtml}${trendHtml}</div>`)
    + dashSection('confiance', dashControleHtml(s.findingsCheck) + demHtml + fixHtml)
    + dashSection('agir', `<div class="dash-grid dash-grid-impair">${vpdHtml}${recHtml}${recCrossHtml}</div>${habitudesCarte()}`);
}


/* L'export et la colonne « dernier commit » se branchent après le rendu : l'un lit le tableau à
   l'écran, l'autre l'alimente depuis la forge, à part et best-effort. */
function dashQualiteBrancher(s) {
  /* L'EXPORT PORTE CE QUI EST À L'ÉCRAN, colonnes comprises : un CSV dont les en-têtes ne sont
     pas ceux du tableau oblige à deviner. Séparateur « ; » et BOM : c'est ce qu'Excel ouvre
     sans poser de question sur une machine française, et ce fichier finit dans Excel. */
  const csvStats = () => {
    const entetes = ['stats.col.project', 'stats.col.reviewed', 'stats.col.pending', 'stats.col.avg',
      'stats.col.worst', 'stats.col.resolution', 'stats.col.trend'].map((k) => tr(k));
    const cellule = (v) => {
      const x = v == null ? '' : String(v);
      return /[";\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
    };
    const lignes = (s.projects || []).map((p) => [p.project, p.reviewed, p.pending || 0,
      p.avg == null ? '' : p.avg, p.worst == null ? '' : p.worst,
      p.resolution && p.resolution.rate != null ? `${p.resolution.rate}%` : '',
      p.trend ? `${p.trend.delta > 0 ? '+' : ''}${p.trend.delta}` : ''].map(cellule).join(';'));
    return `\uFEFF${[entetes.map(cellule).join(';'), ...lignes].join('\n')}\n`;
  };
  onEl($('#statsExport'), 'click', () => {
    telecharger(new Blob([csvStats()], { type: 'text/csv;charset=utf-8' }),
      `mergerie-projets-${new Date().toISOString().slice(0, 10)}.csv`);
  });
  fillDashboardCommits();
  chargerHabitudes();
}

/* Un chiffre du haut mène à sa carte : elle défile en vue et prend le focus (lecteur d'écran, clavier). */
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-qual-go]');
  if (!b) return;
  const carte = document.getElementById(b.dataset.qualGo);
  if (!carte) return;
  carte.setAttribute('tabindex', '-1');
  carte.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  carte.focus({ preventScroll: true });
});

/* LE CONTRÔLE DES CONSTATS — « la review invente-t-elle ? ». Chaque mesure porte sa phrase
   d'explication À CÔTÉ de sa valeur : un taux qu'on ne sait pas lire ne sert à rien, et celui-ci
   se lit facilement de travers (un taux de rejet élevé dit que le contrôle a travaillé, pas qu'il
   est mauvais). Sous 20 constats, la carte prévient que le chiffre est fragile. */
function dashControleHtml(fc) {
  if (!fc) return '';
  const pct = dashPct;
  if (!fc.total) {
    return `<div class="dash-card" id="dashControle"><h3>${esc(tr('stats.check.title'))}</h3>${dashLire('stats.check.question', 'stats.check.help')}
      <p class="muted">${esc(tr(fc.unverified ? 'stats.check.empty-unverified' : 'stats.check.empty', { n: fc.unverified, count: fc.unverified }))}</p></div>`;
  }
  /* LA CARTE SE LIT EN TROIS COUPS D'ŒIL. Six lignes portant chacune trois phrases d'explication ne se
     lisaient pas : on cherchait le chiffre dans le texte. Désormais —
     1. UNE BARRE : les constats contrôlés se partagent en trois issues qui font 100 % (démentis, incertains,
        confirmés), et la barre le montre avant qu'on lise un nombre ;
     2. UNE LIGNE PAR ISSUE : nom, part, puis une demi-phrase ; les deux cas à relire (démentis mais gardés,
        contrôles inaboutis) n'apparaissent que s'il y en a ;
     3. TROIS PETITS TABLEAUX côte à côte : où la review se trompe — par gravité, par agent, par dépôt.
     Les définitions complètes restent, repliées sous « Comment lire ces chiffres ». */
  const nb = (n) => tr('stats.check.of', { n, total: fc.total, count: n });
  const ligne = (cle, valeur, debut, cls = '') => `<div class="check-mesure ${cls}" data-check-mesure="${cle}">
      <span class="check-nom">${cls.includes('is-sous') ? '' : `<i class="check-point" aria-hidden="true"></i>`}${esc(tr(`stats.check.m.${cle}`))}</span>
      <span class="check-val">${esc(valeur)}</span>
      <span class="check-dit">${esc(debut ? `${debut} — ` : '')}${esc(tr(`stats.check.m.${cle}.court`))}</span></div>`;
  const parts = [['rejected', fc.refuted, fc.rate.rejected], ['uncertain', fc.uncertain, fc.rate.uncertain], ['confirmed', fc.confirmed, fc.rate.confirmed]];
  const barre = `<div class="check-barre" role="img" aria-label="${esc(parts.map(([cle, , p]) => `${tr(`stats.check.m.${cle}`)} ${pct(p)}`).join(', '))}">
      ${parts.filter(([, n]) => n > 0).map(([cle, n]) => `<span class="check-part is-${cle}" style="flex-grow:${n}"></span>`).join('')}</div>`;
  const mesures = `<div class="check-mesures">
      ${ligne('rejected', pct(fc.rate.rejected), nb(fc.refuted), 'is-rejected')}
      ${fc.refutedMech ? ligne('mechanical', pct(fc.rate.mechanical), nb(fc.refutedMech), 'is-sous') : ''}
      ${ligne('uncertain', pct(fc.rate.uncertain), nb(fc.uncertain), 'is-uncertain')}
      ${ligne('confirmed', pct(fc.rate.confirmed), nb(fc.confirmed), 'is-confirmed')}
    </div>`;
  const aRelire = [
    fc.kept ? ligne('kept', String(fc.kept), '', 'is-relire') : '',
    fc.unverified ? ligne('unverified', String(fc.unverified), tr('stats.check.passes', { n: fc.passes, count: fc.passes }), 'is-relire') : '',
  ].join('');
  const tableau = (cle, entetes, lignes) => (lignes.length ? `<div class="check-coupe"><h4>${esc(tr(`stats.check.${cle}.title`))}</h4><p class="muted dash-floor">${esc(tr(`stats.check.${cle}.court`))}</p>
    <div class="md-tablewrap dash-defile"><table class="md-table"><thead><tr>${entetes.map((e) => `<th>${esc(tr(e))}</th>`).join('')}</tr></thead><tbody>${lignes.join('')}</tbody></table></div></div>` : '');
  const sev = tableau('sev', ['stats.check.col.severity', 'stats.check.col.total', 'stats.check.col.refuted', 'stats.check.col.rate'],
    fc.bySeverity.map((r) => `<tr><td>${esc(tr(`sev.${r.severity}`))}</td><td>${r.total}</td><td>${r.refuted}</td><td>${pct(r.rate)}</td></tr>`));
  const agents = tableau('agent', ['stats.check.col.agent', 'stats.check.col.total', 'stats.check.col.refuted', 'stats.check.col.rate', 'stats.check.col.uncertain'],
    fc.byAgent.map((r) => `<tr><td><code>${esc(r.agent)}</code></td><td>${r.total}</td><td>${r.refuted}</td><td>${pct(r.rate)}</td><td>${pct(r.uncertainRate)}</td></tr>`));
  const projets = tableau('project', ['stats.check.col.project', 'stats.check.col.total', 'stats.check.col.refuted', 'stats.check.col.rate'],
    fc.byProject.map((r) => `<tr><td>${esc(r.project)}</td><td>${r.total}</td><td>${r.refuted}</td><td>${pct(r.rate)}</td></tr>`));
  const definitions = `<dl class="check-defs">${['rejected', 'mechanical', 'uncertain', 'confirmed', 'kept', 'unverified'].map((cle) => `<dt>${esc(tr(`stats.check.m.${cle}`))}</dt><dd data-check-def="${cle}">${esc(tr(`stats.check.m.${cle}.help`))}</dd>`).join('')}
    ${['sev', 'agent', 'project'].map((cle) => `<dt>${esc(tr(`stats.check.${cle}.title`))}</dt><dd data-check-def="${cle}">${esc(tr(`stats.check.${cle}.help`))}</dd>`).join('')}</dl>`;
  return `<div class="dash-card" id="dashControle"><h3>${esc(tr('stats.check.title'))}</h3>${dashLire('stats.check.question', 'stats.check.help', definitions)}
    <p class="check-base">${esc(tr('stats.check.base', { n: fc.total, count: fc.total }))} ${esc(tr('stats.check.base-reviews', { n: fc.passes, count: fc.passes }))}${fc.total < 20 ? ` <span class="muted" data-check-fragile>— ${esc(tr('stats.check.fragile'))}</span>` : ''}</p>
    ${barre}${mesures}
    ${aRelire ? `<h4>${esc(tr('stats.check.relire'))}</h4><div class="check-mesures">${aRelire}</div>` : ''}
    ${sev || agents || projets ? `<h4 class="check-ou">${esc(tr('stats.check.ou'))}</h4><div class="check-coupes">${sev}${agents}${projets}</div>` : ''}</div>`;
}
