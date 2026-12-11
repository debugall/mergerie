'use strict';
/* UNE DEMANDE DE SESSION, VALIDÉE — sous la couche HTTP. Descendu de `app/lib/sessions.js` (les corps sont
   ceux d'origine, au mot près) pour que la route de création, les sessions récurrentes, « Lancer ma journée »
   et le nœud Codage d'un pipeline valident avec la MÊME fonction : une règle ajoutée ici vaut pour tous. */
const db = require('../db');
const { t } = require('../core/i18n');
const { getConfig } = require('../data/config');
const tasks = require('../agent/tasks');
const agentsession = require('../agent/session');
const agentprofile = require('../agent/profile');
const cli = require('../agent/cli');
const skillscan = require('../agent/skillscan');

const normalizeTargets = tasks.normalizeTargets;
const normalizeContextRepos = tasks.normalizeContextRepos;

/* `cliId` : le binaire choisi pour la session — c'est SON backend qui dit la forme d'un handle
   (un UUID avec claude, un chemin de home avec copilot), pas celui du défaut du moment. */
function normalizeSessionId(raw, cliId) {
  const id = String(raw || '').trim();
  if (!id) return null;
  if (id.startsWith('-')) throw new Error(t('err.session-id-invalide'));
  const backend = cli.avec(cli.deSession({ cli_id: cliId }), () => agentsession.backendName());
  if (backend === 'claude'
    && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error(t('err.session-id-uuid-attendu'));
  }
  return id;
}
// Crée une session : `kind` = 'code' (l'IA modifie le code) ou 'explore' (lecture seule).
// `targets` = [{ repo_id, branch }] — une session peut porter sur plusieurs projets.
/* UN VÉRIFICATEUR NE SE LANCE PAS SANS CODE POUSSÉ : il travaille sur ce que la forge expose.
   Choisir un vérificateur implique donc l'auto-push, et retirer l'auto-push retire le
   vérificateur. L'écran le dit et coche la case ; le serveur le REFAIT — un client n'est pas
   un garde-fou, et l'API est appelable sans lui. */
/* Un libellé vide et un libellé absent sont la MÊME chose : NULL. Sans ça, une chaîne vide
   s'afficherait comme un titre — un titre invisible qui pousse le prompt d'un cran. */
const lireLibelle = (v) => (v == null ? null : (String(v).trim().slice(0, 120) || null));
/* Le binaire choisi pour une session (`cli_id`, Réglages → Session IA → autres binaires) :
   vide = le défaut, sans rien écrire ; un id inconnu est refusé — la carte dirait un nom que
   personne n'a saisi. Le nom est PHOTOGRAPHIÉ : il reste lisible après suppression du profil,
   et chez un collègue qui ne l'a pas. */
function lireCliSession(body) {
  const brut = body && body.cli_id;
  if (brut === undefined || brut === null || brut === '' || Number(brut) === 0) return { cliId: null, cliName: null };
  const profil = require('../data/agentcli').parId(brut);
  if (!profil) throw new Error(t('err.cli.not-found'));
  return { cliId: profil.id, cliName: profil.name };
}
/* Où un `/nom` sera chargé (`skillscan.ligneSkills`) : le backend du binaire de la session, et le dépôt
   dont l'agent a la copie de travail pour dossier — un seul, et pas en « un seul agent pour tous ». */
function skillsNatifs(cliId, cibles, commune) {
  const backend = cli.avec(cli.deSession({ cli_id: cliId }), () => agentsession.backendName());
  return { backend, natifs: cibles.length === 1 && !commune ? [cibles[0].repo_id] : [] };
}
/* Les skills cochés d'une session HORS DÉPÔT : même résolution, dans des dossiers qu'aucun dépôt ne
   connaît — un skill de dépôt y est donc toujours recopié, un skill du home chargé par Claude Code. */
function enTeteSkillsLocale(skills, cliId) {
  return skillscan.ligneSkills(skills, { repos: reposPourScan(''), cfg: getConfig(), ...skillsNatifs(cliId, [], false) });
}
function lireVerifierSession(kind, autoPush, verifierId) {
  if (kind !== 'code' || !autoPush) return null;
  const id = Number(verifierId) || 0;
  if (!id) return null;
  return db.prepare('SELECT 1 FROM verifier WHERE id = ?').get(id) ? id : null;
}
/* ---------- Skills et sous-agents de fichier (lecture seule) ----------
   Le disque est la vérité : `.claude/skills/<nom>/SKILL.md` d'un dépôt cloné, et ceux du home.
   Rien n'est écrit, jamais — ni ici, ni ailleurs (spec agents §18). `repos` restreint le scan
   aux dépôts qui nous intéressent (les cibles d'une session) ; absent, tous les dépôts actifs. */
