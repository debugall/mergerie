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
const { t } = require('../core/i18n');

const MAX_LIGNES = 2000;
const MAX_OCTETS = 400 * 1024;
/* Le brut est coupé à sa fin AVANT toute expression : un journal GitLab peut peser des dizaines de Mo, et chaque
   passe en coûte autant. Deux Mo de fin couvrent largement les 2 000 lignes gardées. */
const MAX_BRUT = 2 * 1024 * 1024;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\x1b[=>]/g;   // eslint-disable-line no-control-regex
const SECTION = /section_(?:start|end):\d{1,20}:[A-Za-z0-9_.-]{1,200}(?:\[[^[\]\r\n]{0,200}\])?\r?/g;
/* Une clé privée imprimée par un script : le BLOC entier, pas sa seule ligne d'en-tête (que `expurger` voit) — et,
   après la coupe, une fin de bloc dont le début est parti avec elle. */
const CLE = '-----(?:BEGIN|END) (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----';
const BLOC_CLE = new RegExp(`-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----|$)`, 'g');
const FIN_CLE_ORPHELINE = new RegExp(`^(?:(?!${CLE})[\\s\\S])*?-----END (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----`);
const HORODATAGE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;

/** @param {string} brut @param {{ masques?: string[] }} [opts] */
function nettoyerJournal(brut, { masques = [] } = {}) {
  let s = String(brut == null ? '' : brut).replace(/^\uFEFF/, '');
  let coupeBrute = false;
  if (s.length > MAX_BRUT) { s = s.slice(-MAX_BRUT).replace(/^[^\n]*\n/, ''); coupeBrute = true; }
  s = s.replace(ANSI, '').replace(SECTION, '').replace(BLOC_CLE, t('log.masque.cle'));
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
  let tronque = coupeBrute || garde.length < total;
  s = garde.join('\n');
  if (Buffer.byteLength(s) > MAX_OCTETS) {
    s = Buffer.from(s).subarray(-MAX_OCTETS).toString('utf8').replace(/^[^\n]*\n/, '');
    garde = s.split('\n');
    tronque = true;
  }
  for (const m of [...new Set(masques.filter((x) => typeof x === 'string' && x.length >= 8))].sort((a, b) => b.length - a.length)) {
    s = s.split(m).join(t('log.masque.secret'));
  }
  s = expurger(s.replace(FIN_CLE_ORPHELINE, t('log.masque.cle')));
  // Coupé dès le brut, le nombre total de lignes n'est pas connu : `null`, et l'écran ne l'invente pas.
  return { texte: s, lignes: coupeBrute ? null : total, montrees: garde.length, tronque };
}

/* L'état d'un job, sur le même vocabulaire que le verdict d'un pipeline (`success` / `failed` / `running` /
   `pending` / `canceled` / `skipped` / `manual`). */
function etatJobGitlab(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'success' || s === 'failed' || s === 'running' || s === 'canceled' || s === 'skipped' || s === 'manual') return s;
  if (s === 'canceling') return 'canceled';
  return 'pending';
}

/* CE QU'ON REMET À UN AGENT POUR CORRIGER : LES ZONES D'ÉCHEC, PAS LA FIN. Une suite de tests continue après un échec :
   sur un journal de 40 000 lignes, le `not ok` est à la ligne 10 830 et les 120 dernières ne racontent que la suite.
   On cherche donc, dans TOUT le brut, les lignes qui ont la forme d'un échec (TAP, annotations GitHub, exceptions,
   compilateurs, npm…), on garde quelques lignes autour de chacune, les PREMIÈRES d'abord — la cause précède ses
   conséquences — et toujours un peu de la fin (le code de sortie). Aucune forme reconnue : la fin seule, comme avant,
   plutôt qu'un extrait vide. Le tout dans une borne de caractères, masqué comme le journal affiché. */
/* PAS DE DÉTECTION DE L'OUTIL : une seule liste de formes, celles que les outils courants donnent à un échec. Chaque
   ligne ci-dessous est une famille ; un outil qui n'y est pas tombe sur le repli (la fin du journal), et s'ajoute ici
   avec sa ligne dans le test (`unit-forge-journal-ci`). */
