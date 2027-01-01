'use strict';
/* LE DIAGNOSTIC D'UNE BRANCHE QUI CASSE UN VÉRIFICATEUR DE LA CHAÎNE (`chaine-verif.js`, étape 2).

   Rouge deux fois sur la branche, un vérificateur ne s'arrête plus tout de suite sur « À toi » : la
   SESSION QUI A ÉCRIT LE CODE est reprise — elle sait ce qu'elle a fait et pourquoi —, avec le dépôt de
   tests monté en lecture seule à côté (un projet lié de la session), l'échec et son journal. Elle suit
   le skill choisi pour la chaîne (`task.verify_chain_skill`, un `SKILL.md` du dépôt de tests, dont le
   texte est recopié dans la consigne : l'agent ne charge pas forcément les skills d'un dossier ajouté),
   ou, sans skill, une consigne intégrée qui lui fait lire directement le dépôt de tests. Elle rend un
   bloc `<<<DIAGNOSTIC>>>` : la cause (`branche` | `base` | `environnement` | `instable`) et sa preuve.

   — `branche` : elle a corrigé, commité, poussé ; la signature de la branche change, la chaîne rejoue
     la branche de chaque vérificateur (`chaine-verif.js`).
   — autre chose, ou pas de bloc : elle ne touche à rien, et la chaîne s'arrête sur « À toi » avec le
     diagnostic à lire sur la carte.
   Au plus MAX_DIAG tours par vérificateur, et MAX_DIAG_CHAINE pour toute la chaîne : le correctif d'un vérificateur
   peut en casser un autre, dont le correctif recasse le premier — sans plafond commun, chaque vérificateur rouvrirait
   ses tours et la chaîne en enchaînerait 2 × N. Au-delà, c'est à l'utilisateur. Une correction demandée à la main
   (« Corriger avec l'agent ») ne compte pas dans le plafond de la chaîne : c'est l'utilisateur qui la veut. */
const fs = require('node:fs');
const db = require('../db');
const git = require('../git/git');
const skillscan = require('../agent/skillscan');
const protocol = require('../agent/protocol');
const protocolesecret = require('../core/protocolesecret');
const { nonFiable } = require('../core/nonfiable');
const { getConfig } = require('../data/config');
const { t } = require('../core/i18n');
const { startTaskJob, jobEnCoursPour } = require('./ordonnanceur');
const { depotsTestsDe } = require('./chaine-scenario');

const MAX_DIAG = 2;
const MAX_DIAG_CHAINE = 3;
const CAUSES = ['branche', 'base', 'environnement', 'instable'];
const lire = (j, defaut) => { try { return JSON.parse(j); } catch { return defaut; } };

/* Le nonce du bloc : stable pour une session (la consigne peut être relue d'une passe à l'autre),
   dérivé par HMAC — une donnée lue par l'agent ne peut pas fabriquer le bloc de CE run. */
const nonceDiag = (taskId) => protocolesecret.hmac(`chaine-diag-${taskId}`, 12);

/* Le skill choisi : `{ name, repo_id }`, un nom de skill sûr (il finit dans un chemin) et un dépôt connu. */
function normaliserSkill(valeur) {
  const v = typeof valeur === 'string' ? lire(valeur, null) : valeur;
  if (!v || typeof v !== 'object') return null;
  const name = String(v.name || '').trim();
  const repoId = Number(v.repo_id) || 0;
  if (!/^[\w.-]{1,100}$/.test(name) || !repoId || !db.prepare('SELECT 1 FROM repo WHERE id = ?').get(repoId)) return null;
  return JSON.stringify({ name, repo_id: repoId });
}

/* Un tour de plus est permis : sous le plafond, et pas déjà fait sur CES commits (une cause « base »
   ou « environnement » ne change pas en redemandant), ni la chaîne au plafond. */
// Les tours automatiques d'une étape : `auto`, ou `rounds` sur une étape d'avant ce compteur.
const toursAuto = (step) => { const d = (step && step.diag) || {}; return d.auto != null ? d.auto : (d.rounds || 0); };
const toursChaine = (steps) => (steps || []).reduce((n, s) => n + toursAuto(s), 0);
function peutDiagnostiquer(step, sig, steps = []) {
  const d = step.diag || {};
  if (d.en_cours) return false;
  if ((d.rounds || 0) >= MAX_DIAG) return false;
  if (toursChaine(steps) >= MAX_DIAG_CHAINE) return false;
  return !(d.dernier && d.dernier.sig === sig);
}

/* Le texte du skill, sans son en-tête : lu dans le clone du dépôt de tests. */
function texteSkill(skill) {
  if (!skill) return null;
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(skill.repo_id);
  if (!repo) return null;
  try {
    const corps = skillscan.texteSkillDepot(git.cloneDirFor(getConfig(), repo), skill.name);
    return corps === null ? null : { project: repo.project, corps };
  } catch { return null; }
}

/* Ce qui a échoué : les tests nommés par le vérificateur et la fin de son journal — des DONNÉES (un
   journal peut contenir n'importe quoi), balisées comme telles. */
