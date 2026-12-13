'use strict';
/* LA JAUGE DU CONTEXTE DE L'AGENT, sur la ligne d'un projet ou d'un dossier.
   Ce que pèse la session d'agent au dernier tour, et sa limite quand le backend la donne
   (`agent/contexte.js`, gardé avec le handle de ce poste). C'est ce qui dit quand compacter :
   orange à 70 %, rouge à 90 %. Sans mesure — une passe d'avant la jauge, un backend qui ne dit
   rien —, pas de jauge : un chiffre deviné serait pire que rien. */

const tokensCourts = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M`
  : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function jaugeContexteHtml(u) {
  const n = Number(u && u.context_tokens);
  if (!n) return '';
  const lim = Number(u.context_limit) || 0;
  const pct = lim ? Math.min(100, Math.round((n / lim) * 100)) : null;
  const niveau = pct == null ? '' : (pct >= 90 ? ' is-plein' : (pct >= 70 ? ' is-haut' : ''));
  const titre = tr(lim ? 'task.context.title' : 'task.context.title-nolimit', {
    tokens: fmtNum(n), limit: fmtNum(lim), pct, model: u.context_model || '?',
    when: u.context_at ? fmtDateTime(u.context_at) : '?',
  });
  return `<span class="tag jauge-contexte${niveau}" title="${esc(titre)}"${pct == null ? '' : ` style="--p:${pct}%"`}>`
    + `<span class="jauge-contexte-barre" aria-hidden="true"></span>`
    + `${esc(tr(lim ? 'task.context.label' : 'task.context.label-nolimit', { tokens: tokensCourts(n), limit: tokensCourts(lim), pct }))}</span>`;
}