function reposPourScan(param) {
  const ids = String(param || '').split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length) {
    return db.prepare(`SELECT * FROM repo WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  }
  return db.prepare('SELECT * FROM repo WHERE enabled = 1 ORDER BY project').all();
}
/* UNE DEMANDE DE SESSION (le corps de `POST /api/tasks`) → les champs de `creerTask`, validés.
   La route de création et celle des sessions récurrentes passent par ici : un modèle récurrent
   se valide comme une session, et une règle ajoutée à l'une vaut pour l'autre. */
function champsDeSession(body) {
  const { kind, prompt, commit_message, auto_push, images, targets, context_repos, ask_questions, session_id, verifier_id, label, force_push } = body || {};
  const k = kind === 'explore' ? 'explore' : 'code';
  if (!(prompt || '').trim()) throw new Error(t('err.prompt-requis'));
  // Le binaire choisi pour cette session (`agent_cli`) ; vide = le défaut, sans rien écrire.
  const cliChoisi = lireCliSession(body);
  const sessionId = normalizeSessionId(session_id, cliChoisi.cliId);
  const list = normalizeTargets(targets, k);
  /* Projets liés en lecture seule : seule la session de CODAGE en a l'usage — l'IA modifie
     un projet et peut avoir besoin d'en LIRE un autre pour respecter son API. Une exploration
     lit déjà tous ses dépôts côte à côte (§ runExploration), et n'a rien à distinguer. */
  const contextRepos = k === 'code' ? normalizeContextRepos(context_repos, list.map((x) => x.repo_id)) : [];
  /* « L'IA peut poser des questions » : opt-in, en codage COMME en exploration. Une exploration
     hésite de la même façon — « de quel des trois services parles-tu ? » vaut mieux qu'une
     synthèse à côté du sujet. Le codage hors dépôt a sa propre table, et sa propre route. */
  const ask = ask_questions ? 1 : 0;
  /* LES SKILLS COCHÉS OUVRENT LA DEMANDE. `/mon-skill` est ce que le CLI attend pour en
     invoquer un ; le nom seul, pour ceux qui refusent le `/`. La ligne est écrite DANS le
     prompt (et non gardée à part) : c'est elle que l'agent lit, et c'est elle qu'on relit
     en rouvrant la session pour comprendre ce qui a été demandé. */
  const enTeteSkills = skillscan.ligneSkills(body && body.skills, {
    repos: reposPourScan(list.map((x) => x.repo_id).join(',')), cfg: getConfig(),
    ...skillsNatifs(cliChoisi.cliId, list, body && body.commune),
  });
  const promptFinal = (enTeteSkills ? `${enTeteSkills}\n\n` : '') + prompt.trim();
  /* UN RUN D'AGENT EST UNE SESSION : la route accepte `agent_id`, recopie le nom du profil et
     compose sa demande. `auto_push` est alors forcé à 0 — un agent ne pousse jamais de
     lui-même (spec agents, règle 1), quoi qu'ait coché le formulaire. */
  const profil = body && body.agent_id ? agentprofile.lire(Number(body.agent_id)) : null;
  /* A18 — LE BROUILLON D'UN PROFIL QU'ON ESSAIE. « Essai » n'ouvrait qu'une session pré-remplie
     du gabarit : modèle, outils, sous-agents et prompt système restaient à quai, donc on
     essayait tout sauf ce qu'on venait de régler. Le brouillon voyage avec la session et sert
     d'options ; aucun agent n'est créé — essayer ne doit rien laisser derrière. On VALIDE ici
     ce qui échouerait au lancement, comme à la sauvegarde d'un vrai profil. */
  const brouillon = (!profil && body && body.agent_draft) ? agentprofile.brouillonValide(body.agent_draft) : null;
  const compose = profil ? agentprofile.composer(profil, { question: promptFinal, targets: list, kind: k }) : null;
  return {
    kind: k,
    prompt: compose ? compose.prompt : promptFinal,
    // `task.branch` est un héritage mono-projet (la vérité est dans task_target) et
    // la colonne est NOT NULL : en exploration la branche est facultative, on y range
    // donc '' plutôt que NULL — sinon la création échoue sur une erreur SQL brute.
    branch: list[0].branch || '',
    commitMessage: (commit_message || '').trim() || null,
    autoPush: profil ? 0 : (auto_push ? 1 : 0),
    /* UNE SESSION QUI VA RÉÉCRIRE L'HISTORIQUE (mettre à jour la branche d'une merge request en
       conflit : rebase par-dessus la cible) le dit à la création : « Pousser » forcera avec
       `--force-with-lease` au lieu de buter sur le refus d'un push normal. Codage seulement. */
    forcePush: k === 'code' && !!force_push,
    askQuestions: ask,
    verifierId: lireVerifierSession(k, profil ? 0 : auto_push, verifier_id),
    label: lireLibelle(label) || (profil ? profil.name : null),
    // B5 : décoché par défaut — écrire chez les autres se décide, session par session.
    notifyJira: body && body.notify_jira ? 1 : 0,
    // B9 : idem — une review coûte un appel IA, elle se demande.
    reviewAfter: body && body.review_after ? 1 : 0,
    targets: list,
    contextRepos,
    sessionId,
    agentId: profil ? profil.id : null,
    agentName: profil ? profil.name : (brouillon ? brouillon.name : null),
    triggeredBy: 'manual',
    agentQuestion: profil ? promptFinal : null,
    agentDraft: brouillon,
    // Partager cette session-là : décoché par défaut, et la case n'apparaît qu'en mode partagé.
    shared: body && body.shared ? 1 : 0,
    /* « Planifier d'abord » : une passe de lecture rend un plan, la carte attend « Approuver
       et coder ». Pas pour un agent programmé : personne n'est là pour approuver. */
    planFirst: !profil && body && body.plan_first ? 1 : 0,
    // « Un seul agent pour tous les dépôts » (session/commune.js) : codage à plusieurs dépôts.
    commune: body && body.commune ? 1 : 0,
    ...cliChoisi,
  };
}

module.exports = { champsDeSession, normalizeSessionId, lireLibelle, lireCliSession, lireVerifierSession, reposPourScan, skillsNatifs, enTeteSkillsLocale };
