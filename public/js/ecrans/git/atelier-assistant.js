'use strict';
/* Git · Dépôt local → ASSISTANT : un prompt, et l'agent travaille DANS ce dossier.
 *
 * UN PROMPT LIBRE ET SA RÉPONSE — une question sur le code, une modification à faire, n'importe quoi. Ce n'est PAS une
 * session de codage : elle emprunte le moteur des sessions « hors dépôt » (un dossier, sans branche, ni commit, ni
 * push) pour ses suivis, son journal et son arrêt, mais ne paraît NI dans Sessions NI dans ce qui les compte (attentes,
 * brief, pastilles, notifications) — le serveur l'en écarte (`origine = 'assistant'`, src/data/origine-session.js).
 * Le premier prompt la crée et la lance ; les suivants sont des SUIVIS — l'agent garde le contexte de la conversation.
 *
 * L'AGENT PEUT POSER UNE QUESTION : elle s'affiche dans le fil, et le message suivant est la réponse.
 * LES CONVERSATIONS PRÉCÉDENTES de ce dossier se rouvrent depuis « Conversations précédentes ».
 *
 * Pendant qu'il travaille, le journal du job défile ici ; à la fin, la réponse s'ajoute au fil et l'en-tête du dépôt
 * se relit : ce qu'il a changé est dans Modifications, à relire, commiter ou annuler avec les gestes habituels.
 *
 * La conversation de chaque dossier est retenue dans ce navigateur (son id, le job en cours, et le texte tapé à chaque
 * tour — la passe garde, elle, le prompt CADRÉ envoyé à l'agent). « Nouvelle conversation » range la courante (ses
 * textes restent sous `anciens`) et repart d'un fil vide. */
const ATL_IA = { taskId: null, jobId: null, tours: [], direct: [], apres: 0, brouillon: '', minuteur: null, jeton: 0, envoi: false, question: null, anciennes: [] };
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
        <div class="atl-ia-actions">
          <details class="atl-ia-histo" id="atlIaHisto" hidden${ATL_IA.histoOuvert ? ' open' : ''}><summary class="btn btn-sm">${esc(tr('git.atelier.ia.history'))} <span class="seg-count" id="atlIaHistoN"></span></summary>
            <ul class="atl-ia-histo-liste" id="atlIaHistoListe"></ul></details>
          <button type="button" class="btn btn-sm" id="atlIaNouvelle">${svgIco('plus')}<span>${esc(tr('git.atelier.ia.new'))}</span></button>
        </div>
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
  ATL_IA.taskId = null; ATL_IA.tours = []; ATL_IA.question = null;
  if (m.task) {
    try {
      const lt = (await api(`/local-tasks/${m.task}`)).task;
      const d = (lt.dirs || [])[0];
      if (d && d.path === ATL.etat.path) {
        ATL_IA.taskId = lt.id;
        ATL_IA.tours = await atlIaTours(lt, d, m.textes || {});
        // L'agent attend une réponse : ses questions restées ouvertes, que le prochain message tranchera.
        const ouvertes = d.status === 'needs_input' ? (d.questions || []).filter((q) => !q.answer) : [];
        if (ouvertes.length) ATL_IA.question = { dirId: d.id, questions: ouvertes };
      }
    } catch { /* supprimée depuis : on l'oublie */ }
    if (jeton !== ATL_IA.jeton) return;
    if (!ATL_IA.taskId) atlIaRetenir({ task: null, job: null, textes: {} });
  }
  atlIaAnciennesLire(jeton);
  const job = ATL_IA.taskId && m.job ? m.job : null;
  if (job !== ATL_IA.jobId || !job) { ATL_IA.direct = []; ATL_IA.apres = 0; ATL_IA.enAttente = job ? (m.textes || {})[(ATL_IA.tours.at(-1) || { n: 0 }).n + 1] || '' : ''; }
  ATL_IA.jobId = job;
  atlIaDessiner();
  if (ATL_IA.jobId) atlIaSuivre(ATL_IA.jobId, { reprise: true });
}

/* LES CONVERSATIONS PRÉCÉDENTES DE CE DOSSIER — lues du serveur (`?origine=assistant`), pas de ce navigateur : elles
   se retrouvent après un changement de poste de travail ou un vidage du stockage. La courante n'y figure pas. */
