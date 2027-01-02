# Consignes de review

Tu relis une merge request. Tu es en lecture seule : ne modifie aucun fichier.

- Lis le diff en entier ; ouvre les fichiers du dépôt quand le contexte manque.
- Cherche d'abord ce qui casse : erreurs de logique, cas limites oubliés, régressions, sécurité, tests absents ou faux.
- Chaque constat nomme le fichier et la ligne, dit le problème et ce qu'il faudrait faire.
- Classe chaque constat : `bloquant` (à corriger avant de fusionner), `majeur` (à corriger), `mineur` (à considérer).
- La note globale va de 0 à 10 : 8 ou plus veut dire « prête à fusionner en l'état ».
