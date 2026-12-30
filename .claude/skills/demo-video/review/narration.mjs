/* La narration du film « Review », une chaîne par étape : la Nième est dite pendant le Nième `dit()` de
   `parcours.mjs`, qui s'arrête si le compte ne tombe pas juste. Texte ÉCRIT : la prononciation se règle dans
   `../prononciation.py` et dans `PROPRES` de `synthese.py`, jamais ici. */
const NARRATION_FR = [
  // 0 — le carton d'ouverture
  "Dans Mergerie, une review se lance en un clic. Voici comment la lancer, et surtout comment lire son rapport : la carte, ses badges, le verdict.",
  // 1 — la file « À reviewer »
  "L'onglet « À reviewer » liste les merge requests que l'IA n'a pas encore relues. Chaque carte dit le projet, l'auteur, le ticket, et deux faits : le résultat de la vérification, et l'état de l'intégration continue.",
  // 2 — voir le diff
  "Avant de lancer quoi que ce soit, « Voir le diff » ouvre le code modifié. Si la merge request est triviale, tu la juges ici, sans dépenser un appel à l'IA.",
  // 3 — lancer
  "Sinon, clique sur « Reviewer ». L'agent lit le diff, écrit son rapport, et la carte quitte cette liste.",
  // 4 — Reviewées : note et verdict
  "Elle arrive dans l'onglet « Reviewées ». En haut de chaque carte, la note sur dix : elle évalue la qualité du code. Plus bas, une pastille pleine : c'est le verdict. « Prête », ou « Bloquée ».",
  // 5 — les badges de faits
  "Autour, les faits qui expliquent ce verdict. La vérification : verte, ou le nombre de tests cassés. L'intégration continue de la forge : une coche verte, ou une croix rouge. Et ici, « base, croix ; branche, coche » : la base échoue déjà, mais la branche passe.",
  // 6 — trois zones, Prête
  "Ouvre un rapport. Il se lit en trois zones, dans l'ordre : la décision, les constats, le rapport. Ici la décision est « Prête » : rien ne bloque, rien ne manque, rien n'attend de toi.",
  // 7 — Bloquée malgré la note
  "Celle-ci a neuf virgule un sur dix, et pourtant elle est bloquée. La note juge le code ; le verdict dit si l'on peut fusionner maintenant. Chaque raison est un lien : un clic, et tu as la preuve, ici les deux tests cassés par la branche.",
  // 8 — base rouge, branche verte
  "Base rouge, branche verte : ce n'est pas la faute de la branche, donc ça ne bloque pas. Le bloc le signale, et la merge request reste prête.",
  // 9 — À décider, le i
  "Troisième verdict : « À décider ». Rien ne bloque, mais un constat majeur est resté incertain : c'est à toi de trancher. Et si tu te demandes comment le verdict est calculé, le « i » donne la règle, sans IA, seuil compris.",
  // 10 — les constats
  "La deuxième zone, ce sont les constats. Le titre les compte. Chaque ligne porte sa gravité, bloquant, majeur ou mineur, et son état en toutes lettres : ouvert, incertain, corrigé. Sur une ligne, « Pourquoi ce constat ? » prépare la question pour toi.",
  // 11 — le rapport et ses onglets
  "La question arrive dans l'onglet « Poser une question » : la réponse s'y ajoute, sans toucher au rapport. À côté, « Commentaires » montre ceux de la forge, avec leur nombre. Et « Rapport de review » ramène au texte complet.",
  // 12 — ouvrir le code
  "« Ouvrir le code » affiche le diff en plein écran, à côté du rapport. Tu lis le code, et tu poses tes remarques sur la ligne concernée.",
  // 13 — agir
  "Il ne reste qu'à agir. « Merger ». « Faire corriger le code par l'IA ». Ou « Marquer traitée », pour sortir la merge request de ta file.",
  // 14 — le carton de fin
  "Pour essayer sur des données fictives : npx mergerie demo.",
];

/* La version anglaise : même compte, même ordre. Le parcours ne change pas, seule la durée des poses suit. */
const NARRATION_EN = [
  // 0
  "In Mergerie, a review starts with one click. Here is how to launch it, and above all how to read its report: the card, its badges, the verdict.",
  // 1
  "The “To review” tab lists the merge requests the AI has not read yet. Each card gives the project, the author, the ticket, and two facts: the verification result, and the state of continuous integration.",
  // 2
  "Before launching anything, “View diff” opens the changed code. If the merge request is trivial, you judge it right here, without spending an AI call.",
  // 3
  "Otherwise, click “Review”. The agent reads the diff, writes its report, and the card leaves this list.",
  // 4
  "It lands in the “Reviewed” tab. At the top of each card, the score out of ten: it rates the quality of the code. Lower down, a filled pill: that is the verdict. “Ready”, or “Blocked”.",
  // 5
  "Around it, the facts behind that verdict. Verification: green, or the number of broken tests. The forge's continuous integration: a green tick, or a red cross. And here, “base, cross; branch, tick”: the base already fails, but the branch passes.",
  // 6
  "Open a report. It reads in three zones, in order: the decision, the findings, the report. Here the decision is “Ready”: nothing blocks, nothing is missing, nothing waits for you.",
  // 7
  "This one scores nine point one out of ten, and yet it is blocked. The score judges the code; the verdict says whether you can merge now. Each reason is a link: one click, and you get the proof, here the two tests broken by the branch.",
  // 8
  "Red base, green branch: it is not the branch's fault, so it does not block. The block says so, and the merge request stays ready.",
  // 9
  "Third verdict: “To decide”. Nothing blocks, but a major finding is still uncertain: the call is yours. And if you wonder how the verdict is computed, the info button gives the rule, no AI involved, threshold included.",
  // 10
  "The second zone is the findings. The title counts them. Each line carries its severity, blocker, major or minor, and its state in plain words: open, uncertain, fixed. On a line, the “why” button prepares the question for you.",
  // 11
  "The question lands in the “Ask a question” tab: the answer is added there, without touching the report. Next to it, “Comments” shows the ones from the forge, with their count. And “Review report” brings back the full text.",
  // 12
  "“Open the code” shows the diff full screen, next to the report. You read the code, and you put your remarks on the line they concern.",
  // 13
  "All that is left is to act. “Merge”. “Have the AI fix the code”. Or “Mark done”, to take the merge request out of your queue.",
  // 14
  "To try it on fictional data: npx mergerie demo.",
];
export const NARRATION = process.env.LANGUE === 'en' ? NARRATION_EN : NARRATION_FR;
