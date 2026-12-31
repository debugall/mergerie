'use strict';
/* MESURER AVANT DE CORRIGER — le relevé local des attentes et des gestes répétés (`src/data/mesures.js`).
 *
 * Pour chaque GESTE (un clic, ou Entrée, sur un bouton, un onglet, un lien, une carte) on relève :
 *   — le temps jusqu'à l'affichage : du geste à la fin des appels au serveur qu'il a déclenchés, plus le dessin
 *     qui suit ; sans appel, jusqu'au dessin suivant. Les sondages de fond (statut, pouls, présence) ne comptent pas ;
 *   — l'appel au serveur le plus long : sa route, sans ce qui l'identifie. C'est lui qui dit quoi accélérer ;
 *   — le nombre de clics depuis l'arrivée sur l'écran, ou depuis la dernière fois : ce qu'il a fallu pour l'atteindre.
 *
 * UNE ACTION N'EST JAMAIS UN CONTENU. Elle se nomme par ce qui est écrit dans le code de la page — un identifiant,
 * une clé de libellé, le nom d'un attribut — jamais par le texte affiché : un titre de merge request ou un prompt
 * n'entrent pas ici. Les totaux partent au serveur de CE poste une fois par minute, et n'en sortent pas.
 *
 * Tout est best-effort : une mesure qui échoue ne doit rien casser, et ne dit rien à l'écran. */
