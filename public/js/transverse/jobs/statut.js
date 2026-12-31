'use strict';
/* Statut et progression d'un job : « ça tourne » attaché à l'objet, le bouton dit ce qu'il fait, ce qu'un collègue a changé, l'atterrissage du résultat. */
/* ---------- Statut / progression ---------- */
let pollTimer = null;
// Identité du job en cours : sert à détecter le DÉMARRAGE d'un job (et pas seulement sa
// fin) pour rafraîchir les listes — sans ça, lancer une itération laissait la carte sur
// son ancien statut (« poussée ») jusqu'au rechargement de la page.
let lastSeenJobId = null;
/* Le dernier job dont on a DÉJÀ traité la fin. La détection reposait sur `pollTimer` : « il y
   avait un sondage en cours, donc un job vient de finir ». C'est faux pour un job court — une
   review qui dure moins d'un tour de boucle n'a jamais fait naître le timer, et rien ne
   rafraîchissait la liste ni les compteurs. L'écran affichait alors « À traiter 10 » quand
   l'API répondait 9, indéfiniment : la première action du produit paraissait sans effet.
   L'identifiant, lui, ne dépend d'aucune cadence. `null` tant qu'on n'a rien vu ; le PREMIER
   état reçu ne déclenche rien (au chargement, le dernier job de la base est fini depuis
   longtemps et son annonce n'aurait aucun sens). */
let dernierJobFini = null;
let premierStatutRecu = false;

// Polling auto des listes, à l'intervalle configuré (auto_refresh_minutes). Le serveur
// interroge GitLab de son côté ; le front ne fait que relire la base locale (pas d'appel
// API GitLab supplémentaire). Reconfiguré automatiquement quand la config change.
let autoRefreshPoll = null;
let autoRefreshMin = -1; // -1 = pas encore initialisé
function setupAutoRefreshPolling(minutes) {
  const m = Number(minutes) || 0;
  if (m === autoRefreshMin) return; // inchangé
  autoRefreshMin = m;
  if (autoRefreshPoll) { clearInterval(autoRefreshPoll); autoRefreshPoll = null; }
  if (m <= 0) return;
  autoRefreshPoll = setInterval(() => {
    loadToReview().catch(() => {});
    rafraichirApresDecouverte().catch(() => {});   // la liste du stade affiché ET le rapport ouvert
    refreshStatus();
  }, m * 60 * 1000);
}
/* ---------- « Ça tourne » attaché à l'objet concerné ----------
   Sans ça, l'information « un traitement est en cours » vit dans le pied de page, loin de la
   MR ou de la session qu'elle concerne : il faut faire le lien de tête. On marque donc la
   carte elle-même. Trois garde-fous, sinon le remède devient le mal :
   — au plus un objet par job en cours (le serveur ne renvoie que la MR courante d'un lot) ;
   — rien ne s'anime quand l'onglet est en arrière-plan (batterie, et personne ne regarde) ;
   — filet purement statique en mouvement réduit (cf. la règle @media dans style.css). */
let ciblesEnCours = null; // dernières cibles connues, réappliquées après un re-rendu de liste
/* Un objet qui SORT de la liste des cibles en cours vient de finir. C'est le seul signal fiable
   depuis que plusieurs jobs tournent de front : le bloc « job terminé » plus bas ne se déclenche
   que quand la file entière est vide, donc un job qui finit pendant qu'un autre tourne ne
   rafraîchissait aucune liste — la carte gardait son ancien état, badge d'erreur compris. */
