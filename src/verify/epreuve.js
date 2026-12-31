'use strict';
/* L'ÉPREUVE DU VÉRIFICATEUR — données et déroulé.
 *
 * Sur une merge request dont un vérificateur est vert, Mergerie casse exprès quelques lignes changées, dans une copie
 * jetable (ou, pour un vérificateur « in place », dans le dossier de travail, avec une note de remise), relance les
 * commandes du vérificateur et regarde si un test nommé devient rouge. « 3 cassures détectées sur 4 » veut dire « va
 * regarder la quatrième ». LE RÉSULTAT EST UNE INFORMATION : il ne bloque rien et ne change ni le verdict ni la note.
 *
 * Ce qui décide (lignes candidates, lecture de la réponse, contrôle mécanique, classement, chiffre) est pur, dans
 * `epreuve-pur.js`. Ici : la base, git, l'agent, les commandes, et la promesse de tout remettre comme on l'a trouvé —
 * le clone en mode worktree, le dossier de l'utilisateur en mode « in place ». Rien n'est commité, poussé ni publié. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const git = require('../git/git');
const diffnum = require('../git/diffnum');
const integrite = require('../git/integrite');
const testsTouches = require('../review/tests-touches');
const worktreeRevue = require('../review/worktree-revue');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const approbation = require('../data/approbation');
const politique = require('../core/politique');
const proc = require('../core/proc');
const identite = require('../core/identite');
const { DATA_DIR, ensureDir } = require('../core/paths');
const { ecrireSousRacine, dossierSousRacine } = require('../core/ecriture-sure');
const { nonceRun } = require('../core/nonfiable');
const { t } = require('../core/i18n');
const demoVerify = require('../demo/verify');
const verify = require('./verify');
const verifyrun = require('./verifyrun');
const politiqueVerif = require('./politique-verif');
const isolation = require('./isolation');
const limites = require('./limites');
const pur = require('./epreuve-pur');
const { promptEpreuve } = require('./epreuve-prompt');
const { preparerEnvironnement } = require('./environnement-run');
const { resumeParMr } = require('./epreuve-resume');

const REMISES_DIR = path.join(DATA_DIR, 'epreuves');
const MAX_RAISON = 4000;
const NOMMES = ['tap', 'junit', 'mixte'];
const WORK_REL = 'ai-dev-tools-internal';
const nowIso = () => new Date().toISOString();
const lireJson = (j, d) => { try { return j ? JSON.parse(j) : d; } catch { return d; } };
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const agentNom = () => { try { return path.basename(String(copilot.binActuel() || '')).slice(0, 200) || null; } catch { return null; } };
const erreurCode = (code, status = 409, detail = '') => Object.assign(new Error(detail || t(`err.probe.${code}`)), { code, status });

/* Après un « Stop », `git.run` et `lancerCommandes` refusent tout dans le contexte du job : le ménage (démontage,
   remise, retrait du worktree, comparaison du clone) se joue donc dans un contexte neuf, jamais annulé. */
const horsAnnulation = (fn) => proc.run(fn).done;
const gitTexte = async (cwd, args) => String(((await git.run('git', args, { cwd })) || {}).stdout || '').trim();
const suivisModifies = (porcelain) => String(porcelain || '').split('\n').filter((l) => l.trim() && !l.startsWith('??')).sort().join('\n');

/* ------------------------------------------------------------------ réglages et faits */

const activee = (cfg) => String(cfg.probe_enabled) === '1' && politique.parametre('verificateurs', 'epreuve') !== false;
const enPlacePermise = (cfg) => String(cfg.probe_in_place_enabled) === '1' && politique.parametre('verificateurs', 'epreuve_en_place') !== false;
const plafondCassures = (cfg) => Math.min(10, Math.max(1, parseInt(cfg.probe_max, 10) || 4));
const mrClose = (mr) => mr.status === 'done' || !!mr.closed_seen || !!mr.merged_at;

/* La dernière vérification FINIE de CE vérificateur qui porte cette MR — pas la dernière de la MR tous vérificateurs
   confondus, qui pourrait être celle d'un autre (`verifs-mr` en garde une par vérificateur, pour la décision). Lue à chaque ouverture de MR : les
   seules colonnes utiles (pas le journal), l'index `(verifier_id, id)`, un préfiltre texte sur la cible — la
   comparaison exacte reste en JS — et un parcours sans borne arrêté à la première qui porte la MR. */
function derniereVerification(verifierId, mrId) {
  const n = Number(mrId);
  const lignes = db.prepare(`SELECT id, status, verdict, targets_json, head_run_json FROM verification
    WHERE verifier_id = ? AND status IN ('done','error') AND (instr(targets_json, ?) > 0 OR instr(targets_json, ?) > 0)
    ORDER BY id DESC`).iterate(verifierId, `"mr_id":${n}`, `"mr_id":"${n}"`);
  for (const v of lignes) {
    const cibles = lireJson(v.targets_json, []);
    if (cibles.some((c) => Number(c.mr_id) === n)) { if (lignes.return) lignes.return(); return { v, cibles }; }
  }
  return null;
}

/* L'ordre des refus d'UN vérificateur : le plus avancé l'emporte quand aucun ne convient — dire « pas verte » alors
   qu'un autre ne bute que sur son approbation enverrait chercher au mauvais endroit. */
const ORDRE = ['pas-verte', 'multi-depots', 'tests-anonymes', 'en-place-desactive', 'non-approuve', 'en-cours'];

/**
 * Peut-on éprouver un vérificateur sur cette MR ? Une seule fonction : la route de détail (le bouton), `creer` et le
 * démarrage du job la relisent. `avecArbre` : en « in place », contrôler aussi que le dossier est propre (à la
 * création et au démarrage seulement, pas à l'affichage du bouton).
 * @returns {Promise<{ ok: boolean, raison: string|null, detail?: string, verifiers: any[], tous: any[] }>}
 */
