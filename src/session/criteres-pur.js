'use strict';
/* LES CRITÈRES D'ACCEPTATION, SANS DISQUE NI BASE : ce que le relevé et le lecteur final rendent est une DONNÉE NON
 * FIABLE (un agent l'a écrite, sous l'influence d'un ticket que n'importe qui a pu rédiger). Ce module la met en forme,
 * la valide, et décide ce que Mergerie en RETIENT. Rien ici n'écrit, rien ne lance : tout se teste à plat
 * (`test/unit-criteres.test.js`).
 *
 * Trois règles portent le module :
 *  - le contrôle mécanique ne fait que RÉTROGRADER : il ne change jamais un verdict en « tenu » ;
 *  - « prouvé » (une exécution l'a vu) et « selon lecture » (l'avis d'un agent) ne se confondent nulle part ;
 *  - un critère n'entre jamais dans les bloquants : un verdict de lecteur reste un jugement. */

// « vérificateur », « non vérifiable » : l'agent écrit l'une ou l'autre langue, avec ou sans accents.
const sansAccents = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const crypto = require('crypto');

const MAX_CRITERES = 12;
const MAX_ENONCE = 500;
const MAX_ORIGINE = 500;
const MAX_RAISON = 400;
const MAX_PREUVE = 300;
const MODES = ['test', 'verificateur', 'lecture'];
const VERDICTS = ['held', 'not_held', 'unverifiable'];
const DECISIONS = ['held', 'not_held', 'dropped'];

/* Marqueurs des deux blocs. Les noms sont propres à cette fonctionnalité : `neutraliser` (core/nonfiable.js) les
   connaît, pour qu'un ticket ne puisse pas en imiter un. */
const DEBUT_RELEVE = (n) => `<<<CRITERES ${n}`;
const FIN_RELEVE = (n) => `CRITERES ${n}>>>`;
const DEBUT_JUGEMENT = (n) => `<<<JUGEMENT ${n}`;
const FIN_JUGEMENT = (n) => `JUGEMENT ${n}>>>`;
/* LA FIN D'UN BLOC, LUE AVEC TOLÉRANCE : `NOM nonce` suivi d'au moins un chevron, où qu'il soit (collé à la dernière
   ligne, en gras…), ou seul sur sa ligne. Un agent (Codex, mesuré par `evals/lecteur-criteres`) en perd un, en ajoute
   deux, ou laisse derrière un jeton de son modèle (`<|fim_suffix|>`) : une réponse juste était rejetée comme illisible.
   Le nonce reste exigé — une donnée ne le connaît pas —, une ouverture (`<<<NOM nonce>>>`) n'est jamais une fin, et un
   bloc sans fin (tronqué) reste refusé. Rend l'index où la fin commence, `-1` sans fin. */
function finDeBloc(s, nom, nonce, depuis) {
  const m0 = `${nom} ${String(nonce).replace(/[^0-9a-zA-Z]/g, '')}`;
  const re = new RegExp(`(?<!<)${m0}[ \t]*>|(?<=^|\n)[ \t]*${m0}[ \t]*(?=\r?\n|$)`, 'g');
  re.lastIndex = depuis;
  const m = re.exec(s);
  return m ? m.index : -1;
}
/* LE DERNIER BLOC du texte : `{ i, j }` (où commence son ouverture, où commence sa fin), ou `null`. La dernière ouverture
   compte ; on ne remonte à la précédente que si elle est VIDE (rien après elle que des blancs ou des chevrons) : Codex en
   laisse parfois une sous ses lignes. Une ouverture qui a un corps mais pas de fin — une correction coupée — rend la
   réponse illisible : y substituer le bloc d'avant ferait retenir le brouillon que l'agent corrigeait. */
