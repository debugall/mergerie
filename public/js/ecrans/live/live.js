'use strict';
/* Live : la boucle de l'écran, la bascule zone par zone, l'en-tête. */
// @expose ouvrirLive
/* ---------- Mode Live ----------
   UN SEUL ÉCRAN, QUI DÉCIDE TOUT SEUL. Chaque zone a une face « direct » et une face « veille » ;
   le serveur dit laquelle a quelque chose à montrer (`vivant`), et garde une zone en direct une
   minute après la fin de son activité. Pas d'interrupteur : un direct choisi à la main serait
   vide dès que rien ne tourne.

   Deux rythmes de lecture : le direct toutes les quatre secondes (base et file en mémoire, aucun
   appel de forge), la veille toutes les trois minutes (cachée côté serveur). Entre deux lectures,
   c'est la seconde qui anime : horloge, comptes à rebours, tête du replay, carrousel. La boucle
   s'arrête d'elle-même à la fermeture, et ne lit rien quand la page est cachée.

   UN MODE D'AFFICHAGE, PAS UN ONGLET. Le Live s'ouvre par-dessus l'application (bouton de l'en-tête,
   palette, ou l'adresse `#/live` à mettre en favori sur l'écran de l'équipe) et se ferme par Échap
   ou la croix, qui rendent l'onglet où l'on était. Ouvert d'un clic, il passe aussi en plein écran :
   le navigateur ne l'accorde qu'à un geste, donc pas à une adresse chargée — le bouton reste là. */
const LIVE_DIRECT_MS = 4000;
const LIVE_VEILLE_MS = 3 * 60 * 1000;
/* La zone des merge requests n'a qu'une face : sa moitié haute passe d'« À l'affiche » aux merge requests qui bougent
   (`liveRendreMrs`), sa moitié basse est l'open space des agents. `vivant.mrs` allume la pastille « en direct ». */
const LIVE_ZONES = ['verifs', 'agents', 'activite'];
const liveEtat = { direct: null, veille: null, stats: null, derniereVeille: 0, enCours: false, minuterie: null, seconde: null, tic: 0 };

const liveActif = () => { const v = $('#liveVue'); return !!v && !v.hidden; };
// Le mouvement est un décor : `prefers-reduced-motion` le coupe, le contenu reste.
const liveCalme = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function ouvrirLive({ pleinEcran = false } = {}) {
  const vue = $('#liveVue');
  if (vue.hidden) {
    vue.hidden = false;
    document.documentElement.classList.add('live-ouvert');
    if (window.location.hash !== '#/live') poserAdresse('#/live');
    $('#liveFermer').focus();
  }
  if (pleinEcran && !document.fullscreenElement && vue.requestFullscreen) vue.requestFullscreen().catch(() => {});
  if (!liveEtat.minuterie) liveEtat.minuterie = setInterval(liveTour, LIVE_DIRECT_MS);
  if (!liveEtat.seconde) liveEtat.seconde = setInterval(liveSeconde, 1000);
  liveSeconde();
  liveTour();
}
function fermerLive() {
  if (liveCarteEtat.plein) liveAquaPlein(false);
  const vue = $('#liveVue');
  if (vue.hidden) return;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  vue.hidden = true;
  document.documentElement.classList.remove('live-ouvert');
  liveArreter();
  if (window.location.hash === '#/live') oublierAdresse();
  $('#liveBtn').focus();
}
function liveArreter() {
  clearInterval(liveEtat.minuterie); clearInterval(liveEtat.seconde);
  liveEtat.minuterie = null; liveEtat.seconde = null;
}

