'use strict';
/* Le brief range le reste en compteurs REPLIÉS, et ne montre que « les miennes » par défaut. Un
   test qui porte sur le contenu d'une section la veut dépliée et veut voir toute l'équipe : ce
   helper pose les deux préférences, comme un utilisateur qui les aurait choisies. À appeler après
   le premier `page.goto` (le stockage local appartient à l'origine). */
const SECTIONS_BRIEF = ['reminders', 'todos', 'sessions', 'verifications', 'drafts', 'followups', 'pending',
  'git', 'agents', 'fresh', 'stale', 'overlaps', 'no-tests', 'new-deps', 'ready', 'cleanup', 'activity'];

async function briefToutDeplie(page, autres = []) {
  await page.evaluate((cles) => {
    localStorage.setItem('mergerie_brief_tout', '1');
    localStorage.setItem('mergerie_brief_ouvertes', JSON.stringify(cles));
  }, [...SECTIONS_BRIEF, ...autres]);
}

module.exports = { SECTIONS_BRIEF, briefToutDeplie };