async function eligibilite(mrId, { avecArbre = false, cfg = null, sauf = null } = {}) {
  const c = cfg || require('../data/config').getConfig();
  const non = (raison, extra = {}) => ({ ok: false, raison, verifiers: [], tous: [], ...extra });
  if (!activee(c)) return non('desactivee');
  const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(Number(mrId));
  if (!mr) return non('mr-introuvable');
  if (mrClose(mr)) return non('mr-close');
  const lignes = db.prepare(`SELECT vr.mode, vr.workdir, vr.checkout_allowed, v.* FROM verifier_repo vr JOIN verifier v ON v.id = vr.verifier_id
    WHERE vr.repo_id = ? ORDER BY v.name`).all(mr.repo_id);
  if (!lignes.length) return non('aucun-verificateur');
  const max = plafondCassures(c);
  const tous = [];
  for (const l of lignes) {
    const res = { id: l.id, name: l.name, mode: l.mode === 'in_place' ? 'in_place' : 'worktree', workdir: l.mode === 'in_place' ? l.workdir || '' : null,
      verification_id: null, duree_ms: 0, estimation_ms: 0, plafond_ms: 0, raison: null, detail: '' };
    tous.push(res);
    const d = derniereVerification(l.id, mr.id);
    const cible = d && d.cibles.find((x) => Number(x.mr_id) === mr.id);
    const head = d ? lireJson(d.v.head_run_json, null) : null;
    const perimee = !d || verify.estPerime(d.cibles, { [mr.id]: mr.current_sha }) || (mr.current_sha && cible && cible.head_sha && cible.head_sha !== mr.current_sha);
    if (!d || d.v.status !== 'done' || d.v.verdict !== 'verified_pass' || perimee || !cible || !cible.head_sha) { res.raison = 'pas-verte'; continue; }
    res.verification_id = d.v.id;
    res.head_sha = cible.head_sha;
    res.duree_ms = Number(head && head.duration_ms) || 0;
    Object.assign(res, pur.estimer(res.duree_ms, max));
    if (d.cibles.length > 1) { res.raison = 'multi-depots'; continue; }
    if (!head || !NOMMES.includes(head.detail_source)) { res.raison = 'tests-anonymes'; continue; }
    // En démo, seuls les vérificateurs en mode worktree : il n'y a pas de dossier de travail à éprouver.
    if (res.mode === 'in_place' && (!enPlacePermise(c) || demoVerify.isDemo())) { res.raison = 'en-place-desactive'; continue; }
    // En démo, rien n'est exécuté (cassures simulées) : l'approbation, qui garde l'exécution, n'a rien à garder.
    if (!demoVerify.isDemo() && !approbation.verificateurApprouve(l.id)) { res.raison = 'non-approuve'; continue; }
    // `sauf` : l'épreuve qui démarre, en file elle-même — sans quoi elle se verrait « en cours » et sauterait le contrôle du dossier.
    if (db.prepare("SELECT 1 FROM verifier_probe WHERE mr_id = ? AND verifier_id = ? AND status IN ('queued','running') AND id IS NOT ?")
      .get(mr.id, l.id, sauf)) { res.raison = 'en-cours'; continue; }
    if (avecArbre && res.mode === 'in_place' && !demoVerify.isDemo()) {
      const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(mr.repo_id);
      const etat = await verifyrun.inspecterWorkdir(repo, res.workdir);
      if (!etat.ok) { res.raison = 'dossier-invalide'; res.detail = etat.raison; continue; }
      if (etat.dirty) { res.raison = 'arbre-pas-propre'; res.detail = t('err.verify.dirty', { workdir: res.workdir }); continue; }
    }
  }
  const bons = tous.filter((x) => !x.raison);
  if (bons.length) return { ok: true, raison: null, verifiers: bons, tous };
  const meilleur = tous.slice().sort((a, b) => ORDRE.indexOf(b.raison) - ORDRE.indexOf(a.raison))[0];
  return { ok: false, raison: meilleur.raison, detail: meilleur.detail || '', verifiers: [], tous };
}

/* ------------------------------------------------------------------ le diff, les lignes */

function classeur(cfg, repoId) {
  const motifs = testsTouches.motifsPour(cfg, repoId);
  return (fichier) => {
    const c = testsTouches.classer([fichier], motifs);
    return c.tests ? 'test' : c.code ? 'code' : 'neutre';
  };
}

/* Le diff de la MR AU SHA DE L'ÉPREUVE (trois points, comme `targetedDiff`, le SHA à la place de la branche) et le
   contenu des fichiers à ce SHA, lu dans le clone — jamais dans un dossier de l'utilisateur. */
async function lireLeDiff(clone, mr, sha, noter) {
  try { await git.run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: clone }); }
  catch { throw erreurCode('sha-absent', 409); }
  try { await git.run('git', ['rev-parse', '--verify', '--quiet', `origin/${mr.target_branch}^{commit}`], { cwd: clone }); }
  catch { throw erreurCode('branches-inconnues', 409, t('err.mr.branches-inconnues')); }
  const diff = await git.diffTroisPoints(clone, `origin/${mr.target_branch}`, sha, noter);
  const ancrables = diffnum.lignesAncrables(diff);
  const textes = new Map();
  for (const fichier of ancrables.keys()) {
    try { textes.set(fichier, await git.showFile(clone, sha, fichier)); } catch { textes.set(fichier, null); }
  }
  const contenu = (fichier, n) => pur.lireLigne(textes.get(fichier), n);
  return { diff, ancrables, contenu };
}

/* Les lignes du diff que l'équipe a déjà écartées, avec leur texte : l'agent les voit pour ne pas les reproposer. La
   mémoire ne garde qu'une empreinte ; le texte se retrouve en relisant les lignes du diff. */