async function liveTour() {
  if (!liveActif()) { liveArreter(); return; }
  if (document.hidden || liveEtat.enCours) return;
  liveEtat.enCours = true;
  try {
    const veilleDue = !liveEtat.veille || Date.now() - liveEtat.derniereVeille > LIVE_VEILLE_MS;
    const rien = Promise.resolve(null);
    const [d, v, qualite, flux, jeux] = await Promise.all([
      api('/live'),
      veilleDue ? api('/live/veille') : rien,
      // Les statistiques VARIENT le carrousel : leur absence ne doit rien casser.
      /* Soixante jours : les scènes du bandeau tracent des semaines, une seule n'y suffirait pas. */
      veilleDue ? api('/stats?days=60&section=qualite').catch(() => null) : rien,
      veilleDue ? api('/stats?days=60&section=flux').catch(() => null) : rien,
      // Le mini-jeu : une nouvelle donne avec chaque veille ; sans elle, l'écran reste celui d'avant.
      veilleDue ? api('/live/jeux').catch(() => null) : rien,
    ]);
    if (jeux) liveJeuDonnees(jeux);
    if (v) {
      liveEtat.veille = v; liveEtat.stats = { qualite, flux }; liveEtat.derniereVeille = Date.now();
      liveRendreVeille();
    }
    liveEtat.direct = d;
    liveRendreDirect();
    liveBasculer();
    liveAquaImage();   // les plongeurs suivent les agents — sous `prefers-reduced-motion` aussi, où rien d'autre ne redessine
  } catch { /* un raté réseau garde l'écran tel quel : il ne se vide pas pour si peu */ }
  finally { liveEtat.enCours = false; }
}

/* LA BASCULE. `data-etat` sur la zone choisit la face visible (fondu en CSS) ; la face cachée
   sort de l'arbre d'accessibilité. La pastille de l'en-tête dit « en direct » dès qu'UNE zone
   l'est. */
const LIVE_ALLUME_MS = 2600;
function liveBasculer() {
  const vivant = (liveEtat.direct && liveEtat.direct.vivant) || {};
  for (const z of LIVE_ZONES) {
    const zone = $(`#liveVue .live-zone[data-zone="${z}"]`);
    if (!zone) continue;
    // L'aquarium en plein écran garde sa zone en veille : c'est lui qu'on a voulu voir.
    const etat = vivant[z] && !(z === 'agents' && liveCarteEtat.plein) ? 'direct' : 'veille';
    /* Une zone qui PASSE en direct s'allume une fois (bordure qui pulse, titre éclairé) : le fondu seul ne se voit
       pas de l'autre bout de la pièce. Pas au premier rendu : c'est l'écran qui s'ouvre, rien ne vient de démarrer. */
    if (etat === 'direct' && zone.dataset.etat === 'veille' && liveEtat.bascule) {
      zone.classList.remove('is-allume'); void zone.offsetWidth; zone.classList.add('is-allume');
      clearTimeout(zone._allume);
      zone._allume = setTimeout(() => zone.classList.remove('is-allume'), LIVE_ALLUME_MS);
    }
    zone.dataset.etat = etat;
    zone.querySelectorAll('.live-face').forEach((f) => {
      const visible = f.dataset.face === etat;
      f.setAttribute('aria-hidden', visible ? 'false' : 'true');
      f.inert = !visible;
    });
  }
  liveEtat.bascule = true;
  const direct = Object.values(vivant).some(Boolean);
  $('#live').dataset.etat = direct ? 'direct' : 'veille';
  $('#livePastilleTxt').textContent = tr(direct ? 'live.on-air' : 'live.standby');
}

