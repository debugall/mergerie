'use strict';
/* Analyse du graphe des branches (onglet Git → explorateur).

   Trois informations, de fiabilité TRÈS différente — c'est le point central de ce
   module, et l'interface doit le refléter au lieu de tout présenter à plat :

   1. ahead/behind vs la branche par défaut  → EXACT   (graphe des commits)
   2. « mergée dans X »                      → CERTAIN si une MR l'atteste,
                                               sinon EXACT (branches qui contiennent son sommet)
   3. « créée depuis X »                     → INFÉRÉ, jamais certain

   Sur le point 3 : git n'enregistre nulle part de quelle branche une branche a été
   créée. Une branche est un pointeur vers un commit ; le graphe ne conserve que des
   liens entre commits. On ne peut donc que déduire, et la déduction se trompe dès
   que deux branches partent du même commit — cas courant. D'où un champ
   `confidence` sur chaque origine, que l'appelant DOIT afficher. */

const path = require('path');
const git = require('./git');

// Le clone local est indispensable ici : l'analyse exige l'historique complet.
// `--force` : un tag supprimé puis recréé sur un autre SHA ferait sinon échouer TOUT le
// fetch (« would clobber existing tag », code 1). Le clone est un miroir d'exploration :
// il doit refléter le remote, donc on écrase le tag local par la version distante.
async function fetchRepo(cwd, onLog = () => {}) {
  await git.run('git', ['fetch', '--prune', '--tags', '--force', 'origin'], { cwd, onLog });
}

async function gitOut(cwd, args) {
  const r = await git.run('git', args, { cwd });
  return String(r.stdout || '').trim();
}

/* LIGNÉE PROPRE d'une branche : la suite de ses PREMIERS parents. Un merge fait entrer une autre
   branche par son second parent, sans l'ajouter à cette suite : `develop` mergée dix fois dans
   `main` n'apparaît jamais dans la lignée de `main`, et `main` mergée dans une branche n'en
   rallonge pas la lignée. Mémoïsée par ref pour l'analyse en cours. */
async function lignee(cwd, ref, memo) {
  if (!memo.has(ref)) {
    memo.set(ref, gitOut(cwd, ['rev-list', '--first-parent', ref])
      .then((out) => new Set(out.split('\n').filter(Boolean)))
      .catch(() => new Set()));
  }
  return memo.get(ref);
}

/* Début d'une branche sur la frise : on remonte sa lignée propre jusqu'au premier commit qui
   appartient à la lignée d'une de ses références (sa branche d'origine, la branche par défaut) ;
   le commit d'avant est le premier de la branche. Juste avant comme après un merge — les commits
   d'une branche mergée restent hors de la lignée de sa cible —, et juste pour une branche qui VIT
   et se merge régulièrement (`develop` dans `main`) : son début ne recule pas à chaque merge.
   Date d'AUTEUR : un rebase réécrit la date de commit à aujourd'hui, pas celle-là. Null quand la
   branche n'a rien en propre, ou après une avance rapide (sa lignée est alors celle de la cible). */
async function branchStartDate(cwd, ref, references, memo) {
  const refs = await Promise.all(references.map((r) => lignee(cwd, r, memo)));
  const dedans = (sha) => refs.some((set) => set.has(sha));
  try {
    for (const limite of [2000, 0]) {
      const args = ['log', '--first-parent', '--format=%H %aI'];
      if (limite) args.push(`-n${limite}`);
      const lignes = (await gitOut(cwd, [...args, ref])).split('\n').filter(Boolean);
      let debut = null;
      for (const l of lignes) {
        const [sha, date] = l.split(' ');
        if (dedans(sha)) return debut;
        debut = date;
      }
      // Lignée entière parcourue sans croiser de référence : histoire disjointe, son plus vieux commit.
      if (!limite || lignes.length < limite) return debut;
    }
  } catch { /* ref illisible */ }
  return null;
}

