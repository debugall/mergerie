'use strict';
/* CE QUE LES VÉRIFICATIONS DISENT DES TÊTES D'UNE SESSION, pour le contrôle mécanique des critères : les noms des tests
 * vus verts et rouges par la dernière vérification fraîche de chaque projet, et le dernier verdict de chaque
 * vérificateur. Et le BILAN d'une liste validée, recalculé à chaque lecture contre ces faits : un test vu vert par une
 * vérification arrivée après la lecture finale rend le critère « prouvé » sans relancer le lecteur.
 *
 * UNE définition, lue par la session, l'en-tête de décision de la MR (par `originTask`, la même jointure) et le
 * brief. */

const db = require('../db');
const criteres = require('./criteres');
const pur = require('./criteres-pur');
const verify = require('../verify/verify');

const parse = (j, d) => { try { return j ? JSON.parse(j) : d; } catch { return d; } };
const MAX_LIGNES = 200;

/* Les vérifications qui ont vu ce commit de ce dépôt (une cible au même `head_sha`, hors cible prise tel quel), de la
   plus récente à la plus ancienne. Le préfiltre `instr` évite de lire toute la table. */
function verificationsAuCommit(repoId, sha) {
  if (!sha) return [];
  // Sans `head_passed_json` (jusqu'à des milliers de noms) : il se lit ensuite pour les seules vérifications retenues.
  return db.prepare(`SELECT id, verifier_id, verdict, status, targets_json, head_run_json FROM verification
    WHERE status IN ('done','error') AND instr(targets_json, ?) > 0 ORDER BY id DESC LIMIT ${MAX_LIGNES}`).all(sha)
    .filter((v) => parse(v.targets_json, []).some((c) => c && !c.tel_quel && Number(c.repo_id) === Number(repoId) && c.head_sha === sha));
}
/* Les vérifications de la branche à un AUTRE commit : ce qui distingue « périmée » de « jamais vérifiée ». */
function verificationsDeBranche(repoId, branche, sha) {
  if (!branche) return [];
  return db.prepare(`SELECT id, verifier_id, verdict, status, targets_json FROM verification
    WHERE status IN ('done','error') AND instr(targets_json, ?) > 0 ORDER BY id DESC LIMIT ${MAX_LIGNES}`).all(`"branch":${JSON.stringify(branche)}`)
    .filter((v) => parse(v.targets_json, []).some((c) => c && !c.tel_quel && Number(c.repo_id) === Number(repoId) && c.branch === branche && c.head_sha && c.head_sha !== sha));
}

const verdictDe = (v) => (v.status === 'error' ? 'verify_error' : v.verdict);

/**
 * Les faits d'un ensemble de têtes `[{ repo_id, branch, sha }]` :
 *  - `parDepot` : `Map<repo_id, { tests, verificateurs }>` ;
 *  - `tous` : la réunion, pour un critère qui ne nomme pas de dépôt.
 * `tests.statut` : `fresh` (une vérification de ce commit nomme ses tests), `unnamed` (elle ne les nomme pas),
 * `stale` (seule une vérification d'un autre commit de la branche existe), `none`.
 */
