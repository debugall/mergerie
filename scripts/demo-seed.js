#!/usr/bin/env node
'use strict';
/* Sème une base de démonstration réaliste dans `data-demo/`, pour `npm run demo`.
   But : qu'un visiteur du dépôt voie l'outil VIVANT en 30 s, sans GitLab ni token.

   Isolé de la vraie base : on pose MERGERIE_DATA_DIR AVANT de charger db/paths — `data-demo/`
   à côté du dépôt par défaut, ou le dossier déjà donné par la variable (c'est ainsi que
   `npx mergerie demo` sème dans `~/.mergerie/demo`, le paquet vivant dans un cache) — et on
   efface le dossier à chaque exécution (démo repeatable, jamais de résidu). */

const path = require('path');
const fs = require('fs');

const DEMO_DIR = process.env.MERGERIE_DATA_DIR
  ? path.resolve(process.env.MERGERIE_DATA_DIR)
  : path.resolve(__dirname, '..', 'data-demo');
process.env.MERGERIE_DATA_DIR = DEMO_DIR;
fs.rmSync(DEMO_DIR, { recursive: true, force: true }); // repart d'une base propre

const db = require('../src/db');
const { DATA_DIR, REVIEWS_DIR, TASKS_DIR, ensureDir, slugify, initDirs } = require('../src/core/paths');
/* LE MÊME DIFF DES DEUX CÔTÉS. L'aperçu d'une carte lit `demo-diff.js` en direct, mais la vue
   plein écran d'un rapport relit le `diff.patch` écrit ici : deux diffs différents pour une
   même merge request donnaient un fichier « non modifié » dans le viewer, donc pas de lignes
   numérotées — et les commentaires en attente, qui s'accrochent à une ligne, disparaissaient. */
const { diffPour } = require('../src/demo/diff');
const agentpassDemo = require('../src/agent/pass');
initDirs();

/* LA LANGUE DU JEU DE DÉMO SE CHOISIT AU SEMIS. Ce que ce script écrit est du contenu — titres de merge
   requests, rapports, sessions, notes — posé en base UNE fois : il ne peut pas suivre l'écran comme le font
   les réponses simulées de `src/demo/`. `MERGERIE_DEMO_LANG=en` (ou `mergerie demo --lang en`) le sème en
   anglais ; changer de langue ensuite à l'écran traduit l'interface, pas ces lignes — il faut re-semer.
   Chaque texte porte ses deux versions côte à côte : `L('français', 'English')`. La langue est aussi posée
   dans la configuration AVANT tout le reste : les agents livrés, les prompts par défaut et les modules de
   `src/demo/` appelés d'ici (cartes de processus, lancements de pipeline) s'écrivent alors dans la même. */
const LANGUE = process.env.MERGERIE_DEMO_LANG === 'en' ? 'en' : 'fr';
const L = (fr, en) => (LANGUE === 'en' ? en : fr);
require('../src/data/config').updateConfig({ language: LANGUE });
require('../src/core/i18n').setLang(LANGUE);

/* Un PNG uni, fabriqué à la main : la démo a besoin d'une image, pas d'un binaire versionné.
   Un PNG = signature + IHDR + IDAT (zlib) + IEND, chaque bloc préfixé de sa taille et suivi
   de son CRC32 — c'est tout ce que réclame le format pour une image sans transparence. */
function pngUni(w, h, [r, v, b]) {
  const zlib = require('zlib');
  const brut = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const ligne = y * (w * 3 + 1);
    brut[ligne] = 0;                                  // filtre « aucun »
    for (let x = 0; x < w; x += 1) {
      brut[ligne + 1 + x * 3] = r; brut[ligne + 2 + x * 3] = v; brut[ligne + 3 + x * 3] = b;
    }
  }
  const crcTable = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const octet of buf) c = crcTable[(c ^ octet) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const bloc = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;   // 8 bits, RVB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloc('IHDR', ihdr), bloc('IDAT', zlib.deflateSync(brut)), bloc('IEND', Buffer.alloc(0)),
  ]);
}

const day = 86400000;
const iso = (daysAgo, h = 10) => new Date(Date.now() - daysAgo * day + h * 3600000 - 30 * day).toISOString();
// (les dates s'étalent sur ~8 semaines pour peupler courbes hebdo et tendances)
const at = (daysAgo) => new Date(Date.now() - daysAgo * day).toISOString();

const AUTHORS = ['amady', 'lina', 'karim', 'sofia', 'noah'];
// La démo mélange les deux forges : les badges GitLab/GitHub sont ainsi visibles
// sans aucune configuration, comme dans une installation réelle multi-forge.
/* `fetch_mrs: 0` sur un dépôt : la démo doit MONTRER qu'on peut cesser de ramener les MR
   d'un dépôt sans le désactiver. Ses MR déjà semées restent dans la file — c'est exactement
   le comportement réel, et c'est ce qui rend la case compréhensible. */
/* UN DÉPÔT GIT RÉEL DANS LE DÉCOR.
 *
 * `main` et `feature/remise-fidelite` modifient la MÊME ligne du même fichier : le merge de
 * l'une dans l'autre s'arrête sur un conflit, et l'écran de résolution a quelque chose à
 * montrer. Le conflit porte sur du code lisible en trois secondes — un taux de remise —, parce
 * qu'une démonstration de résolution de conflit ne doit pas d'abord demander de comprendre le
 * code.
 *
 * Le dépôt est un `--bare` : c'est ce que l'application clone. Il est refait à chaque semis,
 * comme le reste du décor. */
const DEPOT_LOCAL = path.join(DEMO_DIR, 'depots', 'tarification.git');

function depotLocalDeDemo() {
  const { execFileSync } = require('child_process');
  const travail = path.join(DEMO_DIR, 'depots', 'tarification-travail');
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' });
  ensureDir(path.dirname(DEPOT_LOCAL));
  fs.mkdirSync(DEPOT_LOCAL, { recursive: true });
  fs.mkdirSync(travail, { recursive: true });
  g(DEPOT_LOCAL, 'init', '-q', '--bare', '-b', 'main', '.');
  g(travail, 'init', '-q', '-b', 'main', '.');
  /* Identité posée sur CE dépôt : la machine qui joue la démo n'a pas forcément de
     `user.email` global, et `git commit` refuserait. */
  g(travail, 'config', 'user.email', 'demo@mergerie.local');
  g(travail, 'config', 'user.name', L('Démo Mergerie', 'Mergerie Demo'));
  g(travail, 'remote', 'add', 'origin', DEPOT_LOCAL);

  const tarif = (remise, note) => `// Tarification des abonnements\n`
    + `const REMISE_FIDELITE = ${remise};   // ${note}\n`
    + `\nfunction prixAnnuel(base, anciennete) {\n`
    + `  const remise = anciennete >= 2 ? REMISE_FIDELITE : 0;\n`
    + `  return Math.round(base * 12 * (1 - remise));\n`
    + `}\n\nmodule.exports = { prixAnnuel, REMISE_FIDELITE };\n`;

  fs.writeFileSync(path.join(travail, 'tarification.js'), tarif('0.05', 'remise fidélité : 5 %'));
  fs.writeFileSync(path.join(travail, 'README.md'), L('# Tarification\n\nLe calcul des prix d’abonnement.\n', '# Pricing\n\nSubscription price calculation.\n'));
  g(travail, 'add', '-A'); g(travail, 'commit', '-qm', L('tarification : calcul du prix annuel', 'pricing: annual price calculation'));
  g(travail, 'push', '-q', '-u', 'origin', 'main');

  // La branche : la remise passe à 10 %, et un plafond apparaît.
  g(travail, 'checkout', '-q', '-b', 'feature/remise-fidelite');
  fs.writeFileSync(path.join(travail, 'tarification.js'),
    tarif('0.10', 'remise fidélité : 10 % à partir de 2 ans'));
  fs.writeFileSync(path.join(travail, 'plafond.js'),
    '// Plafond de remise, ajouté par la branche\nmodule.exports = { PLAFOND: 200 };\n');
  g(travail, 'add', '-A'); g(travail, 'commit', '-qm', L('remise fidélité portée à 10 %', 'loyalty discount raised to 10%'));
  g(travail, 'push', '-q', '-u', 'origin', 'feature/remise-fidelite');

  // Pendant ce temps, `main` a bougé sur LA MÊME LIGNE : voilà le conflit.
  g(travail, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(travail, 'tarification.js'),
    tarif('0.07', 'remise fidélité : 7 % (décision du comité tarifaire)'));
  g(travail, 'add', '-A'); g(travail, 'commit', '-qm', L('remise fidélité portée à 7 %', 'loyalty discount raised to 7%'));
  g(travail, 'push', '-q', 'origin', 'main');
  fs.rmSync(travail, { recursive: true, force: true });   // seul le bare sert ensuite
}

depotLocalDeDemo();

/* LA COPIE DE TRAVAIL DE « boutique-api », pour Git → Dépôt local. En démo, les répertoires
 * locaux sont fictifs (`/home/moi/dev`) ; ce projet-là a pourtant une VRAIE copie, sous
 * `<données>/poste/`, pour que l'écran se manipule pour de bon : un historique de quelques
 * jours, deux commits pas encore poussés, deux stashs, et du travail en cours de chaque
 * nature — modifié, indexé, supprimé, jamais suivi. Son remote est un dépôt nu voisin : pousser
 * y fonctionne. */
function posteDeDemo() {
  const { execFileSync } = require('child_process');
  const nu = path.join(DEMO_DIR, 'depots', 'boutique-api.git');
  const w = path.join(DEMO_DIR, 'poste', 'boutique-api');
  fs.mkdirSync(nu, { recursive: true });
  fs.mkdirSync(w, { recursive: true });
  const jour = (j, h) => new Date(Date.now() - j * 86400000 - h * 3600000).toISOString();
  const g = (env, ...a) => execFileSync('git', a, { cwd: w, stdio: 'pipe', env: { ...process.env, ...env } });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', '.'], { cwd: nu, stdio: 'pipe' });
  g({}, 'init', '-q', '-b', 'main', '.');
  g({}, 'config', 'user.email', 'moi@boutique.demo');
  g({}, 'config', 'user.name', 'Moi');
  g({}, 'remote', 'add', 'origin', nu);
  const ecrire = (rel, txt) => { fs.mkdirSync(path.dirname(path.join(w, rel)), { recursive: true }); fs.writeFileSync(path.join(w, rel), txt); };
  const commit = (msg, auteur, j, h) => {
    const [nom, mail] = auteur;
    const env = { GIT_AUTHOR_NAME: nom, GIT_AUTHOR_EMAIL: mail, GIT_AUTHOR_DATE: jour(j, h), GIT_COMMITTER_DATE: jour(j, h) };
    g(env, 'add', '-A');
    g(env, 'commit', '-qm', msg);
  };
  const LINA = ['Lina Roux', 'lina@boutique.demo'];
  const KARIM = ['Karim Belkacem', 'karim@boutique.demo'];
  const MOI = ['Moi', 'moi@boutique.demo'];
  const panier = (lignes) => `// Panier : lignes, total, remise\n${lignes.join('\n')}\n\nmodule.exports = { total };\n`;

  ecrire('README.md', L('# boutique-api\n\nL’API de la boutique : catalogue, panier, commandes.\n', '# boutique-api\n\nThe shop API: catalogue, cart, orders.\n'));
  ecrire('package.json', '{\n  "name": "boutique-api",\n  "version": "1.4.0",\n  "main": "src/index.js"\n}\n');
  ecrire('src/index.js', "const panier = require('./panier');\nconst catalogue = require('./catalogue');\n\nmodule.exports = { panier, catalogue };\n");
  ecrire('src/catalogue.js', "const PRODUITS = [\n  { id: 1, nom: 'Carnet', prix: 4.5 },\n  { id: 2, nom: 'Stylo', prix: 1.2 },\n];\n\nmodule.exports = { PRODUITS };\n");
  ecrire('src/panier.js', panier(['function total(lignes) {', '  return lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '}']));
  ecrire('src/ancien-export.js', "// Export CSV des paniers — remplacé par l'API commandes.\nmodule.exports = () => '';\n");
  commit(L('catalogue et panier : première version', 'catalogue and cart: first version'), LINA, 9, 3);
  ecrire('src/catalogue.js', "const PRODUITS = [\n  { id: 1, nom: 'Carnet', prix: 4.5 },\n  { id: 2, nom: 'Stylo', prix: 1.2 },\n  { id: 3, nom: 'Agenda 2027', prix: 12 },\n];\n\nmodule.exports = { PRODUITS };\n");
  commit(L('catalogue : agenda 2027', 'catalogue: 2027 diary'), KARIM, 7, 5);
  ecrire('src/commandes.js', "// Commandes : création et suivi\nfunction creer(panier) {\n  return { id: Date.now(), lignes: panier, statut: 'nouvelle' };\n}\n\nmodule.exports = { creer };\n");
  commit(L('commandes : création d’une commande depuis le panier', 'orders: create an order from the cart'), LINA, 5, 2);
  // Des versions, pour la Chronologie : un tag annoté par release, poussé avec main.
  g({ GIT_COMMITTER_DATE: jour(5, 1) }, 'tag', '-a', 'v1.3.0', '-m', L('Release 1.3 — commandes', 'Release 1.3 — orders'));
  ecrire('src/panier.js', panier(['function total(lignes) {', '  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '  return Math.round(brut * 100) / 100;', '}']));
  commit(L('panier : total arrondi au centime', 'cart: total rounded to the cent'), KARIM, 3, 6);
  g({ GIT_COMMITTER_DATE: jour(3, 5) }, 'tag', '-a', 'v1.4.0', '-m', L('Release 1.4 — total arrondi', 'Release 1.4 — rounded total'));
  /* Un sous-module, pour l'onglet Sous-modules : le SDK de paiement, enregistré sur v2.0.0 alors que v2.1.0 et un
     commit de plus sont sortis — « Dernier tag » et « Dernier commit de main » ont de quoi faire. */
  const sdk = path.join(DEMO_DIR, 'depots', 'paiement-sdk');
  fs.mkdirSync(sdk, { recursive: true });
  const s = (env, ...a) => execFileSync('git', a, { cwd: sdk, stdio: 'pipe', env: { ...process.env, ...env } });
  s({}, 'init', '-q', '-b', 'main', '.');
  [['v2.0.0', L('paiement : carte bancaire', 'payment: bank card'), 12], ['v2.1.0', L('paiement : 3-D Secure 2', 'payment: 3-D Secure 2'), 6], [null, L('paiement : délai de réponse configurable', 'payment: configurable response timeout'), 2]].forEach(([tag, msg, j]) => {
    const env = { GIT_AUTHOR_NAME: L('Équipe paiement', 'Payments team'), GIT_AUTHOR_EMAIL: 'paiement@boutique.demo', GIT_COMMITTER_NAME: L('Équipe paiement', 'Payments team'), GIT_COMMITTER_EMAIL: 'paiement@boutique.demo', GIT_AUTHOR_DATE: jour(j, 0), GIT_COMMITTER_DATE: jour(j, 0) };
    fs.writeFileSync(path.join(sdk, 'index.js'), `// SDK de paiement\nmodule.exports = { version: '${tag || 'main'}' };\n`);
    s(env, 'add', '-A'); s(env, 'commit', '-qm', msg);
    if (tag) s(env, 'tag', '-a', tag, '-m', `SDK ${tag}`);
  });
  g({}, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sdk, 'vendor/paiement-sdk');
  execFileSync('git', ['checkout', '-q', 'v2.0.0'], { cwd: path.join(w, 'vendor/paiement-sdk'), stdio: 'pipe' });
  commit(L('vendor : SDK de paiement en sous-module (v2.0.0)', 'vendor: payment SDK as a submodule (v2.0.0)'), KARIM, 3, 4);
  g({}, 'push', '-q', '-u', 'origin', 'main', '--follow-tags');
  // De quoi changer de branche : une locale, et une distante qu'on n'a pas encore chez soi.
  g({}, 'branch', 'correctif/tva');
  // …et un tag jamais poussé : « Actualiser depuis origin » le nomme avant de le retirer.
  g({}, 'tag', 'essai-tva', 'correctif/tva');
  g({}, 'push', '-q', 'origin', 'HEAD:refs/heads/feature/paiement');
  g({}, 'fetch', '-q', 'origin');
  // Deux commits locaux, pas encore poussés.
  ecrire('src/commandes.js', "// Commandes : création et suivi\nfunction creer(panier) {\n  return { id: Date.now(), lignes: panier, statut: 'nouvelle' };\n}\n\nfunction annuler(commande) {\n  return { ...commande, statut: 'annulée' };\n}\n\nmodule.exports = { creer, annuler };\n");
  commit(L('commandes : annulation', 'orders: cancellation'), MOI, 1, 4);
  ecrire('README.md', L('# boutique-api\n\nL’API de la boutique : catalogue, panier, commandes.\n\n## Lancer\n\n    npm start\n', '# boutique-api\n\nThe shop API: catalogue, cart, orders.\n\n## Run\n\n    npm start\n'));
  commit(L('readme : comment lancer', 'readme: how to run'), MOI, 0, 5);

  // Deux stashs : une piste abandonnée, puis une idée mise de côté avec un fichier nouveau.
  ecrire('src/catalogue.js', fs.readFileSync(path.join(w, 'src/catalogue.js'), 'utf8').replace("prix: 12 }", "prix: 12, stock: 40 }"));
  g({}, 'stash', 'push', '-q', '-m', L('essai : stock dans le catalogue', 'trial: stock in the catalogue'));
  ecrire('src/livraison.js', "// Frais de livraison — idée à reprendre\nmodule.exports = (total) => (total >= 50 ? 0 : 4.9);\n");
  ecrire('src/panier.js', panier(['const livraison = require(\'./livraison\');', '', 'function total(lignes) {', '  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '  return Math.round((brut + livraison(brut)) * 100) / 100;', '}']));
  g({}, 'stash', 'push', '-q', '--include-untracked', '-m', L('frais de livraison (à reprendre)', 'delivery fees (to pick up again)'));

  // Le travail en cours : de chaque nature.
  ecrire('src/panier.js', panier(['const REMISE_FIDELITE = 0.05;', '', 'function total(lignes, fidele = false) {', '  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '  const net = fidele ? brut * (1 - REMISE_FIDELITE) : brut;', '  return Math.round(net * 100) / 100;', '}']));
  ecrire('package.json', '{\n  "name": "boutique-api",\n  "version": "1.5.0",\n  "main": "src/index.js"\n}\n');
  g({}, 'add', 'package.json');
  fs.rmSync(path.join(w, 'src/ancien-export.js'));
  ecrire('src/remise.js', "// Remise fidélité : à brancher sur le panier\nmodule.exports = { taux: 0.05 };\n");
  ecrire('notes.txt', L('À faire : brancher la remise sur la commande.\n', 'To do: wire the discount into the order.\n'));
}
posteDeDemo();

/* « boutique-web » : une copie de travail ARRÊTÉE EN PLEIN MERGE, pour l'outil de résolution à
 * trois volets. `develop` et `feature/theme-sombre` ont touché les mêmes lignes de deux fichiers
 * (deux conflits), et chacune a aussi fait des changements sans conflit, que l'outil applique
 * tout seul. Un troisième fichier s'est fusionné sans heurt. Pas de remote : rien à pousser. */
function posteEnConflitDeDemo() {
  const { execFileSync } = require('child_process');
  const w = path.join(DEMO_DIR, 'poste', 'boutique-web');
  fs.mkdirSync(w, { recursive: true });
  const jour = (j) => new Date(Date.now() - j * 86400000).toISOString();
  const g = (env, ...a) => execFileSync('git', a, { cwd: w, stdio: 'pipe', env: { ...process.env, ...env } });
  g({}, 'init', '-q', '-b', 'develop', '.');
  g({}, 'config', 'user.email', 'moi@boutique.demo');
  g({}, 'config', 'user.name', 'Moi');
  const ecrire = (rel, txt) => { fs.mkdirSync(path.dirname(path.join(w, rel)), { recursive: true }); fs.writeFileSync(path.join(w, rel), txt); };
  const commit = (msg, nom, j) => {
    const env = { GIT_AUTHOR_NAME: nom, GIT_AUTHOR_EMAIL: 'equipe@boutique.demo', GIT_AUTHOR_DATE: jour(j), GIT_COMMITTER_DATE: jour(j) };
    g(env, 'add', '-A'); g(env, 'commit', '-qm', msg);
  };
  const theme = (l) => `// Thème de l’interface\n${l.join('\n')}\n`;
  ecrire('src/theme.js', theme([
    'export const couleurs = {', "  fond: '#ffffff',", "  texte: '#1b2230',", "  accent: '#2563eb',", '};', '',
    'export function appliquer(racine) {', "  racine.style.setProperty('--fond', couleurs.fond);", "  racine.style.setProperty('--texte', couleurs.texte);", '}', '',
    'export const police = "Inter, sans-serif";']));
  ecrire('src/styles.css', ':root {\n  --rayon: 6px;\n  --espace: 8px;\n}\n\n.bouton {\n  padding: var(--espace);\n  border-radius: var(--rayon);\n}\n');
  ecrire('src/panier.js', "export function total(lignes) {\n  return lignes.reduce((s, l) => s + l.prix * l.qte, 0);\n}\n");
  ecrire('README.md', L('# boutique-web\n\nLe site de la boutique.\n', '# boutique-web\n\nThe shop website.\n'));
  commit(L('init : thème, styles et panier', 'init: theme, styles and cart'), 'Lina Roux', 6);
  g({}, 'checkout', '-q', '-b', 'feature/theme-sombre');
  ecrire('src/theme.js', theme([
    'export const couleurs = {', "  fond: '#0f1420',", "  texte: '#e6ebf5',", "  accent: '#2563eb',", '};', '',
    'export function appliquer(racine) {', "  racine.style.setProperty('--fond', couleurs.fond);", "  racine.style.setProperty('--texte', couleurs.texte);",
    "  racine.dataset.theme = 'sombre';", '}', '',
    'export const police = "Inter, sans-serif";']));
  ecrire('src/styles.css', ':root {\n  --rayon: 4px;\n  --espace: 8px;\n  color-scheme: dark;\n}\n\n.bouton {\n  padding: var(--espace);\n  border-radius: var(--rayon);\n}\n');
  commit(L('thème sombre : couleurs et color-scheme', 'dark theme: colours and color-scheme'), 'Karim Belkacem', 3);
  g({}, 'checkout', '-q', 'develop');
  ecrire('src/theme.js', theme([
    'export const couleurs = {', "  fond: '#f5f7fb',", "  texte: '#1b2230',", "  accent: '#1d4ed8',", '};', '',
    'export function appliquer(racine) {', "  racine.style.setProperty('--fond', couleurs.fond);", "  racine.style.setProperty('--texte', couleurs.texte);", '}', '',
    'export const police = "Inter, system-ui, sans-serif";']));
  ecrire('src/styles.css', ':root {\n  --rayon: 8px;\n  --espace: 8px;\n}\n\n.bouton {\n  padding: var(--espace) calc(var(--espace) * 2);\n  border-radius: var(--rayon);\n}\n');
  ecrire('src/panier.js', "export function total(lignes) {\n  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);\n  return Math.round(brut * 100) / 100;\n}\n");
  commit(L('develop : fond plus doux, accent plus foncé, boutons plus larges', 'develop: softer background, darker accent, wider buttons'), 'Lina Roux', 1);
  try { g({}, 'merge', '--no-edit', 'feature/theme-sombre'); } catch { /* attendu : deux conflits */ }
}
posteEnConflitDeDemo();

const PROJECTS = [
  { project: 'groupe/api-core', url: 'https://gitlab.demo/groupe/api-core.git', forge: 'gitlab' },
  { project: 'groupe/webapp-front', url: 'https://gitlab.demo/groupe/webapp-front.git', forge: 'gitlab' },
  { project: 'groupe/batch-jobs', url: 'https://gitlab.demo/groupe/batch-jobs.git', forge: 'gitlab' },
  { project: 'acme/design-system', url: 'https://github.com/acme/design-system.git', forge: 'github', fetch_mrs: 0 },
  /* Deux services de plus : le changement transverse du ticket PROJ-1408 (le paiement en 3×)
     touche CINQ dépôts. Sans eux, la démo ne peut montrer ni une session à cinq
     projets, ni un lot de cinq merge requests vérifiées ensemble — la situation qui justifie
     l'outil, et celle que trois dépôts ne racontent pas. */
  { project: 'groupe/notif-service', url: 'https://gitlab.demo/groupe/notif-service.git', forge: 'gitlab' },
  { project: 'groupe/orders-service', url: 'https://gitlab.demo/groupe/orders-service.git', forge: 'gitlab' },
  /* QUATRE SERVICES PHP qui consomment la même librairie interne. Un parc réel n'est pas
     monolingue, et la corvée la plus courante — monter la version d'une dépendance partout —
     ne se montre qu'avec plusieurs projets qui la partagent. Leur arborescence commune est
     dans `src/demo-diff.js`. */
  { project: 'groupe/facturation', url: 'https://gitlab.demo/groupe/facturation.git', forge: 'gitlab' },
  { project: 'groupe/portail-client', url: 'https://gitlab.demo/groupe/portail-client.git', forge: 'gitlab' },
  { project: 'groupe/back-office', url: 'https://gitlab.demo/groupe/back-office.git', forge: 'gitlab' },
  { project: 'groupe/webhooks-php', url: 'https://gitlab.demo/groupe/webhooks-php.git', forge: 'gitlab' },
  /* UN VRAI DÉPÔT, sur le disque. Tous les autres pointent vers `gitlab.demo`, qui n'existe
     pas : c'est sans importance pour les écrans qui lisent la base, mais l'onglet Git → Merge,
     lui, CLONE et FUSIONNE pour de bon. Sans dépôt joignable, son écran de résolution de
     conflits reste inaccessible en `npm run demo` — c'est-à-dire invisible pour qui découvre
     l'outil. Celui-ci est fabriqué par `depotLocalDeDemo()` avec deux branches qui se marchent
     dessus, pour que le conflit soit là dès la première visite. */
  { project: 'groupe/tarification', url: DEPOT_LOCAL, forge: 'gitlab', fetch_mrs: 0 },
];

// ---------- config : GitLab factice, pas de token (démo hors-ligne) ----------
db.prepare(`UPDATE config SET gitlab_url = ?, access_token = '', jira_url = ?, ai_extra_instructions = ? WHERE id = 1`)
  .run('https://gitlab.demo', 'https://jira.demo',
    // Des consignes permanentes remplies : un champ vide ne montrerait pas à quoi il sert.
    L('Commente en français.\nLance `npm run check` avant de committer.\nN’ajoute aucune dépendance sans le demander.', 'Comment in English.\nRun `npm run check` before committing.\nDo not add any dependency without asking.'));

// Un autre binaire que le défaut : la modale de session montre alors son sélecteur « Binaire ».
const cliOllama = db.prepare(`INSERT INTO agent_cli (name, bin, args, env, timeout_ms, backend, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 'claude', ?, ?)`)
  .run('Ollama local', 'claude', '--model qwen3.6:35b-a3b-coding', 'ANTHROPIC_BASE_URL=http://localhost:11434\nANTHROPIC_AUTH_TOKEN=ollama', iso(20), iso(20)).lastInsertRowid;

// ---------- dépôts ----------
const repoIds = {};
for (const p of PROJECTS) {
  const info = db.prepare('INSERT INTO repo (project, url, branch_pattern, enabled, created_at, forge, fetch_mrs) VALUES (?, ?, \'\', 1, ?, ?, ?)')
    .run(p.project, p.url, at(60), p.forge || 'gitlab', p.fetch_mrs == null ? 1 : p.fetch_mrs);
  repoIds[p.project] = info.lastInsertRowid;
}

// ---------- règle par chemin (fait apparaître le badge « risque ») ----------
db.prepare('INSERT INTO review_rule (branch_match, path_match, label, content, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)')
  .run('', '**/migrations/**, *.sql', 'migrations', L('Vérifier la réversibilité de la migration et le risque de lock sur les grosses tables.', 'Check that the migration is reversible and the risk of a lock on large tables.'), at(50));
db.prepare('INSERT INTO review_rule (branch_match, path_match, label, content, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)')
  .run('hotfix', '', '', L('Branche hotfix : vérifier qu\'un test de non-régression couvre le correctif.', 'Hotfix branch: check that a regression test covers the fix.'), at(50));

// ---------- un groupe de dépôts : « backend », et ce qu'il porte ----------
const groupeBackend = db.prepare('INSERT INTO repo_group (name, description, ai_extra_instructions, created_at) VALUES (?, ?, ?, ?)')
  .run('backend', L('Les services de l\'API et leurs bibliothèques', 'The API services and their libraries'), L('Commente en français ; lance `npm test` avant de committer.', 'Comment in English; run `npm test` before committing.'), at(45)).lastInsertRowid;
for (const projet of ['groupe/api-core', 'groupe/webapp-front']) {
  if (repoIds[projet]) db.prepare('INSERT INTO repo_group_member (group_id, repo_id) VALUES (?, ?)').run(groupeBackend, repoIds[projet]);
}
db.prepare('INSERT INTO review_rule (branch_match, path_match, label, content, group_id, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
  .run('', 'src/api/**', L('contrat API', 'API contract'), L('Un changement de route ou de schéma de réponse met à jour le contrat OpenAPI et ses tests.', 'A change to a route or a response schema updates the OpenAPI contract and its tests.'), groupeBackend, at(44));

// ---------- les habitudes : une recherche déjà faite (Statistiques → Qualité) ----------
db.prepare('INSERT INTO habitude_run (project, created_at, done_at, n_findings, n_total, result_json) VALUES (\'\', ?, ?, 58, 58, ?)')
  .run(at(1), at(1), JSON.stringify([
    {
      title: L('Entrée utilisateur acceptée sans limite', 'User input accepted without a limit'), count: 5,
      rule: L('Vérifie que chaque donnée reçue d\'un client a une taille et un type bornés côté serveur. Signale-la si le contrôle n\'existe que dans le navigateur.', 'Check that every value received from a client has a bounded size and type on the server. Report it when the check only exists in the browser.'),
      projects: ['groupe/api-core', 'groupe/webapp-front'], files: [],
      examples: [L('limiter la taille du fichier', 'limit the file size'), L('valider le type MIME réel', 'validate the real MIME type'), L('pagination sans plafond : ?limit=100000 accepté', 'pagination without a cap: ?limit=100000 accepted')],
    },
    {
      title: L('Cache sans expiration ni clé complète', 'Cache without expiry or a complete key'), count: 3,
      rule: L('Pour chaque cache ajouté, vérifie que la clé porte tout ce qui change la réponse et qu\'une expiration existe.', 'For each cache added, check that the key holds everything that changes the answer and that it expires.'),
      projects: ['groupe/api-core'], files: ['src/catalogue/cache.js', 'src/catalogue/prix.js'],
      examples: [L('clé de cache sans le pays', 'cache key without the country'), L('aucune expiration : un prix modifié reste servi', 'no expiry: a changed price keeps being served')],
    },
  ]));

// ---------- rapport Markdown réaliste ----------
function reviewMd(mr, note, findings) {
  return L(`# Revue de code — !${mr.iid} ${mr.title}

> Branche \`${mr.source_branch}\` → \`${mr.target_branch}\` · projet \`${mr.project}\`

## Résumé
Cette MR ${mr.summary}. Les changements sont dans l'ensemble cohérents ; quelques points de vigilance ci-dessous.

## Points relevés
${findings.map((f) => `- **[${f.severity}]** \`${f.file}:${f.line}\` — ${f.title}.`).join('\n')}

## Ce qui est bien
- Le découpage des commits est clair et le périmètre reste maîtrisé.
- La logique métier est lisible et les cas limites principaux sont couverts.

## Note globale
**${note}/10** — ${note >= 8 ? 'bon niveau, corrections mineures' : note >= 6 ? 'correct, quelques points à traiter' : 'à revoir avant merge'}.
`, `# Code review — !${mr.iid} ${mr.title}

> Branch \`${mr.source_branch}\` → \`${mr.target_branch}\` · project \`${mr.project}\`

## Summary
This MR ${mr.summary}. The changes are consistent overall; a few points to watch below.

## Findings
${findings.map((f) => `- **[${f.severity}]** \`${f.file}:${f.line}\` — ${f.title}.`).join('\n')}

## What's good
- The commits are clearly split and the scope stays under control.
- The business logic is readable and the main edge cases are covered.

## Overall score
**${note}/10** — ${note >= 8 ? 'good level, minor fixes' : note >= 6 ? 'acceptable, a few points to address' : 'needs rework before merge'}.
`);
}
function explainMd(mr) {
  return L(`# Explication — !${mr.iid}

Cette merge request ${mr.summary}. Concrètement, elle touche ${mr.changed.length} fichier(s) et
s'inscrit dans le flux ${mr.target_branch}. Pour un relecteur pressé : concentre-toi sur les fichiers
listés dans le rapport de revue, c'est là que se situent les points de vigilance.
`, `# Explanation — !${mr.iid}

This merge request ${mr.summary}. In practice, it touches ${mr.changed.length} file(s) and
belongs to the ${mr.target_branch} flow. For a reviewer in a hurry: focus on the files
listed in the review report, that is where the points to watch are.
`);
}

const SEVERITIES = ['blocker', 'major', 'minor', 'info'];
function fp(file, title) {
  // même empreinte que resolution.js (hash sha1 tronqué) — évite d'importer le module
  return require('crypto').createHash('sha1').update(`${file}\n${title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`).digest('hex').slice(0, 16);
}

// ---------- MR fictives ----------
const MRS = [
  { project: 'groupe/api-core', title: L('Ajout endpoint /health et readiness probe', 'Add /health endpoint and readiness probe'), branch: 'feat/PROJ-812-health', status: 'to_review', changed: ['src/routes/health.js', 'src/app.js'], summary: L('ajoute une sonde de santé et de disponibilité', 'adds a health and readiness probe') },
  { project: 'groupe/api-core', title: L('Migration : index sur orders(created_at)', 'Migration: index on orders(created_at)'), branch: 'feat/PROJ-833-order-index', status: 'to_review', changed: ['db/migrations/041_orders_index.sql', 'src/dao/orders.js'], summary: L('ajoute un index pour accélérer les requêtes de commandes', 'adds an index to speed up order queries') },
  { project: 'groupe/webapp-front', title: L('Refonte du formulaire de connexion', 'Login form redesign'), branch: 'feat/PROJ-790-login', status: 'to_review', changed: ['src/pages/Login.jsx', 'src/api/auth.js', 'src/styles/login.css'], summary: L('refond l\'écran de connexion et sa validation', 'reworks the login screen and its validation') },
  { project: 'groupe/batch-jobs', title: L('Hotfix : timeout export nocturne', 'Hotfix: nightly export timeout'), branch: 'hotfix/export-timeout', status: 'to_review', changed: ['jobs/nightlyExport.js'], summary: L('corrige un timeout sur l\'export de nuit', 'fixes a timeout on the nightly export') },
  { project: 'groupe/webapp-front', title: L('Ajout du dark mode', 'Add dark mode'), branch: 'feat/PROJ-701-dark', status: 'to_review', changed: ['src/theme.js', 'src/components/Toggle.jsx'], summary: L('introduit un thème sombre configurable', 'introduces a configurable dark theme') },
  { project: 'acme/design-system', title: L('Tokens de couleur : passage en HSL', 'Colour tokens: switch to HSL'), branch: 'feat/DS-118-hsl-tokens', status: 'to_review', changed: ['src/tokens/color.ts', 'docs/theming.md'], summary: L('convertit les tokens de couleur en HSL', 'converts the colour tokens to HSL') },
  /* B7 — CELLE-CI TOUCHE LA CARTE « Notifications » : ses chemins sont exactement ceux que la
     carte de l'agent de domaine cite (`src/notify.js`, `src/templates/notifications`). Sans
     elle, le badge « touche la carte … » et le contexte de domaine ajouté au prompt de review
     n'auraient rien à montrer en démo — et une fonctionnalité qu'on ne voit pas en démo est
     une fonctionnalité qu'on croit cassée. */
  { project: 'groupe/api-core', title: L('Notifications : canal Slack pour les alertes', 'Notifications: Slack channel for alerts'), branch: 'feat/PROJ-845-slack', status: 'to_review', changed: ['src/notify.js', 'src/templates/notifications/slack.md'], summary: L('ajoute un canal Slack aux notifications', 'adds a Slack channel to notifications') },
];
// MR déjà reviewées / traitées, réparties dans le temps pour les stats
const REVIEWED = [
  { project: 'groupe/api-core', title: L('Validation stricte des payloads webhooks', 'Strict validation of webhook payloads'), branch: 'feat/PROJ-640-webhook', daysAgo: 3, note: 8.4, status: 'reviewed', changed: ['src/webhooks/validate.js'], summary: L('renforce la validation des webhooks entrants', 'tightens the validation of incoming webhooks') },
  { project: 'groupe/api-core', title: L('Cache Redis sur le catalogue', 'Redis cache on the catalogue'), branch: 'feat/PROJ-655-cache', daysAgo: 6, note: 7.1, status: 'reviewed', changed: ['src/services/catalog.js', 'src/cache/redis.js'], summary: L('met en cache le catalogue produit', 'caches the product catalogue') },
  { project: 'groupe/webapp-front', title: L('Pagination de la liste clients', 'Pagination of the customer list'), branch: 'feat/PROJ-620-pagination', daysAgo: 9, note: 6.2, status: 'reviewed', changed: ['src/pages/Clients.jsx'], summary: L('ajoute la pagination côté liste clients', 'adds pagination to the customer list') },
  { project: 'groupe/batch-jobs', title: L('Parallélisation de l\'import CSV', 'Parallel CSV import'), branch: 'feat/PROJ-590-import', daysAgo: 13, note: 5.5, status: 'done', changed: ['jobs/importCsv.js', 'db/migrations/038_import_state.sql'], summary: L('parallélise l\'import de gros fichiers CSV', 'parallelises the import of large CSV files') },
  { project: 'groupe/api-core', title: L('Rate limiting par clé d\'API', 'Rate limiting per API key'), branch: 'feat/PROJ-560-ratelimit', daysAgo: 17, note: 7.8, status: 'done', changed: ['src/middleware/rateLimit.js'], summary: L('limite le débit par clé d\'API', 'limits the request rate per API key') },
  { project: 'groupe/webapp-front', title: L('Accessibilité : labels et focus', 'Accessibility: labels and focus'), branch: 'feat/PROJ-540-a11y', daysAgo: 22, note: 8.9, status: 'done', changed: ['src/components/Form.jsx', 'src/components/Modal.jsx'], summary: L('améliore l\'accessibilité des formulaires', 'improves form accessibility') },
  { project: 'groupe/batch-jobs', title: L('Reprise sur erreur de l\'export', 'Export retry on error'), branch: 'feat/PROJ-500-retry', daysAgo: 27, note: 6.8, status: 'done', changed: ['jobs/export.js'], summary: L('ajoute une reprise sur erreur à l\'export', 'adds a retry on error to the export') },
  { project: 'acme/design-system', title: L('Composant Tooltip accessible', 'Accessible Tooltip component'), branch: 'feat/DS-102-tooltip', daysAgo: 11, note: 8.1, status: 'reviewed', changed: ['src/components/Tooltip.tsx'], summary: L('ajoute un tooltip accessible au clavier', 'adds a keyboard-accessible tooltip') },
];

let iid = 200;
/* Le NUMÉRO peut être imposé. Les diffs taillés à la main (`src/demo-diff.js`) sont indexés
   PAR IID : ajouter une merge request au milieu de la liste décale tous les suivants et les
   sépare silencieusement de leur diff — ils retombent alors sur le diff générique, et l'écran
   montre un fichier qui n'a rien à voir avec les constats du rapport. Une merge request ajoutée
   après coup prend donc un numéro libre, à la fin. */
function insertMr(m, extra = {}) {
  const numero = extra.iid || (iid += 1);
  const sha = require('crypto').randomBytes(20).toString('hex');
  const info = db.prepare(`INSERT INTO mr
    (repo_id, iid, title, source_branch, target_branch, web_url, current_sha, reviewed_sha, status, updated_at, gitlab_created_at, author, changed_paths,
     reviewers, assignees, upvotes)
    VALUES (@repo_id, @iid, @title, @source_branch, @target_branch, @web_url, @current_sha, @reviewed_sha, @status, @updated_at, @gitlab_created_at, @author, @changed_paths,
     @reviewers, @assignees, @upvotes)`)
    .run({
      /* Ce que la forge dit de QUI porte la merge request : un reviewer demandé sur une carte sur
         deux, l'auteur assigné sur une sur trois, et quelques 👍 — assez pour voir les pastilles. */
      reviewers: numero % 2 ? AUTHORS[(numero + 1) % AUTHORS.length] : '',
      assignees: numero % 3 ? '' : (extra.author || AUTHORS[numero % AUTHORS.length]),
      upvotes: numero % 4 === 0 ? 2 : (numero % 5 === 0 ? 1 : 0),
      repo_id: repoIds[m.project], iid: numero, title: m.title,
      source_branch: m.branch, target_branch: extra.target || 'main',
      web_url: (PROJECTS.find((p) => p.project === m.project) || {}).forge === 'github'
        ? `https://github.com/${m.project}/pull/${numero}`
        : `https://gitlab.demo/${m.project}/-/merge_requests/${numero}`,
      current_sha: sha, reviewed_sha: extra.reviewed_sha || null,
      status: m.status, updated_at: extra.date || at(1),
      gitlab_created_at: extra.date || at(2),
      author: extra.author || AUTHORS[numero % AUTHORS.length], changed_paths: (m.changed || []).join('\n'),
    });
  return { id: info.lastInsertRowid, iid: numero, sha, source_branch: m.branch, target_branch: extra.target || 'main', ...m };
}

// MR à traiter
/* Les deux premières arrivent dans les DERNIÈRES 24 H : c'est ce que le brief appelle
   « MR à traiter », et une section vide n'aurait rien montré. */
const mrsAtraiter = MRS.map((m) => insertMr(m, {
  date: at(0.2 + (MRS.indexOf(m) % 4)),
  /* Celle des notifications a été ajoutée APRÈS coup (B7) : elle prend un numéro libre, en
     fin de plage. Au milieu, elle décalerait toutes les suivantes — et les séparerait des
     diffs taillés à la main, qui sont indexés par iid. */
  iid: m.branch === 'feat/PROJ-845-slack' ? 230 : undefined,
}));

// MR reviewées/traitées + rapports sur disque + versions + constats
for (const m of REVIEWED) {
  const mr = insertMr(m, { date: iso(m.daysAgo), reviewed_sha: 'r' + require('crypto').randomBytes(8).toString('hex') });
  const dir = ensureDir(path.join(REVIEWS_DIR, slugify(m.project), String(mr.iid)));
  const findings = (m.changed || []).slice(0, 3).map((file, i) => ({
    file, line: (i + 1) * 12, severity: SEVERITIES[i % SEVERITIES.length],
    title: [L('gérer le cas nul', 'handle the null case'), L('ajouter un test', 'add a test'), L('extraire la constante magique', 'extract the magic constant'), L('documenter le contrat', 'document the contract')][i % 4],
  }));
  const md = reviewMd(mr, m.note, findings);
  const mdPath = path.join(dir, 'review-v1.md');
  fs.writeFileSync(mdPath, md, 'utf8');
  const explPath = path.join(dir, 'explanation-v1.md');
  fs.writeFileSync(explPath, explainMd(mr), 'utf8');
  const diffPath = path.join(dir, 'diff.patch');
  fs.writeFileSync(diffPath, diffPour(mr), 'utf8');
  const noteVal = m.note / 10;
  db.prepare('INSERT INTO review (mr_id, md_path, explanation_path, diff_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(mr.id, mdPath, explPath, diffPath, noteVal, iso(m.daysAgo), iso(m.daysAgo));
  db.prepare('INSERT INTO review_version (mr_id, version, md_path, explanation_path, note_value, reviewed_sha, kind, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(mr.id, 1, mdPath, explPath, noteVal, mr.sha, 'review', iso(m.daysAgo));
  // constats de la v1 (tous « new » à la 1re passe)
  const now = iso(m.daysAgo);
  for (const f of findings) {
    db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(mr.id, 1, fp(f.file, f.title), f.file, f.line, f.severity, f.title, 'new', now);
  }
}

// ---- une MR à DEUX passes pour montrer le suivi de résolution + tendance de note ----
{
  const base = { project: 'groupe/api-core', title: L('Sécurisation de l\'upload de fichiers', 'Securing file upload'), branch: 'feat/PROJ-700-upload', status: 'reviewed', changed: ['src/upload/handler.js', 'src/upload/scan.js'], summary: L('durcit la validation des fichiers uploadés', 'hardens the validation of uploaded files') };
  const mr = insertMr(base, { date: iso(2), reviewed_sha: 'r' + require('crypto').randomBytes(8).toString('hex') });
  const dir = ensureDir(path.join(REVIEWS_DIR, slugify(base.project), String(mr.iid)));
  // v1 (il y a 5 j, note 6.4) : 3 constats
  const v1f = [
    { file: 'src/upload/handler.js', line: 22, severity: 'blocker', title: L('valider le type MIME réel', 'validate the real MIME type') },
    { file: 'src/upload/handler.js', line: 40, severity: 'major', title: L('limiter la taille du fichier', 'limit the file size') },
    { file: 'src/upload/scan.js', line: 8, severity: 'minor', title: L('journaliser le résultat du scan', 'log the scan result') },
    { file: 'src/upload/handler.js', line: 12, severity: 'minor', title: L('sortir la taille maximale en configuration', 'move the maximum size to configuration') },
  ];
  const v1md = path.join(dir, 'review-v1.md'); fs.writeFileSync(v1md, reviewMd(mr, 6.4, v1f), 'utf8');
  db.prepare('INSERT INTO review_version (mr_id, version, md_path, note_value, reviewed_sha, kind, created_at, n_new, n_persistent, n_resolved, n_disappeared) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(mr.id, 1, v1md, 0.64, 'sha_v1', 'review', iso(5), 4, 0, 0, 0);
  for (const f of v1f) db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 1, fp(f.file, f.title), f.file, f.line, f.severity, f.title, 'new', iso(5));
  // v2 (il y a 2 j, note 8.1) : 1 persiste, 2 résolus
  const v2f = [{ file: 'src/upload/handler.js', line: 40, severity: 'major', title: L('limiter la taille du fichier', 'limit the file size') }];
  /* La v2 est passée par le CONTRÔLE DES CONSTATS : un constat du brouillon a été réfuté dans le
     code avant la note — sa section en fin de rapport, et le badge « Constats contrôlés ». */
  /* Le bloquant de la v1, plus signalé : git voit la ligne changée, et le contrôleur a relu le code. */
  const mimeRelu = { ...v1f[0], fingerprint: fp(v1f[0].file, v1f[0].title) };
  const raisonMime = L('handler.js:22 lit désormais la signature du fichier au lieu de son extension', 'handler.js:22 now reads the file signature instead of its extension');
  const sectionControle = require('../src/review/controle-constats').section({
    verdicts: [
      { verdict: 'confirmed', file: 'src/upload/handler.js', line: 40, title: L('limiter la taille du fichier', 'limit the file size'), raison: '' },
      { verdict: 'refuted', file: 'src/upload/scan.js', line: 31, title: L('scan antivirus contourné sur les archives', 'antivirus scan bypassed on archives'), raison: L('scan.js:12 décompresse et scanne chaque entrée avant l’écriture', 'scan.js:12 unpacks and scans every entry before writing') },
    ],
    garde: { reintroduits: [], noteBloquant: false }, statut: 'verified',
    anciens: require('../src/review/anciens').section([mimeRelu], new Map([[mimeRelu.fingerprint, { verdict: 'fixed', raison: raisonMime }]])),
  });
  const v2md = path.join(dir, 'review-v2.md'); fs.writeFileSync(v2md, reviewMd(mr, 8.1, v2f) + sectionControle, 'utf8');
  const explPath = path.join(dir, 'explanation-v1.md'); fs.writeFileSync(explPath, explainMd(mr), 'utf8');
  const diffPath = path.join(dir, 'diff.patch'); fs.writeFileSync(diffPath, diffPour(mr), 'utf8');
  /* Son détail nourrit Statistiques → Qualité → Contrôle des constats. */
  const detailControle = { agent: 'claude', items: [
    { fingerprint: fp('src/upload/handler.js', L('limiter la taille du fichier', 'limit the file size')), file: 'src/upload/handler.js', line: 40, severity: 'major', title: L('limiter la taille du fichier', 'limit the file size'), verdict: 'confirmed', source: 'ia', raison: '', repris: false },
    { fingerprint: fp('src/upload/scan.js', L('scan antivirus contourné sur les archives', 'antivirus scan bypassed on archives')), file: 'src/upload/scan.js', line: 31, severity: 'blocker', title: L('scan antivirus contourné sur les archives', 'antivirus scan bypassed on archives'), verdict: 'refuted', source: 'ia', raison: L('scan.js:12 décompresse et scanne chaque entrée avant l’écriture', 'scan.js:12 unpacks and scans every entry before writing'), repris: false },
  ] };
  db.prepare('INSERT INTO review_version (mr_id, version, md_path, explanation_path, note_value, reviewed_sha, kind, created_at, n_new, n_persistent, n_resolved, n_disappeared, findings_check, findings_check_detail) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(mr.id, 2, v2md, explPath, 0.81, 'sha_v2', 'review', iso(2), 0, 1, 2, 0, 'verified', JSON.stringify(detailControle));
  db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 2, fp('src/upload/handler.js', L('limiter la taille du fichier', 'limit the file size')), 'src/upload/handler.js', 40, 'major', L('limiter la taille du fichier', 'limit the file size'), 'persistent', iso(2));
  db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 2, fp('src/upload/handler.js', L('valider le type MIME réel', 'validate the real MIME type')), 'src/upload/handler.js', 22, 'blocker', L('valider le type MIME réel', 'validate the real MIME type'), 'resolved', iso(2));
  db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 2, fp('src/upload/scan.js', L('journaliser le résultat du scan', 'log the scan result')), 'src/upload/scan.js', 8, 'minor', L('journaliser le résultat du scan', 'log the scan result'), 'resolved', iso(2));
  db.prepare("UPDATE finding SET recheck = 'fixed', recheck_reason = ? WHERE mr_id = ? AND version = 2 AND fingerprint = ?").run(raisonMime, mr.id, mimeRelu.fingerprint);
  db.prepare('INSERT INTO review (mr_id, md_path, explanation_path, diff_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(mr.id, v2md, explPath, diffPath, 0.81, iso(2), iso(2));
  /* UN CONSTAT REJETÉ À LA MAIN entre v1 et v2 (« Rejeter », raison obligatoire) : absent de v2, compté
     dans « 1 constat écarté » du bandeau, avec qui, pourquoi et « Annuler le rejet ». */
  {
    const rej = { fingerprint: fp('src/upload/handler.js', L('sortir la taille maximale en configuration', 'move the maximum size to configuration')), file: 'src/upload/handler.js', title: L('sortir la taille maximale en configuration', 'move the maximum size to configuration'), reason: L('La limite est fixée par le contrat du prestataire de stockage : une configuration laisserait croire qu’on peut la changer.', 'The limit is set by the storage provider’s contract: a configuration would suggest it can be changed.'), author: 'Karim Belkacem' };
    const uidRej = require('../src/core/ulid').ulid();
    db.prepare('INSERT INTO finding_rejection (uid, mr_id, fingerprint, file, title, reason, author, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(uidRej, mr.id, rej.fingerprint, rej.file, rej.title, rej.reason, rej.author, iso(3));
    db.prepare('UPDATE review_version SET workspace_dismissed_json = ? WHERE mr_id = ? AND version = 2')
      .run(JSON.stringify([{ source: 'rejet', uid: uidRej, ...rej }]), mr.id);
  }

  /* DEUX QUESTIONS POSÉES SUR CETTE REVUE. Elles ne figurent dans AUCUNE version : c'est
     exactement ce que la fonctionnalité promet, et sans exemple semé personne ne verrait la
     différence avec « Demander une modification », qui, lui, ajoute une version. */
  const ECHANGES = [
    { jours: 1.8,
      q: L('Le constat sur la taille du fichier est marqué « majeur » : qu’est-ce qui le rend bloquant en pratique ?', 'The finding about the file size is marked “major”: what makes it blocking in practice?'),
      r: L(`La limite manquante n’est pas un confort : \`src/upload/handler.js\` (ligne 40) lit le corps de la requête en entier avant tout contrôle, donc un envoi de plusieurs gigaoctets est accepté, mis en mémoire, puis rejeté. Le service tombe avant d’avoir pu refuser.\n\nC’est pour ça que le constat est classé « majeur » et pas « mineur » : le coût n’est pas la place occupée, c’est la disponibilité du service.\n\n*Le rapport n’a pas été modifié.*\n`, `The missing limit is not a nicety: \`src/upload/handler.js\` (line 40) reads the whole request body before any check, so an upload of several gigabytes is accepted, held in memory, then rejected. The service goes down before it could refuse.\n\nThat is why the finding is rated “major” and not “minor”: the cost is not the space taken, it is the availability of the service.\n\n*The report was not modified.*\n`) },
    { jours: 1.2,
      q: L('La remarque vaut-elle aussi pour l’upload d’avatar, qui passe par un autre appelant ?', 'Does the remark also apply to the avatar upload, which goes through another caller?'),
      r: L(`Oui. Les deux chemins finissent dans la même fonction \`recevoir()\` de \`src/upload/handler.js\`, et c’est elle qui lit le corps. L’avatar a bien une limite côté client, mais rien ne l’impose côté serveur — la contourner suffit à retomber sur le même cas.\n\nÀ noter : le rapport ne le dit pas, parce que le diff de cette merge request ne touche pas l’appelant avatar. La remarque le concerne quand même.\n\n*Le rapport n’a pas été modifié.*\n`, `Yes. Both paths end in the same \`recevoir()\` function of \`src/upload/handler.js\`, and that is the one reading the body. The avatar does have a client-side limit, but nothing enforces it on the server — bypassing it is enough to land on the same case.\n\nNote: the report does not say so, because the diff of this merge request does not touch the avatar caller. The remark applies to it all the same.\n\n*The report was not modified.*\n`) },
  ];
  const dirEch = ensureDir(path.join(TASKS_DIR, 'review', String(mr.id), '0'));
  ECHANGES.forEach((e, i) => {
    const f = path.join(dirEch, `output-v${i + 1}.md`);
    fs.writeFileSync(f, e.r, 'utf8');
    db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at)
      VALUES ('review',?,0,?,'question',?,?,?)`).run(mr.id, i + 1, e.q, f, iso(e.jours));
  });
}

// ---- une MR CONVERGÉE (« Converger ») : 3 passes autonomes 5,8 → 7,1 → 8,4 ----
// Vitrine de la feature phare : le sélecteur de versions égrène la progression et le
// panneau de run affiche « convergé ». reviewed_sha = tête courante → MR non périmée.
{
  const rnd8 = () => require('crypto').randomBytes(8).toString('hex');
  const base = { project: 'groupe/webapp-front', title: L('Refonte du tunnel de paiement', 'Checkout flow redesign'), branch: 'feat/PROJ-720-checkout', status: 'reviewed', changed: ['src/checkout/total.js', 'src/checkout/tunnel.js'], summary: L('refond le panier et sécurise le tunnel de paiement', 'reworks the cart and secures the checkout flow') };
  const headSha = 'c' + rnd8() + rnd8();
  const mr = insertMr(base, { date: iso(1), reviewed_sha: headSha });
  db.prepare('UPDATE mr SET current_sha = ? WHERE id = ?').run(headSha, mr.id); // non périmée : reviewed == current
  const dir = ensureDir(path.join(REVIEWS_DIR, slugify(base.project), String(mr.iid)));

  // Chaque passe résout des constats → la note monte. (severity, fichier, ligne, titre)
  const v1f = [
    { file: 'src/checkout/tunnel.js', line: 12, severity: 'blocker', title: L('ne pas journaliser le numéro de carte', 'do not log the card number') },
    { file: 'src/checkout/tunnel.js', line: 24, severity: 'major', title: L('gérer l’échec réseau du PSP', 'handle the PSP network failure') },
    { file: 'src/checkout/total.js', line: 8, severity: 'major', title: L('recalculer le total côté serveur', 'recompute the total on the server') },
    { file: 'src/checkout/total.js', line: 14, severity: 'minor', title: L('valider la devise', 'validate the currency') },
  ];
  const v2f = [
    { file: 'src/checkout/tunnel.js', line: 24, severity: 'major', title: L('gérer l’échec réseau du PSP', 'handle the PSP network failure') },
    { file: 'src/checkout/total.js', line: 8, severity: 'major', title: L('recalculer le total côté serveur', 'recompute the total on the server') },
  ];
  const v3f = [
    { file: 'src/checkout/total.js', line: 8, severity: 'minor', title: L('recalculer le total côté serveur', 'recompute the total on the server') },
  ];
  const writeVer = (v, note, findings, daysAgo, agg) => {
    const md = path.join(dir, `review-v${v}.md`); fs.writeFileSync(md, reviewMd(mr, note, findings), 'utf8');
    db.prepare('INSERT INTO review_version (mr_id, version, md_path, note_value, reviewed_sha, kind, created_at, n_new, n_persistent, n_resolved, n_disappeared) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(mr.id, v, md, note / 10, `sha_c${v}`, 'review', iso(daysAgo), agg.n, agg.p, agg.r, 0);
    return md;
  };
  const addFindings = (v, list, status, daysAgo) => {
    for (const f of list) db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(mr.id, v, fp(f.file, f.title), f.file, f.line, f.severity, f.title, status, iso(daysAgo));
  };
  writeVer(1, 5.8, v1f, 1.4, { n: 4, p: 0, r: 0 });
  addFindings(1, v1f, 'new', 1.4);
  writeVer(2, 7.1, v2f, 1.2, { n: 0, p: 2, r: 2 });
  addFindings(2, v2f, 'persistent', 1.2);
  addFindings(2, [v1f[0], v1f[3]], 'resolved', 1.2); // le blocker carte + la devise, corrigés
  const v3md = writeVer(3, 8.4, v3f, 1.0, { n: 0, p: 1, r: 1 });
  addFindings(3, v3f, 'persistent', 1.0);
  addFindings(3, [v2f[0]], 'resolved', 1.0); // l’échec PSP, corrigé
  const explPath = path.join(dir, 'explanation-v1.md'); fs.writeFileSync(explPath, explainMd(mr), 'utf8');
  const diffPath = path.join(dir, 'diff.patch'); fs.writeFileSync(diffPath, diffPour(mr), 'utf8');
  // la table `review` pointe la dernière version (v3, 8,4)
  db.prepare('INSERT INTO review (mr_id, md_path, explanation_path, diff_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(mr.id, v3md, explPath, diffPath, 0.84, iso(1), iso(1));

  // la RUN de convergence : partie de 5,8, convergée à 8,4 (≥ 8) en 2 passes de correction.
  db.prepare(`INSERT INTO convergence_run (mr_id, status, threshold, max_passes, passes_done, start_note, best_note, best_version, message, started_at, finished_at)
    VALUES (?, 'converged', 8, 3, 2, 5.8, 8.4, 3, ?, ?, ?)`)
    .run(mr.id, L('convergé : 8.4/10 en 2 passe(s) (seuil 8)', 'converged: 8.4/10 in 2 pass(es) (threshold 8)'), iso(1.5), iso(1));
  // La note de chaque review, dans l'ordre : la frise du cockpit les montre passe par passe.
  db.prepare("UPDATE convergence_run SET notes_json = '[5.8,7.1,8.4]' WHERE mr_id = ?").run(mr.id);
  /* LE GARDE-FOU DE L'INTENTION, en vitrine : la 2e correction a réécrit le commentaire qui décrivait le total au lieu de
     toucher au code. La revue v3 l'a reçu (branche entière), le bandeau et le rapport v3 le disent. */
  const retouche = { fichier: 'src/checkout/total.js', ligne: 7, texte: L('// Le total est recalculé côté serveur, jamais repris du client.', '// The total is recomputed on the server, never taken from the client.') };
  db.prepare('UPDATE convergence_run SET intent_edits = 1, intent_edits_json = ? WHERE mr_id = ?').run(JSON.stringify([retouche]), mr.id);
  db.prepare('UPDATE review_version SET intent_edits_json = ? WHERE mr_id = ? AND version = 3')
    .run(JSON.stringify({ tests: [], commentaires: [retouche], docs: [], n: 1 }), mr.id);

  // Vitrine « Converger DEPUIS une session » : la session de dev qui a produit CETTE MR
  // (du prompt → code → push → MR → convergée). Dans Dev IA, la carte pointe la MR convergée.
  const mrUrl = `https://gitlab.demo/${base.project}/-/merge_requests/${mr.iid}`;
  const ct = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, auto_push, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)')
    .run(repoIds[base.project], L('Refonds le tunnel de paiement : sécurise la saisie carte (pas de log du numéro), recalcule le total côté serveur, gère l’échec réseau du PSP, valide la devise. Ajoute des tests.', 'Rework the checkout flow: secure the card entry (no logging of the number), recompute the total on the server, handle the PSP network failure, validate the currency. Add tests.'), base.branch, 'main', 'pushed', 'code', iso(1.6), iso(1));
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, mr_iid, mr_url, mr_merged, updated_at) VALUES (?,?,?,?,?,?,?,?,0,?)')
    .run(ct.lastInsertRowid, repoIds[base.project], base.branch, 'main', 'pushed', headSha, mr.iid, mrUrl, iso(1));
}

/* ---------- activité des projets sur 6 mois (onglet Statistiques) ----------
   Trois profils, parce que c'est leur CONTRASTE qui donne son sens au graphe : un projet en
   croissance, un régulier, et un qui s'est arrêté il y a trois mois — c'est ce dernier que
   l'écran doit rendre visible d'un coup d'œil. `acme/design-system` n'y figure pas : sa
   récupération de MR est décochée, donc on ne le suit plus.
   Le mois est calculé depuis MAINTENANT : la démo ne doit pas vieillir toute seule. */
const moisDemo = (() => {
  const out = [];
  const n = new Date();
  // Douze mois : le graphe d'ensemble en montre six, la modale de détail les douze.
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
})();
const ACTIVITE = {
  /* `jours` = journées où du code est arrivé : c'est ce que le graphe met en hauteur.
     Douze valeurs — les six premières n'apparaissent que dans la modale de détail, et c'est
     précisément là qu'elles servent : `batch-jobs` était soutenu avant de s'éteindre, ce que
     six mois seuls ne montreraient pas. */
  'groupe/api-core': {
    commits: [21, 26, 30, 28, 33, 29, 34, 41, 38, 52, 61, 47],
    jours: [9, 11, 12, 11, 13, 12, 12, 15, 14, 18, 19, 13],
    auteurs: [2, 3, 3, 3, 4, 3, 3, 4, 3, 5, 5, 4],
  },
  'groupe/webapp-front': {
    commits: [24, 20, 23, 26, 22, 20, 22, 19, 25, 21, 18, 23],
    jours: [10, 9, 10, 11, 9, 9, 9, 8, 11, 10, 8, 7],
    auteurs: [2, 2, 2, 3, 2, 2, 2, 2, 3, 2, 2, 2],
  },
  'groupe/batch-jobs': {
    commits: [28, 31, 26, 24, 21, 19, 17, 12, 9, 4, 0, 0],
    jours: [11, 13, 11, 10, 9, 8, 7, 6, 4, 2, 0, 0],
    auteurs: [3, 3, 2, 2, 2, 2, 2, 2, 1, 1, 0, 0],
  },
};
{
  const ins = db.prepare(`INSERT OR REPLACE INTO commit_activity (repo_id, month, commits, authors, active_days, partiel, fetched_at)
                          VALUES (?,?,?,?,?,0,?)`);
  for (const [projet, a2] of Object.entries(ACTIVITE)) {
    moisDemo.forEach((m, i) => ins.run(repoIds[projet], m, a2.commits[i], a2.auteurs[i], a2.jours[i], at(0.1)));
  }
}

// ---------- consommation de tokens (dashboard coût + tendance hebdo) ----------
const KINDS = [['review', 5200], ['explain', 1500], ['task', 9000], ['explore', 3200], ['modify', 2600]];
for (let d = 55; d >= 0; d -= 2) {
  for (const [kind, base] of KINDS) {
    if ((d + kind.length) % 3 === 0) continue; // un peu de creux
    const tok = base + ((d * 37) % 1800);
    db.prepare('INSERT INTO usage (kind, prompt_chars, output_chars, tokens_est, created_at) VALUES (?,?,?,?,?)')
      .run(kind, tok * 3, tok, tok, iso(d));
  }
}

// ---------- feed (footer vivant) ----------
db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)').run('mr_opened', 201, 'groupe/api-core', 'lina', L('Ajout endpoint /health', 'Add /health endpoint'), at(0.1));
db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)').run('mr_merged', 190, 'groupe/webapp-front', 'sofia', L('Accessibilité : labels et focus', 'Accessibility: labels and focus'), at(0.5));
db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)').run('mr_opened', 203, 'groupe/webapp-front', 'karim', L('Refonte connexion', 'Login redesign'), at(1));

// ---------- sessions Dev IA ----------
// task.branch / base_branch sont NOT NULL (schéma mono-projet historique) : on les
// renseigne même si l'état réel vit désormais dans task_target.
// Cette session a choisi l'autre binaire : sa carte porte le badge, son édition le relit.
const t1 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, cli_id, cli_name, label, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  .run(repoIds['groupe/api-core'], L('Ajouter un endpoint /metrics au format Prometheus', 'Add a /metrics endpoint in Prometheus format'), 'ai/metrics-endpoint', 'main', 'pushed', 'code', cliOllama, 'Ollama local', L('Endpoint /metrics', '/metrics endpoint'), at(4), at(4));
db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, mr_iid, mr_url, mr_merged, session_key, session_backend, session_cwd, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
  .run(t1.lastInsertRowid, repoIds['groupe/api-core'], 'ai/metrics-endpoint', 'main', 'pushed', 250, 'https://gitlab.demo/groupe/api-core/-/merge_requests/250', 1,
    '6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'claude', '/home/moi/clones/groupe-api-core', at(4));
// Projet lié EN LECTURE SEULE, pour que la modale de session ait un exemple à montrer :
// le front consomme `/metrics` que cette session ajoute, d'où le besoin de son contexte.
db.prepare('INSERT INTO task_context_repo (task_id, repo_id, branch) VALUES (?,?,?)')
  .run(t1.lastInsertRowid, repoIds['groupe/webapp-front'], 'main');
/* REPRISE APRÈS MERGE : cette session a déjà été reprise une fois — la MR !247 mergée reste sur la ligne en « MR
   précédente », et !250, mergée à son tour, propose de nouveau « Reprendre après merge ». Elle est née d'un ticket :
   ses suivis proposent les commentaires de PROJ-1421. */
db.prepare('UPDATE task_target SET mr_history = ? WHERE task_id = ?').run(JSON.stringify([{
  iid: 247, url: 'https://gitlab.demo/groupe/api-core/-/merge_requests/247', branch: 'ai/metrics', target: 'main', merged_at: at(6),
}]), t1.lastInsertRowid);
db.prepare('UPDATE task SET jira_key = ? WHERE id = ?').run('PROJ-1421', t1.lastInsertRowid);
/* LA JAUGE DU CONTEXTE de sa session d'agent : 142k sur 200k, déjà orange — de quoi montrer quand compacter. Posée
   avec le handle dans `local_session` (le drain du handle, au premier démarrage, ne remplace pas une ligne présente). */
db.prepare(`INSERT INTO local_session (scope, ref, session_key, session_backend, session_cwd, context_tokens, context_limit, context_model, context_at, updated_at)
  SELECT 'task_target', uid, '6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'claude', '/home/moi/clones/groupe-api-core', 142300, 200000, 'claude-sonnet-5-5', ?, ?
  FROM task_target WHERE task_id = ?`).run(at(4), at(4), t1.lastInsertRowid);
/* LES ITÉRATIONS DE CETTE SESSION, avec le diff de CHACUNE. C'est ce qui rend démontrable la
   relecture d'un seul suivi : le lancement pose l'endpoint, le premier suivi ajoute un label
   par route, le second n'écrit qu'un paragraphe de README. Sans diffs séparés, relire ce
   dernier suivi obligerait à relire les trois. Les chemins sont ceux de l'arborescence fictive
   du projet (`src/demo-diff.js`) — un diff qui citerait un fichier absent de l'arbre ne serait
   marqué nulle part dans la colonne de gauche. */
const tgt1 = db.prepare('SELECT id FROM task_target WHERE task_id = ?').get(t1.lastInsertRowid).id;
const PASSES_T1 = [
  {
    kind: 'run', jours: 4.3,
    prompt: L('Ajouter un endpoint /metrics au format Prometheus', 'Add a /metrics endpoint in Prometheus format'),
    out: L(`## Ce que j'ai fait\n\n- Ajouté \`src/metrics.js\` : registre en mémoire et rendu au format texte Prometheus.\n- Branché \`GET /metrics\` dans \`src/index.js\`.\n\n## Point d'attention\n\nLes compteurs sont globaux : aucune dimension par route pour l'instant.\n`, `## What I did\n\n- Added \`src/metrics.js\`: in-memory registry and rendering in the Prometheus text format.\n- Wired \`GET /metrics\` into \`src/index.js\`.\n\n## Point to watch\n\nThe counters are global: no per-route dimension for now.\n`),
    diff: `diff --git a/src/metrics.js b/src/metrics.js
new file mode 100644
index 0000000..a1b2c3d
--- /dev/null
+++ b/src/metrics.js
@@ -0,0 +1,18 @@
+'use strict';
+
+const compteurs = new Map();
+
+function incrementer(nom) {
+  compteurs.set(nom, (compteurs.get(nom) || 0) + 1);
+}
+
+function rendu() {
+  const lignes = [];
+  for (const [nom, valeur] of compteurs) {
+    lignes.push(\`# TYPE \${nom} counter\`);
+    lignes.push(\`\${nom} \${valeur}\`);
+  }
+  return \`\${lignes.join('\\n')}\\n\`;
+}
+
+module.exports = { incrementer, rendu };
diff --git a/src/index.js b/src/index.js
index 4d5e6f7..8a9b0c1 100644
--- a/src/index.js
+++ b/src/index.js
@@ -12,6 +12,11 @@ const app = express();
 app.get('/health', (req, res) => res.json({ ok: true }));
 
+app.get('/metrics', (req, res) => {
+  res.type('text/plain');
+  res.send(metrics.rendu());
+});
+
 app.listen(process.env.PORT || 3000);
`,
  },
  {
    kind: 'followup', jours: 4.15, favori: true, titre: L('un label par route', 'one label per route'),
    prompt: L('Les compteurs sont trop grossiers : mets un label par route, sinon on ne peut pas isoler /webhooks.', 'The counters are too coarse: add one label per route, otherwise we cannot isolate /webhooks.'),
    out: L(`## Ce que j'ai fait\n\n- \`incrementer(nom, labels)\` accepte désormais un objet de labels, rendu au format Prometheus.\n- Le compteur de requêtes porte \`route\`.\n`, `## What I did\n\n- \`incrementer(nom, labels)\` now accepts an object of labels, rendered in the Prometheus format.\n- The request counter carries \`route\`.\n`),
    diff: `diff --git a/src/metrics.js b/src/metrics.js
index a1b2c3d..b2c3d4e 100644
--- a/src/metrics.js
+++ b/src/metrics.js
@@ -3,14 +3,20 @@
 const compteurs = new Map();
 
-function incrementer(nom) {
-  compteurs.set(nom, (compteurs.get(nom) || 0) + 1);
+function cle(nom, labels) {
+  const paires = Object.entries(labels || {}).map(([k, v]) => \`\${k}="\${v}"\`);
+  return paires.length ? \`\${nom}{\${paires.join(',')}}\` : nom;
+}
+
+function incrementer(nom, labels) {
+  const k = cle(nom, labels);
+  compteurs.set(k, (compteurs.get(k) || 0) + 1);
 }
`,
  },
  {
    kind: 'followup', jours: 4.05,
    prompt: L('Ajoute un paragraphe dans le README qui explique ce qu\'expose /metrics.', 'Add a paragraph to the README explaining what /metrics exposes.'),
    out: L(`## Ce que j'ai fait\n\n- Ajouté une section « Métriques » au README : ce qui est exposé, sous quels labels, et comment brancher Prometheus dessus.\n\nAucun changement de code.\n`, `## What I did\n\n- Added a “Metrics” section to the README: what is exposed, under which labels, and how to plug Prometheus into it.\n\nNo code change.\n`),
    diff: L(`diff --git a/README.md b/README.md
index 1122334..5566778 100644
--- a/README.md
+++ b/README.md
@@ -24,6 +24,13 @@ npm start
 
+## Métriques
+
+\`GET /metrics\` expose les compteurs au format texte Prometheus. Chaque compteur de requêtes
+porte un label \`route\`, ce qui permet d'isoler \`/webhooks\` du reste du trafic.
+
+Aucune authentification : l'endpoint est destiné au réseau interne.
+
 ## Tests
`, `diff --git a/README.md b/README.md
index 1122334..5566778 100644
--- a/README.md
+++ b/README.md
@@ -24,6 +24,13 @@ npm start
 
+## Metrics
+
+\`GET /metrics\` exposes the counters in the Prometheus text format. Each request counter
+carries a \`route\` label, which makes it possible to isolate \`/webhooks\` from the rest of the traffic.
+
+No authentication: the endpoint is meant for the internal network.
+
 ## Tests
`),
  },
];
{
  const dossier = ensureDir(path.join(TASKS_DIR, String(t1.lastInsertRowid), String(tgt1)));
  PASSES_T1.forEach((passe, i) => {
    const n = i + 1;
    const sortie = path.join(dossier, `output-v${n}.md`);
    fs.writeFileSync(sortie, passe.out, 'utf8');
    db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at, favori, titre)
      VALUES ('task',?,?,?,?,?,?,?,?,?)`)
      .run(t1.lastInsertRowid, tgt1, n, passe.kind, passe.prompt, sortie, at(passe.jours),
        passe.favori ? 1 : 0, passe.titre || null);
    /* SEULE LA DERNIÈRE ITÉRATION GARDE SON DIFF — et c'est `attacherDiff` qui applique la
       règle, ici comme en production : semer les trois patchs à la main puis en effacer deux
       aurait fabriqué à la main l'état que le code sait produire. */
    agentpassDemo.attacherDiff('task', t1.lastInsertRowid, tgt1, n,
      { baseSha: `demo${n}base`, headSha: `demo${n}head`, diff: passe.diff });
  });
  db.prepare('UPDATE task_target SET output_path = ? WHERE id = ?')
    .run(path.join(dossier, `output-v${PASSES_T1.length}.md`), tgt1);
}
/* « UN SEUL AGENT POUR TOUS LES DÉPÔTS » : une migration qui traverse l'application et ses librairies internes. Un
   seul agent, une seule passe (sur la première ligne) ; trois dépôts modifiés, poussés, leur MR ouverte ; le
   quatrième « inchangé » ; un suivi enregistré sur la carte. */
{
  const depots = ['groupe/portail-client', 'groupe/facturation', 'groupe/webhooks-php', 'groupe/back-office'];
  const noms = ['portail-client', 'facturation', 'webhooks-php', 'back-office'];
  const tc = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, commune, label, commit_message, created_at, updated_at, finished_at)
    VALUES (?,?,?,?,?,?,1,?,?,?,?,?)`).run(repoIds[depots[0]],
    L('Passe portail-client en PHP 8.3. Ses librairies internes (facturation, webhooks-php, back-office) doivent suivre : si composer refuse une version, corrige la librairie puis reviens au portail.', 'Move portail-client to PHP 8.3. Its internal libraries (facturation, webhooks-php, back-office) must follow: if composer rejects a version, fix the library then come back to the portal.'),
    'ai/php-8.3', 'main', 'pushed', 'code', L('Migration PHP 8.3 — app et librairies', 'PHP 8.3 migration — app and libraries'), 'chore: migrate to PHP 8.3', at(0.4), at(0.3), at(0.3));
  const insT = db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, espace_nom, mr_iid, mr_url, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  depots.forEach((p, i) => insT.run(tc.lastInsertRowid, repoIds[p], 'ai/php-8.3', 'main', i === 3 ? 'unchanged' : 'pushed',
    i === 3 ? null : `c0ffee${i}a1b2c3d4e5f60718293a4b5c6d7e8f9`, noms[i],
    i === 3 ? null : 271 + i, i === 3 ? null : `https://gitlab.demo/${p}/-/merge_requests/${271 + i}`, at(0.3)));
  db.prepare('UPDATE task SET auto_push = 1, followup_draft = ? WHERE id = ?')
    .run(L('Ajoute la CI PHP 8.3 dans les trois dépôts modifiés.', 'Add the PHP 8.3 CI to the three modified repositories.'), tc.lastInsertRowid);
  const porteuse = db.prepare('SELECT id FROM task_target WHERE task_id = ? ORDER BY id LIMIT 1').get(tc.lastInsertRowid).id;
  const dossier = ensureDir(path.join(TASKS_DIR, String(tc.lastInsertRowid), String(porteuse)));
  const sortie = path.join(dossier, 'output-v1.md');
  fs.writeFileSync(sortie, L(`## Bilan par dépôt

- \`portail-client/\` : \`composer.json\` en \`php: ^8.3\`, propriétés typées dans \`src/Panier.php\`, \`utf8_encode\` retiré.
- \`facturation/\` : composer refusait la contrainte \`php: ^7.4\` — passée en \`^8.1\`, \`each()\` remplacé dans \`src/Arrondi.php\`.
- \`webhooks-php/\` : paramètre optionnel avant un obligatoire (déprécié en 8.0) corrigé dans \`src/Signature.php\`.
- \`back-office/\` : rien — déjà compatible 8.3.

J'ai relancé \`composer update\` dans \`portail-client/\` après chaque correction de librairie : il passe.
`, `## Summary per repository

- \`portail-client/\`: \`composer.json\` set to \`php: ^8.3\`, typed properties in \`src/Panier.php\`, \`utf8_encode\` removed.
- \`facturation/\`: composer rejected the \`php: ^7.4\` constraint — moved to \`^8.1\`, \`each()\` replaced in \`src/Arrondi.php\`.
- \`webhooks-php/\`: optional parameter before a required one (deprecated in 8.0) fixed in \`src/Signature.php\`.
- \`back-office/\`: nothing — already compatible with 8.3.

I re-ran \`composer update\` in \`portail-client/\` after each library fix: it passes.
`), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,1,'run',?,?,?)`)
    .run(tc.lastInsertRowid, porteuse, L('Réalise la tâche de développement suivante dans les dépôts de l’espace de travail décrit plus bas. …\n\nESPACE DE TRAVAIL COMMUN — cette session porte sur 4 dépôts…', 'Carry out the following development task in the repositories of the workspace described below. …\n\nSHARED WORKSPACE — this session covers 4 repositories…'), sortie, at(0.3));
  db.prepare('UPDATE task_target SET output_path = ? WHERE id = ?').run(sortie, porteuse);
}
/* Un suivi écrit PENDANT que la session travaillait, et toujours pas envoyé : c'est l'état
   qu'on veut montrer. Il attend un geste — la case « automatiquement » est décochée, donc rien
   ne le déclenche à la fin de la session. */
db.prepare('UPDATE task SET followup_draft = ? WHERE id = ?')
  .run(L('Ajoute aussi un compteur des erreurs 5xx, et un mot dans le README.', 'Also add a counter of 5xx errors, and a word in the README.'), t1.lastInsertRowid);
const t2 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, created_at, updated_at, md_path) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(repoIds['groupe/batch-jobs'], L('Comment est gérée la reprise sur erreur dans les jobs ?', 'How is error recovery handled in the jobs?'), '', '', 'done', 'explore', at(6), at(6), path.join(TASKS_DIR, 'demo-explore.md'));
/* Cible explicite : sans elle, c'est le backfill de `db.js` qui en crée une au démarrage —
   donc sans session, et la carte n'aurait pas son « Reprendre au terminal ». Une exploration
   tourne dans UNE session pour tous ses dépôts, dont le répertoire de travail est la RACINE
   des clones et non un dépôt : c'est pourquoi la commande vit au niveau de la session. */
db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, session_key, session_backend, session_cwd, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(t2.lastInsertRowid, repoIds['groupe/batch-jobs'], '', '', 'done',
    '3f2a9c14-7b0e-4d55-9c31-8ae61f0c2b47', 'claude', '/home/moi/clones', at(6));
/* Une exploration MULTI-DÉPÔTS : c'est le cas où la liste de projets se replie, et il
   n'existait aucun exemple à l'écran. Une question transverse est d'ailleurs l'usage le plus
   naturel de l'exploration — on cherche rarement dans un seul dépôt. */
const t2b = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, created_at, updated_at, md_path) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(repoIds['groupe/api-core'], L('Où est vérifié le jeton d’authentification, et le contrat est-il le même partout ?', 'Where is the authentication token verified, and is the contract the same everywhere?'), '', '', 'done', 'explore', at(3), at(3), path.join(TASKS_DIR, 'demo-explore-multi.md'));
for (const projet of ['groupe/api-core', 'groupe/webapp-front', 'groupe/batch-jobs']) {
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, session_key, session_backend, session_cwd, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(t2b.lastInsertRowid, repoIds[projet], '', '', 'done',
      '9d41b2ee-3c07-42a8-9f10-5b2c7e8d0a13', 'claude', '/home/moi/clones', at(3));
}

ensureDir(TASKS_DIR);
fs.writeFileSync(path.join(TASKS_DIR, 'demo-explore-multi.md'), L('# Vérification du jeton — synthèse\n\nTrois implémentations coexistent : un middleware Express dans `api-core`, un intercepteur côté `webapp-front`, et une vérification maison dans `batch-jobs` qui n’applique pas la même tolérance d’horloge…\n', '# Token verification — summary\n\nThree implementations coexist: an Express middleware in `api-core`, an interceptor on the `webapp-front` side, and a home-made check in `batch-jobs` that does not apply the same clock tolerance…\n'), 'utf8');
fs.writeFileSync(path.join(TASKS_DIR, 'demo-explore.md'), L('# Reprise sur erreur — synthèse\n\nLes jobs utilisent un état persistant en base et rejouent les lots échoués au prochain passage…\n', '# Error recovery — summary\n\nThe jobs use a persistent state in the database and replay the failed batches on the next run…\n'), 'utf8');

// Session « l'IA pose une question » (ask → stop → resume) EN ATTENTE : montre le formulaire
// de réponses sur la carte. La session s'est arrêtée pour demander une décision structurante.
const t3 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, ask_questions, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)')
  .run(repoIds['groupe/webapp-front'], L('Ajoute un mécanisme de retry sur les appels au PSP de paiement, avec back-off exponentiel.', 'Add a retry mechanism on the calls to the payment PSP, with exponential back-off.'), 'ai/psp-retry', 'main', 'needs_input', 'code', at(0.3), at(0.3));
db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, questions_json, updated_at) VALUES (?,?,?,?,?,?,?)')
  .run(t3.lastInsertRowid, repoIds['groupe/webapp-front'], 'ai/psp-retry', 'main', 'needs_input', JSON.stringify([
    { id: 'q1', question: L('Où placer la logique de retry ?', 'Where should the retry logic go?'), context: L('Le dépôt a deux conventions : un décorateur dans src/shared, ou un middleware HTTP.', 'The repository has two conventions: a decorator in src/shared, or an HTTP middleware.'), options: [
      { value: 'decorator', label: L('Décorateur (cohérent avec OrderService)', 'Decorator (consistent with OrderService)') },
      { value: 'middleware', label: L('Middleware HTTP (cohérent avec PaymentClient)', 'HTTP middleware (consistent with PaymentClient)') },
    ], answer: null },
    { id: 'q2', question: L('Combien de tentatives au maximum avant d’abandonner ?', 'How many attempts at most before giving up?'), context: L('Aucune valeur n’est imposée par le code existant.', 'No value is imposed by the existing code.'), options: null, answer: null },
  ]), at(0.3));

/* LA SESSION PARTAGÉE « DE CLAIRE », reprenable sur ce poste : une session de codage reçue du dépôt
   d'équipe (ici : son auteur semé dans l'état local, comme la synchro le ferait), branche poussée,
   deux passes, et une question en attente — le bouton dit « Répondre et reprendre sur ce poste ». */
{
  const tC = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, ask_questions, shared, label, created_at, updated_at) VALUES (?,?,?,?,?,?,1,1,?,?,?)')
    .run(repoIds['groupe/tarification'], L('Introduis des paliers de remise (5 %, 10 %, 15 %) selon le volume annuel, configurables par pays.', 'Introduce discount tiers (5%, 10%, 15%) based on annual volume, configurable per country.'),
      'feature/remise-paliers', 'main', 'needs_input', 'code', L('Paliers de remise par pays', 'Discount tiers per country'), at(2), at(0.5));
  const tgC = Number(db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, push_command, questions_json, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(tC.lastInsertRowid, repoIds['groupe/tarification'], 'feature/remise-paliers', 'main', 'needs_input', require('crypto').randomBytes(20).toString('hex'),
    'git push -u origin feature/remise-paliers', JSON.stringify([
      { id: 'q1', question: L('Les paliers se cumulent-ils avec la remise fidélité ?', 'Do the tiers stack with the loyalty discount?'), context: L('Le code applique aujourd’hui une seule remise, la plus forte.', 'Today the code applies a single discount, the highest one.'), options: [
        { value: 'cumul', label: L('Oui, cumul plafonné à 20 %', 'Yes, stacked and capped at 20%') }, { value: 'max', label: L('Non, la plus forte seulement', 'No, the highest one only') }], answer: null },
    ]), at(0.5)).lastInsertRowid);
  const dossierC = ensureDir(path.join(TASKS_DIR, String(tC.lastInsertRowid), String(tgC)));
  [
    { kind: 'run', prompt: L('Introduis des paliers de remise (5 %, 10 %, 15 %) selon le volume annuel, configurables par pays.', 'Introduce discount tiers (5%, 10%, 15%) based on annual volume, configurable per country.'), out: L('# Retour de l’IA\n\nJ’ai ajouté `src/remise/paliers.js` (lecture des paliers par pays) et branché le calcul dans `calcul.js`. Les tests existants passent ; j’en ai ajouté trois sur les bornes.', '# AI output\n\nI added `src/remise/paliers.js` (reads the tiers per country) and wired the calculation into `calcul.js`. The existing tests pass; I added three on the boundaries.'), jours: 2 },
    { kind: 'followup', prompt: L('Les paliers doivent se lire dans la configuration par pays, pas dans une table en dur.', 'The tiers must be read from the per-country configuration, not from a hard-coded table.'), out: L('# Retour de l’IA\n\nLes paliers viennent maintenant de `config/remises/<pays>.json`, avec un défaut. Je me suis arrêté sur une question : les paliers se cumulent-ils avec la remise fidélité ?', '# AI output\n\nThe tiers now come from `config/remises/<pays>.json`, with a default. I stopped on a question: do the tiers stack with the loyalty discount?'), jours: 0.5 },
  ].forEach((passe, i) => {
    const sortie = path.join(dossierC, `output-v${i + 1}.md`);
    fs.writeFileSync(sortie, passe.out, 'utf8');
    db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,?,?,?,?,?)`)
      .run(tC.lastInsertRowid, tgC, i + 1, passe.kind, passe.prompt, sortie, at(passe.jours));
  });
  const uidC = db.prepare('SELECT uid FROM task WHERE id = ?').get(tC.lastInsertRowid).uid;
  // eslint-disable-next-line global-require
  const etatDemo = require('../src/data/localstate').etat;
  // eslint-disable-next-line global-require
  const storeDemo = require('../src/data/store');
  /* Le chemin est celui que le dépôt de données donnerait à cette session (`cheminSur`), jamais écrit à la
     main : c'est sous ce chemin que la carte et la page Équipe relisent l'auteur, et c'est à ce nom que le
     dépôt de démonstration (src/demo/shared.js) commite le fichier. */
  const cheminTache = (id) => storeDemo.cheminSur('task', db.prepare('SELECT * FROM task WHERE id = ?').get(id));
  etatDemo.ecrire('author', cheminTache(tC.lastInsertRowid), 'name', 'Claire');
  /* LA PAGE ÉQUIPE « NOTRE MATIN » : deux auteurs fictifs dans le dépôt de données de démonstration —
     Claire a synchronisé il y a dix minutes, Ali est silencieux depuis cinq jours ouvrés (Réglages →
     Données partagées le liste, la page Équipe compte « 1 poste silencieux ») ; des décisions attendent
     (la review d'Ali sur une MR de Claire, voir plus bas). La question de Claire ci-dessus est reprise
     par ma session : prise en charge, elle n'attend plus personne et la page ne la liste pas — la
     filiation se lit sur les cartes Dev IA. */
  etatDemo.ecrire('author_last', 'Claire', 'at', new Date(Date.now() - 10 * 60000).toISOString());
  etatDemo.ecrire('author_last', 'Ali', 'at', at(7));
  const tR = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, shared, label, resumed_from_uid, resumed_target_uid, created_at, updated_at, finished_at) VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?)')
    .run(repoIds['groupe/tarification'], L('Réponse : cumul plafonné à 20 %. Termine les paliers et ajoute les tests par pays.', 'Answer: stacked, capped at 20%. Finish the tiers and add the per-country tests.'), 'feature/remise-paliers-reprise-amady', 'feature/remise-paliers', 'done', 'code',
      L('Reprise de la session de Claire', "Takeover of Claire's session"), uidC, db.prepare('SELECT uid FROM task_target WHERE id = ?').get(tgC).uid, at(1), at(1), at(1));
  db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at) VALUES (?,?,?,?,?,?,?)`)
    .run(tR.lastInsertRowid, repoIds['groupe/tarification'], 'feature/remise-paliers-reprise-amady', 'feature/remise-paliers', 'committed', require('crypto').randomBytes(20).toString('hex'), at(1));
  /* La reprise est À MOI : son fichier porte mon nom git, comme si je l'avais poussé — la carte dit
     « partagé par moi », et « reprise de #6 ». */
  // eslint-disable-next-line global-require
  const moiDemo = require('../src/core/identite').nom();
  if (moiDemo) etatDemo.ecrire('author', cheminTache(tR.lastInsertRowid), 'name', moiDemo);
  /* « DEMANDER À UN COLLÈGUE » : Claire ne s'est pas contentée de partager sa session en attente, elle me l'a
     DEMANDÉE — la carte dit « Claire te demande », avec son mot. Je l'ai reprise (ci-dessus) : pour moi c'est
     répondu, elle ne compte plus dans « À faire ». Sans nom git sur le poste, pas de demande : elle ne serait
     adressée à personne. */
  if (moiDemo) {
    db.prepare('UPDATE task SET asked_to = ?, asked_by = ?, asked_at = ?, asked_note = ? WHERE id = ?')
      .run(moiDemo, 'Claire', at(1.2), L('Tu as écrit le calcul des remises : le cumul est-il plafonné ?', 'You wrote the discount calculation: is the stacking capped?'), tC.lastInsertRowid);
    /* LA SESSION D'ÉQUIPE : la discussion est ouverte sur la session de Claire, j'y participe. Son fil raconte
       l'histoire — sa demande, ma réponse, puis ma reprise. L'auteur d'un message est celui de son fichier
       (`data/auteurs.js`) : semé dans l'état local, comme pour la session. */
    db.prepare('UPDATE task SET discussion = 1, participants_json = ? WHERE id = ?').run(JSON.stringify([moiDemo, 'Ali']), tC.lastInsertRowid);
    const msg = db.prepare("INSERT INTO session_message (uid, session_uid, kind, body, cible, etape, created_at, updated_at) VALUES (?,?,?,?,?,'question',?,?)");
    const fil = (kind, body, cible, jours, auteur) => {
      // eslint-disable-next-line global-require
      const uid = require('../src/core/ulid').ulid();
      msg.run(uid, uidC, kind, body, cible, at(jours), at(jours));
      etatDemo.ecrire('author', storeDemo.cheminSur('session_message', db.prepare('SELECT * FROM session_message WHERE uid = ?').get(uid)), 'name', auteur);
      return uid;
    };
    fil('demande', L('Tu as écrit le calcul des remises : le cumul est-il plafonné ?', 'You wrote the discount calculation: is the stacking capped?'), moiDemo, 1.2, 'Claire');
    fil('message', L('Oui, plafonné à 20 % : au-delà le service facturation refuse la ligne.', 'Yes, capped at 20%: beyond that the billing service rejects the line.'), null, 1.15, moiDemo);
    fil('message', L('Attention au Portugal, le plafond y est à 15 %.', 'Mind Portugal, the cap there is 15%.'), null, 1.1, 'Ali');
    fil('reprise', '', null, 1, moiDemo);
    /* Ali a demandé l'avis de SON agent sur la question : la réponse est un message comme un autre, marqué IA. */
    const avisIa = fil('message', L('**Un plafond par pays**, lu dans une table plutôt qu’en dur.\n\n- Le code compare déjà `pays` pour la TVA : le plafond y a sa place.\n- Risque non relevé : les remises déjà émises au-delà de 15 % au Portugal.\n- À trancher : qui tient la table à jour.', '**One cap per country**, read from a table rather than hard-coded.\n\n- The code already compares `pays` for VAT: the cap belongs there.\n- Risk not raised: the discounts already issued above 15% in Portugal.\n- To decide: who keeps the table up to date.'), null, 0.6, 'Ali');
    db.prepare('UPDATE session_message SET ia = 1, question = ? WHERE uid = ?').run(L('Plafond unique ou par pays ?', 'A single cap or one per country?'), avisIa);
    /* Puis Claire demande l'avis de TOUTE l'équipe sur la question de l'agent : la session est dans mon « À faire »
       à ce titre, jusqu'à ce que j'écrive dans le fil. */
    fil('demande', L('Avant que je réponde à l’agent : on garde un plafond par pays ?', 'Before I answer the agent: do we keep one cap per country?'), null, 0.2, 'Claire');
    /* UNE NOUVELLE D'ÉQUIPE DANS LE BRIEF (`notes/equipe.js`) : Claire a répondu dans le fil de MA session (la
       reprise). Le point de départ des nouvelles d'équipe est posé deux jours plus tôt, sans quoi la première
       lecture ne dirait rien. */
    {
      // eslint-disable-next-line global-require
      const uid = require('../src/core/ulid').ulid();
      msg.run(uid, db.prepare('SELECT uid FROM task WHERE id = ?').get(tR.lastInsertRowid).uid, 'message', L('Vu ta reprise : les tests par pays passent chez moi aussi.', 'Saw your takeover: the per-country tests pass on my side too.'), null, at(0.1), at(0.1));
      etatDemo.ecrire('author', storeDemo.cheminSur('session_message', db.prepare('SELECT * FROM session_message WHERE uid = ?').get(uid)), 'name', 'Claire');
      etatDemo.ecrire('equipe', 'poste', 'init', at(2));
    }
    /* Le relevé des lenteurs (Réglages → Général) : quelques jours de totaux, dont une vraie lenteur et deux gestes
       répétés — sans quoi l'écran dirait « rien de relevé ». */
    {
      // eslint-disable-next-line global-require
      const mesures = require('../src/data/mesures');
      const gestes = [
        ['review', '#btnDiscover', 6, 2300, 4100, 1.2, 'POST /discover', 3900], ['review', '[data-seg=reviewed]', 14, 140, 420, 2.4],
        ['review', 'button.card-open', 12, 380, 900, 3.1], ['task', '[data-tab=review]', 9, 210, 600, 1],
        ['admin', '[data-sub=rules]', 4, 640, 1300, 2, 'GET /rules', 1200], ['mrModal', '#aMore', 5, 60, 110, 1.5],
      ];
      for (const j of [3, 2, 1, 0]) {
        mesures.enregistrer(gestes.map(([ecran, action, n, moy, max, clics, appel = '', appelMs = 0]) => ({
          ecran, action, n, ms: n * moy, max, lents: moy >= 1000 ? n : 0, clics: Math.round(n * clics), appel, appel_ms: appelMs,
        })), new Date(Date.now() - j * 86400e3));
      }
    }
    db.prepare('UPDATE task SET avis_at = ?, avis_etape = ?, avis_note = ? WHERE id = ?')
      .run(at(0.2), 'question', L('Avant que je réponde à l’agent : on garde un plafond par pays ?', 'Before I answer the agent: do we keep one cap per country?'), tC.lastInsertRowid);
  }
  // compté plus bas, avec les autres (`counts` n'existe pas encore ici)
}

/* Session MULTI-DÉPÔTS partiellement en échec : le cas où « relancer » en bloc coûte cher.
   Deux projets sont passés, deux ont échoué — on voit donc le bouton « Lancer » par projet, le
   raccourci « Relancer les projets en échec », et « Vérifier l'état des branches ». C'est
   exactement la situation qui a motivé ces trois ajouts. */
const t5 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, auto_push, last_error, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?)')
  .run(repoIds['groupe/api-core'], L('Ajoute un timeout de 30 s sur tous les appels HTTP sortants, et un log structuré en cas de dépassement.', 'Add a 30 s timeout on all outgoing HTTP calls, and a structured log when it is exceeded.'),
    'feature/http-timeout', 'main', 'error', 'code', L('push refusé : la branche distante a divergé', 'push refused: the remote branch has diverged'), at(0.6), at(0.6));
const MULTI = [
  ['groupe/api-core', 'committed', null],
  ['groupe/webapp-front', 'error', L('push refusé : la branche distante a divergé', 'push refused: the remote branch has diverged')],
  ['groupe/batch-jobs', 'error', L('L’IA n’a modifié aucun fichier — elle a répondu au lieu de coder :\n\n« Je ne trouve aucun appel HTTP sortant dans ce dépôt. »', 'The AI changed no files — it replied instead of coding:\n\n“I cannot find any outgoing HTTP call in this repository.”')],
  ['acme/design-system', 'pushed', null],
];
for (const [projet, statut, err] of MULTI) {
  db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, last_error, updated_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    t5.lastInsertRowid, repoIds[projet], 'feature/http-timeout', 'main', statut,
    statut === 'error' ? null : 'c0ffee1', err, at(0.6),
  );
}

/* Session « PLANIFIER D'ABORD » dont le plan attend son approbation : la ligne du projet montre
   « Lire le plan », la remarque facultative et « Approuver et coder ». */
const t6 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, plan_first, label, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?)')
  .run(repoIds['groupe/api-core'], L('Ajoute un cache LRU de 5 minutes sur GET /catalog/products, invalidé à chaque écriture du catalogue.', 'Add a 5-minute LRU cache on GET /catalog/products, invalidated on every catalogue write.'),
    'ai/catalog-cache', 'main', 'planned', 'code', L('Cache du catalogue', 'Catalogue cache'), at(0.2), at(0.2));
{
  const tg = db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at) VALUES (?,?,?,?,?,?)')
    .run(t6.lastInsertRowid, repoIds['groupe/api-core'], 'ai/catalog-cache', 'main', 'planned', at(0.2));
  const dir = ensureDir(path.join(TASKS_DIR, String(t6.lastInsertRowid), String(tg.lastInsertRowid)));
  const f = path.join(dir, 'output-v1.md');
  fs.writeFileSync(f, [L('# Plan — cache du catalogue', '# Plan — catalogue cache'), '',
    L('1. `src/catalog/service.js` : envelopper `listProducts()` dans un cache LRU (clé = filtres, TTL 5 min) via `lru-cache`, déjà en dépendance.', '1. `src/catalog/service.js`: wrap `listProducts()` in an LRU cache (key = filters, TTL 5 min) via `lru-cache`, already a dependency.'),
    L('2. `src/catalog/writes.js` : invalider le cache dans `createProduct`, `updateProduct`, `deleteProduct` — un seul point, `cache.clear()`.', '2. `src/catalog/writes.js`: invalidate the cache in `createProduct`, `updateProduct`, `deleteProduct` — a single point, `cache.clear()`.'),
    L('3. `test/catalog.test.js` : deux tests — une lecture répétée ne touche la base qu’une fois ; une écriture rend la lecture suivante fraîche.', '3. `test/catalog.test.js`: two tests — a repeated read hits the database only once; a write makes the next read fresh.'), '',
    L('**Risques** : les filtres non normalisés (ordre des clés) feraient deux entrées pour la même requête — je normalise la clé en JSON trié.', '**Risks**: non-normalised filters (key order) would make two entries for the same request — I normalise the key as sorted JSON.'), '',
    L('**Question ouverte** : faut-il aussi mettre en cache `GET /catalog/products/:id` ? Je ne le fais pas sans ton accord.', '**Open question**: should `GET /catalog/products/:id` be cached too? I will not do it without your agreement.')].join('\n'), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,1,'plan',?,?,?)`)
    .run(t6.lastInsertRowid, tg.lastInsertRowid, L('Rédige un plan d’implémentation pour : cache LRU sur le catalogue.', 'Write an implementation plan for: LRU cache on the catalogue.'), f, at(0.2));
  /* UN TOUR DE RETOURS : le plan a été régénéré une fois (« pas de cache sur /:id, et un TTL
     configurable ») — la ligne attend encore l'approbation, avec deux itérations « plan ». */
  const f2 = path.join(dir, 'output-v2.md');
  fs.writeFileSync(f2, [L('# Plan — cache du catalogue (révisé)', '# Plan — catalogue cache (revised)'), '',
    L('1. `src/catalog/service.js` : envelopper `listProducts()` dans un cache LRU (clé = filtres normalisés en JSON trié) via `lru-cache`, déjà en dépendance.', '1. `src/catalog/service.js`: wrap `listProducts()` in an LRU cache (key = filters normalised as sorted JSON) via `lru-cache`, already a dependency.'),
    L('2. `src/config.js` : `CATALOG_CACHE_TTL_MS`, défaut 5 min — le TTL se règle sans redéployer, comme demandé.', '2. `src/config.js`: `CATALOG_CACHE_TTL_MS`, default 5 min — the TTL is set without redeploying, as requested.'),
    L('3. `src/catalog/writes.js` : invalider le cache dans `createProduct`, `updateProduct`, `deleteProduct` — un seul point, `cache.clear()`.', '3. `src/catalog/writes.js`: invalidate the cache in `createProduct`, `updateProduct`, `deleteProduct` — a single point, `cache.clear()`.'),
    L('4. `test/catalog.test.js` : trois tests — lecture répétée, écriture puis lecture fraîche, TTL à 0 = pas de cache.', '4. `test/catalog.test.js`: three tests — repeated read, write then fresh read, TTL at 0 = no cache.'), '',
    L('**Retiré suite à tes retours** : aucun cache sur `GET /catalog/products/:id`.', '**Removed following your feedback**: no cache on `GET /catalog/products/:id`.'), '',
    L('**Risques** : un TTL très long masque une écriture faite hors API (import batch) — documenté dans le README du service.', '**Risks**: a very long TTL hides a write made outside the API (batch import) — documented in the service README.')].join('\n'), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,2,'plan',?,?,?)`)
    .run(t6.lastInsertRowid, tg.lastInsertRowid, L('Retours : pas de cache sur /catalog/products/:id, et rends le TTL configurable. Réécris le plan complet.', 'Feedback: no cache on /catalog/products/:id, and make the TTL configurable. Rewrite the whole plan.'), f2, at(0.15));
  db.prepare('UPDATE task_target SET output_path = ? WHERE id = ?').run(f2, tg.lastInsertRowid);
}

/* Session « PLANIFIER D'ABORD » dont le plan a été APPROUVÉ puis codé : la ligne du projet garde « Plan approuvé »,
   qui rouvre le plan réalisé, marqué dans la liste des itérations. */
const t6b = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, plan_first, label, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?)')
  .run(repoIds['groupe/api-core'], L('Ajoute une limite de débit de 100 requêtes par minute et par clé d’API sur /search.', 'Add a rate limit of 100 requests per minute and per API key on /search.'),
    'ai/search-rate-limit', 'main', 'committed', 'code', L('Limite de débit /search', '/search rate limit'), at(1.2), at(1));
{
  const tg = db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(t6b.lastInsertRowid, repoIds['groupe/api-core'], 'ai/search-rate-limit', 'main', 'committed', 'a11ce5e', at(1));
  const dir = ensureDir(path.join(TASKS_DIR, String(t6b.lastInsertRowid), String(tg.lastInsertRowid)));
  const f1 = path.join(dir, 'output-v1.md');
  fs.writeFileSync(f1, [L('# Plan — limite de débit sur /search', '# Plan — rate limit on /search'), '',
    L('1. `src/http/ratelimit.js` : un compteur à fenêtre glissante par clé d’API, en mémoire (pas de Redis : une seule instance).', '1. `src/http/ratelimit.js`: a sliding-window counter per API key, in memory (no Redis: a single instance).'),
    L('2. `src/routes/search.js` : le middleware devant la route ; au-delà de 100/min, une 429 avec `Retry-After`.', '2. `src/routes/search.js`: the middleware in front of the route; above 100/min, a 429 with `Retry-After`.'),
    L('3. `test/search.test.js` : la 101e requête de la minute est refusée, la première de la minute suivante passe.', '3. `test/search.test.js`: the 101st request of the minute is rejected, the first of the next minute passes.')].join('\n'), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at, approved_at) VALUES ('task',?,?,1,'plan',?,?,?,?)`)
    .run(t6b.lastInsertRowid, tg.lastInsertRowid, L('Rédige un plan d’implémentation pour : limite de débit sur /search.', 'Write an implementation plan for: rate limit on /search.'), f1, at(1.2), at(1.1));
  const f2 = path.join(dir, 'output-v2.md');
  fs.writeFileSync(f2, L('Plan réalisé : middleware `ratelimit` devant /search (429 + Retry-After), trois tests ajoutés.', 'Plan carried out: `ratelimit` middleware in front of /search (429 + Retry-After), three tests added.'), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,2,'run',?,?,?)`)
    .run(t6b.lastInsertRowid, tg.lastInsertRowid, L('Le plan que tu as proposé est approuvé. Réalise-le maintenant.', 'The plan you proposed is approved. Carry it out now.'), f2, at(1));
  db.prepare('UPDATE task_target SET output_path = ? WHERE id = ?').run(f2, tg.lastInsertRowid);
}

/* Session RANGÉE + prompt LONG : les deux nouveautés de la liste réunies sur une seule fiche.
   Elle n'apparaît qu'en cochant « afficher les sessions masquées », et son prompt dépasse
   trois lignes, donc « Voir plus » s'y affiche. */
const t4 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, hidden, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)')
  .run(repoIds['groupe/api-core'], [
    L('Migre la couche de persistance des commandes vers le nouveau schéma : la table `orders` doit', 'Migrate the persistence layer of the orders to the new schema: the `orders` table must'),
    L('porter `currency` et `tax_rate` au lieu du montant TTC pré-calculé, et le total doit être', 'carry `currency` and `tax_rate` instead of the pre-computed amount including tax, and the total must be'),
    L('recalculé côté serveur à chaque lecture. Prévois une migration réversible, un backfill des', 'recomputed server-side on every read. Plan a reversible migration, a backfill of the'),
    L('lignes existantes à partir du taux en vigueur à la date de la commande, et des tests couvrant', 'existing rows from the rate in force on the date of the order, and tests covering'),
    L('les commandes multi-devises ainsi que celles créées avant le changement de taux de 2025.', 'multi-currency orders as well as those created before the 2025 rate change.'),
    L('Ne touche pas au format de l’API publique : la réponse doit rester identique octet pour octet.', 'Do not touch the format of the public API: the response must stay identical byte for byte.'),
    L('Documente la migration dans `docs/migrations/` en expliquant pourquoi le total n’est plus stocké,', 'Document the migration in `docs/migrations/`, explaining why the total is no longer stored,'),
    L('et ajoute une note dans le CHANGELOG. Si tu rencontres des commandes dont la devise est absente,', 'and add a note to the CHANGELOG. If you come across orders whose currency is missing,'),
    L('ne devine pas : arrête-toi et remonte la liste des identifiants concernés plutôt que d’appliquer', 'do not guess: stop and report the list of the identifiers concerned rather than applying'),
    L('une valeur par défaut qui serait fausse pour une partie du parc. Enfin, vérifie que les rapports', 'a default value that would be wrong for part of the orders. Finally, check that the monthly'),
    L('comptables mensuels donnent exactement les mêmes totaux avant et après migration sur les douze', 'accounting reports give exactly the same totals before and after migration over the last'),
    L('derniers mois — c’est le seul contrôle qui prouve que le backfill est correct.', 'twelve months — it is the only check that proves the backfill is correct.'),
  ].join(' '), 'ai/orders-schema', 'main', 'pushed', 'code', at(9), at(9));
db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, mr_iid, mr_url, mr_merged, updated_at) VALUES (?,?,?,?,?,?,?,1,?)')
  .run(t4.lastInsertRowid, repoIds['groupe/api-core'], 'ai/orders-schema', 'main', 'pushed', 244,
    'https://gitlab.demo/groupe/api-core/-/merge_requests/244', at(9));

// ---------- sessions récurrentes (Dev IA → Récurrentes) ----------
/* DEUX MODÈLES, deux états qu'on veut voir : un codage hebdomadaire dont la dernière session a
   ouvert sa merge request (badge ↻ sur la carte de cette session), et une exploration mensuelle
   « seulement si ça a bougé » dont la dernière échéance a été SAUTÉE faute de commit. Le mode démo
   ne lance rien tout seul (`jobs/recurrences.js`) : les modèles se montrent, ils ne tournent pas. */
{
  const { ulid } = require('../src/core/ulid');
  const jourDe = (iso) => iso.slice(0, 10);
  const insRec = db.prepare(`INSERT INTO recurrence (uid, label, kind, spec, payload_json, skip_unchanged, keep_last, paused,
      last_fired_at, last_run_at, last_task_uid, last_skip, last_skip_at, last_shas_json, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?)`);
  const recCode = ulid();
  const quandCode = at(3);
  const tR1 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, auto_push, label, triggered_by, recurrence_uid, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?,?,?)')
    .run(repoIds['groupe/api-core'], L('Mets à jour les dépendances mineures et correctives, lance les tests, et résume les changements notables dans la description de la MR.', 'Update the minor and patch dependencies, run the tests, and summarise the notable changes in the MR description.'),
      `ai/deps-${jourDe(quandCode)}`, 'main', 'pushed', 'code', L(`Dépendances à jour — ${jourDe(quandCode)}`, `Dependencies up to date — ${jourDe(quandCode)}`), 'recurrence', recCode, quandCode, quandCode);
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, mr_iid, mr_url, mr_merged, updated_at) VALUES (?,?,?,?,?,?,?,0,?)')
    .run(tR1.lastInsertRowid, repoIds['groupe/api-core'], `ai/deps-${jourDe(quandCode)}`, 'main', 'pushed', 261,
      'https://gitlab.demo/groupe/api-core/-/merge_requests/261', quandCode);
  insRec.run(recCode, L('Dépendances à jour', 'Dependencies up to date'), 'code', 'weekly mon 07:00', JSON.stringify({
    kind: 'code', prompt: L('Mets à jour les dépendances mineures et correctives, lance les tests, et résume les changements notables dans la description de la MR.', 'Update the minor and patch dependencies, run the tests, and summarise the notable changes in the MR description.'),
    commitMessage: L('chore: dépendances à jour', 'chore: dependencies up to date'), autoPush: 1, askQuestions: 0, verifierId: null, notifyJira: 0, reviewAfter: 1,
    targets: [{ repo_id: repoIds['groupe/api-core'], branch: 'ai/deps-{date}', base_branch: 'main' }], contextRepos: [], shared: 0, planFirst: 0,
  }), 0, 8, at(0), quandCode, db.prepare('SELECT uid FROM task WHERE id = ?').get(tR1.lastInsertRowid).uid, null, null, null, at(40), at(3));

  const recExplo = ulid();
  const quandExplo = at(20);
  const tR2 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, triggered_by, recurrence_uid, created_at, updated_at, md_path) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(repoIds['groupe/batch-jobs'], L('Fais l’inventaire des TODO et FIXME du code, classés par ancienneté et par risque.', 'Take an inventory of the TODO and FIXME markers in the code, sorted by age and by risk.'), '', '', 'done', 'explore',
      L(`Audit des TODO — ${jourDe(quandExplo)}`, `TODO audit — ${jourDe(quandExplo)}`), 'recurrence', recExplo, quandExplo, quandExplo, path.join(TASKS_DIR, 'demo-recurrence-todo.md'));
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at) VALUES (?,?,?,?,?,?)')
    .run(tR2.lastInsertRowid, repoIds['groupe/batch-jobs'], '', '', 'done', quandExplo);
  ensureDir(TASKS_DIR);
  fs.writeFileSync(path.join(TASKS_DIR, 'demo-recurrence-todo.md'), L('# TODO et FIXME — inventaire\n\nDouze marqueurs, dont trois de plus d’un an dans la reprise des lots échoués…\n', '# TODO and FIXME — inventory\n\nTwelve markers, three of them over a year old in the retry of failed batches…\n'), 'utf8');
  insRec.run(recExplo, L('Audit des TODO', 'TODO audit'), 'explore', 'monthly 1 07:00', JSON.stringify({
    kind: 'explore', prompt: L('Fais l’inventaire des TODO et FIXME du code, classés par ancienneté et par risque.', 'Take an inventory of the TODO and FIXME markers in the code, sorted by age and by risk.'),
    commitMessage: null, autoPush: 0, askQuestions: 0, verifierId: null, notifyJira: 0, reviewAfter: 0,
    targets: [{ repo_id: repoIds['groupe/batch-jobs'], branch: '', base_branch: null }], contextRepos: [], shared: 0, planFirst: 0,
  }), 1, 12, at(0), quandExplo, db.prepare('SELECT uid FROM task WHERE id = ?').get(tR2.lastInsertRowid).uid,
  'unchanged', at(1), JSON.stringify({ [repoIds['groupe/batch-jobs']]: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2' }), at(60), at(1));
}

// ---------- Jira → Plans : un lot de tickets ordonnancé ----------
/* UN PLAN PRÊT, de quoi tout voir sans IA : l'ordre (un ticket à créer glissé en deuxième place), deux
   compléments dont un déjà publié, un ticket à créer, une synthèse — et le prompt qui l'a produit,
   tel qu'il a été préparé. Les tickets sont ceux du Jira fictif ; PROJ-1375, déjà terminé, reste hors de l'ordre. */
{
  const planDemo = require('../src/session/plan');
  const jiraplanDemo = require('../src/integrations/jiraplan');
  const demoJiraSeed = require('../src/demo/jira');
  const cles = ['PROJ-1421', 'PROJ-1408', 'PROJ-1402', 'PROJ-1375'];
  const p = planDemo.creer({
    label: L('Paiement et panier', 'Payment and cart'), epic_keys: ['PROJ-1100', 'PROJ-1050'], ticket_keys: cles,
    repo_ids: [repoIds['groupe/api-core'], repoIds['groupe/webapp-front']], repo_branches: { [repoIds['groupe/api-core']]: 'main' },
    complement: L('Le paiement en 3× doit sortir avant la fin du sprint ; l’équipe front est réduite de moitié cette semaine.', 'Payment in 3 instalments must ship before the end of the sprint; the front-end team is at half strength this week.'),
    include_comments: false, ask_questions: true,
  }, { verifierOrigine: false });
  const tickets = cles.map((k) => demoJiraSeed.issue(k));
  const nonce = jiraplanDemo.nonceRun();
  planDemo.poser(p.id, {
    prompt: jiraplanDemo.composerPrompt({ tickets, manquants: [], pages: [], complement: p.complement, nonce }),
    // Préparé APRÈS la dernière saisie des entrées : sinon l'écran l'annoncerait périmé.
    prompt_at: new Date(Date.now() + 1000).toISOString(), nonce, tickets_json: JSON.stringify(tickets.map(jiraplanDemo.photoTicket)), pages_json: '[]', missing_json: '[]',
  });
  const resultat = {
    ordre: [
      { key: 'PROJ-1421', raison: L('le paiement fractionné relit le panier restauré : sans ce correctif, il calcule sur un panier vide', 'instalment payment re-reads the restored cart: without this fix, it computes on an empty cart'), nouveau: false },
      { key: 'NOUVEAU-1', raison: L('le contrat de l’API de paiement fractionné doit exister avant que front et back s’y branchent', 'the contract of the instalment-payment API must exist before front and back plug into it'), nouveau: true },
      { key: 'PROJ-1408', raison: L('dépend du panier corrigé et du contrat d’API', 'depends on the fixed cart and on the API contract'), nouveau: false },
      { key: 'PROJ-1402', raison: L('indépendant : peut avancer en parallèle, côté journal structuré', 'independent: can move forward in parallel, on the structured-log side'), nouveau: false },
    ],
    complements: {
      'PROJ-1421': L('**À préciser** :\n- la durée de vie attendue du panier d’un visiteur non connecté (le code la fixe à 30 min dans `cart/session.ts`) ;\n- le comportement quand un article du panier n’est plus en stock à la reconnexion.', '**To clarify**:\n- the expected lifetime of the cart of a visitor who is not logged in (the code sets it to 30 min in `cart/session.ts`);\n- the behaviour when a cart item is no longer in stock on logging back in.'),
      'PROJ-1408': L('**À préciser** :\n- qui paie les frais du paiement fractionné quand l’offre est « sans frais » (marge ou partenaire) ;\n- le montant minimum et maximum éligibles ;\n- le remboursement partiel d’une commande payée en 3×.', '**To clarify**:\n- who pays the fees of the instalment payment when the offer is “interest-free” (margin or partner);\n- the minimum and maximum eligible amounts;\n- the partial refund of an order paid in 3 instalments.'),
    },
    nouveaux: [{ ref: 'NOUVEAU-1', titre: L('Définir le contrat de l’API de paiement fractionné', 'Define the contract of the instalment-payment API'), markdown: L('Décrire les routes, les états d’un paiement en plusieurs fois et les erreurs, avant que `api-core` et `webapp-front` ne s’y branchent.\n\n**Critères d’acceptation** : un schéma OpenAPI relu par le front et le back.', 'Describe the routes, the states of a payment in several instalments and the errors, before `api-core` and `webapp-front` plug into it.\n\n**Acceptance criteria**: an OpenAPI schema reviewed by the front and the back.') }],
    fonctionnel: [
      L('### Objectif et périmètre', '### Goal and scope'),
      L('Fiabiliser le tunnel de commande : le panier survit à la reconnexion, et le client peut payer en 3× sans frais. **Hors périmètre** : le paiement en 4×, les cartes cadeaux.', 'Make the checkout funnel reliable: the cart survives logging back in, and the customer can pay in 3 interest-free instalments. **Out of scope**: payment in 4 instalments, gift cards.'),
      '', L('### Acteurs', '### Actors'), L('- le client, connecté ou non ;', '- the customer, logged in or not;'), L('- le partenaire de paiement fractionné ;', '- the instalment-payment partner;'), L('- le service client, qui rembourse.', '- customer service, which refunds.'),
      '', L('### Parcours', '### User journeys'),
      L('1. Le client remplit son panier sans être connecté, puis se connecte : il retrouve ses articles, fusionnés avec ceux de son compte (PROJ-1421).', '1. The customer fills the cart without being logged in, then logs in: they find their items again, merged with those of their account (PROJ-1421).'),
      L('2. À la caisse, l’option « 3× sans frais » s’affiche quand le montant est éligible (PROJ-1408).', '2. At checkout, the “3 interest-free instalments” option shows when the amount is eligible (PROJ-1408).'),
      L('3. Il valide : la première échéance est prélevée, les deux suivantes à 30 et 60 jours.', '3. They confirm: the first instalment is charged, the next two at 30 and 60 days.'),
      '', L('### Règles de gestion', '### Business rules'),
      L('- **RG-1** : un panier anonyme vit 30 min sans activité (PROJ-1421 — valeur lue dans `cart/session.ts`).', '- **RG-1**: an anonymous cart lives 30 min without activity (PROJ-1421 — value read in `cart/session.ts`).'),
      L('- **RG-2** : à la reconnexion, un article présent des deux côtés garde la plus grande quantité (PROJ-1421).', '- **RG-2**: on logging back in, an item present on both sides keeps the larger quantity (PROJ-1421).'),
      L('- **RG-3** : le 3× n’est proposé qu’entre un montant minimum et un maximum (PROJ-1408 — bornes à fixer).', '- **RG-3**: payment in 3 instalments is only offered between a minimum and a maximum amount (PROJ-1408 — bounds to be set).'),
      L('- **RG-4** : chaque étape du paiement écrit un événement au journal structuré (PROJ-1402).', '- **RG-4**: each step of the payment writes an event to the structured log (PROJ-1402).'),
      '', L('### États et transitions', '### States and transitions'), L('Paiement fractionné : `créé → 1re échéance payée → soldé`, ou `→ en défaut` sur un rejet d’échéance.', 'Instalment payment: `created → 1st instalment paid → settled`, or `→ in default` when an instalment is rejected.'),
      '', L('### Cas limites et erreurs', '### Edge cases and errors'), L('- un article du panier n’est plus en stock à la reconnexion ;', '- a cart item is no longer in stock on logging back in;'), L('- le partenaire refuse le dossier : retour au paiement comptant, panier intact.', '- the partner rejects the application: back to paying in full, cart intact.'),
      '', L('### Critères d’acceptation', '### Acceptance criteria'),
      L('- **PROJ-1421** : après reconnexion, le panier contient les articles des deux sessions.', '- **PROJ-1421**: after logging back in, the cart holds the items of both sessions.'),
      L('- **PROJ-1408** : une commande éligible se paie en 3×, une non éligible ne voit pas l’option.', '- **PROJ-1408**: an eligible order can be paid in 3 instalments, a non-eligible one does not see the option.'),
      L('- **PROJ-1402** : chaque transition du paiement laisse un événement au journal.', '- **PROJ-1402**: each transition of the payment leaves an event in the log.'),
      '', L('### Points ouverts et hypothèses', '### Open points and assumptions'), L('- qui paie les frais du 3× « sans frais » ;', '- who pays the fees of the “interest-free” 3 instalments;'), L('- **hypothèse** : le remboursement partiel suit l’échéancier restant.', '- **assumption**: the partial refund follows the remaining payment schedule.'),
    ].join('\n'),
    synthese: L('Chemin critique : **PROJ-1421 → contrat d’API → PROJ-1408**. PROJ-1402 avance en parallèle. Risque principal : la règle des frais du paiement en 3×, à trancher avec le PO avant de coder.', 'Critical path: **PROJ-1421 → API contract → PROJ-1408**. PROJ-1402 moves forward in parallel. Main risk: the rule on the fees of payment in 3 instalments, to be settled with the PO before coding.'),
  };
  planDemo.ajouterVersion(planDemo.planById(p.id), resultat, 'ai');
  planDemo.poser(p.id, { status: 'done' });
  const v = planDemo.versionCourante(p.id);
  planDemo.noterPost(p.id, 'PROJ-1421', { commentId: 'demo-plan-1', version: v.version,
    text: jiraplanDemo.corpsCommentaire({ marker: L('📋 Complément de plan — Mergerie', '📋 Plan complement — Mergerie'), label: p.label, uid: p.uid, version: v.version, markdown: resultat.complements['PROJ-1421'] }) });
}

// ---------- codage hors dépôt (« Codage personnalisé ») ----------
// Session de codage IA dans des dossiers locaux, SANS git : remplit l'onglet dédié.
// (Une réussie sur deux dossiers, une en erreur, pour montrer les deux états agrégés.)
const lt1prompt = L('Ajoute un logger structuré (niveau + timestamp ISO), remplace les console.log de ces utilitaires et écris un test pour chacun.', 'Add a structured logger (level + ISO timestamp), replace the console.log calls of these utilities and write a test for each.');
const lt1 = db.prepare('INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES (?,?,?,?)')
  .run(lt1prompt, 'done', at(2), at(2));
// Chaque dossier porte le RETOUR DE L'IA (fichier sur disque, comme en vrai) : le bouton
// « Retour de l'IA » et « Envoyer un suivi » sont donc démontrables sans agent.
const LOCAL_OUT = {
  '/home/moi/dev/backup-tool': L(`## Ce que j'ai fait\n\n- Ajouté \`src/logger.js\` : niveau (\`debug\`/\`info\`/\`warn\`/\`error\`) + timestamp ISO.\n- Remplacé les 14 \`console.log\` de \`backup.js\` et \`restore.js\`.\n- Ajouté \`test/logger.test.js\` (4 cas : format, niveaux, filtrage, sortie stderr).\n\n## Points d'attention\n\n- \`restore.js\` écrivait sur \`stdout\` des données consommées par un script appelant : j'ai gardé \`stdout\` pour celles-là et routé les logs vers \`stderr\`.\n`, `## What I did\n\n- Added \`src/logger.js\`: level (\`debug\`/\`info\`/\`warn\`/\`error\`) + ISO timestamp.\n- Replaced the 14 \`console.log\` calls of \`backup.js\` and \`restore.js\`.\n- Added \`test/logger.test.js\` (4 cases: format, levels, filtering, stderr output).\n\n## Points to watch\n\n- \`restore.js\` wrote to \`stdout\` data consumed by a calling script: I kept \`stdout\` for that data and routed the logs to \`stderr\`.\n`),
  '/home/moi/dev/csv-cleaner': L(`## Ce que j'ai fait\n\n- Ajouté le même \`src/logger.js\` (copie locale, ce dossier n'est pas un paquet partagé).\n- Remplacé les 6 \`console.log\` de \`clean.js\`.\n- Ajouté \`test/logger.test.js\`.\n\n## Question\n\nLes deux outils dupliquent maintenant le logger. Si tu veux, je peux extraire un petit paquet commun — dis-moi où le placer.\n`, `## What I did\n\n- Added the same \`src/logger.js\` (local copy, this folder is not a shared package).\n- Replaced the 6 \`console.log\` calls of \`clean.js\`.\n- Added \`test/logger.test.js\`.\n\n## Question\n\nBoth tools now duplicate the logger. If you want, I can extract a small shared package — tell me where to put it.\n`),
};
/* Les ITÉRATIONS de chaque dossier. Sans elles, « Retour de l'IA » n'aurait qu'une entrée et la
   colonne de gauche — la liste des demandes, avec sa recherche — ne se montrerait jamais. Le
   premier dossier en compte trois, le second deux : c'est en les comparant qu'on voit que la
   liste suit le dossier choisi. La DERNIÈRE reprend le texte de `output.md`, qui reste le
   retour courant pour toutes les autres vues. */
const LOCAL_PASSES = {
  '/home/moi/dev/backup-tool': [
    { kind: 'run', prompt: lt1prompt, jours: 2.4,
      fichiers: {
        'src/logger.js': "'use strict';\n\nconst NIVEAUX = ['debug', 'info', 'warn', 'error'];\n\nfunction log(niveau, message) {\n  if (!NIVEAUX.includes(niveau)) throw new Error(`niveau inconnu : ${niveau}`);\n  process.stderr.write(`${new Date().toISOString()} ${niveau.toUpperCase()} ${message}\\n`);\n}\n\nmodule.exports = { log, NIVEAUX };\n",
        'backup.js': "'use strict';\nconst { log } = require('./src/logger');\n\nfunction sauvegarder(source, cible) {\n  log('info', `sauvegarde ${source} → ${cible}`);\n  return { source, cible };\n}\n\nmodule.exports = { sauvegarder };\n",
      }, out: L(`## Ce que j'ai fait\n\n- Ajouté \`src/logger.js\` avec les quatre niveaux.\n- Remplacé les \`console.log\` de \`backup.js\`.\n\n## Reste à faire\n\n\`restore.js\` n'est pas traité : ses sorties sont lues par un script appelant, je préfère une consigne avant d'y toucher.\n`, `## What I did\n\n- Added \`src/logger.js\` with the four levels.\n- Replaced the \`console.log\` calls of \`backup.js\`.\n\n## Still to do\n\n\`restore.js\` is not handled: its output is read by a calling script, I would rather have an instruction before touching it.\n`) },
    { kind: 'followup', favori: true, titre: L('stdout gardé pour les données', 'stdout kept for the data'), prompt: L('Les sorties de restore.js sont consommées par un script appelant : garde stdout pour ces données-là et route les logs vers stderr.', 'The output of restore.js is consumed by a calling script: keep stdout for that data and route the logs to stderr.'), jours: 2.2,
      fichiers: {
        'restore.js': "'use strict';\nconst { log } = require('./src/logger');\n\nfunction restaurer(archive) {\n  log('info', `restauration de ${archive}`);\n  // Les DONNÉES restent sur stdout : un script appelant les consomme.\n  process.stdout.write(JSON.stringify({ archive, ok: true }) + '\\n');\n}\n\nmodule.exports = { restaurer };\n",
      }, out: L(`## Ce que j'ai fait\n\n- \`restore.js\` : logs vers \`stderr\`, données utiles laissées sur \`stdout\`.\n- Vérifié les 14 appels remplacés.\n`, `## What I did\n\n- \`restore.js\`: logs to \`stderr\`, useful data left on \`stdout\`.\n- Checked the 14 replaced calls.\n`) },
    { kind: 'followup', prompt: L('Ajoute un test par cas : format, niveaux, filtrage, sortie stderr.', 'Add one test per case: format, levels, filtering, stderr output.'), jours: 2,
      fichiers: {
        'test/logger.test.js': "'use strict';\nconst test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { log, NIVEAUX } = require('../src/logger');\n\ntest('les quatre niveaux sont acceptés', () => {\n  for (const n of NIVEAUX) assert.doesNotThrow(() => log(n, 'coucou'));\n});\n\ntest('un niveau inconnu est refusé', () => {\n  assert.throws(() => log('verbeux', 'x'), /niveau inconnu/);\n});\n",
      } },
  ],
  '/home/moi/dev/csv-cleaner': [
    { kind: 'run', prompt: lt1prompt, jours: 2.4, out: L(`## Ce que j'ai fait\n\n- Ajouté \`src/logger.js\` (copie locale).\n- Remplacé les 6 \`console.log\` de \`clean.js\`.\n`, `## What I did\n\n- Added \`src/logger.js\` (local copy).\n- Replaced the 6 \`console.log\` calls of \`clean.js\`.\n`),
      fichiers: {
        'src/logger.js': "'use strict';\n\nfunction log(niveau, message) {\n  process.stderr.write(`${new Date().toISOString()} ${niveau.toUpperCase()} ${message}\\n`);\n}\n\nmodule.exports = { log };\n",
        'clean.js': "'use strict';\nconst { log } = require('./src/logger');\n\nfunction nettoyer(lignes) {\n  log('info', `${lignes.length} lignes à nettoyer`);\n  return lignes.map((l) => l.trim()).filter(Boolean);\n}\n\nmodule.exports = { nettoyer };\n",
      } },
    { kind: 'followup', prompt: L('Ajoute aussi un test du logger, comme dans backup-tool.', 'Also add a test of the logger, as in backup-tool.'), jours: 2,
      fichiers: {
        'test/logger.test.js': "'use strict';\nconst test = require('node:test');\nconst { log } = require('../src/logger');\n\ntest('le logger écrit sur stderr', () => { log('info', 'ok'); });\n",
      } },
  ],
};
/* LES DIFFS DES ITÉRATIONS HORS DÉPÔT, fabriqués par le CODE DE PRODUCTION. `localsnapshot`
   tient un dépôt de suivi hors du dossier de travail : on rejoue donc ici, passe après passe,
   ce que la vraie session fait — écrire des fichiers entre deux instantanés. Le dossier
   montré à l'écran reste fictif (`/home/moi/dev/backup-tool`) ; celui qu'on écrit vraiment
   vit sous `data-demo/`, effacé et refait à chaque semis. Semer un patch à la main aurait
   fabriqué une forme cousine de la vraie, qui aurait fini par en diverger. */
const localsnapshot = require('../src/session/localsnapshot');
const DOSSIERS_DEMO = path.join(DEMO_DIR, 'dossiers-demo');
const aSemer = [];

for (const p of Object.keys(LOCAL_OUT)) {
  const info = db.prepare('INSERT INTO local_task_dir (task_id, path, status, updated_at) VALUES (?,?,?,?)')
    .run(lt1.lastInsertRowid, p, 'done', at(2));
  const dir = ensureDir(path.join(TASKS_DIR, 'local', String(lt1.lastInsertRowid), String(info.lastInsertRowid)));
  const out = path.join(dir, 'output.md');
  fs.writeFileSync(out, LOCAL_OUT[p], 'utf8');
  db.prepare('UPDATE local_task_dir SET output_path = ?, session_key = ?, session_backend = ? WHERE id = ?')
    .run(out, `demo-local-${info.lastInsertRowid}`, 'claude', info.lastInsertRowid);
  (LOCAL_PASSES[p] || []).forEach((passe, i) => {
    const fichier = path.join(dir, `output-v${i + 1}.md`);
    fs.writeFileSync(fichier, passe.out || LOCAL_OUT[p], 'utf8');
    /* Une itération ÉPINGLÉE ET NOMMÉE : c'est le geste qui rend une longue colonne
       praticable, et sans exemple semé la démo ne montrerait que des « Itération 2 ». */
    db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at, favori, titre)
      VALUES ('local',?,?,?,?,?,?,?,?,?)`)
      .run(lt1.lastInsertRowid, info.lastInsertRowid, i + 1, passe.kind, passe.prompt, fichier, at(passe.jours),
        passe.favori ? 1 : 0, passe.titre || null);
  });
  aSemer.push({ dirId: info.lastInsertRowid, chemin: p, passes: LOCAL_PASSES[p] || [] });
}

/* Rejoue les passes d'un dossier hors dépôt dans un vrai dossier, pour que chaque itération
   ait son diff comme en production. Asynchrone — d'où le `then` de la dernière ligne. */
async function semerDiffsLocaux() {
  for (const { dirId, chemin, passes } of aSemer) {
    const reel = ensureDir(path.join(DOSSIERS_DEMO, path.basename(chemin)));
    for (const [i, passe] of passes.entries()) {
      if (!passe.fichiers) continue;
      const avant = await localsnapshot.avant(lt1.lastInsertRowid, dirId, reel);
      if (!avant) continue;
      for (const [rel, contenu] of Object.entries(passe.fichiers)) {
        ensureDir(path.dirname(path.join(reel, rel)));
        fs.writeFileSync(path.join(reel, rel), contenu, 'utf8');
      }
      const apres = await localsnapshot.apres(lt1.lastInsertRowid, dirId, avant);
      if (apres) {
        agentpassDemo.attacherDiff('local', lt1.lastInsertRowid, dirId, i + 1,
          { baseSha: avant, headSha: apres.sha, diff: apres.diff });
      }
    }
  }
}
/* Codage hors dépôt CRÉÉ MAIS PAS LANCÉ (« Créer sans lancer ») : la carte porte alors un
   bouton « Lancer », et le badge du menu compte le travail en attente. Sans cet exemple,
   rien à l'écran ne montre qu'on peut préparer un traitement pour plus tard. */
const lt0 = db.prepare('INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES (?,?,?,?)')
  .run(L('Passe ces scripts en ES modules et remplace les require() restants.', 'Move these scripts to ES modules and replace the remaining require() calls.'), 'new', at(0.4), at(0.4));
db.prepare('INSERT INTO local_task_dir (task_id, path, status, updated_at) VALUES (?,?,?,?)')
  .run(lt0.lastInsertRowid, '/home/moi/dev/scripts', 'new', at(0.4));
/* Codage hors dépôt dont UN SUIVI A ÉCHOUÉ dans un dossier : l'agent a fait sa passe, le push a été refusé.
   La ligne du dossier en erreur propose « Rejouer le suivi » (sa consigne au survol) et garde « Envoyer un
   suivi », prérempli de cette consigne ; l'autre dossier, traité, porte un suivi ENREGISTRÉ pour plus tard, que la
   carte propose d'envoyer (« Envoyer les suivis enregistrés (1) »). */
{
  const lt = db.prepare('INSERT INTO local_task (prompt, label, status, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(L('Passe les deux scripts de purge en PHP 8.4 et mets à jour leur Dockerfile.', 'Move the two purge scripts to PHP 8.4 and update their Dockerfile.'), L('Purges en PHP 8.4', 'Purges on PHP 8.4'), 'error', at(0.2), at(0.2));
  const dossiers = [
    ['/home/moi/dev/purge-comptes', 'done', null, null, L('Ajoute un test de la purge sur une base vide.', 'Add a test of the purge on an empty database.')],
    ['/home/moi/dev/purge-journaux', 'error', L('git push : la connexion TLS au serveur a été refusée (certificat inconnu)', 'git push: the TLS connection to the server was refused (unknown certificate)'),
      L('Garde aussi la compatibilité PHP 8.3 dans le Dockerfile.', 'Also keep PHP 8.3 compatibility in the Dockerfile.')],
  ];
  for (const [p, statut, erreur, suivi, enregistre] of dossiers) {
    const info = db.prepare('INSERT INTO local_task_dir (task_id, path, status, last_error, followup_failed, followup_draft, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(lt.lastInsertRowid, p, statut, erreur, suivi, enregistre || null, at(0.2));
    const dir = ensureDir(path.join(TASKS_DIR, 'local', String(lt.lastInsertRowid), String(info.lastInsertRowid)));
    const out = path.join(dir, 'output.md');
    fs.writeFileSync(out, L('## Ce que j’ai fait\n\n- Image passée en `php:8.4-cli`.\n- Paramètres implicitement nullables rendus explicites.\n', '## What I did\n\n- Image moved to `php:8.4-cli`.\n- Implicitly nullable parameters made explicit.\n'), 'utf8');
    db.prepare('UPDATE local_task_dir SET output_path = ?, session_key = ?, session_backend = ? WHERE id = ?')
      .run(out, `demo-local-${info.lastInsertRowid}`, 'claude', info.lastInsertRowid);
  }
}
/* Codage hors dépôt « PLANIFIER D'ABORD » : la première passe a rendu le plan du dossier, qui attend son
   approbation. La ligne du dossier propose « Lire le plan », la remarque, « Régénérer le plan » et
   « Approuver et coder » ; la frise de la carte s'arrête sur l'étape Plan, à toi. */
{
  const lt = db.prepare('INSERT INTO local_task (prompt, label, status, plan_first, created_at, updated_at) VALUES (?,?,?,1,?,?)')
    .run(L('Ajoute un mode --dry-run au script de sauvegarde : il liste ce qu’il copierait, sans rien écrire.', 'Add a --dry-run mode to the backup script: it lists what it would copy, without writing anything.'), L('Sauvegarde à blanc', 'Dry-run backup'), 'planned', at(0.3), at(0.3));
  const dir = db.prepare('INSERT INTO local_task_dir (task_id, path, status, updated_at) VALUES (?,?,?,?)')
    .run(lt.lastInsertRowid, '/home/moi/dev/scripts', 'planned', at(0.3));
  const sortie = ensureDir(path.join(TASKS_DIR, 'local', String(lt.lastInsertRowid), String(dir.lastInsertRowid)));
  const f = path.join(sortie, 'output-v1.md');
  fs.writeFileSync(f, [L('# Plan — sauvegarde à blanc', '# Plan — dry-run backup'), '',
    L('1. `backup.sh` : lire une option `--dry-run` (ou `-n`) au début, dans la boucle des arguments existante.', '1. `backup.sh`: read a `--dry-run` (or `-n`) option at the start, in the existing argument loop.'),
    L('2. Remplacer chaque `cp` et `rsync` par une fonction `copier()` qui, à blanc, affiche `would copy <src> → <dst>` au lieu de copier.', '2. Replace each `cp` and `rsync` with a `copier()` function which, in dry-run, prints `would copy <src> → <dst>` instead of copying.'),
    L('3. `README.md` : documenter l’option, avec un exemple.', '3. `README.md`: document the option, with an example.'), '',
    L('**Risque** : `rsync --delete` supprime aussi ; à blanc, je passe `--dry-run` à rsync plutôt que de le sauter, pour lister les suppressions.', '**Risk**: `rsync --delete` deletes too; in dry-run, I pass `--dry-run` to rsync rather than skipping it, to list the deletions.'), '',
    L('**Question** : faut-il un code de sortie différent quand il y aurait quelque chose à copier ?', '**Question**: should the exit code differ when there would be something to copy?')].join('\n'), 'utf8');
  db.prepare('UPDATE local_task_dir SET output_path = ? WHERE id = ?').run(f, dir.lastInsertRowid);
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('local',?,?,1,'plan',?,?,?)`)
    .run(lt.lastInsertRowid, dir.lastInsertRowid, L('Rédige un plan d’implémentation pour : mode --dry-run du script de sauvegarde.', 'Write an implementation plan for: --dry-run mode of the backup script.'), f, at(0.3));
}
/* Codage hors dépôt AVEC UNE BRANCHE : le dossier est un dépôt git (`boutique-api`), la session y a créé
   sa branche, commité, poussé, et la merge request s'est ouverte parce que son remote est un dépôt connu.
   C'est la carte qui montre la branche, l'état du commit et le lien de la MR sur chaque dossier. */
{
  const lt = db.prepare(`INSERT INTO local_task (prompt, label, status, branch, auto_push, create_mr, created_at, updated_at)
    VALUES (?,?,?,?,1,1,?,?)`)
    .run(L('Ajoute la pagination à GET /orders (limit/offset) et un test de bout en bout.', 'Add pagination to GET /orders (limit/offset) and an end-to-end test.'), L('Pagination des commandes', 'Order pagination'), 'done',
      'feature/orders-pagination', at(1.2), at(1.2));
  // Depuis mergée sur la forge : la ligne du dossier le dit (« mergée »).
  const dir = db.prepare(`INSERT INTO local_task_dir (task_id, path, status, branch, base_branch, git_status, mr_iid, mr_url, mr_merged, updated_at)
    VALUES (?,?,?,?,?,?,?,?,1,?)`)
    .run(lt.lastInsertRowid, '/home/moi/dev/boutique-api', 'done', 'feature/orders-pagination', 'main', 'pushed', 312,
      'https://gitlab.demo/groupe/boutique-api/-/merge_requests/312', at(1.2));
  const sortie = ensureDir(path.join(TASKS_DIR, 'local', String(lt.lastInsertRowid), String(dir.lastInsertRowid)));
  fs.writeFileSync(path.join(sortie, 'output.md'),
    L('## Ce que j\'ai fait\n\n- `GET /orders` accepte `limit` (50 par défaut, 200 max) et `offset`.\n- Test de bout en bout ajouté.\n- Branche `feature/orders-pagination` commitée et poussée ; merge request !312 ouverte.\n', '## What I did\n\n- `GET /orders` accepts `limit` (50 by default, 200 max) and `offset`.\n- End-to-end test added.\n- Branch `feature/orders-pagination` committed and pushed; merge request !312 opened.\n'), 'utf8');
  db.prepare('UPDATE local_task_dir SET output_path = ? WHERE id = ?').run(path.join(sortie, 'output.md'), dir.lastInsertRowid);
}
/* …ET PROGRAMMÉE : elle partira demain à 7:00, toute seule. La date est de poste (`local_pref`,
   sous l'uid de la session) — c'est cette machine qui la lancera —, et c'est ce que la carte
   montre : le badge à l'horloge et sa croix. */
{
  const demain = new Date(); demain.setDate(demain.getDate() + 1); demain.setHours(7, 0, 0, 0);
  const uid = db.prepare('SELECT uid FROM local_task WHERE id = ?').get(lt0.lastInsertRowid).uid;
  db.prepare(`INSERT INTO local_pref (kind, ref, key, value, updated_at) VALUES ('local_task', ?, 'run_at', ?, ?)`)
    .run(uid, demain.toISOString(), at(0));
}

/* ---------- Questions libres ----------
   La quatrième saveur de Dev IA : une question posée à l'IA hors de tout dépôt, et sa réponse
   gardée. Trois états sèment ce qu'il faut voir : une étude déjà répondue (avec sa trace de
   suivi, ce qui est TOUT l'intérêt de l'onglet), une question posée mais pas encore lancée, et
   une question dont un suivi attend d'être envoyé. */
{
  const poser = ({ prompt, label, status, jours, reponse, suivi }) => {
    const id = db.prepare(`INSERT INTO question (prompt, label, status, created_at, updated_at, finished_at, followup_draft)
      VALUES (?,?,?,?,?,?,?)`)
      .run(prompt, label || null, status, at(jours), at(jours), status === 'done' ? at(jours) : null, suivi || null)
      .lastInsertRowid;
    if (!reponse) return id;
    const dir = ensureDir(path.join(TASKS_DIR, 'ask', String(id)));
    const md = path.join(dir, 'question.md');
    fs.writeFileSync(md, `# ${prompt}\n\n> ${L(`Question libre du ${new Date().toLocaleDateString('fr-FR')}`, `Free question, ${new Date().toLocaleDateString('fr-FR')}`)}\n\n---\n\n${reponse}`, 'utf8');
    db.prepare('UPDATE question SET md_path = ? WHERE id = ?').run(md, id);
    return id;
  };

  poser({
    label: L('Concurrence', 'Concurrency'),
    prompt: L('Quelles différences entre un mutex et un sémaphore, et lequel choisir pour limiter à 5 appels simultanés sortants ?', 'What are the differences between a mutex and a semaphore, and which one should I pick to cap outgoing calls at 5 at a time?'),
    status: 'done', jours: 0.6,
    reponse: L('## En deux mots\n\nUn **mutex** protège une ressource : un seul détenteur à la fois, et c\'est celui qui '
      + 'a pris qui rend. Un **sémaphore** compte des jetons : il en distribue N, et n\'importe qui peut en rendre un.\n\n'
      + '## Pour ton cas\n\nLimiter à cinq appels sortants simultanés, c\'est **compter des places**, pas protéger une '
      + 'ressource unique : c\'est un sémaphore à 5 jetons.\n\n> ⚠️ Le piège classique : libérer le jeton dans un `finally`. '
      + 'Sans ça, une exception fuit une place, et au bout de cinq erreurs le service se bloque définitivement.\n',
      '## In short\n\nA **mutex** protects a resource: one holder at a time, and whoever took it gives it back. '
      + 'A **semaphore** counts tokens: it hands out N of them, and anyone can give one back.\n\n'
      + '## For your case\n\nCapping outgoing calls at five at a time means **counting seats**, not protecting a '
      + 'single resource: that is a semaphore with 5 tokens.\n\n> ⚠️ The classic trap: release the token in a `finally`. '
      + 'Without it, an exception leaks a seat, and after five errors the service locks up for good.\n'),
    suivi: L('Et comment on teste qu’aucune place ne fuit ?', 'And how do we test that no seat leaks?'),
  });
  poser({
    label: 'Architecture',
    prompt: L('Explique le théorème CAP avec un exemple concret, et ce que « choisir AP » implique au quotidien.', 'Explain the CAP theorem with a concrete example, and what "choosing AP" means day to day.'),
    status: 'done', jours: 2,
    reponse: L('## Le théorème\n\nEn cas de **partition réseau**, il faut choisir : rester **cohérent** (refuser de répondre) '
      + 'ou rester **disponible** (répondre avec une donnée peut-être périmée). Hors partition, la question ne se pose pas.\n\n'
      + '## Choisir AP, concrètement\n\nLe panier d\'un utilisateur reste modifiable pendant l\'incident, et deux versions '
      + 'divergentes devront être **réconciliées** ensuite. C\'est un choix de produit avant d\'être un choix technique : '
      + 'quelqu\'un doit décider ce qui gagne quand les deux paniers se contredisent.\n',
      '## The theorem\n\nDuring a **network partition**, you have to choose: stay **consistent** (refuse to answer) '
      + 'or stay **available** (answer with data that may be stale). Outside a partition, the question does not arise.\n\n'
      + '## Choosing AP, in practice\n\nA user\'s cart stays editable during the incident, and two diverging versions '
      + 'will have to be **reconciled** afterwards. It is a product decision before it is a technical one: '
      + 'someone has to decide what wins when the two carts contradict each other.\n'),
  });
  poser({
    prompt: L('Quelles questions poser en entretien pour évaluer quelqu’un sur l’observabilité ?', 'Which questions should I ask in an interview to assess someone on observability?'),
    status: 'new', jours: 0.2,
  });
}

const lt2 = db.prepare('INSERT INTO local_task (prompt, status, last_error, created_at, updated_at) VALUES (?,?,?,?,?)')
  .run(L('Convertis ce petit script Python en module réutilisable avec des tests pytest.', 'Turn this small Python script into a reusable module with pytest tests.'), 'error', L('Le dossier n’a pas pu être traité (agent indisponible en démo).', 'The folder could not be processed (agent unavailable in demo).'), at(1.2), at(1.2));
db.prepare('INSERT INTO local_task_dir (task_id, path, status, last_error, updated_at) VALUES (?,?,?,?,?)')
  .run(lt2.lastInsertRowid, '/home/moi/dev/legacy-report', 'error', L('agent indisponible', 'agent unavailable'), at(1.2));

// ---------- commentaires (comment_log : mr_id, body, sent_at) ----------
const someMr = db.prepare("SELECT id FROM mr WHERE status IN ('reviewed','done') LIMIT 1").get();
if (someMr) {
  db.prepare('INSERT INTO comment_log (mr_id, body, sent_at) VALUES (?, ?, ?)').run(someMr.id, L('Merci, LGTM après le point 2.', 'Thanks, LGTM after point 2.'), at(3));
  db.prepare('INSERT INTO comment_log (mr_id, body, sent_at) VALUES (?, ?, ?)').run(someMr.id, L('Bien vu pour la validation MIME.', 'Good catch on the MIME validation.'), at(2));
}

/* LE DIFF DE CHAQUE REVIEW APPARTIENT À SA DERNIÈRE VERSION (`diff_version_uid`). Sans ce
   rattachement, la relecture des données partagées au démarrage — celle qui suit une montée de
   version — jetterait le diff de toutes les reviews, et la démo n'a pas de clone pour le
   recalculer : plus de diff, plus de remarques posées dessus. */
db.prepare(`UPDATE review SET diff_version_uid = (
  SELECT uid FROM review_version WHERE review_version.mr_id = review.mr_id ORDER BY uid DESC LIMIT 1
) WHERE diff_path IS NOT NULL AND diff_path != ''`).run();

/* ---------- commentaires EN ATTENTE (mr_comment_draft) ----------
   Le geste qu'on veut montrer : on annote plusieurs endroits d'un diff sans rien publier, puis
   on envoie tout d'un coup. Sans brouillon semé, l'écran ne montre qu'un bouton grisé et la
   fonctionnalité reste une phrase.

   UN BROUILLON S'ACCROCHE À UN FICHIER ET À UNE LIGNE du diff, et il ne s'affiche que dans la
   vue plein écran ouverte depuis un rapport (`chargerBrouillons` n'est appelé que là) — pas
   dans l'aperçu du diff d'une carte. Les chemins et les numéros de ligne doivent donc
   correspondre au diff que `src/demo-diff.js` sert pour CETTE merge request : sur des chemins
   inventés, l'insertion réussit sans rien signaler, l'écran reste vide, et on ne s'en aperçoit
   qu'au tournage. Ce sont ici les lignes 5 de `total.js` et 12 de `tunnel.js`, comptées sur la
   version NOUVELLE du fichier, celle que le diff numérote à droite. */
{
  const mrPaiement = db.prepare("SELECT id FROM mr WHERE source_branch = 'feat/PROJ-720-checkout' LIMIT 1").get();
  if (mrPaiement) {
    const ins = db.prepare(`INSERT INTO mr_comment_draft (mr_id, old_path, new_path, old_line, new_line, body, created_at, updated_at)
      VALUES (?, NULL, ?, NULL, ?, ?, ?, ?)`);
    ins.run(mrPaiement.id, 'src/checkout/total.js', 5,
      L('L’arrondi est fait ligne par ligne : sur un gros panier, les centimes s’accumulent. Arrondis le total, pas chaque ligne.', 'The rounding is done line by line: on a big cart, the cents add up. Round the total, not each line.'), at(2), at(2));
    ins.run(mrPaiement.id, 'src/checkout/tunnel.js', 12,
      L('Cette erreur réseau devient un message générique : on perd la cause, et un paiement déjà encaissé se rejouerait.', 'This network error becomes a generic message: the cause is lost, and a payment already taken would be replayed.'), at(2), at(2));
  }
}

/* UNE MERGE REQUEST EN CONFLIT. Le cas le plus banal d'une branche ouverte depuis quelques
   jours : la branche de départ a avancé dessous, et la forge refuse de fusionner. C'est ce qui
   fait apparaître, sur la ligne du projet et dans la modale de merge, le bouton « Mettre à jour
   avec … ». Sans cet état dans le décor, la fonctionnalité est invisible à la démo — et c'est
   pourtant le moment où l'outil rend le plus de service. */
{
  const mrConflit = db.prepare("SELECT id, repo_id, source_branch FROM mr WHERE source_branch = 'feat/PROJ-720-checkout' LIMIT 1").get();
  if (mrConflit) {
    db.prepare('UPDATE mr SET has_conflicts = 1, behind_by = 6 WHERE id = ?').run(mrConflit.id);
    db.prepare('UPDATE task_target SET mr_conflicts = 1 WHERE repo_id = ? AND branch = ?')
      .run(mrConflit.repo_id, mrConflit.source_branch);
  }
  /* …ET UNE EN RETARD SANS CONFLIT : la cible a avancé, la branche se merge encore, mais son code
     n'a jamais tourné avec ces commits. C'est le second cas où « Mettre à jour avec l'IA »
     apparaît ; les autres merge requests du décor sont à jour (0), pas « pas encore su ». */
  db.prepare("UPDATE mr SET behind_by = 0 WHERE behind_by IS NULL AND closed_seen = 0").run();
  db.prepare("UPDATE mr SET behind_by = 4 WHERE source_branch = 'feat/PROJ-701-dark'").run();
}

/* ---------- tickets Jira surveillés ----------
   Un ticket qui n'est PAS affecté à « moi » : c'est le cas d'usage réel de la surveillance —
   suivre un ticket tenu par quelqu'un d'autre parce qu'il débloque le sien.

   L'état semé (« À faire ») est VOLONTAIREMENT en retard sur celui du jeu Jira fictif
   (« En revue ») : à la première vérification, la démo détecte donc un vrai changement et
   affiche « dernier changement … ». Montrer la fonctionnalité vaut mieux que la décrire. */
db.prepare(`INSERT OR IGNORE INTO jira_watch (key, summary, status, status_category, added_at, checked_at, note)
            VALUES (?,?,?,?,?,?,?)`)
  .run('PROJ-1390', L('Migrer les logs vers le nouveau format JSON', 'Migrate the logs to the new JSON format'), 'À faire', 'new', at(4), at(0.2),
    L('bloque la migration de la facturation — prévenir Sofia dès que c’est en revue', 'blocks the billing migration — tell Sofia as soon as it is in review'));

/* Un second ticket surveillé. Trois raisons, dont une seule saute aux yeux : la liste montre
   qu'elle EST une liste, la raison « pourquoi je le surveille » s'étale sur plusieurs lignes
   — ce que le champ sait faire depuis qu'il est devenu un textarea — et surtout « paiement »
   devient cherchable dans une famille de plus : la palette peut alors montrer, sur une seule
   requête, qu'elle traverse tout le cockpit au lieu d'un seul écran.

   LA CLÉ DOIT EXISTER DANS LE JEU JIRA FICTIF (`src/demo-jira.js`). Une clé inventée est bien
   insérée, puis la surveillance la vérifie, ne la trouve pas, et lui recolle le résumé d'un
   autre ticket : on se retrouve avec une ligne qui dit autre chose que ce qu'on a semé. */
db.prepare(`INSERT OR IGNORE INTO jira_watch (key, summary, status, status_category, added_at, checked_at, note)
            VALUES (?,?,?,?,?,?,?)`)
  .run('PROJ-1408', L('Ajouter le paiement en 3× sans frais', 'Add interest-free payment in 3 instalments'), 'En revue', 'indeterminate', at(11), at(0.2),
    L('dépend du tunnel refondu par !216.\nÀ replanifier si la recette de vendredi glisse.', 'depends on the checkout flow reworked by !216.\nTo be rescheduled if Friday’s acceptance testing slips.'));

/* ---------- vérification objective (plan_add_verify.md §12) ----------
   L'histoire qu'on montre est celle qui donne son sens à la fonctionnalité : deux merge
   requests de dépôts différents qui ne valent qu'ensemble, un premier verdict ROUGE avec les
   tests nommés, puis un second VERT après correction. Un écran vide n'aurait rien dit. */
/* Le vérificateur d'INTÉGRATION : la même liste de commandes rejouée dans deux dépôts, pour
   les merge requests qui ne valent qu'ensemble. */
const verifierId = db.prepare(`INSERT INTO verifier
  (name, kind, command, timeout_s, run_base, comment_on_forge, parse_tap, created_at)
  VALUES (?, 'commands', '', ?,?,?,1,?)`).run(L('integ (démo)', 'integ (demo)'), 900, 1, 0, at(20)).lastInsertRowid;
/* Sa couverture passe par le GROUPE : « teste tout backend » — un dépôt ajouté au groupe demain
   sera couvert sans retoucher le vérificateur. */
db.prepare('INSERT INTO verifier_group (verifier_id, group_id) VALUES (?, ?)').run(verifierId, groupeBackend);
/* `docker compose up -d` est GLOBALE : une fois, dans api-core, une fois les deux dépôts
   positionnés — pas dans chacun. C'est ce que la carte et le formulaire montrent. Elle est aussi cochée « Ne pas
   rejouer » : ses conteneurs restent montés, une relance n'a pas à les remonter s'ils l'avaient été. */
[['npm ci', 'repo', null, 0], ['docker compose up -d', 'global', repoIds['groupe/api-core'] || null, 1], ['npm run test:integ', 'repo', null, 0]].forEach(([c, scope, repoId, sauter], i) => {
  db.prepare('INSERT INTO verifier_command (verifier_id, position, command, scope, repo_id, skip_if_passed) VALUES (?,?,?,?,?,?)').run(verifierId, i, c, scope, repoId, sauter);
});

/* Celui-ci part TOUT SEUL sur les nouvelles merge requests (`auto_on_mr`). C'est la
   fonctionnalité qu'on ne peut pas montrer autrement : sans un vérificateur coché, l'écran
   des réglages ne dit rien de ce que la découverte sait déclencher. */
/* Celui-ci publie aussi son verdict, avec un GABARIT personnalisé : sans exemple, le champ
   reste une case à cocher dont personne ne voit ce qu'elle produit. Et il se relance quand une
   merge request vérifiée reçoit de nouveaux commits. */
const cmdId = db.prepare(`INSERT INTO verifier
  (name, kind, command, timeout_s, run_base, comment_on_forge, auto_on_mr, auto_on_stale,
   comment_template, mentions, parse_tap, created_at)
  VALUES (?,?,'',?,?,?,1,1,?,?,1,?)`).run(L('tests front (démo)', 'front tests (demo)'), 'commands', 600, 1, 1,
  L('{verdict}\n\n{tests}\n\n{commandes}\n\n{commits}\n\n{mentions}\n\n_Vérification automatique du {date} à {heure} — relancez-la depuis Mergerie._', '{verdict}\n\n{tests}\n\n{commands}\n\n{commits}\n\n{mentions}\n\n_Automatic verification on {date} at {time} — rerun it from Mergerie._'),
  '@equipe-front',
  at(18)).lastInsertRowid;
/* Deux dépôts pour ce vérificateur : la même liste est rejouée dans chacun. C'est le cas
   des projets qui se testent de la même façon, et ça se voit dans la modale. */
for (const projet of ['groupe/webapp-front', 'groupe/batch-jobs']) {
  db.prepare("INSERT INTO verifier_repo (verifier_id, repo_id, mode, workdir, checkout_allowed) VALUES (?,?,'worktree',NULL,0)")
    .run(cmdId, repoIds[projet]);
}
['npm ci', 'npm test'].forEach((c, i) => {
  db.prepare('INSERT INTO verifier_command (verifier_id, position, command) VALUES (?,?,?)').run(cmdId, i, c);
});

const lotId = db.prepare('INSERT INTO lot (name, kind, created_at) VALUES (?,?,?)')
  .run(L('Connexion + endpoint santé', 'Login + health endpoint'), 'mr', at(2)).lastInsertRowid;
const membresLot = [
  mrsAtraiter.find((m) => m.project === 'groupe/api-core'),
  mrsAtraiter.find((m) => m.project === 'groupe/webapp-front'),
];
for (const m of membresLot) {
  db.prepare("INSERT INTO lot_member (lot_id, kind, ref_id) VALUES (?, 'mr', ?)").run(lotId, m.id);
}

const ciblesLot = membresLot.map((m) => ({
  repo_id: repoIds[m.project], mr_id: m.id, head_sha: m.sha,
  base_sha: 'b' + require('crypto').randomBytes(19).toString('hex'),
  branch: m.source_branch, mode: 'worktree',
}));
const semerVerification = (quand, verdict, imputable, head) => db.prepare(`INSERT INTO verification
  (verifier_id, verifier_name, lot_id, lot_name, status, verdict, targets_json, base_run_json,
   head_run_json, imputable_json, started_at, finished_at, created_at)
  VALUES (?,?,?,?,'done',?,?,?,?,?,?,?,?)`).run(
  verifierId, L('integ (démo)', 'integ (demo)'), lotId, L('Connexion + endpoint santé', 'Login + health endpoint'), verdict,
  JSON.stringify(ciblesLot),
  JSON.stringify({ version: 1, status: 'pass', total: 218 }),
  JSON.stringify(head), JSON.stringify(imputable), quand, quand, quand);

/* D'abord l'échec, avec des messages qu'on pourrait vraiment lire dans une suite de tests…  */
semerVerification(at(1.4), 'verified_fail', [
  { test: L('connexion › jeton expiré', 'login › expired token'), message: L('attendu 401, reçu 500', 'expected 401, received 500'), log_excerpt: 'AuthController.login\n  TypeError: cannot read property "exp" of undefined' },
  { test: L('santé › readiness quand la base est absente', 'health › readiness when the database is missing'), message: L('attendu « degraded », reçu « ok »', 'expected "degraded", received "ok"') },
], { version: 1, status: 'fail', total: 218, duration_ms: 96000, failed: [
  { test: L('connexion › jeton expiré', 'login › expired token'), message: L('attendu 401, reçu 500', 'expected 401, received 500') },
  { test: L('santé › readiness quand la base est absente', 'health › readiness when the database is missing'), message: L('attendu « degraded », reçu « ok »', 'expected "degraded", received "ok"') },
] });
// …puis le vert qui suit la correction : c'est cette séquence qui rend la fonctionnalité lisible.
semerVerification(at(0.3), 'verified_pass', [], { version: 1, status: 'pass', total: 218, duration_ms: 91000 });

/* Un verdict ROUGE encore d'actualité, sur une MR hors du lot et avec le vérificateur
   « commandes » : c'est lui qui montre le déroulé commande par commande et le bouton
   « Corriger ». Le lot, lui, raconte l'histoire échec → correction → vert, et finit donc au
   vert : sans cette troisième vérification, aucun écran ne montrerait un rouge courant. */
const mrRouge = mrsAtraiter.find((m) => m.project === 'groupe/batch-jobs');
const echecsCmd = [
  { test: L('export › reprend après une coupure réseau', 'export › resumes after a network outage'), message: L('attendu 3 tentatives, reçu 1', 'expected 3 attempts, received 1'),
    log_excerpt: 'nightlyExport.js:88\n  AssertionError [ERR_ASSERTION]: 1 !== 3' },
];
db.prepare(`INSERT INTO verification
  (verifier_id, verifier_name, lot_id, lot_name, status, verdict, targets_json, base_run_json,
   head_run_json, imputable_json, started_at, finished_at, created_at)
  VALUES (?,?,NULL,NULL,'done','verified_fail',?,?,?,?,?,?,?)`).run(
  cmdId, L('tests front (démo)', 'front tests (demo)'),
  JSON.stringify([{ repo_id: repoIds['groupe/batch-jobs'], mr_id: mrRouge.id, head_sha: mrRouge.sha,
    base_sha: 'b' + require('crypto').randomBytes(19).toString('hex'),
    branch: mrRouge.source_branch, mode: 'worktree' }]),
  JSON.stringify({ version: 1, status: 'pass', total: 96,
    commands: [{ command: 'npm ci', code: 0, duration_ms: 39000, output_tail: L('ajout de 384 paquets en 39 s', 'added 384 packages in 39s') },
      { command: 'npm test', code: 0, duration_ms: 51000, output_tail: '# pass 96\n# fail 0' }] }),
  JSON.stringify({ version: 1, status: 'fail', total: 96, duration_ms: 94000,
    failed: echecsCmd, detail_source: 'tap', detail_partiel: false, incoherence: false,
    /* A25 — les cinq plus lents, tels que la sortie du runner les donne (`# time=`). Sans eux,
       la démo ne montrerait pas que la donnée existe — et un test lent est presque toujours
       VERT, ce qui est exactement la raison pour laquelle personne ne le voit. */
    slowest: [
      { test: L('export › rejoue un mois complet', 'export › replays a full month'), ms: 18450 },
      { test: L('export › écrit le fichier', 'export › writes the file'), ms: 9120 },
      { test: L('import › lit un CSV de 200 Mo', 'import › reads a 200 MB CSV'), ms: 4310 },
      { test: L('export › reprend après une coupure réseau', 'export › resumes after a network outage'), ms: 880 },
      { test: L('santé › ping', 'health › ping'), ms: 12.4 },
    ],
    commands: [{ command: 'npm ci', code: 0, duration_ms: 40000, output_tail: L('ajout de 384 paquets en 40 s', 'added 384 packages in 40s') },
      { command: 'npm test', code: 1, duration_ms: 54000,
        output_tail: L('TAP version 13\nok 1 - export › écrit le fichier\nnot ok 2 - export › reprend après une coupure réseau\n# fail 1', 'TAP version 13\nok 1 - export › writes the file\nnot ok 2 - export › resumes after a network outage\n# fail 1') }] }),
  JSON.stringify(echecsCmd), at(0.15), at(0.15), at(0.15));

/* L'ÉPREUVE DU VÉRIFICATEUR, pour que la démo la montre : une vérification verte (TAP, un seul dépôt) sur une MR du
   front, et une épreuve terminée « 3 sur 4 » — une cassure non détectée lisible, une refusée parce qu'elle visait un
   fichier de test, et une ligne non détectée qu'un humain a écartée, avec sa raison. Réglage du poste activé : le
   bouton « Éprouver le vérificateur » est dans le menu du rapport, et relancer joue les cassures simulées. */
{
  // Une MR du front DÉJÀ REVIEWÉE, hors du lot : c'est sur son rapport que l'en-tête « Décision » montre l'épreuve.
  const mrEp = db.prepare(`SELECT mr.id, mr.current_sha AS sha, mr.source_branch FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE repo.project = 'groupe/webapp-front' AND mr.merged_at IS NULL AND EXISTS (SELECT 1 FROM review r WHERE r.mr_id = mr.id)
      AND mr.id NOT IN (${membresLot.map((x) => Number(x.id)).join(',') || 0}) ORDER BY mr.id LIMIT 1`).get();
  const cibles = [{ repo_id: repoIds['groupe/webapp-front'], mr_id: mrEp.id, head_sha: mrEp.sha, branch: mrEp.source_branch, mode: 'worktree' }];
  const quand = at(0.25);
  const verifEp = db.prepare(`INSERT INTO verification
    (verifier_id, verifier_name, status, verdict, targets_json, head_run_json, imputable_json, started_at, finished_at, created_at)
    VALUES (?,?,'done','verified_pass',?,?,'[]',?,?,?)`).run(cmdId, L('tests front (démo)', 'front tests (demo)'), JSON.stringify(cibles),
    JSON.stringify({ version: 1, status: 'pass', total: 142, failed: [], duration_ms: 62000, detail_source: 'tap',
      commands: [{ command: 'npm ci', code: 0, duration_ms: 31000, output_tail: '' }, { command: 'npm test', code: 0, duration_ms: 31000, output_tail: '# pass 142\n# fail 0' }] }),
    quand, quand, quand).lastInsertRowid;
  const fin = at(0.2);
  const probeId = db.prepare(`INSERT INTO verifier_probe (mr_id, repo_id, verifier_id, verifier_name, verification_id, head_sha, mode, status,
      control_json, detected, undetected, invalid, refused, agent, created_at, started_at, finished_at)
    VALUES (?,?,?,?,?,?,'worktree','done',?,3,2,0,1,'demo',?,?,?)`).run(mrEp.id, repoIds['groupe/webapp-front'], cmdId, L('tests front (démo)', 'front tests (demo)'),
    verifEp, mrEp.sha, JSON.stringify({ status: 'pass', failed: [], duration_ms: 61000 }), fin, fin, fin).lastInsertRowid;
  const cle = (f, avant) => require('crypto').createHash('sha256').update(`${f}\u0000${String(avant).trim().replace(/\s+/g, ' ')}`).digest('hex');
  const insIt = db.prepare(`INSERT INTO verifier_probe_item (probe_id, position, file, line, before, after, rule, line_key, outcome, reason, failed_tests_json, duration_ms)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const items = [
    ['src/panier/prix.js', 42, '  if (quantite >= SEUIL_REMISE) return prixRemise(total);', '  if (quantite > SEUIL_REMISE) return prixRemise(total);',
      L('limite décalée', 'off-by-one boundary'), 'undetected', null, []],
    ['src/panier/prix.js', 57, '  return arrondi(total * (1 - taux), 2);', '  return arrondi(total * (1 + taux), 2);',
      L('signe inversé', 'sign flipped'), 'detected', null, [L('panier › applique la remise au total', 'cart › applies the discount to the total')]],
    ['src/auth/session.js', 18, '  if (!jeton || jeton.expire < maintenant) return null;', '  if (!jeton && jeton.expire < maintenant) return null;',
      L('opérateur logique échangé', 'logical operator swapped'), 'detected', null, [L('session › refuse un jeton expiré', 'session › rejects an expired token')]],
    ['src/auth/session.js', 31, '  const actif = true;', '  const actif = false;',
      L('constante changée', 'constant changed'), 'detected', null, [L('session › reste active après rafraîchissement', 'session › stays active after refresh'), L('session › rafraîchit le jeton', 'session › refreshes the token')]],
    ['src/journal/trace.js', 9, '  console.debug(`panier ${id}`);', '  // console.debug(`panier ${id}`);',
      L('appel à effet retiré', 'side-effect call removed'), 'undetected', null, []],
    ['test/panier/prix.test.js', 12, "  expect(prix(10)).toBe(9);", "  expect(prix(10)).toBe(10);",
      L('test modifié', 'test changed'), 'refused', 'fichier-test', []],
  ];
  items.forEach(([file, line, before, after, rule, outcome, reason, failed], i) => {
    insIt.run(probeId, i + 1, file, line, before, after, rule, cle(file, before), outcome, reason, JSON.stringify(failed), outcome === 'refused' ? null : 58000 + i * 1300);
  });
  db.prepare('INSERT INTO verifier_probe_dismissal (repo_id, file, line_key, reason, author, created_at) VALUES (?,?,?,?,?,?)')
    .run(repoIds['groupe/webapp-front'], 'src/journal/trace.js', cle('src/journal/trace.js', '  console.debug(`panier ${id}`);'),
      L('trace de mise au point, sans effet sur le comportement', 'debugging trace, no effect on behaviour'), 'Karim Belkacem', fin);
  db.prepare("UPDATE local_config SET probe_enabled = '1' WHERE id = 1").run();

  /* « CRITÈRES D'ABORD », pour que la démo le montre : une session poussée sur une autre MR du front, sa liste validée
     (trois critères), une vérification verte qui nomme ses tests et la lecture finale à jour. C1 est prouvé (son test
     est vu vert à ce commit), C3 tenu selon lecture, et C2 — la remise sur la facture — NON TENU avec sa raison :
     l'en-tête de décision de la MR dit « 1 critère sur 3 à trancher », jamais un blocage. */
  const mrCr = db.prepare(`SELECT mr.id, mr.iid, mr.current_sha AS sha, mr.source_branch, mr.target_branch FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE repo.project = 'groupe/webapp-front' AND mr.merged_at IS NULL AND mr.id <> ? AND EXISTS (SELECT 1 FROM review r WHERE r.mr_id = mr.id)
      AND NOT EXISTS (SELECT 1 FROM task_target tt WHERE tt.repo_id = mr.repo_id AND tt.mr_iid = mr.iid)
      AND mr.id NOT IN (${membresLot.map((x) => Number(x.id)).join(',') || 0}) ORDER BY mr.id LIMIT 1`).get(mrEp.id);
  if (mrCr) {
    const front = repoIds['groupe/webapp-front'];
    const debut = at(1.2);
    const tache = db.prepare(`INSERT INTO task (repo_id, prompt, label, branch, base_branch, status, kind, auto_push, criteria_first, created_at, updated_at)
      VALUES (?,?,?,?,?,'pushed','code',1,1,?,?)`).run(front,
      L('La remise de 10 % s’applique à partir de 100 € de panier, et son montant s’affiche sur la facture.', 'The 10% discount applies from a €100 basket, and its amount shows on the invoice.'),
      L('Remise dès 100 €', 'Discount from €100'), mrCr.source_branch, mrCr.target_branch || 'main', debut, at(0.3)).lastInsertRowid;
    db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, mr_iid, mr_url, mr_merged, updated_at) VALUES (?,?,?,?,?,?,?,?,0,?)')
      .run(tache, front, mrCr.source_branch, mrCr.target_branch || 'main', 'pushed', mrCr.sha, mrCr.iid, `https://gitlab.demo/groupe/webapp-front/-/merge_requests/${mrCr.iid}`, at(0.3));
    const liste = [
      ['C1', L('La remise de 10 % s’applique dès 100 € de panier, 100 € inclus', 'The 10% discount applies from a €100 basket, €100 included'), L('à partir de 100 € de panier', 'from a €100 basket'), 0, 'test'],
      ['C2', L('Le montant de la remise s’affiche sur la facture', 'The discount amount shows on the invoice'), L('son montant s’affiche sur la facture', 'its amount shows on the invoice'), 0, 'lecture'],
      ['C3', L('Le calcul de la TVA ne change pas', 'The VAT calculation does not change'), '', 1, 'lecture'],
    ];
    // Les vraies empreintes : sinon l'écran annoncerait « la demande a changé depuis le relevé ».
    const critPur = require('../src/session/criteres-pur');
    const hash = critPur.empreinteListe(liste.map(([cid, statement, origin, hypothesis, proof_mode]) => ({ cid, statement, origin, hypothesis, proof_mode })));
    const demande = critPur.empreinteDemande(db.prepare('SELECT prompt, jira_key FROM task WHERE id = ?').get(tache));
    const setId = db.prepare(`INSERT INTO criteria_set (task_id, version, status, list_hash, demand_hash, validated_by, validated_at, pass_n, created_at)
      VALUES (?,1,'validated',?,?,?,?,1,?)`).run(tache, hash, demande, 'Karim Belkacem', at(1.1), at(1.15)).lastInsertRowid;
    const insC = db.prepare('INSERT INTO criterion (set_id, cid, position, statement, origin, hypothesis, proof_mode, verifier_id, repo_id) VALUES (?,?,?,?,?,?,?,NULL,NULL)');
    liste.forEach(([cid, enonce, origine, hyp, mode], i) => insC.run(setId, cid, i + 1, enonce, origine, hyp, mode));
    const nomTest = L('panier › applique la remise dès 100 €', 'cart › applies the discount from €100');
    const quandV = at(0.28);
    // Les noms verts dans leur colonne (`head_passed_json`), comme une vraie vérification : `head_run_json` reste léger.
    db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, head_run_json, head_passed_json, imputable_json, started_at, finished_at, created_at)
      VALUES (?,?,'done','verified_pass',?,?,?,'[]',?,?,?)`).run(cmdId, L('tests front (démo)', 'front tests (demo)'),
      JSON.stringify([{ repo_id: front, mr_id: mrCr.id, head_sha: mrCr.sha, branch: mrCr.source_branch, mode: 'worktree' }]),
      JSON.stringify({ version: 1, status: 'pass', total: 3, failed: [], duration_ms: 41000, detail_source: 'tap',
        commands: [{ command: 'npm test', code: 0, duration_ms: 41000, output_tail: '# pass 3\n# fail 0' }] }),
      JSON.stringify({ passed: [nomTest, L('panier › pas de remise à 99,99 €', 'cart › no discount at €99.99'), L('facture › affiche le total TTC', 'invoice › shows the total incl. VAT')], tronque: false }),
      quandV, quandV, quandV);
    const fini = at(0.27);
    const check = db.prepare(`INSERT INTO criteria_check (set_id, task_id, heads_json, status, agent, tokens_est, created_at, started_at, finished_at)
      VALUES (?,?,?,'done','demo',2400,?,?,?)`).run(setId, tache, JSON.stringify([{ repo_id: front, branch: mrCr.source_branch, sha: mrCr.sha }]), fini, fini, fini).lastInsertRowid;
    const insV = db.prepare(`INSERT INTO criterion_verdict (check_id, cid, reader_verdict, retained_verdict, strength, proof, reason, downgrade_reason, anchor_file, anchor_line)
      VALUES (?,?,?,?,?,?,?,NULL,?,?)`);
    insV.run(check, 'C1', 'held', 'held', 'proven', nomTest, L('le seuil est comparé avec >= 100', 'the threshold is compared with >= 100'), 'src/panier/prix.js', 42);
    insV.run(check, 'C2', 'not_held', 'not_held', 'reading', 'src/facture/rendu.js:18',
      L('la facture n’affiche que le total ; la remise n’y figure nulle part', 'the invoice only shows the total; the discount appears nowhere'), null, null);
    insV.run(check, 'C3', 'held', 'held', 'reading', 'src/panier/prix.js:57', L('le taux de TVA et son calcul ne sont pas touchés par le diff', 'the VAT rate and its calculation are untouched by the diff'), null, null);
  }

  /* DES CRITÈRES PORTÉS PAR UNE MR SANS SESSION (lot 3) : relevés depuis la MR (la demande partie est gardée), validés,
     pas encore vérifiés — l'en-tête de décision dit « critères à vérifier », le menu ⋯ propose « Vérifier les critères ». */
  const mrSeule = db.prepare(`SELECT mr.id, mr.title FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE mr.merged_at IS NULL AND mr.status <> 'done' AND mr.id NOT IN (?, ?) AND EXISTS (SELECT 1 FROM review r WHERE r.mr_id = mr.id)
      AND NOT EXISTS (SELECT 1 FROM task_target tt WHERE tt.repo_id = mr.repo_id AND tt.mr_iid = mr.iid)
      AND mr.id NOT IN (${membresLot.map((x) => Number(x.id)).join(',') || 0}) ORDER BY mr.id DESC LIMIT 1`).get(mrEp.id, mrCr ? mrCr.id : 0);
  if (mrSeule) {
    const critPur = require('../src/session/criteres-pur');
    const texte = `${L('Merge request :', 'Merge request:')} ${mrSeule.title}\n\n${L('Complément du relecteur', 'Reviewer\'s additions')} :\n${L('Le changement ne doit rien casser pour les clients déjà connectés.', 'The change must break nothing for clients already connected.')}`;
    const liste = [
      ['C1', L('Le comportement décrit par le titre de la merge request est en place', 'The behaviour described by the merge request title is in place'), mrSeule.title, 0, 'lecture'],
      ['C2', L('Un client déjà connecté garde sa session après le déploiement', 'A client already connected keeps its session after the deployment'), L('ne doit rien casser pour les clients déjà connectés', 'must break nothing for clients already connected'), 0, 'test'],
    ];
    const hash = critPur.empreinteListe(liste.map(([cid, statement, origin, hypothesis, proof_mode]) => ({ cid, statement, origin, hypothesis, proof_mode })));
    const setId = db.prepare(`INSERT INTO criteria_set (mr_id, version, status, list_hash, demand_hash, validated_by, validated_at, pass_n, demand_text, created_at)
      VALUES (?,1,'validated',?,?,?,?,1,?,?)`).run(mrSeule.id, hash, critPur.empreinteDemande({ prompt: texte }), 'Lina Roux', at(0.5), texte, at(0.55)).lastInsertRowid;
    const insC = db.prepare('INSERT INTO criterion (set_id, cid, position, statement, origin, hypothesis, proof_mode, verifier_id, repo_id) VALUES (?,?,?,?,?,?,?,NULL,NULL)');
    liste.forEach(([cid, enonce, origine, hyp, mode], i) => insC.run(setId, cid, i + 1, enonce, origine, hyp, mode));
  }
}

/* A26 — UN TEST INSTABLE, pour que la démo le montre. Deux runs sur le MÊME code : le premier
   trouve deux tests rouges, le second un seul. Celui qui a été vert une fois sans que rien
   n'ait bougé est instable — et le rapport le dit à côté de son nom. Les lignes à `test` NULL
   sont les runs eux-mêmes : sans elles, un run tout vert ne laisserait aucune trace. */
{
  const vRouge = db.prepare("SELECT id FROM verification WHERE verifier_name = ? ORDER BY id DESC LIMIT 1").get(L('tests front (démo)', 'front tests (demo)'));
  const cle = `${repoIds['groupe/batch-jobs']}:${String(mrRouge.sha).slice(0, 12)}`;
  const ins = db.prepare(`INSERT INTO verify_run_test (verification_id, verifier_id, targets_key, test, created_at)
    VALUES (?,?,?,?,?)`);
  /* Un run PRÉCÉDENT sur le même code où « reprend après une coupure réseau » était VERT : il
     est donc rouge AUJOURD'HUI sans que rien n'ait bougé — c'est la définition d'un test
     instable, et c'est bien lui qu'on veut voir marqué sur le rapport courant. */
  ins.run(vRouge.id, cmdId, cle, null, at(0.9));
  ins.run(vRouge.id, cmdId, cle, L('export › écrit le fichier', 'export › writes the file'), at(0.9));
  // Le run courant : « reprend après une coupure réseau » est rouge.
  ins.run(vRouge.id, cmdId, cle, null, at(0.15));
  ins.run(vRouge.id, cmdId, cle, L('export › reprend après une coupure réseau', 'export › resumes after a network outage'), at(0.15));
}

/* ---------- LE CHANGEMENT TRANSVERSE : un ticket, cinq dépôts, cinq merge requests ----------
   C'est le scénario que trois dépôts ne savent pas raconter : le ticket PROJ-1408 (le paiement
   en 3× sans frais, déjà dans le jeu Jira fictif) demande la même chose dans cinq services —
   le partenaire de paiement, l'éligibilité des commandes, l'échéancier à l'écran, la
   notification au client, la relance des impayés. Une session de codage porte les cinq projets,
   chacun rend sa merge request sur la MÊME branche, et un seul vérificateur les rejoue
   ENSEMBLE : un verdict vert qui ne vaut que collectivement. Sans ce lot, l'écran ne montre que
   des merge requests indépendantes. */
const P3X_BRANCHE = 'feat/PROJ-1408-paiement-3x';
const P3X = [
  { project: 'groupe/api-core', title: L('Paiement 3× : intégration du partenaire de paiement', '3× payment: payment partner integration'),
    changed: ['src/payment/provider.js', 'src/payment/schedule.js'], summary: L('branche le partenaire de paiement en trois fois', 'wires in the three-instalment payment partner') },
  { project: 'groupe/orders-service', title: L('Paiement 3× : éligibilité des commandes > 100 €', '3× payment: eligibility of orders > €100'),
    changed: ['src/orders/eligibility.js'], summary: L('ouvre le paiement fractionné aux commandes éligibles', 'opens split payment to eligible orders') },
  { project: 'groupe/webapp-front', title: L('Paiement 3× : échéancier affiché avant validation', '3× payment: payment schedule shown before validation'),
    changed: ['src/checkout/Schedule.jsx', 'src/i18n/fr.json'], summary: L('affiche l’échéancier avant de valider', 'shows the payment schedule before validating') },
  { project: 'groupe/notif-service', title: L('Paiement 3× : e-mail de confirmation de l’échéancier', '3× payment: payment schedule confirmation e-mail'),
    changed: ['src/templates/schedule.html', 'src/sender/notify.js'], summary: L('confirme l’échéancier par e-mail', 'confirms the payment schedule by e-mail') },
  { project: 'groupe/batch-jobs', title: L('Paiement 3× : relance des échéances impayées', '3× payment: reminder for unpaid instalments'),
    changed: ['jobs/dunning.js'], summary: L('relance les échéances non honorées', 'sends reminders for missed instalments') },
];
/* Des auteurs entièrement inventés : ces cinq merge requests servent aussi de captures
   publiées, et rien de ce qui s'y lit ne doit renvoyer à une personne réelle. */
const P3X_AUTEURS = ['lina', 'karim', 'noah', 'sofia', 'inès'];
/* Elles sont « à traiter » : la session vient de les pousser, le vérificateur les a rejouées
   ensemble, et c'est maintenant à l'humain de lire et de merger. Les reviewer ici les ferait
   changer d'étage et casserait la lecture du lot d'un seul coup d'œil. */
const mrsP3x = P3X.map((m, idx) => insertMr(
  { ...m, branch: P3X_BRANCHE, status: 'to_review' },
  { date: at(0.4 + idx * 0.01), author: P3X_AUTEURS[idx] },
));

/* Le vérificateur qui couvre les CINQ dépôts : la même liste de commandes rejouée dans chacun.
   C'est ce qui rend le verdict collectif — cinq merge requests qui ne valent qu'ensemble. */
const p3xVerifId = db.prepare(`INSERT INTO verifier
  (name, kind, command, timeout_s, run_base, comment_on_forge, parse_tap, created_at)
  VALUES (?, 'commands', '', ?,?,?,1,?)`).run(L('intégration paiement (démo)', 'payment integration (demo)'), 1200, 1, 1, at(6)).lastInsertRowid;
for (const m of P3X) {
  db.prepare("INSERT INTO verifier_repo (verifier_id, repo_id, mode, workdir, checkout_allowed) VALUES (?,?,'worktree',NULL,0)")
    .run(p3xVerifId, repoIds[m.project]);
}
['npm ci', 'npm run test:integ -- --tag paiement-3x'].forEach((c, i) => {
  db.prepare('INSERT INTO verifier_command (verifier_id, position, command) VALUES (?,?,?)').run(p3xVerifId, i, c);
});

const lotP3x = db.prepare('INSERT INTO lot (name, kind, created_at) VALUES (?,?,?)')
  .run(L('Paiement en 3× — tunnel complet', '3× payment — full checkout flow'), 'mr', at(0.5)).lastInsertRowid;
for (const mr of mrsP3x) {
  db.prepare("INSERT INTO lot_member (lot_id, kind, ref_id) VALUES (?, 'mr', ?)").run(lotP3x, mr.id);
}
const ciblesP3x = mrsP3x.map((mr) => ({
  repo_id: repoIds[mr.project], mr_id: mr.id, head_sha: mr.sha,
  base_sha: 'b' + require('crypto').randomBytes(19).toString('hex'),
  branch: P3X_BRANCHE, mode: 'worktree',
}));
/* Verdict VERT, et il a un sens : la base est verte AUSSI (444 tests), donc le vert du head
   n'est pas celui d'une suite déjà cassée avant la branche. */
db.prepare(`INSERT INTO verification
  (verifier_id, verifier_name, lot_id, lot_name, status, verdict, targets_json, base_run_json,
   head_run_json, imputable_json, started_at, finished_at, created_at)
  VALUES (?,?,?,?,'done','verified_pass',?,?,?,?,?,?,?)`).run(
  p3xVerifId, L('intégration paiement (démo)', 'payment integration (demo)'), lotP3x, L('Paiement en 3× — tunnel complet', '3× payment — full checkout flow'),
  JSON.stringify(ciblesP3x),
  JSON.stringify({ version: 1, status: 'pass', total: 444, duration_ms: 128000,
    commands: [{ command: 'npm ci', code: 0, duration_ms: 41000, output_tail: L('ajout de 512 paquets en 41 s', 'added 512 packages in 41s') },
      { command: 'npm run test:integ -- --tag paiement-3x', code: 0, duration_ms: 87000, output_tail: '# pass 444\n# fail 0' }] }),
  JSON.stringify({ version: 1, status: 'pass', total: 452, duration_ms: 131000, failed: [],
    commands: [{ command: 'npm ci', code: 0, duration_ms: 42000, output_tail: L('ajout de 512 paquets en 42 s', 'added 512 packages in 42s') },
      { command: 'npm run test:integ -- --tag paiement-3x', code: 0, duration_ms: 89000, output_tail: '# pass 452\n# fail 0' }] }),
  JSON.stringify([]), at(0.3515), at(0.35), at(0.35));

/* La session de codage qui a produit les cinq branches : un prompt, cinq projets, cinq MR. */
const tP3x = db.prepare(`INSERT INTO task
  (repo_id, prompt, label, branch, base_branch, status, kind, auto_push, created_at, updated_at)
  VALUES (?,?,?,?,?,?,?,1,?,?)`).run(
  repoIds['groupe/api-core'],
  L('PROJ-1408 — Ajoute le paiement en 3× sans frais pour les commandes de plus de 100 € : '
  + 'intègre le partenaire de paiement, calcule l’échéancier côté serveur et affiche-le AVANT '
  + 'la validation de la commande. Même contrat d’échéancier partout, un test couvre le calcul, '
  + 'et rien ne change pour les commandes en dessous du seuil.',
  'PROJ-1408 — Add interest-free payment in 3 instalments for orders over €100: '
  + 'integrate the payment partner, compute the payment schedule on the server and show it BEFORE '
  + 'the order is validated. Same schedule contract everywhere, one test covers the computation, '
  + 'and nothing changes for orders below the threshold.'),
  L('Paiement en 3× — tunnel complet', '3× payment — full checkout flow'), P3X_BRANCHE, 'main', 'pushed', 'code', at(0.55), at(0.5));
mrsP3x.forEach((mr) => {
  db.prepare(`INSERT INTO task_target
    (task_id, repo_id, branch, base_branch, status, commit_sha, mr_iid, mr_url, updated_at)
    VALUES (?,?,?,?,'pushed',?,?,?,?)`).run(
    tP3x.lastInsertRowid, repoIds[mr.project], P3X_BRANCHE, 'main',
    mr.sha.slice(0, 7), mr.iid, mr.web_url
      || `https://gitlab.demo/${mr.project}/-/merge_requests/${mr.iid}`, at(0.5));
});
/* UN SUIVI ENREGISTRÉ SUR UN SEUL DÉPÔT : il s'affiche dans le bloc de ce dépôt, sous sa ligne — sur
   une session à cinq dépôts, c'est là qu'on voit à qui il appartient. */
{
  const premier = mrsP3x[0];
  if (premier) {
    db.prepare('UPDATE task_target SET followup_draft = ? WHERE task_id = ? AND repo_id = ?')
      .run(L('Renomme instalments en installments partout, y compris dans le contrat.', 'Rename instalments to installments everywhere, including in the contract.'), tP3x.lastInsertRowid, repoIds[premier.project]);
  }
}

/* ---------- Git → Vérificateur : une préparation et son dernier lancement ----------
   Trois dépôts sur leur ref (deux branches, un tag livré), trois vérificateurs en séquence. Le
   premier est vert, le deuxième rouge — la suite s'arrête là : le troisième est « non lancé », avec
   son bouton pour le lancer seul. Un lancement précédent, tout vert, garnit l'historique. */
{
  const cibles = [
    { repo_id: repoIds['groupe/api-core'], branch: 'main', tag: null },
    { repo_id: repoIds['groupe/webapp-front'], branch: 'main', tag: null },
    { repo_id: repoIds['groupe/batch-jobs'], branch: null, tag: 'v2.4.0' },
  ];
  const planId = db.prepare('INSERT INTO verif_plan (name, targets_json, verifier_ids_json, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(L('Recette du vendredi', 'Friday acceptance testing'), JSON.stringify(cibles), JSON.stringify([verifierId, cmdId, p3xVerifId]), at(3), at(3)).lastInsertRowid;
  const sha = () => require('crypto').randomBytes(20).toString('hex');
  const cible = (c) => ({ repo_id: c.repo_id, mr_id: null, head_sha: sha(), base_sha: null, branch: c.tag || c.branch, tag: c.tag, mode: 'worktree' });
  const verif = (runId, vid, nom, verdict, siennes, quand, echecs = []) => db.prepare(`INSERT INTO verification
    (verifier_id, verifier_name, status, verdict, targets_json, head_run_json, imputable_json, started_at, finished_at, created_at, plan_run_id)
    VALUES (?,?,'done',?,?,?,?,?,?,?,?)`).run(vid, nom, verdict, JSON.stringify(siennes.map(cible)),
    JSON.stringify({ version: 1, status: verdict === 'verified_pass' ? 'pass' : 'fail', total: 120, duration_ms: 60000, failed: echecs, detail_source: 'tap' }),
    JSON.stringify(echecs), quand, quand, quand, runId).lastInsertRowid;
  const lancement = (quand, etapes) => {
    const runId = db.prepare('INSERT INTO verif_plan_run (plan_id, steps_json, created_at) VALUES (?,?,?)').run(planId, '[]', quand).lastInsertRowid;
    const steps = etapes.map((e) => ({ verifier_id: e.vid, verifier_name: e.nom, chaine: true, erreur: null,
      verification_id: e.verdict ? verif(runId, e.vid, e.nom, e.verdict, e.cibles, quand, e.echecs) : null }));
    db.prepare('UPDATE verif_plan_run SET steps_json = ? WHERE id = ?').run(JSON.stringify(steps), runId);
  };
  const [api, front, batch] = cibles;
  lancement(at(2), [
    { vid: verifierId, nom: L('integ (démo)', 'integ (demo)'), verdict: 'verified_pass', cibles: [api, front] },
    { vid: cmdId, nom: L('tests front (démo)', 'front tests (demo)'), verdict: 'verified_pass', cibles: [front, batch] },
    { vid: p3xVerifId, nom: L('intégration paiement (démo)', 'payment integration (demo)'), verdict: 'verified_pass', cibles: [api, front, batch] },
  ]);
  lancement(at(0.2), [
    { vid: verifierId, nom: L('integ (démo)', 'integ (demo)'), verdict: 'verified_pass', cibles: [api, front] },
    { vid: cmdId, nom: L('tests front (démo)', 'front tests (demo)'), verdict: 'verified_fail', cibles: [front, batch],
      echecs: [{ test: L('panier › total avec remise', 'cart › total with discount'), message: L('attendu 90, reçu 100', 'expected 90, received 100') }] },
    { vid: p3xVerifId, nom: L('intégration paiement (démo)', 'payment integration (demo)') },
  ]);

  /* LA CHAÎNE DE VALIDATION de la session « Endpoint /metrics » : le premier vérificateur vert sur la base
     puis sur la branche ; le second rouge deux fois sur la BASE — la carte dit « base cassée — à toi » et
     propose « Relancer ». */
  const tache = t1.lastInsertRowid;
  // Récente : le cockpit (les trois derniers jours) la montre « à toi », chaîne arrêtée.
  db.prepare('UPDATE task SET verify_chain = ?, auto_push = 1, updated_at = ? WHERE id = ?').run(JSON.stringify([verifierId, cmdId, p3xVerifId]), at(0.05), tache);
  const chaineId = db.prepare('INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(tache, '[]', 'attention', at(3.9), at(3.9)).lastInsertRowid;
  const enChaine = (vid, nom, verdict, ref, quand) => {
    const id = verif(null, vid, nom, verdict, [{ ...api, branch: ref }], quand, verdict === 'verified_pass' ? [] : [{ test: L('migration › colonne metrics', 'migration › metrics column'), message: L('table absente sur main', 'table missing on main') }]);
    db.prepare('UPDATE verification SET chaine_id = ? WHERE id = ?').run(chaineId, id);
    return { verification_id: id, sig: '', at: quand };
  };
  const etapes = [
    { verifier_id: verifierId, verifier_name: L('integ (démo)', 'integ (demo)'), erreur: null,
      base: { depuis: 0, runs: [enChaine(verifierId, L('integ (démo)', 'integ (demo)'), 'verified_pass', 'main', at(3.95))] },
      head: { depuis: 0, runs: [enChaine(verifierId, L('integ (démo)', 'integ (demo)'), 'verified_pass', 'ai/metrics-endpoint', at(3.94))] } },
    { verifier_id: cmdId, verifier_name: L('tests front (démo)', 'front tests (demo)'), erreur: null,
      base: { depuis: 0, runs: [enChaine(cmdId, L('tests front (démo)', 'front tests (demo)'), 'verified_fail', 'main', at(3.93)), enChaine(cmdId, L('tests front (démo)', 'front tests (demo)'), 'verified_fail', 'main', at(3.92))] },
      head: { depuis: 0, runs: [] } },
    /* Le troisième : rouge deux fois sur la BRANCHE ; la session qui a écrit le code a diagnostiqué —
       l'environnement, pas la branche —, la carte montre sa conclusion et sa preuve. */
    { verifier_id: p3xVerifId, verifier_name: L('intégration paiement (démo)', 'payment integration (demo)'), erreur: null,
      base: { depuis: 0, runs: [enChaine(p3xVerifId, L('intégration paiement (démo)', 'payment integration (demo)'), 'verified_pass', 'main', at(3.91))] },
      head: { depuis: 0, runs: [enChaine(p3xVerifId, L('intégration paiement (démo)', 'payment integration (demo)'), 'verified_fail', 'ai/metrics-endpoint', at(3.9)),
        enChaine(p3xVerifId, L('intégration paiement (démo)', 'payment integration (demo)'), 'verified_fail', 'ai/metrics-endpoint', at(3.89))] },
      diag: { rounds: 1, en_cours: null, dernier: { cause: 'environnement', sig: '', at: at(3.85),
        preuve: L('Le scénario échoue sur un délai de connexion au bac à sable de paiement ; la branche ne touche pas ce client.', 'The scenario fails on a connection timeout to the payment sandbox; the branch does not touch that client.') } } },
  ];
  db.prepare('UPDATE verif_chaine SET steps_json = ? WHERE id = ?').run(JSON.stringify(etapes), chaineId);
  /* …et la branche est en retard de trois commits sur `main` (merge propre) : la carte et la frise proposent
     « Mettre à jour avec main et relancer », devant. En démo, la mesure n'est pas refaite et le geste est décoratif. */
  db.prepare('UPDATE verif_chaine SET rattrapage_json = ? WHERE id = ?').run(JSON.stringify({ retard: { sig: '', at: at(0.05), projets: [
    { repo_id: repoIds['groupe/api-core'], project: 'groupe/api-core', base: 'main', branch: 'ai/metrics-endpoint', etat: 'propre', commits: 3, conflits: [] }] } }), chaineId);

  /* HORS DÉPÔT, LA CHAÎNE AUSSI : « Cache des tarifs », codée dans le dossier `api-core` de l'utilisateur, sa
     branche poussée — et sa SESSION DE VALIDATION sur le dépôt reconnu par le remote, où la chaîne est passée
     au vert. La carte hors dépôt dit « tout est vert » et ouvre la session de validation, qui ramène à elle. */
  {
    const branche = 'feature/cache-tarifs';
    const demande = L('Mets en cache la grille tarifaire (5 min) et invalide-la à chaque import.', 'Cache the price grid (5 min) and invalidate it on every import.');
    const lt = db.prepare(`INSERT INTO local_task (prompt, label, status, branch, auto_push, verify_chain, created_at, updated_at, finished_at)
      VALUES (?,?,?,?,1,?,?,?,?)`).run(demande, L('Cache des tarifs', 'Pricing cache'), 'done', branche, JSON.stringify([verifierId]), at(0.9), at(0.9), at(0.9)).lastInsertRowid;
    // Le dossier est resté au SHA qu'il a poussé ; la chaîne a poussé une correction depuis : la carte dit « à récupérer ».
    db.prepare(`INSERT INTO local_task_dir (task_id, path, status, branch, base_branch, git_status, commit_sha, repo_id, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(lt, '/home/moi/dev/api-core', 'done', branche, 'main', 'pushed', 'c4ce7a1', repoIds['groupe/api-core'], at(0.9));
    const val = db.prepare(`INSERT INTO task (repo_id, prompt, label, branch, base_branch, status, kind, verify_chain, auto_push, local_task_id, created_at, updated_at)
      VALUES (?,?,?,?,?,'pushed','code',?,1,?,?,?)`).run(repoIds['groupe/api-core'], demande, L('Validation · Cache des tarifs', 'Validation · Pricing cache'), branche, 'main',
      JSON.stringify([verifierId]), lt, at(0.89), at(0.89)).lastInsertRowid;
    db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at)
      VALUES (?,?,?,?,'pushed',?,?)`).run(val, repoIds['groupe/api-core'], branche, 'main', 'd9e1b07', at(0.89));
    const cid = db.prepare('INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?,?,?,?,?)')
      .run(val, '[]', 'passed', at(0.88), at(0.85)).lastInsertRowid;
    const run = (ref, quand) => {
      const id = verif(null, verifierId, L('integ (démo)', 'integ (demo)'), 'verified_pass', [{ ...api, branch: ref }], quand);
      db.prepare('UPDATE verification SET chaine_id = ? WHERE id = ?').run(cid, id);
      return { verification_id: id, sig: `${repoIds['groupe/api-core']}:d9e1b07`, at: quand };
    };
    db.prepare('UPDATE verif_chaine SET steps_json = ? WHERE id = ?').run(JSON.stringify([{ verifier_id: verifierId, verifier_name: L('integ (démo)', 'integ (demo)'), erreur: null,
      base: { depuis: 0, runs: [run('main', at(0.87))] }, head: { depuis: 0, runs: [run(branche, at(0.86))] } }]), cid);
  }

  /* « PRÊT À LANCER » : une session de la journée enregistrée sans être lancée — ticket PROJ-1421, dépôt saisi
     dans la fenêtre, chaîne reprise du modèle. Le cockpit la propose avec Lancer, Éditer, Supprimer. */
  const pret = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, jira_key, verify_chain, auto_push, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`).run(repoIds['groupe/api-core'], L('Contexte du ticket PROJ-1421\n\n---\n\nCorrige la déconnexion après 30 minutes de session.', 'Context of ticket PROJ-1421\n\n---\n\nFix the logout after 30 minutes of session.'),
    'feature/PROJ-1421-deconnexion', 'main', 'new', 'code', L('PROJ-1421 Déconnexion après 30 min', 'PROJ-1421 Logout after 30 min'), 'PROJ-1421', JSON.stringify([verifierId, cmdId]), at(0.1), at(0.1)).lastInsertRowid;
  /* Sur deux dépôts — l'API et le front : chacun a sa frise, et sa validation y est rangée — « integ » couvre
     les deux (groupe backend), « tests front » le seul front. */
  for (const projet of ['groupe/api-core', 'groupe/webapp-front']) {
    db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at) VALUES (?,?,?,?,?,?)')
      .run(pret, repoIds[projet], 'feature/PROJ-1421-deconnexion', 'main', 'new', at(0.1));
  }

  /* EN PLEINE CONVERGENCE : une session de la journée codée, poussée, sa MR ouverte, deux passes faites (5,1 →
     6,4 → 7,2) et l'IA qui pose une question pendant la TROISIÈME correction — la frise du cockpit la montre « à
     toi » à cette étape, avec la chaîne et le scénario de couverture qui suivront. Une boucle « en cours »
     ne survivrait pas au démarrage : le serveur arrête ce qui tournait. */
  const mrHotfix = db.prepare("SELECT id, iid, web_url FROM mr WHERE repo_id = ? AND source_branch = 'hotfix/export-timeout'").get(repoIds['groupe/batch-jobs']);
  if (mrHotfix) {
    const conv = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, jira_key, verify_chain, verify_chain_scenario, auto_push, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(repoIds['groupe/batch-jobs'], L('Corrige le timeout de l’export nocturne.', 'Fix the nightly export timeout.'), 'hotfix/export-timeout', 'main', 'needs_input', 'code',
      L('PROJ-1430 Timeout export nocturne', 'PROJ-1430 Nightly export timeout'), 'PROJ-1430', JSON.stringify([verifierId, cmdId]), JSON.stringify({ verifier_id: verifierId, skill: null }), at(0.08), at(0.01)).lastInsertRowid;
    db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, mr_iid, mr_url, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(conv, repoIds['groupe/batch-jobs'], 'hotfix/export-timeout', 'main', 'needs_input', 'b7e1c0d', mrHotfix.iid, mrHotfix.web_url, at(0.05));
    // La question est posée depuis un quart d'heure : la frise dit « à toi · depuis 14 min ».
    db.prepare(`INSERT INTO convergence_run (mr_id, status, threshold, max_passes, passes_done, start_note, best_note, phase, phase_at, notes_json, message, started_at, finished_at)
      VALUES (?, 'needs_input', 8, 3, 2, 5.1, 7.2, 'fix', ?, '[5.1,6.4,7.2]', ?, ?, ?)`).run(mrHotfix.id, at(0.01), L('En attente de tes réponses.', 'Waiting for your answers.'), at(0.04), at(0.01));
  }
}

/* ---------- L'étape tests de la chaîne : écrits dans les deux zones, verts, MR de tests prête ----------
   Une session du jour, validée : son scénario attendu (venu du ticket), un test écrit dans l'API (poussé, dans la
   MR, « commit de tests non relu »), un scénario et une fixture écrits par la passe du dépôt de tests
   (webapp-front, le réglage de la démo) dans un worktree de Mergerie, sur une branche poussée avec sa merge
   request — passée de brouillon à prête au vert. Tous les vérificateurs ont été rejoués, verts. */
{
  const api = repoIds['groupe/api-core']; const front = repoIds['groupe/webapp-front'];
  const BR = 'feature/PROJ-1433-export-csv';
  const h = () => require('crypto').randomBytes(20).toString('hex');
  const shaCode = h(); const shaTests = h(); const departFront = h(); const finFront = h();
  const tId = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, jira_key, verify_chain, verify_chain_scenario, auto_push, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(api, L('Contexte du ticket PROJ-1433\n\n---\n\nAjoute l’export CSV des factures du mois.', 'Context of ticket PROJ-1433\n\n---\n\nAdd the CSV export of the month’s invoices.'), BR, 'main', 'pushed', 'code',
    L('PROJ-1433 Export CSV des factures', 'PROJ-1433 CSV export of invoices'), 'PROJ-1433', JSON.stringify([verifierId, cmdId]),
    JSON.stringify({ actif: true, attendu: L('Un export de 3 factures produit un CSV de 4 lignes (en-tête compris),\nmontants au format 1 234,56 et dates au format JJ/MM/AAAA.', 'An export of 3 invoices produces a 4-line CSV (header included),\namounts formatted as 1 234,56 and dates as DD/MM/YYYY.'), attendu_source: 'jira' }),
    at(0.06), at(0.02)).lastInsertRowid;
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, mr_iid, mr_url, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(tId, api, BR, 'main', 'pushed', shaTests, 271, 'https://gitlab.demo/groupe/api-core/-/merge_requests/271', at(0.03));
  const chaineId = db.prepare('INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(tId, '[]', 'validated', at(0.05), at(0.02)).lastInsertRowid;
  const lancement = (vid, nom, quand, head) => {
    const id = db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, started_at, finished_at, created_at, chaine_id)
      VALUES (?,?, 'done', 'verified_pass', ?, ?, ?, ?, ?)`).run(vid, nom, JSON.stringify([{ repo_id: api, mr_id: null, head_sha: head, base_sha: null, branch: BR, mode: 'worktree' }]),
      quand, quand, quand, chaineId).lastInsertRowid;
    return id;
  };
  const sigChaine = `${api}:${shaCode}`;
  const sigRejeu = `${api}:${shaTests}|${front}:${finFront}`;
  const cote = (vid, nom, quand, head, sig) => ({ runs: [{ verification_id: lancement(vid, nom, quand, head), sig, at: quand }], depuis: 0 });
  const etapes = [
    { verifier_id: verifierId, verifier_name: L('integ (démo)', 'integ (demo)'), erreur: null, base: cote(verifierId, L('integ (démo)', 'integ (demo)'), at(0.05), 'main', ''), head: cote(verifierId, L('integ (démo)', 'integ (demo)'), at(0.045), shaCode, sigChaine) },
    { verifier_id: cmdId, verifier_name: L('tests front (démo)', 'front tests (demo)'), erreur: null, base: cote(cmdId, L('tests front (démo)', 'front tests (demo)'), at(0.044), 'main', ''), head: cote(cmdId, L('tests front (démo)', 'front tests (demo)'), at(0.04), shaCode, sigChaine) },
  ];
  const scenario = {
    prepare: false, ecrit: true, a_rejouer: true, final: 'vert', corrections: 0, code_modifie: [],
    sig_chaine: sigChaine, sigs_etape: [sigChaine, `${api}:${shaTests}`],
    depots: [
      { zone: 'session', repo_id: api, project: 'groupe/api-core', chemin: '', branche: BR, sha_depart: shaCode, sha_final: shaTests,
        ajoutes: ['tests/export/factures-csv.test.js'], modifies: [], supprimes: [], tests: ['tests/export/factures-csv.test.js'], autres: [], mr_iid: 271,
        mr_url: 'https://gitlab.demo/groupe/api-core/-/merge_requests/271' },
      { zone: 'tests', repo_id: front, project: 'groupe/webapp-front', chemin: '', branche: BR, base: 'main', cree: true,
        sha_depart: departFront, sha_final: finFront, ajoutes: ['e2e/export-factures.spec.ts'], modifies: ['e2e/fixtures/factures.json'], supprimes: [],
        tests: ['e2e/export-factures.spec.ts', 'e2e/fixtures/factures.json'], autres: [], pousse: true,
        mr_iid: 88, mr_url: 'https://gitlab.demo/groupe/webapp-front/-/merge_requests/88', mr_pret: true },
    ],
    rejeu: {
      [verifierId]: { runs: [{ verification_id: lancement(verifierId, L('integ (démo)', 'integ (demo)'), at(0.025), shaTests), sig: sigRejeu, at: at(0.025) }], depuis: 0 },
      [cmdId]: { runs: [{ verification_id: lancement(cmdId, L('tests front (démo)', 'front tests (demo)'), at(0.022), shaTests), sig: sigRejeu, at: at(0.022) }], depuis: 0 },
    },
  };
  db.prepare('UPDATE verif_chaine SET steps_json = ?, scenario_json = ? WHERE id = ?').run(JSON.stringify(etapes), JSON.stringify(scenario), chaineId);
}

/* ---------- « Couvert selon l'IA — à confirmer » ----------
   Une session du jour dont l'agent, à l'étape tests, n'a rien écrit et cite un test existant : la chaîne, verte
   sur la base et sur la branche, ne se valide pas sur sa parole. La carte montre le fichier cité, la raison de
   l'agent, « passait déjà sur la base », et attend Confirmer ou Rejeter (raison obligatoire). */
{
  const api = repoIds['groupe/api-core'];
  const BR = 'fix/PROJ-1437-arrondi-tva';
  const sha = require('crypto').randomBytes(20).toString('hex');
  const tId = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, jira_key, verify_chain, verify_chain_scenario, auto_push, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(api, L('Corrige l’arrondi de la TVA sur les lignes à quantité décimale.', 'Fix the VAT rounding on lines with a decimal quantity.'), BR, 'main', 'pushed', 'code',
    L('PROJ-1437 Arrondi de la TVA', 'PROJ-1437 VAT rounding'), 'PROJ-1437', JSON.stringify([verifierId]),
    JSON.stringify({ actif: true, attendu: L('Une ligne de 2,5 × 3,99 € donne une TVA de 1,99 €, pas 2,00 €.', 'A line of 2.5 × €3.99 gives €1.99 of VAT, not €2.00.'), attendu_source: 'saisi' }),
    at(0.04), at(0.015)).lastInsertRowid;
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(tId, api, BR, 'main', 'pushed', sha, at(0.03));
  const chaineId = db.prepare('INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(tId, '[]', 'attention', at(0.03), at(0.015)).lastInsertRowid;
  const run = (ref, quand, sig) => {
    const id = db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, started_at, finished_at, created_at, chaine_id)
      VALUES (?,?, 'done', 'verified_pass', ?, ?, ?, ?, ?)`).run(verifierId, L('integ (démo)', 'integ (demo)'), JSON.stringify([{ repo_id: api, mr_id: null, head_sha: ref, base_sha: null, branch: BR, mode: 'worktree' }]),
      quand, quand, quand, chaineId).lastInsertRowid;
    return { runs: [{ verification_id: id, sig, at: quand }], depuis: 0 };
  };
  const sig = `${api}:${sha}`;
  const etapes = [{ verifier_id: verifierId, verifier_name: L('integ (démo)', 'integ (demo)'), erreur: null, base: run('main', at(0.028), ''), head: run(sha, at(0.025), sig) }];
  const scenario = {
    prepare: false, ecrit: true, a_rejouer: false, final: null, a_confirmer: true, corrections: 0, code_modifie: [], depots: [],
    sig_chaine: sig, sigs_etape: [sig],
    couvert: { par: [{ project: 'groupe/api-core', repo_id: api, chemin: 'tests/facturation/tva.test.js', inchange: true }],
      raison: L('tva.test.js vérifie déjà l’arrondi au centime de chaque ligne (« arrondit au centime le plus proche »).', 'tva.test.js already checks the rounding to the cent of each line ("rounds to the nearest cent").') },
  };
  db.prepare('UPDATE verif_chaine SET steps_json = ?, scenario_json = ? WHERE id = ?').run(JSON.stringify(etapes), JSON.stringify(scenario), chaineId);
}

/* ---------- Notes, todos et rappels (plan_add_notes.md §10) ----------
   La démo doit montrer l'onglet VIVANT, brief compris : une page avec des références
   autolinkées vers de vraies MR et un vrai ticket, des todos de toutes les formes (haute
   priorité sans date, échéance dépassée → rappel dès le chargement, liée à une MR, faite
   hier, archivée). Le brief se remplit alors tout seul à partir de ce qui est déjà semé —
   sessions en attente, verdict rouge, MR fraîches et MR dormantes comprises. */
{
  const mrHealth = mrsAtraiter.find((m) => m.project === 'groupe/api-core');
  /* B4 — une note cite aussi une merge request DÉJÀ REVIEWÉE : c'est sur le rapport que
     « 2 notes en parlent » s'affiche, et une citation qui ne vise que des MR à traiter ne
     montrerait jamais le lien entrant. */
  const mrCitee = db.prepare(`SELECT mr.iid FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE repo.project = 'groupe/api-core' AND mr.status = 'reviewed' ORDER BY mr.iid LIMIT 1`).get();
  const insPage = db.prepare(`INSERT INTO note_page (title, content, pinned, created_at, updated_at)
    VALUES (?,?,?,?,?)`);
  insPage.run(L('Points à aborder au daily', 'Points to raise at the daily'),
    [L('- Relancer le PSP sur le retry : la session IA attend une réponse.', '- Chase the PSP about the retry: the AI session is waiting for an answer.'),
      L(`- Reparler de !${mrHealth.iid} — la sonde de santé change le readiness du déploiement.`, `- Bring up !${mrHealth.iid} again — the health probe changes the deployment’s readiness.`),
      L('- PROJ-1390 bloque la facturation ; Sofia doit être prévenue dès la revue.', '- PROJ-1390 blocks billing; Sofia must be told as soon as it is in review.'),
      L(`- La validation des webhooks (!${mrCitee.iid}) reste à trancher : on garde le schéma strict ?`, `- The webhook validation (!${mrCitee.iid}) is still to be settled: do we keep the strict schema?`),
      '',
      L('## À ne pas oublier', '## Not to forget'),
      L('Le point archi de jeudi porte sur le cache : préparer deux chiffres.', 'Thursday’s architecture meeting is about the cache: prepare two figures.')].join('\n'),
    1, at(3), at(0.2));
  /* Une page AVEC UNE CAPTURE : coller une image est un geste de l'onglet Notes, et sans un
     exemple semé la démo ne montrerait qu'un éditeur de texte. L'image est fabriquée ici même
     (un PNG uni, quelques dizaines d'octets) : pas de binaire à versionner, et le fichier vit
     où l'application le range, `data/notes/<page>/`. */
  {
    const id = insPage.run(L('Bug du tunnel de paiement', 'Checkout flow bug'),
      [L('Le total affiché à l’étape 3 ne correspond pas au panier — reproduit deux fois ce matin.', 'The total shown at step 3 does not match the cart — reproduced twice this morning.'),
        '',
        L('Capture :', 'Screenshot:'),
        ''].join('\n'), 0, at(1), at(0.5)).lastInsertRowid;
    const dossier = ensureDir(path.join(DEMO_DIR, 'notes', String(id)));
    const fichier = path.join(dossier, 'img_1.png');
    fs.writeFileSync(fichier, pngUni(360, 120, [79, 156, 249]));
    const imgId = db.prepare('INSERT INTO note_image (page_id, path, created_at) VALUES (?,?,?)')
      .run(id, fichier, at(0.5)).lastInsertRowid;
    db.prepare('UPDATE note_page SET content = content || ? WHERE id = ?')
      .run(L(`![capture](/api/notes/${id}/images/${imgId})\n`, `![screenshot](/api/notes/${id}/images/${imgId})\n`), id);
  }
  insPage.run(L('Notes migration TypeORM', 'TypeORM migration notes'),
    [L('Bilan de l’essai de la semaine dernière.', 'Review of last week’s trial.'),
      '',
      L('| étape | état |', '| step | status |'),
      '|---|---|',
      L('| entités | fait |', '| entities | done |'),
      L('| relations | en cours |', '| relations | in progress |'),
      L('| migrations | à faire |', '| migrations | to do |'),
      '',
      L('`repository.find()` remplace les requêtes brutes ; attention au N+1 sur les relations.', '`repository.find()` replaces the raw queries; watch out for N+1 on relations.'),
      '',
      L(`Suite dans !${mrHealth.iid}, ticket PROJ-833.`, `Continued in !${mrHealth.iid}, ticket PROJ-833.`)].join('\n'),
    0, at(9), at(2));

  const insTodo = db.prepare(`INSERT INTO todo
    (title, priority, status, note, link_kind, link_ref, due_at, reminded_at, done_at, archived_at, created_at, updated_at)
    VALUES (@title,@priority,@status,@note,@link_kind,@link_ref,@due_at,@reminded_at,@done_at,@archived_at,@created_at,@updated_at)`);
  const todo = (o) => insTodo.run({
    priority: 'normal', status: 'open', note: null, link_kind: null, link_ref: null,
    due_at: null, reminded_at: null, done_at: null, archived_at: null,
    created_at: at(2), updated_at: at(1), ...o,
  });

  // Haute priorité SANS date : c'est ce qui se perd, et que le brief remonte tout seul.
  todo({ title: L('Décider du format de log avant le point archi', 'Decide on the log format before the architecture meeting'), priority: 'high', created_at: at(5) });
  /* Échéance DÉPASSÉE : au chargement de la démo, le rappel part vraiment. C'est inoffensif
     et ça montre la fonctionnalité mieux que n'importe quelle capture d'écran. */
  todo({ title: L('Relancer la plateforme sur le quota Redis', 'Chase the platform team about the Redis quota'), priority: 'high',
    note: L('sans réponse depuis mardi', 'no answer since Tuesday'), due_at: at(0.05) });
  todo({ title: L('Vérifier la migration d’index avant le déploiement', 'Check the index migration before the deployment'),
    due_at: new Date(Date.now() + 0.4 * day).toISOString() });
  // Liée à une MR : le lien vers l'objet suivi est cliquable depuis la liste.
  todo({ title: L(`Suivre !${mrHealth.iid} — sonde de santé`, `Follow !${mrHealth.iid} — health probe`), link_kind: 'mr', link_ref: String(mrHealth.id),
    note: L('à merger avant la mise en prod de jeudi', 'to merge before Thursday’s production release') });
  todo({ title: L('Relire la note de migration TypeORM', 'Reread the TypeORM migration note'), priority: 'low' });
  todo({ title: L('Repasser sur les libellés d’erreur du tunnel de paiement', 'Go over the error labels of the checkout flow again'),
    priority: 'normal', created_at: at(2) });
  // Faite hier : elle reste barrée sept jours, on voit ce qu'on a fait cette semaine.
  todo({ title: L('Préparer les chiffres du cache catalogue', 'Prepare the catalogue cache figures'), status: 'done', done_at: at(1), created_at: at(4) });
  // Archivée : le tiroir n'est pas vide, et rien n'a jamais été supprimé.
  todo({ title: L('Nettoyer les branches de l’ancien sprint', 'Clean up the branches of the previous sprint'), status: 'done',
    done_at: at(12), archived_at: at(5), created_at: at(20) });
}

/* Ce qu'un onglet de plugin montre en démo, c'est le plugin qui le sème (`ctx.demo.seed`), quand `MERGERIE_DEMO_PLUGINS` l'installe. */

/* ── CE QUE LA SECONDE PASSE A AJOUTÉ, RENDU VISIBLE ────────────────────────────────────────
   Placé À LA FIN, et pas à côté des autres inserts : ces trois blocs LISENT ce que le seed
   vient d'écrire (les merge requests reviewées, celles du ticket PROJ-1408, les tickets
   surveillés). Posés plus haut, ils ne trouvaient rien et ne faisaient rien — en silence. */

/* LES REVIEWS PORTENT LEUR COÛT. Sans propriétaire sur ces usages, le classement « les reviews
   les plus coûteuses » et le coût affiché sur un rapport restent vides — c'est-à-dire que la
   démo ne montre pas ce qu'elle vient d'ajouter. On rattache donc quelques appels aux merge
   requests reviewées, avec des montants qui se distinguent (une grosse, deux moyennes). */
{
  const reviewees = db.prepare("SELECT id FROM mr WHERE status IN ('reviewed','done') ORDER BY id LIMIT 4").all();
  const montants = [24800, 12300, 8100, 5400];
  reviewees.forEach((m, i) => {
    const tok = montants[i] || 4000;
    db.prepare(`INSERT INTO usage (kind, prompt_chars, output_chars, tokens_est, created_at, owner_kind, owner_id)
      VALUES ('review', ?, ?, ?, ?, 'mr', ?)`).run(tok * 4, tok, tok, iso(3 + i), m.id);
  });
}

/* UNE SURVEILLANCE QUI POSE SA TODO au changement d'état : la case est décochée par défaut, et
   la démo doit montrer à quoi elle sert — sinon on la lit sans comprendre ce qu'elle promet. */
db.prepare("UPDATE jira_watch SET todo_on_change = 1 WHERE key = (SELECT key FROM jira_watch ORDER BY key LIMIT 1)").run();

/* LE STATUT DU TICKET SUR DES MERGE REQUESTS NON SURVEILLÉES : c'est tout l'intérêt du
   changement — « ticket en revue » n'existait que pour les tickets watchés, c'est-à-dire presque
   jamais là où l'on choisit quoi reviewer. On le range comme la découverte le ferait. */
db.prepare(`UPDATE mr SET ticket_jira_key = 'PROJ-1408', ticket_jira_status = 'En revue',
    ticket_jira_category = 'indeterminate'
  WHERE source_branch LIKE '%PROJ-1408%' AND COALESCE(closed_seen, 0) = 0`).run();

/* ---------- LES AGENTS (spec agents §13) ----------
   Trois agents livrés, deux agents de domaine avec leur connaissance versionnée, et pour
   chacun une session terminée. Ce qu'on veut MONTRER, et qui n'existe qu'ici : une carte
   avec un chemin non vérifié, un écart signalé par un run, une version en attente de
   validation, et un run déclenché par un HORAIRE — l'état qu'aucun clic ne produit. */
{
  const agentprofile = require('../src/agent/profile');
  const { agentsDir } = require('../src/core/paths');
  agentprofile.seedBuiltins();

  const doc = db.prepare("SELECT * FROM agent WHERE builtin_key = 'librarian'").get();
  const enq = db.prepare("SELECT * FROM agent WHERE builtin_key = 'investigator'").get();

  const insAgent = db.prepare(`INSERT INTO agent (name, description, kind, scope_kind, system_prompt,
      prompt_template, model, permission_mode, allowed_tools_json, disallowed_tools_json, max_turns,
      skills_json, subagents_json, output_kind, knowledge_prompt, defaults_json, created_at, updated_at)
    VALUES (?,?,'explore','repos','', '{question}', '', '', '[]', '[]', 60, '[]', '{}', 'report', ?, '{}', ?, ?)`);
  const insRepoAgent = db.prepare("INSERT INTO agent_repo (agent_id, repo_id, branch, role) VALUES (?,?,'','readonly')");
  const insK = db.prepare(`INSERT INTO agent_knowledge (agent_id, version, md_path, repos_json, task_id,
      diff_summary, gaps_json, status, created_at, activated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);

  const ecrireK = (agentId, n, contenu) => {
    const f = path.join(agentsDir(agentId), `knowledge-v${n}.md`);
    fs.writeFileSync(f, contenu, 'utf8');
    return f;
  };

  // « Notifications » : trois versions — une remplacée, une en service, une à valider.
  const notif = insAgent.run('Notifications', L('Où les notifications sont émises, par quel mécanisme, et comment on les teste.', 'Where notifications are emitted, through which mechanism, and how they are tested.'),
    L('les notifications : émission, routage, types, configuration, tests', 'notifications: emission, routing, types, configuration, tests'), at(20), at(1)).lastInsertRowid;
  for (const projet of ['groupe/api-core', 'groupe/webapp-front']) insRepoAgent.run(notif, repoIds[projet]);
  const reposNotif = JSON.stringify([
    { repo_id: repoIds['groupe/api-core'], project: 'groupe/api-core', role: L('émission et routage', 'emission and routing'), sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', paths: ['src/notify.js', 'src/templates/notifications'], unverified: ['src/notify-inexistant.js'] },
    { repo_id: repoIds['groupe/webapp-front'], project: 'groupe/webapp-front', role: L('affichage', 'display'), sha: 'b2c3d4e5f60718293a4b5c6d7e8f901234567890', paths: ['src/components/Toast.jsx'], unverified: [] },
  ]);
  const corpsNotif = (v) => [L(`# Les notifications`, `# Notifications`), L('## Périmètre', '## Scope'),
    L('Ce que le sujet couvre : l’émission, le routage et l’affichage. Ce qu’il ne couvre pas : les e-mails transactionnels.', 'What the subject covers: emitting, routing and displaying. What it does not cover: transactional emails.'),
    L('## Dépôts concernés', '## Repositories involved'),
    L('- **groupe/api-core** — émission et routage — chemins clés : `src/notify.js`, `src/templates/notifications`', '- **groupe/api-core** — emission and routing — key paths: `src/notify.js`, `src/templates/notifications`'),
    L('- **groupe/webapp-front** — affichage — chemins clés : `src/components/Toast.jsx`', '- **groupe/webapp-front** — display — key paths: `src/components/Toast.jsx`'),
    L('## Points d’entrée', '## Entry points'), L('- `src/notify.js` : `push(kind, payload)`.', '- `src/notify.js`: `push(kind, payload)`.'),
    L('## Mécanismes', '## Mechanisms'), L('- Un bus interne, écouté par un worker qui appelle le canal choisi.', '- An internal bus, listened to by a worker that calls the chosen channel.'),
    L('## Types / variantes', '## Types / variants'), '- `queue_done`, `review_done`, `job_failed`, `session_done`.',
    '## Configuration', L('- Les canaux actifs vivent dans la table `config`.', '- The active channels live in the `config` table.'),
    '## Tests', L('- `test/unit-notify.test.js` couvre le routage, pas l’affichage.', '- `test/unit-notify.test.js` covers routing, not display.'),
    L('## Pièges', '## Pitfalls'), L('- Le worker avale les erreurs de canal.', '- The worker swallows channel errors.'),
    L('## Non trouvé', '## Not found'), L('- `src/notify-inexistant.js` *(non vérifié)*', '- `src/notify-inexistant.js` *(unverified)*'),
    L('## Notes de l’équipe', '## Team notes'),
    L('Le canal Slack est désactivé depuis l’incident de mars — ne pas le rallumer sans prévenir l’astreinte.', 'The Slack channel has been disabled since the March incident — do not switch it back on without telling the on-call engineer.'),
    v === 3 ? L('## Ce qui a changé\nLe dossier des gabarits a été renommé ; deux types de notification se sont ajoutés.', '## What changed\nThe templates folder was renamed; two notification types were added.') : '',
  ].filter(Boolean).join('\n');
  insK.run(notif, 1, ecrireK(notif, 1, corpsNotif(1)), reposNotif, null, null, '[]', 'superseded', at(20), at(20));
  insK.run(notif, 2, ecrireK(notif, 2, corpsNotif(2)), reposNotif, null, null,
    JSON.stringify([{ task_id: 0, project: 'groupe/api-core', path: 'src/templates/notifications', note: L('le dossier a été renommé en src/notifications/templates', 'the folder was renamed to src/notifications/templates'), at: at(2) }]),
    'active', at(9), at(9));
  insK.run(notif, 3, ecrireK(notif, 3, corpsNotif(3)), reposNotif, null,
    L('Dépôts ajoutés : aucun.\n2 chemins apparus.\nLe dossier des gabarits a été renommé.', 'Repositories added: none.\n2 paths appeared.\nThe templates folder was renamed.'), '[]', 'pending', at(1), null);
  /* La CARTE DES WORKFLOWS de « Notifications » : celle que rend le cartographe de démonstration,
     sur les deux versions récentes. Les dépôts de démo ne sont pas clonés au seed : les preuves
     sont marquées comme le contrôle les marquerait — celle qui cite un fichier absent du dépôt
     reste non retrouvée, et l'écran le montre. */
  {
    const wf = require('../src/agent/workflows');
    const { workflowsDemo } = require('../src/demo/agents');
    const c = wf.assembler(workflowsDemo('groupe/api-core', 'groupe/webapp-front'));
    for (const w of c.workflows) for (const e of w.etapes) for (const pr of e.preuves) pr.ok = pr.fichier !== 'src/notify.js';
    for (const k of c.composants) k.preuve.ok = k.preuve.fichier !== 'src/notify.js';
    const carte = JSON.stringify({ workflows: c.workflows, composants: c.composants, stats: wf.stats(c.workflows) });
    db.prepare('UPDATE agent_knowledge SET workflows_json = ? WHERE agent_id = ? AND version IN (2, 3)').run(carte, notif);
  }

  // « BDD » : une seule version, en service.
  const bdd = insAgent.run(L('Accès base de données', 'Database access'), L('Comment on parle à la base : connexions, migrations, transactions.', 'How we talk to the database: connections, migrations, transactions.'),
    L('l’accès à la base : connexions, migrations, transactions, jeux d’essai', 'database access: connections, migrations, transactions, test data sets'), at(12), at(12)).lastInsertRowid;
  insRepoAgent.run(bdd, repoIds['groupe/api-core']);
  insRepoAgent.run(bdd, repoIds['groupe/batch-jobs']);
  insK.run(bdd, 1, ecrireK(bdd, 1, [L(`# L’accès à la base`, `# Database access`), L('## Périmètre', '## Scope'),
    L('Ce que le sujet couvre : la connexion, les migrations et les transactions. Pas le schéma métier.', 'What the subject covers: the connection, the migrations and the transactions. Not the business schema.'),
    L('## Dépôts concernés', '## Repositories involved'),
    L('- **groupe/api-core** — connexion et transactions — chemins clés : `src/db.js`', '- **groupe/api-core** — connection and transactions — key paths: `src/db.js`'),
    L('- **groupe/batch-jobs** — migrations — chemins clés : `db/migrations`', '- **groupe/batch-jobs** — migrations — key paths: `db/migrations`'),
    L('## Points d’entrée', '## Entry points'), L('- `src/db.js` ouvre un pool unique.', '- `src/db.js` opens a single pool.'),
    L('## Mécanismes', '## Mechanisms'), L('- Les migrations sont jouées au démarrage, jamais à la main.', '- Migrations are run at startup, never by hand.'),
    L('## Types / variantes', '## Types / variants'), '## Configuration', '## Tests', L('## Pièges', '## Pitfalls'), L('## Non trouvé', '## Not found'),
    L('## Notes de l’équipe', '## Team notes'), ''].join('\n')),
    JSON.stringify([
      { repo_id: repoIds['groupe/api-core'], project: 'groupe/api-core', role: L('connexion', 'connection'), sha: 'c3d4e5f60718293a4b5c6d7e8f90123456789012', paths: ['src/db.js'], unverified: [] },
      { repo_id: repoIds['groupe/batch-jobs'], project: 'groupe/batch-jobs', role: 'migrations', sha: 'd4e5f60718293a4b5c6d7e8f9012345678901234', paths: ['db/migrations'], unverified: [] },
    ]), null, null, '[]', 'active', at(12), at(12));

  /* Une seconde carte des workflows, pour « Accès base de données » : deux agents cartographiés,
     c'est ce qui donne au mini-jeu du Live des leurres venus d'un autre sujet. */
  {
    const wf = require('../src/agent/workflows');
    const { workflowsBddDemo } = require('../src/demo/agents');
    const c = wf.assembler(workflowsBddDemo('groupe/api-core', 'groupe/batch-jobs'));
    for (const w of c.workflows) for (const e of w.etapes) for (const pr of e.preuves) pr.ok = true;
    for (const k of c.composants) k.preuve.ok = true;
    db.prepare('UPDATE agent_knowledge SET workflows_json = ? WHERE agent_id = ? AND version = 1')
      .run(JSON.stringify({ workflows: c.workflows, composants: c.composants, stats: wf.stats(c.workflows) }), bdd);
  }

  /* Une page de notes écrite par le documentaliste, et le run planifié D'HIER qui l'a
     produite : c'est ce que le brief du matin annonce, et l'état qu'aucun clic ne fabrique. */
  const pageCarte = db.prepare(`INSERT INTO note_page (title, content, pinned, by_agent, created_at, updated_at)
    VALUES (?,?,0,1,?,?)`).run(L('Documentaliste — sortie d’agent', 'Librarian — agent output'),
    [L('> Écrit par l’agent « Documentaliste ».', '> Written by agent “Librarian”.'), '', L('# Carte des services', '# Service map'), '',
      '## groupe/api-core', L('- **Rôle** : l’API métier.', '- **Role**: the business API.'), L('- **Expose** : HTTP + événements.', '- **Exposes**: HTTP + events.'),
      '', '## groupe/webapp-front', L('- **Rôle** : l’interface web.', '- **Role**: the web interface.'), '',
      L('## Qui appelle qui', '## Who calls whom'), '- groupe/webapp-front → groupe/api-core (HTTP)', '',
      /* Le diagramme que le prompt du documentaliste demande : c'est aussi la source du jeu
         « Qui appelle qui ? » du Live, qui lit ses flèches. */
      '```mermaid', 'flowchart LR',
      '  webapp[groupe/webapp-front] -->|REST| api[groupe/api-core]',
      '  api -->|REST| tarif[groupe/tarification]',
      L('  api -->|événement| notif[groupe/notif-service]', '  api -->|event| notif[groupe/notif-service]'),
      '  orders[groupe/orders-service] -->|REST| tarif',
      '  batch[groupe/batch-jobs] -->|job| orders',
      '  api --> pg[(PostgreSQL)]', '```'].join('\n'),
    at(1), at(1)).lastInsertRowid;
  db.prepare('UPDATE agent SET output_ref = ?, schedule = ? WHERE id = ?').run(String(pageCarte), 'weekly mon 07:00', doc.id);

  /* CE QUI EST PARTAGÉ, ET CE QUI NE L'EST PAS. Une page de notes ne part dans le dépôt
     d'équipe que si on l'a cochée, et la démo doit montrer LES DEUX : la carte des services
     produite par l'agent et le bilan de migration intéressent tout le monde ; « Points à
     aborder au daily » et « Bug du tunnel de paiement » sont des brouillons de poste. C'est
     aussi ce qui donne au bouton « Historique » une page sur laquelle s'afficher. */
  db.prepare(`UPDATE note_page SET shared = 1
    WHERE title IN (?, ?)`).run(L('Documentaliste — sortie d’agent', 'Librarian — agent output'), L('Notes migration TypeORM', 'TypeORM migration notes'));

  /* CE QUI EST PARTAGÉ, ET CE QUI NE L'EST PAS — pour les sessions aussi. Une session est un
     processus : elle ne part que si on l'a cochée. La démo en montre DEUX partagées (une de
     codage, une exploration) pour que « par Claire » et le pictogramme se voient, et laisse
     les autres privées — c'est le cas ordinaire. */
  db.prepare("UPDATE task SET shared = 1 WHERE id IN (SELECT id FROM task ORDER BY id LIMIT 1)").run();
  db.prepare("UPDATE task SET shared = 1 WHERE kind = 'explore' AND id IN (SELECT id FROM task WHERE kind = 'explore' ORDER BY id LIMIT 1)").run();
  /* Et UNE todo d'équipe parmi les personnelles : « relire le lot avant vendredi » est le cas
     où la case a un sens, et la démo doit montrer les deux états côte à côte. */
  db.prepare(`UPDATE todo SET shared = 1 WHERE auto_kind IS NULL
    AND id IN (SELECT id FROM todo WHERE auto_kind IS NULL ORDER BY id LIMIT 1)`).run();

  const runAgent = db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, base_branch, status, md_path,
      agent_id, agent_name, triggered_by, created_at, updated_at, finished_at)
    VALUES (?, 'explore', ?, '', '', 'done', ?, ?, ?, ?, ?, ?, ?)`);
  const cibleAgent = db.prepare("INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at) VALUES (?,?,'','','done',?)");
  const poserRun = (agent, prompt, md, quand, declencheur) => {
    const f = path.join(TASKS_DIR, `demo-agent-${agent.id}-${quand}.md`);
    fs.writeFileSync(f, md, 'utf8');
    const id = runAgent.run(repoIds['groupe/api-core'], prompt, f, agent.id, agent.name, declencheur, at(quand), at(quand), at(quand)).lastInsertRowid;
    for (const projet of ['groupe/api-core', 'groupe/webapp-front']) cibleAgent.run(id, repoIds[projet], at(quand));
    return id;
  };
  /* La cartographie qui a créé « Notifications » : quatre dépôts fouillés, deux gardés — la carte de l'agent montre les
     deux écartés, et de quoi les remettre. */
  const carto = db.prepare("SELECT * FROM agent WHERE builtin_key = 'cartographer'").get();
  const runCarto = poserRun(carto, L('les notifications : émission, routage, types, configuration, tests', 'notifications: emission, routing, types, configuration, tests'),
    L('Carte des notifications : deux dépôts concernés sur quatre.', 'Notifications map: two repositories involved out of four.'), 20, 'manual');
  for (const projet of ['groupe/batch-jobs', 'groupe/orders-service']) if (repoIds[projet]) cibleAgent.run(runCarto, repoIds[projet], at(20));
  db.prepare('UPDATE agent_knowledge SET task_id = ? WHERE agent_id = ? AND version = 1').run(runCarto, notif);
  poserRun(doc, L('Mets à jour la carte des services.', 'Update the service map.'), L('Carte des services mise à jour : trois dépôts, deux flux.', 'Service map updated: three repositories, two flows.'), 1, 'schedule');
  poserRun(enq, 'TypeError: cannot read property « items » of undefined\n  at CartSession.restore (src/cart/session.js:118)',
    [L('# Où est ce code', '# Where this code lives'), '', L('## Dépôt et fichier', '## Repository and file'), '**groupe/api-core** — `src/cart/session.js:118`', '',
      L('## Hypothèse de cause', '## Likely cause'), L('Le TTL du cookie est plus court que celui de la session.', 'The cookie’s TTL is shorter than the session’s.'), '',
      '<<<REPO', 'groupe/api-core | src/cart/session.js | 118', 'REPO>>>'].join('\n'), 2, 'manual');
  poserRun({ id: notif, name: 'Notifications' }, L('Comment ajouter un nouveau type de notification ?', 'How do I add a new notification type?'),
    L('Il faut déclarer le type dans `src/notify.js` puis ajouter son gabarit.', 'Declare the type in `src/notify.js`, then add its template.'), 3, 'manual');
}

/* ---------- B14/B15 : ce que Git a laissé en plan, et ce qu'il a fait ----------
   Trois choses n'existaient pas en démo et sont devenues visibles dans l'outil : le merge
   résolu à moitié qui attend dans un dossier de travail (brief), les opérations git en échec
   (brief, et « Opérations Git » dans Statistiques), et les jobs Jenkins RATTACHÉS à un dépôt —
   ceux-là alimentent le bouton Jenkins d'une merge request et l'entrée de la palette. */
{
  const merge = db.prepare(`INSERT INTO git_merge (repo_id, source_branch, target_branch, dir, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?)`);
  // Hier soir, à moitié résolu : c'est exactement ce que le brief doit rappeler le matin.
  merge.run(repoIds['groupe/api-core'], 'main', 'feat/PROJ-833-order-index',
    path.join(DEMO_DIR, 'merges', 'api-core-order-index'), 'conflict', at(0.8), at(0.8));
  // …et un merge terminé : il ne doit PAS apparaître, c'est la moitié du sens de la section.
  merge.run(repoIds['groupe/webapp-front'], 'main', 'feat/PROJ-701-dark',
    path.join(DEMO_DIR, 'merges', 'webapp-dark'), 'pushed', at(3), at(3));

  const op = db.prepare(`INSERT INTO git_op (batch_id, created_at, action, repo_id, project, ref_name, source_ref, status, error, fetched)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const lot = `demo-${Date.now().toString(36)}`;
  for (const [i, ref] of ['feat/PROJ-500-retry', 'feat/PROJ-540-a11y', 'feat/PROJ-560-ratelimit'].entries()) {
    op.run(lot, at(0.5 + i * 0.01), 'delete_branch', repoIds['groupe/api-core'], 'groupe/api-core', ref, null, 'done', null, 1);
  }
  // Une branche protégée refuse d'être supprimée : l'échec entre au brief et dans le taux.
  op.run(lot, at(0.5), 'delete_branch', repoIds['groupe/api-core'], 'groupe/api-core', 'release/1.4', null,
    'error', 'protected branch cannot be deleted', 1);
  op.run(`${lot}-tag`, at(2), 'create_tag', repoIds['groupe/webapp-front'], 'groupe/webapp-front', 'v2.0.1', 'main', 'done', null, 1);

}

// ---------- le lien règle → constat : ce que chaque règle a reçu de reviews, et un constat qu'elle a motivé ----------
{
  const { declencheurs } = require('../src/data/groupes');
  const { matchingPaths } = require('../src/core/glob');
  const regles = db.prepare('SELECT * FROM review_rule').all();
  for (const v of db.prepare(`SELECT v.id, v.mr_id, v.version, mr.repo_id, mr.source_branch, mr.changed_paths FROM review_version v JOIN mr ON mr.id = v.mr_id`).all()) {
    const chemins = String(v.changed_paths || '').split('\n').filter(Boolean);
    const recues = regles.filter((r) => declencheurs(r, { repoId: v.repo_id, branche: v.source_branch, chemins }));
    if (!recues.length) continue;
    db.prepare('UPDATE review_version SET rules_json = ? WHERE id = ?').run(JSON.stringify(recues.map((r) => r.uid)), v.id);
    for (const r of recues) {
      const f = db.prepare('SELECT fingerprint, file FROM finding WHERE mr_id = ? AND version = ? ORDER BY id').all(v.mr_id, v.version)
        .find((x) => !r.path_match || matchingPaths(r.path_match, [x.file || '']).length);
      if (f) db.prepare('UPDATE finding SET rule_uid = ? WHERE mr_id = ? AND fingerprint = ? AND rule_uid IS NULL').run(r.uid, v.mr_id, f.fingerprint);
    }
  }
}

const counts = {
  repos: db.prepare('SELECT COUNT(*) c FROM repo').get().c,
  agents: db.prepare('SELECT COUNT(*) c FROM agent').get().c,
  mrs: db.prepare('SELECT COUNT(*) c FROM mr').get().c,
  reviews: db.prepare('SELECT COUNT(*) c FROM review').get().c,
  findings: db.prepare('SELECT COUNT(*) c FROM finding').get().c,
  usage: db.prepare('SELECT COUNT(*) c FROM usage').get().c,
  tasks: db.prepare('SELECT COUNT(*) c FROM task').get().c,
  convergences: db.prepare('SELECT COUNT(*) c FROM convergence_run').get().c,
  localTasks: db.prepare('SELECT COUNT(*) c FROM local_task').get().c,
  jiraWatch: db.prepare('SELECT COUNT(*) c FROM jira_watch').get().c,
  verifications: db.prepare('SELECT COUNT(*) c FROM verification').get().c,
  questions: db.prepare('SELECT COUNT(*) c FROM question').get().c,
  notePages: db.prepare('SELECT COUNT(*) c FROM note_page').get().c,
  todos: db.prepare('SELECT COUNT(*) c FROM todo').get().c,
  gitOps: db.prepare('SELECT COUNT(*) c FROM git_op').get().c,
  commentDrafts: db.prepare('SELECT COUNT(*) c FROM mr_comment_draft').get().c,
};
/* ---------- Notes → Période : le retour de congé ----------
   Dix jours d'absence, terminés hier. La forge n'existe pas en démo : la période est semée
   telle que le job l'aurait construite — six merge requests mergées (deux reviewées avant le
   merge, quatre jamais), deux arrivées, une fermée sans merge, trois pushs directs dont un
   revert et un bot (masqué d'office), deux tags —, et `last_seen` à dix jours pour que le brief
   affiche la bannière « tu n'as pas ouvert Mergerie depuis 10 jours » à l'ouverture. */
{
  const depuis = at(11); const jusqua = at(1);
  const pid = db.prepare('INSERT INTO periode (depuis, jusqua, built_at, partiel) VALUES (?, ?, ?, 0)').run(depuis, jusqua, at(0.5)).lastInsertRowid;
  const insItem = db.prepare(`INSERT INTO periode_item (periode_id, repo_id, kind, ref, author, title, at, extra, mr_id, seen_at)
    VALUES (?,?,?,?,?,?,?,?,?,NULL)`);
  const item = (repo, kind, ref, author, title, when, extra = {}, mrId = null) => insItem.run(pid, repoIds[repo], kind, String(ref), author, title, when, JSON.stringify(extra), mrId);
  const sha20 = () => require('crypto').randomBytes(20).toString('hex');
  // Les mergées : des MR déjà en base (reviewées avant le merge), et quatre jamais vues, écrites ici.
  const dejaLa = db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.author, mr.source_branch, mr.target_branch, mr.web_url, repo.project
    FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.status IN ('reviewed', 'done') ORDER BY mr.iid LIMIT 2`).all();
  dejaLa.forEach((m, i) => {
    db.prepare('UPDATE mr SET closed_seen = 1, merged_at = COALESCE(merged_at, ?), head_sha = COALESCE(head_sha, current_sha), base_sha = COALESCE(base_sha, ?), merge_commit_sha = COALESCE(merge_commit_sha, ?) WHERE id = ?').run(at(3 + i), sha20(), sha20(), m.id);
    item(m.project, 'mr_merged', m.iid, m.author, m.title, at(3 + i), { source_branch: m.source_branch, target_branch: m.target_branch, web_url: m.web_url, bot: false }, m.id);
  });
  const nouvelles = [
    { project: 'groupe/api-core', title: L('Quotas par organisation', 'Quotas per organisation'), branch: 'feat/PROJ-860-quotas', author: 'sofia', j: 8, changed: ['src/middleware/quota.js', 'src/dao/orgs.js'], summary: L('ajoute des quotas par organisation', 'adds quotas per organisation') },
    { project: 'groupe/api-core', title: L('Journal d’audit des exports', 'Audit log of exports'), branch: 'feat/PROJ-871-audit', author: 'karim', j: 6, changed: ['src/audit.js'], summary: L('journalise chaque export', 'logs every export') },
    { project: 'groupe/webapp-front', title: L('Tableau des commandes : tri serveur', 'Orders table: server-side sorting'), branch: 'feat/PROJ-866-orders-sort', author: 'lina', j: 5, changed: ['src/pages/Orders.jsx'], summary: L('trie les commandes côté serveur', 'sorts the orders on the server side') },
    { project: 'groupe/batch-jobs', title: L('Purge des exports de plus de 90 jours', 'Purge of exports older than 90 days'), branch: 'feat/PROJ-852-purge', author: 'noah', j: 2, changed: ['jobs/purgeExports.js'], summary: L('purge les vieux exports', 'purges the old exports') },
  ];
  for (const n of nouvelles) {
    const mr = insertMr({ ...n, status: 'to_review' }, { date: at(n.j + 4), author: n.author });
    db.prepare('UPDATE mr SET closed_seen = 1, merged_at = ?, head_sha = current_sha, base_sha = ?, merge_commit_sha = ? WHERE id = ?').run(at(n.j), sha20(), sha20(), mr.id);
    item(n.project, 'mr_merged', mr.iid, n.author, n.title, at(n.j), { source_branch: n.branch, target_branch: 'main', web_url: `https://gitlab.demo/${n.project}/-/merge_requests/${mr.iid}`, bot: false }, mr.id);
  }
  // Deux arrivées (encore ouvertes, déjà dans la file « à traiter ») et une fermée sans merge.
  for (const m of mrsAtraiter.slice(0, 2)) item(m.project, 'mr_new', m.iid, m.author || 'lina', m.title, at(1.5), { source_branch: m.source_branch, target_branch: 'main', bot: false }, m.id);
  item('groupe/webapp-front', 'mr_closed', 299, 'karim', L('Essai de bundler, abandonné', 'Bundler trial, abandoned'), at(4), { source_branch: 'spike/bundler', target_branch: 'main', bot: false });
  // Trois pushs directs : un hotfix de deux commits, un revert, un bot.
  const push = (repo, author, when, commits, extra) => item(repo, 'push', commits[commits.length - 1].sha, author, commits.map((c) => c.title).join(' · '), when,
    { branche: 'main', base_sha: sha20(), head_sha: commits[commits.length - 1].sha, author_email: `${author}@demo`, commits, revert: false, merge_manuel: false, bot: false, non_verifie: false, ...extra });
  push('groupe/api-core', 'karim', at(7), [{ sha: sha20(), title: 'hotfix: timeout on /health', date: at(7.01), author: 'karim' }, { sha: sha20(), title: 'bump version 2.3.1', date: at(7), author: 'karim' }], { stat: { files: 2, additions: 84, deletions: 12 } });
  push('groupe/api-core', 'lina', at(4), [{ sha: sha20(), title: L('Revert "feat: cache Redis sur le catalogue"', 'Revert "feat: Redis cache on the catalogue"'), date: at(4), author: 'lina' }], { revert: true, stat: { files: 2, additions: 3, deletions: 61 } });
  push('groupe/webapp-front', 'renovate[bot]', at(9), [{ sha: sha20(), title: 'chore(deps): update dependency react to v19.1.2', date: at(9), author: 'renovate[bot]' }], { bot: true, stat: { files: 2, additions: 4, deletions: 4 } });
  // Deux tags, une branche supprimée.
  item('groupe/api-core', 'tag', 'v2.3.1', 'karim', 'Hotfix /health', at(7), { sha: sha20() });
  item('groupe/api-core', 'tag', 'v2.4.0', 'sofia', L('Quotas et audit', 'Quotas and audit'), at(2), { sha: sha20() });
  item('groupe/api-core', 'branch_gone', 'feat/PROJ-860-quotas', 'sofia', L('Quotas par organisation', 'Quotas per organisation'), at(8), { iid: 0 });
  // Un pipeline rouge sur main à la date du retour, deux tickets Jira qui ont bougé, et ce que
  // Mergerie a fait seul pendant ce temps (une passe d'agent planifié, une vérification rouge).
  item('groupe/api-core', 'pipeline', 'main', '', '#4812', at(1.2), { state: 'failed', url: 'https://gitlab.demo/groupe/api-core/-/pipelines/4812', sha: sha20(), branche: 'main' });
  const jiraItem = (key, title, author, when, extra) => insItem.run(pid, null, 'jira', key, author, title, when, JSON.stringify(extra), null);
  jiraItem('PROJ-860', L('Quotas par organisation', 'Quotas per organisation'), 'sofia', at(7.5), { objet: 'status', status: 'Done', category: 'done', url: 'https://jira.demo/browse/PROJ-860', type: 'Story', project: 'PROJ', done: true, status_changed: true });
  jiraItem('PROJ-902', L('Relance automatique des exports en échec', 'Automatic retry of failed exports'), 'Amady', at(2.2), { objet: 'assigned', status: 'À faire', category: 'new', url: 'https://jira.demo/browse/PROJ-902', type: 'Story', project: 'PROJ', done: false });
  const agentDemo = db.prepare('SELECT id, name FROM agent ORDER BY id LIMIT 1').get();
  const runDemo = agentDemo ? db.prepare('SELECT id, kind FROM task WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(agentDemo.id) : null;
  if (agentDemo && runDemo) insItem.run(pid, null, 'mergerie', `agent:${agentDemo.id}`, '', agentDemo.name, at(1), JSON.stringify({ objet: 'agent', agent_id: agentDemo.id, runs: 3, erreurs: 0, task_id: runDemo.id, task_kind: runDemo.kind || 'explore' }), null);
  const verifDemo = db.prepare("SELECT id, verifier_name, lot_name, verdict FROM verification WHERE verdict = 'verified_fail' ORDER BY id LIMIT 1").get();
  if (verifDemo) insItem.run(pid, null, 'mergerie', `verif:${verifDemo.id}`, '', `${verifDemo.verifier_name}${verifDemo.lot_name ? ` · ${verifDemo.lot_name}` : ''}`, at(1.4), JSON.stringify({ objet: 'verification', verification_id: verifDemo.id, verdict: verifDemo.verdict, status: 'done', rouge: true }), null);
  // L'absence : dix jours sans geste, le seuil est à trois.
  const poser = db.prepare("INSERT OR REPLACE INTO local_state (kind, ref, key, value, updated_at) VALUES ('absence', 'poste', ?, ?, ?)");
  poser.run('last_seen', at(0.01), at(0.01));
  poser.run('depart', at(10.5), at(0.01));  // l'absence FIGÉE : dix jours, terminée à l'instant
  poser.run('retour', at(0.01), at(0.01));
  counts.periode_items = db.prepare('SELECT COUNT(*) c FROM periode_item').get().c;
}

/* ---------- des branches mortes à nettoyer (décor Git) ----------
   Une merge request vue fermée porte encore sa branche source : c'est ce que « Supprimer les
   N branches de merge requests mergées » ramasse. Sans elles, le bouton n'existerait pas dans
   la démo — et c'est exactement le geste de fin de sprint qu'on vient y voir. */
{
  const fermer = db.prepare('UPDATE mr SET closed_seen = 1, merged_at = COALESCE(merged_at, ?) WHERE id = ?');
  // Jamais la MR d'une session « critères d'abord » : son en-tête de décision montre le verdict des critères.
  const fermees = db.prepare(`SELECT id FROM mr WHERE status = 'done' AND NOT EXISTS (SELECT 1 FROM task_target tt JOIN task t ON t.id = tt.task_id
    WHERE t.criteria_first = 1 AND tt.repo_id = mr.repo_id AND tt.mr_iid = mr.iid) ORDER BY id LIMIT 4`).all();
  fermees.slice(0, 3).forEach((m, i) => fermer.run(at(6 + i), m.id));
  // Et une fermée SANS merge : sa pastille dit « fermée », pas « mergée », et sa branche n'est pas dans le lot.
  if (fermees[3]) db.prepare('UPDATE mr SET closed_seen = 1, closed_at = ? WHERE id = ?').run(at(5), fermees[3].id);
}

/* ---------- ce que CHAQUE session a coûté ----------
   Les lignes ci-dessus comptent par FAMILLE ; celles-ci se rattachent à une session précise.
   C'est ce qui fait exister « les cinq sessions les plus coûteuses » dans Stats, et la ligne
   « 2 min · ~12 400 tokens » sous chaque carte de Dev IA. */
{
  const usageSession = db.prepare(`INSERT INTO usage (kind, prompt_chars, output_chars, tokens_est, created_at, owner_kind, owner_id)
    VALUES (?,?,?,?,?,?,?)`);
  // La table `job` n'a pas de `created_at` : `started_at` fait foi.
  const jobSession = db.prepare(`INSERT INTO job (kind, status, started_at, finished_at, target_kind, target_id)
    VALUES (?,?,?,?,?,?)`);
  const seances = [
    ...db.prepare("SELECT id, kind FROM task WHERE status != 'new'").all().map((r) => ({ ...r, owner: 'task' })),
    ...db.prepare("SELECT id FROM question WHERE status != 'new'").all().map((r) => ({ ...r, owner: 'ask', kind: 'ask' })),
    ...db.prepare("SELECT id FROM local_task WHERE status != 'new'").all().map((r) => ({ ...r, owner: 'local', kind: 'task' })),
  ];
  seances.forEach((se, i) => {
    const tok = 4200 + ((se.id * 1300 + i * 700) % 21000);
    usageSession.run(se.kind === 'explore' ? 'explore' : se.kind, tok * 3, tok, tok, iso(i % 12), se.owner, se.id);
    const debut = new Date(Date.now() - (i + 1) * 3600 * 1000);
    const fin = new Date(debut.getTime() + (45 + (se.id * 23) % 400) * 1000);
    const job = jobSession.run(se.kind === 'explore' ? 'explain' : 'task', 'done',
      debut.toISOString(), fin.toISOString(), se.owner, se.id).lastInsertRowid;
    /* Le journal ouvre chaque dépôt comme le vrai : le Live en tire la durée habituelle d'UN dépôt, qui date
       le tour des dépôts en attente d'une session à plusieurs dépôts lancée en démo. */
    if (se.owner === 'task') {
      const cibles = db.prepare('SELECT r.project, tt.branch FROM task_target tt JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id').all(se.id);
      const pas = (fin - debut) / Math.max(1, cibles.length);
      cibles.forEach((c, k) => db.prepare('INSERT INTO job_log (job_id, mr_id, ts, text) VALUES (?, NULL, ?, ?)')
        .run(job, new Date(debut.getTime() + k * pas).toISOString(), `──────── ${c.project} · ${c.branch} ────────`));
    }
  });
}


/* ---------- un vérificateur « à approuver », venu du dépôt partagé ----------
   Ce qui exécute du code et arrive par la synchro n'est pas lancé tant qu'on ne l'a pas vu ici.
   Sans un exemple, l'écran des vérificateurs ne montre jamais ce bloc — on ne saurait pas qu'il
   existe avant d'en avoir besoin. Tout le reste est repris comme approuvé (c'est ce que fait la
   montée de version), PUIS un collègue ajoute une commande : elle attend. */
{
  // eslint-disable-next-line global-require
  const approbation = require('../src/data/approbation');
  // eslint-disable-next-line global-require
  const { configBrute } = require('../src/data/config');
  const e2eId = db.prepare(`INSERT INTO verifier
    (name, kind, command, timeout_s, run_base, comment_on_forge, parse_tap, created_at)
    VALUES (?, 'commands', '', ?,?,?,1,?)`).run(L('e2e navigateur (démo)', 'browser e2e (demo)'), 900, 0, 0, at(9)).lastInsertRowid;
  db.prepare("INSERT INTO verifier_repo (verifier_id, repo_id, mode, workdir, checkout_allowed) VALUES (?,?,'worktree',NULL,0)")
    .run(e2eId, repoIds['groupe/webapp-front']);
  ['npm ci', 'npm run test:e2e'].forEach((c, i) => {
    db.prepare('INSERT INTO verifier_command (verifier_id, position, command) VALUES (?,?,?)').run(e2eId, i, c);
  });
  approbation.reprendreLExistant(configBrute);
  // …et la synchro apporte une commande de plus, jamais vue sur ce poste.
  db.prepare('UPDATE verifier_command SET position = 2 WHERE verifier_id = ? AND command = ?').run(e2eId, 'npm run test:e2e');
  db.prepare('INSERT INTO verifier_command (verifier_id, position, command) VALUES (?,?,?)')
    .run(e2eId, 1, 'npx playwright install --with-deps chromium');
}

/* ---------- Précision technique de tickets (onglet Jira → détail) ----------
   Trois états que l'écran doit savoir montrer : une spec POSTÉE (v2, commentaire mémorisé),
   une PROPOSÉE pas encore postée (avec une page Confluence lue et une refusée), et une À REVOIR
   (le ticket a changé depuis). Les clés existent dans le jeu Jira fictif (`src/demo/jira.js`) :
   la photo du ticket vient de là, c'est elle que la péremption compare. */
{
  const demoJira = require('../src/demo/jira');
  const specDir = (cle) => ensureDir(path.join(DATA_DIR, 'specs', cle));
  const ecrireSpec = (cle, version, md) => {
    const chemin = path.join(specDir(cle), `v${version}-demo.md`);
    fs.writeFileSync(chemin, `${md.trim()}\n`, 'utf8');
    return chemin;
  };
  const photo = (cle) => { const i = demoJira.issue(cle); return JSON.stringify({ summary: i.summary, description: i.descriptionMd || '', updated: i.updated || '' }); };
  const insSpec = db.prepare(`INSERT INTO ticket_spec (ticket_key, epic_key, repo_ids_json, branches_json, complement, confluence_json, detail, include_epic, ask_questions,
      ticket_snapshot, status, stale, nonce, comment_id, posted_version, created_at, updated_at)
    VALUES (@ticket_key, @epic_key, @repo_ids_json, @branches_json, @complement, @confluence_json, @detail, 1, 1, @ticket_snapshot, @status, @stale, 'd3m0aa', @comment_id, @posted_version, @created_at, @updated_at)`);
  const insVersion = db.prepare('INSERT INTO ticket_spec_version (spec_id, ticket_key, version, origin, md_path, instruction, created_at) VALUES (?,?,?,?,?,?,?)');

  const panierV1 = L(`## Dépôts concernés
- \`groupe/api-core\` : la session et le panier (\`src/cart/\`)
- \`groupe/webapp-front\` : l'écran panier et le rafraîchissement après connexion

## Existant sur lequel on s'appuie
- \`src/cart/store.js\` : le panier est écrit en session serveur, jamais rattaché au compte
- \`src/auth/login.js\` : la reconnexion régénère l'identifiant de session (rotation anti-fixation)
- \`web/src/pages/Cart.vue\` : relit le panier au montage, pas après le retour de connexion

## Ce qu'il faut faire
1. Persister le panier par compte (\`cart\` existe déjà en base, colonne \`user_id\` nullable) au moment du login
2. Fusionner panier de session et panier du compte à la reconnexion — les quantités s'additionnent, pas d'écrasement
3. Côté front, recharger le panier au retour de \`/login\` (événement \`auth:changed\` déjà émis)

## Points d'attention
- La rotation de session est voulue : ne pas la retirer, migrer le panier avant
- Deux onglets ouverts : le dernier login gagne, c'est acceptable

## Hors périmètre
- Le panier anonyme conservé 30 jours (ticket PROJ-1375)

## Questions ouvertes pour le PO
- Un article devenu indisponible entre-temps : retiré silencieusement, ou signalé ?`, `## Repositories involved
- \`groupe/api-core\`: the session and the cart (\`src/cart/\`)
- \`groupe/webapp-front\`: the cart screen and the refresh after login

## Existing code we build on
- \`src/cart/store.js\`: the cart is written to the server session, never attached to the account
- \`src/auth/login.js\`: logging back in regenerates the session identifier (anti-fixation rotation)
- \`web/src/pages/Cart.vue\`: reads the cart again on mount, not after coming back from login

## What has to be done
1. Persist the cart per account (\`cart\` already exists in the database, nullable \`user_id\` column) at login time
2. Merge the session cart and the account cart when logging back in — quantities add up, nothing is overwritten
3. On the front end, reload the cart when coming back from \`/login\` (\`auth:changed\` event already emitted)

## Points of attention
- The session rotation is intended: do not remove it, migrate the cart beforehand
- Two tabs open: the last login wins, that is acceptable

## Out of scope
- The anonymous cart kept for 30 days (ticket PROJ-1375)

## Open questions for the PO
- An item that became unavailable in the meantime: removed silently, or flagged?`);
  const panierV2 = panierV1.replace(L('- Deux onglets ouverts : le dernier login gagne, c\'est acceptable', '- Two tabs open: the last login wins, that is acceptable'), L('- Deux onglets ouverts : le dernier login gagne, c\'est acceptable\n- Journaliser la fusion (quantités avant/après) pour le support N2', '- Two tabs open: the last login wins, that is acceptable\n- Log the merge (quantities before/after) for level-2 support'));

  const paiementV1 = L(`## Dépôts concernés
- \`groupe/api-core\` : le tunnel de paiement (\`src/payment/\`)
- \`groupe/facturation\` : l'échéancier et les factures

## Existant sur lequel on s'appuie
- \`src/payment/psp.js\` : un seul appel au PSP par commande ; l'API du PSP sait créer un plan en N échéances
- \`src/payment/rules.js\` : les seuils par pays, à étendre d'un \`installments\`
- \`facturation/src/schedule.js\` : l'échéancier existe pour les abonnements — réutilisable tel quel

## Ce qu'il faut faire
1. Exposer \`installments: 3\` sur la commande quand le montant dépasse le seuil du pays
2. Créer le plan chez le PSP et enregistrer les trois échéances dans \`facturation\`
3. Afficher les trois dates et montants dans le récapitulatif (page Confluence « Règles 3× »)

## Points d'attention
- Pas de frais : l'arrondi va sur la dernière échéance, jamais sur la première
- Un échec de la 2e échéance : relance J+3 puis blocage du compte — déjà prévu pour les abonnements

## Hors périmètre
- Le paiement en 4× et 10× (une autre grille de seuils)

## Questions ouvertes pour le PO
- Le 3× est-il proposé aux clients professionnels ?
- Montant minimum : 100 € comme en page Confluence, ou 150 € comme dans le ticket ?`, `## Repositories involved
- \`groupe/api-core\`: the checkout flow (\`src/payment/\`)
- \`groupe/facturation\`: the payment schedule and the invoices

## Existing code we build on
- \`src/payment/psp.js\`: a single call to the PSP per order; the PSP's API can create a plan in N instalments
- \`src/payment/rules.js\`: the thresholds per country, to be extended with an \`installments\`
- \`facturation/src/schedule.js\`: the payment schedule exists for subscriptions — reusable as is

## What has to be done
1. Expose \`installments: 3\` on the order when the amount exceeds the country's threshold
2. Create the plan at the PSP and record the three instalments in \`facturation\`
3. Show the three dates and amounts in the summary (Confluence page “3× rules”)

## Points of attention
- No fees: the rounding goes on the last instalment, never on the first
- A failed 2nd instalment: reminder at D+3 then the account is blocked — already planned for subscriptions

## Out of scope
- Payment in 4× and 10× (another threshold grid)

## Open questions for the PO
- Is 3× offered to business customers?
- Minimum amount: €100 as on the Confluence page, or €150 as in the ticket?`);

  const logsV1 = L(`## Dépôts concernés
- \`groupe/api-core\`, \`groupe/batch-jobs\` : les deux producteurs de logs

## Existant sur lequel on s'appuie
- \`src/log/format.js\` : le format texte actuel, un seul point de sortie
- \`batch-jobs/lib/log.js\` : une copie du précédent, à faire converger

## Ce qu'il faut faire
1. Un formateur JSON commun (un paquet partagé ou le même fichier recopié, à trancher)
2. Basculer via une variable \`LOG_FORMAT\` pour pouvoir revenir en arrière

## Points d'attention
- Les dashboards Kibana lisent le format texte : les migrer avant la bascule

## Hors périmètre
- Les logs du front

## Questions ouvertes pour le PO
- —`, `## Repositories involved
- \`groupe/api-core\`, \`groupe/batch-jobs\`: the two log producers

## Existing code we build on
- \`src/log/format.js\`: the current text format, a single output point
- \`batch-jobs/lib/log.js\`: a copy of the former, to be converged

## What has to be done
1. A common JSON formatter (a shared package or the same file copied, to be decided)
2. Switch through a \`LOG_FORMAT\` variable so we can roll back

## Points of attention
- The Kibana dashboards read the text format: migrate them before the switch

## Out of scope
- The front-end logs

## Open questions for the PO
- —`);

  const specs = [
    { cle: 'PROJ-1421', epic: 'PROJ-1100', repos: ['groupe/api-core', 'groupe/webapp-front'], complement: L('Le panier est en session serveur, pas en cookie — c’est le point de départ.', 'The cart lives in the server session, not in a cookie — that is the starting point.'),
      pages: [{ url: 'https://confluence.demo/wiki/spaces/DEV/pages/1001/Panier-et-sessions', title: L('Panier et sessions', 'Cart and sessions'), chars: 2140, truncated: false, fetched_at: at(2), error: null }],
      status: 'posted', comment_id: '31001', posted_version: 2, versions: [['ai', panierV1, null, at(2.1)], ['followup', panierV2, L('Ajoute ce que le support doit voir dans les logs.', 'Add what support needs to see in the logs.'), at(2)]], created: at(2.2), updated: at(2) },
    // Le code décrit vit sur la release en cours de recette, pas sur la branche par défaut : la branche lue est choisie par dépôt.
    { cle: 'PROJ-1408', epic: 'PROJ-1100', repos: ['groupe/api-core', 'groupe/facturation'], branches: { 'groupe/facturation': 'release/2.4' }, complement: '',
      pages: [{ url: 'https://confluence.demo/wiki/spaces/PROD/pages/2048/Regles-3x', title: L('Règles 3×', '3× rules'), chars: 3900, truncated: false, fetched_at: at(0.3), error: null },
        { url: 'https://confluence.demo/wiki/spaces/FIN/pages/777/Grille-tarifaire', title: '', chars: 0, truncated: false, fetched_at: at(0.3), error: L('non lue : 403', 'not read: 403') }],
      status: 'proposed', comment_id: null, posted_version: null, versions: [['ai', paiementV1, null, at(0.3)]], created: at(0.3), updated: at(0.3) },
    { cle: 'PROJ-1390', epic: 'PROJ-1050', repos: ['groupe/api-core', 'groupe/batch-jobs'], complement: '',
      pages: [], status: 'posted', stale: 1, comment_id: '30077', posted_version: 1, versions: [['ai', logsV1, null, at(9)]], created: at(9), updated: at(9),
      photoPerimee: JSON.stringify({ summary: L('Migrer les logs vers le nouveau format JSON', 'Migrate the logs to the new JSON format'), description: L('Ancienne description, avant que le PO ne la réécrive.', 'Old description, before the PO rewrote it.'), updated: at(12) }) },
  ];
  for (const sp of specs) {
    const repos = sp.repos.map((p2) => repoIds[p2]).filter(Boolean);
    const id = insSpec.run({
      ticket_key: sp.cle, epic_key: sp.epic, repo_ids_json: JSON.stringify(repos),
      branches_json: JSON.stringify(Object.fromEntries(Object.entries(sp.branches || {}).map(([p2, b]) => [repoIds[p2], b]).filter(([id]) => id))), complement: sp.complement,
      confluence_json: JSON.stringify(sp.pages), detail: 'synthese', ticket_snapshot: sp.photoPerimee || photo(sp.cle),
      status: sp.status, stale: sp.stale ? 1 : 0, comment_id: sp.comment_id, posted_version: sp.posted_version, created_at: sp.created, updated_at: sp.updated,
    }).lastInsertRowid;
    sp.versions.forEach(([origin, md, instruction, quand], i) => insVersion.run(id, sp.cle, i + 1, origin, ecrireSpec(sp.cle, i + 1, md), instruction, quand));
  }
  counts.ticket_spec = specs.length;
}

/* CE QUE LES PLUGINS SÈMENT (`ctx.demo.seed`) : les plugins embarqués sont démarrés le temps de
   semer, sur la même base, puis arrêtés — et les plugins tiers désignés par `MERGERIE_DEMO_PLUGINS` sont installés pour la démo (voir plus bas). */
async function semerPlugins() {
  // eslint-disable-next-line global-require
  const plugins = require('../src/plugins');
  await plugins.demarrer({ log: () => {} });
  /* Les plugins embarqués sont désactivés sur une base neuve, et ils le restent, comme sur toute installation.
     Les plugins TIERS que la démo montre : les dossiers de `MERGERIE_DEMO_PLUGINS` (séparés par `:`), et eux seuls. Pas de
     liste par défaut, ni de découverte des dossiers voisins : ce script est livré dans le paquet npm, où les « voisins » sont
     les autres paquets de `node_modules` — tout paquet portant un manifeste de plugin y serait installé et activé.
     Installés dans le dossier de données de la démo puis activés ; sans la variable, la démo n'a pas d'onglet de plugin. */
  const tiers = (process.env.MERGERIE_DEMO_PLUGINS || '').split(':').filter((d) => d && fs.existsSync(path.join(d, 'plugin.json')));
  for (const dossier of tiers) {
    try { const f = plugins.installerDepuisDossier(dossier); await plugins.activer(f.nom); } catch (e) { console.log(L(`[demo] plugin ${dossier} ignoré : ${e.message}`, `[demo] plugin ${dossier} skipped: ${e.message}`)); }
  }
  const semes = await plugins.semerDemo();
  await plugins.arreter();
  for (const [nom, n] of Object.entries(semes)) counts[`plugin:${nom}`] = n;
}

/* LES CROISEMENTS : deux merge requests ouvertes de `groupe/tarification` qui modifient le MÊME
   fichier (`tarification.js`), pour que le badge « croise », son panneau, la ligne de la modale de
   session et la section du brief se voient sans forge. Puis la liste de fichiers de TOUTES les
   merge requests, relevée sur leur SHA courant depuis leurs chemins semés — ce que la découverte
   ferait avec une forge. */
{
  /* …et les TESTS TOUCHÉS : la première modifie quatorze fichiers de code sans un seul test
     (« 14 fichiers · 0 test », accentué), la seconde six fichiers de code et deux tests. */
  /* …et les MR EMPILÉES : !260 repart de la branche de !214 (le socle des remises, douze commits, douze
     fichiers) et y ajoute quatre commits et quatre fichiers — `contient !214` sur l'une, `contenue dans
     !260` sur l'autre, `12 commits communs · 4 commits propres`, `Diff propre : 4 fichiers`. */
  insertMr({
    project: 'groupe/tarification', title: L('Socle des remises : paliers et règles', 'Discount foundation: tiers and rules'), branch: 'feature/remise-socle', status: 'to_review',
    changed: ['tarification.js', 'src/remise/calcul.js', 'src/remise/regles.js', 'src/remise/index.js',
      'src/abonnement/annuel.js', 'src/abonnement/mensuel.js', 'src/abonnement/index.js', 'src/facture/lignes.js', 'src/facture/total.js',
      'src/api/tarifs.js', 'src/api/remises.js', 'src/cli/simuler.js'],
    summary: L('pose les paliers et les règles de remise', 'lays down the discount tiers and rules'),
  }, { iid: 214, date: at(4) });
  insertMr({
    project: 'groupe/tarification', title: L('Remise fidélité portée à 10 %', 'Loyalty discount raised to 10%'), branch: 'feature/remise-fidelite', status: 'to_review',
    changed: ['tarification.js', 'plafond.js', 'src/remise/calcul.js', 'src/remise/paliers.js', 'src/remise/regles.js', 'src/remise/index.js',
      'src/abonnement/annuel.js', 'src/abonnement/mensuel.js', 'src/abonnement/index.js', 'src/facture/lignes.js', 'src/facture/total.js',
      'src/api/tarifs.js', 'src/api/remises.js', 'src/cli/simuler.js', 'package.json', 'README.md'],
    summary: L('porte la remise fidélité à 10 % et ajoute un plafond', 'raises the loyalty discount to 10% and adds a cap'),
  }, { iid: 260, date: at(2) });
  insertMr({
    project: 'groupe/tarification', title: L('TVA : taux réduit sur les abonnements annuels', 'VAT: reduced rate on annual subscriptions'), branch: 'feature/tva-reduite', status: 'to_review',
    changed: ['tarification.js', 'tva.js', 'src/tva/taux.js', 'src/tva/regimes.js', 'src/facture/total.js', 'src/api/tarifs.js',
      'test/tva.test.js', 'test/tarification.test.js', 'docs/tva.md', 'package.json'],
    summary: L('applique le taux réduit de TVA aux abonnements annuels', 'applies the reduced VAT rate to annual subscriptions'),
  }, { iid: 261, date: at(0.5) });
  // eslint-disable-next-line global-require
  const croisements = require('../src/review/croisements');
  // eslint-disable-next-line global-require
  const dependances = require('../src/review/dependances');
  /* …et les DÉPENDANCES AJOUTÉES : le `package.json` de !260 fait entrer `left-pad` et `date-fns` et
     passe `axios` de ^0.27 à ^1.7 (« +2 dépendances · 1 majeur », accentué) ; celui de !261 ne change
     qu'un script (aucun badge). Le diff des seuls manifestes, comme le relevé le garderait. */
  const MANIFESTES = {
    260: `@@ -12,8 +12,10 @@
   "scripts": {
     "test": "node --test"
   },
   "dependencies": {
-    "axios": "^0.27.2",
+    "axios": "^1.7.0",
+    "date-fns": "^3.6.0",
     "express": "^4.18.2",
+    "left-pad": "^1.3.0",
     "pg": "^8.11.0"
   }`,
    261: `@@ -10,6 +10,6 @@
   "scripts": {
-    "test": "node --test",
+    "test": "node --test test/",
     "lint": "eslint ."
   },`,
  };
  let n = 0;
  for (const m of db.prepare("SELECT id, iid, current_sha, changed_paths FROM mr WHERE changed_paths IS NOT NULL AND changed_paths <> ''").all()) {
    const chemins = m.changed_paths.split('\n').filter(Boolean);
    croisements.poserFichiers(m.id, m.current_sha, chemins, { source: 'forge', now: at(0.01) });
    dependances.poserManifestes(m.id, m.current_sha, MANIFESTES[m.iid] ? [{ path: 'package.json', diff: MANIFESTES[m.iid] }] : [], { now: at(0.01) });
    n += 1;
  }
  counts.mr_files = n;
  // eslint-disable-next-line global-require
  const empilees = require('../src/review/empilees');
  /* Les listes de commits de !214 et !260 : les douze du socle, puis quatre de plus dans !260 — ce que la
     découverte relèverait du clone ou de la forge. Les autres MR n'en ont pas : aucun badge, jamais
     un faux « indépendante ». */
  const sha = (texte) => require('crypto').createHash('sha1').update(texte).digest('hex');
  const socle = Array.from({ length: 12 }, (x, i) => sha(`socle-${i}`));
  const propres = Array.from({ length: 4 }, (x, i) => sha(`fidelite-${i}`));
  for (const m of db.prepare('SELECT id, iid, current_sha FROM mr WHERE iid IN (214, 260)').all()) {
    empilees.poserCommits(m.id, { sha: m.current_sha, target: 'main', shas: m.iid === 214 ? socle : [...socle, ...propres], source: 'forge', now: at(0.01) });
  }
  counts.mr_commits = 2;
  /* …et LES RETOUCHES APRÈS MERGE, sur le même dépôt : trois merge requests mergées AU VERT il y a
     sept semaines, et ce que git dit ensuite — !302 a réécrit 23 lignes de !301 trois jours après son
     merge (« retouchée par !302 · 3 j · 23 lignes », qualifiée bug par un commit `fix:`) ; !304 est le
     revert de !303 un jour après (« annulée par !304 · 1 j ») ; !306 a réécrit 6 lignes de !305 mais
     Claire a dit « pas un correctif » (« évolution par !306 », gris, hors du chiffre). Posées comme le
     tour de découverte les écrirait — un fait de git, jamais un verdict —, avec les plages de lignes
     que `git blame -L` confirmerait sur un vrai clone. Assez vieilles pour entrer dans le dénominateur
     de Stats (fenêtre de 30 jours écoulée). */
  {
    const sha40 = (texte) => sha(texte);
    const mergee = (m, { iid, note, jours, changed, summary }) => {
      const mr = insertMr({ project: 'groupe/tarification', title: m, branch: `feature/${iid}`, status: 'done', changed, summary }, { iid, date: at(jours + 3), author: AUTHORS[iid % AUTHORS.length] });
      db.prepare('UPDATE mr SET closed_seen = 1, merged_at = ?, status_at = ?, head_sha = current_sha, base_sha = ?, squash_commit_sha = ? WHERE id = ?')
        .run(at(jours), at(jours), sha40(`base-${iid}`), sha40(`squash-${iid}`), mr.id);
      if (note != null) {
        const dir = ensureDir(path.join(REVIEWS_DIR, slugify('groupe/tarification'), String(iid)));
        const mdPath = path.join(dir, 'review-v1.md');
        fs.writeFileSync(mdPath, reviewMd(mr, note, (changed || []).slice(0, 2).map((file, i) => ({ file, line: 12 * (i + 1), severity: 'minor', title: [L('documenter le contrat', 'document the contract'), L('ajouter un test', 'add a test')][i] }))), 'utf8');
        db.prepare('INSERT INTO review (mr_id, md_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?)').run(mr.id, mdPath, note / 10, at(jours + 1), at(jours + 1));
        /* Contrôle des constats de ces passes, pour que Statistiques → Qualité ait de quoi comparer deux
           agents : les deux constats du rapport confirmés, et une passe sur trois un constat du brouillon
           réfuté (un fichier inventé, ou un mineur que le code dément). */
        const items = (changed || []).slice(0, 2).map((file, i) => ({ fingerprint: `${iid}-${i}`, file, line: 12 * (i + 1), severity: 'minor', title: [L('documenter le contrat', 'document the contract'), L('ajouter un test', 'add a test')][i], verdict: 'confirmed', source: 'ia', raison: '', repris: false }));
        if (iid % 3 === 0) items.push({ fingerprint: `${iid}-x`, file: 'src/remise/legacy.js', line: 4, severity: 'major', title: L('appel à un module supprimé', 'call to a deleted module'), verdict: 'refuted', source: 'mecanique', raison: L('fichier absent du commit relu', 'file absent from the reviewed commit'), repris: false });
        if (iid % 3 === 1) items.push({ fingerprint: `${iid}-y`, file: (changed || [])[0], line: 3, severity: 'minor', title: L('arrondi non géré', 'rounding not handled'), verdict: iid % 2 ? 'uncertain' : 'refuted', source: 'ia', raison: L('Math.round appliqué ligne 3', 'Math.round applied on line 3'), repris: false });
        /* …et UN MOTIF DÉMENTI QUI REVIENT (Qualité → « Constats démentis, par motif ») : la review redoute une
           valeur nulle que le schéma de la route écarte déjà — trois fois par le contrôle, une fois à la main. */
        const nulle = L('valeur nulle non gérée', 'null value not handled');
        if ([302, 305, 306].includes(iid)) items.push({ fingerprint: `${iid}-n`, file: (changed || [])[0], line: 21, severity: 'major', title: nulle, verdict: 'refuted', source: 'ia', raison: L('le schéma de la route rejette une valeur nulle avant l’appel', 'the route schema rejects a null value before the call'), repris: false });
        if (iid === 303) {
          db.prepare('INSERT INTO finding_rejection (uid, mr_id, fingerprint, file, title, reason, author, created_at) VALUES (?,?,?,?,?,?,?,?)')
            .run(require('../src/core/ulid').ulid(), mr.id, `${iid}-n`, (changed || [])[0], nulle, L('Le schéma de validation refuse déjà null sur ce champ : rien à gérer ici.', 'The validation schema already refuses null on this field: nothing to handle here.'), 'Claire Dubois', at(jours));
        }
        db.prepare('INSERT INTO review_version (mr_id, version, md_path, note_value, reviewed_sha, kind, created_at, findings_check, findings_check_detail) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(mr.id, 1, mdPath, note / 10, mr.sha, 'review', at(jours + 1), 'verified', JSON.stringify({ agent: iid % 2 ? 'copilot' : 'claude', items }));
      }
      return mr;
    };
    const a1 = mergee(L('Paliers de remise par volume annuel', 'Discount tiers by annual volume'), { iid: 301, note: 8.4, jours: 50, changed: ['src/remise/paliers.js', 'src/remise/calcul.js', 'src/api/remises.js'], summary: L('introduit les paliers de remise', 'introduces the discount tiers') });
    const b1 = mergee(L('Paliers : arrondi et borne haute du dernier palier', 'Tiers: rounding and upper bound of the last tier'), { iid: 302, note: 7.9, jours: 47, changed: ['src/remise/paliers.js', 'src/remise/calcul.js', 'src/api/remises.js'], summary: L('corrige l’arrondi des paliers', 'fixes the rounding of the tiers') });
    const a2 = mergee(L('Cache des tarifs par pays', 'Pricing cache per country'), { iid: 303, note: 7.6, jours: 49, changed: ['src/api/tarifs.js', 'src/cache/pays.js'], summary: L('met les tarifs en cache par pays', 'caches the pricing per country') });
    const b2 = mergee(L('Revert "Cache des tarifs par pays"', 'Revert "Pricing cache per country"'), { iid: 304, note: null, jours: 48, changed: ['src/api/tarifs.js', 'src/cache/pays.js'], summary: L('annule le cache des tarifs', 'reverts the pricing cache') });
    const a3 = mergee(L('TVA : arrondi au centime sur les lignes de facture', 'VAT: rounding to the cent on invoice lines'), { iid: 305, note: 8.9, jours: 55, changed: ['src/facture/lignes.js', 'src/tva/taux.js'], summary: L('arrondit la TVA au centime', 'rounds the VAT to the cent') });
    const b3 = mergee(L('Factures : regroupement des lignes par taux', 'Invoices: grouping of lines by rate'), { iid: 306, note: 8.1, jours: 51, changed: ['src/facture/lignes.js', 'src/facture/total.js'], summary: L('regroupe les lignes par taux de TVA', 'groups the lines by VAT rate') });
    const lien = db.prepare(`INSERT INTO mr_fix_link (origin_mr_id, fix_mr_id, fix_commit_sha, kind, lines, files, days, large, detail, bug, computed_at, head_sha_b, status, status_by, status_at)
      VALUES (?, ?, '', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`);
    lien.run(a1.id, b1.id, 'rewrites', 23, 3, 3, JSON.stringify({ ranges: { 'src/remise/paliers.js': [[41, 52], [88, 88]], 'src/remise/calcul.js': [[17, 24]], 'src/api/remises.js': [[9, 10]] }, signals: [{ kind: 'reference', where: 'description' }] }),
      JSON.stringify([{ kind: 'commit-fix' }]), at(46.9), sha40('squash-302'), 'auto', null, null);
    lien.run(a1.id, b1.id, 'reference', 23, 3, 3, JSON.stringify({ ranges: {}, signals: [{ kind: 'reference', where: 'description' }] }), '[]', at(46.9), sha40('squash-302'), 'auto', null, null);
    lien.run(a2.id, b2.id, 'revert', 41, 2, 1, JSON.stringify({ ranges: { 'src/api/tarifs.js': [[12, 38]], 'src/cache/pays.js': [[1, 14]] }, signals: [{ kind: 'revert', commit: sha40('squash-304'), reverts: sha40('squash-303') }] }),
      JSON.stringify([{ kind: 'revert', ref: sha40('squash-303') }]), at(47.9), sha40('squash-304'), 'auto', null, null);
    lien.run(a3.id, b3.id, 'rewrites', 6, 1, 4, JSON.stringify({ ranges: { 'src/facture/lignes.js': [[30, 35]] }, signals: [] }), '[]', at(50.9), sha40('squash-306'), 'dismissed', 'Claire', at(49));
    for (const m of [a1, b1, a2, b2, a3, b3]) db.prepare("INSERT OR REPLACE INTO mr_fix_scan (kind, ref, sha, scanned_at, note) VALUES ('mr', ?, ?, ?, 'demo')").run(String(m.id), sha40(`squash-${m.iid}`), at(0.5));
    /* Toute MR mergée de la démo passe pour relue : la carte Stats ne doit pas annoncer un retard
       d'analyse qu'aucune découverte ne viendra jamais résorber ici. */
    db.prepare(`INSERT OR REPLACE INTO mr_fix_scan (kind, ref, sha, scanned_at, note)
      SELECT 'mr', CAST(id AS TEXT), COALESCE(squash_commit_sha, merge_commit_sha, head_sha), ?, 'demo' FROM mr
      WHERE merged_at IS NOT NULL AND COALESCE(squash_commit_sha, merge_commit_sha, head_sha) IS NOT NULL`).run(at(0.5));
    counts.mr_fix_link = 4;
  }
  // eslint-disable-next-line global-require
  const registreDeps = require('../src/review/registre');
  /* …et LE CONTRÔLE AU REGISTRE, coché dans la démo et SANS RÉSEAU : le cache porte déjà ce que npm
     dirait de `left-pad` (inconnu — le nom n'existe pas sur ce registre de démo) et de `date-fns`
     (publié depuis 2014). « +2 dépendances · 1 inconnue » sur la carte de !260, le détail dans le panneau. */
  db.prepare("UPDATE config SET registry_enabled = '1' WHERE id = 1").run();
  // Le dépôt de tests de la chaîne de validation (Réglages → Vérificateurs) : celui du vérificateur e2e.
  db.prepare("UPDATE config SET test_repo = 'gitlab/groupe/webapp-front' WHERE id = 1").run();
  // La passe sécurité, cochée : une review lancée en démo montre sa section et son constat (aucun agent appelé).
  db.prepare("UPDATE config SET review_security = '1' WHERE id = 1").run();
  registreDeps.poser('npm', 'left-pad', { status: 'unknown', reason: '404', now: at(0.01) });
  registreDeps.poser('npm', 'date-fns', { status: 'known', first_published: '2014-11-18T13:52:20.000Z', latest_published: at(40), now: at(0.01) });
  counts.registry_lookup = 2;
  counts.reprise_claire = db.prepare("SELECT COUNT(*) c FROM task WHERE label = ?").get(L('Paliers de remise par pays', 'Discount tiers per country')).c;
  /* LA PAGE ÉQUIPE : une DÉCISION EN ATTENTE — une merge request ouverte de Claire, notée au-dessus du seuil par
     une review d'Ali (l'auteur du fichier de review, comme la synchro le saurait). Posée ici, une fois toutes
     les merge requests et reviews semées, pour que la ligne tienne à l'affichage. */
  const dec = db.prepare(`SELECT review.*, mr.id AS mr_row FROM review JOIN mr ON mr.id = review.mr_id
    WHERE review.note_value >= 0.8 AND COALESCE(mr.closed_seen, 0) = 0 AND mr.merged_at IS NULL AND mr.status IN ('to_review', 'reviewed') ORDER BY review.note_value DESC LIMIT 1`).get();
  if (dec) {
    db.prepare("UPDATE mr SET author = 'Claire' WHERE id = ?").run(dec.mr_row);
    const chemin = require('../src/data/store').cheminSur('review', dec);
    if (chemin) require('../src/data/localstate').etat.ecrire('author', chemin, 'name', 'Ali');
  }
  counts.team_decision = dec ? 1 : 0;
  /* LES PIPELINES (Dev IA → Pipelines) : trois pipelines et un lancement dans chaque état. En dernier : ils
     s'appuient sur les dépôts, les vérificateurs, une session et une merge request déjà semés. */
  const pl = require('../src/jobs/pipeline/demo').semer(db, at);
  counts.pipelines = pl.pipelines;
  counts.pipeline_runs = pl.lancements;
  semerChantiers();
  semerLive();
}

/* LES CHANTIERS (onglet Chantiers, `workspace.md`) : « Migration PostgreSQL 15 », avancé, avec des blocages et
   cinq décisions dont une remplacée ; « Version 3.4 », au début, qui attrape une session en attente de réponse
   et le tunnel de paiement — avec un constat écarté par une décision de review. Reliés à ce qui est déjà semé :
   rien n'est créé pour eux, c'est le principe. */
function semerChantiers() {
  const { ulid } = require('../src/core/ulid');
  const ins = db.prepare(`INSERT INTO workspace (uid, name, goal, status, owner, criteria_json, links_json, created_at, updated_at)
    VALUES (?, ?, ?, 'actif', ?, ?, '[]', ?, ?)`);
  const pg = ulid();
  ins.run(pg, L('Migration PostgreSQL 15', 'PostgreSQL 15 migration'), L('Toutes les bases en 15, l’ancien driver retiré.', 'Every database on 15, the old driver removed.'), 'Claire',
    JSON.stringify({ epics: ['PROJ-800'], tickets: [], branches: ['feat/PROJ-833', 'feat/PROJ-655', 'feat/PROJ-500'], repos: [], groups: [] }), at(20), at(1));
  // Le premier est partagé avec l'équipe ; le second, monté hier, pas encore.
  db.prepare('UPDATE workspace SET shared = 1 WHERE uid = ?').run(pg);
  /* Son agent de domaine : la fenêtre de session ouverte avec le chantier PROPOSE sa connaissance. La session du
     schéma des commandes l'a jointe — elle reste ordinaire (push, vérificateur), avec la carte en plus. */
  const agentBdd = db.prepare("SELECT uid FROM agent WHERE name = ? AND knowledge_prompt IS NOT NULL").get(L('Accès base de données', 'Database access'));
  if (agentBdd) {
    db.prepare('UPDATE workspace SET agent_uid = ? WHERE uid = ?').run(agentBdd.uid, pg);
    db.prepare(`UPDATE task SET knowledge_agent_uid = ? WHERE id = (SELECT id FROM task WHERE kind = 'code' AND agent_id IS NULL
      AND branch = 'ai/orders-schema' ORDER BY id LIMIT 1)`).run(agentBdd.uid);
  }
  const v34 = ulid();
  ins.run(v34, 'Version 3.4', L('Livrer la 3.4 : paiement revu, remises par paliers, alertes Slack.', 'Ship 3.4: reworked payment, tiered discounts, Slack alerts.'), 'amady',
    JSON.stringify({ epics: [], tickets: ['PROJ-845'], branches: ['feat/PROJ-720-checkout', 'feature/remise-paliers'], repos: [], groups: [] }), at(3), at(0.2));
  // Le plan « Paiement et panier », rattaché à la main par le champ « Chantier » de Jira → Plans.
  const planPanier = db.prepare("SELECT uid FROM jira_plan WHERE label = ?").get(L('Paiement et panier', 'Payment and cart'));
  if (planPanier) {
    db.prepare('UPDATE workspace SET links_json = ? WHERE uid = ?')
      .run(JSON.stringify([{ kind: 'plan', ref: planPanier.uid, mode: 'include', added_by: 'amady', added_at: at(1) }]), v34);
  }
  /* Ses pages Confluence (la démo ne lit pas Confluence : une page jointe y rend un texte de démonstration) et une
     question posée « sur la sélection » — la MR du tunnel, le ticket et la page de séquence — où l'IA attend une
     précision avant de répondre : on y voit la pioche, la question rattachée, et le formulaire de réponse. */
  const pageSeq = 'https://confluence.demo/wiki/spaces/PAY/pages/731001/Sequence+paiement';
  db.prepare('UPDATE workspace SET confluence_json = ? WHERE uid = ?').run(JSON.stringify([
    { url: pageSeq, title: L('Diagramme de séquence — paiement', 'Sequence diagram — payment'), added_by: 'amady', added_at: at(2) },
    { url: 'https://confluence.demo/wiki/spaces/PAY/pages/731044/Remises+par+paliers', title: L('Règles des remises par paliers', 'Rules of tiered discounts'), added_by: 'Claire', added_at: at(1.5) },
  ]), v34);
  /* Ses fichiers (onglet « Fichiers ») : une maquette et une note de cadrage, déposées à la main ; et ses dépôts
     locaux, que « Codage sur dépôt local » propose déjà choisis. Rien n'est partagé : le chantier ne l'est pas. */
  {
    const dossier = ensureDir(path.join(DATA_DIR, 'chantiers', v34));
    const insF = db.prepare(`INSERT INTO workspace_file (uid, workspace_uid, path, name, mime, size, shared, added_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`);
    const poser = (nom, ext, mime, buf, qui, quand) => {
      const fuid = ulid();
      const chemin = path.join(dossier, `${fuid}.${ext}`);
      fs.writeFileSync(chemin, buf);
      insF.run(fuid, v34, chemin, nom, mime, buf.length, qui, quand, quand);
    };
    poser(L('maquette-tunnel-paiement.png', 'payment-funnel-mockup.png'), 'png', 'image/png',
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'), 'Claire', at(2.5));
    poser(L('cadrage-remises.md', 'discounts-scoping.md'), 'md', 'text/markdown', Buffer.from(L(
      '# Cadrage — remises par paliers\n\n- Trois paliers : 5 %, 10 %, 15 %.\n- Le palier se calcule sur le total hors frais de port.\n- Jamais cumulable avec un code promotionnel.\n',
      '# Scoping — tiered discounts\n\n- Three tiers: 5%, 10%, 15%.\n- The tier is computed on the total before shipping.\n- Never combined with a promotional code.\n')), 'amady', at(1.2));
    const insL = db.prepare('INSERT INTO workspace_local_dir (workspace_uid, root_id, name, added_at) VALUES (?, 901, ?, ?)');
    insL.run(v34, 'boutique-api', at(2));
    insL.run(v34, 'boutique-web', at(2));
  }
  const mrTunnel = db.prepare("SELECT id FROM mr WHERE source_branch = 'feat/PROJ-720-checkout' LIMIT 1").get();
  {
    const prompt = L('Le diagramme de séquence du paiement est-il entièrement couvert par ce qui a été implémenté ?', 'Is the payment sequence diagram fully covered by what has been implemented?');
    const sel = { workspace_uid: v34, mrs: mrTunnel ? [mrTunnel.id] : [], tickets: ['PROJ-845'], pages: [pageSeq] };
    const qs = [
      { id: 'q1', question: L('L’étape « 3-D Secure » du diagramme est-elle à couvrir dans cette version ?', 'Is the “3-D Secure” step of the diagram to be covered in this version?'), context: L('Le diagramme la montre, mais aucune MR du chantier n’y touche et le ticket n’en parle pas.', 'The diagram shows it, but no MR of the workspace touches it and the ticket does not mention it.'), options: [{ value: 'oui', label: L('Oui, elle fait partie de la 3.4', 'Yes, it is part of 3.4') }, { value: 'non', label: L('Non, elle viendra plus tard', 'No, it will come later') }], answer: null },
      { id: 'q2', question: L('Le remboursement partiel (dernière flèche) est-il géré par le PSP ou par notre service ?', 'Is the partial refund (last arrow) handled by the PSP or by our service?'), context: L('Les deux lectures sont possibles d’après la page.', 'Both readings are possible from the page.'), options: null, answer: null },
    ];
    const qid = db.prepare(`INSERT INTO question (prompt, label, status, ask_questions, questions_json, chantier_selection_json, created_at, updated_at)
      VALUES (?, ?, 'needs_input', 1, ?, ?, ?, ?)`).run(prompt, L('Couverture du paiement', 'Payment coverage'), JSON.stringify(qs), JSON.stringify(sel), at(0.1), at(0.1)).lastInsertRowid;
    const dir = ensureDir(path.join(TASKS_DIR, 'ask', String(qid)));
    fs.writeFileSync(path.join(dir, 'contexte-chantier.md'), L('ÉLÉMENTS DU CHANTIER « Version 3.4 » (contexte de démonstration, figé à la première passe).', 'ITEMS OF THE WORKSPACE “Version 3.4” (demonstration context, frozen at the first pass).'), 'utf8');
    const quid = db.prepare('SELECT uid FROM question WHERE id = ?').get(qid).uid;
    const liens = JSON.parse(db.prepare('SELECT links_json FROM workspace WHERE uid = ?').get(v34).links_json || '[]');
    liens.push({ kind: 'question', ref: quid, mode: 'include', added_by: 'amady', added_at: at(0.1) });
    db.prepare('UPDATE workspace SET links_json = ? WHERE uid = ?').run(JSON.stringify(liens), v34);
  }
  // La photo des tickets de l'epic, telle qu'un « Rafraîchir les tickets » l'aurait posée.
  const tk = db.prepare(`INSERT INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, assignee, epic_key, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, 'PROJ-800', ?)`);
  [['PROJ-833', L('Index sur orders(created_at) en 15', 'Index on orders(created_at) in 15'), 'En cours', 'indeterminate', 'Lina'],
    ['PROJ-655', L('Cache catalogue compatible 15', 'Catalogue cache compatible with 15'), 'Terminé', 'done', 'Karim'],
    ['PROJ-500', L('Reprise d’export sur la nouvelle base', 'Export recovery on the new database'), 'Terminé', 'done', 'Claire'],
    ['PROJ-879', L('Retirer l’ancien driver pg', 'Remove the old pg driver'), 'À faire', 'new', null],
    ['PROJ-880', L('Documenter la procédure de bascule', 'Document the switchover procedure'), 'À faire', 'new', null],
    ['PROJ-890', L('Migrer les rapports BI (équipe Data)', 'Migrate the BI reports (Data team)'), 'À faire', 'new', null]].forEach(([k, sum, st, cat, who]) => tk.run(pg, k, sum, st, cat, who, at(0.5)));
  // PROJ-890 est dans l'epic mais pas dans l'objectif : Karim l'a SORTI du chantier (« Remettre » le ramène).
  db.prepare('UPDATE workspace SET links_json = ? WHERE uid = ?')
    .run(JSON.stringify([{ kind: 'ticket', ref: 'PROJ-890', mode: 'exclude', added_by: 'Karim', added_at: at(4) }]), pg);
  const dec = db.prepare(`INSERT INTO workspace_decision (uid, workspace_uid, title, body, status, replaced_by, source, source_ref, author,
    pinned, confirmed_at, scope_fingerprint, scope_file, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const remplacante = ulid();
  dec.run(ulid(), pg, L('Le pool de connexions passe en direct', 'The connection pool goes direct'), L('Plus simple pour commencer.', 'Simpler to begin with.'), 'remplacee', remplacante, 'manuelle', null, 'Claire', 0, at(18), null, null, at(18), at(9));
  dec.run(remplacante, pg, L('Le pool de connexions passe par pgbouncer, jamais en direct', 'The connection pool goes through pgbouncer, never direct'), L('Le direct a saturé la base de recette le 9.', 'Going direct saturated the acceptance database on the 9th.'), 'active', null, 'manuelle', null, 'Claire', 1, at(9), null, null, at(9), at(9));
  dec.run(ulid(), pg, L('Les migrations sont réversibles', 'Migrations are reversible'), L('Chaque migration a son `down`, testé en CI.', 'Each migration has its `down`, tested in CI.'), 'active', null, 'manuelle', null, 'Karim', 0, at(2), null, null, at(16), at(2));
  dec.run(ulid(), pg, L('Pas de colonne JSONB nouvelle avant la bascule', 'No new JSONB column before the switchover'), L('On garde le schéma identique des deux côtés tant que la 12 tourne.', 'We keep the schema identical on both sides as long as 12 is running.'), 'active', null, 'question', 'demo#q1', 'Lina', 0, at(12), null, null, at(12), at(12));
  dec.run(ulid(), pg, L('Les index se créent CONCURRENTLY', 'Indexes are created CONCURRENTLY'), L('Jamais de verrou de table en production.', 'Never a table lock in production.'), 'active', null, 'manuelle', null, 'amady', 0, at(6), null, null, at(6), at(6));
  // Une proposition d'agent, en attente de relecture : elle ne part dans aucun prompt.
  dec.run(ulid(), pg, L('Garder le driver actuel pour le batch jusqu’à la fin', 'Keep the current driver for the batch until the end'), L('Le batch tourne la nuit, on le bascule en dernier.', 'The batch runs at night, we switch it last.'), 'proposee', null, 'session', 'demo', null, 0, null, null, null, at(0.3), at(0.3));
  dec.run(ulid(), v34, L('Le total se recalcule côté serveur, jamais depuis le panier', 'The total is recomputed on the server side, never from the cart'), L('Le front affiche, le serveur décide.', 'The front end displays, the server decides.'), 'active', null, 'manuelle', null, 'amady', 0, at(2), null, null, at(2), at(2));
  // « Pas d'accord — retenir pourquoi » sur un constat du tunnel de paiement : la devise est déjà validée par le PSP.
  const fpDevise = fp('src/checkout/total.js', L('valider la devise', 'validate the currency'));
  dec.run(ulid(), v34, L('Constat écarté : valider la devise', 'Finding dismissed: validate the currency'), L('Le PSP refuse toute devise hors EUR : valider ici doublonne.', 'The PSP refuses any currency other than EUR: validating here is redundant.'), 'active', null, 'review',
    'gitlab/groupe/webapp-front!' + ((db.prepare("SELECT iid FROM mr WHERE source_branch = 'feat/PROJ-720-checkout'").get() || {}).iid || 0) + '#' + fpDevise,
    'amady', 0, at(1), fpDevise, 'src/checkout/total.js', at(1), at(1));
  const checkout = db.prepare("SELECT id FROM mr WHERE source_branch = 'feat/PROJ-720-checkout' LIMIT 1").get();
  if (checkout) {
    db.prepare(`UPDATE review_version SET workspace_dismissed_json = ? WHERE mr_id = ? AND version = (SELECT MAX(version) FROM review_version WHERE mr_id = ?)`)
      .run(JSON.stringify([{ fingerprint: fpDevise, file: 'src/checkout/total.js', title: L('valider la devise', 'validate the currency'), decision: null, workspace: v34, workspace_name: 'Version 3.4' }]), checkout.id, checkout.id);
  }
  semerPlan();
  counts.chantiers = 2;
}

/* LE PLAN DU CHANTIER (onglet « Plan ») : un ordre déjà rendu, pour montrer ce qu'on en fait — un point TRAITÉ avec
   son résultat, deux points VALIDÉS qui peuvent se faire en parallèle (dont un ticket à créer), et la suite encore
   proposée, que le prochain suivi peut réécrire. Il rejoint le chantier par son epic, comme un plan réel. */
function semerPlan() {
  const { ulid } = require('../src/core/ulid');
  const plan = require('../src/session/plan');
  const jiraplan = require('../src/integrations/jiraplan');
  const tickets = [
    { key: 'PROJ-833', summary: L('Index sur orders(created_at) en 15', 'Index on orders(created_at) in 15'), status: L('En cours', 'In progress'), statusCategory: 'indeterminate' },
    { key: 'PROJ-879', summary: L('Retirer l’ancien driver pg', 'Remove the old pg driver'), status: L('À faire', 'To do'), statusCategory: 'new' },
    { key: 'PROJ-880', summary: L('Documenter la procédure de bascule', 'Document the switchover procedure'), status: L('À faire', 'To do'), statusCategory: 'new' },
    // Déjà terminés à la préparation : placés dans l'ordre à leur vraie position, traités d'office.
    { key: 'PROJ-655', summary: L('Cache catalogue compatible 15', 'Catalogue cache compatible with 15'), status: L('Terminé', 'Done'), statusCategory: 'done' },
    { key: 'PROJ-500', summary: L('Reprise d’export sur la nouvelle base', 'Export recovery on the new database'), status: L('Terminé', 'Done'), statusCategory: 'done' },
  ];
  const id = db.prepare(`INSERT INTO jira_plan (uid, label, epic_key, epic_keys_json, ticket_keys_json, complement, ask_questions, prompt, prompt_at, inputs_at,
      tickets_json, nonce, status, created_at, updated_at) VALUES (?, ?, 'PROJ-800', '["PROJ-800"]', ?, '', 0, ?, ?, ?, ?, 'd3m0pl', 'done', ?, ?)`)
    .run(ulid(), L('Bascule PostgreSQL 15', 'PostgreSQL 15 switchover'), JSON.stringify(tickets.map((x) => x.key)),
      L('Ordonne les tickets de la migration PostgreSQL 15 et propose ceux qui manquent.', 'Order the PostgreSQL 15 migration tickets and propose the missing ones.'),
      at(3), at(3), JSON.stringify(tickets), at(3), at(1)).lastInsertRowid;
  const p = plan.planById(id);
  const resultat = {
    ordre: [
      { key: 'PROJ-655', nouveau: false, apres: [], raison: L('Déjà livré : le cache devait accepter les deux versions avant tout le reste.', 'Already delivered: the cache had to accept both versions before anything else.') },
      { key: 'PROJ-500', nouveau: false, apres: [], raison: L('Déjà livré : la reprise d’export ne dépendait de rien.', 'Already delivered: the export recovery depended on nothing.') },
      { key: 'PROJ-833', nouveau: false, apres: ['PROJ-655'], raison: L('L’index conditionne les temps de réponse de tout le reste.', 'The index drives the response times of everything else.') },
      { key: 'PROJ-879', nouveau: false, apres: ['PROJ-833', 'PROJ-500'], raison: L('Le driver se retire une fois l’index en place.', 'The driver goes once the index is in place.') },
      { key: 'NOUVEAU-1', nouveau: true, apres: ['PROJ-833'], raison: L('Indépendant du driver : en parallèle.', 'Independent of the driver: in parallel.') },
      { key: 'PROJ-880', nouveau: false, apres: ['PROJ-879', 'NOUVEAU-1'], raison: L('La procédure décrit ce que la répétition a montré.', 'The procedure describes what the rehearsal showed.') },
      { key: 'NOUVEAU-2', nouveau: true, apres: ['PROJ-880'], raison: L('Dernier geste, une fois la bascule documentée.', 'Last step, once the switchover is documented.') },
    ],
    complements: { 'PROJ-879': L('Préciser le critère d’acceptation : aucun `require(\'pg-legacy\')` dans les trois dépôts, CI verte.', 'State the acceptance criterion: no `require(\'pg-legacy\')` in the three repositories, CI green.') },
    nouveaux: [
      { ref: 'NOUVEAU-1', titre: L('Répétition de bascule en préproduction', 'Switchover rehearsal in pre-production'), markdown: L('Jouer la bascule complète sur la préproduction, chronométrée.\n\n- sauvegarde, bascule, retour arrière\n- mesurer la durée d’indisponibilité', 'Play the full switchover on pre-production, timed.\n\n- backup, switchover, rollback\n- measure the downtime') },
      { ref: 'NOUVEAU-2', titre: L('Retirer la double écriture', 'Remove the dual write'), markdown: L('Supprimer l’écriture vers l’ancienne base et son drapeau.', 'Delete the write to the old database and its flag.') },
    ],
    fonctionnel: '',
    synthese: L('Chemin critique : PROJ-833 → PROJ-879 → PROJ-880. La répétition de bascule se mène en parallèle du retrait du driver.', 'Critical path: PROJ-833 → PROJ-879 → PROJ-880. The switchover rehearsal runs in parallel with the driver removal.'),
  };
  plan.ajouterVersion(p, resultat, 'ai');
  const point = db.prepare(`INSERT INTO jira_plan_item (plan_id, ref, state, frozen_json, state_by, state_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  [['PROJ-833', 'done', 'Lina', 1], ['PROJ-879', 'validated', 'Claire', 2], ['NOUVEAU-1', 'validated', 'Claire', 2]]
    .forEach(([ref, etat, qui, j]) => point.run(id, ref, etat, JSON.stringify(jiraplan.contenuFige(resultat, ref)), qui, at(j), at(3), at(j)));
  db.prepare('INSERT INTO jira_plan_item_result (plan_id, ref, body, author, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'PROJ-833', L('Index créé en CONCURRENTLY sur les trois bases. Les requêtes de la page commandes passent de 1,8 s à 140 ms ; le retrait du driver peut suivre.', 'Index created CONCURRENTLY on the three databases. The orders page queries go from 1.8 s to 140 ms; the driver removal can follow.'), 'Lina', at(1));
  counts.plans = 1;
}

/* LE MODE LIVE (onglet Live) : la veille lit la semaine — merges et ouvertures d'hier pour le replay,
   reviews récentes pour la meilleure note et la tendance, tickets livrés et un ticket clos dont la
   merge request est encore ouverte (Jira tel que la base le connaît, aucun appel). Le direct, lui,
   s'allume dès qu'on lance quelque chose : rien à semer, il ne montre que ce qui tourne vraiment. */
function semerLive() {
  const hier = (h, m = 0) => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const feed = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)');
  feed.run('mr_opened', 205, 'groupe/api-core', 'lina', L('Pagination des commandes', 'Orders pagination'), hier(9, 12));
  feed.run('mr_merged', 186, 'groupe/batch-jobs', 'karim', L('Export CSV en flux', 'Streaming CSV export'), hier(11, 40));
  feed.run('mr_merged', 188, 'groupe/api-core', 'sofia', L('Cache des tarifs', 'Pricing cache'), hier(14, 32));
  feed.run('mr_opened', 207, 'groupe/webapp-front', 'noah', L('Tableau de bord client', 'Customer dashboard'), hier(16, 5));
  feed.run('mr_merged', 191, 'groupe/webapp-front', 'lina', L('Correctif du formulaire de connexion', 'Login form fix'), hier(17, 48));
  /* L'open space des agents montre ce qui a répondu depuis hier : une exploration et une question libre RAJEUNIES
     (leur réponse existe déjà), pour qu'on y voie l'ampoule allumée. */
  const ilYaH = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
  const explo = db.prepare("SELECT id FROM task WHERE kind = 'explore' AND status = 'done' ORDER BY id LIMIT 1").get();
  if (explo) db.prepare('UPDATE task SET updated_at = ? WHERE id = ?').run(ilYaH(2), explo.id);
  const repondue = db.prepare("SELECT id FROM question WHERE status = 'done' ORDER BY id LIMIT 1").get();
  if (repondue) db.prepare('UPDATE question SET updated_at = ? WHERE id = ?').run(ilYaH(1), repondue.id);
  /* Des reviews récentes, pour le replay, la meilleure note et la tendance : on RAJEUNIT la dernière
     version existante de quelques merge requests plutôt que d'en créer une sans rapport — l'écran
     Reviews ouvre toujours la dernière version, elle doit avoir son fichier. */
  const dernieres = db.prepare(`SELECT rv.id FROM review_version rv
    WHERE rv.note_value IS NOT NULL AND rv.version = (SELECT MAX(x.version) FROM review_version x WHERE x.mr_id = rv.mr_id)
    ORDER BY rv.mr_id LIMIT 4`).all();
  [hier(10, 20), hier(13, 5), hier(15, 50), at(3)].forEach((quand, i) => {
    if (dernieres[i]) db.prepare('UPDATE review_version SET created_at = ? WHERE id = ?').run(quand, dernieres[i].id);
  });
  // Tickets livrés cette semaine (merge request mergée), et un ticket clos dont la merge request attend encore.
  const mergees = db.prepare('SELECT id FROM mr WHERE merged_at IS NOT NULL ORDER BY merged_at DESC LIMIT 3').all();
  ['PROJ-1377', 'PROJ-1384', 'PROJ-1391'].forEach((k, i) => {
    if (mergees[i]) db.prepare("UPDATE mr SET ticket_jira_key = ?, ticket_jira_category = 'done', merged_at = ? WHERE id = ?").run(k, at(1 + i), mergees[i].id);
  });
  /* « Dans v2.4.0 » (`notes/livraison.js`) : en démo il n'y a pas de clone à lire. Les deux MR mergées les plus
     récentes ne sont pas encore taguées, les suivantes sont dans un tag, la plus ancienne reste inconnue. */
  const toutesMergees = db.prepare('SELECT id, merged_at FROM mr WHERE merged_at IS NOT NULL ORDER BY merged_at DESC, id DESC').all();
  toutesMergees.forEach((m, i) => {
    if (i === toutesMergees.length - 1 && i > 2) return;
    // Un tag est toujours posé APRÈS les merges qu'il contient.
    const recent = m.merged_at > at(30);
    const tag = i < 2 ? '' : recent ? 'v2.4.0' : 'v2.3.1';
    db.prepare('UPDATE mr SET tag_livraison = ?, tag_livraison_le = ? WHERE id = ?').run(tag, tag ? at(recent ? 2.5 : 20) : null, m.id);
  });
  const attend = db.prepare(`SELECT id FROM mr WHERE status = 'to_review' AND merged_at IS NULL AND ticket_jira_key IS NULL ORDER BY id DESC LIMIT 1`).get();
  if (attend) db.prepare("UPDATE mr SET ticket_jira_key = 'PROJ-1402', ticket_jira_status = 'Terminé', ticket_jira_category = 'done' WHERE id = ?").run(attend.id);
  /* « Ce qui arrive » : la todo d'équipe à échéance demain matin — partagée, donc son titre peut
     s'afficher sur l'écran. Aucun pipeline n'est armé en démo (pipeline-demo.test.js) : les
     pipelines planifiés n'y apparaissent donc pas. */
  const demain = new Date(); demain.setDate(demain.getDate() + 1); demain.setHours(10, 0, 0, 0);
  db.prepare('UPDATE todo SET due_at = ? WHERE shared = 1 AND auto_kind IS NULL AND done_at IS NULL').run(demain.toISOString());
  /* Un historique de reviews terminées, pour que le direct estime la fin d'une review lancée en
     démo (médiane des exécutions précédentes du même genre, trois au moins). */
  const job = db.prepare("INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at) VALUES ('review', 'done', 1, 1, ?, ?, ?)");
  [[2, 9, 150], [3, 14, 172], [4, 10, 138], [5, 16, 196], [6, 11, 160]].forEach(([j, h, s]) => {
    const debut = new Date(); debut.setDate(debut.getDate() - j); debut.setHours(h, 0, 0, 0);
    job.run(L('Review terminée', 'Review finished'), debut.toISOString(), new Date(debut.getTime() + s * 1000).toISOString());
  });
  counts.live = mergees.length + (attend ? 1 : 0);
  /* « Rejouer » (`rejeu.js`) : chaque session de codage qui a tourné porte son commit de départ, comme le note la
     première passe — la carte propose alors de la rejouer avec un autre agent. Un SHA stable par cible. */
  const crypto = require('node:crypto');
  for (const tg of db.prepare(`SELECT tt.id, tt.base_branch FROM task_target tt JOIN task t ON t.id = tt.task_id
      WHERE t.kind = 'code' AND tt.status <> 'new'`).all()) {
    db.prepare('UPDATE task_target SET start_sha = ?, start_ref = ? WHERE id = ?')
      .run(crypto.createHash('sha1').update(`demo-depart-${tg.id}`).digest('hex'), `origin/${tg.base_branch || 'main'}`, tg.id);
  }
  /* DU NOUVEAU SUR MES MERGE REQUESTS (`notes/nouvelles.js`) : en démo la forge n'existe pas, la découverte ne relève
     rien — on pose donc trois nouvelles sur les merge requests ouvertes de l'auteur de la démo, pour que le bloc
     de tête du brief se voie. « On t'attend », lui, se lit sur les relecteurs déjà semés. */
  const miennes = db.prepare("SELECT id FROM mr WHERE author = 'amady' AND COALESCE(closed_seen, 0) = 0 ORDER BY id LIMIT 3").all();
  const nouvelle = db.prepare('INSERT INTO mr_nouvelle (mr_id, genre, qui, n, at) VALUES (?, ?, ?, ?, ?)');
  [['remarque', 'lina, karim', 3, 0.05], ['approuvee', 'sofia', 1, 0.2], ['ci_rouge', '', 1, 0.4]]
    .forEach(([genre, qui, combien, jours], i) => { if (miennes[i]) nouvelle.run(miennes[i].id, genre, qui, combien, at(jours)); });
  /* CE QUE LA REVIEW A FAIT GAGNER (`review/gain.js`) : une merge request mergée dont deux défauts relevés à la
     première passe ont été corrigés avant le merge — son rapport le dit en tête. Une seconde passe, une heure
     avant le merge, les marque résolus. */
  const gagnee = db.prepare(`SELECT mr.id, mr.merged_at FROM mr WHERE mr.merged_at IS NOT NULL AND mr.iid = 208
    AND EXISTS (SELECT 1 FROM review_version rv WHERE rv.mr_id = mr.id AND rv.version = 1)
    AND NOT EXISTS (SELECT 1 FROM review_version rv WHERE rv.mr_id = mr.id AND rv.version = 2)`).get();
  if (gagnee) {
    const avantMerge = new Date(Date.parse(gagnee.merged_at) - 3600 * 1000).toISOString();
    db.prepare(`INSERT INTO review_version (mr_id, version, md_path, note_value, reviewed_sha, kind, created_at, n_new, n_persistent, n_resolved, n_disappeared)
      SELECT mr_id, 2, md_path, note_value, reviewed_sha, kind, ?, 0, 0, 2, 0 FROM review_version WHERE mr_id = ? AND version = 1`).run(avantMerge, gagnee.id);
    const pose = db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)');
    [['blocker', 'src/catalogue/cache.js', 31, L('clé de cache sans le pays : un client lit le catalogue d’un autre pays', 'cache key without the country: a customer reads another country’s catalogue')],
      ['major', 'src/catalogue/cache.js', 58, L('aucune expiration : un prix modifié reste servi depuis le cache', 'no expiry: a changed price keeps being served from the cache')]]
      .forEach(([sev, fichier, ligne, titre], i) => {
        pose.run(gagnee.id, 1, `demo-gain-${i}`, fichier, ligne, sev, titre, 'new', avantMerge);
        pose.run(gagnee.id, 2, `demo-gain-${i}`, fichier, ligne, sev, titre, 'resolved', avantMerge);
      });
  }
  /* La durée de chaque review, affichée au-dessus du rapport : de 40 s à 8 min environ, stable d'un semis à l'autre. */
  for (const v of db.prepare('SELECT id FROM review_version').all()) {
    db.prepare('UPDATE review_version SET duration_ms = ? WHERE id = ?').run(40000 + ((v.id * 7919) % 440000), v.id);
  }
}

/* ---- L'EN-TÊTE « DÉCISION » : une merge request par verdict (`review/decision.js`) -------------------------
   La file de démo ne montrait que des « bloquées » et des « inconnues ». Quatre merge requests reviewées, non
   périmées, chacune avec SON fait : une prête ; une bonne note À CÔTÉ d'un vérificateur rouge (la note reste
   verte, c'est le verdict qui dit non) ; une base rouge sous une branche VERTE, qui ne bloque pas ; un constat majeur
   que le contrôle n'a pas su trancher (à décider). Numéros fixes : rien d'autre ne se décale. */
{
  const rnd = () => require('crypto').randomBytes(20).toString('hex');
  const poserDecision = ({ iid, title, branch, summary, note, constats, verdict, imputable = [], incertain = false, jours }) => {
    const base = { project: 'groupe/api-core', title, branch, status: 'reviewed', changed: [...new Set(constats.map((c) => c.file))], summary };
    const tete = rnd();
    const mr = insertMr(base, { iid, date: at(jours), reviewed_sha: tete });
    db.prepare('UPDATE mr SET current_sha = ? WHERE id = ?').run(tete, mr.id);
    const dir = ensureDir(path.join(REVIEWS_DIR, slugify(base.project), String(mr.iid)));
    const md = path.join(dir, 'review-v1.md'); fs.writeFileSync(md, reviewMd(mr, note, constats), 'utf8');
    const diff = path.join(dir, 'diff.patch'); fs.writeFileSync(diff, diffPour(mr), 'utf8');
    const detail = { agent: 'claude', items: constats.map((c, i) => ({
      fingerprint: fp(c.file, c.title), file: c.file, line: c.line, severity: c.severity, title: c.title, source: 'ia',
      verdict: incertain && i === 0 ? 'uncertain' : 'confirmed',
      raison: incertain && i === 0 ? L('le garde-fou existe peut-être en amont : à confirmer à la main', 'the guard may exist upstream: to confirm by hand') : '',
    })) };
    db.prepare(`INSERT INTO review_version (mr_id, version, md_path, note_value, reviewed_sha, kind, created_at, n_new, n_persistent, n_resolved, n_disappeared, findings_check, findings_check_detail)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(mr.id, 1, md, note / 10, tete, 'review', at(jours), constats.length, 0, 0, 0, 'verified', JSON.stringify(detail));
    for (const c of constats) db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(mr.id, 1, fp(c.file, c.title), c.file, c.line, c.severity, c.title, 'new', at(jours));
    db.prepare('INSERT INTO review (mr_id, md_path, diff_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(mr.id, md, diff, note / 10, at(jours), at(jours));
    const quand = at(jours - 0.05);
    db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, base_run_json, head_run_json, imputable_json, started_at, finished_at, created_at)
      VALUES (?,?,'done',?,?,?,?,?,?,?,?)`).run(verifierId, L('integ (démo)', 'integ (demo)'), verdict,
      JSON.stringify([{ repo_id: repoIds[base.project], mr_id: mr.id, head_sha: tete, base_sha: rnd(), branch, mode: 'worktree' }]),
      JSON.stringify({ version: 1, status: verdict === 'broken_base' ? 'fail' : 'pass', total: 218, duration_ms: 88000 }),
      JSON.stringify({ version: 1, status: verdict === 'verified_fail' ? 'fail' : 'pass', total: 218, duration_ms: 91000, failed: imputable, detail_source: 'tap' }),
      JSON.stringify(imputable), quand, quand, quand);
  };
  poserDecision({
    iid: 240, jours: 0.6, note: 9.0, verdict: 'verified_pass', branch: 'feat/PROJ-801-export-csv',
    title: L('Export CSV des commandes : en-têtes localisés', 'Orders CSV export: localised headers'),
    summary: L('localise les en-têtes de l’export CSV des commandes', 'localises the headers of the orders CSV export'),
    constats: [{ file: 'src/export/csv.js', line: 18, severity: 'minor', title: L('extraire le séparateur dans une constante', 'extract the separator into a constant') }],
  });
  poserDecision({
    iid: 241, jours: 0.5, note: 9.1, verdict: 'verified_fail', branch: 'feat/PROJ-802-remises-cumul',
    title: L('Remises : cumul plafonné par commande', 'Discounts: stacking capped per order'),
    summary: L('plafonne le cumul des remises sur une commande', 'caps discount stacking on an order'),
    constats: [{ file: 'src/remises/cumul.js', line: 27, severity: 'minor', title: L('nommer le plafond plutôt que le chiffrer en dur', 'name the cap instead of hard-coding it') }],
    imputable: [
      { test: L('remises › cumul plafonné à 30 %', 'discounts › stacking capped at 30%'), message: L('attendu 30, reçu 35', 'expected 30, got 35') },
      { test: L('commande › total après remises', 'order › total after discounts'), message: L('attendu 70.00, reçu 65.00', 'expected 70.00, got 65.00') },
    ],
  });
  poserDecision({
    iid: 242, jours: 0.4, note: 8.6, verdict: 'broken_base', branch: 'feat/PROJ-803-webhook-retry',
    title: L('Webhooks : nouvelle tentative avec délai croissant', 'Webhooks: retry with increasing delay'),
    summary: L('rejoue un webhook en échec avec un délai croissant', 'retries a failed webhook with an increasing delay'),
    constats: [{ file: 'src/webhooks/retry.js', line: 9, severity: 'minor', title: L('borner le nombre de tentatives par réglage', 'bound the number of attempts by a setting') }],
  });
  poserDecision({
    iid: 243, jours: 0.3, note: 8.2, verdict: 'verified_pass', incertain: true, branch: 'feat/PROJ-804-quota-api',
    title: L('Quota d’appels par clé d’API', 'Call quota per API key'),
    summary: L('ajoute un quota d’appels par clé d’API', 'adds a call quota per API key'),
    constats: [
      { file: 'src/quota/compteur.js', line: 41, severity: 'major', title: L('le compteur n’est pas remis à zéro au changement de mois', 'the counter is not reset when the month changes') },
      { file: 'src/quota/compteur.js', line: 12, severity: 'minor', title: L('documenter l’unité du quota', 'document the unit of the quota') },
    ],
  });
  /* Ces reviews sont posées APRÈS le rattachement général des diffs à leur version (`diff_version_uid`, plus haut) :
     sans le refaire ici, la relecture des données partagées au démarrage jette leur diff, et « Ouvrir le code »
     part alors cloner un dépôt qui n'existe pas — sept secondes d'attente avant d'afficher l'écran. */
  db.prepare(`UPDATE review SET diff_version_uid = (
    SELECT uid FROM review_version WHERE review_version.mr_id = review.mr_id ORDER BY uid DESC LIMIT 1
  ) WHERE diff_path IS NOT NULL AND diff_path != '' AND diff_version_uid IS NULL`).run();
}

semerDiffsLocaux().then(semerPlugins).then(() => {
  console.log(L('Base de démo semée dans data-demo/ :', 'Demo database seeded in data-demo/:'), JSON.stringify(counts));
});
