'use strict';
/* LA SORTIE D'UNE COMMANDE DE VÉRIFICATEUR, EN DIRECT DANS LE JOURNAL DU JOB.
 *
 * stdout ET stderr — un `npm test`, un `node --test` écrivent leurs résultats sur stdout ; seul stderr défilait.
 *   - Ligne par ligne : un morceau lu peut couper une ligne en deux, on garde la fin jusqu'au prochain `\n`.
 *   - Par paquets : les lignes partent toutes les `periodeMs`, pas une écriture en base à chaque octet.
 *   - Plafonnées : au-delà de `max` lignes par commande, on compte sans écrire (sauf les `not ok`, qu'on veut
 *     voir, jusqu'à `maxEchecs` de plus) et une dernière ligne dit combien sont restées hors du journal. La sortie
 *     COMPLÈTE, elle, reste celle que lit l'analyse des tests (`lancerUne`) : ceci n'est que l'affichage.
 *   - TAP : chaque `ok N` / `not ok N` (sous-tests indentés compris, `# SKIP` / `# TODO` à part) fait avancer un
 *     compteur — sauf la ligne d'une SUITE, qui suit ses sous-tests plus indentés et répéterait leur échec —, posé comme message du job (`statut`) à chaque paquet, et écrit une fois dans le journal à la fin.
 *
 * Pur : ni base ni processus ; `ecrire(ligne)` et `statut(texte)` sont fournis par l'appelant. */

const { stripAnsi } = require('../../public/runtime/ansi-runtime.js');
const { t } = require('../core/i18n');

const TAP_RE = /^\s*(not )?ok\s+\d+\b(.*)$/;
const DIRECTIVE_RE = /#\s*(skip|todo)\b/i;

/* `tap: false` (« Interpréter le TAP » décoché sur le vérificateur) : ni compteur, ni échec gardé au-delà du plafond. */
/** @param {{ ecrire: (l: string) => void, statut?: ((m: string) => void) | null, periodeMs?: number, max?: number,
 *   maxEchecs?: number, tap?: boolean }} options */
function fluxDirect({ ecrire, statut = null, periodeMs = 250, max = 2000, maxEchecs = 500, tap: lireTap = true }) {
  const restes = new Map();     // flux → morceau de ligne pas encore terminé
  let attente = [];
  let ecrites = 0; let echecsEnPlus = 0; let masquees = 0;
  const tap = { ok: 0, ko: 0, saut: 0, vu: false };
  let tapChange = false;
  const sousTests = new Map();   // indentation → un point TAP plus indenté est passé depuis le dernier à ce niveau
  let minuteur = null;

  const compteur = () => t('log.verify.tap-compteur', { ok: tap.ok, ko: tap.ko, saut: tap.saut, n: tap.saut });

  const vider = () => {
    minuteur = null;
    const lot = attente; attente = [];
    for (const l of lot) ecrire(l);
    if (tapChange && statut) { tapChange = false; statut(compteur()); }
  };
  const planifier = () => { if (!minuteur) { minuteur = setTimeout(vider, periodeMs); if (minuteur.unref) minuteur.unref(); } };

  const ligne = (brute) => {
    const l = stripAnsi(brute).replace(/\s+$/, '');
    if (!l.trim()) return;
    const m = lireTap ? TAP_RE.exec(l) : null;
    const echec = !!(m && m[1]);
    const niveau = m ? l.length - l.trimStart().length : 0;
    const suite = m && sousTests.get(niveau) === true;
    if (m) {
      sousTests.set(niveau, false);
      for (const n of sousTests.keys()) if (n < niveau) sousTests.set(n, true);
      for (let n = 0; n < niveau; n += 1) if (!sousTests.has(n)) sousTests.set(n, true);
    }
    if (m && !suite) {
      tap.vu = true; tapChange = true;
      if (DIRECTIVE_RE.test(m[2])) tap.saut += 1;
      else if (echec) tap.ko += 1;
      else tap.ok += 1;
    }
    if (ecrites < max) { ecrites += 1; attente.push(l); }
    else if (echec && echecsEnPlus < maxEchecs) { echecsEnPlus += 1; attente.push(l); }
    else masquees += 1;
    planifier();
  };

  return {
    pousser(flux, morceau) {
      const texte = (restes.get(flux) || '') + String(morceau);
      const lignes = texte.split(/\r?\n|\r/);
      restes.set(flux, lignes.pop());
      for (const l of lignes) ligne(l);
    },
    /* Fin de la commande : la dernière ligne sans `\n`, ce qui attendait, puis ce qu'on n'a pas écrit et le compte TAP. */
    terminer() {
      for (const reste of restes.values()) if (reste) ligne(reste);
      restes.clear();
      if (minuteur) clearTimeout(minuteur);
      vider();
      if (masquees) ecrire(t('log.verify.direct-masquees', { n: masquees, count: masquees }));
      if (tap.vu) ecrire(compteur());
      return { tap: tap.vu ? { ...tap } : null, masquees };
    },
  };
}

module.exports = { fluxDirect };
