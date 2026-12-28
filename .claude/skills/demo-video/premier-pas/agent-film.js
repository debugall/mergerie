'use strict';
/* L'AGENT DU FILM « PREMIER PAS » — un programme scénarisé, lancé par Mergerie comme un vrai CLI d'IA (`agent_bin`,
   `-p <prompt>`), donc par le vrai chemin : politique, dossier de travail, sortie analysée. Il répond selon ce que
   le prompt demande : une review (bloc FINDINGS, au nonce du run), son contrôle (VERDICTS), un plan, une réponse.
   Rien d'intelligent ici : le film montre la prise en main, pas un modèle. */
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.AGENT_FILM_DIR;
const argv = process.argv.slice(2);
if (argv[0] === '--version') { process.stdout.write('agent-ia 1.0.0\n'); process.exit(0); }
if (argv[0] === '--help') { process.stdout.write('agent-ia : -p <prompt>\n'); process.exit(0); }
const i = argv.lastIndexOf('-p');
const prompt = i >= 0 ? String(argv[i + 1] || '') : '';

const nonceDe = (nom) => (prompt.match(new RegExp(`<<<${nom} (\\S+)`)) || [])[1];
const genre = prompt.startsWith('Maintenance du dépôt (réf. mergerie-') ? 'sonde'
  : nonceDe('FINDINGS') ? 'review'
    : nonceDe('VERDICTS') ? 'controle'
      : nonceDe('QUESTIONS') && !/PLAN/.test(prompt) ? 'code'
        : /rédige un PLAN/.test(prompt) ? 'plan'
          : 'reponse';
if (DIR) { try { fs.appendFileSync(path.join(DIR, 'appels.ndjson'), `${JSON.stringify({ genre, cwd: process.cwd(), prompt: prompt.slice(0, 8000) })}\n`); } catch { /* le journal ne fait pas échouer l'agent */ } }

const bloc = (nom, lignes) => { const n = nonceDe(nom); return [`<<<${nom} ${n}`, ...lignes, `${nom} ${n}>>>`].join('\n'); };

const REVIEW = () => [
  '# Review — FACT-471 Remise de fidélité',
  '',
  'La remise de fidélité est bien isolée et lisible. Deux points empêchent de fusionner en l’état : le cumul des remises n’est borné nulle part, et la nouvelle requête des clients fidèles est construite par concaténation.',
  '',
  bloc('FINDINGS', [
    'blocker | src/remise.js | 16 | Le cumul n’est pas plafonné : 15 ans d’ancienneté (75 %) et 30 % de remise commerciale donnent un taux de 105 %, donc un total NÉGATIF. Borner le taux cumulé avant de l’appliquer, et le tester.',
    'major | src/clients.js | 10 | Injection SQL : `commercial` est collé dans la requête. Passer par un paramètre, comme `trouverClient` juste au-dessus (`WHERE commercial = ?`).',
    'minor | src/remise.js | 11 | Un client sans `anciennete` donne `NaN`, qui traverse `Math.round` jusqu’à la facture. Prendre 0 par défaut.',
  ]),
].join('\n');

const CONTROLE = () => {
  const n = (prompt.match(/^\d+\. \[/gm) || []).length;
  return bloc('VERDICTS', Array.from({ length: n }, (_, k) => `${k + 1} | confirmed | vérifié dans le diff`));
};

const PLAN = [
  '# Plan — plafonner le cumul des remises à 40 %',
  '',
  '## Ce que j’ai lu',
  '- `src/remise.js` : `appliquerRemises` additionne la remise commerciale et la fidélité, sans borne.',
  '- `src/facture.js` : `totalHt` est le seul appelant.',
  '',
  '## Fichiers',
  '- `src/remise.js` : une constante `PLAFOND_CUMUL = 0.40` ; `appliquerRemises` borne le taux et rend aussi le taux appliqué.',
  '- `src/facture.js` : `totalHt` consigne sur la facture qu’un plafond a joué (`remisePlafonnee`).',
  '- `test/remise.test.js` : sous le plafond, au plafond, au-dessus (15 ans + 30 %).',
  '',
  '## Étapes',
  '1. Écrire le plafond et le brancher dans `appliquerRemises`.',
  '2. Faire remonter « plafonné » jusqu’à la facture.',
  '3. Couvrir les trois cas par les tests, et lancer `npm test`.',
  '',
  '## Risques',
  '- Les factures déjà émises au-dessus de 40 % : je n’y touche pas, je les liste dans le compte rendu.',
].join('\n');

const REPONSE = [
  '# L’architecture de `boutique/facturation`',
  '',
  'Un petit module Node, sans framework : quatre fichiers, un seul sens de dépendance.',
  '',
  '| Module | Rôle |',
  '|---|---|',
  '| `src/facture.js` | **le point d’entrée** : `totalHt(facture)` additionne les lignes et applique la remise |',
  '| `src/remise.js` | le calcul des remises — `appliquerRemise(montant, taux)` |',
  '| `src/tva.js` | la TVA par pays (`FR`, `PT`, `ES`), 20 % par défaut |',
  '| `src/clients.js` | la lecture des clients en base, requêtes paramétrées |',
  '',
  '**Par où commencer** : `src/facture.js`, vingt lignes, puis `src/remise.js` qu’il appelle. Les tests (`test/remise.test.js`, `npm test`) montrent l’usage attendu.',
  '',
  '**À savoir** : les montants sont arrondis au centime à chaque étape (`Math.round(x * 100) / 100`), jamais à la fin — c’est voulu, la facture doit se recalculer ligne à ligne.',
].join('\n');

const sortie = () => (genre === 'review' ? REVIEW() : genre === 'controle' ? CONTROLE() : genre === 'plan' ? PLAN : genre === 'sonde' ? 'ok' : REPONSE);

// Un agent ne répond pas dans la seconde : le film doit montrer l'attente — courte, c'est un film court.
setTimeout(() => { process.stdout.write(`${sortie()}\n`); }, Number(process.env.AGENT_FILM_DELAI || 2600));
