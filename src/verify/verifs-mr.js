'use strict';
/* LES VÉRIFICATIONS D'UNE MERGE REQUEST : la dernière terminée de CHAQUE vérificateur qui a tourné dessus, pas la
   dernière tous vérificateurs confondus. Avec une seule par MR, un vérificateur rouge et frais disparaissait dès qu'un
   autre passait après lui, et la MR se disait « prête ». Une seule lecture, pour l'en-tête de décision
   (`review/decision.js`) comme pour la pastille de la liste et du détail (`app/lib/verifications.js`).

   Pas de fenêtre des N dernières lignes : une MR dont la vérification a 300 lignes plus récentes ailleurs ne la perd
   plus. Deux temps : la liste des vérifications (colonnes courtes), puis le détail des seules retenues.

   UNE VÉRIFICATION DE LA BRANCHE COMPTE AUSSI, sans `mr_id` : celle dont une cible est la branche source de la MR, au
   commit courant de la MR. C'est le cas de la chaîne de validation d'une session, qui tourne d'ordinaire AVANT que la
   MR soit ouverte, et d'une vérification de branche lancée à la main. Elle a vu exactement le code de la MR ; quand la
   MR bouge, elle ne correspond plus et cesse de compter (elle ne devient pas « périmée » : elle n'a jamais nommé la MR). */
const db = require('../db');
const { estPerime } = require('./verify');

const lireJson = (j, defaut) => { try { return j ? JSON.parse(j) : defaut; } catch { return defaut; } };
// Un vérificateur supprimé garde son nom archivé : c'est lui qui l'identifie alors.
const cleVerificateur = (v) => (v.verifier_id ? `id:${v.verifier_id}` : `nom:${v.verifier_name || ''}`);
// Au-delà, un préfiltre par MR ferait une requête trop longue : on lit tout et on trie en JS.
const MAX_PREFILTRE = 50;

/* LES MR QUI DÉSIGNENT VRAIMENT UNE BRANCHE DU DÉPÔT : ouvertes, et pas venues d'un fork. Une MR de fork qui porte le
   même nom de branche parle d'un autre dépôt ; une MR fermée ou fusionnée garde le commit d'alors, alors que Mergerie
   réutilise une branche après une fusion (`session/apres-merge`). Ni l'une ni l'autre ne rattache ni ne périme une
   vérification de la branche. */
const MR_DE_BRANCHE = `SELECT id, repo_id, source_branch, current_sha FROM mr WHERE source_branch IS NOT NULL AND current_sha IS NOT NULL
  AND COALESCE(is_fork, 0) = 0 AND COALESCE(closed_seen, 0) = 0 AND merged_at IS NULL`;

/* Les commits courants de ces MR, par dépôt et branche source — de TOUTES : la péremption d'une vérification ne dépend
   pas de celles qu'on a demandées. */
function shasParBranche() {
  const out = new Map();
  for (const m of db.prepare(MR_DE_BRANCHE).all()) {
    const k = `${m.repo_id}\u0000${m.source_branch}`;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(m.current_sha);
  }
  return out;
}

/**
 * PÉRIMÉE : une cible qui nomme sa MR (`estPerime`) a vu un autre commit que la tête de cette MR, OU une cible de
 * branche (sans `mr_id`) a vu un autre commit que la tête d'une MR de cette branche. Comme pour un lot : une seule
 * branche qui a bougé périme le tout — une vérification de session sur A et B, rattachée à la MR de A, ne vaut plus
 * dès que celle de B a reçu un commit. Une cible prise tel quel ne compte pas (elle ne nomme aucun commit).
 * La même règle pour la décision et pour le rapport (`app/lib/verifications.detailVerification`).
 */
function perimee(cibles, shaParMr, index = null) {
  if (estPerime(cibles, shaParMr)) return true;
  const parBranche = index || shasParBranche();
  return (cibles || []).some((c) => {
    if (!c || Number(c.mr_id) || c.tel_quel || !c.branch || !c.head_sha) return false;
    // À jour dès qu'une MR de la branche est au commit vu ; périmée si la branche a des MR et qu'aucune n'y est plus.
    const shas = parBranche.get(`${Number(c.repo_id)}\u0000${c.branch}`) || [];
    return shas.length > 0 && !shas.includes(c.head_sha);
  });
}

/** Pour chaque MR, la dernière vérification terminée de chaque vérificateur : `Map<mrId, Map<clé, { id, cibles }>>`.
 *  @param {number[]|null} mrIds  `null` : toutes */
