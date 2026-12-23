# Plugins embarqués et plugins tiers

> English version: [en/COMMUNITY.md](./en/COMMUNITY.md)

Rien n'est téléchargé automatiquement, et Mergerie ne vérifie pas le code d'un plugin : lisez-le
avant de l'activer.

## Embarqués (livrés avec Mergerie)

| Plugin | Rôle | Permissions | apiVersion |
|---|---|---|---|
| `hello` (`plugins/hello/`, désactivé d'office) | le plugin minimal produit par le générateur : journalise les événements, expose un réglage | events, settings, db, http, ui.tab | 1 |

## Tiers

Un plugin tiers vit dans son propre dépôt git et s'installe depuis *Réglages → Plugins* par son
adresse. Mergerie n'en tient pas de liste : pour faire connaître le vôtre, voir
[PUBLISHING.md](./PUBLISHING.md#faire-connaître-son-plugin).