function objetsTermines(avant, apres) {
  const set = (t, k) => new Set(((t || {})[k]) || []);
  const partis = (k) => [...set(avant, k)].filter((id) => !set(apres, k).has(id));
  return { mrs: partis('mrs'), tasks: partis('tasks'), locals: partis('locals') };
}
function marquerEnCours(targets) {
  const fini = objetsTermines(ciblesEnCours, targets);
  if (fini.tasks.length || fini.locals.length) { if ($('#tab-task').classList.contains('active')) loadTasks(); }
  /* La carte d'un agent dit l'état de son dernier run : relue au départ ET à la fin de chaque session, sans attendre que
     toute la file soit vide — un autre traitement en cours la laissait sur « en cours ». */
  if ((fini.tasks.length || objetsTermines(targets, ciblesEnCours).tasks.length) && $('#tab-agents').classList.contains('active')) loadAgentList();
  if (fini.mrs.length) {
    if ($('#tab-review').classList.contains('active')) loadSegment(currentSeg);
    // Les compteurs ne sont pas dans la liste : sans ça, ils gardent la valeur d'avant.
    refreshCounts();
    if (briefOuvert()) loadBrief();
  }
  ciblesEnCours = targets;
  const t = targets || { mrs: [], tasks: [], locals: [], verifying: [] };
  const veut = new Set([
    ...(t.mrs || []).map((id) => `[data-id="${id}"]`),
    ...(t.tasks || []).map((id) => `[data-task="${id}"]`),
    ...(t.locals || []).map((id) => `[data-local="${id}"]`),
  ]);
  const vise = new Set();
  for (const sel of veut) for (const el of $$(`.card${sel}`)) vise.add(el);
  for (const el of $$('.card.running-now')) if (!vise.has(el)) el.classList.remove('running-now');
  for (const el of vise) el.classList.add('running-now');
  marquerVerifEnCours(t.verifying || []);
  document.body.classList.toggle('tab-cachee', document.hidden);
}
/* LE BOUTON DIT CE QU'IL FAIT, EN TOUTES LETTRES. Une vérification dure des minutes et vit dans
   un job : le `busy()` du clic retombe dès que la requête a répondu, bien avant que le travail
   commence — et plus rien ne disait qu'il avait commencé. Le bouton devient donc
   « Vérification… », spinner compris, tant que le SERVEUR compte ce job comme en cours : ça
   survit à un re-rendu de la liste, à un changement d'onglet et à un rechargement, ce qu'un
   état gardé dans la page ne ferait pas.

   Pas le `data-busy` de `busy()` : il masque le libellé, et un bouton devenu rond blanc oblige
   à se rappeler sur quoi on a cliqué. On garde donc le libellé d'origine dans `data-verif` —
   qui sert aussi à ne relâcher que les boutons qu'on a nous-mêmes pris. */
function marquerVerifEnCours(ids) {
  const veut = new Set(ids.map(Number));
  for (const b of $$('[data-verify], [data-verify-report], #aVerify')) {
    const id = Number(b.dataset.verify || b.dataset.verifyReport || (selectedMr || 0));
    const enCours = veut.has(id);
    if (enCours && !b.dataset.verif) {
      b.dataset.verif = b.innerHTML;
      b.innerHTML = `<span class="spin"></span>${esc(tr('verify.btn.running'))}`;
      b.disabled = true;
      b.title = tr('verify.btn.running-title');
    } else if (!enCours && b.dataset.verif) {
      b.innerHTML = b.dataset.verif; delete b.dataset.verif;
      b.disabled = false;
      b.title = tr('verify.btn.verify-title');
    }
  }
}
document.addEventListener('visibilitychange', () => document.body.classList.toggle('tab-cachee', document.hidden));

let copilotBinCourant = '';
/* Le backend DÉTECTÉ (claude, copilot, codex, gemini, unknown) : l'éditeur d'agent dit avant la
   sauvegarde qu'un profil ne s'applique en entier que sur claude. */
let agentBackendCourant = '';
/* ---------- L'agent introuvable ----------
   Le badge « dry-run » disait qu'on simulait, pas pourquoi ni quoi faire. Quand le dry-run est
   SUBI (binaire absent, sans COPILOT_DRY_RUN=1), une bannière le dit avec le chemin cherché, les
   commandes d'installation, et deux portes : les réglages de l'agent, « Réessayer » (qui refait
   la détection sans redémarrer). Le dernier état reçu sert aussi à l'assistant de démarrage. */
let statutAgent = { ok: true, force: false, bin: '', lastDiscoveryAt: null, autoRefreshMinutes: 0 };
function afficherBanniereAgent(s) {
  const b = $('#agentBanner');
  if (!b) return;
  const subi = !s.copilotAvailable && !s.dryRunForced && !s.demo;
  b.hidden = !subi;
  if (!subi) return;
  $('#agentBannerText').textContent = tr('ui.agent-banner.text', { bin: s.copilotBin || 'claude' });
  $('#agentBannerInstall').textContent = tr('ui.agent-banner.install');
}
onEl($('#agentBannerSettings'), 'click', () => { navTab('admin'); showAdminSub('aisession'); const c = $('#cliAdd'); if (c) c.focus({ preventScroll: true }); });
onEl($('#agentBannerRetry'), 'click', async () => {
  try { await api('/agent/redetect', { method: 'POST' }); } catch { /* le statut suivant dira */ }
  await refreshStatus();
  if (typeof rafraichirDemarrage === 'function') rafraichirDemarrage();
});
/* ---------- La forge injoignable ----------
   Derrière un VPN pas encore connecté, la forge ne répond pas : le serveur le sait (`core/joignable.js`), suspend ses
   tâches de fond et refuse tout de suite ce qui la demande. L'écran le DIT — une bannière, le nom de la forge, un
   « Réessayer » qui sonde sans attendre les 20 s du serveur. Au retour : un mot, et les listes relues dès que la
   découverte de reprise a fini (`lastDiscoveryAt` change). */
