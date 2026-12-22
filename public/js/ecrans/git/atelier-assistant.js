'use strict';
/* Git · Dépôt local → ASSISTANT : un prompt, et l'agent travaille DANS ce dossier.
 *
 * Pas un nouveau moteur : une session « hors dépôt » sur ce seul dossier, sans git (ni branche, ni commit, ni push).
 * Le premier prompt la crée et la lance ; les suivants sont des SUIVIS de la même session — l'agent garde le contexte
 * de la conversation. Elle apparaît aussi dans Sessions, comme toute session hors dépôt.
 *
 * Pendant qu'il travaille, le journal du job défile ici ; à la fin, la réponse s'ajoute au fil et l'en-tête du dépôt
 * se relit : ce qu'il a changé est dans Modifications, à relire, commiter ou annuler avec les gestes habituels.
 *
 * La conversation de chaque dossier est retenue dans ce navigateur (son id, le job en cours, et le texte tapé à chaque
 * tour — la passe garde, elle, le prompt CADRÉ envoyé à l'agent). « Nouvelle conversation » l'oublie ici seulement. */
const ATL_IA = { taskId: null, jobId: null, tours: [], direct: [], apres: 0, brouillon: '', minuteur: null, jeton: 0, envoi: false };
const ATL_IA_TOURS_MAX = 20;

const atlIaCle = () => `${ATL.rootId}:${ATL.projet}`;
function atlIaMemo() { return (atlMemo().assistant || {})[atlIaCle()] || {}; }
function atlIaRetenir(patch) {
  const tous = { ...(atlMemo().assistant || {}) };
  const v = patch === null ? null : { ...atlIaMemo(), ...patch };
  if (v) tous[atlIaCle()] = v; else delete tous[atlIaCle()];
  atlMemoriser({ assistant: tous });
}

function atlIaArreterSuivi() { if (ATL_IA.minuteur) { clearTimeout(ATL_IA.minuteur); ATL_IA.minuteur = null; } }

async function atlIaRendre() {
  const grille = $('#atlGrille'); if (!grille) return;
  const chemin = (ATL.etat && ATL.etat.path) || '';
  grille.innerHTML = `<div class="atl-ia" id="atlIa">
      <div class="atl-ia-barre">
        <p class="muted atl-ia-note">${esc(tr('git.atelier.ia.note', { path: chemin }))}</p>
        <button type="button" class="btn btn-sm" id="atlIaNouvelle">${svgIco('plus')}<span>${esc(tr('git.atelier.ia.new'))}</span></button>
      </div>
      <div class="atl-ia-fil" id="atlIaFil" aria-live="polite">${skeleton(2)}</div>
      <form class="atl-ia-saisie" id="atlIaForm">
        <textarea id="atlIaPrompt" rows="3" placeholder="${esc(tr('git.atelier.ia.placeholder'))}" aria-label="${esc(tr('git.atelier.ia.placeholder'))}">${esc(ATL_IA.brouillon)}</textarea>
        <div class="atl-ia-gestes">
          <span class="muted atl-ia-astuce">${esc(tr('git.atelier.ia.hint'))}</span>
          <button type="button" class="btn btn-sm btn-danger" id="atlIaStop" hidden>${svgIco('close')}<span>${esc(tr('git.atelier.ia.stop'))}</span></button>
          <button type="submit" class="btn btn-sm btn-primary" id="atlIaEnvoyer">${svgIco('play')}<span>${esc(tr('git.atelier.ia.send'))}</span></button>
        </div>
      </form>
    </div>`;
  await atlIaCharger();
}

/* La conversation retenue pour ce dossier : la session existe toujours et vise bien CE dossier, ses tours (passes),
   et le job s'il tourne encore. Sinon on repart d'un fil vide. */