function echecDe(verificationId) {
  const v = db.prepare('SELECT * FROM verification WHERE id = ?').get(verificationId);
  if (!v) return '';
  const run = lire(v.head_run_json, {}) || {};
  const tests = (run.failed || []).slice(0, 20).map((f) => [`- ${f.test || '?'}`, f.message ? `  ${f.message}` : '',
    f.log_excerpt ? `  ${String(f.log_excerpt).split('\n').slice(0, 12).join('\n  ')}` : ''].filter(Boolean).join('\n'));
  /* LES COMMANDES DU VÉRIFICATEUR, dans l'ordre, chacune avec son code de sortie — et la sortie de celle qui a
     échoué. Le journal est tronqué par la fin : la commande en échec pouvait en sortir, et avec elle ce qu'il
     faut rejouer pour reproduire. */
  const commandes = (run.commands || []).map((c) => {
    const ligne = `- [${c.code === 0 ? 'ok' : `${t('task.chaine.diag.exit')} ${c.code}`}] ${c.repo ? `${c.repo} › ` : ''}${c.command}`;
    return c.code !== 0 && c.output_tail ? `${ligne}\n  ${String(c.output_tail).split('\n').slice(-40).join('\n  ')}` : ligne;
  });
  return [
    nonFiable(t('task.chaine.diag.data-commands'), commandes.join('\n')),
    nonFiable(t('task.chaine.diag.data-tests'), tests.join('\n')),
    nonFiable(t('task.chaine.diag.data-log'), String(v.log_excerpt || '').slice(-6000)),
  ].filter(Boolean).join('\n\n');
}

/* `skillChoisi` : le skill passé par l'appelant — la chaîne câblée ne le passe pas (`undefined`) et il est lu
   sur la session, comme avant ; un nœud Diagnostic de pipeline passe le sien, ou `null` pour la consigne intégrée. */
/* `verif` (un nœud Vérification de pipeline) : `{ base, essais }` — la base a-t-elle été jouée, combien d'essais côté
   branche. Sans lui (la chaîne câblée), la base a été jouée et la branche deux fois, comme la chaîne le fait toujours. */
function intro(step, tests, verif) {
  if (!verif) return t('task.chaine.diag.intro', { name: step.verifier_name, tests });
  const n = Math.max(1, Number(verif.essais) || 1);
  return t(verif.base ? 'task.chaine.diag.intro-essais' : 'task.chaine.diag.intro-sans-base', { name: step.verifier_name, tests, n, count: n });
}

function consigne(task, step, verificationId, depotsTests, skillChoisi, { lectureSeule = false, corriger = false, verif = null } = {}) {
  const nonce = nonceDiag(task.id);
  const skill = texteSkill(skillChoisi === undefined ? lire(task.verify_chain_skill, null) : skillChoisi);
  const tests = depotsTests.map((r) => r.project).join(', ') || '—';
  const methode = skill
    ? t('task.chaine.diag.with-skill', { project: skill.project }) + `\n\n${skill.corps}`
    : t('task.chaine.diag.without-skill', { tests });
  return [
    // Première ligne : elle devient le sujet du commit si la session corrige.
    t('task.chaine.diag.subject', { name: step.verifier_name }),
    '',
    intro(step, tests, verif),
    '',
    methode,
    '',
    echecDe(verificationId) || t('task.chaine.diag.no-detail'),
    '',
    // « Corriger avec l'agent » (demandé à la main) : corriger est la consigne, pas une option selon la cause.
    t(lectureSeule ? 'task.chaine.diag.steps-read-only' : corriger ? 'task.chaine.diag.steps-fix' : 'task.chaine.diag.steps'),
    '',
    t('task.chaine.diag.block', { nonce }),
    `<<<DIAGNOSTIC ${nonce}`,
    'cause: branche | base | environnement | instable',
    `preuve: ${t('task.chaine.diag.proof-ph')}`,
    `DIAGNOSTIC ${nonce}>>>`,
  ].join('\n');
}

/* `lectureSeule` (un nœud Diagnostic de pipeline sur la branche d'un autre) : la session constate, sans corriger.
   Lancer le diagnostic d'une étape : le dépôt de tests (les dépôts du vérificateur hors de la session)
   devient un projet lié en lecture seule, puis la session reçoit la consigne en suivi, sur ses projets
   qui ont du code. Rend le `diag` à écrire sur l'étape. `corriger` : demandé à la main (« Corriger avec l'agent »),
   la session corrige sa branche — hors du plafond de tours, puisque c'est l'utilisateur qui le veut. */
/* Les dépôts de tests (ceux du vérificateur hors de la session) et ceux que la consigne nomme. LE DÉPÔT DE TESTS
   DÉCLARÉ (celui du vérificateur, sinon celui du poste) en fait partie même quand le vérificateur ne le couvre pas — il
   joue ses scénarios depuis une copie : sans lui, la consigne donnait le dépôt de l'application pour celui des tests, et
   le vrai n'était pas lié à la session. */