/* LE GRAPHE EN MÉMOIRE. Avance/retard, « contenue dans » et l'origine se répondaient à coups de `rev-list` et de
   `merge-base` — un processus par PAIRE de branches pour l'origine : 59 000 processus et neuf minutes sur un dépôt de
   175 branches. Un seul `rev-list --parents` sur les sommets donne tout le graphe ; les ancêtres d'un commit sont un
   ensemble de bits, et chaque question devient une opération sur deux ensembles.
   - `sauf(a, b)` = |ancêtres(a) \ ancêtres(b)| = `git rev-list --count b..a`.
   - L'origine comptait les commits propres à la branche depuis sa `merge-base` avec la candidate. Quand cette base est
     unique, les ancêtres communs sont exactement les siens, et ce compte vaut `sauf(ref, cand)`. Après un merge croisé
     (plusieurs bases), git en prenait une au hasard de son parcours ; ici, c'est l'ensemble commun : le compte le plus juste.
   `refs` : les motifs de `for-each-ref` ; leur ordre est celui de `contained_in`. */
async function chargerGraphe(cwd, refs) {
  const sommets = new Map();   // refname complet → sha
  try {
    /* Un tag ANNOTÉ est un objet `tag` : son sommet est le commit qu'il désigne (`*objectname`). */
    const out = await gitOut(cwd, ['for-each-ref', '--format=%(refname) %(objectname) %(objecttype) %(*objectname) %(*objecttype)', ...refs]);
    for (const l of out.split('\n').filter(Boolean)) {
      const [ref, sha, type, pele, typePele] = l.split(' ');
      if (type === 'commit') sommets.set(ref, sha);
      else if (type === 'tag' && typePele === 'commit') sommets.set(ref, pele);
    }
  } catch { /* dépôt illisible : graphe vide, chaque réponse sera « inconnue » comme avant */ }
  const index = new Map();
  const parents = [];
  const shas = [...new Set(sommets.values())];
  if (shas.length) {
    try {
      const out = await gitOut(cwd, ['rev-list', '--parents', ...shas]);
      const lignes = out.split('\n').filter(Boolean).map((l) => l.split(' '));
      lignes.forEach((p) => index.set(p[0], index.size));
      for (const p of lignes) parents.push(p.slice(1).map((x) => index.get(x)).filter((x) => x != null));
    } catch { index.clear(); parents.length = 0; }
  }
  const mots = Math.ceil(index.size / 32) || 1;
  const memo = new Map();
  function ancetres(sha) {
    const i = index.get(sha);
    if (i == null) return null;
    if (memo.has(i)) return memo.get(i);
    const bits = new Uint32Array(mots);
    const pile = [i];
    let n = 0;
    while (pile.length) {
      const c = pile.pop();
      const m = 1 << (c & 31);
      if (bits[c >>> 5] & m) continue;
      bits[c >>> 5] |= m; n++;
      for (const p of parents[c]) pile.push(p);
    }
    const r = { bits, n };
    memo.set(i, r);
    return r;
  }
  const pop = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
  const tip = (ref) => sommets.get(ref) || sommets.get(`refs/remotes/${ref}`) || sommets.get(`refs/heads/${ref}`) || null;
  return {
    sommets, tip, ancetres,
    /* |ancêtres(a) \ ancêtres(b)| ; null si l'un manque. */
    sauf(a, b) {
      const A = ancetres(a); const B = ancetres(b);
      if (!A || !B) return null;
      let n = 0;
      for (let k = 0; k < mots; k++) n += pop(A.bits[k] & ~B.bits[k]);
      return n;
    },
    contient(conteneur, sha) {
      const A = ancetres(conteneur); const i = index.get(sha);
      return !!A && i != null && !!(A.bits[i >>> 5] & (1 << (i & 31)));
    },
  };
}

/* Les trois questions de l'analyse, sur le graphe : `rev-list --left-right --count`, `for-each-ref --contains` (les
   branches dont l'historique inclut le sommet — PAS `--merged`, qui dit l'inverse) et l'origine par base commune la plus
   proche du sommet. */
function aheadBehindG(G, ref, base) {
  const r = G.tip(ref); const b = G.tip(base);
  const ahead = r && b ? G.sauf(r, b) : null;
  const behind = r && b ? G.sauf(b, r) : null;
  return ahead == null || behind == null ? { ahead: null, behind: null } : { ahead, behind };
}