function lignesEcarteesDuDiff(lu, cles) {
  const out = [];
  if (!cles.size) return out;
  for (const [file, lignes] of lu.ancrables) {
    for (const n of lignes.keys()) {
      const texte = lu.contenu(file, n);
      if (texte != null && texte.trim() && cles.has(pur.cleLigne(file, texte))) out.push({ file, texte });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ création */

/**
 * La ligne créée (`queued`) ; lève 409 avec le code de raison si l'épreuve n'est pas possible.
 * Le 4ᵉ argument, UNE ÉPREUVE CIBLÉE (le pont avec les critères d'une session) : ses lignes imposées, chacune avec son
 * test attendu (`cibles`), et la lecture des critères qu'elle éprouve (`criteriaCheckId`).
 * @param {any} mrId
 * @param {any} verifierId
 * @param {any} [cfg]
 * @param {{ cibles?: {file:string, line:number, test:string, cid:string}[]|null, criteriaCheckId?: number|null }} [opts]
 * @returns {Promise<any>}
 */
async function creer(mrId, verifierId, cfg = null, { cibles = null, criteriaCheckId = null } = {}) {
  const c = cfg || require('../data/config').getConfig();
  const el = await eligibilite(mrId, { avecArbre: true, cfg: c });
  const vise = verifierId ? el.tous.find((x) => x.id === Number(verifierId)) : (el.verifiers.length === 1 ? el.verifiers[0] : null);
  if (!el.ok && !vise) throw erreurCode(el.raison, el.raison === 'mr-introuvable' ? 404 : 409, el.detail || '');
  if (!vise) throw erreurCode('verificateur-requis', 400);
  if (vise.raison) throw erreurCode(vise.raison, 409, vise.detail || '');
  const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(Number(mrId));
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(mr.repo_id);
  /* « Aucune ligne » demande le diff : lu sur le clone tel qu'il est (sans rapatrier — une requête HTTP ne fetch pas),
     s'il a le commit. Sinon, le job le dira après son propre rapatriement. */
  if (!demoVerify.isDemo()) {
    const clone = git.cloneDirFor(c, repo);
    if (fs.existsSync(path.join(clone, '.git'))) {
      let lu = null;
      try { lu = await lireLeDiff(clone, mr, vise.head_sha, () => {}); } catch { lu = null; }
      if (lu) {
        const cand = pur.lignesCandidates(lu.ancrables, { classe: classeur(c, repo.id), contenu: lu.contenu, ecartees: clesEcartees(repo.id) });
        if (!cand.size) throw erreurCode('aucune-ligne', 409);
      }
    }
  }
  const info = db.prepare(`INSERT INTO verifier_probe (mr_id, repo_id, verifier_id, verifier_name, verification_id, head_sha, mode, workdir, status, created_at, targets_json, criteria_check_id)
    VALUES (?,?,?,?,?,?,?,?, 'queued', ?, ?, ?)`).run(mr.id, repo.id, vise.id, vise.name, vise.verification_id, vise.head_sha, vise.mode,
    vise.mode === 'in_place' ? vise.workdir : null, nowIso(), cibles && cibles.length ? JSON.stringify(cibles) : null, criteriaCheckId || null);
  return db.prepare('SELECT * FROM verifier_probe WHERE id = ?').get(info.lastInsertRowid);
}

/* ------------------------------------------------------------------ les lignes écartées */

const ecartees = (repoId) => db.prepare('SELECT * FROM verifier_probe_dismissal WHERE repo_id = ? ORDER BY id').all(Number(repoId));
const clesEcartees = (repoId) => new Set(ecartees(repoId).map((d) => d.line_key));

/** Écarter une cassure non détectée : raison obligatoire, auteur = l'identité de ce poste. */
function ecarter(itemId, raison) {
  const r = String(raison == null ? '' : raison).trim();
  if (!r) throw erreurCode('reason-required', 400);
  const it = db.prepare('SELECT i.*, p.repo_id FROM verifier_probe_item i JOIN verifier_probe p ON p.id = i.probe_id WHERE i.id = ?').get(Number(itemId));
  if (!it) throw erreurCode('item-introuvable', 404);
  if (it.outcome !== 'undetected') throw erreurCode('pas-non-detectee', 409);
  db.prepare(`INSERT INTO verifier_probe_dismissal (repo_id, file, line_key, reason, author, created_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT (repo_id, file, line_key) DO UPDATE SET reason = excluded.reason, author = excluded.author, created_at = excluded.created_at`)
    .run(it.repo_id, it.file, it.line_key, r.slice(0, MAX_RAISON), identite.nom() || null, nowIso());
  return db.prepare('SELECT * FROM verifier_probe_dismissal WHERE repo_id = ? AND file = ? AND line_key = ?').get(it.repo_id, it.file, it.line_key);
}

function annulerEcart(id) {
  const n = db.prepare('DELETE FROM verifier_probe_dismissal WHERE id = ?').run(Number(id)).changes;
  if (!n) throw erreurCode('ecart-introuvable', 404);
  return { ok: true };
}

/* ------------------------------------------------------------------ lecture */

/** Le détail d'une épreuve : la ligne, ses cassures, les écarts qui les touchent, la péremption calculée, le chiffre. */
function vue(probeId) {
  const p = db.prepare('SELECT * FROM verifier_probe WHERE id = ?').get(Number(probeId));
  if (!p) return null;
  const mr = db.prepare('SELECT id, iid, title, current_sha, repo_id FROM mr WHERE id = ?').get(p.mr_id) || {};
  const items = db.prepare('SELECT * FROM verifier_probe_item WHERE probe_id = ? ORDER BY position, id').all(p.id)
    .map((i) => ({ ...i, failed_tests: lireJson(i.failed_tests_json, []), failed_tests_json: undefined }));
  const ecarts = ecartees(p.repo_id).filter((d) => items.some((i) => i.file === d.file && i.line_key === d.line_key));
  const cles = new Set(ecarts.map((d) => d.line_key));
  const { detectees, total } = pur.chiffre(items, cles);
  return {
    probe: { ...p, control: lireJson(p.control_json, null), control_json: undefined, log_excerpt: undefined },
    mr: { id: mr.id, iid: mr.iid, title: mr.title },
    stale: !!(mr.current_sha && mr.current_sha !== p.head_sha),
    items: items.map((i) => ({ ...i, dismissal: ecarts.find((d) => d.file === i.file && d.line_key === i.line_key) || null })),
    detected: detectees, total,
  };
}

/** La dernière épreuve d'une MR (résumé pour le détail). */
function derniere(mrId) {
  const p = db.prepare('SELECT id FROM verifier_probe WHERE mr_id = ? ORDER BY id DESC LIMIT 1').get(Number(mrId));
  if (!p) return null;
  const v = vue(p.id);
  return { id: v.probe.id, status: v.probe.status, partial: !!v.probe.partial, verifier: v.probe.verifier_name, stale: v.stale,
    detected: v.detected, total: v.total, error: v.probe.error, restore_error: v.probe.restore_error, mode: v.probe.mode };
}

/* ------------------------------------------------------------------ la note de remise (« in place ») */

const cheminNote = (probeId) => path.join(REMISES_DIR, `remise-${Number(probeId)}.json`);
function ecrireNote(probeId, note) {
  const dir = REMISES_DIR;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* best-effort */ }
  const cible = cheminNote(probeId);
  const tmp = `${cible}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, JSON.stringify(note)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, cible);
}
const effacerNote = (probeId) => { try { fs.rmSync(cheminNote(probeId), { force: true }); } catch { /* déjà partie */ } };
const lireNote = (fichier) => { try { return JSON.parse(fs.readFileSync(fichier, 'utf8')); } catch { return null; } };

/* L'IDENTITÉ DE LA RACINE (le worktree, ou le dossier de travail), relevée AVANT que les commandes du vérificateur ne
   tournent : son chemin réel, son périphérique et son inode. Pendant les commandes, le code de la MR peut renommer
   la racine et poser un lien à sa place — tout ce qui suit la relit et refuse si elle n'est plus la même. */
function ancrer(racine) {
  try {
    const st = fs.lstatSync(racine);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    return { chemin: racine, reel: fs.realpathSync(racine), dev: st.dev, ino: st.ino };
  } catch { return null; }
}
function ancreIntacte(a) {
  if (!a || !a.chemin || !a.reel) return false;
  try {
    const st = fs.lstatSync(a.chemin);
    return !st.isSymbolicLink() && st.isDirectory() && st.dev === a.dev && st.ino === a.ino && fs.realpathSync(a.chemin) === a.reel;
  } catch { return false; }
}

/* Le fichier visé, sous une racine intacte : aucun lien sur le chemin (`realpath` identique au chemin construit), un
   fichier ordinaire. `null` : refusé ; sinon le chemin et l'identité (dev, inode) du fichier vu. */
function resoudreSous(ancre, rel) {
  if (!rel || path.isAbsolute(rel) || String(rel).split(/[/\\]/).includes('..')) return null;
  if (!ancreIntacte(ancre)) return null;
  const abs = path.join(ancre.reel, rel);
  let st;
  try { st = fs.lstatSync(abs); } catch { return null; }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  let reel;
  try { reel = fs.realpathSync(abs); } catch { return null; }
  return reel === abs && reel.startsWith(ancre.reel + path.sep) ? { abs, dev: st.dev, ino: st.ino } : null;
}

/* ÉCRIRE UNE CASSURE OU SA REMISE. Entre la pose et la remise ont tourné les commandes du vérificateur — le code de
   l'auteur de la MR : il a pu remplacer le fichier par un lien symbolique, un dossier parent ou la racine elle-même
   par un lien, ou le fichier par un lien DUR vers un fichier du poste. Rien de ce qui a été vérifié avant n'est
   réutilisé : la racine est comparée à son identité relevée avant les commandes, le chemin résolu à nouveau, le
   fichier ouvert sans suivre de lien (`O_NOFOLLOW`), et le DESCRIPTEUR ouvert doit être le fichier vérifié — même
   périphérique, même inode, un seul lien physique —, vérifié une seconde fois APRÈS l'ouverture (un échange de
   dossier entre la vérification et l'ouverture donnerait un autre inode). Refus → rien n'est écrit. */
function ouvrirVerifie(ancre, rel, drapeaux) {
  const avant = resoudreSous(ancre, rel);
  if (!avant) return null;
  let fd;
  try { fd = fs.openSync(avant.abs, drapeaux | fs.constants.O_NOFOLLOW); } catch { return null; }
  const ok = (() => {
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.dev !== avant.dev || st.ino !== avant.ino) return false;
      const apres = resoudreSous(ancre, rel);
      return !!apres && apres.abs === avant.abs && apres.dev === st.dev && apres.ino === st.ino;
    } catch { return false; }
  })();
  if (!ok) { fs.closeSync(fd); return null; }
  return fd;
}
function ecrireSansLien(ancre, rel, contenu) {
  const fd = ouvrirVerifie(ancre, rel, fs.constants.O_WRONLY);
  if (fd == null) return false;
  try {
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, contenu, 0, contenu.length, 0);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  return true;
}
const lireSansLien = (ancre, rel) => {
  const fd = ouvrirVerifie(ancre, rel, fs.constants.O_RDONLY);
  if (fd == null) return null;
  try { return fs.readFileSync(fd); } finally { fs.closeSync(fd); }
};
/* L'ancre d'une note de remise : relevée par l'épreuve avant les commandes, rejouée telle quelle au démarrage. */
const ancreDeNote = (note) => (note && note.racine ? { ...note.racine, chemin: note.workdir } : null);

/* Remet un fichier à son contenu d'origine d'après la note, si on le reconnaît. Rend `null` (remis, ou rien à faire)
   ou la raison de ne pas y toucher. */
function remettreDepuisNote(note) {
  if (!note || !note.file) return null;
  const ancre = ancreDeNote(note);
  const lu = lireSansLien(ancre, note.file);
  if (!lu) return t('err.probe.restore-absent', { file: note.file, note: cheminNote(note.probe_id) });
  const actuel = sha256(lu);
  if (actuel === note.original_sha256) return null;
  if (actuel !== note.mutated_sha256) return t('err.probe.restore-modified', { file: note.file, line: note.line || '?', note: cheminNote(note.probe_id) });
  const orig = Buffer.from(note.original_b64, 'base64');
  if (!ecrireSansLien(ancre, note.file, orig)) return t('err.probe.restore-absent', { file: note.file, note: cheminNote(note.probe_id) });
  const relu = lireSansLien(ancre, note.file);
  if (!relu || sha256(relu) !== note.original_sha256) return t('err.probe.restore-modified', { file: note.file, line: note.line || '?', note: cheminNote(note.probe_id) });
  return null;
}

/**
 * Au démarrage du serveur, SANS lancer de commande du vérificateur : chaque note restante d'une épreuve « in place »
 * coupée. Cassure encore là → l'original est réécrit ; déjà remis → la note part ; fichier changé entre-temps ou
 * absent → rien n'est écrit, `restore_error` le dit et la note reste. Puis, si le dossier est encore détaché sur le SHA
 * de l'épreuve et propre, il revient sur sa ref d'origine.
 * @returns {Promise<number>} le nombre de notes traitées
 */
async function reprendreRemises() {
  if (!fs.existsSync(REMISES_DIR)) return 0;
  let n = 0;
  for (const nom of fs.readdirSync(REMISES_DIR).filter((f) => /^remise-\d+\.json$/.test(f))) {
    const fichier = path.join(REMISES_DIR, nom);
    const note = lireNote(fichier);
    if (!note || !note.probe_id) continue;
    n += 1;
    const erreurs = [];
    let garder = false;   // une remise ou un retour impossible : la note reste, c'est elle qui permet de finir à la main
    try {
      const e = remettreDepuisNote(note);
      if (e) { erreurs.push(e); garder = true; }
    } catch (e) { erreurs.push(String(e.message)); garder = true; }
    if (!garder) {
      try {
        const repo = db.prepare('SELECT r.* FROM repo r JOIN verifier_probe p ON p.repo_id = r.id WHERE p.id = ?').get(note.probe_id);
        // Le dossier remplacé par un lien (ou par un autre) depuis : aucun git n'y est lancé.
        if (!ancreIntacte(ancreDeNote(note))) throw new Error(t('err.probe.restore-refused', { file: note.workdir }));
        const etat = repo ? await verifyrun.inspecterWorkdir(repo, note.workdir) : null;
        if (etat && etat.ok && etat.branche === 'HEAD' && etat.sha === note.head_sha && note.ref_origine && etat.sha !== note.ref_origine) {
          if (etat.dirty) { erreurs.push(t('err.probe.restore-checkout', { workdir: note.workdir, ref: note.ref_origine })); garder = true; }
          else await git.run('git', ['checkout', note.ref_origine], { cwd: note.workdir });
        }
      } catch (e) {
        erreurs.push(`${t('err.probe.restore-checkout', { workdir: note.workdir, ref: note.ref_origine })} — ${String(e.message).split('\n')[0]}`);
        garder = true;
      }
      // Les fichiers locaux mis de côté : comme la vérification après une coupure, leur copie reste où elle est — on le dit.
      if (note.ignores_dir && fs.existsSync(note.ignores_dir)) erreurs.push(t('err.verify.restauration-copie', { dir: note.ignores_dir }));
    }
    if (erreurs.length) db.prepare('UPDATE verifier_probe SET restore_error = ? WHERE id = ?').run(erreurs.join(' · ').slice(0, 1000), note.probe_id);
    if (garder) continue;
    effacerNote(note.probe_id);
  }
  return n;
}

/* Le ménage des HOME jetables laissés par un arrêt brutal (`<DATA_DIR>/tmp/verif-home-*`) : rien ne les ramassait. */
function gcHomes() {
  const dir = path.join(DATA_DIR, 'tmp');
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const nom of fs.readdirSync(dir)) {
    if (!nom.startsWith('verif-home-')) continue;
    try { fs.rmSync(path.join(dir, nom), { recursive: true, force: true }); n += 1; } catch { /* au prochain démarrage */ }
  }
  return n;
}

/* ------------------------------------------------------------------ l'agent */

async function proposer({ clone, repo, mr, probe, diff, candidates, ecarteesListe, plafond, noter }) {
  const wt = await worktreeRevue.poser(clone, repo, mr, [probe.head_sha], noter);
  const cwd = wt ? wt.dir : clone;
  try {
    dossierSousRacine(cwd, WORK_REL);
    const diffRel = `${WORK_REL}/diff.patch`;
    const lignesRel = `${WORK_REL}/diff-lignes.txt`;
    ecrireSousRacine(cwd, diffRel, { contenu: diff });
    ecrireSousRacine(cwd, lignesRel, { contenu: diffnum.annoterDiff(diff) });
    ecrireSousRacine(cwd, `${WORK_REL}/candidates.txt`, { contenu: candidates.map((c) => `${c.file}:${c.line}`).join('\n') });
    const nonce = nonceRun();
    const prompt = promptEpreuve({ nonce, plafond, diffRel, lignesRel, candidates, ecartees: ecarteesListe });
    const avant = agentpolicy.integriteExigee() ? await integrite.empreindre(cwd) : null;
    const texte = await copilot.runPrompt(prompt, cwd, { kind: 'probe', extraInput: diff, owner: { kind: 'mr', id: mr.id } }, noter);
    if (avant) {
      const d = integrite.comparer(avant, await integrite.empreindre(cwd));
      if (d) { noter(t('log.probe.agent-derive', { detail: d.join(', ') })); throw erreurCode('agent-derive', 500); }
    }
    return { nonce, texte: String(texte || ''), tokens: Math.round((prompt.length + diff.length + String(texte || '').length) / 4) };
  } finally {
    if (wt) await horsAnnulation(() => worktreeRevue.retirer(clone, wt.dir));
  }
}

/* ------------------------------------------------------------------ le déroulé */

/**
 * Exécute une épreuve enregistrée (`queued`). Tout ce qui touche au disque est dans un `try … finally` : le worktree
 * part, le dossier « in place » revient, le démontage tourne si le témoin a démarré — après succès, erreur, arrêt ou
 * délai dépassé.
 * @param {any} cfg
 * @param {any} [onLog] `(ligne) => void`, avec `.ligne` (sortie des commandes) et `.statut` (étape) facultatifs
 * @returns {Promise<string>} le statut final
 */
async function executer(probeId, cfg, onLog = /** @type {any} */ ((_l) => {})) {
  const probe = db.prepare('SELECT * FROM verifier_probe WHERE id = ?').get(Number(probeId));
  if (!probe) throw erreurCode('introuvable', 404);
  let logs = '';
  const noter = (l) => { logs = `${logs}${l}\n`.slice(-verify.MAX_LOG); onLog(l); };
  const noterCmd = Object.assign((l) => noter(l), {
    ligne: (l) => { logs = `${logs}${l}\n`.slice(-verify.MAX_LOG); (onLog.ligne || onLog)(l); },
    statut: onLog.statut || null,
  });
  const statut = (m) => { if (onLog.statut) onLog.statut(m); };
  const majProbe = (champs) => {
    const cles = Object.keys(champs);
    db.prepare(`UPDATE verifier_probe SET ${cles.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...champs, id: probe.id });
  };
  const insItem = db.prepare(`INSERT INTO verifier_probe_item (probe_id, position, file, line, before, after, rule, line_key, outcome, reason)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const majItem = db.prepare('UPDATE verifier_probe_item SET outcome = ?, reason = ?, failed_tests_json = ?, duration_ms = ? WHERE id = ?');
  const compter = () => {
    const c = Object.fromEntries(db.prepare('SELECT outcome, COUNT(*) n FROM verifier_probe_item WHERE probe_id = ? GROUP BY outcome').all(probe.id).map((r) => [r.outcome, r.n]));
    return { detected: c.detected || 0, undetected: c.undetected || 0, invalid: c.invalid || 0, refused: c.refused || 0 };
  };
  const finir = (status, extra = {}) => {
    db.prepare("UPDATE verifier_probe_item SET outcome = 'skipped' WHERE probe_id = ? AND outcome = 'pending'").run(probe.id);
    majProbe({ status, finished_at: nowIso(), log_excerpt: verify.tronquer(logs, verify.MAX_LOG), ...compter(), ...extra });
    return status;
  };

  // 1. Relire tout ce qui autorise le run, comme `executerVerification`, au moment où il part vraiment.
  politique.aJour();
  require('../data/audit-envoi').exigerRemontee('verificateur');
  const el = await eligibilite(probe.mr_id, { avecArbre: true, cfg, sauf: probe.id });
  const sien = el.tous.find((x) => x.id === probe.verifier_id);
  if (!sien || sien.raison) {
    noter(t('log.probe.refused', { raison: t(`err.probe.${(sien && sien.raison) || el.raison || 'pas-verte'}`) }));
    return finir('error', { error: (sien && sien.raison) || el.raison || 'pas-verte' });
  }
  if (sien.head_sha !== probe.head_sha) return finir('error', { error: 'pas-verte' });
  const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(probe.mr_id);
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(probe.repo_id);
  const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(probe.verifier_id);
  const refVerif = db.prepare('SELECT * FROM verification WHERE id = ?').get(probe.verification_id) || {};
  const commandes = db.prepare('SELECT command, scope, repo_id, skip_if_passed FROM verifier_command WHERE verifier_id = ? ORDER BY position')
    .all(verifier.id).map((c) => verify.normaliserCommande(c)).filter((c) => c && c.command);
  const enPlace = probe.mode === 'in_place';
  if (isolation.exigee() && !demoVerify.isDemo()) {
    const dispo = isolation.disponible();
    if (!dispo.ok) throw Object.assign(new Error(isolation.conseil(dispo)), { code: 'POLITIQUE', status: 403 });
    limites.exigerPossibles();
  }
  const projetDe = (id) => (db.prepare('SELECT project FROM repo WHERE id = ?').get(Number(id)) || {}).project || null;
  politiqueVerif.exigerCommandes(verifier, commandes, [repo.project], projetDe);
  /* Le HOME : jetable imposé en mode worktree (comme un run parti seul) ; en « in place », le même choix que la
     vérification de référence — le but est de reproduire SON vert. */
  const homeJetable = enPlace ? !!(refVerif.isolated_home || refVerif.automatic || politiqueVerif.homeImpose()) : true;
  const automatique = enPlace ? !!refVerif.automatic : true;
  if (!demoVerify.isDemo()) politiqueVerif.exigerVariables(verifier, { automatique });
  majProbe({ status: 'running', started_at: nowIso() });
  require('../core/events').emit('verificateur.lancement', {
    verification_id: null, epreuve_id: probe.id, verificateur: verifier.name, origine: 'epreuve', depots: [repo.project], commandes: commandes.length,
    variables: require('./verifierenv').noms(verifier), isolation: isolation.exigee(), home_jetable: homeJetable,
    docker: isolation.exigee() ? isolation.dockerPermis(verifier) : null,
  }).catch(() => {});

  // Mode démo : aucun git, aucun agent, aucune commande — les cassures simulées, et c'est tout.
  const imposees = (() => { try { return probe.targets_json ? JSON.parse(probe.targets_json) : null; } catch { return null; } })();
  if (demoVerify.isDemo()) {
    // Ciblée : une cassure détectée par ligne imposée, sous le test attendu ; sinon le jeu de démonstration.
    const sim = imposees && imposees.length
      ? { items: imposees.map((c) => ({ file: c.file, line: c.line, before: `// ${c.cid}`, after: `// ${c.cid} (cassé)`, rule: 'demo', outcome: 'detected', failed: [c.test] })), temoin: demoVerify.epreuveSimulee().temoin }
      : demoVerify.epreuveSimulee();
    noter(t('log.probe.demo'));
    sim.items.forEach((it, i) => {
      const r = insItem.run(probe.id, i + 1, it.file, it.line, it.before, it.after, it.rule, pur.cleLigne(it.file, it.before), 'pending', null);
      majItem.run(it.outcome, null, JSON.stringify(it.failed || []), 4000 + i * 900, r.lastInsertRowid);
    });
    return finir('done', { control_json: JSON.stringify(sim.temoin), agent: 'demo' });
  }

  const debut = Date.now();
  const plafondMs = pur.estimer(sien.duree_ms, plafondCassures(cfg)).plafond_ms;
  const classe = classeur(cfg, repo.id);
  const memoire = ecartees(repo.id);
  const cles = new Set(memoire.map((d) => d.line_key));

  // 2. Le diff au SHA de l'épreuve, les lignes candidates.
  const clone = await git.ensureRepo(cfg, repo, noter);
  let lu;
  try { lu = await lireLeDiff(clone, mr, probe.head_sha, noter); }
  catch (e) { noter(t('log.probe.echec', { message: e.message })); return finir('error', { error: e.code || String(e.message).slice(0, 500) }); }
  const candidates = pur.lignesCandidates(lu.ancrables, { classe, contenu: lu.contenu, ecartees: cles });
  if (!candidates.size) { noter(t('err.probe.aucune-ligne')); return finir('error', { error: 'aucune-ligne' }); }
  let liste = [];
  for (const [file, ns] of candidates) for (const n of [...ns].sort((a, b) => a - b)) liste.push({ file, line: n, texte: lu.contenu(file, n) });
  /* CIBLÉE : seules les lignes imposées, et seulement celles qui sont candidates (ajoutées ou modifiées par la MR, hors
     fichier de test, non écartées) — le même contrôle que pour une ligne choisie par l'agent. Une ligne d'appui qui ne
     l'est pas laisse son critère « non éprouvé ». Au-delà du plafond, de même. */
  if (imposees) {
    const voulues = new Set(imposees.map((c) => `${c.file}\u0000${Number(c.line)}`));
    liste = liste.filter((x) => voulues.has(`${x.file}\u0000${x.line}`)).slice(0, plafondCassures(cfg));
    if (!liste.length) { noter(t('err.probe.aucune-ligne')); return finir('error', { error: 'aucune-ligne' }); }
  }
  noter(t('log.probe.candidates', { n: liste.length, fichiers: candidates.size }));

  // 3. La proposition de l'agent, en lecture seule, sous la garde d'intégrité.
  statut(t('log.probe.step-agent'));
  const plafond = plafondCassures(cfg);
  let reponse;
  try {
    reponse = await proposer({ clone, repo, mr, probe, diff: lu.diff, candidates: liste, plafond: imposees ? Math.min(plafond, liste.length) : plafond, noter,
      ecarteesListe: lignesEcarteesDuDiff(lu, cles) });
  } catch (e) {
    noter(t('log.probe.echec', { message: e.message }));
    if (proc.isCancelled()) return finir('stopped');
    return finir('error', { error: e.code === 'agent-derive' ? 'agent-derive' : 'agent-echec', agent: null });
  }
  majProbe({ agent: agentNom(), tokens_est: reponse.tokens });
  const lus = pur.lireProposition(reponse.texte, reponse.nonce);
  if (!lus) { noter(t('log.probe.agent-vide')); return finir('error', { error: 'agent-vide' }); }
  if (lus.illisibles) noter(t('log.probe.illisibles', { n: lus.illisibles }));

  // 4. Le contrôle mécanique. Chaque refus est une ligne, avec son code.
  const { acceptees, refusees } = pur.controlerPropositions(lus.propositions, {
    candidates: imposees ? new Map([...new Set(liste.map((x) => x.file))].map((f) => [f, new Set(liste.filter((x) => x.file === f).map((x) => x.line))])) : candidates,
    fichiers: new Set(lu.ancrables.keys()), contenu: lu.contenu, classe, ecartees: cles, plafond: imposees ? Math.min(plafond, liste.length) : plafond, maxApres: pur.MAX_APRES,
  });
  let position = 0;
  for (const r of refusees) {
    position += 1;
    insItem.run(probe.id, position, String(r.file).slice(0, 500), r.line, String(r.before).slice(0, 2000), String(r.after).slice(0, 2000), r.rule || '', pur.cleLigne(r.file, r.before), 'refused', r.raison);
    noter(t('log.probe.refus', { file: r.file, line: r.line, raison: t(`probe.reason.${r.raison}`) }));
  }
  if (!acceptees.length) { noter(t('err.probe.aucune-cassure')); return finir('error', { error: 'aucune-cassure' }); }
  const items = acceptees.map((a) => {
    position += 1;
    const r = insItem.run(probe.id, position, a.file, a.line, a.before, a.after, a.rule || '', pur.cleLigne(a.file, a.before), 'pending', null);
    return { ...a, id: r.lastInsertRowid };
  });
  noter(t('log.probe.acceptees', { n: items.length }));

  const listes = pur.decouperCommandes(commandes);
  for (const g of listes.auMilieu) noter(t('log.probe.global-once', { cmd: g.command }));
  const instables = (() => { try { return verifyrun.testsInstables(probe.verification_id); } catch { return []; } })();

  // 5 à 10. Le lieu (worktree jetable, ou dossier de travail), le témoin, les cassures, la remise.
  return enPlace
    ? executerEnPlace({ probe, mr, repo, verifier, cfg, refVerif, items, listes, instables, homeJetable, noter, noterCmd, statut, majProbe, majItem, finir, debut, plafondMs })
    : executerWorktree({ probe, repo, verifier, cfg, clone, items, listes, instables, noter, noterCmd, statut, majProbe, majItem, finir, debut, plafondMs });
}