let forgesCoupees = '';
let forgeRevenue = null;   // la dernière découverte connue au moment du retour : les listes sont relues quand elle change
function afficherBanniereForge(s) {
  const b = $('#forgeBanner');
  if (!b) return;
  const coupees = (s.forges || []).filter((f) => f.etat === 'injoignable');
  const noms = coupees.map((f) => f.nom).join(', ');
  b.hidden = !coupees.length;
  if (coupees.length) $('#forgeBannerText').textContent = tr('ui.forge-banner.text', { forges: noms, hote: coupees.map((f) => f.hote).join(', ') });
  if (forgesCoupees && !coupees.length) { toast(tr('ui.forge-banner.back', { forges: forgesCoupees })); forgeRevenue = { avant: s.lastDiscoveryAt || null }; }
  forgesCoupees = noms;
  if (forgeRevenue && (s.lastDiscoveryAt || null) !== forgeRevenue.avant) {
    forgeRevenue = null;
    if (typeof loadToReview === 'function') loadToReview().catch(() => {});
    if (typeof rafraichirApresDecouverte === 'function') rafraichirApresDecouverte().catch(() => {});
  }
}
onEl($('#forgeBannerRetry'), 'click', async () => {
  const bouton = $('#forgeBannerRetry');
  bouton.disabled = true;
  try {
    const r = await api('/forges/sonder', { method: 'POST' });
    if ((r.forges || []).some((f) => f.etat === 'injoignable')) toast(tr('ui.forge-banner.still'), true);
  } catch { /* le statut suivant dira */ } finally { bouton.disabled = false; }
  await refreshStatus();
});
/* ---------- Une découverte à l'ouverture de Reviews, quand la dernière est vieille ----------
   Le rafraîchissement tourne à intervalle ; entre deux tours, ouvrir l'onglet ne montrait que ce
   que le dernier avait rapporté. Si le dernier tour date de plus d'un intervalle (ou n'a jamais
   eu lieu depuis le démarrage), on en lance un — une fois, sans se superposer à un job. */
let decouverteEnVol = false;
async function decouvrirSiPerime() {
  const min = Number(statutAgent.autoRefreshMinutes) || 0;
  if (min <= 0 || decouverteEnVol || forgesCoupees) return;   // forge injoignable : le serveur relancera au retour
  const last = statutAgent.lastDiscoveryAt ? Date.parse(statutAgent.lastDiscoveryAt) : 0;
  if (Date.now() - last < min * 60000) return;
  if (typeof setupState !== 'undefined' && setupState.checked && !setupState.hasRepos) return;
  decouverteEnVol = true;
  try {
    await api('/discover', { method: 'POST' });
    statutAgent.lastDiscoveryAt = new Date().toISOString();
    if (typeof loadToReview === 'function') loadToReview().catch(() => {});
    if (typeof rafraichirApresDecouverte === 'function') rafraichirApresDecouverte().catch(() => {});
  } catch { /* la prochaine ouverture réessaiera */ } finally { decouverteEnVol = false; }
}
/* ---------- Ce qu'un collègue a changé, à l'écran ----------
   La synchro met la base à jour ; la page, elle, n'en savait rien. Une merge request reviewée par
   un collègue restait « à traiter » ici jusqu'au rechargement, ses compteurs avec. Le serveur
   donne un numéro (`dataVersion`) qui avance quand une synchro pose ou retire des lignes : à
   chaque changement, on recharge les compteurs et l'écran AFFICHÉ — les autres se chargent de
   toute façon à l'ouverture. Rien de ce qu'on est en train d'écrire n'est touché : le formulaire
   des réglages garde ses champs modifiés, la page de notes en cours de frappe passe par son
   propre contrôle de conflit. */
