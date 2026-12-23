'use strict';
// @ts-check
/* LA VÉRIFICATION TLS COUPÉE PAR L'ENVIRONNEMENT (revue RSSI, B2).
 *
 * `GITLAB_INSECURE_TLS=1`, `GITHUB_INSECURE_TLS=1` (et `<PLUGIN>_INSECURE_TLS=1`) coupent la vérification des
 * certificats pour l'API et pour git ; `NODE_TLS_REJECT_UNAUTHORIZED=0` hérité du shell la coupe pour tout Node, et
 * `GIT_SSL_NO_VERIFY` pour tout git. Le jeton de forge part alors sur une connexion qu'un intermédiaire peut lire.
 *
 * SOUS POLITIQUE (appliquée ou mode restreint) : ces variables sont RETIRÉES de l'environnement du processus — donc de
 * chaque requête et de chaque enfant (git, agent, vérificateur) —, le retrait est un écart de conformité et un refus
 * journalisé (audit). Le retrait de la politique les rend telles qu'elles étaient.
 * HORS POLITIQUE : rien ne change. */

/** Les variables de l'environnement qui coupent la vérification TLS : `[{ nom, valeur }]`. */
function presentes(env = process.env) {
  const out = [];
  for (const [nom, valeur] of Object.entries(env)) {
    if (valeur == null) continue;
    if (/_INSECURE_TLS$/.test(nom) && String(valeur) === '1') out.push({ nom, valeur: String(valeur) });
    else if (nom === 'NODE_TLS_REJECT_UNAUTHORIZED' && String(valeur) === '0') out.push({ nom, valeur: String(valeur) });
    // git lit la seule PRÉSENCE de la variable (même vide ou « 0 »).
    else if (nom === 'GIT_SSL_NO_VERIFY') out.push({ nom, valeur: String(valeur) });
  }
  return out.sort((a, b) => (a.nom < b.nom ? -1 : 1));
}

/** Retirées sous politique, gardées pour les rendre au retrait de celle-ci. */
let retirees = [];

const interdit = () => {
  // eslint-disable-next-line global-require
  const politique = require('./politique');
  return politique.appliquee() || politique.restreint();
};

/** Met l'environnement en accord avec la politique en vigueur. Rend les noms retirés (vide hors politique). */
function appliquer() {
  if (interdit()) {
    const nouvelles = presentes();
    for (const v of nouvelles) delete process.env[v.nom];
    if (nouvelles.length) {
      retirees = [...retirees.filter((r) => !nouvelles.some((n) => n.nom === r.nom)), ...nouvelles];
      // eslint-disable-next-line global-require
      require('./politique').signalerRefus('tls', { motif: 'tls-non-verifie', detail: nouvelles.map((v) => v.nom).join(', ') });
    }
  } else if (retirees.length) {
    for (const v of retirees) if (process.env[v.nom] === undefined) process.env[v.nom] = v.valeur;
    retirees = [];
  }
  return retirees.map((v) => v.nom);
}

/** Ce que l'écran et la conformité disent : `{ retirees, actives }` — noms seulement, jamais de valeur. */
const etat = () => ({ retirees: retirees.map((v) => v.nom), actives: presentes().map((v) => v.nom) });

/** Les écarts de conformité : une variable retirée sous politique en est un (la DSI doit la faire disparaître). */
const ecarts = () => retirees.map((v) => ({ champ: 'tls', base: v.nom, regle: 'tls-non-verifie' }));

/** Garde au moment d'une requête : sous politique, la variable ne vaut rien même posée après le démarrage. */
function autorisee(nom) {
  if (!interdit()) return true;
  if (process.env[nom] !== undefined) appliquer();
  return false;
}

let branche = false;
/** Une fois par processus : applique maintenant et à chaque changement d'état de la politique. */
function brancher() {
  if (branche) return appliquer();
  branche = true;
  // eslint-disable-next-line global-require
  require('./politique').surChangement(() => { try { appliquer(); } catch (e) { console.log(`[tls] ${e.message}`); } });
  return appliquer();
}

module.exports = { presentes, appliquer, brancher, etat, ecarts, autorisee };