function mergedIntoG(G, ref, candidates, { bare, prefixe }) {
  const sha = G.tip(ref);
  if (!sha) return [];
  const noms = [];
  for (const [r, s] of G.sommets) {
    const n = r.replace(prefixe, '');
    if (n !== bare && candidates.includes(n) && !noms.includes(n) && G.contient(s, sha)) noms.push(n);
  }
  return noms;
}

function inferOriginG(G, ref, candidates, defaultBranch, refDe) {
  const tip = G.tip(refDe(ref));
  const scored = [];
  if (tip) {
    const total = G.ancetres(tip).n;
    for (const cand of candidates) {
      if (cand === ref) continue;
      const c = G.tip(refDe(cand));
      if (!c) continue;
      const own = G.sauf(tip, c);
      // 0 : ref est un ancêtre de la candidate, en aval. Tout : aucune base commune (histoires disjointes).
      if (own == null || own === 0 || own === total) continue;
      scored.push({ branch: cand, own });
    }
  }
  if (!scored.length) return { branch: null, confidence: 'unknown' };
  scored.sort((a, b) => a.own - b.own || a.branch.length - b.branch.length);
  const best = scored[0];
  const ties = scored.filter((s) => s.own === best.own);
  if (ties.length > 1) {
    /* Égalité stricte (branches parties du même commit) : aucune heuristique ne départage. La branche par défaut,
       la plus probable, mais « ambiguous » et les autres exposées — l'interface montre le doute. */
    const pick = ties.find((t) => t.branch === defaultBranch) || best;
    return { branch: pick.branch, confidence: 'ambiguous', alternatives: ties.map((t) => t.branch).filter((b) => b !== pick.branch).slice(0, 4) };
  }
  return { branch: best.branch, confidence: 'inferred' };
}

/* Les branches distantes qui portent `sha`, la branche par défaut d'abord — ce que rendait `git.branchesForCommit`
   (`branch -r --contains`, un processus par tag), lu sur un graphe chargé sur `refs/remotes`. */
function branchesPortant(G, sha, defaultBranch) {
  const noms = [];
  for (const [ref, s] of G.sommets) {
    const n = ref.split('/').slice(3).join('/');
    if (n && n !== 'HEAD' && !noms.includes(n) && G.contient(s, sha)) noms.push(n);
  }
  return noms.sort((a, b) => (a === defaultBranch ? -1 : b === defaultBranch ? 1 : a.localeCompare(b)));
}

/* `fn` sur chaque élément, `n` à la fois, résultats dans l'ordre : ce qui reste par branche (une lignée, un `log`) est
   un processus git chacun, et en série ils s'additionnent. */
async function parLots(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const ouvrier = async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, ouvrier));
  return out;
}

const plusTot = (a, b) => (!a ? b || null : (!b ? a : (Date.parse(a) <= Date.parse(b) ? a : b)));

/* Analyse complète d'un dépôt cloné.
   `mrs` vient de l'API GitLab : c'est la seule source CERTAINE d'une origine
   (source_branch → target_branch d'une MR réellement mergée).
   `refDe` : la ref git d'une branche — `origin/<nom>` dans nos clones ; dans le dépôt de l'utilisateur (Git → Dépôt
   local), sa branche locale si elle existe, sinon celle d'origin (`local: true`). */
