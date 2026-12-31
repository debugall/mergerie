'use strict';
/* LES SUIVIS ENREGISTRÉS SUR UN DOSSIER OU UN PROJET d'une session à plusieurs unités. Pendant que
   l'agent travaille sur l'un, on écrit déjà la remarque pour un autre : elle attend sur la ligne de
   son unité, part quand on l'envoie, ou d'elle-même à la fin du travail en cours si sa case est cochée.
   Un job par unité — chaque remarque est la sienne —, mis en file derrière ce qui tourne. */
const db = require('../db');
const { t } = require('../core/i18n');
const { avecSkillsTapes } = require('../session/skills-demande');
const { startLocalJob, startTaskJob } = require('./ordonnanceur');

/* `envoyable` : où un suivi a un sens (un dossier qui tourne encore : le suivi attend son tour).
   `pret` : où un suivi ARMÉ part à la fin d'un job — jamais sur une unité qui vient d'échouer, ni
   sur une qui attend une réponse ou un plan. */
const UNITES = {
  local: { table: 'local_task_dir', envoyable: ['done', 'error', 'running'], pret: ['done'] },
  task: { table: 'task_target', envoyable: ['committed', 'pushed', 'running'], pret: ['committed', 'pushed'] },
};

/* Le brouillon est RETIRÉ avant de lancer (deux clics ne partent pas deux fois, un suivi armé ne
   repart pas en boucle) et remis si le lancement échoue. `ids` : ces unités seulement. */
function envoyerSuivisUnites(scope, sessionId, { ids = null, auto = false, onLog = () => {} } = {}) {
  const u = UNITES[scope];
  const lignes = db.prepare(`SELECT id, status, followup_draft, followup_auto FROM ${u.table} WHERE task_id = ? AND followup_draft IS NOT NULL ORDER BY id`)
    .all(sessionId)
    .filter((l) => (!ids || ids.includes(l.id)) && (auto ? l.followup_auto && u.pret.includes(l.status) : u.envoyable.includes(l.status)));
  const poser = db.prepare(`UPDATE ${u.table} SET followup_draft = ?, followup_auto = ? WHERE id = ?`);
  return lignes.map((l) => {
    poser.run(null, 0, l.id);
    try {
      const instruction = avecSkillsTapes(scope, sessionId, l.followup_draft);
      const job = scope === 'local'
        ? startLocalJob(sessionId, { instruction, dirIds: [l.id] })
        : startTaskJob(sessionId, 'followup', { instruction, targetIds: [l.id] });
      if (auto) onLog(t('log.job.followup-sent', { texte: String(l.followup_draft).split('\n')[0].slice(0, 120) }));
      return job;
    } catch (e) {
      poser.run(l.followup_draft, l.followup_auto, l.id);
      throw e;
    }
  });
}
const suivisUnitesAuto = (scope, sessionId, onLog) => envoyerSuivisUnites(scope, sessionId, { auto: true, onLog });

/* REJOUER LES SUIVIS QUI ONT ÉCHOUÉ (`ids` : ces unités-là seulement) : chacun repart tel qu'il était parti, dans
   son projet ou son dossier seul, un job chacun, en file. Relancer le codage aurait rejoué la demande initiale. */
function rejouerSuivisEchoues(scope, sessionId, { ids = null } = {}) {
  const u = UNITES[scope];
  const lignes = db.prepare(`SELECT id, followup_failed FROM ${u.table} WHERE task_id = ? AND status = 'error' AND followup_failed IS NOT NULL ORDER BY id`)
    .all(sessionId).filter((l) => !ids || ids.includes(l.id));
  return lignes.map((l) => (scope === 'local'
    ? startLocalJob(sessionId, { instruction: l.followup_failed, dirIds: [l.id] })
    : startTaskJob(sessionId, 'followup', { instruction: l.followup_failed, targetIds: [l.id] })));
}

module.exports = { envoyerSuivisUnites, suivisUnitesAuto, rejouerSuivisEchoues, UNITES };
