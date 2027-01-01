'use strict';
/* Statistiques → Qualité : « Habitudes », les constats rapprochés par le sens — un appel IA, sur clic. */
/* La carte se lit À PART du reste de la section : elle se redessine seule quand la recherche aboutit, sans recalculer
   les statistiques ni replier ce qu'on lisait à côté. */
const habitudesCarte = () => `<div class="dash-card" id="dashHabitudes"><h3>${esc(tr('stats.habits.title'))}</h3>${dashCap('stats.habits.help')}
    <div data-habits-corps>${skeleton(1)}</div></div>`;
let habitudesTimer = null;

function habitudesLigne(g) {
  /* UN SEUL DÉPÔT : la règle proposée s'y limite, au dossier commun s'il y en a un. Plusieurs : elle vaut partout. */
  const seul = g.projects.length === 1;
  const dossier = seul && motifDepuisFichiers(g.files).endsWith('/**');
  return `<tr data-habit>
      <td><strong>${esc(g.title)}</strong>
        <div class="dem-raison">${esc(g.rule)}</div>
        <div class="muted stats-rec-files">${g.projects.map((p) => `<code>${esc(p)}</code>`).join(' ')}</div>
        <details class="dem-seuls"><summary>${esc(tr('stats.habits.examples', { n: g.examples.length, count: g.examples.length }))}</summary><ul>${g.examples.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details></td>
      <td>${esc(tr('stats.recurring.count', { n: g.count, count: g.count }))}</td>
      <td><button type="button" class="btn btn-sm" data-rec-rule="${esc(g.title)}" data-rec-content="${esc(g.rule)}"${dossier ? ` data-rec-files="${esc(g.files.join(','))}"` : ''}${seul ? ` data-rec-project="${esc(g.projects[0])}" data-rec-limite="1"` : ''}>${esc(tr('stats.recurring.rule'))}</button></td>
    </tr>`;
}

function habitudesCorps(d) {
  if (d.running) return `<p class="muted habitudes-cours"><span class="spinner"></span> ${esc(tr('stats.habits.running'))}</p>`;
  const r = d.run;
  const bouton = d.enough
    ? `<button type="button" class="btn btn-sm" id="habitsRun" title="${esc(tr('stats.habits.run-title'))}">${svgIco('bot')}${esc(tr(r ? 'stats.habits.again' : 'stats.habits.run'))}</button>`
    : `<p class="muted">${esc(tr('stats.habits.not-enough'))}</p>`;
  const erreur = d.job && d.job.status === 'error' ? `<p class="err">${esc(tr('stats.habits.failed', { message: d.job.message || '' }))}</p>` : '';
  if (!r) return erreur + bouton;
  const portee = r.total > r.n ? tr('stats.habits.scope-cut', { when: fmtDate(r.at), n: r.n, total: r.total }) : tr('stats.habits.scope', { when: fmtDate(r.at), n: r.n, count: r.n });
  return `${erreur}${r.groups.length
    ? `<div class="md-tablewrap dash-defile"><table class="md-table"><tbody>${r.groups.map(habitudesLigne).join('')}</tbody></table></div>`
    : `<p class="muted">${esc(tr('stats.habits.none'))}</p>`}
    <div class="habitudes-pied"><span class="muted">${esc(portee)}</span>${bouton}</div>`;
}

async function chargerHabitudes() {
  clearTimeout(habitudesTimer);
  const projet = statsProjet;
  const corps = () => (projet === statsProjet ? $('#dashHabitudes [data-habits-corps]') : null);
  if (!corps()) return;
  let d;
  try { d = await api(`/habitudes${projet ? `?project=${encodeURIComponent(projet)}` : ''}`); } catch (e) {
    if (corps()) corps().innerHTML = errorBox(e.message);
    return;
  }
  const el = corps();
  if (!el) return;
  el.innerHTML = habitudesCorps(d);
  if (d.running) { clearTimeout(habitudesTimer); habitudesTimer = setTimeout(chargerHabitudes, 2000); return; }
  onEl($('#habitsRun'), 'click', () => ouvrirHabitudes(projet));
}

/* AVANT DE PARTIR : ce que l'IA recevra, en entier. La consigne s'ajuste ; le reste (format de réponse, constats) se lit. */
const habitudesDemande = { projet: '', origine: '' };
async function ouvrirHabitudes(projet) {
  let d;
  try { d = await busy($('#habitsRun'), () => api(`/habitudes/prompt${projet ? `?project=${encodeURIComponent(projet)}` : ''}`)); } catch (e) {
    toast(explainError(e.message), true);
    return;
  }
  Object.assign(habitudesDemande, { projet, origine: d.origine });
  $('#habitsIntro').textContent = tr('stats.habits.modal.intro', { n: d.n, count: d.n, scope: projet || tr('stats.period.all-projects'), tokens: fmtNum(d.tokens) });
  $('#habitsConsigne').value = d.consigne;
  $('#habitsReste').textContent = [d.avant, tr('stats.habits.modal.here'), d.apres].filter(Boolean).join('\n\n');
  $('#habitsModal').hidden = false;
  $('#habitsConsigne').focus();
  $('#habitsConsigne').setSelectionRange(0, 0);
  $('#habitsConsigne').scrollTop = 0;
  $('#habitsReste').scrollTop = 0;
}
const fermerHabitudes = () => { $('#habitsModal').hidden = true; };
$('#habitsCancel').addEventListener('click', fermerHabitudes);
fermerAuFond('#habitsModal', fermerHabitudes);
$('#habitsReset').addEventListener('click', () => { $('#habitsConsigne').value = habitudesDemande.origine; });
$('#habitsGo').addEventListener('click', async (e) => {
  try {
    await busy(e.currentTarget, () => api('/habitudes', { method: 'POST', body: { project: habitudesDemande.projet, consigne: $('#habitsConsigne').value } }));
  } catch (err) { toast(explainError(err.message), true); return; }
  fermerHabitudes();
  refreshStatus();
  await chargerHabitudes();
});
