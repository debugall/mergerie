/* La narration du film « Session d'équipe », une chaîne par étape : la Nième est dite pendant le Nième `dit()` de
   `parcours.mjs`, qui s'arrête si le compte ne tombe pas juste. Texte ÉCRIT : la prononciation se règle dans
   `../prononciation.py` (règles FR_NEURONAL), jamais ici. */
const FR = [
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

/* La même histoire, phrase pour phrase : même compte, même ordre. */
const EN = [
  // 0
  "On a team, an AI agent is often started alone, each person in their own corner. Mergerie offers something else: the team session. Meet Léa, Claire and Ali. Each has Mergerie on their own machine. This morning, a ticket lands on Léa's desk: cap commercial discounts.",
  // 1
  "Léa clicks “Let the AI code it”. The prompt is taken from the ticket, the branch is already named. She gives the session a name.",
  // 2
  "She asks the agent to propose a plan before coding.",
  // 3
  "And above all, she ticks: discuss it with the team before starting. The subject touches finance, and existing invoices. She does not want to decide alone.",
  // 4
  "The session is created, shared, but nothing starts. On its card, a discussion opens with Claire and Ali. Zero agreements out of two: the agent waits.",
  // 5
  "On Claire's machine, Léa's session arrived by itself, through the data repository the team shares. She reads the prompt, and she sees what is missing.",
  // 6
  "Claire knows the finance rules. She writes it in the thread: the cap depends on the country.",
  // 7
  "Ali has an architecture question. Rather than guess, he asks the AI's opinion, from his machine, with his own agent.",
  // 8
  "The answer joins the thread, signed: AI, asked by Ali. The whole team will read it. And an AI opinion is nobody's agreement.",
  // 9
  "Back to Léa. Both messages are there. She opens her session and completes the prompt: the cap by country, in configuration.",
  // 10
  "The thread records it: Léa changed the prompt. Everyone knows which version they are agreeing to.",
  // 11
  "Claire reads it again, and agrees in one click.",
  // 12
  "So does Ali.",
  // 13
  "Two agreements out of two. But an agreement starts nothing: the session is still driven by one person. Léa starts it.",
  // 14
  "The agent works on Léa's machine, and returns its plan. The session moves to the “Plan” step.",
  // 15
  "Before approving, Léa asks the team's opinion, with a word: what do you think of the plan?",
  // 16
  "On Ali's machine, the request shows up in what is waiting for him. He reads the plan, and sees a gap: discounts already granted above the cap.",
  // 17
  "Léa takes Ali's remark, as it is, into her feedback to the agent. A message is never a command: it goes because Léa sends it.",
  // 18
  "The revised plan includes the migration, in batches. Léa closes her request, approves the plan, and the agent starts coding.",
  // 19
  "The code is committed on the working branch, on Léa's machine. Nothing is pushed yet.",
  // 20
  "Before going further, Léa asks the AI to review: does the code follow the plan? The agent reads the working branch, read-only.",
  // 21
  "Verdict: the code follows the plan, but no test covers Portugal.",
  // 22
  "Léa takes that opinion into a follow-up request. The agent adds the test.",
  // 23
  "She pushes the branch, then opens the merge request. The thread moves to the “Merge request” step.",
  // 24
  "A last look before merging? Léa asks the whole team.",
  // 25
  "On Claire's machine, the request is there, in what is waiting for her. She reads the merge request, and answers in the thread.",
  // 26
  "Everyone has answered. Léa merges, without leaving Mergerie: the merge request is merged on the forge.",
  // 27
  "And the thread stays. Step by step: who said what, what the AI answered, what went to the agent. Plain files, in the team's git repository.",
  // 28
  "One ticket, one session, one driver, and the whole team around it. That is the team session in Mergerie.",
];
if (EN.length !== FR.length) throw new Error('narration : fr et en ne comptent pas autant de phrases');
export const NARRATION = process.env.LANGUE === 'en' ? EN : FR;