function faitsPourTetes(tetes) {
  const parDepot = new Map();
  for (const h of tetes || []) {
    const auCommit = verificationsAuCommit(h.repo_id, h.sha);
    let tests = { statut: 'none', passed: [], failed: [] };
    /* LA DERNIÈRE VÉRIFICATION DE CHAQUE VÉRIFICATEUR, pas la dernière tout court : un lint passé après les tests, au
       même commit, ne nomme aucun test et ne doit pas effacer ceux du vérificateur de tests. Les noms se réunissent ;
       un test rouge chez l'un l'emporte sur le même test vert chez l'autre. */
    const derniere = new Map();
    for (const v of auCommit) { const k = v.verifier_id || `v${v.id}`; if (!derniere.has(k)) derniere.set(k, v); }
    const verts = new Set(); const rouges = new Set(); const ids = [];
    const nomsVerts = db.prepare('SELECT head_passed_json FROM verification WHERE id = ?');
    for (const v of derniere.values()) {
      if (v.status !== 'done') continue;
      for (const f of ((parse(v.head_run_json, {}) || {}).failed || [])) if (f && f.test) rouges.add(f.test);
      const n = verify.vertsDe({ ...v, head_passed_json: (nomsVerts.get(v.id) || {}).head_passed_json });
      if (!n) continue;
      ids.push(v.id);
      for (const x of n.passed) verts.add(x);
    }
    if (ids.length) {
      tests = { statut: 'fresh', passed: [...verts].filter((x) => !rouges.has(x)), failed: [...rouges], verification_ids: ids };
    } else if (auCommit.length) tests = { statut: 'unnamed', passed: [], failed: [...rouges] };
    // Une seule recherche par tête : elle sert au « périmé » des tests et aux vérificateurs.
    const deBranche = verificationsDeBranche(h.repo_id, h.branch, h.sha);
    if (!ids.length && !auCommit.length && deBranche.length) tests = { statut: 'stale', passed: [], failed: [] };
    const verificateurs = new Map();
    for (const v of auCommit) if (v.verifier_id && !verificateurs.has(v.verifier_id)) verificateurs.set(v.verifier_id, { verdict: verdictDe(v), stale: false, verification_id: v.id });
    for (const v of deBranche) {
      if (v.verifier_id && !verificateurs.has(v.verifier_id)) verificateurs.set(v.verifier_id, { verdict: verdictDe(v), stale: true, verification_id: v.id });
    }
    parDepot.set(Number(h.repo_id), { tests: tests.statut === 'unnamed' ? { ...tests, statut: 'none', unnamed: true } : tests, verificateurs });
  }
  // La réunion : frais dès qu'un projet l'est ; un vérificateur frais sur un projet l'emporte.
  const l = [...parDepot.values()];
  const fr = l.filter((x) => x.tests.statut === 'fresh');
  const tous = {
    tests: fr.length ? { statut: 'fresh', passed: fr.flatMap((x) => x.tests.passed), failed: fr.flatMap((x) => x.tests.failed) }
      : l.some((x) => x.tests.statut === 'stale') ? { statut: 'stale', passed: [], failed: [] } : { statut: 'none', passed: [], failed: [] },
    verificateurs: new Map(),
  };
  for (const x of l) {
    for (const [id, v] of x.verificateurs) {
      const avant = tous.verificateurs.get(id);
      if (!avant || (avant.stale && !v.stale)) tous.verificateurs.set(id, v);
    }
  }
  return { parDepot, tous };
}
const faitsDuCritere = (faits, c) => (c.repo_id && faits.parDepot.has(Number(c.repo_id)) ? faits.parDepot.get(Number(c.repo_id)) : faits.tous);

/* ------------------------------------------------------------------ la dernière lecture et ses verdicts */

function derniereLecture(setId) {
  const c = db.prepare('SELECT * FROM criteria_check WHERE set_id = ? ORDER BY id DESC LIMIT 1').get(setId);
  return c ? { ...c, heads: parse(c.heads_json, []) } : null;
}
function verdictsDe(checkId) {
  return new Map(db.prepare('SELECT * FROM criterion_verdict WHERE check_id = ?').all(checkId).map((v) => [v.cid, v]));
}
/* LA CASSURE JOUÉE POUR UN CRITÈRE (second lot), lue dans les épreuves ciblées de cette lecture : celle dont les lignes
   imposées nomment le critère, puis la cassure posée sur sa ligne d'appui (hors cassure refusée au contrôle). Une ligne
   écartée par un humain le dit ; un critère au-delà du plafond, ou dont la ligne n'était pas candidate, n'a rien. */
function cassureDe(check, cid) {
  for (const id of parse(check.probe_ids_json, [])) {
    const p = db.prepare('SELECT id, targets_json FROM verifier_probe WHERE id = ?').get(id);
    const cible = p ? parse(p.targets_json, []).find((c) => c.cid === cid) : null;
    if (!cible) continue;
    if (cible.ecartee) return { ecartee: true, cassure: null };
    const it = db.prepare("SELECT outcome, failed_tests_json FROM verifier_probe_item WHERE probe_id = ? AND file = ? AND line = ? AND outcome <> 'refused' ORDER BY id LIMIT 1")
      .get(p.id, cible.file, Number(cible.line));
    return { ecartee: false, cassure: it ? { outcome: it.outcome, failed: parse(it.failed_tests_json, []) } : null };
  }
  return { ecartee: false, cassure: null };
}

/**
 * Les verdicts RETENUS d'une lecture : en mode `lecture`, ou quand le lecteur n'a pas dit « tenu », celui de l'instant
 * du verdict (la citation a été contrôlée sur la tête lue, elle ne bouge plus) ; en modes `test` et `verificateur`,
 * recalculé contre les vérifications des têtes lues ; puis le pont avec l'épreuve, s'il a joué.
 * @returns {Map<string, any>}
 */