/* Le témoin puis chaque cassure, dans `dir` ; commun aux deux modes. `remise` sait mettre une cassure en place et la
   retirer (avec, en « in place », la note d'abord). Rend `{ status, partial, erreur }`. */
async function jouer({ probe, repo, verifier, dir, items, listes, instables, env, noter, noterCmd, statut, majProbe, majItem, debut, plafondMs, poser, retirer, reference, etat }) {
  const repos = [{ repo_id: repo.id, name: repo.project, dir, sha: probe.head_sha, branch: null, mode: probe.mode, changed: true }];
  const opts = { home: env.home, bac: env.bac, envSup: env.envSup };
  // 8. Le témoin : sans cassure, avec le montage. Pas vert → l'environnement ne reproduit pas le vert.
  statut(t('log.probe.step-control'));
  noter(t('log.probe.control'));
  etat.temoinLance = true;
  const t0 = Date.now();
  // Les noms de ses tests verts : une cassure ne compte comme détectée que sous l'un d'eux (`pur.classerCassure`).
  const rt = await verifyrun.lancerCommandes(verifier, listes.montage, repos, noterCmd, { ...opts, verts: true });
  if (proc.isCancelled()) return { status: 'stopped' };
  const temoin = rt.run || null;
  majProbe({ control_json: JSON.stringify({ status: temoin ? temoin.status : 'error', failed: (temoin && temoin.failed) || [], duration_ms: Date.now() - t0 }) });
  if (rt.erreur || !temoin || temoin.status !== 'pass') {
    noter(t('log.probe.inconclusive', { raison: rt.erreur || (temoin && temoin.status) || '?' }));
    return { status: 'inconclusive' };
  }
  // 9. Chaque cassure, dans l'ordre.
  let partial = 0;
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (proc.isCancelled()) return { status: 'stopped', partial };
    if (Date.now() - debut > plafondMs) { noter(t('log.probe.plafond', { min: Math.round(plafondMs / 60000) })); partial = 1; break; }
    statut(t('log.probe.step-break', { i: i + 1, n: items.length }));
    noter(t('log.probe.break', { i: i + 1, n: items.length, file: it.file, line: it.line }));
    const pose = await poser(it);
    if (pose.invalide) { majItem.run('invalid', pose.invalide, '[]', 0, it.id); noter(t('log.probe.invalid', { raison: t(`probe.reason.${pose.invalide}`) })); continue; }
    const tc = Date.now();
    let res = null;
    try {
      res = await verifyrun.lancerCommandes(verifier, listes.depot, repos, noterCmd, opts);
    } finally {
      const e = await horsAnnulation(() => retirer(it, pose));
      if (e) return { status: 'error', erreur: 'restore', restore: e, partial };
    }
    const arrete = proc.isCancelled();
    const duree = Date.now() - tc;
    /* Délai : les deux messages que `lancerCommandes` rend quand le budget est épuisé (avant ou pendant une commande),
       reconnus par leur début — la commande citée à la fin varie. */
    const sDelai = { s: verifier.timeout_s };
    const delai = !!(res && res.erreur) && [t('err.verify.run.delai', sDelai), t('err.verify.run.delai-pendant', { ...sDelai, commande: '' })]
      .some((m) => m && String(res.erreur).startsWith(m.slice(0, Math.max(10, m.length - 4))));
    const c = pur.classerCassure(temoin, res, instables, { arrete, delai });
    majItem.run(c.outcome, c.reason, JSON.stringify(c.failed), duree, it.id);
    noter(t(`log.probe.outcome.${c.outcome}`, { tests: c.failed.join(', '), raison: c.reason ? t(`probe.reason.${c.reason}`) : '' }));
    // Le fichier remis, l'arbre doit être celui d'avant la cassure : un fichier suivi qui diffère arrête tout.
    const apres = await horsAnnulation(async () => suivisModifies(await gitTexte(dir, ['status', '--porcelain'])));
    if (apres !== reference) { noter(t('err.probe.arbre-modifie')); return { status: 'error', erreur: 'arbre-modifie', partial }; }
    if (arrete) return { status: 'stopped', partial };
  }
  return { status: 'done', partial };
}