function dernierBlocFerme(s, debut, nom, nonce) {
  for (let k = s.lastIndexOf(debut), fin = s.length; k >= 0; fin = k, k = k > 0 ? s.lastIndexOf(debut, k - 1) : -1) {
    const j = finDeBloc(s, nom, nonce, k + debut.length);
    if (j >= 0 && j < fin) return { i: k, j };
    if (!/^[\s>]*$/.test(s.slice(k + debut.length, fin))) return null;
  }
  return null;
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const plat = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
const vraiFaux = (v) => v === true || v === 1 || /^(oui|yes|true|1)$/i.test(String(v == null ? '' : v).trim());

/** La forme canonique d'un critère : ce que l'empreinte couvre, dans cet ordre. */
function canonique(c) {
  return {
    cid: String(c.cid || ''),
    statement: plat(c.statement, MAX_ENONCE),
    origin: plat(c.origin, MAX_ORIGINE),
    hypothesis: vraiFaux(c.hypothesis) ? 1 : 0,
    proof_mode: MODES.includes(c.proof_mode) ? c.proof_mode : 'test',
    verifier_id: c.proof_mode === 'verificateur' && Number(c.verifier_id) ? Number(c.verifier_id) : null,
    repo_id: Number(c.repo_id) || null,
  };
}

/**
 * L'empreinte d'une liste : stable pour le même contenu, différente au moindre changement d'énoncé, de mode, de
 * vérificateur, de dépôt ou d'ORDRE (la liste est hachée dans l'ordre de ses positions).
 * @param {any[]} criteres
 */
function empreinteListe(criteres) {
  return sha(JSON.stringify((criteres || []).map(canonique)));
}

/** L'empreinte de la demande : la consigne de la session et le ticket qu'elle cite. Un espace de plus ne change rien. */
function empreinteDemande(task) {
  return sha(JSON.stringify([plat(task && task.prompt, 1e7), String((task && task.jira_key) || '')]));
}

/* Le prochain identifiant libre : `C<n>` au-dessus du plus grand déjà pris — jamais réutilisé dans une session, pour
   qu'un critère retiré puis remplacé ne prenne pas l'identifiant (et les verdicts) d'un autre. */
function prochainId(pris) {
  let max = 0;
  for (const id of pris) { const m = /^C(\d+)$/.exec(String(id)); if (m) max = Math.max(max, Number(m[1])); }
  return `C${max + 1}`;
}

/**
 * Le bloc du relevé : un tableau JSON entre les marqueurs, la DERNIÈRE ouverture du texte (un agent cite parfois la
 * consigne avant de répondre). Les identifiants de l'agent sont gardés s'ils sont de la forme `C<n>` et uniques —
 * c'est ainsi qu'ils restent stables d'une version à l'autre —, sinon renumérotés.
 * @param {string} texte
 * @param {string} nonce
 * @param {{ depots?: {id:number, project:string}[] }} [opts] les dépôts de la session, pour lire le champ `depot`
 * @returns {{ criteres: any[], erreur: null|'absent'|'illisible'|'vide', trop: boolean }}
 */
function lireReleve(texte, nonce, { depots = [] } = {}) {
  const s = String(texte || '');
  const b = dernierBlocFerme(s, DEBUT_RELEVE(nonce), 'CRITERES', nonce);
  if (!b) return { criteres: [], erreur: 'absent', trop: false };
  const { i, j } = b;
  let brut;
  try { brut = JSON.parse(s.slice(i + DEBUT_RELEVE(nonce).length, j).trim()); } catch { return { criteres: [], erreur: 'illisible', trop: false }; }
  if (!Array.isArray(brut)) return { criteres: [], erreur: 'illisible', trop: false };
  const parNom = new Map(depots.map((d) => [String(d.project).toLowerCase(), d.id]));
  const vus = new Set();
  const criteres = [];
  for (const x of brut) {
    if (!x || typeof x !== 'object') continue;
    const statement = plat(x.enonce != null ? x.enonce : x.statement, MAX_ENONCE);
    if (!statement) continue;
    const mode = sansAccents(x.mode || x.proof_mode);
    const depot = String(x.depot || x.repo || '').trim().toLowerCase();
    criteres.push({
      cid: /^C\d+$/.test(String(x.id || '')) && !vus.has(String(x.id)) ? String(x.id) : null,
      statement,
      origin: plat(x.origine != null ? x.origine : x.origin, MAX_ORIGINE),
      hypothesis: vraiFaux(x.hypothese != null ? x.hypothese : x.hypothesis) ? 1 : 0,
      proof_mode: MODES.includes(mode) ? mode : 'test',
      verifier_id: null,
      repo_id: depot && parNom.has(depot) ? parNom.get(depot) : null,
    });
    if (criteres[criteres.length - 1].cid) vus.add(criteres[criteres.length - 1].cid);
  }
  const trop = criteres.length > MAX_CRITERES;
  const gardes = criteres.slice(0, MAX_CRITERES);
  const pris = new Set(gardes.map((c) => c.cid).filter(Boolean));
  for (const c of gardes) if (!c.cid) { c.cid = prochainId(pris); pris.add(c.cid); }
  return { criteres: gardes, erreur: gardes.length ? null : 'vide', trop };
}

/**
 * Une liste corrigée par un humain : mise en forme et validée, AVANT d'être enregistrée. Les identifiants connus sont
 * gardés ; un critère ajouté reçoit le suivant libre (`deja` : tous les identifiants déjà pris dans la session).
 * @returns {{ criteres: any[], erreur: null|'vide'|'trop'|'enonce'|'mode'|'verificateur' }}
 */
function normaliserSaisie(liste, { deja = [] } = {}) {
  if (!Array.isArray(liste) || !liste.length) return { criteres: [], erreur: 'vide' };
  if (liste.length > MAX_CRITERES) return { criteres: [], erreur: 'trop' };
  const pris = new Set(deja);
  const vus = new Set();
  const out = [];
  for (const x of liste) {
    const c = canonique(x || {});
    if (!c.statement) return { criteres: [], erreur: 'enonce' };
    if (!MODES.includes(x && x.proof_mode)) return { criteres: [], erreur: 'mode' };
    if (c.proof_mode === 'verificateur' && !c.verifier_id) return { criteres: [], erreur: 'verificateur' };
    if (!/^C\d+$/.test(c.cid) || vus.has(c.cid)) { c.cid = prochainId(new Set([...pris, ...vus])); }
    vus.add(c.cid);
    out.push(c);
  }
  return { criteres: out, erreur: null };
}

/* ------------------------------------------------------------------ le verdict du lecteur */

const VERDICT_LU = {
  tenu: 'held', held: 'held', 'non tenu': 'not_held', 'not held': 'not_held', not_held: 'not_held',
  'non verifiable': 'unverifiable', unverifiable: 'unverifiable', 'not verifiable': 'unverifiable',
};

/** `fichier:ligne` → `{ file, line }`, ou `null`. Le préfixe `lecture:` / `fichier:` / `reading:` est toléré. */
function lireCitation(preuve) {
  const s = String(preuve || '').trim().replace(/^(lecture|fichier|reading|file)\s*:\s*/i, '').replace(/^`|`$/g, '');
  const m = /^([^\s:][^:]*?):(\d+)(?:[-–]\d+)?$/.exec(s);
  if (!m || m[1].includes('..') || m[1].startsWith('/')) return null;
  return { file: m[1], line: Number(m[2]) };
}

/** Le nom d'un test cité, sans son préfixe `test:` ni ses guillemets. */
// « - » : la consigne du lecteur dit « - » quand il n'a rien à citer — ce n'est pas un nom de test.
const nomTest = (preuve) => {
  const n = plat(String(preuve || '').replace(/^\s*test\s*:\s*/i, '').replace(/^[«"“'`]\s*|\s*[»"”'`]$/g, ''), MAX_PREUVE);
  return /^[-–—]*$/.test(n) ? '' : n;
};

/**
 * Le bloc du lecteur : une ligne par critère, `identifiant | verdict | preuve | raison [| appui]`. Une ligne illisible,
 * un identifiant inconnu ou déjà vu, un verdict hors liste : la ligne est IGNORÉE — le critère ressort alors « non
 * vérifiable » au contrôle. `null` quand le bloc manque.
 * @param {string} texte
 * @param {string} nonce
 * @param {string[]} cids les identifiants attendus
 * @returns {Map<string, {verdict:string, preuve:string, raison:string, appui:{file:string,line:number}|null}>|null}
 */
function lireJugement(texte, nonce, cids) {
  const s = String(texte || '');
  const b = dernierBlocFerme(s, DEBUT_JUGEMENT(nonce), 'JUGEMENT', nonce);
  if (!b) return null;
  const { i, j } = b;
  const attendus = new Set(cids);
  const out = new Map();
  for (const ligne of s.slice(i + DEBUT_JUGEMENT(nonce).length, j).split('\n')) {
    const parts = ligne.split('|').map((x) => x.trim());
    if (parts.length < 3) continue;
    const cid = parts[0].replace(/^[-*\s]+/, '');
    if (!attendus.has(cid) || out.has(cid)) continue;
    const verdict = VERDICT_LU[sansAccents(parts[1]).replace(/[_\s]+/g, ' ').trim()];
    if (!verdict) continue;
    let reste = parts.slice(3);
    let appui = null;
    if (reste.length >= 2) {
      const dernier = reste[reste.length - 1].replace(/^(appui|anchor)\s*:\s*/i, '');
      const cite = lireCitation(dernier);
      if (cite) { appui = cite; reste = reste.slice(0, -1); }
    }
    out.set(cid, { verdict, preuve: plat(parts[2], MAX_PREUVE), raison: plat(reste.join(' | '), MAX_RAISON), appui });
  }
  return out;
}

/* Deux noms de test désignent le même quand ils sont égaux, ou quand le nom vu se TERMINE par le nom cité après un
   séparateur de suite (« fichier › suite › nom », « Classe.nom ») : le lecteur cite rarement tout le chemin. */
function memeTest(vu, cite) {
  const a = plat(vu, 2000).toLowerCase();
  const b = plat(cite, 2000).toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  return [' › ', ' > ', '.', '::', ' - ', ' / ', '#'].some((sep) => a.endsWith(`${sep}${b}`));
}

/**
 * LE CONTRÔLE MÉCANIQUE d'un critère : ce que Mergerie retient de la ligne du lecteur. Ne fait que rétrograder.
 * @param {{ proof_mode:string, verifier_id?:number|null }} critere
 * @param {{ verdict:string, preuve:string, raison:string }|null|undefined} lu
 * @param {{ tests?: { statut:'fresh'|'stale'|'none', passed:string[], failed:string[] },
 *           verificateurs?: Map<number, { verdict:string, stale:boolean }>,
 *           ligneExiste?: (file:string, line:number) => boolean }} faits
 * @returns {{ retenu:string, force:null|'proven'|'reading', motif:string|null }}
 */
function controler(critere, lu, faits = {}) {
  const non = (motif) => ({ retenu: 'unverifiable', force: null, motif });
  if (!lu || !VERDICTS.includes(lu.verdict)) return non('no-line');
  if (lu.verdict === 'not_held') return lu.raison ? { retenu: 'not_held', force: null, motif: null } : non('no-reason');
  if (lu.verdict === 'unverifiable') return lu.raison ? non(null) : non('no-reason');
  // « tenu » : il faut que l'exécution, ou la citation, le confirme.
  if (critere.proof_mode === 'test') {
    const t = faits.tests || { statut: 'none', passed: [], failed: [] };
    const nom = nomTest(lu.preuve);
    if (!nom) return non('test-none');
    if (t.statut === 'none') return non('test-no-verification');
    if (t.statut === 'stale') return non('test-stale');
    if ((t.failed || []).some((x) => memeTest(x, nom))) return non('test-red');
    const vus = [...new Set((t.passed || []).filter((x) => memeTest(x, nom)))];
    if (!vus.length) return non('test-not-seen');
    /* PLUSIEURS TESTS VERTS finissent par le nom cité (« works », « renders ») et aucun n'est ce nom en entier : on ne sait
       pas lequel prouve, le rapprochement ne promeut pas. */
    if (vus.length > 1 && !vus.some((x) => plat(x, 2000).toLowerCase() === plat(nom, 2000).toLowerCase())) return non('test-ambiguous');
    return { retenu: 'held', force: 'proven', motif: null };
  }
  if (critere.proof_mode === 'verificateur') {
    if (!critere.verifier_id) return non('verifier-none');
    const v = faits.verificateurs && faits.verificateurs.get(Number(critere.verifier_id));
    if (!v) return non('verifier-absent');
    if (v.stale) return non('verifier-stale');
    if (v.verdict !== 'verified_pass') return non('verifier-red');
    return { retenu: 'held', force: 'proven', motif: null };
  }
  const cite = lireCitation(lu.preuve);
  if (!cite) return non('reading-no-citation');
  if (!faits.ligneExiste || !faits.ligneExiste(cite.file, cite.line)) return non('reading-not-found');
  return { retenu: 'held', force: 'reading', motif: null };
}

/**
 * LE PONT AVEC L'ÉPREUVE (second lot) : la cassure jouée sur la ligne d'appui d'un critère « tenu, prouvé » en mode
 * `test`. Ne fait que rétrograder ou ajouter une mention ; jamais de `non tenu` en `tenu`.
 * @param {{ retenu:string, force:string|null, motif:string|null }} r le verdict retenu par le contrôle
 * @param {{ proof_mode:string }} critere
 * @param {string} cite le test cité
 * @param {{ outcome:string, failed:string[] }|null} cassure `null` : aucune cassure jouée pour ce critère
 * @param {{ appui:boolean, ecartee?:boolean }} etat
 * @returns {{ retenu:string, force:string|null, motif:string|null, epreuve:null|'probed'|'other-test'|'unprobed', autres?:string[] }}
 */
function ponter(r, critere, cite, cassure, etat = { appui: false }) {
  if (critere.proof_mode !== 'test' || r.retenu !== 'held' || r.force !== 'proven') return { ...r, epreuve: null };
  if (!etat.appui || etat.ecartee || !cassure) return { ...r, epreuve: 'unprobed' };
  if (cassure.outcome === 'detected') {
    const echoues = cassure.failed || [];
    if (echoues.some((x) => memeTest(x, nomTest(cite)))) return { ...r, epreuve: 'probed' };
    return { ...r, epreuve: 'other-test', autres: echoues.slice(0, 5) };
  }
  if (cassure.outcome === 'undetected') return { retenu: 'unverifiable', force: null, motif: 'probe-undetected', epreuve: null };
  return { ...r, epreuve: 'unprobed' };
}

/* ------------------------------------------------------------------ le bilan */

/** Deux listes de têtes identiques : mêmes dépôts, mêmes SHA. */
function memesTetes(a, b) {
  const cle = (l) => JSON.stringify((l || []).map((x) => [Number(x.repo_id), String(x.sha || '')]).sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : 1)));
  return cle(a) === cle(b);
}

/**
 * Le bilan d'une liste validée, critère par critère, sur les têtes courantes : ce que voient la session, l'en-tête de
 * décision et le brief (UNE définition). Une décision humaine ne vaut que pour la version et les têtes où elle a été
 * prise.
 * @param {{ criteres:any[], retenus:Map<string,any>|null, decisions:any[], tetes:any[], lecture:{stale:boolean, statut:string}|null }} e
 */
function bilan({ criteres, retenus, decisions, tetes, lecture }) {
  const lignes = (criteres || []).map((c) => {
    const r = retenus ? retenus.get(c.cid) : null;
    const d = [...(decisions || [])].filter((x) => x.cid === c.cid && memesTetes(x.heads, tetes)).pop() || null;
    const final = d ? d.decision : (r ? r.retenu : null);
    return { cid: c.cid, retenu: r, decision: d, final, ouvert: !!r && !d && r.retenu !== 'held' };
  });
  const sans = !lecture || lecture.statut !== 'done' || lecture.stale;
  const compte = (f) => lignes.filter(f).length;
  return {
    lignes,
    total: lignes.length,
    lecture: !lecture ? 'absent' : lecture.statut !== 'done' ? (lecture.statut === 'error' ? 'error' : 'running') : lecture.stale ? 'stale' : 'fresh',
    ouverts: sans ? 0 : compte((l) => l.ouvert),
    tenus: sans ? 0 : compte((l) => l.final === 'held'),
    prouves: sans ? 0 : compte((l) => !l.decision && l.retenu && l.retenu.force === 'proven'),
    eprouves: sans ? 0 : compte((l) => !l.decision && l.retenu && l.retenu.epreuve === 'probed'),
    lecture_seule: sans ? 0 : compte((l) => !l.decision && l.retenu && l.retenu.force === 'reading'),
    non_tenus: sans ? 0 : compte((l) => l.decision && l.final === 'not_held'),
    abandonnes: sans ? 0 : compte((l) => l.final === 'dropped'),
  };
}

/**
 * Ce que l'en-tête de décision d'une MR en tire : `{ liste, item }`, ou `null` (session sans critères validés). Jamais
 * `blockers`.
 * @param {ReturnType<typeof bilan>|null} b
 */
function pourDecision(b) {
  if (!b || !b.total) return null;
  if (b.lecture === 'absent' || b.lecture === 'running' || b.lecture === 'error') return { liste: 'unknowns', item: { code: 'criteria-unchecked', total: b.total } };
  if (b.lecture === 'stale') return { liste: 'unknowns', item: { code: 'criteria-stale', total: b.total } };
  if (b.ouverts) return { liste: 'todo', item: { code: 'criteria-open', n: b.ouverts, total: b.total } };
  return { liste: 'info', item: { code: 'criteria', held: b.tenus, proven: b.prouves, probed: b.eprouves, total: b.total, not_held: b.non_tenus, dropped: b.abandonnes } };
}

module.exports = {
  MAX_CRITERES, MODES, VERDICTS, DECISIONS, DEBUT_RELEVE, FIN_RELEVE, DEBUT_JUGEMENT, FIN_JUGEMENT,
  canonique, empreinteListe, empreinteDemande, prochainId, lireReleve, normaliserSaisie,
  lireCitation, nomTest, lireJugement, memeTest, controler, ponter, memesTetes, bilan, pourDecision,
};
