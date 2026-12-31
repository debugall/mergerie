'use strict';
/* Une vérification vue par la couche HTTP : ses cibles, la créer, la détailler, la résumer, et la dernière connue de chaque MR (mémorisée le temps d’une requête).
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const db = require('../../db');
const i18n = require('../../core/i18n');
const { t } = i18n;
const jobs = require('../../jobs');
const verifyLib = require('../../verify/verify');
const verifyrun = require('../../verify/verifyrun');
const verifsMr = require('../../verify/verifs-mr');
const { mrById } = require('../http');
const memo = require('../middleware/memo-requete');
// Créer une vérification se fait dans `jobs/` : un enchaînement de vérificateurs (Git → Vérificateur) en lance aussi.
const { verifierPour, appliquerModes, creerVerification } = jobs;

/* L'état APPROUVÉ est celui que l'écran a montré : sa signature revient avec le clic, et un objet
   changé entre-temps par la synchro est refusé (409) — l'écran recharge et le montre. */
function exigerMemeEtat(vue, courante) {
  if (vue !== courante) throw Object.assign(new Error(t('err.approval.stale')), { status: 409, code: 'APPROBATION_PERIMEE' });
}
/* ---------- Lancer / consulter une vérification (§5, §8) ------------------ */

/* Cibles d'une vérification à partir de MR. On refuse tôt tout ce qui rendrait le verdict
   ininterprétable : deux MR du même dépôt (quel code testerait-on ?), une MR sans SHA. */
function ciblesDepuisMrs(mrIds) {
  const cibles = [];
  const vus = new Set();
  for (const id of mrIds) {
    const mr = mrById(Number(id));
    if (!mr) throw new Error(t('err.mr-introuvable'));
    if (vus.has(mr.repo_id)) throw new Error(t('err.verify.repo-twice'));
    vus.add(mr.repo_id);
    if (!mr.current_sha) throw new Error(t('err.verify.no-sha', { iid: mr.iid }));
    cibles.push({
      repo_id: mr.repo_id, mr_id: mr.id, head_sha: mr.current_sha,
      base_sha: `origin/${mr.target_branch || 'main'}`,
      branch: mr.source_branch, mode: 'worktree',
    });
  }
  return cibles;
}
/* Dernière vérification par MR : ce qui alimente les badges de la liste. On la calcule ici
   plutôt qu'en base pour que la PÉREMPTION suive le SHA courant sans écriture. */
function detailVerification(v) {
  const brut = JSON.parse(v.targets_json || '[]');
  const shaParMr = {};
  /* Le nom du dépôt et le numéro de MR voyagent AVEC le rapport : un identifiant nu ne dit
     rien à l'écran, et l'affichage n'a pas à disposer d'une liste de dépôts pour lire un
     verdict rendu il y a trois semaines. */
  /* `workdir` : EN MODE IN PLACE, LE RAPPORT DOIT DIRE OÙ ÇA A TOURNÉ. Le tag « in place »
     prévenait qu'on avait travaillé dans un répertoire de l'utilisateur, sans dire LEQUEL —
     or c'est précisément ce qu'on veut savoir quand un verdict surprend, ou quand la
     restauration a échoué. Lu sur la couverture du vérificateur, qui le porte. */
  const workdirs = {};
  if (v.verifier_id) {
    for (const r of db.prepare("SELECT repo_id, workdir FROM verifier_repo WHERE verifier_id = ? AND mode = 'in_place'").all(v.verifier_id)) {
      workdirs[r.repo_id] = r.workdir || '';
    }
  }
  const cibles = brut.map((c) => {
    const mr = mrById(c.mr_id);
    if (mr) shaParMr[c.mr_id] = mr.current_sha;
    const repo = db.prepare('SELECT project FROM repo WHERE id = ?').get(c.repo_id);
    return {
      ...c,
      project: (repo && repo.project) || null,
      iid: mr ? mr.iid : null,
      workdir: c.mode === 'in_place' ? (workdirs[c.repo_id] || '') : '',
    };
  });
  const lire = (j) => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
  const { commands_json: _traces, ...ligne } = v;   // la trace de reprise ne sert qu'au serveur
  return {
    ...ligne,
    targets: cibles,
    /* « Relancer (reprise) » n'est proposé que si le vérificateur a au moins une commande cochée « ne pas rejouer si
       réussie » : sans elle, la reprise rejouerait tout, comme « Tout relancer ». */
    reprise_possible: !!(v.verifier_id && db.prepare('SELECT 1 FROM verifier_command WHERE verifier_id = ? AND skip_if_passed = 1 LIMIT 1').get(v.verifier_id)),
    base_run: lire(v.base_run_json),
    head_run: lire(v.head_run_json),
    imputable: lire(v.imputable_json) || [],
    context: lire(v.context_json) || [],
    /* A26 — LES TESTS QUI ONT DÉJÀ CLIGNOTÉ sur ce même code. Un test rouge ici et vert à un
       autre run, sans que rien n'ait bougé, n'accuse pas la branche : il s'accuse lui-même. Le
       dire sur le rapport évite la demi-heure passée à chercher ce qu'on a cassé. */
    flaky: (() => { try { return verifyrun.testsInstables(v.id); } catch { return []; } })(),
    stale: verifyLib.estPerime(cibles, shaParMr),
    in_place: cibles.some((c) => c.mode === 'in_place'),
    origine: jobs.origineDe(v),   // P4 : d'où vient le run, déduite pour les runs d'avant la colonne
    // Le nom courant si le vérificateur existe encore (il a pu être renommé), sinon l'archive.
    verifier_name: (db.prepare('SELECT name FROM verifier WHERE id = ?').get(v.verifier_id) || {}).name
      || v.verifier_name || '',
  };
}
/* Ce qu'un BADGE a besoin de savoir, et rien de plus : le rapport complet se demande au clic.
   Envoyer les `failed[]` de chaque MR dans la liste chargerait des kilo-octets de logs pour
   afficher « ✗ 2 tests cassés ». */
