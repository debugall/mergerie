'use strict';
/* LES SKILLS D'UNE DEMANDE : où tourne la session, ce que son outil charge, et le texte à recopier sinon.
   À part de `champs.js` : `jobs/` s'en sert, et `champs.js` charge les profils d'agent, qui chargent `jobs/`. */
const db = require('../db');
const { getConfig } = require('../data/config');
const agentsession = require('../agent/session');
const cli = require('../agent/cli');
const skillscan = require('../agent/skillscan');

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
/* OÙ TOURNE UNE SESSION, pour savoir ce que son outil charge : `task` (ses dépôts), `local` et `ask` (aucun dépôt à
   lui : tout skill de dépôt est recopié). `id` : la session existante. */
function contexteSkills(kind, id) {
  const table = { task: 'task', local: 'local_task' }[kind];
  const s = table && id ? db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) : null;
  const cibles = kind === 'task' && s ? db.prepare('SELECT repo_id FROM task_target WHERE task_id = ? ORDER BY id').all(s.id) : [];
  return { repos: reposPourScan(cibles.map((x) => x.repo_id).join(',')), cfg: getConfig(), horsDepot: !cibles.length, ...skillsNatifs(s && s.cli_id, cibles, s && s.commune) };
}
/* Le suivi qu'une personne a écrit, avec le texte des skills qu'elle y nomme par `/`. */
const avecSkillsTapes = (kind, id, texte) => skillscan.recopierTapes(texte, contexteSkills(kind, id));
/* La même chose pour une demande dont la session n'existe pas encore : son binaire et ses cibles. */
const demandeAvecSkills = (texte, cliId, cibles, commune) => skillscan.recopierTapes(texte, {
  repos: reposPourScan(cibles.map((x) => x.repo_id).join(',')), cfg: getConfig(), horsDepot: !cibles.length, ...skillsNatifs(cliId, cibles, commune),
});
/* À la réédition : une demande INCHANGÉE n'est pas relue — elle peut porter le texte d'un ticket (pipeline, journée),
   que personne n'a retapé. */
const demandeReeditee = (texte, avant, cliId, cibles, commune) => (texte === String(avant || '').trim() ? texte : demandeAvecSkills(texte, cliId, cibles, commune));
module.exports = { avecSkillsTapes, contexteSkills, demandeAvecSkills, demandeReeditee, enTeteSkillsLocale, reposPourScan, skillsNatifs };