async function atlIaAnciennesLire(jeton) {
  let liste = [];
  try { liste = await api('/local-tasks?origine=assistant'); } catch { liste = []; }
  if (jeton !== ATL_IA.jeton) return;
  const chemin = ATL.etat && ATL.etat.path;
  ATL_IA.anciennes = liste.filter((lt) => ((lt.dirs || [])[0] || {}).path === chemin);
  atlIaHistoDessiner();
}
function atlIaHistoDessiner() {
  const box = $('#atlIaHisto'); if (!box) return;
  const autres = ATL_IA.anciennes.filter((lt) => lt.id !== ATL_IA.taskId);
  box.hidden = !autres.length;
  if (!autres.length) { box.open = false; ATL_IA.histoOuvert = false; }
  $('#atlIaHistoN').textContent = autres.length || '';
  $('#atlIaHistoListe').innerHTML = autres.map((lt) => `<li><button type="button" class="atl-ia-histo-item" data-ia-reprendre="${lt.id}">
      <span class="atl-ia-histo-titre">${esc(String(lt.prompt || '').split('\n')[0].slice(0, 90))}</span>
      <span class="muted">${esc(fmtDate(lt.updated_at || lt.created_at))}</span></button></li>`).join('');
}
function atlIaReprendre(id) {
  if (ATL_IA.jobId || ATL_IA.envoi) return;
  ATL_IA.histoOuvert = false;
  if ($('#atlIaHisto')) $('#atlIaHisto').open = false;   // choisi : la liste se referme
  const m = atlIaMemo();
  const anciens = { ...(m.anciens || {}) };
  if (m.task) anciens[m.task] = m.textes || {};
  const textes = anciens[id] || {};
  delete anciens[id];
  atlIaRetenir({ task: Number(id), job: null, textes, anciens });
  atlIaCharger();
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
  const q = ATL_IA.question && !ATL_IA.jobId ? `<div class="atl-ia-tour atl-ia-question" id="atlIaQuestion">
      <div class="atl-ia-question-titre">${svgIco('bulle')} ${esc(tr('git.atelier.ia.question', { n: ATL_IA.question.questions.length, count: ATL_IA.question.questions.length }))}</div>
      <ol>${ATL_IA.question.questions.map((x) => `<li>${esc(x.question)}${x.context ? ` <span class="muted">${esc(x.context)}</span>` : ''}${(x.options || []).length ? `<div class="atl-ia-question-choix muted">${esc(x.options.map((o) => o.label || o.value).join(' · '))}</div>` : ''}</li>`).join('')}</ol>
    </div>` : '';
  fil.innerHTML = tours || encours || q ? tours + q + encours : `<p class="muted atl-vide">${esc(tr('git.atelier.ia.empty'))}</p>`;
  fil.scrollTop = fil.scrollHeight;
  const champ = $('#atlIaPrompt');
  if (champ) { const ph = tr(q ? 'git.atelier.ia.placeholder-answer' : 'git.atelier.ia.placeholder'); champ.placeholder = ph; champ.setAttribute('aria-label', ph); }
  atlIaHistoDessiner();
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
      const lt = await api('/local-tasks', { method: 'POST', body: { prompt: texte, dirs: [ATL.etat.path], label: tr('git.atelier.ia.label', { name: ATL.projet }), origine: 'assistant', ask_questions: true } });
      taskId = lt.id;
      atlIaRetenir({ task: taskId, textes: {} });
      job = await api(`/local-tasks/${taskId}/run`, { method: 'POST', body: {} });
    } else if (ATL_IA.question) {
      /* LA RÉPONSE À L'AGENT : un fil de discussion n'a qu'un champ — le message répond à toutes ses questions
         ouvertes à la fois (« 1. oui, 2. plutôt la seconde »), chacune le reçoit en entier. */
      const answers = Object.fromEntries(ATL_IA.question.questions.map((x) => [x.id, texte]));
      job = await api(`/local-tasks/${taskId}/dirs/${ATL_IA.question.dirId}/answer`, { method: 'POST', body: { answers } });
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
  ATL_IA.taskId = taskId; ATL_IA.jobId = job.id; ATL_IA.enAttente = texte; ATL_IA.envoi = false; ATL_IA.question = null;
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
  const m = atlIaMemo();
  atlIaRetenir({ task: null, job: null, textes: {}, anciens: { ...(m.anciens || {}), [ATL_IA.taskId]: m.textes || {} } });
  ATL_IA.taskId = null; ATL_IA.tours = []; ATL_IA.question = null;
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
  else if (b.dataset.iaReprendre) atlIaReprendre(b.dataset.iaReprendre);
});
/* La liste dépliée le reste quand l'onglet se redessine (relecture du dépôt, fin d'un job) : `toggle` ne remonte pas,
   d'où la capture. */
$('#atlCorps') && $('#atlCorps').addEventListener('toggle', (e) => { if (e.target.id === 'atlIaHisto') ATL_IA.histoOuvert = e.target.open; }, true);
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => { if (e.target.id === 'atlIaPrompt') ATL_IA.brouillon = e.target.value; });
$('#atlCorps') && $('#atlCorps').addEventListener('keydown', (e) => {
  if (e.target.id === 'atlIaPrompt' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); atlIaEnvoyer(); }
});