function resumeVerification(d) {
  return {
    id: d.id, verdict: d.verdict, status: d.status, stale: d.stale, in_place: d.in_place,
    failed_count: (d.imputable || []).length, verifier_name: d.verifier_name,
    /* De QUOI vient le détail, et le nom du premier échec. Sans nom de test — cas d'un
       vérificateur « commandes » dont la sortie ne dit rien — le badge nomme la commande au
       lieu d'annoncer un nombre de tests qu'on ne connaît pas. */
    detail_source: (d.head_run && d.head_run.detail_source) || null,
    // « Base rouge » seule ne dit pas si la BRANCHE passe : le badge l'écrit quand c'est le cas.
    head_pass: !!(d.head_run && d.head_run.status === 'pass'),
    failed_label: ((d.imputable || [])[0] || {}).test || null,
    lot_id: d.lot_id, lot_name: d.lot_name, finished_at: d.finished_at,
  };
}
/* LA VÉRIFICATION QUE MONTRE LA PASTILLE d'une MR (liste, détail, brief, sessions, Jira) : la plus grave des
   vérifications fraîches de ses vérificateurs, pas la plus récente — un vert passé après un rouge frais ne le cache
   plus. La lecture est celle de l'en-tête de décision (`verify/verifs-mr`), une seule. La ligne rendue est complète :
   les appelants la passent à `detailVerification`. */
function verifsParMrDuTour() {
  if (!memo.verifs) memo.verifs = dernieresVerificationsParMr();
  return memo.verifs;
}
/** @param {number[]|null} [mrIds]  `null` : toutes  @returns {Map<number, any>} */
function dernieresVerificationsParMr(mrIds = null) {
  const sha = Object.fromEntries(db.prepare('SELECT id, current_sha FROM mr').all().map((m) => [m.id, m.current_sha]));
  const choix = new Map();
  for (const [mr, liste] of verifsMr.verificationsParMr(mrIds, sha)) choix.set(mr, verifsMr.plusGrave(liste).id);
  const lignes = verifsMr.lignesParId([...choix.values()], '*');
  const par = new Map();
  for (const [mr, id] of choix) if (lignes.has(id)) par.set(mr, lignes.get(id));
  return par;
}
/* ---------- Lots (§8) ------------------------------------------------------
   Un lot = des merge requests qui ne valent qu'ensemble. Le regrouper explicitement plutôt
   que de le redécouvrir à chaque fois donne un objet nommé, vérifiable d'un bouton. */

