/* La narration du film « Premier pas », une chaîne par étape : la Nième est dite pendant le Nième `dit()` de
   `parcours.mjs`, qui s'arrête si le compte ne tombe pas juste. Texte ÉCRIT : la prononciation se règle dans
   `../prononciation.py` et dans `PROPRES` de `synthese.py`, jamais ici.

   C'EST UN GUIDE, pas une bande-annonce : chaque phrase dit quoi faire, où cliquer, et ce qu'on doit voir ensuite. */
export const NARRATION = [
  // 0 — le carton d'ouverture : les prérequis et la commande
  "Tu veux essayer Mergerie ? Voici quoi faire au premier lancement. Il te faut un agent en ligne de commande, déjà connecté : Claude Code, ou Copilot. Ensuite, une seule commande : npx mergerie.",
  // 1 — l'écran d'accueil, la ligne de l'agent
  "Mergerie s'ouvre dans ton navigateur, sur l'onglet Reviews, avec l'assistant de démarrage. Regarde d'abord la ligne « L'agent IA ». Si elle est cochée, ton agent est trouvé. Sinon, règle-le dans Réglages, Session IA.",
  // 2 — le champ, coller un dépôt
  "Ensuite, le plus court, c'est le champ du haut. Tu y colles l'adresse d'un dépôt, d'un ticket ou d'une merge request. Commençons par un dépôt, puis clique sur « Commencer ».",
  // 3 — reconnu, le jeton et son lien
  "Mergerie reconnaît la forge et le projet, et te demande un jeton d'accès. Le lien « Créer le jeton » ouvre la bonne page de ta forge. Sur GitLab, coche les droits « api » et « read_repository ».",
  // 4 — coller le jeton, la question, lancer
  "Colle le jeton. La question est déjà écrite, tu peux la changer. Puis clique sur « Poser la question ». Le jeton est vérifié avant d'être enregistré.",
  // 5 — Dev IA, la carte
  "Tu arrives dans Dev IA, onglet Exploration. Ton agent lit le dépôt, sans rien modifier. Quand la carte passe à « terminée », clique sur « Voir la réponse ».",
  // 6 — la réponse ouverte
  "La réponse s'ouvre en plein écran. En haut, tu peux la copier, l'enregistrer dans une note, ou préparer une question de suivi.",
  // 7 — retour à l'assistant : les étapes cochées
  "Reviens sur Reviews. Dans l'assistant, la forge et le dépôt sont maintenant cochés. Tu n'as ouvert aucun écran de réglages.",
  // 8 — coller un ticket
  "Deuxième essai : colle l'adresse d'un ticket Jira. Mergerie demande ton e-mail et un jeton d'API, que tu crées depuis ton compte Atlassian.",
  // 9 — remplir, lancer
  "Remplis les deux, puis clique sur « Préparer le plan ».",
  // 10 — la session, arrêtée au plan
  "Une session de codage est créée, sur une branche au nom du ticket. Elle s'arrête à l'étape Plan : aucun fichier n'est encore modifié.",
  // 11 — lire le plan, puis décider
  "Clique sur « Lire le plan » : les fichiers, les étapes, les risques. Ensuite, deux choix sur la carte. Écrire tes retours et régénérer le plan, ou cliquer sur « Approuver et coder ».",
  // 12 — coller une merge request
  "Troisième essai : colle l'adresse d'une merge request, puis clique sur « Lancer la review ». Cette fois rien n'est demandé : la forge et le dépôt sont déjà connus.",
  // 13 — le rapport
  "Reste sur la page : le rapport s'ouvre tout seul quand il est prêt. Chaque constat a sa gravité, son fichier et sa ligne.",
  // 14 — quoi en faire
  "À partir de là, trois gestes. « Ouvrir le code » pour lire le diff. « Faire corriger le code par l'IA ». Ou « Merger ».",
  // 15 — la suite
  "Et pour la suite : « Chercher les nouvelles MR » remplit ta liste de reviews. Tes dépôts et tes jetons se retrouvent dans Réglages.",
  // 16 — le carton de fin
  "C'est tout pour un premier lancement. npx mergerie, et colle ton premier lien.",
];