(() => {
  /* Ce qui n'est la suite d'aucun geste : les sondages, et ce qui se remplit APRÈS l'affichage (l'âge des cartes, un
     `git fetch` par dépôt). Comptés, ils donnaient 5 s à un onglet affiché tout de suite. */
  const SONDAGES = /^\/(status|jobs\/current|jobs\/\d+\/log|notifications|footer|politique(\?|$)|jira\/badge|agents\/\d+\/age|data-sync\/pouls|presence|mesures|brief\?[^/]*leger)/;
  const ATTENTE_APPEL_MS = 150;   // un appel parti plus tard que ça n'est plus la suite du geste
  const CALME_MS = 80;            // sans nouvel appel pendant ce temps, l'écran a fini de répondre
  const PLAFOND_MS = 60000;
  const SEUIL_LENT_MS = 1000;
  const ENVOI_MS = 60000;
  const VALEURS_STABLES = ['tab', 'sub', 'seg', 'emptyAct', 'statsGo'];   // des attributs dont la valeur est écrite dans la page
  const IGNORES = /^(i18n|tip|when|status|iid|id$)/;   // `data-id` : tous les boutons d'une carte le portent, il ne nomme rien
  // Des classes d'habillage : elles disent à quoi ça ressemble, pas ce que ça fait.
  const HABILLAGE = /^(btn(-(sm|primary|danger|ok|icon|ghost|solid|group|split|split-caret))?|ico|card|selectable|active|focused|landed|menu-open|is-.*|brief-clickable)$/;

  const tampon = new Map();
  let courante = null;
  let ecranCourant = '';
  let clics = 0;
  const dernierClic = new Map();   // action → le compteur à sa dernière fois sur cet écran

  const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const propre = (s) => String(s).replace(/[^\w#.:[\]=-]/g, '').slice(0, 80);

  /* Où l'on est : la fenêtre ouverte au premier plan, sinon l'onglet. */
  function ecranDe() {
    const modale = [...document.querySelectorAll('.modal:not([hidden])')].pop();
    if (modale && modale.id) return modale.id;
    const onglet = document.querySelector('nav button[data-tab].active');
    return (onglet && onglet.dataset.tab) || 'page';
  }

  /* Le nom d'une action, du plus parlant au plus pauvre. `null` : ce clic n'est pas un geste (du texte, le fond). */
  function actionDe(cible) {
    const el = cible && cible.closest && cible.closest('button, a, [role="button"], [role="menuitem"], [role="tab"], summary, .brief-clickable, .card');
    if (!el) return null;
    if (el.id && !/\d/.test(el.id)) return `#${el.id}`;
    for (const cle of VALEURS_STABLES) if (el.dataset[cle] && /^[\w-]{1,30}$/.test(el.dataset[cle])) return `[data-${kebab(cle)}=${el.dataset[cle]}]`;
    const propreA = [...el.classList].find((c) => !HABILLAGE.test(c));
    if (propreA && /^btn-/.test(propreA)) return `.${propreA}`;   // `.btn-agent-edit` : le nom du bouton, avant ses données
    const libelle = el.dataset.i18n || (el.querySelector('[data-i18n]') || { dataset: {} }).dataset.i18n;
    if (libelle) return `i18n:${libelle}`;
    const attr = Object.keys(el.dataset).find((k) => !IGNORES.test(k));
    if (attr) return `[data-${kebab(attr)}]`;
    const classe = propreA || el.classList[0];
    return `${el.tagName.toLowerCase()}${classe ? `.${classe}` : ''}`;
  }

  function noter(m, fin) {
    const ms = Math.max(0, Math.min(PLAFOND_MS, Math.round(fin - m.t0)));
    const cle = `${m.ecran}|${m.action}`;
    const t = tampon.get(cle) || { ecran: m.ecran, action: m.action, n: 0, ms: 0, max: 0, lents: 0, clics: 0, appel: '', appel_ms: 0 };
    t.n += 1; t.ms += ms; t.max = Math.max(t.max, ms); t.clics += m.clics;
    if (ms >= SEUIL_LENT_MS) t.lents += 1;
    if (m.appelMs > t.appel_ms) { t.appel = m.appel; t.appel_ms = m.appelMs; }
    tampon.set(cle, t);
  }
  /* LA FORME d'une route, pas son contenu : `/jira/issue/PROJ-12` → `/jira/issue/:x`. Ce qui n'est pas un mot court en
     minuscules (un numéro, une clé, un nom encodé) disparaît, et la requête `?…` aussi. */
  const forme = (chemin, methode) => `${String(methode || 'GET').toUpperCase()} ${String(chemin).split('?')[0].split('/').map((s) => (!s || /^[a-z][a-z-]{0,29}$/.test(s) ? s : ':x')).join('/')}`.slice(0, 100);
  function retenirAppel(m, a, fin) {
    a.fini = true;
    const ms = Math.min(PLAFOND_MS, Math.round(fin - a.t0));
    if (ms > m.appelMs) { m.appelMs = ms; m.appel = a.nom; }
  }
  function clore(m, fin) {
    if (!m || m.close) return;
    m.close = true;
    // Un appel encore en vol (plafond, ou geste suivant) est celui qu'on attendait.
    for (const a of m.appels) if (!a.fini) retenirAppel(m, a, fin);
    clearTimeout(m.minuterie);
    if (courante === m) courante = null;
    noter(m, fin);
  }
  /* Les appels sont rentrés : on laisse à l'écran le temps d'en lancer un autre (une liste, puis son détail), puis
     on date au dessin qui suit. */
  function peutEtreFini(m) {
    clearTimeout(m.minuterie);
    m.minuterie = setTimeout(() => {
      if (m.close || m.enVol > 0) return;
      requestAnimationFrame(() => clore(m, performance.now()));
    }, CALME_MS);
  }

  function geste(e) {
    if (document.visibilityState !== 'visible') return;
    const action = actionDe(e.target);
    if (!action) return;
    const ecran = ecranDe();
    if (ecran !== ecranCourant) { ecranCourant = ecran; clics = 0; dernierClic.clear(); }
    clics += 1;
    /* CE QU'IL A FALLU pour y arriver : depuis l'entrée sur l'écran, ou depuis la dernière fois qu'on l'a fait. Lire
       soixante fichiers d'affilée, c'est un clic chacun, pas « le soixantième ». */
    const effort = clics - (dernierClic.get(action) || 0);
    dernierClic.set(action, clics);
    // Un nouveau geste clôt le précédent là où il en est : on est passé à autre chose.
    if (courante) clore(courante, performance.now());
    const m = { t0: performance.now(), ecran: propre(ecran), action: propre(action), clics: effort, appels: [], appel: '', appelMs: 0, enVol: 0, vus: 0, dessin: 0, close: false, minuterie: 0 };
    courante = m;
    requestAnimationFrame(() => requestAnimationFrame(() => { m.dessin = performance.now(); }));
    // Aucun appel au serveur n'est parti : le geste était local, il a duré jusqu'au dessin.
    setTimeout(() => { if (!m.close && !m.vus) clore(m, m.dessin || performance.now()); }, ATTENTE_APPEL_MS);
    m.plafond = setTimeout(() => clore(m, m.t0 + PLAFOND_MS), PLAFOND_MS);
  }

  /* `core/api.js` prévient au départ et au retour de chaque appel. */
  apiEnVol.debut = (chemin, methode) => {
    const m = courante;
    if (!m || m.close || SONDAGES.test(chemin)) return null;
    const suite = m.enVol > 0 || (performance.now() - m.t0) <= ATTENTE_APPEL_MS || (m.dernierRetour && performance.now() - m.dernierRetour <= CALME_MS);
    if (!suite) return null;
    m.enVol += 1; m.vus += 1;
    clearTimeout(m.minuterie);
    const appel = { nom: forme(chemin, methode), t0: performance.now(), fini: false };
    m.appels.push(appel);
    return { m, appel };
  };
  apiEnVol.fin = (suivi) => {
    const m = suivi && suivi.m;
    if (!m || m.close) return;
    retenirAppel(m, suivi.appel, performance.now());
    m.enVol -= 1;
    m.dernierRetour = performance.now();
    if (m.enVol <= 0) peutEtreFini(m);
  };

  function envoyer(dernier = false) {
    if (!tampon.size) return;
    const lignes = [...tampon.values()];
    tampon.clear();
    api('/mesures', { method: 'POST', body: { lignes }, keepalive: dernier }).catch(() => { /* un relevé perdu n'est pas une panne */ });
  }

  document.addEventListener('click', geste, { capture: true, passive: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) geste(e); }, { capture: true, passive: true });
  setInterval(() => { if (document.visibilityState === 'visible') envoyer(); }, ENVOI_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') envoyer(true); });
  /* Réglages → Général relit le relevé : ce qui attend dans le navigateur part d'abord, pour qu'on lise la minute
     en cours aussi. */
  document.addEventListener('mergerie:mesures-vider', () => envoyer());
  // « Effacer le relevé » : ce qui attendait ici part aussi, sans être envoyé.
  document.addEventListener('mergerie:mesures-oublier', () => tampon.clear());
})();
