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
/* Bornes : la sortie vient du code testé. Une ligne sans fin n'accumule pas sans limite (on garde son début, on jette
   la suite jusqu'au prochain retour à la ligne) ; une ligne est coupée avant toute expression régulière. */
const LIGNE_MAX = 4000;
const DIRECTIVE_RE = /#\s*(skip|todo)\b/i;

/* Les valeurs à masquer, sans doublon, la plus longue d'abord : un secret qui en contient un autre est masqué en
   entier, pas en deux morceaux dont l'un resterait lisible. */
const preparerMasques = (masques) => [...new Set((masques || []).map(String).filter(Boolean))].sort((a, b) => b.length - a.length);
function masquer(texte, masques) {
  let s = String(texte);
  for (const m of masques) if (s.includes(m)) s = s.split(m).join('***');
  return s;
}
/* UN TEXTE COUPÉ peut garder au bord le DÉBUT d'un secret (coupé en fin) ou sa FIN (coupé en tête) : `masquer` ne
   le reconnaît pas, il n'est pas entier. On retire ce bord-là, quel que soit l'endroit de la coupe — `***` étant plus
   court que le secret, une marge comptée en positions ne suffit pas. */
/* Le PLUS LONG fragment, tous masques confondus, et jusqu'à ce que plus rien ne corresponde : un secret qui en
   contient un autre ne laisse pas sa fin derrière le plus court. Retirer un peu trop ne révèle rien. */
function retirerFragments(texte, masques, { debut = false, fin = false } = {}) {
  let s = String(texte);
  for (let encore = true; encore;) {
    encore = false;
    let kFin = 0; let kDebut = 0;
    for (const m of masques) {
      for (let k = Math.min(m.length - 1, s.length); fin && k > kFin; k -= 1) if (s.endsWith(m.slice(0, k))) { kFin = k; break; }
      for (let k = Math.min(m.length - 1, s.length); debut && k > kDebut; k -= 1) if (s.startsWith(m.slice(-k))) { kDebut = k; break; }
    }
    if (kFin) { s = s.slice(0, -kFin); encore = true; }
    if (kDebut) { s = s.slice(kDebut); encore = true; }
  }
  return s;
}
/* Masquer puis couper à `max` caractères (par le début ou par la fin) : rien d'un secret ne passe la coupe.
   `coupeAvant` : le texte reçu était déjà coupé de ce côté-là (une ligne sans fin, une sortie trop longue). */
function masquerCouper(texte, masques, max, { garder = 'debut', coupeAvant = false } = {}) {
  masques = preparerMasques(masques);   // eslint-disable-line no-param-reassign -- le plus long d'abord, quel que soit l'appelant
  const parDebut = garder === 'debut';
  // Les fragments du bord coupé, sur le texte BRUT : masqué d'abord, un secret plus court logé dedans les déguiserait.
  let s = masquer(retirerFragments(texte, masques, parDebut ? { fin: coupeAvant } : { debut: coupeAvant }), masques);
  if (s.length > max) s = retirerFragments(parDebut ? s.slice(0, max) : s.slice(-max), masques, parDebut ? { fin: true } : { debut: true });
  return s;
}

/* `tap: false` (« Interpréter le TAP » décoché sur le vérificateur) : ni compteur, ni échec gardé au-delà du plafond. */
/** @param {{ ecrire: (l: string) => void, statut?: ((m: string) => void) | null, periodeMs?: number, max?: number,
 *   maxEchecs?: number, tap?: boolean, masques?: string[] }} options */
function fluxDirect({ ecrire, statut = null, periodeMs = 250, max = 2000, maxEchecs = 500, tap: lireTap = true, masques: brutes = [] }) {
  const masques = preparerMasques(brutes);
  const marge = masques.length ? masques[0].length : 0;
  const restes = new Map();     // flux → { texte: morceau de ligne pas encore terminé, jeter: au-delà de LIGNE_MAX }
  let attente = [];
  let ecrites = 0; let echecsEnPlus = 0; let masquees = 0;
  const tap = { ok: 0, ko: 0, saut: 0, vu: false };
  let tapChange = false;
  /* Une SUITE (`node --test`) écrit sa ligne APRÈS celles de ses sous-tests, plus indentées : un point TAP qui suit un
     point plus indenté que lui est donc une suite, et répéterait l'échec de son sous-test. */
  let niveauPrecedent = -1;
  let minuteur = null;

  const compteur = () => t('log.verify.tap-compteur', { ok: tap.ok, ko: tap.ko, saut: tap.saut, n: tap.saut });

  const vider = () => {
    minuteur = null;
    const lot = attente; attente = [];
    for (const l of lot) ecrire(l);
    if (tapChange && statut) { tapChange = false; statut(compteur()); }
  };
  const planifier = () => { if (!minuteur) { minuteur = setTimeout(vider, periodeMs); if (minuteur.unref) minuteur.unref(); } };

  const ligne = (brute, coupee = false) => {
    /* Masquer AVANT de couper, puis retirer au bord le fragment d'un secret coupé (`masquerCouper`). La marge (le plus
       long masque) : un secret commencé avant LIGNE_MAX est entier dans ce qu'on masque. */
    const visible = stripAnsi(brute);
    const l = masquerCouper(visible.slice(0, LIGNE_MAX + marge), masques, LIGNE_MAX,
      { coupeAvant: coupee || visible.length > LIGNE_MAX + marge }).trimEnd();
    if (!l.trim()) return;
    const m = lireTap ? TAP_RE.exec(l) : null;
    const echec = !!(m && m[1]);
    const niveau = m ? l.length - l.trimStart().length : 0;
    const suite = !!m && niveauPrecedent > niveau;
    if (m) niveauPrecedent = niveau;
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
      const r = restes.get(flux) || { texte: '', jeter: false };
      const lignes = String(morceau).split(/\r?\n|\r/);   // le morceau seul : jamais tout ce qui précède
      const dernier = lignes.pop();
      for (const l of lignes) {
        if (!r.jeter) ligne(r.texte + l);
        r.texte = ''; r.jeter = false;
      }
      if (!r.jeter) {
        r.texte += dernier;
        // Trop longue sans retour à la ligne : on écrit son début, la suite est jetée jusqu'au prochain retour.
        if (r.texte.length > LIGNE_MAX + marge) { ligne(r.texte, true); r.texte = ''; r.jeter = true; }
      }
      restes.set(flux, r);
    },
    /* Fin de la commande : la dernière ligne sans `\n`, ce qui attendait, puis ce qu'on n'a pas écrit et le compte TAP. */
    terminer() {
      for (const r of restes.values()) if (r.texte && !r.jeter) ligne(r.texte);
      restes.clear();
      if (minuteur) clearTimeout(minuteur);
      vider();
      if (masquees) ecrire(t('log.verify.direct-masquees', { n: masquees, count: masquees }));
      if (tap.vu) ecrire(compteur());
      return { tap: tap.vu ? { ...tap } : null, masquees };
    },
  };
}

module.exports = { fluxDirect, masquer, masquerCouper, preparerMasques };