function retenusDe(check, liste, faits = null) {
  const lus = verdictsDe(check.id);
  const f = faits || faitsPourTetes(check.heads);
  const out = new Map();
  for (const c of liste) {
    const v = lus.get(c.cid);
    let r;
    if (!v) r = { retenu: 'unverifiable', force: null, motif: 'no-line' };
    else if (c.proof_mode === 'lecture' || v.reader_verdict !== 'held') r = { retenu: v.retained_verdict || 'unverifiable', force: v.strength || null, motif: v.downgrade_reason || null };
    else r = pur.controler(c, { verdict: v.reader_verdict, preuve: v.proof, raison: v.reason }, faitsDuCritere(f, c));
    // Sans épreuve lancée sur cette lecture, aucune mention : « non éprouvé » ne se dit qu'après un essai.
    const essaye = parse(check.probe_ids_json, []).length > 0;
    const k = essaye ? cassureDe(check, c.cid) : { ecartee: false, cassure: null };
    const pont = v && essaye ? pur.ponter(r, c, v.proof, k.cassure, { appui: !!v.anchor_file, ecartee: k.ecartee }) : { ...r, epreuve: null };
    out.set(c.cid, {
      // `avant` : le verdict du contrôle, avant le pont — ce que l'épreuve suivante éprouve.
      ...pont, ecartee: k.ecartee, avant: r,
      lu: v ? { verdict: v.reader_verdict, preuve: v.proof, raison: v.reason, appui: v.anchor_file ? { file: v.anchor_file, line: v.anchor_line } : null } : null,
    });
  }
  return out;
}

/* LES VERDICTS RETENUS, EN CACHE. Les recalculer coûte deux parcours `instr` de `verification` par tête, et la liste des
   sessions, l'en-tête de chaque MR et la fenêtre (toutes les 2 s) les redemandent sans que rien n'ait bougé. Ils ne
   dépendent que de la lecture (ses têtes sont figées), de sa liste, de ses épreuves et des vérifications. L'empreinte :
   - la lecture ET ce qui la distingue d'une autre au même identifiant (SQLite réutilise le dernier rowid supprimé) —
     sa liste, son porteur, ses dates, ses têtes — et chaque critère (ligne, mode, vérificateur, dépôt) ;
   - `criteria_watermark.rev`, qu'avance toute écriture sur les vérifications et les épreuves, par déclencheurs
     (`52-criteres.js`) : création, fin, import, purge.
   Le calcul exact reste le seul juge — jamais un résumé figé à l'instant du verdict, qui ignorerait une épreuve ou un
   test vu vert après coup. */
const CACHE_MAX = 500;
const cacheRetenus = new Map();
function empreinteRetenus(check, liste) {
  const rev = (db.prepare('SELECT rev FROM criteria_watermark WHERE id = 1').get() || {}).rev;
  if (rev == null) return null;   // filigrane absent : pas de cache
  return JSON.stringify([
    check.id, check.set_id, check.task_id, check.mr_id, check.created_at, check.finished_at, check.status, check.heads_json, check.probe_ids_json,
    liste.map((c) => [c.id, c.cid, c.proof_mode, c.verifier_id || null, c.repo_id || null]),
    rev,
  ]);
}
function retenusEnCache(check, liste) {
  const cle = empreinteRetenus(check, liste);
  if (!cle) return retenusDe(check, liste);
  const vu = cacheRetenus.get(cle);
  if (vu) return vu;
  const r = retenusDe(check, liste);
  if (cacheRetenus.size >= CACHE_MAX) cacheRetenus.clear();
  cacheRetenus.set(cle, r);
  return r;
}

const statutLecture = (c) => (c.status === 'done' ? 'done' : (c.status === 'queued' || c.status === 'running') ? 'running' : 'error');

/**
 * Le bilan de la liste validée d'une session, sur ses têtes courantes. `depot` : ne garder que les critères de ce dépôt
 * et ceux qui n'en nomment aucun (l'en-tête d'une MR d'une session à plusieurs dépôts).
 * @returns {null | { set:any, criteres:any[], lecture:any, tetes:any[], bilan:any, retenus:Map<string,any>|null, decisions:any[] }}
 */
function bilanSession(x, { depot = null } = {}) {
  const p = criteres.P(x);
  if (!criteres.actif(p)) return null;
  const s = criteres.validee(p);
  if (!s) return null;
  const liste = criteres.criteresDe(s.id).filter((c) => !depot || !c.repo_id || Number(c.repo_id) === Number(depot));
  const tetes = criteres.tetesCourtes(criteres.tetesCourantes(p));
  const check = derniereLecture(s.id);
  const lecture = check ? { id: check.id, statut: statutLecture(check), stale: !pur.memesTetes(check.heads, tetes), heads: check.heads,
    error: check.error, error_kind: check.error_kind || null, finished_at: check.finished_at, agent: check.agent, tokens_est: check.tokens_est, probe_ids: parse(check.probe_ids_json, []),
    consigne: check.instruction || null } : null;
  const retenus = check && check.status === 'done' ? retenusEnCache(check, liste) : null;
  const decisions = criteres.decisionsDe(s.id);
  return { set: s, criteres: liste, lecture, tetes, retenus, decisions, bilan: pur.bilan({ criteres: liste, retenus, decisions, tetes, lecture }) };
}

