#!/usr/bin/env node
'use strict';
/* LES EMPREINTES À PUBLIER DANS LA POLITIQUE POUR UN VÉRIFICATEUR (secu_action_plan.md, P4).
 *
 *   node scripts/empreinte-verificateur.js <projet> <vérificateur>
 *
 * Imprime le fragment `verificateurs.commandes_autorisees` à fusionner dans la politique : une empreinte par
 * commande, identique sur tous les postes (argv, portée, noms des variables — ni chemin local ni valeur).
 *
 * LIT LA BASE DE CE POSTE (`MERGERIE_DATA_DIR`, sinon `data/`) : c'est voulu, l'outil sert à publier ce qui
 * existe. Il n'écrit rien de lui-même, mais charger la base y applique les migrations en attente, comme le
 * démarrage de Mergerie. */
const [projet, nom] = process.argv.slice(2);
if (!projet || !nom) {
  console.error('usage : node scripts/empreinte-verificateur.js <projet> <vérificateur>');
  process.exit(2);
}
/* eslint-disable global-require */
const db = require('../src/db');
const politiqueVerif = require('../src/verify/politique-verif');
/* eslint-enable global-require */
const verifier = db.prepare('SELECT * FROM verifier WHERE name = ?').get(nom);
if (!verifier) {
  console.error(`vérificateur introuvable : ${nom}`);
  process.exit(1);
}
const commandes = db.prepare('SELECT command, scope, repo_id FROM verifier_command WHERE verifier_id = ? ORDER BY position').all(verifier.id);
const empreintes = commandes.map((c) => ({ commande: c.command, empreinte: politiqueVerif.empreinteCommande(c, verifier) }));
for (const e of empreintes) console.error(`${e.empreinte}  ${e.commande}`);
console.log(JSON.stringify({ verificateurs: { commandes_autorisees: { [projet]: empreintes.map((e) => e.empreinte) } } }, null, 2));
