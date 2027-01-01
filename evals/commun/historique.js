'use strict';
/* L'HISTORIQUE DES RUNS : une ligne JSON par run, par évaluation (`evals/historique/<évaluation>.jsonl`), écrite par
 * `evals/campagne.js` et lue par `evals/comparer.js`. Chaque évaluation a son propre bilan ; la ligne en tire les
 * MÊMES colonnes pour toutes, pour que deux versions, deux modèles ou deux agents se comparent :
 *   - score : ce qui est juste, sur ce qui est mesuré ;
 *   - rappel : ce qui devait être trouvé et l'a été (le défaut, la faille, le vrai constat gardé…) ;
 *   - propres : ce qui devait être laissé tranquille et l'a été (le jumeau propre, le constat inventé écarté…) ;
 *   - interdits : les verdicts interdits (un bloquant laissé passer) ;
 *   - bruit : les alertes graves hors de tout défaut, quand l'évaluation en compte ;
 *   - par_cas : la part juste de chaque mesure, par cas — ce qui varie d'un run à l'autre ;
 *   - non_mesures : jamais comptés comme justes ; un run incomplet se signale, il ne se compare pas ;
 *   - cout : appels, tokens ESTIMÉS, coût ANNONCÉ par le backend et sur combien d'appels, durée.
 * Rappel et propres viennent des `axes` que l'évaluation déclare (`EVALUATION.axes`) : sans eux, « — », jamais 0. */
const fs = require('node:fs');
const path = require('node:path');

const DOSSIER = path.join(__dirname, '..', 'historique');

const compte = (x) => (x && Number.isFinite(x.n) && Number.isFinite(x.sur) ? { n: x.n, sur: x.sur } : null);

/** La part juste d'une mesure : ses éléments jugés (`items`, `criteres`… toute liste d'objets qui portent `juste`), ou
    son verdict seul ; `null` : non mesurée. */
function partJuste(m) {
  const j = m && m.jugement;
  if (!j || j.statut === 'panne') return null;
  const liste = Array.isArray(j.items) ? j.items
    : Object.values(j).find((v) => Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object' && typeof x.juste === 'boolean'));
  if (Array.isArray(liste)) return liste.length ? liste.filter((i) => i.juste).length / liste.length : null;
  if (typeof j.juste === 'boolean') return j.juste ? 1 : 0;
  return null;
}

/**
 * La ligne d'historique d'un résultat `--json`.
 * @param {any} r le fichier `--json` d'un run
 * @param {{ etiquette?: string|null, ref?: string|null, modifie?: boolean, env?: Record<string,string> }} o
 */
function normaliser(r, { etiquette = null, ref = null, modifie = false, env = {} } = {}) {
  const a = r.agrege || {};
  const ax = r.axes || {};
  // Les mesures sont sous la clé de l'évaluation (`revues`, `lectures`…) : le tableau dont les éléments sont jugés.
  const cle = Object.keys(r).find((k) => Array.isArray(r[k]) && r[k].length && r[k].every((m) => m && typeof m === 'object' && 'jugement' in m));
  const mesures = cle ? r[cle] : [];
  const parCas = {};
  for (const m of mesures) (parCas[m.cas] = parCas[m.cas] || []).push(partJuste(m));
  const sc = a.score || {};
  return {
    evaluation: r.evaluation, agent: r.agent, modele: r.modele,
    etiquette: etiquette || null, ref: ref || null, commit: r.commit || null, modifie: !!modifie,
    env: Object.keys(env).length ? env : undefined,
    date: r.date, repetitions: r.repetitions, cas: r.cas,
    score: Number.isFinite(sc.justes) ? { n: sc.justes, sur: sc.mesures } : null,
    rappel: ax.rappel ? compte(a[ax.rappel]) : null,
    propres: ax.propres ? compte(a[ax.propres]) : null,
    bruit: ax.bruit && Number.isFinite(a[ax.bruit]) ? a[ax.bruit] : null,
    interdits: Number.isFinite(a.interdits) ? a.interdits : null,
    instables: Array.isArray(a.instables) ? a.instables : [],
    non_mesures: compte(a.non_mesures) || { n: 0, sur: mesures.length },
    par_cas: parCas,
    cout: {
      appels: r.usage ? r.usage.appels : null,
      tokens_estimes: r.usage ? r.usage.tokens_estimes : ((a.cout && a.cout.tokens_estimes) || null),
      cout_usd: r.usage ? r.usage.cout_usd : null,
      annonces: r.usage ? r.usage.annonces : null,
      duree_ms: (a.cout && a.cout.duree_ms) || null,
    },
    code: r.code,
  };
}

function fichier(dossier, evaluation) { return path.join(dossier || DOSSIER, `${evaluation}.jsonl`); }

function ajouter(ligne, dossier = DOSSIER) {
  fs.mkdirSync(dossier, { recursive: true });
  fs.appendFileSync(fichier(dossier, ligne.evaluation), `${JSON.stringify(ligne)}\n`);
}

/** Les lignes d'une évaluation (toutes si `evaluation` est nul), dans l'ordre écrit. Une ligne illisible est sautée. */
function lire(dossier = DOSSIER, evaluation = null) {
  if (!fs.existsSync(dossier)) return [];
  const noms = evaluation ? [`${evaluation}.jsonl`] : fs.readdirSync(dossier).filter((f) => f.endsWith('.jsonl')).sort();
  const out = [];
  for (const n of noms) {
    const f = path.join(dossier, n);
    if (!fs.existsSync(f)) continue;
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try { out.push(JSON.parse(l)); } catch { /* sautée */ }
    }
  }
  return out;
}

module.exports = { DOSSIER, normaliser, partJuste, ajouter, lire, fichier };