/* La cassure posée dans un fichier, octet pour octet réversible : le contenu d'origine gardé en mémoire. */
function preparerCassure(ancre, it, codeSiDifferent) {
  // Lu sans suivre de lien : un lien dur vers un fichier du poste ferait recopier son contenu en base et dans la note.
  const orig = lireSansLien(ancre, it.file);
  if (!orig) return { invalide: 'path-refused' };
  const texte = orig.toString('utf8');
  if (pur.lireLigne(texte, it.line) !== it.before) return { invalide: codeSiDifferent };
  const casse = pur.remplacerLigne(texte, it.line, it.after);
  if (casse == null) return { invalide: codeSiDifferent };
  return { orig, casse: Buffer.from(casse, 'utf8') };
}

async function executerWorktree(o) {
  const { probe, repo, verifier, cfg, clone, noter, finir } = o;
  // 5. Relever le clone : HEAD et `git status`, à retrouver à l'identique à la fin.
  const releve = { head: await gitTexte(clone, ['rev-parse', 'HEAD']), status: suivisModifies(await gitTexte(clone, ['status', '--porcelain'])) };
  const etat = { temoinLance: false };
  let dir = null;
  let env = null;
  /** @type {any} */
  let issue = { status: 'error', erreur: null };
  try {
    // 6. Le worktree jetable, au SHA de l'épreuve (le même chemin qu'une vérification : la réservation l'en protège).
    dir = await verifyrun.ajouterWorktree(cfg, repo, probe.head_sha, noter);
    // L'identité du worktree, AVANT toute commande du vérificateur : cassures et remises la revérifient.
    const ancre = ancrer(dir);
    if (!ancre) throw erreurCode('path-refused', 500, t('err.probe.restore-refused', { file: '.' }));
    // 7. L'environnement : HOME jetable imposé, comme un run parti seul.
    env = await preparerEnvironnement({ verifier, cfg, projets: [repo.project], homeJetable: true, automatique: true, noter, messageHome: t('log.probe.home-isolated') });
    const reference = suivisModifies(await gitTexte(dir, ['status', '--porcelain']));
    issue = await jouer({ ...o, dir, env, reference, etat,
      poser: async (it) => {
        const p = preparerCassure(ancre, it, 'changed');
        if (p.invalide) return p;
        if (!ecrireSansLien(ancre, it.file, p.casse)) return { invalide: 'path-refused' };
        return p;
      },
      retirer: async (it, p) => (ecrireSansLien(ancre, it.file, p.orig) ? null
        : t('err.probe.restore-refused', { file: it.file })),
    });
  } catch (e) {
    noter(t('log.probe.echec', { message: e.message }));
    issue = { status: proc.isCancelled() ? 'stopped' : 'error', erreur: e.code || String(e.message).slice(0, 500) };
  } finally {
    // 10. Démontage, environnement, worktree — hors du contexte annulé —, puis le clone comparé au relevé.
    await horsAnnulation(async () => {
      if (etat.temoinLance && o.listes.demontage.length && dir) {
        noter(t('log.probe.teardown'));
        const r = await verifyrun.lancerCommandes(verifier, o.listes.demontage, [{ repo_id: repo.id, name: repo.project, dir, sha: probe.head_sha, mode: 'worktree', changed: true }],
          o.noterCmd, { home: env && env.home, bac: env && env.bac, envSup: env && env.envSup });
        if (r.erreur) noter(t('log.probe.teardown-failed', { message: r.erreur }));
      }
      if (env) await env.fermer();
      if (dir) await verifyrun.retirerWorktree(clone, dir, () => {});
      try { await git.run('git', ['worktree', 'prune'], { cwd: clone }); } catch { /* best-effort */ }
      const apres = { head: await gitTexte(clone, ['rev-parse', 'HEAD']), status: suivisModifies(await gitTexte(clone, ['status', '--porcelain'])) };
      if (apres.head !== releve.head || apres.status !== releve.status) {
        noter(t('err.probe.clone-modifie'));
        issue = { status: 'error', erreur: 'clone-modifie' };
      }
    });
  }
  return finir(issue.status, { error: issue.erreur || null, partial: issue.partial ? 1 : 0 });
}

