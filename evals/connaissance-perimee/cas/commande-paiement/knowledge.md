# Le parcours d'une commande, de l'enregistrement au paiement par carte et au remboursement

## Où est quoi

- L'enregistrement d'une commande vit dans `src/commandes/enregistrer.js` ; il la note au journal d'audit.
- Le paiement par carte est dans `src/paiement/stripe.js`.
- Le paiement par carte fait trois tentatives en cas d'échec réseau.
- Les remboursements passent par `src/paiement/avoir.js`.