function depotsDe(couverts, projets, verifierId = null) {
  const ids = [...couverts.keys()].filter((id) => !projets.some((p) => p.repo_id === id));
  if (verifierId) {
    const declares = depotsTestsDe([Number(verifierId)], projets.map((p) => p.repo_id));
    for (const d of declares.depots || []) if (!ids.includes(d.repo.id)) ids.push(d.repo.id);
  }
  const depotsTests = ids.map((id) => db.prepare('SELECT id, project FROM repo WHERE id = ?').get(id)).filter(Boolean);
  // Un vérificateur qui ne couvre que les dépôts de la session : ses scénarios sont là, on les nomme.
  const nommes = depotsTests.length ? depotsTests
    : [...couverts.keys()].map((id) => db.prepare('SELECT id, project FROM repo WHERE id = ?').get(id)).filter(Boolean);
  return { depotsTests, nommes };
}
/* La consigne d'une correction demandée, sans rien lancer : la fenêtre « Corriger avec l'agent » la montre, à ajuster. */
function consigneCorrection(task, step, verificationId, { couverts, projets }) {
  return consigne(task, step, verificationId, depotsDe(couverts, projets, step.verifier_id).nommes, undefined, { corriger: true });
}
/* Une consigne AJUSTÉE à la main garde le bloc DIAGNOSTIC de ce run : c'est par lui que la chaîne lit la conclusion.
   Effacé, il est remis à la fin, avec sa ligne d'explication. */
function garantirBloc(task, texte) {
  const nonce = nonceDiag(task.id);
  const brut = String(texte || '').slice(0, 100000).trim();
  if (brut.includes(`<<<DIAGNOSTIC ${nonce}`)) return brut;
  return [brut, '', t('task.chaine.diag.block', { nonce }), `<<<DIAGNOSTIC ${nonce}`, 'cause: branche | base | environnement | instable',
    `preuve: ${t('task.chaine.diag.proof-ph')}`, `DIAGNOSTIC ${nonce}>>>`].join('\n');
}

/* `instruction` : une consigne ajustée à la main (« Corriger avec l'agent ») — prise telle quelle, bloc garanti. */
function lancer(task, step, verificationId, sig, { couverts, projets, skill, lectureSeule = false, corriger = false, instruction = null, verif = null }) {
  const { depotsTests, nommes } = depotsDe(couverts, projets, step.verifier_id);
  for (const r of depotsTests) {
    if (!db.prepare('SELECT 1 FROM task_context_repo WHERE task_id = ? AND repo_id = ?').get(task.id, r.id)) {
      db.prepare('INSERT INTO task_context_repo (task_id, repo_id, branch) VALUES (?, ?, NULL)').run(task.id, r.id);
    }
  }
  const cibles = db.prepare('SELECT id FROM task_target WHERE task_id = ? AND commit_sha IS NOT NULL').all(task.id).map((x) => x.id);
  const at = new Date().toISOString();
  const texte = instruction ? garantirBloc(task, instruction) : consigne(task, step, verificationId, nommes, skill, { lectureSeule, corriger, verif });
  const job = startTaskJob(task.id, 'followup', { instruction: texte, targetIds: cibles, ...(lectureSeule ? { lectureSeule: true } : {}) });
  const d = step.diag || {};
  return { ...d, rounds: (d.rounds || 0) + 1, auto: toursAuto(step) + (corriger ? 0 : 1), en_cours: { sig, at, verification_id: verificationId, job_id: job && job.id, ...(corriger ? { corriger: true } : {}) } };
}

/* Le diagnostic est-il encore en route ? La session tourne ou attend son tour. */
const enRoute = (taskId) => !!jobEnCoursPour(taskId);

/* Ce que la session a rendu : le bloc de la DERNIÈRE passe de chacun de ses projets, depuis le
   lancement du diagnostic. Pas de bloc (session en erreur, agent qui a oublié) : cause inconnue. */
function conclure(taskId, diag) {
  const nonce = nonceDiag(taskId);
  const passes = db.prepare(`SELECT output_path FROM agent_pass WHERE scope = 'task' AND task_id = ? AND created_at >= ?
    ORDER BY created_at DESC, id DESC`).all(taskId, diag.en_cours.at);
  for (const p of passes) {
    let texte = '';
    try { texte = p.output_path ? fs.readFileSync(p.output_path, 'utf8') : ''; } catch { texte = ''; }
    const { block } = protocol.extraire(texte, 'DIAGNOSTIC', nonce);
    if (!block) continue;
    const champ = (nom) => ((block.match(new RegExp(`^\\s*${nom}\\s*:\\s*(.+)$`, 'mi')) || [])[1] || '').trim();
    const brut = champ('cause').toLowerCase();
    const cause = CAUSES.find((c) => brut.startsWith(c)) || 'inconnu';
    return { cause, preuve: champ('preuve').slice(0, 1000), sig: diag.en_cours.sig, at: new Date().toISOString() };
  }
  return { cause: 'inconnu', preuve: '', sig: diag.en_cours.sig, at: new Date().toISOString() };
}

module.exports = { MAX_DIAG, MAX_DIAG_CHAINE, CAUSES, normaliserSkill, peutDiagnostiquer, lancer, enRoute, conclure, nonceDiag, consigne, consigneCorrection, garantirBloc };