let versionDonneesVue = null;
function suivreVersionDonnees(v) {
  if (v === undefined || v === null) return;
  if (versionDonneesVue === null) { versionDonneesVue = v; return; }
  if (v === versionDonneesVue) return;
  versionDonneesVue = v;
  rafraichirApresSynchro().catch(() => { /* un écran qui ne se recharge pas n'est pas une panne */ });
}
/* LE POULS D'UNE DISCUSSION. Hors discussion, `/api/status` (5 s) suffit à voir qu'une synchro a posé des lignes.
   Pendant une discussion — le serveur le dit (`syncVif`), ou un fil est affiché ici —, on relit chaque seconde le seul
   numéro des données : un message de collègue arrive à l'écran dans la seconde qui suit sa réception. `?fil=1` dit au
   serveur qu'un fil est sous les yeux de quelqu'un : il écoute alors le dépôt de près. Le battement s'arrête de
   lui-même quand la discussion retombe ; `syncVif: null` = pas de partage, rien à écouter. */
let poulsTimer = null;
let poulsEnVol = false;
const filALEcran = () => !document.hidden && !!document.querySelector('#tab-task.active [data-fil-messages], #tab-task.active .fil-vide');
function suivrePouls(vif) {
  if (vif === null || vif === undefined || poulsTimer) return;
  if (vif || filALEcran()) poulsTimer = setInterval(battrePouls, 1000);
}
async function battrePouls() {
  if (document.hidden || poulsEnVol) return;
  poulsEnVol = true;
  try {
    const p = await api(`/data-sync/pouls${filALEcran() ? '?fil=1' : ''}`);
    suivreVersionDonnees(p.version);
    if (!p.vif) { clearInterval(poulsTimer); poulsTimer = null; }
  } catch { /* le prochain battement réessaiera */ } finally { poulsEnVol = false; }
}
async function rafraichirApresSynchro() {
  const actif = (id) => { const t = $(`#tab-${id}`); return !!(t && t.classList.contains('active')); };
  refreshCounts();
  refreshOpenTodos();           // les pastilles de Notes
  loadTasks();                  // compteurs des saveurs et badge de Dev IA, même onglet fermé
  if (actif('review')) {
    loadToReview();
    if (currentSeg !== 'to_review') {
      await loadReports(currentSeg);
      if (selectedMr && !reportRows.some((m) => m.id === selectedMr)) {
        // Le rapport ouvert a quitté ce stade (supprimé, rouvert, classé) : on ne le montre plus.
        selectedMr = null; renderReportPlaceholder();
      } else if (selectedMr) openReport(selectedMr, { keep: true });
    }
  }
  if (briefOuvert()) loadBrief();
  if (actif('notes')) {
    if (NOTES.sub === 'todos') loadTodos();
    if (NOTES.sub !== 'todos') await rafraichirPagesApresSynchro();
  }
  if (actif('agents')) loadAgentList();
  if (actif('dashboard')) loadDashboard();
  if (actif('admin')) {
    let sub = 'gitcfg';
    try { sub = localStorage.getItem('aidevtools_admin_sub') || 'gitcfg'; } catch { /* défaut */ }
    try { (ADMIN_SUBS[sub] || loadConfig)(); } catch { /* best-effort */ }
  }
}
/* La page ouverte : relue si personne n'y écrit. Si une frappe attend son enregistrement, c'est
   lui qui découvrira le changement — et le dira (conflit), au lieu d'écraser l'un ou l'autre. */
async function rafraichirPagesApresSynchro() {
  await loadPages();
  const p = NOTES.page;
  if (!p) return;
  if (pageSave && pageSave.id === p.id) return;
  if (NOTES.conflit && NOTES.conflit.id === p.id) return;
  let frais;
  try { frais = await api(`/notes/${p.id}`); }
  catch { NOTES.page = null; NOTES.pageId = null; renderPageEditor(); return; }   // supprimée ailleurs
  if (!NOTES.page || NOTES.page.id !== p.id || String(frais.updated_at) === String(NOTES.page.updated_at)) return;
  NOTES.page = frais;
  renderPageEditor();
}

