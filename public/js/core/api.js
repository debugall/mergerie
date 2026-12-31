'use strict';
/* `api` : la langue voyage avec la requête, le code du refus quand le serveur en donne un. */
/* LES APPELS EN VOL. `transverse/mesure.js` pose ici deux fonctions pour dater « l'écran a fini de répondre » ; sans
   elles (elle se charge après), rien ne se passe. Une mesure ne doit jamais faire échouer un appel. */
const apiEnVol = { debut: null, fin: null };
/* LES APPELS LENTS N'OCCUPENT JAMAIS TOUTES LES CONNEXIONS. Le navigateur en ouvre six vers une même adresse, TOUS
   ONGLETS CONFONDUS ; ces lectures de fond attendent la forge ou un `git fetch`. Deux onglets en lançaient huit, et
   le moindre clic attendait plusieurs secondes derrière elles. Trois à la fois : la moitié reste libre pour les
   gestes. Le verrou du navigateur est partagé entre onglets ; sans lui (adresse http hors localhost), on n'attend pas. */
const APPELS_LENTS = new RegExp('^/(me|brief|agents/\\d+/age)(\\?|$)');
const TOURS_LENTS = ['mergerie-lent-1', 'mergerie-lent-2', 'mergerie-lent-3'];
let tourSuivant = Math.floor(Math.random() * TOURS_LENTS.length);
async function aSonTour(path, appel) {
  if (!navigator.locks) return appel();
  for (const nom of TOURS_LENTS) {
    const r = await navigator.locks.request(nom, { ifAvailable: true }, async (v) => (v ? { fait: await appel() } : null));
    if (r) return r.fait;
  }
  tourSuivant = (tourSuivant + 1) % TOURS_LENTS.length;
  return navigator.locks.request(TOURS_LENTS[tourSuivant], appel);
}
async function api(path, opts = {}) {
  let suivi = null;
  try { suivi = apiEnVol.debut ? apiEnVol.debut(path, opts.method) : null; } catch { suivi = null; }
  try { return await (APPELS_LENTS.test(path) ? aSonTour(path, () => apiSansSuivi(path, opts)) : apiSansSuivi(path, opts)); } finally {
    try { if (suivi && apiEnVol.fin) apiEnVol.fin(suivi); } catch { /* idem */ }
  }
}
async function apiSansSuivi(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    cache: 'no-store', // jamais de cache : on veut toujours le contenu à jour
    /* LA LANGUE VOYAGE AVEC LA REQUÊTE. Elle vit dans le navigateur (localStorage), le serveur
       la lisait en base : changer de langue à l'écran laissait les messages du serveur — et les
       libellés qu'il fabrique, comme ceux du mode démo — dans l'ancienne. */
    headers: { 'Content-Type': 'application/json', 'X-Mergerie-Lang': readLang(), ...(opts.headers || {}) },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    /* LE JETON LOCAL EST RÉGÉNÉRÉ À CHAQUE DÉMARRAGE DU SERVEUR (revue de add-secure-layer-2) :
       un onglet resté ouvert depuis avant un redémarrage porte l'ANCIEN cookie, et resterait
       bloqué en 401 sur chaque appel jusqu'à ce qu'on recharge la page à la main. On le fait à
       sa place — recharger repose un cookie frais (`GET /` le fait), et c'est la seule sortie :
       aucun jeton présenté par l'utilisateur ne peut réparer celui-ci. */
    /* UNE SEULE FOIS par onglet et par minute : si le rechargement ne répare rien (cookie qu'un
       autre onglet ou une autre instance écrase), boucler à chaque appel ne ferait que saturer. */
    /* LE COFFRE DES JETONS A ÉTÉ VERROUILLÉ (Réglages → Sécurité, ou un autre onglet) : recharger
       sert la page de connexion. */
    if (data.code === 'COFFRE_VERROUILLE') location.reload();
    if (data.code === 'JETON_LOCAL') {
      let dernier = 0;
      try { dernier = Number(sessionStorage.getItem('mergerie_rechargement_jeton')) || 0; } catch { /* stockage indisponible */ }
      if (Date.now() - dernier > 60000) {
        try { sessionStorage.setItem('mergerie_rechargement_jeton', String(Date.now())); } catch { /* idem */ }
        location.reload();
      }
    }
    const e = new Error(data.error || res.statusText);
    /* Le CODE du refus, quand le serveur en donne un. Reconnaître un cas particulier au mot
       près dans le message ne marcherait pas : il est traduit. */
    if (data.code) e.code = data.code;
    e.data = data;
    throw e;
  }
  return data;
}

