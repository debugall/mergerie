'use strict';
/* Le brief range le reste en compteurs REPLIÉS, et ne montre que « les miennes » par défaut. Un
   test qui porte sur le contenu d'une section la veut dépliée et veut voir toute l'équipe : ce
   helper pose les deux préférences, comme un utilisateur qui les aurait choisies. À appeler après
   le premier `page.goto` (le stockage local appartient à l'origine). */
const SECTIONS_BRIEF = ['reminders', 'todos', 'sessions', 'verifications', 'drafts', 'followups', 'pending',
  'git', 'agents', 'waiting', 'fresh', 'stale', 'overlaps', 'no-tests', 'new-deps', 'ready', 'cleanup', 'gains', 'activity'];

async function briefToutDeplie(page, autres = []) {
  await page.evaluate((cles) => {
    localStorage.setItem('mergerie_brief_tout', '1');
    localStorage.setItem('mergerie_brief_ouvertes', JSON.stringify(cles));
  }, [...SECTIONS_BRIEF, ...autres]);
}

/* LE BRIEF EST UNE FENÊTRE, ouverte par le ✓ de l'en-tête → « Ouvrir le brief complet ». On la referme d'abord
   (un test précédent a pu la laisser ouverte) : la rouvrir RELIT `/api/brief`, comme le faisait un clic sur
   l'ancien sous-onglet. Rend quand l'en-tête du brief est rendu. */
async function ouvrirBrief(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; });
    document.querySelector('#aFairePanel').hidden = true;
  });
  await page.locator('#aFaireBtn').click();
  await page.locator('#aFairePanel [data-afaire-brief]').click();
  /* Rouvert, le brief garde un instant ce qu'il montrait (`en-relecture`) : c'est le rendu d'APRÈS qu'on attend. */
  await page.waitForSelector('#briefModal:not([hidden]) #briefBox:not(.en-relecture) .brief-head');
}
async function fermerBrief(page) {
  await page.evaluate(() => { document.querySelector('#briefModal').hidden = true; });
}

module.exports = { SECTIONS_BRIEF, briefToutDeplie, ouvrirBrief, fermerBrief };