/* ---------- La seconde : tout ce qui bouge entre deux lectures ---------- */
function liveSeconde() {
  if (!liveActif()) return;
  liveEtat.tic += 1;
  const h = $('#liveHorloge');
  if (h) h.textContent = new Date().toLocaleTimeString(I18Nrt.currentLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  livePouls();
  liveDirectSeconde();
  liveVeilleSeconde(liveEtat.tic);
  liveJeuSeconde(liveEtat.tic);
  liveOsSeconde();
}

/* LE BATTEMENT DES FORGES : la prochaine découverte des merge requests, à la seconde. */
function liveProchaineReleve() {
  const d = liveEtat.veille && liveEtat.veille.decouverte;
  if (!d || !d.minutes) return null;
  const base = Date.parse(d.derniere_at || '') || liveEtat.derniereVeille || Date.now();
  return base + d.minutes * 60000;
}
function livePouls() {
  const txt = $('#livePoulsTxt');
  if (!txt) return;
  const d = liveEtat.veille && liveEtat.veille.decouverte;
  if (!d) { txt.textContent = ''; return; }
  const at = liveProchaineReleve();
  txt.textContent = at ? tr('live.pulse.next', { t: liveCompte(at) }) : tr('live.pulse.off');
}

/* ---------- Mots communs aux deux faces ---------- */
// « 0:42 », « 12 min », « 2 h 14 », « 3 j » — un compte à rebours qui se lit de loin.
function liveCompte(at) {
  const s = Math.round((at - Date.now()) / 1000);
  if (s <= 0) return tr('live.now');
  if (s < 600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const min = Math.round(s / 60);
  if (min < 60) return tr('live.in-min', { n: min });
  const h = Math.floor(min / 60);
  if (h < 48) return tr('live.in-h', { h, m: String(min % 60).padStart(2, '0') });
  return tr('live.in-d', { n: Math.round(h / 24) });
}

function liveHeures(h) {
  if (h == null) return '';
  if (h < 24) return tr('live.hours', { n: Math.round(h) });
  return tr('live.days-hours', { j: Math.floor(h / 24), h: Math.round(h % 24) });
}

const liveNote = (n) => (n == null ? '' : `${String(n).replace('.', I18Nrt.currentLocale().startsWith('fr') ? ',' : '.')}/10`);

// Une ligne d'événement : le fil d'activité et le replay parlent la même langue.
function liveEvenement(e) {
  const mr = e.mr ? `${e.mr} ` : '';
  switch (e.type) {
    case 'mr_opened': return { ico: 'i-plus', ton: 'accent', texte: tr('live.ev.opened', { mr, titre: e.titre }) };
    case 'mr_merged': return { ico: 'i-merge', ton: 'ok', texte: tr('live.ev.merged', { mr, titre: e.titre }) };
    case 'mr_closed': return { ico: 'i-close', ton: 'muted', texte: tr('live.ev.closed', { mr, titre: e.titre }) };
    case 'review': return { ico: 'i-eye', ton: e.note != null && e.note < 7 ? 'warn' : 'accent', texte: tr('live.ev.review', { mr, note: e.note != null ? liveNote(e.note) : '—' }) };
    case 'verification': return { ico: e.verdict === 'verified_pass' ? 'i-check' : 'i-alert', ton: e.verdict === 'verified_pass' ? 'ok' : 'err', texte: tr(e.verdict === 'verified_pass' ? 'live.ev.verif-pass' : 'live.ev.verif-fail', { nom: e.titre }) };
    case 'job': return { ico: 'i-bot', ton: e.statut === 'error' ? 'err' : 'ok', texte: tr(e.statut === 'error' ? 'live.ev.job-error' : 'live.ev.job-done', { kind: jobKindLabel(e.kind), titre: e.titre }) };
    default: return { ico: 'i-info', ton: 'muted', texte: e.titre || '' };
  }
}

// Le plein écran porte sur le Live seul : la barre de menu et l'en-tête de l'appli disparaissent.
function liveBasculerPleinEcran() {
  const el = $('#liveVue');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (el && el.requestFullscreen) el.requestFullscreen().catch(() => {});
}
$('#liveEcran').addEventListener('click', liveBasculerPleinEcran);
$('#liveBtn').addEventListener('click', () => ouvrirLive({ pleinEcran: true }));
$('#liveFermer').addEventListener('click', fermerLive);
/* Échap ferme. En plein écran, le navigateur garde le premier Échap pour en sortir : le second ferme.
   Une modale ouverte par-dessus (rare ici) garde le sien. */
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && liveActif() && !document.querySelector('.modal:not([hidden]), .modal.open')) fermerLive();
});
// Précédent depuis `#/live` : l'adresse est partie, le Live aussi.
window.addEventListener('hashchange', () => { if (window.location.hash !== '#/live') fermerLive(); });
document.addEventListener('fullscreenchange', () => {
  const b = $('#liveEcran span');
  if (b) b.textContent = tr(document.fullscreenElement ? 'live.fullscreen-exit' : 'live.fullscreen');
});