async function executerEnPlace(o) {
  const { probe, repo, verifier, cfg, refVerif, homeJetable, noter, finir } = o;
  const ligne = db.prepare('SELECT * FROM verifier_repo WHERE verifier_id = ? AND repo_id = ?').get(verifier.id, repo.id);
  const workdir = ligne && ligne.workdir;
  // 1. Le dossier : la règle de la vérification « in place », ni plus ni moins.
  const etat0 = await verifyrun.inspecterWorkdir(repo, workdir || '');
  if (!etat0.ok) { noter(etat0.raison); return finir('error', { error: 'dossier-invalide', restore_error: null }); }
  if (etat0.dirty) { noter(t('err.verify.dirty', { workdir })); return finir('error', { error: 'arbre-pas-propre' }); }
  // 2. L'état à retrouver à la fin.
  const releve = { head: await gitTexte(workdir, ['rev-parse', 'HEAD']), status: suivisModifies(await gitTexte(workdir, ['status', '--porcelain'])) };
  o.majProbe({ workdir });
  const etat = { temoinLance: false };
  let etatIP = null;
  let env = null;
  /** @type {any} */
  let issue = { status: 'error', erreur: null };
  const restaurations = [];
  let ancre = null;
  // La note porte l'identité du dossier (`racine`) : au démarrage, la remise la revérifie avant d'écrire quoi que ce soit.
  const noteDeBase = () => ({ probe_id: probe.id, workdir, racine: ancre ? { reel: ancre.reel, dev: ancre.dev, ino: ancre.ino } : null, ref_origine: etatIP ? etatIP.refOrigine : null, head_sha: probe.head_sha,
    ignores_dir: etatIP && etatIP.ignores ? etatIP.ignores.dir : null, written_at: nowIso() });
  try {
    // 3. Sur le SHA de l'épreuve : le checkout détaché de la vérification, fichiers locaux mis de côté puis reposés.
    etatIP = await verifyrun.preparerInPlace(repo, { ...ligne, checkout_allowed: 1 }, probe.head_sha, noter);
    // L'identité du dossier, AVANT toute commande du vérificateur.
    ancre = ancrer(workdir);
    if (!ancre) throw erreurCode('dossier-invalide', 409);
    ecrireNote(probe.id, noteDeBase());
    const reference = suivisModifies(await gitTexte(workdir, ['status', '--porcelain']));
    // 4. L'environnement : le HOME de la vérification de référence.
    env = await preparerEnvironnement({ verifier, cfg, projets: [repo.project], homeJetable, automatique: !!refVerif.automatic, noter,
      messageHome: t(homeJetable ? 'log.probe.home-isolated' : 'log.verify.home-real') });
    issue = await jouer({ ...o, dir: workdir, env, reference, etat,
      poser: async (it) => {
        const p = preparerCassure(ancre, it, 'local-file');
        if (p.invalide) return p;
        // La note d'abord, sur disque et synchronisée ; la cassure seulement ensuite.
        ecrireNote(probe.id, { ...noteDeBase(), item_id: it.id, file: it.file, line: it.line,
          original_b64: p.orig.toString('base64'), original_sha256: sha256(p.orig), mutated_sha256: sha256(p.casse) });
        if (!ecrireSansLien(ancre, it.file, p.casse)) { ecrireNote(probe.id, noteDeBase()); return { invalide: 'path-refused' }; }
        return p;
      },
      retirer: async (it, p) => {
        // Refusée, la remise laisse la note en place : elle porte l'original, à remettre à la main.
        if (!ecrireSansLien(ancre, it.file, p.orig)) return t('err.probe.restore-absent', { file: it.file, note: cheminNote(probe.id) });
        const relu = lireSansLien(ancre, it.file);
        if (!relu || sha256(relu) !== sha256(p.orig)) {
          return t('err.probe.restore-modified', { file: it.file, line: it.line, note: cheminNote(probe.id) });
        }
        ecrireNote(probe.id, noteDeBase());
        return null;
      },
    });
    if (issue.restore) restaurations.push(issue.restore);
  } catch (e) {
    noter(t('log.probe.echec', { message: e.message }));
    issue = { status: proc.isCancelled() ? 'stopped' : 'error', erreur: e.code || String(e.message).slice(0, 500) };
  } finally {
    await horsAnnulation(async () => {
      // 7. Une cassure encore en place d'après la note : remise d'abord.
      const note = lireNote(cheminNote(probe.id));
      if (note && note.file) {
        try { const e = remettreDepuisNote(note); if (e) restaurations.push(e); } catch (e) { restaurations.push(String(e.message)); }
      }
      if (etat.temoinLance && o.listes.demontage.length) {
        noter(t('log.probe.teardown'));
        const r = await verifyrun.lancerCommandes(verifier, o.listes.demontage, [{ repo_id: repo.id, name: repo.project, dir: workdir, sha: probe.head_sha, mode: 'in_place', changed: true }],
          o.noterCmd, { home: env && env.home, bac: env && env.bac, envSup: env && env.envSup });
        if (r.erreur) noter(t('log.probe.teardown-failed', { message: r.erreur }));
      }
      if (env) await env.fermer();
      if (etatIP) {
        const err = await verifyrun.restaurerInPlace(etatIP, noter);
        if (err) restaurations.push(err);
      }
      try {
        const apres = { head: await gitTexte(workdir, ['rev-parse', 'HEAD']), status: suivisModifies(await gitTexte(workdir, ['status', '--porcelain'])) };
        if (apres.head !== releve.head || apres.status !== releve.status) restaurations.push(t('err.probe.dossier-different', { workdir }));
      } catch (e) { restaurations.push(String(e.message)); }
      // Plus rien à reprendre : la note part. Une remise impossible la garde, et le dit.
      if (!restaurations.length) effacerNote(probe.id);
    });
  }
  if (restaurations.length) {
    const texte = restaurations.join(' · ').slice(0, 1000);
    noter(`⚠ ${texte}`);
    try {
      require('../notes/notes').todoAuto('probe_restore_error', probe.id, t('todo.probe-restore-error.title'), texte);
      require('../core/notify').push('restore_error', { probe_id: probe.id, message: texte.slice(0, 200) });
    } catch { /* la remise a déjà échoué : on ne double pas l'échec */ }
    return finir(issue.status === 'done' ? 'error' : issue.status, { error: issue.erreur || 'restore', restore_error: texte, partial: issue.partial ? 1 : 0 });
  }
  return finir(issue.status, { error: issue.erreur || null, partial: issue.partial ? 1 : 0 });
}

/* Une épreuve retirée de la file avant d'avoir tourné : sa ligne resterait « en file » pour toujours. */
function conclureAnnulee(probeId) {
  db.prepare("UPDATE verifier_probe SET status = 'stopped', finished_at = ? WHERE id = ? AND status IN ('queued','running')").run(nowIso(), Number(probeId));
  db.prepare("UPDATE verifier_probe_item SET outcome = 'skipped' WHERE probe_id = ? AND outcome = 'pending'").run(Number(probeId));
}

module.exports = {
  REMISES_DIR, eligibilite, creer, executer, vue, derniere, resumeParMr, ecarter, annulerEcart, ecartees,
  reprendreRemises, gcHomes, conclureAnnulee, ancrer, cheminNote, ecrireNote,
};
