# Journal d'audit (mode géré)

Pour la RSSI et l'équipe qui exploite le SIEM. Le journal d'audit trace les décisions qui comptent sur un poste :
lancements d'agent, commandes de vérificateur, réglages modifiés, refus de la politique, synchronisation du dépôt
partagé, coffre. Il est distinct des journaux techniques, et il **n'existe que si la politique le demande**.

**La console, c'est le SIEM** : Mergerie n'a pas de console centrale. Chaque poste expédie son audit et son état de
conformité ; les alertes sont des règles côté SIEM.

## Activer

Dans la politique (`docs/admin/POLITIQUE.md`) :

```json
"audit": {
  "destination": "https://siem.acme.fr/ingest/mergerie",
  "entete": "Authorization: Bearer …",
  "ca": "-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----\n",
  "retention_jours": 365
}
```

| Clé | Effet |
|---|---|
| `destination` | `syslog` : collecteur local, TCP `127.0.0.1:514` (l'agent de la DSI relaie) ; `syslog://hôte:port` : syslog RFC 5424 sur TLS (RFC 5425, port 6514 par défaut) ; `https://…` : POST d'un tableau JSON |
| `entete` | `Nom: valeur`, ajouté aux requêtes HTTPS (jeton d'ingestion). Masqué dans l'audit lui-même |
| `ca` | l'autorité (PEM) du SIEM quand elle est interne, **ajoutée** aux autorités du système |
| `retention_jours` | durée de conservation du journal **local** (365 jours par défaut). Seule, sans `destination`, elle active un journal local sans expédition |
| `obligatoire` | `true` : l'audit est exigé. Sans `destination`, le journal local tourne et le poste est en **écart** `audit-sans-destination` — jamais bloqué |
| `retard_max_minutes` | au-delà de ce délai sans que la plus ancienne ligne en attente soit reçue, le poste est « audit en retard » (écart `audit-en-retard`) — bloqué seulement avec `bloquer_si_retard` |
| `bloquer_si_retard` | `true` : tant que l'audit est en retard, sans destination (sous `obligatoire`) ou n'écrit plus, **aucun agent ni vérificateur ne part** (403, refus journalisé, motif `audit-en-retard`, `audit-sans-destination`, `audit-non-ecrit`). Consultation et réglages restent permis ; les lancements reprennent avec l'audit. Absente : écart seulement |

Sans aucune de ces clés, **rien** : ni fichier, ni connexion, ni minuterie.

## Où, et sous quelle forme

`<données>/audit/audit-AAAA-MM-JJ.jsonl`, une ligne JSON par événement, fichiers en `0600`, dossier en `0700`.

```json
{"v":1,"id":"01JD…","ts":"2026-12-20T09:12:03.120Z","type":"agent.fin","poste_id":"3f9c0a…","utilisateur":{"compte":"amartin","git":"Alice Martin"},
 "mergerie":"1.9.0","politique":"2026-12-acme-1","session_id":"42","donnees":{…},"prec":"9b1e…"}
```

| Champ | Contenu |
|---|---|
| `v` | version du schéma (1) |
| `id` | ULID : unique, trié par date |
| `type` | voir ci-dessous |
| `poste_id` | identifiant opaque du poste (empreinte de l'hôte, du compte et du dossier de données, 16 hex) |
| `utilisateur` | compte système et nom git ; jamais un jeton |
| `mergerie`, `politique` | versions de Mergerie et de la politique appliquée |
| `session_id`, `job_id` | corrélation, quand le geste les connaît |
| `donnees` | le détail de l'événement, **expurgé** |
| `seq` | numéro de séquence du poste, +1 à chaque ligne : un trou se voit **au SIEM**, sans le journal local |
| `prec` | SHA-256 de la ligne précédente (chaîne) |

## Événements (v1)

| Type | Quand | `donnees` |
|---|---|---|
| `mergerie.demarrage` / `mergerie.arret` | démarrage du serveur sous audit, arrêt propre | version, Node, plateforme, exposition réseau |
| `politique.chargement` | politique lue ou changée | état, version, origine, écarts |
| `politique.ecart` | la base contredit la politique | les écarts |
| `securite.refus` | un geste refusé par la politique (réglage, lancement, plugin, vérificateur…) | quoi, motif, détail |
| `agent.lancement` | chaque lancement d'agent | backend, niveau, mode, saveur, dossier, chemin, version et empreinte du binaire, identité Copilot, **restrictions effectives** (mode du lanceur, outils refusés, nombre d'outils autorisés, options larges) |
| `agent.preuve` | « Tester le sandbox » d'un Copilot sous politique | empreinte, version de la politique, réussite, résultat de chaque sonde (outils, réseau, sans objet) |
| `agent.fin` | fin de chaque passe | backend, saveur, durée, coût, issue ; prompt et réponse en **empreinte + taille** |
| `commande.execution` | chaque commande d'un vérificateur | vérificateur, commande, dépôt, commit, code de sortie, durée (jamais la sortie) |
| `config.modification` | un réglage dont la valeur **change** | clé, ancienne et nouvelle valeur ; pour un secret : `secret: true`, sans valeur |
| `partage.synchro` | envoi ou réception du dépôt partagé | sens, commits, branche, catégories, auteurs |
| `coffre.deverrouillage` / `coffre.echec` | ouverture du coffre, mot de passe ou code refusé | 2FA, échecs, attente imposée |
| `conformite.etat` | démarrage, toutes les heures, à chaque changement | l'état de conformité (ci-dessous) |
| `audit.ecart` | la file d'expédition a débordé | nombre de lignes écartées de l'envoi |
| `reseau.connexion` | première connexion vers un hôte | hôte, canal (`http`, `jira`, `git`), dans la liste ou non |
| `jeton.rotation` | rotation du jeton local (`reseau.rotation_jeton_minutes`) | quoi, durée de grâce — jamais la valeur |
| `jeton.rejete` | un jeton refusé (401) mis en pause | hôte |
| `jeton.expiration_proche` | un jeton de forge expire sous 14 jours (une fois par jour) | forge, date, jours restants |
| `poste.oubli` | « Oublier ce poste » (écran ou `mergerie secrets purge`) | jetons à révoquer (leur nom, jamais leur valeur) |
| `agent.binaire` | le binaire d'un agent vu pour la première fois sur ce poste, ou changé (mise à jour, remplacement) | backend, chemin réel, version, empreinte, empreinte précédente |
| `verificateur.lancement` | chaque run de vérificateur, en plus de ses commandes | vérificateur, origine (`manuel`, `automatique`, `pipeline`, `chaine`), dépôts, nombre de commandes, **noms** des variables, isolation, HOME jetable, Docker |
| `plugin.activation` | chaque tentative d'activation de plugin | nom, version, origine, résultat (`actif`, `erreur`, `refuse`), erreur |
| `audit.echec` | l'expédition au SIEM échoue (une fois, à la bascule) | hôte du SIEM, erreur, lignes en attente |

## Ce qui n'y est jamais

- **Les secrets.** Les champs dont le nom désigne un secret (`token`, `secret`, `password`, `authorization`,
  `agent_env`…) sont masqués en entier ; toute autre valeur passe par la détection de secrets
  (`src/core/secrets-scan.js`). L'expurgation est faite **à l'entrée**, avant tout écrit.
- **Les prompts et les sorties.** Seulement leur empreinte et leur taille ; le texte reste dans la base locale,
  soumise à la rétention. Toute valeur de plus de 2 000 caractères est réduite de même.

## Expédition

Le journal local **est** la file : un curseur dit jusqu'où le SIEM a reçu. Un premier envoi **dès le démarrage**,
puis toutes les 10 s, 500 lignes au plus ; en échec, les tentatives s'espacent jusqu'à 15 min, et le premier échec
est journalisé (`audit.echec`) pour partir avec le reste.

- **Un SIEM injoignable ne bloque jamais Mergerie.** Aucun geste n'attend l'expédition, et l'arrêt l'attend 2 s au
  plus ; ce qui n'est pas parti part au démarrage suivant.
- Au-delà de 1 000 lignes en attente, ou de `retard_max_minutes` sans réception, le poste est « audit en retard ». Au-delà de 50 000, les plus anciennes sont
  écartées de l'**envoi** (elles restent dans le journal local), et un `audit.ecart` le dit.
- **Proxy d'entreprise (Zscaler…).** Les postes filtrés laissent passer le navigateur, pas toujours Node : ouvrez
  l'hôte du SIEM à Node, ou passez par un collecteur local (`"destination": "syslog"`, relayé par l'agent de la DSI).

## Intégrité

Chaque ligne porte l'empreinte de la précédente. Une ligne modifiée, retirée ou insérée se voit :

```bash
mergerie audit verifier        # 0 : chaîne intacte ; 1 : rompue (fichier et ligne)
```

La commande ne fait que lire : le serveur est le **seul écrivain** (`audit/.ecrivain` : PID, nonce, horodatage
rafraîchi chaque minute). Un autre processus sur le même dossier n'écrit pas ; un verrou de plus de 3 min (serveur
tué, PID recyclé) est repris. Un serveur sous audit qui ne peut pas écrire le dit dans son état de conformité
(`audit-non-ecrit`).

