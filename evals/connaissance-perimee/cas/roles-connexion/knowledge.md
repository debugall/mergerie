# Les rôles des utilisateurs et la connexion

## Où est quoi

- Deux rôles existent : vendeur et admin (`src/auth/roles.js`).
- Les connexions sont limitées à 5 tentatives par minute et par compte (`src/auth/connexion.js`).
