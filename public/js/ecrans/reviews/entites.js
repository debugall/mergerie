'use strict';
/* L'onglet « Entités » du rapport : la carte calculée par sem avant la review (`review/entites.js`)
   — ce que la MR change fonction par fonction, qui l'appelle hors du diff, quels tests l'atteignent.
   Un fichier cité s'ouvre dans la visionneuse, à sa ligne. */
function entitesHtml(carte, mrId) {
  /* Carte VIDE ≠ « aucun appelant » : sem n'a trouvé aucune fonction de code modifiée — tests, doc,
     config, OU un langage qu'il ne lit pas. On ne choisit pas entre les causes, on n'en affirme aucune. */
  if (!carte || !(carte.entities || []).length) return `<p class="muted">${esc(tr('report.entities.empty'))}</p>`;
  const s = carte.summary || {};
  const lien = (file, line, texte) => `<button type="button" class="rev-ent-lien" data-ent-file="${esc(file)}" data-ent-line="${Number(line) || 0}">${esc(texte)}</button>`;
  const ent = (e) => {
    const lignes = e.lines && e.lines[0] ? `:${e.lines[0]}` : '';
    const ancien = e.old_name && e.old_name !== e.name ? ` <span class="muted">(${esc(tr('report.entities.was', { name: e.old_name }))})</span>` : '';
    let corps = '';
    if (!e.analysed) corps = `<p class="muted">${esc(tr('report.entities.not-analysed'))}</p>`;
    else {
      corps += e.callers_outside_total
        ? `<div class="rev-ent-bloc"><span class="rev-ent-etiq">${esc(tr('report.entities.callers'))} (${e.callers_outside_total})</span><ul>${e.callers_outside.map((c) => `<li><code>${esc(c.name)}</code> — ${lien(c.file, c.line, `${c.file}${c.line ? `:${c.line}` : ''}`)}</li>`).join('')}${e.callers_outside_total > e.callers_outside.length ? `<li class="muted">+${e.callers_outside_total - e.callers_outside.length}</li>` : ''}</ul></div>`
        : `<p class="muted">${esc(tr('report.entities.no-callers'))}</p>`;
      if (!e.callers_complete && e.possible_callers) corps += `<p class="muted">${esc(tr('report.entities.possible', { n: e.possible_callers }))}</p>`;
      corps += e.tests_total
        ? `<div class="rev-ent-bloc"><span class="rev-ent-etiq">${esc(tr('report.entities.tests'))} (${e.tests_total})</span><ul>${e.tests.map((x) => `<li>${lien(x.file, 0, x.name || x.file)}</li>`).join('')}</ul></div>`
        : `<p class="rev-ent-sans-test">${esc(tr('report.entities.no-test'))}</p>`;
    }
    return `<div class="rev-ent${e.callers_outside_total ? ' rev-ent-appelee' : ''}">
      <div class="rev-ent-tete"><span class="badge">${esc(e.type)}</span> <code>${esc(e.name)}</code> <span class="muted">${esc(e.change)}</span>${ancien}
        ${lien(e.file, e.lines && e.lines[0], `${e.file}${lignes}`)}</div>
      ${corps}
    </div>`;
  };
  const plage = carte.base && carte.head && carte.base !== 'demo'
    ? `<p class="muted rev-ent-plage">${esc(tr('report.entities.range', { base: String(carte.base).slice(0, 8), head: String(carte.head).slice(0, 8) }))}</p>` : '';
  return `<div class="rev-entites" data-ent-mr="${Number(mrId) || 0}">
    <p class="rev-ent-resume">${esc(tr('report.entities.summary', { n: s.entities || 0, callers: s.outside_callers || 0, untested: s.untested || 0 }))}</p>
    ${plage}
    ${carte.entities.map(ent).join('')}
    ${carte.truncated ? `<p class="muted">${esc(tr('report.entities.truncated', { n: carte.truncated }))}</p>` : ''}
  </div>`;
}

/* Le texte copié par « Copier » sur cet onglet : une ligne par entité, ses appelants hors diff. */
function entitesTexte(carte) {
  if (!carte || !(carte.entities || []).length) return tr('report.entities.empty');
  return ((carte && carte.entities) || []).map((e) => `${e.type} ${e.name} — ${e.file}${e.lines && e.lines[0] ? `:${e.lines[0]}` : ''}`
    + e.callers_outside.map((c) => `\n  ← ${c.name} — ${c.file}${c.line ? `:${c.line}` : ''}`).join('')).join('\n');
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('.rev-entites [data-ent-file]');
  if (!b) return;
  const mrId = Number(b.closest('.rev-entites').dataset.entMr);
  if (!mrId) return;
  await openSplit(mrId);
  allerAuCode(b.dataset.entFile, Number(b.dataset.entLine) || 0);
});
