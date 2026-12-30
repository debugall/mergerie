/* La narration du film « Stats », une chaîne par étape : la Nième est dite pendant le Nième `dit()` de
   `parcours.mjs`. Deux langues, même compte, même ordre. La prononciation se règle dans `synthese.py`. */
const NARRATION_FR = [
  // 0
  "L'onglet Statistiques répond à quatre questions sur ton équipe. Voici comment lire chaque graphe, et ce qu'il permet de voir.",
  // 1
  "Ouvre Statistiques. En haut, deux réglages valent pour tout l'écran : la période, et le dépôt. Dessous, quatre sous-onglets, une question chacun : Vue d'ensemble, Flux, Qualité, Coût.",
  // 2
  "La vue d'ensemble commence par six tuiles. Les merge requests à reviewer, reviewées, traitées. Puis la note moyenne, la part de merge requests retouchées après leur fusion, et les tokens dépensés.",
  // 3
  "Chaque tuile est une porte. Un clic sur « Reviewées » ouvre l'onglet Reviews, au bon stade. Tu n'as pas à retrouver à la main ce que le chiffre désigne.",
  // 4
  "Dessous, l'équipe sur sept jours : ce que la review a fait corriger avant un merge, les règles de review, les sessions de codage actives. C'est compté par dépôt, jamais par personne. Le bouton « Copier » donne le texte pour un compte rendu.",
  // 5
  "Puis l'activité des projets, sur six mois. Une barre par dépôt. Sa longueur, ce sont les jours où du code est arrivé, pas le nombre de commits : une journée travaillée veut dire la même chose partout. Chaque couleur est un mois, du plus ancien à gauche au plus récent à droite. Une barre longue vit ; une barre grise dort.",
  // 6
  "Sous-onglet Flux : qu'est-ce qui passe, et à quelle vitesse ? Ce premier graphe compte les reviews par semaine, sur huit semaines. Une barre haute, c'est une semaine chargée ; un trou, une semaine sans review.",
  // 7
  "À côté, le délai de cycle : le temps médian entre l'ouverture d'une merge request et sa fusion. Il est coupé en deux : avant la première review, et après. Tu vois donc où le temps se perd. Le tableau donne les mêmes délais, projet par projet.",
  // 8
  "Plus bas, ce que produisent les sessions de dev de l'IA : tâches, merge requests créées, puis mergées.",
  // 9
  "Sous-onglet Qualité : ce que disent les reviews est-il juste, et utile ? Quatre chiffres en tête. Puis le tableau par projet, les pires notes en premier : la note moyenne, la pire note, le taux de résolution des constats, et la tendance sur quatre semaines.",
  // 10
  "La distribution range les notes par tranche : tu vois si les merge requests sont groupées vers le haut, ou étalées. À côté, la note moyenne semaine après semaine : la qualité progresse-t-elle ?",
  // 11
  "Le contrôle des constats répond à une question : la review invente-t-elle ? La barre partage les constats contrôlés en trois. En rouge, ceux que le code a démentis. En gris, les incertains. En vert, les confirmés. Plus le rouge est court, plus la review est fiable. « Comment lire ces chiffres » déplie les définitions.",
  // 12
  "Dessous, où la review se trompe. Par sévérité : un bloquant démenti aurait retenu un merge pour rien. Par agent, pour comparer tes agents sur ton propre code. Et par projet : un dépôt souvent démenti manque de règles, ou de contexte.",
  // 13
  "Les retouches comptent les merge requests réécrites dans les trente jours après leur fusion. La phrase en tête donne le chiffre. La table « Note contre retouche » le croise avec la note : si les merge requests bien notées sont aussi peu retouchées, ton seuil veut dire quelque chose. Dessous, la liste, les retouches les plus rapides d'abord.",
  // 14
  "Dernière section : où agir. Le taux de vert par dépôt, les moins verts en tête. Et les constats qui reviennent : le même constat, sur au moins trois merge requests.",
  // 15
  "Un constat qui revient, c'est la matière d'une règle. « En faire une règle » ouvre le formulaire déjà rempli : le texte, et le chemin déduit des fichiers concernés.",
  // 16
  "Tous ces chiffres suivent le filtre du haut. Choisis un dépôt : les cartes se recalculent pour lui seul.",
  // 17
  "Dernier sous-onglet : Coût. Le camembert dit où partent les tokens, par type d'appel : sessions, code, reviews, explorations. À côté, le coût moyen d'une merge request reviewée.",
  // 18
  "Puis les cinq sessions, et les cinq reviews, les plus coûteuses. Un prompt qui fait relire trois dépôts pour rien se voit ici. Chaque review ouvre son rapport.",
  // 19
  "Enfin, ce qu'on envoie contre ce qu'on reçoit. Le rapport normal tourne autour de trois. S'il s'envole, un gabarit est trop long : ce n'est pas une dépense inévitable.",
  // 20
  "Pour explorer ces graphes sur des données fictives : npx mergerie demo.",
];
const NARRATION_EN = [
  // 0
  "The Statistics tab answers four questions about your team. Here is how to read each chart, and what it lets you see.",
  // 1
  "Open Statistics. At the top, two settings apply to the whole screen: the period, and the repository. Below, four sub-tabs, one question each: Overview, Flow, Quality, Cost.",
  // 2
  "The overview starts with six tiles. Merge requests to review, reviewed, done. Then the average score, the share of merge requests touched up after their merge, and the tokens spent.",
  // 3
  "Each tile is a door. One click on “Reviewed” opens the Reviews tab, at the right stage. You never have to hunt for what a number points to.",
  // 4
  "Below, the team over seven days: what the review got fixed before a merge, the review rules, the active coding sessions. It is counted per repository, never per person. The “Copy” button gives you the text for a status report.",
  // 5
  "Then project activity, over six months. One bar per repository. Its length is the number of days when code arrived, not the number of commits: a working day means the same thing everywhere. Each colour is a month, oldest on the left, most recent on the right. A long bar is alive; a grey bar is asleep.",
  // 6
  "The Flow sub-tab: what gets through, and how fast? This first chart counts reviews per week, over eight weeks. A tall bar is a busy week; a gap is a week with no review.",
  // 7
  "Next to it, cycle time: the median time between opening a merge request and merging it. It is split in two: before the first review, and after. So you see where the time goes. The table gives the same delays, project by project.",
  // 8
  "Further down, what the AI dev sessions produce: tasks, merge requests created, then merged.",
  // 9
  "The Quality sub-tab: is what the reviews say right, and useful? Four numbers at the top. Then the table per project, worst scores first: the average score, the worst score, the share of findings resolved, and the trend over four weeks.",
  // 10
  "The distribution sorts scores into ranges: you see whether merge requests cluster at the top, or spread out. Next to it, the average score week after week: is quality improving?",
  // 11
  "The findings check answers one question: does the review make things up? The bar splits the checked findings in three. In red, those the code refuted. In grey, the uncertain ones. In green, the confirmed ones. The shorter the red, the more reliable the review. “How to read these figures” unfolds the definitions.",
  // 12
  "Below, where the review gets it wrong. By severity: a refuted blocker would have held a merge for nothing. By agent, to compare your agents on your own code. And by project: a repository that is often refuted lacks rules, or context.",
  // 13
  "Follow-up fixes count the merge requests rewritten within thirty days of their merge. The sentence at the top gives the number. The “Score against follow-up” table crosses it with the score: if well-scored merge requests are also rarely touched up, your threshold means something. Below, the list, fastest follow-ups first.",
  // 14
  "Last section: where to act. The green rate per repository, least green first. And findings that keep coming back: the same finding, on at least three merge requests.",
  // 15
  "A finding that keeps coming back is the raw material of a rule. “Make it a rule” opens the form already filled in: the text, and the path deduced from the files involved.",
  // 16
  "All these numbers follow the filter at the top. Pick a repository: the cards are recomputed for it alone.",
  // 17
  "Last sub-tab: Cost. The pie chart shows where the tokens go, by type of call: sessions, code, reviews, explorations. Next to it, the average cost of a reviewed merge request.",
  // 18
  "Then the five most expensive sessions, and the five most expensive reviews. A prompt that makes the agent read three repositories for nothing shows up here. Each review opens its report.",
  // 19
  "Finally, what goes in versus what comes back. A normal ratio is around three. If it takes off, a template is too long: it is not an unavoidable expense.",
  // 20
  "To explore these charts on fictional data: npx mergerie demo.",
];
export const NARRATION = process.env.LANGUE === 'en' ? NARRATION_EN : NARRATION_FR;