async function refreshStatus() {
  try {
    const s = await api('/status');
    suivreVersionDonnees(s.dataVersion);
    suivrePouls(s.syncVif);
    // Le binaire configuré : c'est lui qui décide si un profil d'agent s'applique en entier
    // (claude) ou seulement par son modèle (copilot). L'éditeur le dit avant la sauvegarde.
    copilotBinCourant = s.copilotBin || '';
    agentBackendCourant = s.agentBackend || '';
    statutAgent = { ok: !!s.copilotAvailable, force: !!s.dryRunForced, bin: s.copilotBin || '', lastDiscoveryAt: s.lastDiscoveryAt || null, autoRefreshMinutes: s.autoRefreshMinutes };
    afficherBanniereAgent(s);
    afficherBanniereForge(s);
    marquerEnCours(s.running ? s.targets : null);
    jiraConfigured = !!s.jiraConfigured;
    setupAutoRefreshPolling(s.autoRefreshMinutes); // (re)configure le polling front si besoin
    $('#dryBadge').hidden = !s.dryRun;
    poserPipelinesActifs(!!s.pipelinesActifs);   // le sous-onglet suit (la politique peut le couper)
    /* La pastille ORANGE de Dev IA : ce que le cockpit range « à toi ». Le badge bleu, lui, compte les
       sessions jamais lancées — l'un dit ce qui reste à faire, l'autre ce qui t'attend maintenant. */
    const aToi = $('#navATOiTask');
    if (aToi) {
      // Sessions ET lancements de pipeline arrêtés sur quelqu'un : la liste de `jobs/attentes.js`, comptée par le serveur.
      const n = s.tasksAToi || 0;
      aToi.textContent = n;
      aToi.hidden = !n;
      const bulle = tr('nav.tasks.a-toi', { n, count: n });
      aToi.dataset.tip = bulle;
      aToi.title = '';
      aToi.setAttribute('aria-label', bulle);
    }
    majActivite(s);
    const job = s.job;
    const running = s.running;
    const queued = s.queued || 0;
    /* PREMIER ÉTAT REÇU : on note ce qui était déjà fini avant notre arrivée, et on ne
       déclenche rien. Sans ça, ouvrir la page annoncerait la fin du dernier job de la base —
       terminé la veille — et rafraîchirait des listes qu'on vient tout juste de charger. */
    if (!premierStatutRecu) {
      premierStatutRecu = true;
      if (job && JOB_FINI.includes(job.status)) dernierJobFini = job.id;
    }
    /* Un nouveau job vient de démarrer : les statuts affichés (session, projet) sont
       déjà périmés. On recharge la liste concernée tout de suite, comme on le fait
       déjà à la fin d'un job. */
    if (running && job && job.id !== lastSeenJobId) {
      lastSeenJobId = job.id;   // n'est consommé qu'une fois le job RÉELLEMENT démarré
      if ($('#tab-task').classList.contains('active')) loadTasks();
      if ($('#tab-review').classList.contains('active')) loadSegment(currentSeg);
    }
    if (running && job) {
      // barre de progression intégrée au panneau de log (plus de bloc séparé)
      $('#logBar').hidden = false;
      const pct = job.total ? Math.round((job.done_count / job.total) * 100) : 0;
      $('#progressBar').style.width = pct + '%';
      document.title = tr('job.doc-title', { done: job.done_count, total: job.total, wait: queued ? ` (+${queued})` : '' });
      setFavicon('busy');
    } else {
      $('#logBar').hidden = true;
      $('#progressBar').style.width = '0%';
      document.title = 'Mergerie';
      setFavicon(job && job.status === 'error' ? 'error' : 'idle');
      if (job && JOB_FINI.includes(job.status) && premierStatutRecu && job.id !== dernierJobFini) {
        dernierJobFini = job.id;
        // job vient de finir : rafraîchir les listes ET le détail ouvert
        const avant = new Map(reportRows.map((m) => [m.id, m.note && m.note.raw]));
        loadToReview();
        if (currentSeg !== 'to_review') loadReports(currentSeg).then(() => signalerAtterrissage(avant));
        /* LES COMPTEURS AUSSI. Les listes se rechargeaient déjà, pas les segments : après une
           review, l'écran affichait encore « À traiter 10 / Reviewées 7 » quand l'API répondait
           9/8, et il fallait changer d'onglet pour voir son propre travail. C'est la seule part
           visible du résultat sur cet écran. */
        refreshCounts();
        // Et le brief, qui compte les MR fraîches et les rapports qui attendent une décision.
        if (briefOuvert()) loadBrief();
        if ($('#tab-task').classList.contains('active')) loadTasks();
        // La fin d'une cartographie CRÉE un agent ; celle d'un run change la carte du sien.
        if ($('#tab-agents').classList.contains('active') && job.kind === 'task') loadAgentList();
        // Un job fini intéresse aussi les plugins (une action Docker terminée recharge sa liste) : le bus front le dit.
        pluginsEvenements.emit('job.finished', { id: job.id, kind: job.kind, status: job.status });
        // `keep` : ne réécrit l'écran que si quelque chose d'affiché a changé.
        if (selectedMr) {
          const rendu = openReport(selectedMr, { keep: true });
          /* UNE QUESTION NE CHANGE RIEN À CE QUI EST AFFICHÉ — c'est tout son intérêt. `keep`
             ne réécrirait donc pas l'écran, et la réponse n'y arriverait jamais : on recharge
             les échanges à part, APRÈS le rendu, pour ne pas se faire écraser par lui. */
          if (job.kind === 'ask-review') Promise.resolve(rendu).then(() => chargerEchangesRevue(selectedMr));
        }
        annoncerFinDeJob(job);
        rafraichirHistCount();          // « N terminés » sur le bouton Activité
        if (logHistOpen) renderLogHist();
      }
    }
    // Poll tant qu'un job occupe la file (en cours OU en attente). Les deux conditions
    // doivent être SYMÉTRIQUES : sinon on crée le timer puis on le détruit dans la foulée.
    const fileActive = running || queued > 0;
    if (fileActive && !pollTimer) pollTimer = setInterval(refreshStatus, 1500);
    if (!fileActive && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    // log en direct (récupère aussi les dernières lignes après la fin)
    pumpLog();
  } catch (e) { /* silencieux */ }
}

/* ---------- L'atterrissage du résultat ----------
   Une review qui a tourné trois minutes se terminait en silence : la favicon repassait au
   repos, le panneau se repliait six secondes plus tard, et une carte changeait de place sans
   un mot. Le paiement de la boucle centrale du produit était muet.
   Ce qui rend une récompense supportable au 200ᵉ jour, c'est qu'elle soit MÉRITÉE et
   PROPORTIONNÉE : elle suit ici plusieurs minutes de travail réel, elle est unique par job,
   et elle ne vole ni le focus ni un clic. */
const atterrisSignales = new Set();

function annoncerFinDeJob(job) {
  if (!job || atterrisSignales.has(`job:${job.id}`)) return;
  atterrisSignales.add(`job:${job.id}`);
  if (job.status !== 'done') return;                 // un échec a déjà son bandeau rouge
  const cle = { review: 'job.landed.review', rereview: 'job.landed.review', task: 'job.landed.task',
    local: 'job.landed.task', converge: 'job.landed.converge', 'converge-session': 'job.landed.converge' }[job.kind];
  if (!cle) return;                                  // git, docker… : le résultat est déjà à l'écran
  toast(tr(cle, { n: job.total || 1, count: job.total || 1 }));
}

/* Les MR dont la note vient d'apparaître ou de changer : un balayage unique sur la PASTILLE,
   pas sur la carte — c'est la note qui est le résultat. Plafonné, joué une seule fois par
   MR, et jamais rejoué : sans ces trois gardes, ce serait un stroboscope à chaque poll. */
function signalerAtterrissage(avant) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let n = 0;
  for (const m of reportRows) {
    const note = m.note && m.note.raw;
    if (!note || avant.get(m.id) === note) continue;
    if (atterrisSignales.has(`mr:${m.id}:${note}`)) continue;
    atterrisSignales.add(`mr:${m.id}:${note}`);
    if (n++ >= 3) break;                             // trois au plus : au-delà c'est du bruit
    const el = $(`#reportList .card[data-id="${m.id}"] .note`);
    if (!el) continue;
    el.classList.add('just-landed');
    el.addEventListener('animationend', () => el.classList.remove('just-landed'), { once: true });
  }
}

/* Le bouton du bandeau mène à ce que le job a produit — et le referme, puisqu'on l'a lu. */
$('#logResult') && $('#logResult').addEventListener('click', () => {
  const b = $('#logResult');
  const id = Number(b.dataset.id);
  // `navMrReport` et non `openReport` seul : il faut AUSSI le bon stade, sinon le rapport
  // s'ouvre dans un panneau masqué et le lien paraît sans effet.
  if (b.dataset.kind === 'mr') { navMrReport(id); }
  else if (b.dataset.kind === 'verification') { openVerifyReport(id); }
  else { navTab('task'); loadTasks(); }
  const panel = $('#logPanel'); if (panel) { panel.hidden = true; logHidden = true; updateFooterLogs(); }
});