async function atlIaCharger() {
  const jeton = ++ATL_IA.jeton;
  const m = atlIaMemo();
  ATL_IA.taskId = null; ATL_IA.tours = [];
  if (m.task) {
    try {
      const lt = (await api(`/local-tasks/${m.task}`)).task;
      const d = (lt.dirs || [])[0];
      if (d && d.path === ATL.etat.path) {
        ATL_IA.taskId = lt.id;
        ATL_IA.tours = await atlIaTours(lt, d, m.textes || {});
      }
    } catch { /* supprimée depuis : on l'oublie */ }
    if (jeton !== ATL_IA.jeton) return;
    if (!ATL_IA.taskId) atlIaRetenir(null);
  }
  const job = ATL_IA.taskId && m.job ? m.job : null;
  if (job !== ATL_IA.jobId || !job) { ATL_IA.direct = []; ATL_IA.apres = 0; ATL_IA.enAttente = job ? (m.textes || {})[(ATL_IA.tours.at(-1) || { n: 0 }).n + 1] || '' : ''; }
  ATL_IA.jobId = job;
  atlIaDessiner();
  if (ATL_IA.jobId) atlIaSuivre(ATL_IA.jobId, { reprise: true });
}

// Les derniers tours : ce que l'utilisateur a tapé (retenu ici ; sinon le prompt de la session pour le premier), et la réponse.
async function atlIaTours(lt, d, textes) {
  const liste = (await api(`/local-tasks/${lt.id}/dirs/${d.id}/passes`)).passes || [];
  const recents = liste.slice(-ATL_IA_TOURS_MAX);
  const lus = await Promise.all(recents.map((p) => api(`/local-tasks/${lt.id}/dirs/${d.id}/passes?n=${p.n}`).then((r) => r.current).catch(() => null)));
  return recents.map((p, i) => ({
    n: p.n,
    moi: textes[p.n] || (p.n === 1 ? lt.prompt : ''),
    envoye: p.prompt || '',
    reponse: (lus[i] && lus[i].output) || '',
  }));
}

function atlIaDessiner() {
  const fil = $('#atlIaFil'); if (!fil) return;
  const tours = ATL_IA.tours.map((t) => `<div class="atl-ia-tour" data-n="${t.n}">
      ${t.moi ? `<div class="atl-ia-moi">${esc(t.moi)}</div>`
        : `<details class="atl-ia-envoye"><summary>${esc(tr('git.atelier.ia.sent'))}</summary><pre>${esc(t.envoye)}</pre></details>`}
      <div class="atl-ia-rep md-body">${mdToHtml(t.reponse, IA)}</div>
    </div>`).join('');
  const encours = ATL_IA.jobId ? `<div class="atl-ia-tour is-encours">
      ${ATL_IA.enAttente ? `<div class="atl-ia-moi">${esc(ATL_IA.enAttente)}</div>` : ''}
      <pre class="atl-ia-direct" id="atlIaDirect">${esc(ATL_IA.direct.join('\n'))}</pre>
      <div class="muted atl-ia-attente">${esc(tr('git.atelier.ia.working'))}</div>
    </div>` : '';
  fil.innerHTML = tours || encours ? tours + encours : `<p class="muted atl-vide">${esc(tr('git.atelier.ia.empty'))}</p>`;
  fil.scrollTop = fil.scrollHeight;
  const occupe = !!ATL_IA.jobId || ATL_IA.envoi;
  if ($('#atlIaStop')) $('#atlIaStop').hidden = !ATL_IA.jobId;
  if ($('#atlIaEnvoyer')) $('#atlIaEnvoyer').disabled = occupe;
  if ($('#atlIaNouvelle')) $('#atlIaNouvelle').disabled = occupe || !ATL_IA.taskId;
}

/* Le job : ses lignes défilent dans le tour en cours (relues par `after`, jamais deux fois), jusqu'à son terme. Puis
   le fil se relit (la réponse est une passe) et l'en-tête du dépôt aussi (Modifications). */
