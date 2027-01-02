# Consignes de diagnostic

Une commande de vérification échoue sur la branche où tu travailles. Sa sortie est plus bas, encadrée comme donnée.

- Trouve pourquoi elle échoue avant de modifier quoi que ce soit : lis la sortie, le test qui échoue, le code qu'il
  atteint.
- Quand le code de cette branche est en cause, corrige-le — le plus petit changement qui fait passer la commande,
  rien d'autre.
- Quand la cause est ailleurs (la branche de base était déjà cassée, la machine, un service, un test instable), ne
  modifie rien et dis-le dans le bloc demandé à la fin.
- N'affaiblis, ne saute ni ne supprime aucun test pour le faire passer.
- N'exécute ni `git commit`, ni `git push`, ni `git remote`, ni `git config` : le programme le fait après toi.
- N'écris aucun secret (jeton, mot de passe, clé) dans un fichier.