const MARQUE_ECHEC = new RegExp([
  '^\\s*not ok\\b',                                             // TAP : node:test, tap, prove
  '##\\[error\\]', '^\\s*ERROR: ',                               // annotations GitHub Actions, runner GitLab
  '^\\s*(?:FAIL|FAILED|FAILURE|FATAL)\\b', '^\\s*--- FAIL',       // jest, pytest, go test
  '^=+ (?:FAILURES|ERRORS) =+', '^E\\s{2,}\\S',                    // pytest : la section, puis ses lignes « E   … »
  '^FAILURES!|^ERRORS!', '^There (?:was|were) \\d+ (?:failure|error)', 'Failed asserting that', '\\bPHP (?:Fatal|Parse) error', '^(?:Fatal|Parse) error: ',   // phpunit, php
  '^\\[(?:ERROR|FATAL)\\]', '<<< (?:FAILURE|ERROR)!', 'BUILD FAIL',   // maven, gradle
  '^\\s*\\d+:\\d+\\s+error\\b', '^\\s*[✗✖×]\\s',              // eslint, mocha et consorts
  '\\berror TS\\d+', '\\berror\\[E\\d+\\]', ':\\d+:\\d+: (?:fatal )?error:',   // tsc, rustc, gcc / clang
  '\\b[A-Z]\\w*(?:Error|Exception)\\b', 'Traceback \\(most recent', '\\bpanic:', 'Segmentation fault', 'npm ERR!',   // exceptions de toute langue
].join('|'));
// Huit Mo de tête, huit de queue ; au plus deux mille marques relevées (le budget n'en montre qu'une poignée).
const MAX_EXTRAIT = 8 * 1024 * 1024, MARQUES_MAX = 2000;
const PAS_UN_ECHEC = /^\s*(?:ok \d|# Subtest)/;
/** @param {string} brut @param {{ masques?: string[], avant?: number, apres?: number, fin?: number, max?: number, repli?: number }} [opts] */
function extraireEchecs(brut, { masques = [], avant = 3, apres = 22, fin = 25, max = 6000, repli = 120 } = {}) {
  /* BORNÉ AVANT TOUTE PASSE, MASQUÉ AVANT TOUTE DÉCOUPE. Un journal de plusieurs centaines de Mo ne se découpe pas en
     lignes : on en garde la tête et la queue (un échec est tôt ou tard, le milieu est le plus sacrifiable), et l'on
     plafonne les marques relevées. Et un secret se masque sur le texte ENTIER : une fenêtre de quelques lignes
     coupait un bloc de clé privée après son en-tête — le corps de la clé sortait alors sans rien qui le signale —
     ou un jeton en deux. Ce qui suit ne découpe donc que du texte déjà masqué. */
  const masquer = (part) => {
    /* Les habillages du terminal partent AVANT : un code de couleur au milieu d'un en-tête de clé ou d'un jeton le
       rendait méconnaissable au masque, puis disparaissait au nettoyage — le secret ressortait entier. */
    let m = part.replace(ANSI, '').replace(SECTION, '').replace(BLOC_CLE, t('log.masque.cle')).replace(FIN_CLE_ORPHELINE, t('log.masque.cle'));
    for (const v of [...new Set(masques.filter((x) => typeof x === 'string' && x.length >= 8))].sort((a, b) => b.length - a.length)) m = m.split(v).join(t('log.masque.secret'));
    return m;
  };
  let entier = String(brut == null ? '' : brut).replace(/^\uFEFF/, '');
  if (entier.length > 2 * MAX_EXTRAIT) {
    const tete = entier.slice(0, MAX_EXTRAIT).replace(/\n[^\n]*$/, ''), queue = entier.slice(-MAX_EXTRAIT).replace(/^[^\n]*\n/, '');
    entier = `${masquer(tete)}\n[… journal trop long : milieu non lu …]\n${masquer(queue)}`;
  } else entier = masquer(entier);
  const lignes = entier.split('\n').map((l) => {
    const parts = l.replace(/\r$/, '').split('\r');
    return (parts[parts.length - 1] || parts[0] || '').replace(ANSI, '').replace(SECTION, '').replace(HORODATAGE, '');
  });
  if (lignes.length && lignes[lignes.length - 1] === '') lignes.pop();
  const n = lignes.length;
  const touches = [];
  for (let i = 0; i < n && touches.length < MARQUES_MAX; i += 1) if (lignes[i].length < 2000 && MARQUE_ECHEC.test(lignes[i]) && !PAS_UN_ECHEC.test(lignes[i])) touches.push(i);
  const propre = (s) => nettoyerJournal(s, { masques }).texte;
  if (!touches.length) {
    const s = lignes.slice(-repli).join('\n');
    return { texte: propre(s.length > max ? s.slice(-max).replace(/^[^\n]*\n/, '') : s), zones: 0, lignes: n };
  }
  // Les zones, fusionnées quand elles se touchent ; la fin du journal en est toujours une.
  const zones = [];
  for (const i of [...touches, n - 1]) {
    const a = i === n - 1 ? Math.max(0, n - fin) : Math.max(0, i - avant), b = Math.min(n, i + apres + 1);
    const der = zones[zones.length - 1];
    if (der && a <= der[1]) der[1] = Math.max(der[1], b); else zones.push([a, b]);
  }
  // La fin est réservée ; le reste du budget va aux zones dans l'ordre du journal.
  const queue = zones.pop() || [0, n];
  // Les motifs de secrets (`expurger`) passent sur la zone ENTIÈRE, avant qu'on la raccourcisse.
  const texteDe = (/** @type {number[]} */ z) => expurger(lignes.slice(z[0], z[1]).join('\n'));
  let finTexte = texteDe(queue);
  if (finTexte.length > max / 3) finTexte = finTexte.slice(-Math.floor(max / 3)).replace(/^[^\n]*\n/, '');
  let reste = max - finTexte.length;
  const morceaux = [];
  let omises = 0;
  for (const z of zones) {
    if (reste < 200) { omises += 1; continue; }
    let s = texteDe(z);
    if (s.length > reste) s = s.slice(0, reste).replace(/\n[^\n]*$/, '');
    reste -= s.length;
    morceaux.push(`${t('log.ci.ligne', { n: z[0] + 1 })}\n${s}`);
  }
  if (omises) morceaux.push(t('log.ci.zones-omises', { n: omises }));
  morceaux.push(`${t('log.ci.fin-journal', { de: queue[0] + 1, a: n })}\n${finTexte}`);
  return { texte: propre(morceaux.join('\n[…]\n')), zones: zones.length, lignes: n };
}

// Les jetons de ce poste : jamais dans un journal affiché ou transmis, même si un script les a imprimés.
const masquesConfig = (cfg) => Object.entries(cfg || {})
  .filter(([k, v]) => /token|secret|password|pass$/i.test(k) && typeof v === 'string' && v.length >= 8).map(([, v]) => v);

module.exports = { nettoyerJournal, extraireEchecs, etatJobGitlab, masquesConfig, MAX_LIGNES };