async function atlIaSuivre(jobId, { reprise = false } = {}) {
  atlIaArreterSuivi();
  if (!reprise) { ATL_IA.direct = []; ATL_IA.apres = 0; }
  let d;
  try { d = await api(`/jobs/${jobId}/log?after=${ATL_IA.apres}`); }
  catch { d = null; }
  if (ATL_IA.jobId !== jobId) return;                // conversation changée entre-temps
  if (d) {
    for (const l of d.lines || []) ATL_IA.direct.push(l.text);
    if ((d.lines || []).length) ATL_IA.apres = d.lines[d.lines.length - 1].id;
    if (ATL_IA.direct.length > 400) ATL_IA.direct = ATL_IA.direct.slice(-400);
    const pre = $('#atlIaDirect');
    if (pre) { pre.textContent = ATL_IA.direct.join('\n'); pre.scrollTop = pre.scrollHeight; }
  }
  if (!d || ['done', 'error', 'stopped'].includes(d.status)) {
    ATL_IA.jobId = null; ATL_IA.enAttente = ''; ATL_IA.direct = []; ATL_IA.apres = 0;
    atlIaRetenir({ job: null });
    if (d && d.status === 'error') toast(tr('git.atelier.ia.failed'), true);
    atlCharger({ silencieux: true });               // redessine l'onglet, qui relit le fil
    return;
  }
  ATL_IA.minuteur = setTimeout(() => atlIaSuivre(jobId, { reprise: true }), 1000);
}

async function atlIaEnvoyer() {
  const champ = $('#atlIaPrompt'); if (!champ) return;
  const texte = champ.value.trim();
  if (!texte || ATL_IA.jobId || ATL_IA.envoi) return;
  ATL_IA.envoi = true; atlIaDessiner();
  let job; let taskId = ATL_IA.taskId;
  try {
    if (!taskId) {
      const lt = await api('/local-tasks', { method: 'POST', body: { prompt: texte, dirs: [ATL.etat.path], label: tr('git.atelier.ia.label', { name: ATL.projet }), origine: 'assistant' } });
      taskId = lt.id;
      atlIaRetenir({ task: taskId, textes: {} });
      job = await api(`/local-tasks/${taskId}/run`, { method: 'POST', body: {} });
    } else {
      job = await api(`/local-tasks/${taskId}/followup`, { method: 'POST', body: { instruction: texte } });
    }
  } catch (e) {
    ATL_IA.envoi = false; atlIaDessiner();
    toast(explainError(e.message), true);
    return;
  }
  // Le texte tapé, sous le numéro de la passe qu'il va produire : le fil le montre plutôt que le prompt cadré.
  const n = (ATL_IA.tours.length ? ATL_IA.tours[ATL_IA.tours.length - 1].n : 0) + 1;
  const m = atlIaMemo();
  atlIaRetenir({ task: taskId, job: job.id, textes: { ...(m.textes || {}), [n]: texte } });
  ATL_IA.taskId = taskId; ATL_IA.jobId = job.id; ATL_IA.enAttente = texte; ATL_IA.envoi = false;
  ATL_IA.brouillon = ''; champ.value = '';
  ATL_IA.direct = []; ATL_IA.apres = 0;
  atlIaDessiner();
  atlIaSuivre(job.id, { reprise: true });
}

async function atlIaStop(btn) {
  if (!ATL_IA.jobId) return;
  // Déjà fini quand on clique : « rien à arrêter » (409) n'est pas une erreur, le suivi verra la fin.
  try { await busy(btn, () => api(`/jobs/${ATL_IA.jobId}/stop`, { method: 'POST', body: {} })); }
  catch (e) { if (!/409|rien|nothing/i.test(String(e.message))) toast(explainError(e.message), true); }
}

async function atlIaNouvelle() {
  if (ATL_IA.jobId || !ATL_IA.taskId) return;
  if (!await confirmDialog({ title: tr('git.atelier.ia.new'), text: tr('git.atelier.ia.new-text'), confirmLabel: tr('git.atelier.ia.new'), danger: false })) return;
  atlIaRetenir(null);
  ATL_IA.taskId = null; ATL_IA.tours = [];
  atlIaDessiner();
  if ($('#atlIaPrompt')) $('#atlIaPrompt').focus();
}

$('#atlCorps') && $('#atlCorps').addEventListener('submit', (e) => {
  if (e.target.id !== 'atlIaForm') return;
  e.preventDefault();
  atlIaEnvoyer();
});
$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('#atlIa button'); if (!b) return;
  if (b.id === 'atlIaStop') atlIaStop(b);
  else if (b.id === 'atlIaNouvelle') atlIaNouvelle();
});
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => { if (e.target.id === 'atlIaPrompt') ATL_IA.brouillon = e.target.value; });
$('#atlCorps') && $('#atlCorps').addEventListener('keydown', (e) => {
  if (e.target.id === 'atlIaPrompt' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); atlIaEnvoyer(); }
});
