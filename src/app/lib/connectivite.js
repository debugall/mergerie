'use strict';
/* LA FORGE EST-ELLE JOIGNABLE ? — ce qui tient `core/joignable.js` à jour pour l'application.
   Cas d'école : la forge est derrière un VPN, et Mergerie démarre avant que le VPN soit connecté. Rien ne doit
   casser, l'écran doit le dire, et tout doit repartir seul à la connexion.

     - `declarer()` : les forges de la configuration deviennent des hôtes surveillés (au démarrage, à chaque
       enregistrement des réglages) ; une sonde part aussitôt, sans que rien ne l'attende ;
     - pendant une coupure, une sonde toutes les 20 s — un appel court, sans jeton ;
     - au changement d'état : le journal, un événement (`forge.unreachable` / `forge.reachable`),
       et AU RETOUR une découverte immédiate — c'est elle que l'utilisateur attendait.

   Ce que la coupure SUSPEND vit chez chacun (`joignable.injoignable(...)` dans la découverte, les déclencheurs,
   les récurrences) : ici, seulement l'état et son rythme. Rien en mode démo : il n'y a pas de forge. */
const { getConfig } = require('../../data/config');
const forge = require('../../forge');
const joignable = require('../../core/joignable');
const events = require('../../core/events');

const SONDE_MS = 20000;
let minuteur = null;
let abonne = null;
let auRetour = () => {};
const demo = () => process.env.MERGERIE_DEMO === '1';

let declarees = '';
/** Rend `true` quand les hôtes surveillés ont CHANGÉ (une adresse de forge ajoutée, retirée, modifiée). */
function declarer() {
  if (demo()) return false;
  const cfg = getConfig();
  let liste = [];
  try { liste = forge.sondes(cfg); } catch { liste = []; }
  joignable.retenir(liste.flatMap((s) => [s.url, ...(s.alias || [])]));
  for (const s of liste) joignable.declarer(s.url, { nom: s.nom, sonde: s.sonde, alias: s.alias || [] });
  const signature = liste.map((s) => `${s.nom}|${s.url}`).join('\n');
  const change = signature !== declarees;
  declarees = signature;
  return change;
}
/** Sonder toutes les forges déclarées, maintenant (démarrage, bouton « Réessayer »). Rend leurs états. */
async function sonderTout() {
  if (demo()) return [];
  await Promise.all(joignable.tous().map((e) => joignable.sonder(e.url).catch(() => {})));
  return joignable.tous();
}

function surChangement({ nom, hote, etat, avant, code }) {
  if (etat === 'injoignable') {
    console.log(`[forge] ${nom} injoignable (${code || 'réseau'}) — ${hote} : VPN déconnecté ? Nouvelle sonde toutes les ${SONDE_MS / 1000} s.`);
    events.emit('forge.unreachable', { forge: nom, host: hote, code: code || null }).catch(() => {});
  } else if (etat === 'joignable' && avant === 'injoignable') {
    console.log(`[forge] ${nom} de nouveau joignable — ${hote}.`);
    events.emit('forge.reachable', { forge: nom, host: hote }).catch(() => {});
    Promise.resolve().then(() => auRetour()).catch((e) => console.log(`[forge] reprise : ${e.message}`));
  }
}

/** `retour` : ce qu'il faut rejouer quand une forge redevient joignable (la découverte). */
function demarrer({ retour } = {}) {
  arreter();
  if (retour) auRetour = retour;
  abonne = joignable.surChangement(surChangement);
  declarer();
  sonderTout().catch(() => {});
  minuteur = setInterval(() => {
    for (const e of joignable.tous()) if (e.etat === 'injoignable') joignable.sonder(e.url).catch(() => {});
  }, SONDE_MS);
  if (minuteur.unref) minuteur.unref();
}
function arreter() {
  declarees = '';
  if (minuteur) { clearInterval(minuteur); minuteur = null; }
  if (abonne) { abonne(); abonne = null; }
}

module.exports = { demarrer, arreter, declarer, sonderTout, SONDE_MS };