const { SQL_ORIGINE } = criteres;

/**
 * Pour l'en-tête de décision : `Map<mrId, { liste, item }>` des MR qui ont des critères validés — ceux de leur session
 * d'origine (si elle vise des critères), sinon les leurs (lot 3). L'item nomme le porteur (`porteur`, et `task_id`
 * pour une session).
 * @param {{ id:number, repo_id:number, source_branch:string }[]} mrs
 */
function resumeParMr(mrs) {
  const out = new Map();
  if (!(mrs || []).length) return out;
  // Un seul coup d'œil pour toutes : la plupart des MR ne viennent d'aucune session à critères.
  if (!db.prepare("SELECT 1 FROM criteria_set WHERE status = 'validated' LIMIT 1").get()) return out;
  /* Puis seulement les MR qui PEUVENT avoir une liste validée : la leur, ou celle d'une session de leur dépôt et de leur
     branche. Deux requêtes pour toutes, au lieu de chercher l'origine et la liste de chaque MR ouverte. */
  const avecListe = new Set(db.prepare("SELECT DISTINCT mr_id FROM criteria_set WHERE status = 'validated' AND mr_id IS NOT NULL").all().map((r) => Number(r.mr_id)));
  const sessions = new Set(db.prepare(`SELECT DISTINCT tt.repo_id, tt.branch FROM criteria_set s JOIN task_target tt ON tt.task_id = s.task_id
    WHERE s.status = 'validated' AND s.task_id IS NOT NULL`).all().map((r) => `${r.repo_id}\0${r.branch}`));
  const origine = db.prepare(SQL_ORIGINE);
  for (const m of mrs) {
    /* UNE MR D'UN FORK n'est pas celle de la session, même si sa branche porte le même nom : le verdict d'une autre
       tête ne s'y affiche pas (la règle de `verifs-mr` et de `tetesCourantes`). */
    if (!m) continue;
    if (!avecListe.has(Number(m.id)) && !(Number(m.is_fork || 0) === 0 && sessions.has(`${m.repo_id}\0${m.source_branch}`))) continue;
    const task = m.source_branch && Number(m.is_fork || 0) === 0 ? origine.get(m.repo_id, m.source_branch) : null;
    const p = task && criteres.actif(task) ? criteres.porteurTache(task) : criteres.porteurMr(m.id);
    if (!p) continue;
    const b = bilanSession(p, { depot: m.repo_id });
    let d = b ? pur.pourDecision(b.bilan) : null;
    // La tête lue pour ce dépôt n'est pas celle de cette MR : le verdict ne la concerne pas encore — périmé.
    const tete = b && (b.tetes || []).find((h) => Number(h.repo_id) === Number(m.repo_id));
    if (d && d.liste !== 'unknowns' && m.current_sha && tete && tete.sha && tete.sha !== m.current_sha) {
      d = { liste: 'unknowns', item: { code: 'criteria-stale', total: b.bilan.total } };
    }
    if (d) out.set(m.id, { ...d, item: { ...d.item, porteur: p.kind, ...(p.kind === 'task' ? { task_id: p.id } : {}) } });
  }
  return out;
}

/** Ce que la carte d'une session montre : rien sans l'option ; « à valider » (un brouillon plus récent que la version
    en vigueur, ou aucune version validée) ; sinon la version validée et le bilan de sa lecture. */
function resumeCarte(task) {
  if (!criteres.actif(task)) return null;
  const s = criteres.validee(task.id);
  const b = criteres.brouillon(task.id);
  if (b && (!s || b.version > s.version) && (!s || task.status === 'criteria')) {
    const questions = (() => { try { return (JSON.parse(b.questions_json || '[]') || []).length; } catch { return 0; } })();
    const n = db.prepare('SELECT COUNT(*) n FROM criterion WHERE set_id = ?').get(b.id).n;
    return { etat: 'a_valider', n, questions: n ? 0 : questions };
  }
  if (!s) return { etat: 'a_relever' };
  const bs = bilanSession(task);
  const x = bs && bs.bilan;
  return {
    etat: 'validee', n: bs ? bs.criteres.length : 0, brouillon: !!b,
    bilan: x ? { lecture: x.lecture, total: x.total, tenus: x.tenus, prouves: x.prouves, ouverts: x.ouverts } : null,
  };
}

module.exports = { faitsPourTetes, faitsDuCritere, derniereLecture, verdictsDe, retenusDe, bilanSession, resumeParMr, resumeCarte, SQL_ORIGINE };
