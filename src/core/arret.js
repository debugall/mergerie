'use strict';
/* CTRL-C PENDANT QU'UN TRAVAIL TOURNE : ON DEMANDE. Arrêter le serveur tue ce qu'il a lancé (agents, vérificateurs,
   git) ; une review de vingt minutes partait sur un Ctrl-C tapé dans le mauvais terminal. Ici, seulement la
   DÉCISION — ce qui tourne, la question, l'arrêt sont fournis par le serveur, ce qui la rend jouable sans terminal.

   - SIGTERM, ou un terminal qui n'en est pas un (service, CI, `kill`) : arrêt immédiat, comme avant. Personne ne
     pourrait répondre, et un superviseur qui demande l'arrêt doit l'obtenir.
   - SIGINT, rien ne tourne : arrêt immédiat.
   - SIGINT, quelque chose tourne : la liste, puis « o/N ». Non (ou Entrée) : Mergerie continue. Un SECOND Ctrl-C
     pendant la question : arrêt, sans discuter.
   - Deux SIGINT à quelques millisecondes n'en font qu'un : lancé par `mergerie`, le serveur reçoit celui du terminal
     ET celui que le lanceur relaie. */
const REBOND_MS = 400;

/* CE QUI S'ÉCRIT DANS LE TERMINAL EST NETTOYÉ. La ligne d'un job reprend son message, donc un titre de merge request
   — un texte écrit par quelqu'un d'autre. Des séquences d'échappement y effaceraient la liste, réécriraient la
   question ou le titre de la fenêtre ; des marques bidirectionnelles en inverseraient la lecture. Une ligne, sans
   caractère de contrôle, 160 caractères au plus. */
// eslint-disable-next-line no-control-regex
const CONTROLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const propre = (ligne) => String(ligne == null ? '' : ligne).replace(CONTROLE, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 160);

function creerArret({ enCours, arreter, demander, dire, interactif, maintenant = Date.now }) {
  let question = false;
  let dernier = -Infinity;
  return async function surSignal(signal) {
    if (signal !== 'SIGINT') return arreter();
    const now = maintenant();
    const rebond = now - dernier < REBOND_MS;
    dernier = now;
    if (rebond) return undefined;
    if (question) return arreter();
    let lignes = [];
    try { lignes = interactif() ? enCours().map(propre).filter(Boolean) : []; } catch { lignes = []; }   // ne jamais empêcher l'arrêt
    if (!lignes.length) return arreter();
    question = true;
    let oui = true;
    try { dire('liste', lignes); oui = await demander(); } catch { oui = true; } finally { question = false; }
    if (oui) return arreter();
    dire('continue');
    return undefined;
  };
}

/* La question, au clavier. Entrée seule vaut NON : on ne perd pas un travail sur une touche de trop. Un Ctrl-C
   pendant la question arrive ici (`readline` tient le terminal, le signal ne part pas) et vaut oui ; un terminal qui
   se ferme aussi. */
function demanderClavier(question, { entree = process.stdin, sortie = process.stdout } = {}) {
  return new Promise((resolve) => {
    // eslint-disable-next-line global-require
    const rl = require('node:readline').createInterface({ input: entree, output: sortie });
    let rendu = false;
    const rendre = (v) => { if (rendu) return; rendu = true; rl.close(); resolve(v); };
    rl.on('SIGINT', () => rendre(true));
    rl.on('close', () => rendre(true));
    rl.question(question, (r) => rendre(/^\s*(o|oui|y|yes)\s*$/i.test(r)));
  });
}

module.exports = { creerArret, demanderClavier, propre, REBOND_MS };