async function analyzeBranches(cwd, { branches, defaultBranch, mrs = [], limit = 400, refDe = (n) => `origin/${n}`, local = false }) {
  const names = branches.map((b) => b.name);
  const memo = new Map();
  // Index des MR par branche source : une MR mergée fixe l'origine ET la cible.
  const bySource = new Map();
  for (const m of mrs) {
    if (!bySource.has(m.source_branch)) bySource.set(m.source_branch, []);
    bySource.get(m.source_branch).push(m);
  }

  /* Un dépôt LOCAL compte ses branches locales ET celles d'origin, réunies par nom ; un clone, ses branches distantes. */
  const G = await chargerGraphe(cwd, local ? ['refs/heads', 'refs/remotes/origin'] : ['refs/remotes']);
  const prefixe = local ? /^refs\/(heads|remotes\/origin)\// : /^refs\/remotes\/origin\//;
  const ligne = async (b) => {
    const row = {
      name: b.name, sha: b.sha, default: b.default, protected: b.protected,
      committed_date: b.committed_date, author: b.author,
      ahead: null, behind: null, merged_into: null, merged_mr: null, contained_in: [],
      origin: null, origin_confidence: 'unknown', origin_alternatives: null, open_mr: null,
      started_at: null, merged_at: null,
    };
    if (b.default) return row;

    // Une MR OUVERTE depuis cette branche : on la remonte pour que l'explorateur
    // n'offre pas d'en créer une seconde et propose plutôt le lien vers l'existante.
    const open = (bySource.get(b.name) || []).find((m) => m.state === 'opened' || m.state === 'reopened');
    if (open) row.open_mr = { iid: open.iid, url: open.web_url, target: open.target_branch };

    const ab = aheadBehindG(G, refDe(b.name), refDe(defaultBranch));
    row.ahead = ab.ahead; row.behind = ab.behind;

    // 1) La MR mergée : source certaine, on la privilégie toujours.
    /* La DERNIÈRE MR mergée : une branche qui vit (`develop`) se merge plusieurs fois. */
    const merged = (bySource.get(b.name) || []).filter((m) => m.state === 'merged')
      .sort((x, y) => (Date.parse(y.merged_at || 0) || 0) - (Date.parse(x.merged_at || 0) || 0))[0];
    if (merged) {
      row.merged_into = merged.target_branch;
      row.merged_mr = { iid: merged.iid, url: merged.web_url };
      row.origin = merged.target_branch;
      row.origin_confidence = 'certain';   // une MR part de sa cible, par construction
      row.merged_at = merged.merged_at || null;
    } else {
      // 2) Repli exact : dans quelles branches ref est-elle contenue ?
      //    ⚠ Techniquement, une branche est « contenue » dans toutes celles qui en
      //    dérivent : develop est contenue dans feat-B, qui en est issue. Vrai, mais
      //    trompeur — ce n'est pas ce que « mergée dans » veut dire pour un humain.
      //    On ne retient donc comme merge REEL que la branche par défaut ; les autres
      //    conteneurs sont exposés à part, sans le mot « mergée ».
      const into = mergedIntoG(G, refDe(b.name), names, { bare: b.name, prefixe });
      row.contained_in = into;
      if (into.includes(defaultBranch)) row.merged_into = defaultBranch;

      // 3) Origine inférée, avec son niveau de confiance.
      const org = inferOriginG(G, b.name, names, defaultBranch, refDe);
      row.origin = org.branch;
      row.origin_confidence = org.confidence;
      row.origin_alternatives = org.alternatives || null;

      // Une fois la branche mergée, merge-base ne peut plus retrouver son origine
      // (la cible contient désormais toute la branche, donc elle est écartée comme
      // « descendante »). Or une branche est presque toujours remergée là d'où elle
      // vient : on retombe sur la cible du merge, en restant sur « inferred ».
      if (row.merged_into && (org.confidence === 'ambiguous' || org.confidence === 'unknown')) {
        row.origin = row.merged_into;
        row.origin_confidence = 'inferred';
        row.origin_alternatives = null;
      }
    }
    /* Début : le premier commit de sa lignée propre ; l'ouverture de sa plus ancienne MR si elle
       est antérieure, ou s'il n'y a rien à dater. */
    const references = [...new Set([row.origin, defaultBranch].filter((r) => r && r !== b.name))].map(refDe);
    const premiereMr = (bySource.get(b.name) || []).map((m) => m.created_at).filter(Boolean).sort()[0] || null;
    row.started_at = plusTot(await branchStartDate(cwd, refDe(b.name), references, memo), premiereMr);
    return row;
  };
  return parLots(branches.slice(0, limit), 6, ligne);
}

module.exports = { fetchRepo, branchStartDate, analyzeBranches, chargerGraphe, parLots, branchesPortant };
