'use strict';
// @ts-check
/* LE JOURNAL D'UN JOB DE CI, tel qu'on peut le lire dans Mergerie (badge CI d'une merge request → un job → son
 * journal). Les deux forges le servent en texte brut, pensé pour leur propre visionneuse :
 *  - GitLab : codes de couleur ANSI, marqueurs de section (`section_start:1700000000:step_script`), retours
 *    chariot d'une barre de progression qui réécrit sa ligne ;
 *  - GitHub Actions : un horodatage ISO en tête de chaque ligne.
 * On les retire, on garde LA FIN (c'est là qu'est l'erreur) dans une borne de lignes et d'octets, et l'on masque
 * ce qui ressemble à un secret — la forge masque ses variables protégées, pas un jeton qu'un script a affiché.
 * Les valeurs exactes passées dans `masques` (les jetons de ce poste) sont remplacées avant les motifs. */

const { expurger } = require('../core/secrets-scan');

const MAX_LIGNES = 2000;
const MAX_OCTETS = 400 * 1024;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\x1b[=>]/g;   // eslint-disable-line no-control-regex
const SECTION = /section_(?:start|end):\d+:[A-Za-z0-9_.-]+(?:\[[^\]\r\n]*\])?\r?/g;
const HORODATAGE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;

/** @param {string} brut @param {{ masques?: string[] }} [opts] */
function nettoyerJournal(brut, { masques = [] } = {}) {
  let s = String(brut == null ? '' : brut).replace(/^\uFEFF/, '').replace(ANSI, '').replace(SECTION, '');
  const lignes = s.split('\n').map((l) => {
    // Une barre de progression réécrit sa ligne par `\r` : seule la dernière version se lit.
    const parts = l.replace(/\r$/, '').split('\r');
    let v = parts[parts.length - 1];
    for (let i = parts.length - 1; i >= 0 && !v; i -= 1) v = parts[i];
    return v.replace(HORODATAGE, '');
  });
  if (lignes.length && lignes[lignes.length - 1] === '') lignes.pop();
  const total = lignes.length;
  let garde = lignes.slice(-MAX_LIGNES);
  let tronque = garde.length < total;
  s = garde.join('\n');
  if (Buffer.byteLength(s) > MAX_OCTETS) {
    s = Buffer.from(s).subarray(-MAX_OCTETS).toString('utf8').replace(/^[^\n]*\n/, '');
    garde = s.split('\n');
    tronque = true;
  }
  for (const m of [...new Set(masques.filter((x) => typeof x === 'string' && x.length >= 8))].sort((a, b) => b.length - a.length)) {
    s = s.split(m).join('[secret masqué]');
  }
  s = expurger(s);
  return { texte: s, lignes: total, montrees: garde.length, tronque };
}

/* L'état d'un job, sur le même vocabulaire que le verdict d'un pipeline (`success` / `failed` / `running` /
   `pending` / `canceled` / `skipped` / `manual`). */
function etatJobGitlab(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'success' || s === 'failed' || s === 'running' || s === 'canceled' || s === 'skipped' || s === 'manual') return s;
  if (s === 'canceling') return 'canceled';
  return 'pending';
}

module.exports = { nettoyerJournal, etatJobGitlab, MAX_LIGNES };
