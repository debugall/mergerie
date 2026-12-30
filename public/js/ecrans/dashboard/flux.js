'use strict';
/* Statistiques → Flux : reviews par semaine, délai de cycle, sessions de dev, opérations Git. */
/* ---------- Flux ----------
   « Qu'est-ce qui passe, et à quelle vitesse ? » Ce qui se compte et se date : le volume de
   passes, le temps qu'une merge request met à traverser, ce que les sessions ont produit, ce que
   git a fait. Le tableau « Par projet » (notes, résolution, tendance) vit dans Qualité. */
function dashFluxHtml(s) {
  const maxW = Math.max(1, ...s.weekly.map((w) => w.count));
  const weeklyHtml = `<div class="dash-card"><h3>${tr('stats.weekly.title')}</h3>${dashCap('stats.help.weekly')}
    <div class="vbars">${s.weekly.map((w) => `<div class="vbar" title="${tr('stats.weekly.tooltip', { week: w.week, count: w.count })}"><div class="vbar-fill${w.count ? '' : ' is-zero'}" style="height:${(w.count / maxW) * 100}%"></div><span class="vbar-val">${w.count || ''}</span></div>`).join('')}</div>
    <div class="vbars-x">${s.weekly.map((w) => `<span>${w.week.slice(8, 10)}-${w.week.slice(5, 7)}</span>`).join('')}</div></div>`;

  const t = s.tasks;
  const devHtml = `<div class="dash-card"><h3>${tr('stats.dev.title')}</h3>${dashCap('stats.help.dev')}<div class="stat-row">
    ${dashTile(tr('stats.dev.tasks'), t.total)}
    ${dashTile(tr('stats.dev.mr-created'), t.mrCreated, 'accent')}
    ${dashTile(tr('stats.dev.mr-merged'), t.mrMerged, 'green')}
    ${dashTile(tr('stats.dev.comments'), s.commentsPosted)}
  </div></div>`;

  /* A37 — LE DÉLAI DE CYCLE : combien de temps une merge request met à passer, et OÙ le temps
     part — avant la première review, ou après. C'est la seule mesure qui répond à « est-ce que
     l'outil me fait aller plus vite ? », et les trois dates étaient en base depuis toujours.
     Médiane, et seulement sur les MR ALLÉES AU BOUT : une moyenne se fait emporter par la MR
     oubliée trois mois, et compter les MR encore ouvertes ferait baisser le chiffre à chaque
     nouvelle arrivée. */
  const cyc = s.cycle;
  const dureeH = (h) => (h == null ? '—' : (h < 48 ? tr('stats.cycle.hours', { n: Math.round(h) }) : tr('stats.cycle.days', { n: Math.round(h / 24 * 10) / 10 })));
  const cycHtml = !cyc ? '' : `<div class="dash-card"><h3>${tr('stats.cycle.title')}</h3>${dashCap('stats.cycle.help')}
    <div class="stat-row">
      ${dashTile(tr('stats.cycle.total'), dureeH(cyc.total_h), 'accent')}
      ${dashTile(tr('stats.cycle.to-review'), dureeH(cyc.to_review_h))}
      ${dashTile(tr('stats.cycle.to-merge'), dureeH(cyc.to_merge_h))}
    </div>
    <p class="muted">${esc(tr('stats.cycle.count', { n: cyc.n, count: cyc.n }))}</p>
    ${(cyc.projets || []).length > 1 ? `<div class="md-tablewrap dash-defile"><table class="md-table"><thead><tr>
        <th>${esc(tr('stats.col.project'))}</th><th>${esc(tr('stats.cycle.total'))}</th>
        <th>${esc(tr('stats.cycle.to-review'))}</th><th>${esc(tr('stats.cycle.to-merge'))}</th><th>${esc(tr('stats.cycle.n'))}</th></tr></thead>
      <tbody>${cyc.projets.map((p) => `<tr><td>${esc(p.project)}</td><td>${esc(dureeH(p.total_h))}</td>
        <td>${esc(dureeH(p.to_review_h))}</td><td>${esc(dureeH(p.to_merge_h))}</td><td>${p.n}</td></tr>`).join('')}</tbody></table></div>` : ''}
  </div>`;

  /* B14 — CE QUE GIT A FAIT. La dernière table de trace que cet écran ignorait. On montre le
     volume par action ET les échecs : c'est le rapport entre les deux qui apprend quelque
     chose — supprimer trente branches sans un échec est une routine saine, dix suppressions
     dont quatre refusées disent qu'on vise des branches protégées. Chaque ligne mène à
     l'historique, filtré sur son action. */
  const go = s.gitOps || { total: 0, errors: 0, byAction: [] };
  const goHtml = `<div class="dash-card"><h3>${tr('stats.gitops.title')}</h3>${dashCap('stats.gitops.help')}
    ${go.total ? `<p class="muted">${esc(tr('stats.gitops.total', { n: go.total, count: go.total }))}${go.errors ? ` · ${esc(tr('stats.gitops.errors', { n: go.errors, count: go.errors }))}` : ''}</p>
      <div class="md-tablewrap"><table class="md-table"><tbody>${go.byAction.map((a) => `<tr>
        <td>${esc(GIT_ACTION_LABEL()[a.action] || a.action)}</td>
        <td class="stats-top-tok">${esc(String(a.n))}</td>
        <td class="muted">${a.errors ? esc(tr('stats.gitops.errors', { n: a.errors, count: a.errors })) : ''}</td>
      </tr>`).join('')}</tbody></table></div>`
    : `<p class="muted">${esc(tr('stats.gitops.empty'))}</p>`}</div>`;


  return `<div class="dash-grid">${weeklyHtml}${cycHtml}</div><div class="dash-grid">${devHtml}${goHtml}</div>`;
}