function dernieresParVerificateur(mrIds = null) {
  const voulues = Array.isArray(mrIds) ? new Set(mrIds.map(Number).filter(Boolean)) : null;
  const out = new Map();
  if (voulues && !voulues.size) return out;
  // Les MR qu'une vérification de branche peut désigner : dépôt + branche source → MR à ce commit.
  const parBranche = new Map();
  const mrs = db.prepare(MR_DE_BRANCHE).all().filter((m) => !voulues || voulues.has(m.id));
  for (const m of mrs) {
    const k = `${m.repo_id}\u0000${m.source_branch}`;
    if (!parBranche.has(k)) parBranche.set(k, []);
    parBranche.get(k).push(m);
  }
  const mrsDe = (c) => {
    const n = Number(c && c.mr_id);
    if (n) return voulues && !voulues.has(n) ? [] : [n];
    if (!c || !c.branch || !c.head_sha || c.tel_quel) return [];
    return (parBranche.get(`${Number(c.repo_id)}\u0000${c.branch}`) || []).filter((m) => m.current_sha === c.head_sha).map((m) => m.id);
  };
  let sql = "SELECT id, verifier_id, verifier_name, targets_json FROM verification WHERE status IN ('done','error')";
  const params = [];
  /* Le préfiltre texte n'écarte que des lignes qui ne peuvent pas porter la MR (ni par son id, ni par son commit) ; la
     comparaison exacte reste en JS (`"mr_id":5` trouve aussi `"mr_id":50`). */
  if (voulues && voulues.size <= MAX_PREFILTRE) {
    const bouts = [];
    for (const n of voulues) { bouts.push('instr(targets_json, ?) > 0', 'instr(targets_json, ?) > 0'); params.push(`"mr_id":${n}`, `"mr_id":"${n}"`); }
    for (const m of mrs) { bouts.push('instr(targets_json, ?) > 0'); params.push(m.current_sha); }
    sql += ` AND (${bouts.join(' OR ')})`;
  }
  sql += ' ORDER BY id DESC';
  for (const v of db.prepare(sql).iterate(...params)) {
    const cibles = lireJson(v.targets_json, []);
    if (!Array.isArray(cibles)) continue;
    const cle = cleVerificateur(v);
    for (const c of cibles) {
      for (const mr of mrsDe(c)) {
        if (!out.has(mr)) out.set(mr, new Map());
        const par = out.get(mr);
        if (!par.has(cle)) par.set(cle, { id: v.id, cibles });
      }
    }
  }
  return out;
}

/** Le détail de quelques vérifications, par lots (la limite de paramètres de SQLite). */
function lignesParId(ids, colonnes) {
  const out = new Map();
  const liste = [...new Set(ids)];
  for (let i = 0; i < liste.length; i += 500) {
    const lot = liste.slice(i, i + 500);
    for (const r of db.prepare(`SELECT ${colonnes} FROM verification WHERE id IN (${lot.map(() => '?').join(',')})`).all(...lot)) out.set(r.id, r);
  }
  return out;
}

/**
 * Les vérifications de chaque MR, une par vérificateur, de la plus récente à la plus ancienne, avec leur péremption
 * (la règle de l'écran, `estPerime`).
 * @param {number[]|null} mrIds  `null` : toutes
 * @param {Record<number, string|null>} shaParMr  le SHA courant de chaque MR
 * @returns {Map<number, Array<{ id: number, verdict: string, stale: boolean, verifier_id: number|null, verifier_name: string, failed_count: number, head_pass: boolean }>>}
 */
function verificationsParMr(mrIds, shaParMr) {
  const par = dernieresParVerificateur(mrIds);
  const ids = [...par.values()].flatMap((m) => [...m.values()].map((x) => x.id));
  const lignes = lignesParId(ids, 'id, status, verdict, imputable_json, head_run_json, verifier_id, verifier_name');
  const noms = new Map(db.prepare('SELECT id, name FROM verifier').all().map((r) => [r.id, r.name]));
  const index = shasParBranche();
  const out = new Map();
  for (const [mr, m] of par) {
    const liste = [];
    for (const { id, cibles } of m.values()) {
      const v = lignes.get(id);
      if (!v) continue;
      liste.push({
        id: v.id, verdict: v.status === 'error' ? 'verify_error' : v.verdict, stale: perimee(cibles, shaParMr, index),
        verifier_id: v.verifier_id || null,
        // Le nom courant s'il existe encore (il a pu être renommé), sinon l'archive.
        verifier_name: (v.verifier_id && noms.get(v.verifier_id)) || v.verifier_name || '',
        failed_count: (lireJson(v.imputable_json, []) || []).length,
        // `broken_base` couvre deux cas : la branche passe malgré une base rouge, ou les deux sont rouges sans rien d'imputable.
        head_pass: (lireJson(v.head_run_json, null) || {}).status === 'pass',
      });
    }
    if (liste.length) out.set(mr, liste.sort((a, b) => b.id - a.id));
  }
  return out;
}

/* La plus grave d'abord, parmi les fraîches : un rouge, puis base et branche rouges, puis ce qui n'a pas conclu, puis
   base rouge et branche verte, puis le vert. */
function rang(v) {
  if (v.verdict === 'verified_fail') return 0;
  if (v.verdict === 'broken_base') return v.head_pass ? 3 : 1;
  if (v.verdict === 'verified_pass') return 4;
  return 2;
}

/** Celle que montre une pastille : la plus grave des fraîches ; sans fraîche, la plus récente des périmées. */
function plusGrave(liste) {
  if (!liste || !liste.length) return null;
  const fraiches = liste.filter((v) => !v.stale);
  if (!fraiches.length) return liste.reduce((a, b) => (b.id > a.id ? b : a));
  return fraiches.reduce((a, b) => (rang(b) < rang(a) || (rang(b) === rang(a) && b.id > a.id) ? b : a));
}

module.exports = { verificationsParMr, plusGrave, lignesParId, perimee };
