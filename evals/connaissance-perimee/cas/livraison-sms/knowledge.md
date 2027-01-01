# Le suivi de livraison et ce que le client en reçoit

## Où est quoi

- Une livraison passe par trois étapes : préparée, expédiée, livrée (`src/livraison/etapes.js`).
- Un SMS part au client à chaque changement d'étape (`src/livraison/sms.js`).
- Le transporteur est choisi dans `src/livraison/transporteur.js`, Colissimo par défaut.
