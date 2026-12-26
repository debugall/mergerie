/* La narration du film « Session d'équipe », une chaîne par étape : la Nième est dite pendant le Nième `dit()` de
   `parcours.mjs`, qui s'arrête si le compte ne tombe pas juste. Texte ÉCRIT : la prononciation se règle dans
   `../prononciation.py` (règles FR_NEURONAL), jamais ici. */
export const NARRATION = [
  // 0 — Léa, le ticket
  "Dans une équipe, un agent IA se lance souvent seul, chacun dans son coin. Mergerie propose autre chose : la session d'équipe. Voici Léa, Claire et Ali. Chacun a Mergerie sur son poste. Ce matin, un ticket arrive chez Léa : plafonner les remises commerciales.",
  // 1 — Faire coder l'IA → la fenêtre
  "Léa clique sur « Faire coder l'IA ». Le prompt est repris du ticket, la branche est déjà nommée. Elle donne un nom à la session.",
  // 2 — plan d'abord
  "Elle demande à l'agent de proposer un plan avant de coder.",
  // 3 — en discuter
  "Et surtout, elle coche : en discuter avec l'équipe avant de lancer. Le sujet touche la finance et des factures existantes. Elle ne veut pas décider seule.",
  // 4 — la carte et son fil
  "La session est créée, partagée, mais rien ne démarre. Sur sa carte, une discussion s'ouvre avec Claire et Ali. Zéro accord sur deux : l'agent attend.",
  // 5 — chez Claire
  "Chez Claire, la session de Léa est arrivée toute seule, par le dépôt de données que l'équipe partage. Elle lit le prompt, et elle voit ce qui manque.",
  // 6 — Claire écrit
  "Claire connaît les règles de la finance. Elle l'écrit dans le fil : le plafond dépend du pays.",
  // 7 — chez Ali : l'avis de l'IA
  "Ali, lui, se pose une question d'architecture. Plutôt que de deviner, il demande l'avis de l'IA, depuis son poste, avec son propre agent.",
  // 8 — l'avis arrive
  "La réponse entre dans le fil, signée : IA, à la demande d'Ali. Toute l'équipe la lira. Et un avis d'IA ne vaut l'accord de personne.",
  // 9 — Léa lit et modifie le prompt
  "De retour chez Léa. Les deux messages sont là. Elle ouvre sa session et complète le prompt : le plafond par pays, en configuration.",
  // 10 — le fil note le changement
  "Le fil le note : Léa a modifié le prompt. Chacun sait sur quelle version il se prononce.",
  // 11 — Claire d'accord
  "Claire relit, et donne son accord d'un clic.",
  // 12 — Ali d'accord
  "Ali aussi.",
  // 13 — Léa lance
  "Deux accords sur deux. Mais un accord ne lance rien : la session reste pilotée par une seule personne. C'est Léa qui lance.",
  // 14 — le plan
  "L'agent travaille sur le poste de Léa, et rend son plan. La session passe à l'étape « Plan ».",
  // 15 — demander l'avis de l'équipe
  "Avant d'approuver, Léa demande l'avis de l'équipe, avec un mot : que pensez-vous du plan ?",
  // 16 — chez Ali : à faire
  "Chez Ali, la demande arrive dans ce qui l'attend. Il lit le plan, et voit un trou : les remises déjà accordées au-dessus du plafond.",
  // 17 — Léa reprend la remarque
  "Léa reprend la remarque d'Ali, telle quelle, dans son retour à l'agent. Un message n'est jamais une commande : il part parce que Léa l'envoie.",
  // 18 — plan révisé, approuvé
  "Le plan révisé prévoit la migration, par lots. Léa clôt sa demande d'avis, approuve le plan, et l'agent se met à coder.",
  // 19 — le code est là
  "Le code est commité sur la branche de travail, sur le poste de Léa. Rien n'est encore poussé.",
  // 20 — l'avis de l'IA sur le code
  "Avant d'aller plus loin, Léa demande à l'IA de relire : le code respecte-t-il le plan ? L'agent lit la branche de travail, en lecture seule.",
  // 21 — le verdict
  "Verdict : le code suit le plan, mais aucun test ne couvre le Portugal.",
  // 22 — le suivi
  "Léa reprend cet avis dans une demande de suivi. L'agent ajoute le test.",
  // 23 — push et merge request
  "Elle pousse la branche, puis ouvre la merge request. Le fil passe à l'étape « Merge request ».",
  // 24 — un dernier regard
  "Un dernier regard avant de merger ? Léa le demande à toute l'équipe.",
  // 25 — Claire répond
  "Chez Claire, la demande est là, dans ce qui l'attend. Elle relit la merge request, et répond dans le fil.",
  // 26 — merge
  "Tout le monde a répondu. Léa merge, sans quitter Mergerie : la merge request est fusionnée sur la forge.",
  // 27 — le fil se relit
  "Et le fil reste. Étape par étape : qui a dit quoi, ce que l'IA a répondu, ce qui est parti à l'agent. De simples fichiers, dans le dépôt git de l'équipe.",
  // 28 — fin
  "Un ticket, une session, un pilote, et toute l'équipe autour. C'est la session d'équipe de Mergerie.",
];