function lotAvecMembres(id) {
  const l = db.prepare('SELECT * FROM lot WHERE id = ?').get(id);
  if (!l) return null;
  const membres = db.prepare('SELECT * FROM lot_member WHERE lot_id = ? ORDER BY ref_id').all(id)
    .map((m) => {
      if (m.kind !== 'mr') return { ...m };
      const mr = mrById(m.ref_id);
      return { ...m, iid: mr && mr.iid, title: mr && mr.title, project: mr && mr.project, repo_id: mr && mr.repo_id };
    });
  const derniere = db.prepare('SELECT * FROM verification WHERE lot_id = ? ORDER BY id DESC LIMIT 1').get(id);
  return { ...l, members: membres, last_verification: derniere ? detailVerification(derniere) : null };
}
/* ---------- « Corriger (session IA) » (§9) ---------------------------------
   UNE session multi-dépôts couvrant TOUS les dépôts du lot — pas seulement les « fautifs ».
   L'imputabilité d'un échec d'intégration est indécidable a priori : le test qui casse est
   souvent dans un dépôt, la cause dans un autre. L'agent voit tout le lot et décide. */
/* LE PROMPT DE CORRECTION D'UNE VÉRIFICATION ÉCHOUÉE.
 *
 * Il porte les FAITS : quels tests, quels messages, quels commits. Sans eux l'agent repart de
 * zéro et redécouvre au prix d'un aller-retour ce que la vérification sait déjà.
 *
 * Extrait en fonction parce que deux boutons l'emploient : « Corriger (session IA) », qui ouvre
 * une session neuve, et « Reprendre le rapport de vérif », qui remplit un champ de suivi pour
 * que l'agent reprenne SON fil. Deux copies auraient fini par diverger, et c'est celle qu'on
 * oublie qui donnerait un prompt appauvri. */
function promptCorrectionVerif(d, v) {
  const lignes = (d.imputable || []).map((f) => {
    const bouts = [`- ${f.test}`];
    if (f.message) bouts.push(`  ${f.message}`);
    if (f.log_excerpt) bouts.push(`  ${String(f.log_excerpt).split('\n').slice(0, 12).join('\n  ')}`);
    return bouts.join('\n');
  });
  const shas = d.targets.map((c) => `- ${c.branch} @ ${String(c.head_sha).slice(0, 8)}`);
  return [
    i18n.t('verify.fix.prompt.intro', { nom: d.verifier_name, lot: v && v.lot_id ? i18n.t('verify.fix.prompt.lot') : '' }),
    '',
    i18n.t('verify.fix.prompt.tests'),
    lignes.length ? lignes.join('\n') : `- ${i18n.t('verify.fix.prompt.sans-detail')}`,
    '',
    i18n.t('verify.comment.commits'),
    shas.join('\n'),
    '',
    i18n.t('verify.fix.prompt.consigne'),
  ].join('\n');
}
/* LE MESSAGE DE COMMIT NOMME CE QUI ÉTAIT CASSÉ. Il disait « fix: <vérificateur> — tests
   cassés » : relu six mois plus tard dans `git log`, il ne dit ni ce qui échouait, ni pourquoi
   ce commit existe — et le nom du vérificateur (« Batterie fonctionnelle ») n'apprend rien à
   qui n'est pas devant Mergerie. Les tests imputables sont là, on les nomme : un pour un, deux
   avec « et 1 autre », au-delà on compte. Le message reste court — c'est un sujet de commit. */
function messageCorrectionVerif(d) {
  const noms = (d.imputable || []).map((f) => String(f.test || '').trim()).filter(Boolean);
  if (!noms.length) return `fix: ${d.verifier_name} — ${i18n.t('verify.fix.commit.tests-casses')}`;
  const premier = noms[0].length > 60 ? `${noms[0].slice(0, 57)}…` : noms[0];
  if (noms.length === 1) return `fix: ${premier}`;
  if (noms.length === 2) return `fix: ${premier} (+1 autre test)`;
  return `fix: ${premier} (+${noms.length - 1} autres tests)`;
}

/* LE VERDICT D'UN JOB DE VÉRIFICATION, à côté de son statut. Le job finit « done » dès qu'il a
   fait son travail — un verdict rouge n'est pas une erreur de job — mais l'écran ne peut pas
   écrire « ok » ou « terminé » en vert devant une batterie cassée. Le journal, l'historique et le
   bouton de pied de page lisent donc `verdict` quand le job porte sur une vérification. */
function verdictDuJob(job) {
  if (!job || job.target_kind !== 'verification' || !job.target_id) return job;
  const v = db.prepare('SELECT verdict FROM verification WHERE id = ?').get(job.target_id);
  return { ...job, verdict: (v && v.verdict) || null };
}

module.exports = {
  verdictDuJob,
  exigerMemeEtat, ciblesDepuisMrs, verifierPour, appliquerModes, creerVerification, detailVerification, resumeVerification, verifsParMrDuTour, dernieresVerificationsParMr, lotAvecMembres, promptCorrectionVerif, messageCorrectionVerif,
};