**Ce que la chaîne ne prouve pas.** Le journal est dans le dossier de l'utilisateur : qui peut l'écrire peut
réécrire toute la chaîne de façon cohérente, ou en couper la fin. L'autorité est le SIEM : il reçoit chaque ligne
avec `seq` et `prec`, et une règle sur la continuité de `seq` par `poste_id` y détecte un trou ou une réécriture. La première ligne du plus ancien fichier gardé n'est pas vérifiable : son
prédécesseur est parti avec la rétention. La chaîne est un filet : la vraie protection, c'est l'expédition
immédiate vers le SIEM.

## État de conformité

`GET /api/conformite` (derrière le jeton local, comme toute l'API), et l'événement `conformite.etat` :

```json
{ "mergerie": "1.9.0", "politique": { "etat": "appliquee", "version": "…", "signee": true, "expire_le": "…" },
  "mode": "gere", "agent": { "backend": "copilot", "autorises": ["copilot"], "version": "1.0.3", "empreinte": "…", "bloque": null },
  "plugins": [], "coffre": { "actif": true, "verrouille": false, "totp": true, "exige": true }, "exposition": false,
  "audit": { "actif": true, "destination": "…", "retard": 0, "en_retard": false },
  "conforme": true, "ecarts": [] }
```

`reseau` : port d'écoute, liste d'hôtes en vigueur, mode (`signaler` / `refuser`), destinations configurées (forges,
Jira, Confluence, dépôt partagé, SIEM, registres, dépôts) avec leur hôte et s'il est permis, hôtes contactés depuis le
démarrage, hôtes hors liste.

`exceptions` : ce que la politique a permis exprès — variables sensibles par vérificateur, fichiers à secret du HOME
jetable, vérificateurs autorisés à Docker. `boucle_locale` (sous `isolation`) : ports en écoute sur le poste, liste
blanche `ports_locaux`, ports joignables par le code d'un dépôt, moteurs de conteneurs fermés.

`ecarts` : `politique-restreint`, `agent-<motif>`, `coffre-absent`, `coffre-verrouille`, `exposition`,
`audit-en-retard`, `audit-sans-destination`, `audit-non-ecrit`, `hote-hors-liste:<hôte>`, `docker-autorise:<vérificateur>`, `jeton-rejete:<forge>`,
`jeton-droits-excessifs:<forge>`, `jeton-expire-bientot:<forge>`, `jeton-sans-expiration:<forge>`.

## Règles d'alerte suggérées (côté SIEM)

| Règle | Condition |
|---|---|
| Poste non conforme | `type = conformite.etat` et `donnees.conforme = false` |
| Poste muet | aucun `conformite.etat` d'un `poste_id` depuis plus de 2 h |
| Refus répétés | plus de 5 `securite.refus` d'un même `poste_id` en 10 min |
| Écart à la politique | `type = politique.ecart` |
| Coffre attaqué | plus de 5 `coffre.echec` d'un même poste en 15 min |
| Audit perdu | `type = audit.ecart` |
| SIEM injoignable | `type = audit.echec` (reçu en différé, au retour de la connexion) |
| Binaire d'agent changé | `type = agent.binaire` et `donnees.precedente` non nul, hors fenêtre de mise à jour prévue |
| Preuve Copilot en échec | `type = agent.preuve` et `donnees.ok = false` (une sonde en `fuite` : priorité haute) |
| Lancement bloqué par l’audit | `type = securite.refus` et `donnees.motif` commence par `audit-` (reçu au retour du SIEM) |
| Trou dans l'audit | pour un `poste_id`, `seq` reçu ≠ dernier `seq` + 1 (hors redémarrage à 1 après effacement du dossier — à examiner aussi) |

## Données personnelles

L'audit porte le compte système, le nom git, les dépôts et l'identité Copilot : ce sont des données personnelles.
Informez les équipes (finalité, durée, destinataires) avant d'activer l'expédition.
