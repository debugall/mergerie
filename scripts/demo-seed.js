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
  g(travail, 'config', 'user.name', 'Démo Mergerie');
  g(travail, 'remote', 'add', 'origin', DEPOT_LOCAL);

  const tarif = (remise, note) => `// Tarification des abonnements\n`
    + `const REMISE_FIDELITE = ${remise};   // ${note}\n`
    + `\nfunction prixAnnuel(base, anciennete) {\n`
    + `  const remise = anciennete >= 2 ? REMISE_FIDELITE : 0;\n`
    + `  return Math.round(base * 12 * (1 - remise));\n`
    + `}\n\nmodule.exports = { prixAnnuel, REMISE_FIDELITE };\n`;

  fs.writeFileSync(path.join(travail, 'tarification.js'), tarif('0.05', 'remise fidélité : 5 %'));
  fs.writeFileSync(path.join(travail, 'README.md'), '# Tarification\n\nLe calcul des prix d’abonnement.\n');
  g(travail, 'add', '-A'); g(travail, 'commit', '-qm', 'tarification : calcul du prix annuel');
  g(travail, 'push', '-q', '-u', 'origin', 'main');

  // La branche : la remise passe à 10 %, et un plafond apparaît.
  g(travail, 'checkout', '-q', '-b', 'feature/remise-fidelite');
  fs.writeFileSync(path.join(travail, 'tarification.js'),
    tarif('0.10', 'remise fidélité : 10 % à partir de 2 ans'));
  fs.writeFileSync(path.join(travail, 'plafond.js'),
    '// Plafond de remise, ajouté par la branche\nmodule.exports = { PLAFOND: 200 };\n');
  g(travail, 'add', '-A'); g(travail, 'commit', '-qm', 'remise fidélité portée à 10 %');
  g(travail, 'push', '-q', '-u', 'origin', 'feature/remise-fidelite');

  // Pendant ce temps, `main` a bougé sur LA MÊME LIGNE : voilà le conflit.
  g(travail, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(travail, 'tarification.js'),
    tarif('0.07', 'remise fidélité : 7 % (décision du comité tarifaire)'));
  g(travail, 'add', '-A'); g(travail, 'commit', '-qm', 'remise fidélité portée à 7 %');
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

  ecrire('README.md', '# boutique-api\n\nL’API de la boutique : catalogue, panier, commandes.\n');
  ecrire('package.json', '{\n  "name": "boutique-api",\n  "version": "1.4.0",\n  "main": "src/index.js"\n}\n');
  ecrire('src/index.js', "const panier = require('./panier');\nconst catalogue = require('./catalogue');\n\nmodule.exports = { panier, catalogue };\n");
  ecrire('src/catalogue.js', "const PRODUITS = [\n  { id: 1, nom: 'Carnet', prix: 4.5 },\n  { id: 2, nom: 'Stylo', prix: 1.2 },\n];\n\nmodule.exports = { PRODUITS };\n");
  ecrire('src/panier.js', panier(['function total(lignes) {', '  return lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '}']));
  ecrire('src/ancien-export.js', "// Export CSV des paniers — remplacé par l'API commandes.\nmodule.exports = () => '';\n");
  commit('catalogue et panier : première version', LINA, 9, 3);
  ecrire('src/catalogue.js', "const PRODUITS = [\n  { id: 1, nom: 'Carnet', prix: 4.5 },\n  { id: 2, nom: 'Stylo', prix: 1.2 },\n  { id: 3, nom: 'Agenda 2027', prix: 12 },\n];\n\nmodule.exports = { PRODUITS };\n");
  commit('catalogue : agenda 2027', KARIM, 7, 5);
  ecrire('src/commandes.js', "// Commandes : création et suivi\nfunction creer(panier) {\n  return { id: Date.now(), lignes: panier, statut: 'nouvelle' };\n}\n\nmodule.exports = { creer };\n");
  commit('commandes : création d’une commande depuis le panier', LINA, 5, 2);
  // Des versions, pour la Chronologie : un tag annoté par release, poussé avec main.
  g({ GIT_COMMITTER_DATE: jour(5, 1) }, 'tag', '-a', 'v1.3.0', '-m', 'Release 1.3 — commandes');
  ecrire('src/panier.js', panier(['function total(lignes) {', '  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '  return Math.round(brut * 100) / 100;', '}']));
  commit('panier : total arrondi au centime', KARIM, 3, 6);
  g({ GIT_COMMITTER_DATE: jour(3, 5) }, 'tag', '-a', 'v1.4.0', '-m', 'Release 1.4 — total arrondi');
  /* Un sous-module, pour l'onglet Sous-modules : le SDK de paiement, enregistré sur v2.0.0 alors que v2.1.0 et un
     commit de plus sont sortis — « Dernier tag » et « Dernier commit de main » ont de quoi faire. */
  const sdk = path.join(DEMO_DIR, 'depots', 'paiement-sdk');
  fs.mkdirSync(sdk, { recursive: true });
  const s = (env, ...a) => execFileSync('git', a, { cwd: sdk, stdio: 'pipe', env: { ...process.env, ...env } });
  s({}, 'init', '-q', '-b', 'main', '.');
  [['v2.0.0', 'paiement : carte bancaire', 12], ['v2.1.0', 'paiement : 3-D Secure 2', 6], [null, 'paiement : délai de réponse configurable', 2]].forEach(([tag, msg, j]) => {
    const env = { GIT_AUTHOR_NAME: 'Équipe paiement', GIT_AUTHOR_EMAIL: 'paiement@boutique.demo', GIT_COMMITTER_NAME: 'Équipe paiement', GIT_COMMITTER_EMAIL: 'paiement@boutique.demo', GIT_AUTHOR_DATE: jour(j, 0), GIT_COMMITTER_DATE: jour(j, 0) };
    fs.writeFileSync(path.join(sdk, 'index.js'), `// SDK de paiement\nmodule.exports = { version: '${tag || 'main'}' };\n`);
    s(env, 'add', '-A'); s(env, 'commit', '-qm', msg);
    if (tag) s(env, 'tag', '-a', tag, '-m', `SDK ${tag}`);
  });
  g({}, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sdk, 'vendor/paiement-sdk');
  execFileSync('git', ['checkout', '-q', 'v2.0.0'], { cwd: path.join(w, 'vendor/paiement-sdk'), stdio: 'pipe' });
  commit('vendor : SDK de paiement en sous-module (v2.0.0)', KARIM, 3, 4);
  g({}, 'push', '-q', '-u', 'origin', 'main', '--follow-tags');
  // De quoi changer de branche : une locale, et une distante qu'on n'a pas encore chez soi.
  g({}, 'branch', 'correctif/tva');
  // …et un tag jamais poussé : « Actualiser depuis origin » le nomme avant de le retirer.
  g({}, 'tag', 'essai-tva', 'correctif/tva');
  g({}, 'push', '-q', 'origin', 'HEAD:refs/heads/feature/paiement');
  g({}, 'fetch', '-q', 'origin');
  // Deux commits locaux, pas encore poussés.
  ecrire('src/commandes.js', "// Commandes : création et suivi\nfunction creer(panier) {\n  return { id: Date.now(), lignes: panier, statut: 'nouvelle' };\n}\n\nfunction annuler(commande) {\n  return { ...commande, statut: 'annulée' };\n}\n\nmodule.exports = { creer, annuler };\n");
  commit('commandes : annulation', MOI, 1, 4);
  ecrire('README.md', '# boutique-api\n\nL’API de la boutique : catalogue, panier, commandes.\n\n## Lancer\n\n    npm start\n');
  commit('readme : comment lancer', MOI, 0, 5);

  // Deux stashs : une piste abandonnée, puis une idée mise de côté avec un fichier nouveau.
  ecrire('src/catalogue.js', fs.readFileSync(path.join(w, 'src/catalogue.js'), 'utf8').replace("prix: 12 }", "prix: 12, stock: 40 }"));
  g({}, 'stash', 'push', '-q', '-m', 'essai : stock dans le catalogue');
  ecrire('src/livraison.js', "// Frais de livraison — idée à reprendre\nmodule.exports = (total) => (total >= 50 ? 0 : 4.9);\n");
  ecrire('src/panier.js', panier(['const livraison = require(\'./livraison\');', '', 'function total(lignes) {', '  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '  return Math.round((brut + livraison(brut)) * 100) / 100;', '}']));
  g({}, 'stash', 'push', '-q', '--include-untracked', '-m', 'frais de livraison (à reprendre)');

  // Le travail en cours : de chaque nature.
  ecrire('src/panier.js', panier(['const REMISE_FIDELITE = 0.05;', '', 'function total(lignes, fidele = false) {', '  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);', '  const net = fidele ? brut * (1 - REMISE_FIDELITE) : brut;', '  return Math.round(net * 100) / 100;', '}']));
  ecrire('package.json', '{\n  "name": "boutique-api",\n  "version": "1.5.0",\n  "main": "src/index.js"\n}\n');
  g({}, 'add', 'package.json');
  fs.rmSync(path.join(w, 'src/ancien-export.js'));
  ecrire('src/remise.js', "// Remise fidélité : à brancher sur le panier\nmodule.exports = { taux: 0.05 };\n");
  ecrire('notes.txt', 'À faire : brancher la remise sur la commande.\n');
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
  ecrire('README.md', '# boutique-web\n\nLe site de la boutique.\n');
  commit('init : thème, styles et panier', 'Lina Roux', 6);
  g({}, 'checkout', '-q', '-b', 'feature/theme-sombre');
  ecrire('src/theme.js', theme([
    'export const couleurs = {', "  fond: '#0f1420',", "  texte: '#e6ebf5',", "  accent: '#2563eb',", '};', '',
    'export function appliquer(racine) {', "  racine.style.setProperty('--fond', couleurs.fond);", "  racine.style.setProperty('--texte', couleurs.texte);",
    "  racine.dataset.theme = 'sombre';", '}', '',
    'export const police = "Inter, sans-serif";']));
  ecrire('src/styles.css', ':root {\n  --rayon: 4px;\n  --espace: 8px;\n  color-scheme: dark;\n}\n\n.bouton {\n  padding: var(--espace);\n  border-radius: var(--rayon);\n}\n');
  commit('thème sombre : couleurs et color-scheme', 'Karim Belkacem', 3);
  g({}, 'checkout', '-q', 'develop');
  ecrire('src/theme.js', theme([
    'export const couleurs = {', "  fond: '#f5f7fb',", "  texte: '#1b2230',", "  accent: '#1d4ed8',", '};', '',
    'export function appliquer(racine) {', "  racine.style.setProperty('--fond', couleurs.fond);", "  racine.style.setProperty('--texte', couleurs.texte);", '}', '',
    'export const police = "Inter, system-ui, sans-serif";']));
  ecrire('src/styles.css', ':root {\n  --rayon: 8px;\n  --espace: 8px;\n}\n\n.bouton {\n  padding: var(--espace) calc(var(--espace) * 2);\n  border-radius: var(--rayon);\n}\n');
  ecrire('src/panier.js', "export function total(lignes) {\n  const brut = lignes.reduce((s, l) => s + l.prix * l.qte, 0);\n  return Math.round(brut * 100) / 100;\n}\n");
  commit('develop : fond plus doux, accent plus foncé, boutons plus larges', 'Lina Roux', 1);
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
    'Commente en français.\nLance `npm run check` avant de committer.\nN’ajoute aucune dépendance sans le demander.');
// Les pipelines sont expérimentaux (décochés d'office) : la démo les montre, cochés dans Réglages → Général.
db.prepare("UPDATE local_config SET pipelines_enabled = '1' WHERE id = 1").run();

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
  .run('', '**/migrations/**, *.sql', 'migrations', 'Vérifier la réversibilité de la migration et le risque de lock sur les grosses tables.', at(50));
db.prepare('INSERT INTO review_rule (branch_match, path_match, label, content, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)')
  .run('hotfix', '', '', 'Branche hotfix : vérifier qu\'un test de non-régression couvre le correctif.', at(50));

// ---------- un groupe de dépôts : « backend », et ce qu'il porte ----------
const groupeBackend = db.prepare('INSERT INTO repo_group (name, description, ai_extra_instructions, created_at) VALUES (?, ?, ?, ?)')
  .run('backend', 'Les services de l\'API et leurs bibliothèques', 'Commente en français ; lance `npm test` avant de committer.', at(45)).lastInsertRowid;
for (const projet of ['groupe/api-core', 'groupe/webapp-front']) {
  if (repoIds[projet]) db.prepare('INSERT INTO repo_group_member (group_id, repo_id) VALUES (?, ?)').run(groupeBackend, repoIds[projet]);
}
db.prepare('INSERT INTO review_rule (branch_match, path_match, label, content, group_id, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
  .run('', 'src/api/**', 'contrat API', 'Un changement de route ou de schéma de réponse met à jour le contrat OpenAPI et ses tests.', groupeBackend, at(44));

// ---------- rapport Markdown réaliste ----------
function reviewMd(mr, note, findings) {
  return `# Revue de code — !${mr.iid} ${mr.title}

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
`;
}
function explainMd(mr) {
  return `# Explication — !${mr.iid}

Cette merge request ${mr.summary}. Concrètement, elle touche ${mr.changed.length} fichier(s) et
s'inscrit dans le flux ${mr.target_branch}. Pour un relecteur pressé : concentre-toi sur les fichiers
listés dans le rapport de revue, c'est là que se situent les points de vigilance.
`;
}

const SEVERITIES = ['blocker', 'major', 'minor', 'info'];
function fp(file, title) {
  // même empreinte que resolution.js (hash sha1 tronqué) — évite d'importer le module
  return require('crypto').createHash('sha1').update(`${file}\n${title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`).digest('hex').slice(0, 16);
}

// ---------- MR fictives ----------
const MRS = [
  { project: 'groupe/api-core', title: 'Ajout endpoint /health et readiness probe', branch: 'feat/PROJ-812-health', status: 'to_review', changed: ['src/routes/health.js', 'src/app.js'], summary: 'ajoute une sonde de santé et de disponibilité' },
  { project: 'groupe/api-core', title: 'Migration : index sur orders(created_at)', branch: 'feat/PROJ-833-order-index', status: 'to_review', changed: ['db/migrations/041_orders_index.sql', 'src/dao/orders.js'], summary: 'ajoute un index pour accélérer les requêtes de commandes' },
  { project: 'groupe/webapp-front', title: 'Refonte du formulaire de connexion', branch: 'feat/PROJ-790-login', status: 'to_review', changed: ['src/pages/Login.jsx', 'src/api/auth.js', 'src/styles/login.css'], summary: 'refond l\'écran de connexion et sa validation' },
  { project: 'groupe/batch-jobs', title: 'Hotfix : timeout export nocturne', branch: 'hotfix/export-timeout', status: 'to_review', changed: ['jobs/nightlyExport.js'], summary: 'corrige un timeout sur l\'export de nuit' },
  { project: 'groupe/webapp-front', title: 'Ajout du dark mode', branch: 'feat/PROJ-701-dark', status: 'to_review', changed: ['src/theme.js', 'src/components/Toggle.jsx'], summary: 'introduit un thème sombre configurable' },
  { project: 'acme/design-system', title: 'Tokens de couleur : passage en HSL', branch: 'feat/DS-118-hsl-tokens', status: 'to_review', changed: ['src/tokens/color.ts', 'docs/theming.md'], summary: 'convertit les tokens de couleur en HSL' },
  /* B7 — CELLE-CI TOUCHE LA CARTE « Notifications » : ses chemins sont exactement ceux que la
     carte de l'agent de domaine cite (`src/notify.js`, `src/templates/notifications`). Sans
     elle, le badge « touche la carte … » et le contexte de domaine ajouté au prompt de review
     n'auraient rien à montrer en démo — et une fonctionnalité qu'on ne voit pas en démo est
     une fonctionnalité qu'on croit cassée. */
  { project: 'groupe/api-core', title: 'Notifications : canal Slack pour les alertes', branch: 'feat/PROJ-845-slack', status: 'to_review', changed: ['src/notify.js', 'src/templates/notifications/slack.md'], summary: 'ajoute un canal Slack aux notifications' },
];
// MR déjà reviewées / traitées, réparties dans le temps pour les stats
const REVIEWED = [
  { project: 'groupe/api-core', title: 'Validation stricte des payloads webhooks', branch: 'feat/PROJ-640-webhook', daysAgo: 3, note: 8.4, status: 'reviewed', changed: ['src/webhooks/validate.js'], summary: 'renforce la validation des webhooks entrants' },
  { project: 'groupe/api-core', title: 'Cache Redis sur le catalogue', branch: 'feat/PROJ-655-cache', daysAgo: 6, note: 7.1, status: 'reviewed', changed: ['src/services/catalog.js', 'src/cache/redis.js'], summary: 'met en cache le catalogue produit' },
  { project: 'groupe/webapp-front', title: 'Pagination de la liste clients', branch: 'feat/PROJ-620-pagination', daysAgo: 9, note: 6.2, status: 'reviewed', changed: ['src/pages/Clients.jsx'], summary: 'ajoute la pagination côté liste clients' },
  { project: 'groupe/batch-jobs', title: 'Parallélisation de l\'import CSV', branch: 'feat/PROJ-590-import', daysAgo: 13, note: 5.5, status: 'done', changed: ['jobs/importCsv.js', 'db/migrations/038_import_state.sql'], summary: 'parallélise l\'import de gros fichiers CSV' },
  { project: 'groupe/api-core', title: 'Rate limiting par clé d\'API', branch: 'feat/PROJ-560-ratelimit', daysAgo: 17, note: 7.8, status: 'done', changed: ['src/middleware/rateLimit.js'], summary: 'limite le débit par clé d\'API' },
  { project: 'groupe/webapp-front', title: 'Accessibilité : labels et focus', branch: 'feat/PROJ-540-a11y', daysAgo: 22, note: 8.9, status: 'done', changed: ['src/components/Form.jsx', 'src/components/Modal.jsx'], summary: 'améliore l\'accessibilité des formulaires' },
  { project: 'groupe/batch-jobs', title: 'Reprise sur erreur de l\'export', branch: 'feat/PROJ-500-retry', daysAgo: 27, note: 6.8, status: 'done', changed: ['jobs/export.js'], summary: 'ajoute une reprise sur erreur à l\'export' },
  { project: 'acme/design-system', title: 'Composant Tooltip accessible', branch: 'feat/DS-102-tooltip', daysAgo: 11, note: 8.1, status: 'reviewed', changed: ['src/components/Tooltip.tsx'], summary: 'ajoute un tooltip accessible au clavier' },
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
    title: ['gérer le cas nul', 'ajouter un test', 'extraire la constante magique', 'documenter le contrat'][i % 4],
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
  const base = { project: 'groupe/api-core', title: 'Sécurisation de l\'upload de fichiers', branch: 'feat/PROJ-700-upload', status: 'reviewed', changed: ['src/upload/handler.js', 'src/upload/scan.js'], summary: 'durcit la validation des fichiers uploadés' };
  const mr = insertMr(base, { date: iso(2), reviewed_sha: 'r' + require('crypto').randomBytes(8).toString('hex') });
  const dir = ensureDir(path.join(REVIEWS_DIR, slugify(base.project), String(mr.iid)));
  // v1 (il y a 5 j, note 6.4) : 3 constats
  const v1f = [
    { file: 'src/upload/handler.js', line: 22, severity: 'blocker', title: 'valider le type MIME réel' },
    { file: 'src/upload/handler.js', line: 40, severity: 'major', title: 'limiter la taille du fichier' },
    { file: 'src/upload/scan.js', line: 8, severity: 'minor', title: 'journaliser le résultat du scan' },
    { file: 'src/upload/handler.js', line: 12, severity: 'minor', title: 'sortir la taille maximale en configuration' },
  ];
  const v1md = path.join(dir, 'review-v1.md'); fs.writeFileSync(v1md, reviewMd(mr, 6.4, v1f), 'utf8');
  db.prepare('INSERT INTO review_version (mr_id, version, md_path, note_value, reviewed_sha, kind, created_at, n_new, n_persistent, n_resolved, n_disappeared) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(mr.id, 1, v1md, 0.64, 'sha_v1', 'review', iso(5), 4, 0, 0, 0);
  for (const f of v1f) db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 1, fp(f.file, f.title), f.file, f.line, f.severity, f.title, 'new', iso(5));
  // v2 (il y a 2 j, note 8.1) : 1 persiste, 2 résolus
  const v2f = [{ file: 'src/upload/handler.js', line: 40, severity: 'major', title: 'limiter la taille du fichier' }];
  /* La v2 est passée par le CONTRÔLE DES CONSTATS : un constat du brouillon a été réfuté dans le
     code avant la note — sa section en fin de rapport, et le badge « Constats contrôlés ». */
  const sectionControle = require('../src/review/controle-constats').section({
    verdicts: [
      { verdict: 'confirmed', file: 'src/upload/handler.js', line: 40, title: 'limiter la taille du fichier', raison: '' },
      { verdict: 'refuted', file: 'src/upload/scan.js', line: 31, title: 'scan antivirus contourné sur les archives', raison: 'scan.js:12 décompresse et scanne chaque entrée avant l’écriture' },
    ],
    garde: { reintroduits: [], noteBloquant: false }, statut: 'verified',
  });
  const v2md = path.join(dir, 'review-v2.md'); fs.writeFileSync(v2md, reviewMd(mr, 8.1, v2f) + sectionControle, 'utf8');
  const explPath = path.join(dir, 'explanation-v1.md'); fs.writeFileSync(explPath, explainMd(mr), 'utf8');
  const diffPath = path.join(dir, 'diff.patch'); fs.writeFileSync(diffPath, diffPour(mr), 'utf8');
  /* Son détail nourrit Statistiques → Qualité → Contrôle des constats. */
  const detailControle = { agent: 'claude', items: [
    { fingerprint: fp('src/upload/handler.js', 'limiter la taille du fichier'), file: 'src/upload/handler.js', line: 40, severity: 'major', title: 'limiter la taille du fichier', verdict: 'confirmed', source: 'ia', raison: '', repris: false },
    { fingerprint: fp('src/upload/scan.js', 'scan antivirus contourné sur les archives'), file: 'src/upload/scan.js', line: 31, severity: 'blocker', title: 'scan antivirus contourné sur les archives', verdict: 'refuted', source: 'ia', raison: 'scan.js:12 décompresse et scanne chaque entrée avant l’écriture', repris: false },
  ] };
  db.prepare('INSERT INTO review_version (mr_id, version, md_path, explanation_path, note_value, reviewed_sha, kind, created_at, n_new, n_persistent, n_resolved, n_disappeared, findings_check, findings_check_detail) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(mr.id, 2, v2md, explPath, 0.81, 'sha_v2', 'review', iso(2), 0, 1, 2, 0, 'verified', JSON.stringify(detailControle));
  db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 2, fp('src/upload/handler.js', 'limiter la taille du fichier'), 'src/upload/handler.js', 40, 'major', 'limiter la taille du fichier', 'persistent', iso(2));
  db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 2, fp('src/upload/handler.js', 'valider le type MIME réel'), 'src/upload/handler.js', 22, 'blocker', 'valider le type MIME réel', 'resolved', iso(2));
  db.prepare('INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(mr.id, 2, fp('src/upload/scan.js', 'journaliser le résultat du scan'), 'src/upload/scan.js', 8, 'minor', 'journaliser le résultat du scan', 'resolved', iso(2));
  db.prepare('INSERT INTO review (mr_id, md_path, explanation_path, diff_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(mr.id, v2md, explPath, diffPath, 0.81, iso(2), iso(2));
  /* UN CONSTAT REJETÉ À LA MAIN entre v1 et v2 (« Rejeter », raison obligatoire) : absent de v2, compté
     dans « 1 constat écarté » du bandeau, avec qui, pourquoi et « Annuler le rejet ». */
  {
    const rej = { fingerprint: fp('src/upload/handler.js', 'sortir la taille maximale en configuration'), file: 'src/upload/handler.js', title: 'sortir la taille maximale en configuration', reason: 'La limite est fixée par le contrat du prestataire de stockage : une configuration laisserait croire qu’on peut la changer.', author: 'Karim Belkacem' };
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
      q: 'Le constat sur la taille du fichier est marqué « majeur » : qu’est-ce qui le rend bloquant en pratique ?',
      r: `La limite manquante n’est pas un confort : \`src/upload/handler.js\` (ligne 40) lit le corps de la requête en entier avant tout contrôle, donc un envoi de plusieurs gigaoctets est accepté, mis en mémoire, puis rejeté. Le service tombe avant d’avoir pu refuser.\n\nC’est pour ça que le constat est classé « majeur » et pas « mineur » : le coût n’est pas la place occupée, c’est la disponibilité du service.\n\n*Le rapport n’a pas été modifié.*\n` },
    { jours: 1.2,
      q: 'La remarque vaut-elle aussi pour l’upload d’avatar, qui passe par un autre appelant ?',
      r: `Oui. Les deux chemins finissent dans la même fonction \`recevoir()\` de \`src/upload/handler.js\`, et c’est elle qui lit le corps. L’avatar a bien une limite côté client, mais rien ne l’impose côté serveur — la contourner suffit à retomber sur le même cas.\n\nÀ noter : le rapport ne le dit pas, parce que le diff de cette merge request ne touche pas l’appelant avatar. La remarque le concerne quand même.\n\n*Le rapport n’a pas été modifié.*\n` },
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
  const base = { project: 'groupe/webapp-front', title: 'Refonte du tunnel de paiement', branch: 'feat/PROJ-720-checkout', status: 'reviewed', changed: ['src/checkout/total.js', 'src/checkout/tunnel.js'], summary: 'refond le panier et sécurise le tunnel de paiement' };
  const headSha = 'c' + rnd8() + rnd8();
  const mr = insertMr(base, { date: iso(1), reviewed_sha: headSha });
  db.prepare('UPDATE mr SET current_sha = ? WHERE id = ?').run(headSha, mr.id); // non périmée : reviewed == current
  const dir = ensureDir(path.join(REVIEWS_DIR, slugify(base.project), String(mr.iid)));

  // Chaque passe résout des constats → la note monte. (severity, fichier, ligne, titre)
  const v1f = [
    { file: 'src/checkout/tunnel.js', line: 12, severity: 'blocker', title: 'ne pas journaliser le numéro de carte' },
    { file: 'src/checkout/tunnel.js', line: 24, severity: 'major', title: 'gérer l’échec réseau du PSP' },
    { file: 'src/checkout/total.js', line: 8, severity: 'major', title: 'recalculer le total côté serveur' },
    { file: 'src/checkout/total.js', line: 14, severity: 'minor', title: 'valider la devise' },
  ];
  const v2f = [
    { file: 'src/checkout/tunnel.js', line: 24, severity: 'major', title: 'gérer l’échec réseau du PSP' },
    { file: 'src/checkout/total.js', line: 8, severity: 'major', title: 'recalculer le total côté serveur' },
  ];
  const v3f = [
    { file: 'src/checkout/total.js', line: 8, severity: 'minor', title: 'recalculer le total côté serveur' },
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
    .run(mr.id, 'convergé : 8.4/10 en 2 passe(s) (seuil 8)', iso(1.5), iso(1));
  // La note de chaque review, dans l'ordre : la frise du cockpit les montre passe par passe.
  db.prepare("UPDATE convergence_run SET notes_json = '[5.8,7.1,8.4]' WHERE mr_id = ?").run(mr.id);

  // Vitrine « Converger DEPUIS une session » : la session de dev qui a produit CETTE MR
  // (du prompt → code → push → MR → convergée). Dans Dev IA, la carte pointe la MR convergée.
  const mrUrl = `https://gitlab.demo/${base.project}/-/merge_requests/${mr.iid}`;
  const ct = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, auto_push, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)')
    .run(repoIds[base.project], 'Refonds le tunnel de paiement : sécurise la saisie carte (pas de log du numéro), recalcule le total côté serveur, gère l’échec réseau du PSP, valide la devise. Ajoute des tests.', base.branch, 'main', 'pushed', 'code', iso(1.6), iso(1));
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
db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)').run('mr_opened', 201, 'groupe/api-core', 'lina', 'Ajout endpoint /health', at(0.1));
db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)').run('mr_merged', 190, 'groupe/webapp-front', 'sofia', 'Accessibilité : labels et focus', at(0.5));
db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)').run('mr_opened', 203, 'groupe/webapp-front', 'karim', 'Refonte connexion', at(1));

// ---------- sessions Dev IA ----------
// task.branch / base_branch sont NOT NULL (schéma mono-projet historique) : on les
// renseigne même si l'état réel vit désormais dans task_target.
// Cette session a choisi l'autre binaire : sa carte porte le badge, son édition le relit.
const t1 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, cli_id, cli_name, label, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  .run(repoIds['groupe/api-core'], 'Ajouter un endpoint /metrics au format Prometheus', 'ai/metrics-endpoint', 'main', 'pushed', 'code', cliOllama, 'Ollama local', 'Endpoint /metrics', at(4), at(4));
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
    prompt: 'Ajouter un endpoint /metrics au format Prometheus',
    out: `## Ce que j'ai fait\n\n- Ajouté \`src/metrics.js\` : registre en mémoire et rendu au format texte Prometheus.\n- Branché \`GET /metrics\` dans \`src/index.js\`.\n\n## Point d'attention\n\nLes compteurs sont globaux : aucune dimension par route pour l'instant.\n`,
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
    kind: 'followup', jours: 4.15, favori: true, titre: 'un label par route',
    prompt: 'Les compteurs sont trop grossiers : mets un label par route, sinon on ne peut pas isoler /webhooks.',
    out: `## Ce que j'ai fait\n\n- \`incrementer(nom, labels)\` accepte désormais un objet de labels, rendu au format Prometheus.\n- Le compteur de requêtes porte \`route\`.\n`,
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
    prompt: 'Ajoute un paragraphe dans le README qui explique ce qu\'expose /metrics.',
    out: `## Ce que j'ai fait\n\n- Ajouté une section « Métriques » au README : ce qui est exposé, sous quels labels, et comment brancher Prometheus dessus.\n\nAucun changement de code.\n`,
    diff: `diff --git a/README.md b/README.md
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
`,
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
    'Passe portail-client en PHP 8.3. Ses librairies internes (facturation, webhooks-php, back-office) doivent suivre : si composer refuse une version, corrige la librairie puis reviens au portail.',
    'ai/php-8.3', 'main', 'pushed', 'code', 'Migration PHP 8.3 — app et librairies', 'chore: migrate to PHP 8.3', at(0.4), at(0.3), at(0.3));
  const insT = db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, espace_nom, mr_iid, mr_url, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  depots.forEach((p, i) => insT.run(tc.lastInsertRowid, repoIds[p], 'ai/php-8.3', 'main', i === 3 ? 'unchanged' : 'pushed',
    i === 3 ? null : `c0ffee${i}a1b2c3d4e5f60718293a4b5c6d7e8f9`, noms[i],
    i === 3 ? null : 271 + i, i === 3 ? null : `https://gitlab.demo/${p}/-/merge_requests/${271 + i}`, at(0.3)));
  db.prepare('UPDATE task SET auto_push = 1, followup_draft = ? WHERE id = ?')
    .run('Ajoute la CI PHP 8.3 dans les trois dépôts modifiés.', tc.lastInsertRowid);
  const porteuse = db.prepare('SELECT id FROM task_target WHERE task_id = ? ORDER BY id LIMIT 1').get(tc.lastInsertRowid).id;
  const dossier = ensureDir(path.join(TASKS_DIR, String(tc.lastInsertRowid), String(porteuse)));
  const sortie = path.join(dossier, 'output-v1.md');
  fs.writeFileSync(sortie, `## Bilan par dépôt

- \`portail-client/\` : \`composer.json\` en \`php: ^8.3\`, propriétés typées dans \`src/Panier.php\`, \`utf8_encode\` retiré.
- \`facturation/\` : composer refusait la contrainte \`php: ^7.4\` — passée en \`^8.1\`, \`each()\` remplacé dans \`src/Arrondi.php\`.
- \`webhooks-php/\` : paramètre optionnel avant un obligatoire (déprécié en 8.0) corrigé dans \`src/Signature.php\`.
- \`back-office/\` : rien — déjà compatible 8.3.

J'ai relancé \`composer update\` dans \`portail-client/\` après chaque correction de librairie : il passe.
`, 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,1,'run',?,?,?)`)
    .run(tc.lastInsertRowid, porteuse, 'Réalise la tâche de développement suivante dans les dépôts de l’espace de travail décrit plus bas. …\n\nESPACE DE TRAVAIL COMMUN — cette session porte sur 4 dépôts…', sortie, at(0.3));
  db.prepare('UPDATE task_target SET output_path = ? WHERE id = ?').run(sortie, porteuse);
}
/* Un suivi écrit PENDANT que la session travaillait, et toujours pas envoyé : c'est l'état
   qu'on veut montrer. Il attend un geste — la case « automatiquement » est décochée, donc rien
   ne le déclenche à la fin de la session. */
db.prepare('UPDATE task SET followup_draft = ? WHERE id = ?')
  .run('Ajoute aussi un compteur des erreurs 5xx, et un mot dans le README.', t1.lastInsertRowid);
const t2 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, created_at, updated_at, md_path) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(repoIds['groupe/batch-jobs'], 'Comment est gérée la reprise sur erreur dans les jobs ?', '', '', 'done', 'explore', at(6), at(6), path.join(TASKS_DIR, 'demo-explore.md'));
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
  .run(repoIds['groupe/api-core'], 'Où est vérifié le jeton d’authentification, et le contrat est-il le même partout ?', '', '', 'done', 'explore', at(3), at(3), path.join(TASKS_DIR, 'demo-explore-multi.md'));
for (const projet of ['groupe/api-core', 'groupe/webapp-front', 'groupe/batch-jobs']) {
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, session_key, session_backend, session_cwd, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(t2b.lastInsertRowid, repoIds[projet], '', '', 'done',
      '9d41b2ee-3c07-42a8-9f10-5b2c7e8d0a13', 'claude', '/home/moi/clones', at(3));
}

ensureDir(TASKS_DIR);
fs.writeFileSync(path.join(TASKS_DIR, 'demo-explore-multi.md'), '# Vérification du jeton — synthèse\n\nTrois implémentations coexistent : un middleware Express dans `api-core`, un intercepteur côté `webapp-front`, et une vérification maison dans `batch-jobs` qui n’applique pas la même tolérance d’horloge…\n', 'utf8');
fs.writeFileSync(path.join(TASKS_DIR, 'demo-explore.md'), '# Reprise sur erreur — synthèse\n\nLes jobs utilisent un état persistant en base et rejouent les lots échoués au prochain passage…\n', 'utf8');

// Session « l'IA pose une question » (ask → stop → resume) EN ATTENTE : montre le formulaire
// de réponses sur la carte. La session s'est arrêtée pour demander une décision structurante.
const t3 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, ask_questions, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)')
  .run(repoIds['groupe/webapp-front'], 'Ajoute un mécanisme de retry sur les appels au PSP de paiement, avec back-off exponentiel.', 'ai/psp-retry', 'main', 'needs_input', 'code', at(0.3), at(0.3));
db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, questions_json, updated_at) VALUES (?,?,?,?,?,?,?)')
  .run(t3.lastInsertRowid, repoIds['groupe/webapp-front'], 'ai/psp-retry', 'main', 'needs_input', JSON.stringify([
    { id: 'q1', question: 'Où placer la logique de retry ?', context: 'Le dépôt a deux conventions : un décorateur dans src/shared, ou un middleware HTTP.', options: [
      { value: 'decorator', label: 'Décorateur (cohérent avec OrderService)' },
      { value: 'middleware', label: 'Middleware HTTP (cohérent avec PaymentClient)' },
    ], answer: null },
    { id: 'q2', question: 'Combien de tentatives au maximum avant d’abandonner ?', context: 'Aucune valeur n’est imposée par le code existant.', options: null, answer: null },
  ]), at(0.3));

/* LA SESSION PARTAGÉE « DE CLAIRE », reprenable sur ce poste : une session de codage reçue du dépôt
   d'équipe (ici : son auteur semé dans l'état local, comme la synchro le ferait), branche poussée,
   deux passes, et une question en attente — le bouton dit « Répondre et reprendre sur ce poste ». */
{
  const tC = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, ask_questions, shared, label, created_at, updated_at) VALUES (?,?,?,?,?,?,1,1,?,?,?)')
    .run(repoIds['groupe/tarification'], 'Introduis des paliers de remise (5 %, 10 %, 15 %) selon le volume annuel, configurables par pays.',
      'feature/remise-paliers', 'main', 'needs_input', 'code', 'Paliers de remise par pays', at(2), at(0.5));
  const tgC = Number(db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, push_command, questions_json, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(tC.lastInsertRowid, repoIds['groupe/tarification'], 'feature/remise-paliers', 'main', 'needs_input', require('crypto').randomBytes(20).toString('hex'),
    'git push -u origin feature/remise-paliers', JSON.stringify([
      { id: 'q1', question: 'Les paliers se cumulent-ils avec la remise fidélité ?', context: 'Le code applique aujourd’hui une seule remise, la plus forte.', options: [
        { value: 'cumul', label: 'Oui, cumul plafonné à 20 %' }, { value: 'max', label: 'Non, la plus forte seulement' }], answer: null },
    ]), at(0.5)).lastInsertRowid);
  const dossierC = ensureDir(path.join(TASKS_DIR, String(tC.lastInsertRowid), String(tgC)));
  [
    { kind: 'run', prompt: 'Introduis des paliers de remise (5 %, 10 %, 15 %) selon le volume annuel, configurables par pays.', out: '# Retour de l’IA\n\nJ’ai ajouté `src/remise/paliers.js` (lecture des paliers par pays) et branché le calcul dans `calcul.js`. Les tests existants passent ; j’en ai ajouté trois sur les bornes.', jours: 2 },
    { kind: 'followup', prompt: 'Les paliers doivent se lire dans la configuration par pays, pas dans une table en dur.', out: '# Retour de l’IA\n\nLes paliers viennent maintenant de `config/remises/<pays>.json`, avec un défaut. Je me suis arrêté sur une question : les paliers se cumulent-ils avec la remise fidélité ?', jours: 0.5 },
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
    .run(repoIds['groupe/tarification'], 'Réponse : cumul plafonné à 20 %. Termine les paliers et ajoute les tests par pays.', 'feature/remise-paliers-reprise-amady', 'feature/remise-paliers', 'done', 'code',
      'Reprise de la session de Claire', uidC, db.prepare('SELECT uid FROM task_target WHERE id = ?').get(tgC).uid, at(1), at(1), at(1));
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
      .run(moiDemo, 'Claire', at(1.2), 'Tu as écrit le calcul des remises : le cumul est-il plafonné ?', tC.lastInsertRowid);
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
    fil('demande', 'Tu as écrit le calcul des remises : le cumul est-il plafonné ?', moiDemo, 1.2, 'Claire');
    fil('message', 'Oui, plafonné à 20 % : au-delà le service facturation refuse la ligne.', null, 1.15, moiDemo);
    fil('message', 'Attention au Portugal, le plafond y est à 15 %.', null, 1.1, 'Ali');
    fil('reprise', '', null, 1, moiDemo);
    /* Ali a demandé l'avis de SON agent sur la question : la réponse est un message comme un autre, marqué IA. */
    const avisIa = fil('message', '**Un plafond par pays**, lu dans une table plutôt qu’en dur.\n\n- Le code compare déjà `pays` pour la TVA : le plafond y a sa place.\n- Risque non relevé : les remises déjà émises au-delà de 15 % au Portugal.\n- À trancher : qui tient la table à jour.', null, 0.6, 'Ali');
    db.prepare('UPDATE session_message SET ia = 1, question = ? WHERE uid = ?').run('Plafond unique ou par pays ?', avisIa);
    /* Puis Claire demande l'avis de TOUTE l'équipe sur la question de l'agent : la session est dans mon « À faire »
       à ce titre, jusqu'à ce que j'écrive dans le fil. */
    fil('demande', 'Avant que je réponde à l’agent : on garde un plafond par pays ?', null, 0.2, 'Claire');
    /* UNE NOUVELLE D'ÉQUIPE DANS LE BRIEF (`notes/equipe.js`) : Claire a répondu dans le fil de MA session (la
       reprise). Le point de départ des nouvelles d'équipe est posé deux jours plus tôt, sans quoi la première
       lecture ne dirait rien. */
    {
      // eslint-disable-next-line global-require
      const uid = require('../src/core/ulid').ulid();
      msg.run(uid, db.prepare('SELECT uid FROM task WHERE id = ?').get(tR.lastInsertRowid).uid, 'message', 'Vu ta reprise : les tests par pays passent chez moi aussi.', null, at(0.1), at(0.1));
      etatDemo.ecrire('author', storeDemo.cheminSur('session_message', db.prepare('SELECT * FROM session_message WHERE uid = ?').get(uid)), 'name', 'Claire');
      etatDemo.ecrire('equipe', 'poste', 'init', at(2));
    }
    /* Le relevé des lenteurs (Réglages → Général) : quelques jours de totaux, dont une vraie lenteur et deux gestes
       répétés — sans quoi l'écran dirait « rien de relevé ». */
    {
      // eslint-disable-next-line global-require
      const mesures = require('../src/data/mesures');
      const gestes = [
        ['review', '#btnDiscover', 6, 2300, 4100, 1.2], ['review', '[data-seg=reviewed]', 14, 140, 420, 2.4],
        ['review', 'button.card-open', 12, 380, 900, 3.1], ['task', '[data-tab=review]', 9, 210, 600, 1],
        ['admin', '[data-sub=rules]', 4, 640, 1300, 2], ['mrModal', '#aMore', 5, 60, 110, 1.5],
      ];
      for (const j of [3, 2, 1, 0]) {
        mesures.enregistrer(gestes.map(([ecran, action, n, moy, max, clics]) => ({
          ecran, action, n, ms: n * moy, max, lents: moy >= 1000 ? n : 0, clics: Math.round(n * clics),
        })), new Date(Date.now() - j * 86400e3));
      }
    }
    db.prepare('UPDATE task SET avis_at = ?, avis_etape = ?, avis_note = ? WHERE id = ?')
      .run(at(0.2), 'question', 'Avant que je réponde à l’agent : on garde un plafond par pays ?', tC.lastInsertRowid);
  }
  // compté plus bas, avec les autres (`counts` n'existe pas encore ici)
}

/* Session MULTI-DÉPÔTS partiellement en échec : le cas où « relancer » en bloc coûte cher.
   Deux projets sont passés, deux ont échoué — on voit donc le bouton « Lancer » par projet, le
   raccourci « Relancer les projets en échec », et « Vérifier l'état des branches ». C'est
   exactement la situation qui a motivé ces trois ajouts. */
const t5 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, auto_push, last_error, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?)')
  .run(repoIds['groupe/api-core'], 'Ajoute un timeout de 30 s sur tous les appels HTTP sortants, et un log structuré en cas de dépassement.',
    'feature/http-timeout', 'main', 'error', 'code', 'push refusé : la branche distante a divergé', at(0.6), at(0.6));
const MULTI = [
  ['groupe/api-core', 'committed', null],
  ['groupe/webapp-front', 'error', 'push refusé : la branche distante a divergé'],
  ['groupe/batch-jobs', 'error', 'L’IA n’a modifié aucun fichier — elle a répondu au lieu de coder :\n\n« Je ne trouve aucun appel HTTP sortant dans ce dépôt. »'],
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
  .run(repoIds['groupe/api-core'], 'Ajoute un cache LRU de 5 minutes sur GET /catalog/products, invalidé à chaque écriture du catalogue.',
    'ai/catalog-cache', 'main', 'planned', 'code', 'Cache du catalogue', at(0.2), at(0.2));
{
  const tg = db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at) VALUES (?,?,?,?,?,?)')
    .run(t6.lastInsertRowid, repoIds['groupe/api-core'], 'ai/catalog-cache', 'main', 'planned', at(0.2));
  const dir = ensureDir(path.join(TASKS_DIR, String(t6.lastInsertRowid), String(tg.lastInsertRowid)));
  const f = path.join(dir, 'output-v1.md');
  fs.writeFileSync(f, ['# Plan — cache du catalogue', '',
    '1. `src/catalog/service.js` : envelopper `listProducts()` dans un cache LRU (clé = filtres, TTL 5 min) via `lru-cache`, déjà en dépendance.',
    '2. `src/catalog/writes.js` : invalider le cache dans `createProduct`, `updateProduct`, `deleteProduct` — un seul point, `cache.clear()`.',
    '3. `test/catalog.test.js` : deux tests — une lecture répétée ne touche la base qu’une fois ; une écriture rend la lecture suivante fraîche.', '',
    '**Risques** : les filtres non normalisés (ordre des clés) feraient deux entrées pour la même requête — je normalise la clé en JSON trié.', '',
    '**Question ouverte** : faut-il aussi mettre en cache `GET /catalog/products/:id` ? Je ne le fais pas sans ton accord.'].join('\n'), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,1,'plan',?,?,?)`)
    .run(t6.lastInsertRowid, tg.lastInsertRowid, 'Rédige un plan d’implémentation pour : cache LRU sur le catalogue.', f, at(0.2));
  /* UN TOUR DE RETOURS : le plan a été régénéré une fois (« pas de cache sur /:id, et un TTL
     configurable ») — la ligne attend encore l'approbation, avec deux itérations « plan ». */
  const f2 = path.join(dir, 'output-v2.md');
  fs.writeFileSync(f2, ['# Plan — cache du catalogue (révisé)', '',
    '1. `src/catalog/service.js` : envelopper `listProducts()` dans un cache LRU (clé = filtres normalisés en JSON trié) via `lru-cache`, déjà en dépendance.',
    '2. `src/config.js` : `CATALOG_CACHE_TTL_MS`, défaut 5 min — le TTL se règle sans redéployer, comme demandé.',
    '3. `src/catalog/writes.js` : invalider le cache dans `createProduct`, `updateProduct`, `deleteProduct` — un seul point, `cache.clear()`.',
    '4. `test/catalog.test.js` : trois tests — lecture répétée, écriture puis lecture fraîche, TTL à 0 = pas de cache.', '',
    '**Retiré suite à tes retours** : aucun cache sur `GET /catalog/products/:id`.', '',
    '**Risques** : un TTL très long masque une écriture faite hors API (import batch) — documenté dans le README du service.'].join('\n'), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,2,'plan',?,?,?)`)
    .run(t6.lastInsertRowid, tg.lastInsertRowid, 'Retours : pas de cache sur /catalog/products/:id, et rends le TTL configurable. Réécris le plan complet.', f2, at(0.15));
  db.prepare('UPDATE task_target SET output_path = ? WHERE id = ?').run(f2, tg.lastInsertRowid);
}

/* Session « PLANIFIER D'ABORD » dont le plan a été APPROUVÉ puis codé : la ligne du projet garde « Plan approuvé »,
   qui rouvre le plan réalisé, marqué dans la liste des itérations. */
const t6b = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, plan_first, label, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?)')
  .run(repoIds['groupe/api-core'], 'Ajoute une limite de débit de 100 requêtes par minute et par clé d’API sur /search.',
    'ai/search-rate-limit', 'main', 'committed', 'code', 'Limite de débit /search', at(1.2), at(1));
{
  const tg = db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(t6b.lastInsertRowid, repoIds['groupe/api-core'], 'ai/search-rate-limit', 'main', 'committed', 'a11ce5e', at(1));
  const dir = ensureDir(path.join(TASKS_DIR, String(t6b.lastInsertRowid), String(tg.lastInsertRowid)));
  const f1 = path.join(dir, 'output-v1.md');
  fs.writeFileSync(f1, ['# Plan — limite de débit sur /search', '',
    '1. `src/http/ratelimit.js` : un compteur à fenêtre glissante par clé d’API, en mémoire (pas de Redis : une seule instance).',
    '2. `src/routes/search.js` : le middleware devant la route ; au-delà de 100/min, une 429 avec `Retry-After`.',
    '3. `test/search.test.js` : la 101e requête de la minute est refusée, la première de la minute suivante passe.'].join('\n'), 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at, approved_at) VALUES ('task',?,?,1,'plan',?,?,?,?)`)
    .run(t6b.lastInsertRowid, tg.lastInsertRowid, 'Rédige un plan d’implémentation pour : limite de débit sur /search.', f1, at(1.2), at(1.1));
  const f2 = path.join(dir, 'output-v2.md');
  fs.writeFileSync(f2, 'Plan réalisé : middleware `ratelimit` devant /search (429 + Retry-After), trois tests ajoutés.', 'utf8');
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('task',?,?,2,'run',?,?,?)`)
    .run(t6b.lastInsertRowid, tg.lastInsertRowid, 'Le plan que tu as proposé est approuvé. Réalise-le maintenant.', f2, at(1));
  db.prepare('UPDATE task_target SET output_path = ? WHERE id = ?').run(f2, tg.lastInsertRowid);
}

/* Session RANGÉE + prompt LONG : les deux nouveautés de la liste réunies sur une seule fiche.
   Elle n'apparaît qu'en cochant « afficher les sessions masquées », et son prompt dépasse
   trois lignes, donc « Voir plus » s'y affiche. */
const t4 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, hidden, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)')
  .run(repoIds['groupe/api-core'], [
    'Migre la couche de persistance des commandes vers le nouveau schéma : la table `orders` doit',
    'porter `currency` et `tax_rate` au lieu du montant TTC pré-calculé, et le total doit être',
    'recalculé côté serveur à chaque lecture. Prévois une migration réversible, un backfill des',
    'lignes existantes à partir du taux en vigueur à la date de la commande, et des tests couvrant',
    'les commandes multi-devises ainsi que celles créées avant le changement de taux de 2025.',
    'Ne touche pas au format de l’API publique : la réponse doit rester identique octet pour octet.',
    'Documente la migration dans `docs/migrations/` en expliquant pourquoi le total n’est plus stocké,',
    'et ajoute une note dans le CHANGELOG. Si tu rencontres des commandes dont la devise est absente,',
    'ne devine pas : arrête-toi et remonte la liste des identifiants concernés plutôt que d’appliquer',
    'une valeur par défaut qui serait fausse pour une partie du parc. Enfin, vérifie que les rapports',
    'comptables mensuels donnent exactement les mêmes totaux avant et après migration sur les douze',
    'derniers mois — c’est le seul contrôle qui prouve que le backfill est correct.',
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
    .run(repoIds['groupe/api-core'], 'Mets à jour les dépendances mineures et correctives, lance les tests, et résume les changements notables dans la description de la MR.',
      `ai/deps-${jourDe(quandCode)}`, 'main', 'pushed', 'code', `Dépendances à jour — ${jourDe(quandCode)}`, 'recurrence', recCode, quandCode, quandCode);
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, mr_iid, mr_url, mr_merged, updated_at) VALUES (?,?,?,?,?,?,?,0,?)')
    .run(tR1.lastInsertRowid, repoIds['groupe/api-core'], `ai/deps-${jourDe(quandCode)}`, 'main', 'pushed', 261,
      'https://gitlab.demo/groupe/api-core/-/merge_requests/261', quandCode);
  insRec.run(recCode, 'Dépendances à jour', 'code', 'weekly mon 07:00', JSON.stringify({
    kind: 'code', prompt: 'Mets à jour les dépendances mineures et correctives, lance les tests, et résume les changements notables dans la description de la MR.',
    commitMessage: 'chore: dépendances à jour', autoPush: 1, askQuestions: 0, verifierId: null, notifyJira: 0, reviewAfter: 1,
    targets: [{ repo_id: repoIds['groupe/api-core'], branch: 'ai/deps-{date}', base_branch: 'main' }], contextRepos: [], shared: 0, planFirst: 0,
  }), 0, 8, at(0), quandCode, db.prepare('SELECT uid FROM task WHERE id = ?').get(tR1.lastInsertRowid).uid, null, null, null, at(40), at(3));

  const recExplo = ulid();
  const quandExplo = at(20);
  const tR2 = db.prepare('INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, triggered_by, recurrence_uid, created_at, updated_at, md_path) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(repoIds['groupe/batch-jobs'], 'Fais l’inventaire des TODO et FIXME du code, classés par ancienneté et par risque.', '', '', 'done', 'explore',
      `Audit des TODO — ${jourDe(quandExplo)}`, 'recurrence', recExplo, quandExplo, quandExplo, path.join(TASKS_DIR, 'demo-recurrence-todo.md'));
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, updated_at) VALUES (?,?,?,?,?,?)')
    .run(tR2.lastInsertRowid, repoIds['groupe/batch-jobs'], '', '', 'done', quandExplo);
  ensureDir(TASKS_DIR);
  fs.writeFileSync(path.join(TASKS_DIR, 'demo-recurrence-todo.md'), '# TODO et FIXME — inventaire\n\nDouze marqueurs, dont trois de plus d’un an dans la reprise des lots échoués…\n', 'utf8');
  insRec.run(recExplo, 'Audit des TODO', 'explore', 'monthly 1 07:00', JSON.stringify({
    kind: 'explore', prompt: 'Fais l’inventaire des TODO et FIXME du code, classés par ancienneté et par risque.',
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
    label: 'Paiement et panier', epic_keys: ['PROJ-1100', 'PROJ-1050'], ticket_keys: cles,
    repo_ids: [repoIds['groupe/api-core'], repoIds['groupe/webapp-front']], repo_branches: { [repoIds['groupe/api-core']]: 'main' },
    complement: 'Le paiement en 3× doit sortir avant la fin du sprint ; l’équipe front est réduite de moitié cette semaine.',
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
      { key: 'PROJ-1421', raison: 'le paiement fractionné relit le panier restauré : sans ce correctif, il calcule sur un panier vide', nouveau: false },
      { key: 'NOUVEAU-1', raison: 'le contrat de l’API de paiement fractionné doit exister avant que front et back s’y branchent', nouveau: true },
      { key: 'PROJ-1408', raison: 'dépend du panier corrigé et du contrat d’API', nouveau: false },
      { key: 'PROJ-1402', raison: 'indépendant : peut avancer en parallèle, côté journal structuré', nouveau: false },
    ],
    complements: {
      'PROJ-1421': '**À préciser** :\n- la durée de vie attendue du panier d’un visiteur non connecté (le code la fixe à 30 min dans `cart/session.ts`) ;\n- le comportement quand un article du panier n’est plus en stock à la reconnexion.',
      'PROJ-1408': '**À préciser** :\n- qui paie les frais du paiement fractionné quand l’offre est « sans frais » (marge ou partenaire) ;\n- le montant minimum et maximum éligibles ;\n- le remboursement partiel d’une commande payée en 3×.',
    },
    nouveaux: [{ ref: 'NOUVEAU-1', titre: 'Définir le contrat de l’API de paiement fractionné', markdown: 'Décrire les routes, les états d’un paiement en plusieurs fois et les erreurs, avant que `api-core` et `webapp-front` ne s’y branchent.\n\n**Critères d’acceptation** : un schéma OpenAPI relu par le front et le back.' }],
    fonctionnel: [
      '### Objectif et périmètre',
      'Fiabiliser le tunnel de commande : le panier survit à la reconnexion, et le client peut payer en 3× sans frais. **Hors périmètre** : le paiement en 4×, les cartes cadeaux.',
      '', '### Acteurs', '- le client, connecté ou non ;', '- le partenaire de paiement fractionné ;', '- le service client, qui rembourse.',
      '', '### Parcours',
      '1. Le client remplit son panier sans être connecté, puis se connecte : il retrouve ses articles, fusionnés avec ceux de son compte (PROJ-1421).',
      '2. À la caisse, l’option « 3× sans frais » s’affiche quand le montant est éligible (PROJ-1408).',
      '3. Il valide : la première échéance est prélevée, les deux suivantes à 30 et 60 jours.',
      '', '### Règles de gestion',
      '- **RG-1** : un panier anonyme vit 30 min sans activité (PROJ-1421 — valeur lue dans `cart/session.ts`).',
      '- **RG-2** : à la reconnexion, un article présent des deux côtés garde la plus grande quantité (PROJ-1421).',
      '- **RG-3** : le 3× n’est proposé qu’entre un montant minimum et un maximum (PROJ-1408 — bornes à fixer).',
      '- **RG-4** : chaque étape du paiement écrit un événement au journal structuré (PROJ-1402).',
      '', '### États et transitions', 'Paiement fractionné : `créé → 1re échéance payée → soldé`, ou `→ en défaut` sur un rejet d’échéance.',
      '', '### Cas limites et erreurs', '- un article du panier n’est plus en stock à la reconnexion ;', '- le partenaire refuse le dossier : retour au paiement comptant, panier intact.',
      '', '### Critères d’acceptation',
      '- **PROJ-1421** : après reconnexion, le panier contient les articles des deux sessions.',
      '- **PROJ-1408** : une commande éligible se paie en 3×, une non éligible ne voit pas l’option.',
      '- **PROJ-1402** : chaque transition du paiement laisse un événement au journal.',
      '', '### Points ouverts et hypothèses', '- qui paie les frais du 3× « sans frais » ;', '- **hypothèse** : le remboursement partiel suit l’échéancier restant.',
    ].join('\n'),
    synthese: 'Chemin critique : **PROJ-1421 → contrat d’API → PROJ-1408**. PROJ-1402 avance en parallèle. Risque principal : la règle des frais du paiement en 3×, à trancher avec le PO avant de coder.',
  };
  planDemo.ajouterVersion(planDemo.planById(p.id), resultat, 'ai');
  planDemo.poser(p.id, { status: 'done' });
  const v = planDemo.versionCourante(p.id);
  planDemo.noterPost(p.id, 'PROJ-1421', { commentId: 'demo-plan-1', version: v.version,
    text: jiraplanDemo.corpsCommentaire({ marker: '📋 Complément de plan — Mergerie', label: p.label, uid: p.uid, version: v.version, markdown: resultat.complements['PROJ-1421'] }) });
}

// ---------- codage hors dépôt (« Codage personnalisé ») ----------
// Session de codage IA dans des dossiers locaux, SANS git : remplit l'onglet dédié.
// (Une réussie sur deux dossiers, une en erreur, pour montrer les deux états agrégés.)
const lt1prompt = 'Ajoute un logger structuré (niveau + timestamp ISO), remplace les console.log de ces utilitaires et écris un test pour chacun.';
const lt1 = db.prepare('INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES (?,?,?,?)')
  .run(lt1prompt, 'done', at(2), at(2));
// Chaque dossier porte le RETOUR DE L'IA (fichier sur disque, comme en vrai) : le bouton
// « Retour de l'IA » et « Envoyer un suivi » sont donc démontrables sans agent.
const LOCAL_OUT = {
  '/home/moi/dev/backup-tool': `## Ce que j'ai fait\n\n- Ajouté \`src/logger.js\` : niveau (\`debug\`/\`info\`/\`warn\`/\`error\`) + timestamp ISO.\n- Remplacé les 14 \`console.log\` de \`backup.js\` et \`restore.js\`.\n- Ajouté \`test/logger.test.js\` (4 cas : format, niveaux, filtrage, sortie stderr).\n\n## Points d'attention\n\n- \`restore.js\` écrivait sur \`stdout\` des données consommées par un script appelant : j'ai gardé \`stdout\` pour celles-là et routé les logs vers \`stderr\`.\n`,
  '/home/moi/dev/csv-cleaner': `## Ce que j'ai fait\n\n- Ajouté le même \`src/logger.js\` (copie locale, ce dossier n'est pas un paquet partagé).\n- Remplacé les 6 \`console.log\` de \`clean.js\`.\n- Ajouté \`test/logger.test.js\`.\n\n## Question\n\nLes deux outils dupliquent maintenant le logger. Si tu veux, je peux extraire un petit paquet commun — dis-moi où le placer.\n`,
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
      }, out: `## Ce que j'ai fait\n\n- Ajouté \`src/logger.js\` avec les quatre niveaux.\n- Remplacé les \`console.log\` de \`backup.js\`.\n\n## Reste à faire\n\n\`restore.js\` n'est pas traité : ses sorties sont lues par un script appelant, je préfère une consigne avant d'y toucher.\n` },
    { kind: 'followup', favori: true, titre: 'stdout gardé pour les données', prompt: 'Les sorties de restore.js sont consommées par un script appelant : garde stdout pour ces données-là et route les logs vers stderr.', jours: 2.2,
      fichiers: {
        'restore.js': "'use strict';\nconst { log } = require('./src/logger');\n\nfunction restaurer(archive) {\n  log('info', `restauration de ${archive}`);\n  // Les DONNÉES restent sur stdout : un script appelant les consomme.\n  process.stdout.write(JSON.stringify({ archive, ok: true }) + '\\n');\n}\n\nmodule.exports = { restaurer };\n",
      }, out: `## Ce que j'ai fait\n\n- \`restore.js\` : logs vers \`stderr\`, données utiles laissées sur \`stdout\`.\n- Vérifié les 14 appels remplacés.\n` },
    { kind: 'followup', prompt: 'Ajoute un test par cas : format, niveaux, filtrage, sortie stderr.', jours: 2,
      fichiers: {
        'test/logger.test.js': "'use strict';\nconst test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { log, NIVEAUX } = require('../src/logger');\n\ntest('les quatre niveaux sont acceptés', () => {\n  for (const n of NIVEAUX) assert.doesNotThrow(() => log(n, 'coucou'));\n});\n\ntest('un niveau inconnu est refusé', () => {\n  assert.throws(() => log('verbeux', 'x'), /niveau inconnu/);\n});\n",
      } },
  ],
  '/home/moi/dev/csv-cleaner': [
    { kind: 'run', prompt: lt1prompt, jours: 2.4, out: `## Ce que j'ai fait\n\n- Ajouté \`src/logger.js\` (copie locale).\n- Remplacé les 6 \`console.log\` de \`clean.js\`.\n`,
      fichiers: {
        'src/logger.js': "'use strict';\n\nfunction log(niveau, message) {\n  process.stderr.write(`${new Date().toISOString()} ${niveau.toUpperCase()} ${message}\\n`);\n}\n\nmodule.exports = { log };\n",
        'clean.js': "'use strict';\nconst { log } = require('./src/logger');\n\nfunction nettoyer(lignes) {\n  log('info', `${lignes.length} lignes à nettoyer`);\n  return lignes.map((l) => l.trim()).filter(Boolean);\n}\n\nmodule.exports = { nettoyer };\n",
      } },
    { kind: 'followup', prompt: 'Ajoute aussi un test du logger, comme dans backup-tool.', jours: 2,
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
  .run('Passe ces scripts en ES modules et remplace les require() restants.', 'new', at(0.4), at(0.4));
db.prepare('INSERT INTO local_task_dir (task_id, path, status, updated_at) VALUES (?,?,?,?)')
  .run(lt0.lastInsertRowid, '/home/moi/dev/scripts', 'new', at(0.4));
/* Codage hors dépôt dont UN SUIVI A ÉCHOUÉ dans un dossier : l'agent a fait sa passe, le push a été refusé.
   La ligne du dossier en erreur propose « Rejouer le suivi » (sa consigne au survol) et garde « Envoyer un
   suivi », prérempli de cette consigne ; l'autre dossier, traité, porte un suivi ENREGISTRÉ pour plus tard, que la
   carte propose d'envoyer (« Envoyer les suivis enregistrés (1) »). */
{
  const lt = db.prepare('INSERT INTO local_task (prompt, label, status, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run('Passe les deux scripts de purge en PHP 8.4 et mets à jour leur Dockerfile.', 'Purges en PHP 8.4', 'error', at(0.2), at(0.2));
  const dossiers = [
    ['/home/moi/dev/purge-comptes', 'done', null, null, 'Ajoute un test de la purge sur une base vide.'],
    ['/home/moi/dev/purge-journaux', 'error', 'git push : la connexion TLS au serveur a été refusée (certificat inconnu)',
      'Garde aussi la compatibilité PHP 8.3 dans le Dockerfile.'],
  ];
  for (const [p, statut, erreur, suivi, enregistre] of dossiers) {
    const info = db.prepare('INSERT INTO local_task_dir (task_id, path, status, last_error, followup_failed, followup_draft, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(lt.lastInsertRowid, p, statut, erreur, suivi, enregistre || null, at(0.2));
    const dir = ensureDir(path.join(TASKS_DIR, 'local', String(lt.lastInsertRowid), String(info.lastInsertRowid)));
    const out = path.join(dir, 'output.md');
    fs.writeFileSync(out, '## Ce que j’ai fait\n\n- Image passée en `php:8.4-cli`.\n- Paramètres implicitement nullables rendus explicites.\n', 'utf8');
    db.prepare('UPDATE local_task_dir SET output_path = ?, session_key = ?, session_backend = ? WHERE id = ?')
      .run(out, `demo-local-${info.lastInsertRowid}`, 'claude', info.lastInsertRowid);
  }
}
/* Codage hors dépôt « PLANIFIER D'ABORD » : la première passe a rendu le plan du dossier, qui attend son
   approbation. La ligne du dossier propose « Lire le plan », la remarque, « Régénérer le plan » et
   « Approuver et coder » ; la frise de la carte s'arrête sur l'étape Plan, à toi. */
{
  const lt = db.prepare('INSERT INTO local_task (prompt, label, status, plan_first, created_at, updated_at) VALUES (?,?,?,1,?,?)')
    .run('Ajoute un mode --dry-run au script de sauvegarde : il liste ce qu’il copierait, sans rien écrire.', 'Sauvegarde à blanc', 'planned', at(0.3), at(0.3));
  const dir = db.prepare('INSERT INTO local_task_dir (task_id, path, status, updated_at) VALUES (?,?,?,?)')
    .run(lt.lastInsertRowid, '/home/moi/dev/scripts', 'planned', at(0.3));
  const sortie = ensureDir(path.join(TASKS_DIR, 'local', String(lt.lastInsertRowid), String(dir.lastInsertRowid)));
  const f = path.join(sortie, 'output-v1.md');
  fs.writeFileSync(f, ['# Plan — sauvegarde à blanc', '',
    '1. `backup.sh` : lire une option `--dry-run` (ou `-n`) au début, dans la boucle des arguments existante.',
    '2. Remplacer chaque `cp` et `rsync` par une fonction `copier()` qui, à blanc, affiche `would copy <src> → <dst>` au lieu de copier.',
    '3. `README.md` : documenter l’option, avec un exemple.', '',
    '**Risque** : `rsync --delete` supprime aussi ; à blanc, je passe `--dry-run` à rsync plutôt que de le sauter, pour lister les suppressions.', '',
    '**Question** : faut-il un code de sortie différent quand il y aurait quelque chose à copier ?'].join('\n'), 'utf8');
  db.prepare('UPDATE local_task_dir SET output_path = ? WHERE id = ?').run(f, dir.lastInsertRowid);
  db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at) VALUES ('local',?,?,1,'plan',?,?,?)`)
    .run(lt.lastInsertRowid, dir.lastInsertRowid, 'Rédige un plan d’implémentation pour : mode --dry-run du script de sauvegarde.', f, at(0.3));
}
/* Codage hors dépôt AVEC UNE BRANCHE : le dossier est un dépôt git (`boutique-api`), la session y a créé
   sa branche, commité, poussé, et la merge request s'est ouverte parce que son remote est un dépôt connu.
   C'est la carte qui montre la branche, l'état du commit et le lien de la MR sur chaque dossier. */
{
  const lt = db.prepare(`INSERT INTO local_task (prompt, label, status, branch, auto_push, create_mr, created_at, updated_at)
    VALUES (?,?,?,?,1,1,?,?)`)
    .run('Ajoute la pagination à GET /orders (limit/offset) et un test de bout en bout.', 'Pagination des commandes', 'done',
      'feature/orders-pagination', at(1.2), at(1.2));
  // Depuis mergée sur la forge : la ligne du dossier le dit (« mergée »).
  const dir = db.prepare(`INSERT INTO local_task_dir (task_id, path, status, branch, base_branch, git_status, mr_iid, mr_url, mr_merged, updated_at)
    VALUES (?,?,?,?,?,?,?,?,1,?)`)
    .run(lt.lastInsertRowid, '/home/moi/dev/boutique-api', 'done', 'feature/orders-pagination', 'main', 'pushed', 312,
      'https://gitlab.demo/groupe/boutique-api/-/merge_requests/312', at(1.2));
  const sortie = ensureDir(path.join(TASKS_DIR, 'local', String(lt.lastInsertRowid), String(dir.lastInsertRowid)));
  fs.writeFileSync(path.join(sortie, 'output.md'),
    '## Ce que j\'ai fait\n\n- `GET /orders` accepte `limit` (50 par défaut, 200 max) et `offset`.\n- Test de bout en bout ajouté.\n- Branche `feature/orders-pagination` commitée et poussée ; merge request !312 ouverte.\n', 'utf8');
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
    fs.writeFileSync(md, `# ${prompt}\n\n> Question libre du ${new Date().toLocaleDateString('fr-FR')}\n\n---\n\n${reponse}`, 'utf8');
    db.prepare('UPDATE question SET md_path = ? WHERE id = ?').run(md, id);
    return id;
  };

  poser({
    label: 'Concurrence',
    prompt: 'Quelles différences entre un mutex et un sémaphore, et lequel choisir pour limiter à 5 appels simultanés sortants ?',
    status: 'done', jours: 0.6,
    reponse: '## En deux mots\n\nUn **mutex** protège une ressource : un seul détenteur à la fois, et c\'est celui qui '
      + 'a pris qui rend. Un **sémaphore** compte des jetons : il en distribue N, et n\'importe qui peut en rendre un.\n\n'
      + '## Pour ton cas\n\nLimiter à cinq appels sortants simultanés, c\'est **compter des places**, pas protéger une '
      + 'ressource unique : c\'est un sémaphore à 5 jetons.\n\n> ⚠️ Le piège classique : libérer le jeton dans un `finally`. '
      + 'Sans ça, une exception fuit une place, et au bout de cinq erreurs le service se bloque définitivement.\n',
    suivi: 'Et comment on teste qu’aucune place ne fuit ?',
  });
  poser({
    label: 'Architecture',
    prompt: 'Explique le théorème CAP avec un exemple concret, et ce que « choisir AP » implique au quotidien.',
    status: 'done', jours: 2,
    reponse: '## Le théorème\n\nEn cas de **partition réseau**, il faut choisir : rester **cohérent** (refuser de répondre) '
      + 'ou rester **disponible** (répondre avec une donnée peut-être périmée). Hors partition, la question ne se pose pas.\n\n'
      + '## Choisir AP, concrètement\n\nLe panier d\'un utilisateur reste modifiable pendant l\'incident, et deux versions '
      + 'divergentes devront être **réconciliées** ensuite. C\'est un choix de produit avant d\'être un choix technique : '
      + 'quelqu\'un doit décider ce qui gagne quand les deux paniers se contredisent.\n',
  });
  poser({
    prompt: 'Quelles questions poser en entretien pour évaluer quelqu’un sur l’observabilité ?',
    status: 'new', jours: 0.2,
  });
}

const lt2 = db.prepare('INSERT INTO local_task (prompt, status, last_error, created_at, updated_at) VALUES (?,?,?,?,?)')
  .run('Convertis ce petit script Python en module réutilisable avec des tests pytest.', 'error', 'Le dossier n’a pas pu être traité (agent indisponible en démo).', at(1.2), at(1.2));
db.prepare('INSERT INTO local_task_dir (task_id, path, status, last_error, updated_at) VALUES (?,?,?,?,?)')
  .run(lt2.lastInsertRowid, '/home/moi/dev/legacy-report', 'error', 'agent indisponible', at(1.2));

// ---------- commentaires (comment_log : mr_id, body, sent_at) ----------
const someMr = db.prepare("SELECT id FROM mr WHERE status IN ('reviewed','done') LIMIT 1").get();
if (someMr) {
  db.prepare('INSERT INTO comment_log (mr_id, body, sent_at) VALUES (?, ?, ?)').run(someMr.id, 'Merci, LGTM après le point 2.', at(3));
  db.prepare('INSERT INTO comment_log (mr_id, body, sent_at) VALUES (?, ?, ?)').run(someMr.id, 'Bien vu pour la validation MIME.', at(2));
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
      'L’arrondi est fait ligne par ligne : sur un gros panier, les centimes s’accumulent. Arrondis le total, pas chaque ligne.', at(2), at(2));
    ins.run(mrPaiement.id, 'src/checkout/tunnel.js', 12,
      'Cette erreur réseau devient un message générique : on perd la cause, et un paiement déjà encaissé se rejouerait.', at(2), at(2));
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
  .run('PROJ-1390', 'Migrer les logs vers le nouveau format JSON', 'À faire', 'new', at(4), at(0.2),
    'bloque la migration de la facturation — prévenir Sofia dès que c’est en revue');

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
  .run('PROJ-1408', 'Ajouter le paiement en 3× sans frais', 'En revue', 'indeterminate', at(11), at(0.2),
    'dépend du tunnel refondu par !216.\nÀ replanifier si la recette de vendredi glisse.');

/* ---------- vérification objective (plan_add_verify.md §12) ----------
   L'histoire qu'on montre est celle qui donne son sens à la fonctionnalité : deux merge
   requests de dépôts différents qui ne valent qu'ensemble, un premier verdict ROUGE avec les
   tests nommés, puis un second VERT après correction. Un écran vide n'aurait rien dit. */
/* Le vérificateur d'INTÉGRATION : la même liste de commandes rejouée dans deux dépôts, pour
   les merge requests qui ne valent qu'ensemble. */
const verifierId = db.prepare(`INSERT INTO verifier
  (name, kind, command, timeout_s, run_base, comment_on_forge, parse_tap, created_at)
  VALUES (?, 'commands', '', ?,?,?,1,?)`).run('integ (démo)', 900, 1, 0, at(20)).lastInsertRowid;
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
  VALUES (?,?,'',?,?,?,1,1,?,?,1,?)`).run('tests front (démo)', 'commands', 600, 1, 1,
  '{verdict}\n\n{tests}\n\n{commandes}\n\n{commits}\n\n{mentions}\n\n_Vérification automatique du {date} à {heure} — relancez-la depuis Mergerie._',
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
  .run('Connexion + endpoint santé', 'mr', at(2)).lastInsertRowid;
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
  verifierId, 'integ (démo)', lotId, 'Connexion + endpoint santé', verdict,
  JSON.stringify(ciblesLot),
  JSON.stringify({ version: 1, status: 'pass', total: 218 }),
  JSON.stringify(head), JSON.stringify(imputable), quand, quand, quand);

/* D'abord l'échec, avec des messages qu'on pourrait vraiment lire dans une suite de tests…  */
semerVerification(at(1.4), 'verified_fail', [
  { test: 'connexion › jeton expiré', message: 'attendu 401, reçu 500', log_excerpt: 'AuthController.login\n  TypeError: cannot read property "exp" of undefined' },
  { test: 'santé › readiness quand la base est absente', message: 'attendu « degraded », reçu « ok »' },
], { version: 1, status: 'fail', total: 218, duration_ms: 96000, failed: [
  { test: 'connexion › jeton expiré', message: 'attendu 401, reçu 500' },
  { test: 'santé › readiness quand la base est absente', message: 'attendu « degraded », reçu « ok »' },
] });
// …puis le vert qui suit la correction : c'est cette séquence qui rend la fonctionnalité lisible.
semerVerification(at(0.3), 'verified_pass', [], { version: 1, status: 'pass', total: 218, duration_ms: 91000 });

/* Un verdict ROUGE encore d'actualité, sur une MR hors du lot et avec le vérificateur
   « commandes » : c'est lui qui montre le déroulé commande par commande et le bouton
   « Corriger ». Le lot, lui, raconte l'histoire échec → correction → vert, et finit donc au
   vert : sans cette troisième vérification, aucun écran ne montrerait un rouge courant. */
const mrRouge = mrsAtraiter.find((m) => m.project === 'groupe/batch-jobs');
const echecsCmd = [
  { test: 'export › reprend après une coupure réseau', message: 'attendu 3 tentatives, reçu 1',
    log_excerpt: 'nightlyExport.js:88\n  AssertionError [ERR_ASSERTION]: 1 !== 3' },
];
db.prepare(`INSERT INTO verification
  (verifier_id, verifier_name, lot_id, lot_name, status, verdict, targets_json, base_run_json,
   head_run_json, imputable_json, started_at, finished_at, created_at)
  VALUES (?,?,NULL,NULL,'done','verified_fail',?,?,?,?,?,?,?)`).run(
  cmdId, 'tests front (démo)',
  JSON.stringify([{ repo_id: repoIds['groupe/batch-jobs'], mr_id: mrRouge.id, head_sha: mrRouge.sha,
    base_sha: 'b' + require('crypto').randomBytes(19).toString('hex'),
    branch: mrRouge.source_branch, mode: 'worktree' }]),
  JSON.stringify({ version: 1, status: 'pass', total: 96,
    commands: [{ command: 'npm ci', code: 0, duration_ms: 39000, output_tail: 'ajout de 384 paquets en 39 s' },
      { command: 'npm test', code: 0, duration_ms: 51000, output_tail: '# pass 96\n# fail 0' }] }),
  JSON.stringify({ version: 1, status: 'fail', total: 96, duration_ms: 94000,
    failed: echecsCmd, detail_source: 'tap', detail_partiel: false, incoherence: false,
    /* A25 — les cinq plus lents, tels que la sortie du runner les donne (`# time=`). Sans eux,
       la démo ne montrerait pas que la donnée existe — et un test lent est presque toujours
       VERT, ce qui est exactement la raison pour laquelle personne ne le voit. */
    slowest: [
      { test: 'export › rejoue un mois complet', ms: 18450 },
      { test: 'export › écrit le fichier', ms: 9120 },
      { test: 'import › lit un CSV de 200 Mo', ms: 4310 },
      { test: 'export › reprend après une coupure réseau', ms: 880 },
      { test: 'santé › ping', ms: 12.4 },
    ],
    commands: [{ command: 'npm ci', code: 0, duration_ms: 40000, output_tail: 'ajout de 384 paquets en 40 s' },
      { command: 'npm test', code: 1, duration_ms: 54000,
        output_tail: 'TAP version 13\nok 1 - export › écrit le fichier\nnot ok 2 - export › reprend après une coupure réseau\n# fail 1' }] }),
  JSON.stringify(echecsCmd), at(0.15), at(0.15), at(0.15));

/* A26 — UN TEST INSTABLE, pour que la démo le montre. Deux runs sur le MÊME code : le premier
   trouve deux tests rouges, le second un seul. Celui qui a été vert une fois sans que rien
   n'ait bougé est instable — et le rapport le dit à côté de son nom. Les lignes à `test` NULL
   sont les runs eux-mêmes : sans elles, un run tout vert ne laisserait aucune trace. */
{
  const vRouge = db.prepare("SELECT id FROM verification WHERE verifier_name = 'tests front (démo)' ORDER BY id DESC LIMIT 1").get();
  const cle = `${repoIds['groupe/batch-jobs']}:${String(mrRouge.sha).slice(0, 12)}`;
  const ins = db.prepare(`INSERT INTO verify_run_test (verification_id, verifier_id, targets_key, test, created_at)
    VALUES (?,?,?,?,?)`);
  /* Un run PRÉCÉDENT sur le même code où « reprend après une coupure réseau » était VERT : il
     est donc rouge AUJOURD'HUI sans que rien n'ait bougé — c'est la définition d'un test
     instable, et c'est bien lui qu'on veut voir marqué sur le rapport courant. */
  ins.run(vRouge.id, cmdId, cle, null, at(0.9));
  ins.run(vRouge.id, cmdId, cle, 'export › écrit le fichier', at(0.9));
  // Le run courant : « reprend après une coupure réseau » est rouge.
  ins.run(vRouge.id, cmdId, cle, null, at(0.15));
  ins.run(vRouge.id, cmdId, cle, 'export › reprend après une coupure réseau', at(0.15));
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
  { project: 'groupe/api-core', title: 'Paiement 3× : intégration du partenaire de paiement',
    changed: ['src/payment/provider.js', 'src/payment/schedule.js'], summary: 'branche le partenaire de paiement en trois fois' },
  { project: 'groupe/orders-service', title: 'Paiement 3× : éligibilité des commandes > 100 €',
    changed: ['src/orders/eligibility.js'], summary: 'ouvre le paiement fractionné aux commandes éligibles' },
  { project: 'groupe/webapp-front', title: 'Paiement 3× : échéancier affiché avant validation',
    changed: ['src/checkout/Schedule.jsx', 'src/i18n/fr.json'], summary: 'affiche l’échéancier avant de valider' },
  { project: 'groupe/notif-service', title: 'Paiement 3× : e-mail de confirmation de l’échéancier',
    changed: ['src/templates/schedule.html', 'src/sender/notify.js'], summary: 'confirme l’échéancier par e-mail' },
  { project: 'groupe/batch-jobs', title: 'Paiement 3× : relance des échéances impayées',
    changed: ['jobs/dunning.js'], summary: 'relance les échéances non honorées' },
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
  VALUES (?, 'commands', '', ?,?,?,1,?)`).run('intégration paiement (démo)', 1200, 1, 1, at(6)).lastInsertRowid;
for (const m of P3X) {
  db.prepare("INSERT INTO verifier_repo (verifier_id, repo_id, mode, workdir, checkout_allowed) VALUES (?,?,'worktree',NULL,0)")
    .run(p3xVerifId, repoIds[m.project]);
}
['npm ci', 'npm run test:integ -- --tag paiement-3x'].forEach((c, i) => {
  db.prepare('INSERT INTO verifier_command (verifier_id, position, command) VALUES (?,?,?)').run(p3xVerifId, i, c);
});

const lotP3x = db.prepare('INSERT INTO lot (name, kind, created_at) VALUES (?,?,?)')
  .run('Paiement en 3× — tunnel complet', 'mr', at(0.5)).lastInsertRowid;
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
  p3xVerifId, 'intégration paiement (démo)', lotP3x, 'Paiement en 3× — tunnel complet',
  JSON.stringify(ciblesP3x),
  JSON.stringify({ version: 1, status: 'pass', total: 444, duration_ms: 128000,
    commands: [{ command: 'npm ci', code: 0, duration_ms: 41000, output_tail: 'ajout de 512 paquets en 41 s' },
      { command: 'npm run test:integ -- --tag paiement-3x', code: 0, duration_ms: 87000, output_tail: '# pass 444\n# fail 0' }] }),
  JSON.stringify({ version: 1, status: 'pass', total: 452, duration_ms: 131000, failed: [],
    commands: [{ command: 'npm ci', code: 0, duration_ms: 42000, output_tail: 'ajout de 512 paquets en 42 s' },
      { command: 'npm run test:integ -- --tag paiement-3x', code: 0, duration_ms: 89000, output_tail: '# pass 452\n# fail 0' }] }),
  JSON.stringify([]), at(0.3515), at(0.35), at(0.35));

/* La session de codage qui a produit les cinq branches : un prompt, cinq projets, cinq MR. */
const tP3x = db.prepare(`INSERT INTO task
  (repo_id, prompt, label, branch, base_branch, status, kind, auto_push, created_at, updated_at)
  VALUES (?,?,?,?,?,?,?,1,?,?)`).run(
  repoIds['groupe/api-core'],
  'PROJ-1408 — Ajoute le paiement en 3× sans frais pour les commandes de plus de 100 € : '
  + 'intègre le partenaire de paiement, calcule l’échéancier côté serveur et affiche-le AVANT '
  + 'la validation de la commande. Même contrat d’échéancier partout, un test couvre le calcul, '
  + 'et rien ne change pour les commandes en dessous du seuil.',
  'Paiement en 3× — tunnel complet', P3X_BRANCHE, 'main', 'pushed', 'code', at(0.55), at(0.5));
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
      .run('Renomme instalments en installments partout, y compris dans le contrat.', tP3x.lastInsertRowid, repoIds[premier.project]);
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
    .run('Recette du vendredi', JSON.stringify(cibles), JSON.stringify([verifierId, cmdId, p3xVerifId]), at(3), at(3)).lastInsertRowid;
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
    { vid: verifierId, nom: 'integ (démo)', verdict: 'verified_pass', cibles: [api, front] },
    { vid: cmdId, nom: 'tests front (démo)', verdict: 'verified_pass', cibles: [front, batch] },
    { vid: p3xVerifId, nom: 'intégration paiement (démo)', verdict: 'verified_pass', cibles: [api, front, batch] },
  ]);
  lancement(at(0.2), [
    { vid: verifierId, nom: 'integ (démo)', verdict: 'verified_pass', cibles: [api, front] },
    { vid: cmdId, nom: 'tests front (démo)', verdict: 'verified_fail', cibles: [front, batch],
      echecs: [{ test: 'panier › total avec remise', message: 'attendu 90, reçu 100' }] },
    { vid: p3xVerifId, nom: 'intégration paiement (démo)' },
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
    const id = verif(null, vid, nom, verdict, [{ ...api, branch: ref }], quand, verdict === 'verified_pass' ? [] : [{ test: 'migration › colonne metrics', message: 'table absente sur main' }]);
    db.prepare('UPDATE verification SET chaine_id = ? WHERE id = ?').run(chaineId, id);
    return { verification_id: id, sig: '', at: quand };
  };
  const etapes = [
    { verifier_id: verifierId, verifier_name: 'integ (démo)', erreur: null,
      base: { depuis: 0, runs: [enChaine(verifierId, 'integ (démo)', 'verified_pass', 'main', at(3.95))] },
      head: { depuis: 0, runs: [enChaine(verifierId, 'integ (démo)', 'verified_pass', 'ai/metrics-endpoint', at(3.94))] } },
    { verifier_id: cmdId, verifier_name: 'tests front (démo)', erreur: null,
      base: { depuis: 0, runs: [enChaine(cmdId, 'tests front (démo)', 'verified_fail', 'main', at(3.93)), enChaine(cmdId, 'tests front (démo)', 'verified_fail', 'main', at(3.92))] },
      head: { depuis: 0, runs: [] } },
    /* Le troisième : rouge deux fois sur la BRANCHE ; la session qui a écrit le code a diagnostiqué —
       l'environnement, pas la branche —, la carte montre sa conclusion et sa preuve. */
    { verifier_id: p3xVerifId, verifier_name: 'intégration paiement (démo)', erreur: null,
      base: { depuis: 0, runs: [enChaine(p3xVerifId, 'intégration paiement (démo)', 'verified_pass', 'main', at(3.91))] },
      head: { depuis: 0, runs: [enChaine(p3xVerifId, 'intégration paiement (démo)', 'verified_fail', 'ai/metrics-endpoint', at(3.9)),
        enChaine(p3xVerifId, 'intégration paiement (démo)', 'verified_fail', 'ai/metrics-endpoint', at(3.89))] },
      diag: { rounds: 1, en_cours: null, dernier: { cause: 'environnement', sig: '', at: at(3.85),
        preuve: 'Le scénario échoue sur un délai de connexion au bac à sable de paiement ; la branche ne touche pas ce client.' } } },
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
    const demande = 'Mets en cache la grille tarifaire (5 min) et invalide-la à chaque import.';
    const lt = db.prepare(`INSERT INTO local_task (prompt, label, status, branch, auto_push, verify_chain, created_at, updated_at, finished_at)
      VALUES (?,?,?,?,1,?,?,?,?)`).run(demande, 'Cache des tarifs', 'done', branche, JSON.stringify([verifierId]), at(0.9), at(0.9), at(0.9)).lastInsertRowid;
    // Le dossier est resté au SHA qu'il a poussé ; la chaîne a poussé une correction depuis : la carte dit « à récupérer ».
    db.prepare(`INSERT INTO local_task_dir (task_id, path, status, branch, base_branch, git_status, commit_sha, repo_id, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(lt, '/home/moi/dev/api-core', 'done', branche, 'main', 'pushed', 'c4ce7a1', repoIds['groupe/api-core'], at(0.9));
    const val = db.prepare(`INSERT INTO task (repo_id, prompt, label, branch, base_branch, status, kind, verify_chain, auto_push, local_task_id, created_at, updated_at)
      VALUES (?,?,?,?,?,'pushed','code',?,1,?,?,?)`).run(repoIds['groupe/api-core'], demande, 'Validation · Cache des tarifs', branche, 'main',
      JSON.stringify([verifierId]), lt, at(0.89), at(0.89)).lastInsertRowid;
    db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at)
      VALUES (?,?,?,?,'pushed',?,?)`).run(val, repoIds['groupe/api-core'], branche, 'main', 'd9e1b07', at(0.89));
    const cid = db.prepare('INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?,?,?,?,?)')
      .run(val, '[]', 'passed', at(0.88), at(0.85)).lastInsertRowid;
    const run = (ref, quand) => {
      const id = verif(null, verifierId, 'integ (démo)', 'verified_pass', [{ ...api, branch: ref }], quand);
      db.prepare('UPDATE verification SET chaine_id = ? WHERE id = ?').run(cid, id);
      return { verification_id: id, sig: `${repoIds['groupe/api-core']}:d9e1b07`, at: quand };
    };
    db.prepare('UPDATE verif_chaine SET steps_json = ? WHERE id = ?').run(JSON.stringify([{ verifier_id: verifierId, verifier_name: 'integ (démo)', erreur: null,
      base: { depuis: 0, runs: [run('main', at(0.87))] }, head: { depuis: 0, runs: [run(branche, at(0.86))] } }]), cid);
  }

  /* « PRÊT À LANCER » : une session de la journée enregistrée sans être lancée — ticket PROJ-1421, dépôt saisi
     dans la fenêtre, chaîne reprise du modèle. Le cockpit la propose avec Lancer, Éditer, Supprimer. */
  const pret = db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, label, jira_key, verify_chain, auto_push, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`).run(repoIds['groupe/api-core'], 'Contexte du ticket PROJ-1421\n\n---\n\nCorrige la déconnexion après 30 minutes de session.',
    'feature/PROJ-1421-deconnexion', 'main', 'new', 'code', 'PROJ-1421 Déconnexion après 30 min', 'PROJ-1421', JSON.stringify([verifierId, cmdId]), at(0.1), at(0.1)).lastInsertRowid;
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
      VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(repoIds['groupe/batch-jobs'], 'Corrige le timeout de l’export nocturne.', 'hotfix/export-timeout', 'main', 'needs_input', 'code',
      'PROJ-1430 Timeout export nocturne', 'PROJ-1430', JSON.stringify([verifierId, cmdId]), JSON.stringify({ verifier_id: verifierId, skill: null }), at(0.08), at(0.01)).lastInsertRowid;
    db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, mr_iid, mr_url, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(conv, repoIds['groupe/batch-jobs'], 'hotfix/export-timeout', 'main', 'needs_input', 'b7e1c0d', mrHotfix.iid, mrHotfix.web_url, at(0.05));
    // La question est posée depuis un quart d'heure : la frise dit « à toi · depuis 14 min ».
    db.prepare(`INSERT INTO convergence_run (mr_id, status, threshold, max_passes, passes_done, start_note, best_note, phase, phase_at, notes_json, message, started_at, finished_at)
      VALUES (?, 'needs_input', 8, 3, 2, 5.1, 7.2, 'fix', ?, '[5.1,6.4,7.2]', ?, ?, ?)`).run(mrHotfix.id, at(0.01), 'En attente de tes réponses.', at(0.04), at(0.01));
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
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(api, 'Contexte du ticket PROJ-1433\n\n---\n\nAjoute l’export CSV des factures du mois.', BR, 'main', 'pushed', 'code',
    'PROJ-1433 Export CSV des factures', 'PROJ-1433', JSON.stringify([verifierId, cmdId]),
    JSON.stringify({ actif: true, attendu: 'Un export de 3 factures produit un CSV de 4 lignes (en-tête compris),\nmontants au format 1 234,56 et dates au format JJ/MM/AAAA.', attendu_source: 'jira' }),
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
    { verifier_id: verifierId, verifier_name: 'integ (démo)', erreur: null, base: cote(verifierId, 'integ (démo)', at(0.05), 'main', ''), head: cote(verifierId, 'integ (démo)', at(0.045), shaCode, sigChaine) },
    { verifier_id: cmdId, verifier_name: 'tests front (démo)', erreur: null, base: cote(cmdId, 'tests front (démo)', at(0.044), 'main', ''), head: cote(cmdId, 'tests front (démo)', at(0.04), shaCode, sigChaine) },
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
      [verifierId]: { runs: [{ verification_id: lancement(verifierId, 'integ (démo)', at(0.025), shaTests), sig: sigRejeu, at: at(0.025) }], depuis: 0 },
      [cmdId]: { runs: [{ verification_id: lancement(cmdId, 'tests front (démo)', at(0.022), shaTests), sig: sigRejeu, at: at(0.022) }], depuis: 0 },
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
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(api, 'Corrige l’arrondi de la TVA sur les lignes à quantité décimale.', BR, 'main', 'pushed', 'code',
    'PROJ-1437 Arrondi de la TVA', 'PROJ-1437', JSON.stringify([verifierId]),
    JSON.stringify({ actif: true, attendu: 'Une ligne de 2,5 × 3,99 € donne une TVA de 1,99 €, pas 2,00 €.', attendu_source: 'saisi' }),
    at(0.04), at(0.015)).lastInsertRowid;
  db.prepare('INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, commit_sha, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(tId, api, BR, 'main', 'pushed', sha, at(0.03));
  const chaineId = db.prepare('INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(tId, '[]', 'attention', at(0.03), at(0.015)).lastInsertRowid;
  const run = (ref, quand, sig) => {
    const id = db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, verdict, targets_json, started_at, finished_at, created_at, chaine_id)
      VALUES (?,?, 'done', 'verified_pass', ?, ?, ?, ?, ?)`).run(verifierId, 'integ (démo)', JSON.stringify([{ repo_id: api, mr_id: null, head_sha: ref, base_sha: null, branch: BR, mode: 'worktree' }]),
      quand, quand, quand, chaineId).lastInsertRowid;
    return { runs: [{ verification_id: id, sig, at: quand }], depuis: 0 };
  };
  const sig = `${api}:${sha}`;
  const etapes = [{ verifier_id: verifierId, verifier_name: 'integ (démo)', erreur: null, base: run('main', at(0.028), ''), head: run(sha, at(0.025), sig) }];
  const scenario = {
    prepare: false, ecrit: true, a_rejouer: false, final: null, a_confirmer: true, corrections: 0, code_modifie: [], depots: [],
    sig_chaine: sig, sigs_etape: [sig],
    couvert: { par: [{ project: 'groupe/api-core', repo_id: api, chemin: 'tests/facturation/tva.test.js', inchange: true }],
      raison: 'tva.test.js vérifie déjà l’arrondi au centime de chaque ligne (« arrondit au centime le plus proche »).' },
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
  insPage.run('Points à aborder au daily',
    ['- Relancer le PSP sur le retry : la session IA attend une réponse.',
      `- Reparler de !${mrHealth.iid} — la sonde de santé change le readiness du déploiement.`,
      '- PROJ-1390 bloque la facturation ; Sofia doit être prévenue dès la revue.',
      `- La validation des webhooks (!${mrCitee.iid}) reste à trancher : on garde le schéma strict ?`,
      '',
      '## À ne pas oublier',
      'Le point archi de jeudi porte sur le cache : préparer deux chiffres.'].join('\n'),
    1, at(3), at(0.2));
  /* Une page AVEC UNE CAPTURE : coller une image est un geste de l'onglet Notes, et sans un
     exemple semé la démo ne montrerait qu'un éditeur de texte. L'image est fabriquée ici même
     (un PNG uni, quelques dizaines d'octets) : pas de binaire à versionner, et le fichier vit
     où l'application le range, `data/notes/<page>/`. */
  {
    const id = insPage.run('Bug du tunnel de paiement',
      ['Le total affiché à l’étape 3 ne correspond pas au panier — reproduit deux fois ce matin.',
        '',
        'Capture :',
        ''].join('\n'), 0, at(1), at(0.5)).lastInsertRowid;
    const dossier = ensureDir(path.join(DEMO_DIR, 'notes', String(id)));
    const fichier = path.join(dossier, 'img_1.png');
    fs.writeFileSync(fichier, pngUni(360, 120, [79, 156, 249]));
    const imgId = db.prepare('INSERT INTO note_image (page_id, path, created_at) VALUES (?,?,?)')
      .run(id, fichier, at(0.5)).lastInsertRowid;
    db.prepare('UPDATE note_page SET content = content || ? WHERE id = ?')
      .run(`![capture](/api/notes/${id}/images/${imgId})\n`, id);
  }
  insPage.run('Notes migration TypeORM',
    ['Bilan de l’essai de la semaine dernière.',
      '',
      '| étape | état |',
      '|---|---|',
      '| entités | fait |',
      '| relations | en cours |',
      '| migrations | à faire |',
      '',
      '`repository.find()` remplace les requêtes brutes ; attention au N+1 sur les relations.',
      '',
      `Suite dans !${mrHealth.iid}, ticket PROJ-833.`].join('\n'),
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
  todo({ title: 'Décider du format de log avant le point archi', priority: 'high', created_at: at(5) });
  /* Échéance DÉPASSÉE : au chargement de la démo, le rappel part vraiment. C'est inoffensif
     et ça montre la fonctionnalité mieux que n'importe quelle capture d'écran. */
  todo({ title: 'Relancer la plateforme sur le quota Redis', priority: 'high',
    note: 'sans réponse depuis mardi', due_at: at(0.05) });
  todo({ title: 'Vérifier la migration d’index avant le déploiement',
    due_at: new Date(Date.now() + 0.4 * day).toISOString() });
  // Liée à une MR : le lien vers l'objet suivi est cliquable depuis la liste.
  todo({ title: `Suivre !${mrHealth.iid} — sonde de santé`, link_kind: 'mr', link_ref: String(mrHealth.id),
    note: 'à merger avant la mise en prod de jeudi' });
  todo({ title: 'Relire la note de migration TypeORM', priority: 'low' });
  todo({ title: 'Repasser sur les libellés d’erreur du tunnel de paiement',
    priority: 'normal', created_at: at(2) });
  // Faite hier : elle reste barrée sept jours, on voit ce qu'on a fait cette semaine.
  todo({ title: 'Préparer les chiffres du cache catalogue', status: 'done', done_at: at(1), created_at: at(4) });
  // Archivée : le tiroir n'est pas vide, et rien n'a jamais été supprimé.
  todo({ title: 'Nettoyer les branches de l’ancien sprint', status: 'done',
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
  const notif = insAgent.run('Notifications', 'Où les notifications sont émises, par quel mécanisme, et comment on les teste.',
    'les notifications : émission, routage, types, configuration, tests', at(20), at(1)).lastInsertRowid;
  for (const projet of ['groupe/api-core', 'groupe/webapp-front']) insRepoAgent.run(notif, repoIds[projet]);
  const reposNotif = JSON.stringify([
    { repo_id: repoIds['groupe/api-core'], project: 'groupe/api-core', role: 'émission et routage', sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', paths: ['src/notify.js', 'src/templates/notifications'], unverified: ['src/notify-inexistant.js'] },
    { repo_id: repoIds['groupe/webapp-front'], project: 'groupe/webapp-front', role: 'affichage', sha: 'b2c3d4e5f60718293a4b5c6d7e8f901234567890', paths: ['src/components/Toast.jsx'], unverified: [] },
  ]);
  const corpsNotif = (v) => [`# Les notifications`, '## Périmètre',
    'Ce que le sujet couvre : l’émission, le routage et l’affichage. Ce qu’il ne couvre pas : les e-mails transactionnels.',
    '## Dépôts concernés',
    '- **groupe/api-core** — émission et routage — chemins clés : `src/notify.js`, `src/templates/notifications`',
    '- **groupe/webapp-front** — affichage — chemins clés : `src/components/Toast.jsx`',
    '## Points d’entrée', '- `src/notify.js` : `push(kind, payload)`.',
    '## Mécanismes', '- Un bus interne, écouté par un worker qui appelle le canal choisi.',
    '## Types / variantes', '- `queue_done`, `review_done`, `job_failed`, `session_done`.',
    '## Configuration', '- Les canaux actifs vivent dans la table `config`.',
    '## Tests', '- `test/unit-notify.test.js` couvre le routage, pas l’affichage.',
    '## Pièges', '- Le worker avale les erreurs de canal.',
    '## Non trouvé', '- `src/notify-inexistant.js` *(non vérifié)*',
    '## Notes de l’équipe',
    'Le canal Slack est désactivé depuis l’incident de mars — ne pas le rallumer sans prévenir l’astreinte.',
    v === 3 ? '## Ce qui a changé\nLe dossier des gabarits a été renommé ; deux types de notification se sont ajoutés.' : '',
  ].filter(Boolean).join('\n');
  insK.run(notif, 1, ecrireK(notif, 1, corpsNotif(1)), reposNotif, null, null, '[]', 'superseded', at(20), at(20));
  insK.run(notif, 2, ecrireK(notif, 2, corpsNotif(2)), reposNotif, null, null,
    JSON.stringify([{ task_id: 0, project: 'groupe/api-core', path: 'src/templates/notifications', note: 'le dossier a été renommé en src/notifications/templates', at: at(2) }]),
    'active', at(9), at(9));
  insK.run(notif, 3, ecrireK(notif, 3, corpsNotif(3)), reposNotif, null,
    'Dépôts ajoutés : aucun.\n2 chemins apparus.\nLe dossier des gabarits a été renommé.', '[]', 'pending', at(1), null);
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
  const bdd = insAgent.run('Accès base de données', 'Comment on parle à la base : connexions, migrations, transactions.',
    'l’accès à la base : connexions, migrations, transactions, jeux d’essai', at(12), at(12)).lastInsertRowid;
  insRepoAgent.run(bdd, repoIds['groupe/api-core']);
  insRepoAgent.run(bdd, repoIds['groupe/batch-jobs']);
  insK.run(bdd, 1, ecrireK(bdd, 1, [`# L’accès à la base`, '## Périmètre',
    'Ce que le sujet couvre : la connexion, les migrations et les transactions. Pas le schéma métier.',
    '## Dépôts concernés',
    '- **groupe/api-core** — connexion et transactions — chemins clés : `src/db.js`',
    '- **groupe/batch-jobs** — migrations — chemins clés : `db/migrations`',
    '## Points d’entrée', '- `src/db.js` ouvre un pool unique.',
    '## Mécanismes', '- Les migrations sont jouées au démarrage, jamais à la main.',
    '## Types / variantes', '## Configuration', '## Tests', '## Pièges', '## Non trouvé',
    '## Notes de l’équipe', ''].join('\n')),
    JSON.stringify([
      { repo_id: repoIds['groupe/api-core'], project: 'groupe/api-core', role: 'connexion', sha: 'c3d4e5f60718293a4b5c6d7e8f90123456789012', paths: ['src/db.js'], unverified: [] },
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
  const pageCarte = db.prepare(`INSERT INTO note_page (title, content, pinned, created_at, updated_at)
    VALUES (?,?,0,?,?)`).run('Documentaliste — sortie d’agent',
    ['> Écrit par l’agent « Documentaliste ».', '', '# Carte des services', '',
      '## groupe/api-core', '- **Rôle** : l’API métier.', '- **Expose** : HTTP + événements.',
      '', '## groupe/webapp-front', '- **Rôle** : l’interface web.', '',
      '## Qui appelle qui', '- groupe/webapp-front → groupe/api-core (HTTP)', '',
      /* Le diagramme que le prompt du documentaliste demande : c'est aussi la source du jeu
         « Qui appelle qui ? » du Live, qui lit ses flèches. */
      '```mermaid', 'flowchart LR',
      '  webapp[groupe/webapp-front] -->|REST| api[groupe/api-core]',
      '  api -->|REST| tarif[groupe/tarification]',
      '  api -->|événement| notif[groupe/notif-service]',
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
    WHERE title IN ('Documentaliste — sortie d’agent', 'Notes migration TypeORM')`).run();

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
  poserRun(doc, 'Mets à jour la carte des services.', 'Carte des services mise à jour : trois dépôts, deux flux.', 1, 'schedule');
  poserRun(enq, 'TypeError: cannot read property « items » of undefined\n  at CartSession.restore (src/cart/session.js:118)',
    ['# Où est ce code', '', '## Dépôt et fichier', '**groupe/api-core** — `src/cart/session.js:118`', '',
      '## Hypothèse de cause', 'Le TTL du cookie est plus court que celui de la session.', '',
      '<<<REPO', 'groupe/api-core | src/cart/session.js | 118', 'REPO>>>'].join('\n'), 2, 'manual');
  poserRun({ id: notif, name: 'Notifications' }, 'Comment ajouter un nouveau type de notification ?',
    'Il faut déclarer le type dans `src/notify.js` puis ajouter son gabarit.', 3, 'manual');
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
    { project: 'groupe/api-core', title: 'Quotas par organisation', branch: 'feat/PROJ-860-quotas', author: 'sofia', j: 8, changed: ['src/middleware/quota.js', 'src/dao/orgs.js'], summary: 'ajoute des quotas par organisation' },
    { project: 'groupe/api-core', title: 'Journal d’audit des exports', branch: 'feat/PROJ-871-audit', author: 'karim', j: 6, changed: ['src/audit.js'], summary: 'journalise chaque export' },
    { project: 'groupe/webapp-front', title: 'Tableau des commandes : tri serveur', branch: 'feat/PROJ-866-orders-sort', author: 'lina', j: 5, changed: ['src/pages/Orders.jsx'], summary: 'trie les commandes côté serveur' },
    { project: 'groupe/batch-jobs', title: 'Purge des exports de plus de 90 jours', branch: 'feat/PROJ-852-purge', author: 'noah', j: 2, changed: ['jobs/purgeExports.js'], summary: 'purge les vieux exports' },
  ];
  for (const n of nouvelles) {
    const mr = insertMr({ ...n, status: 'to_review' }, { date: at(n.j + 4), author: n.author });
    db.prepare('UPDATE mr SET closed_seen = 1, merged_at = ?, head_sha = current_sha, base_sha = ?, merge_commit_sha = ? WHERE id = ?').run(at(n.j), sha20(), sha20(), mr.id);
    item(n.project, 'mr_merged', mr.iid, n.author, n.title, at(n.j), { source_branch: n.branch, target_branch: 'main', web_url: `https://gitlab.demo/${n.project}/-/merge_requests/${mr.iid}`, bot: false }, mr.id);
  }
  // Deux arrivées (encore ouvertes, déjà dans la file « à traiter ») et une fermée sans merge.
  for (const m of mrsAtraiter.slice(0, 2)) item(m.project, 'mr_new', m.iid, m.author || 'lina', m.title, at(1.5), { source_branch: m.source_branch, target_branch: 'main', bot: false }, m.id);
  item('groupe/webapp-front', 'mr_closed', 299, 'karim', 'Essai de bundler, abandonné', at(4), { source_branch: 'spike/bundler', target_branch: 'main', bot: false });
  // Trois pushs directs : un hotfix de deux commits, un revert, un bot.
  const push = (repo, author, when, commits, extra) => item(repo, 'push', commits[commits.length - 1].sha, author, commits.map((c) => c.title).join(' · '), when,
    { branche: 'main', base_sha: sha20(), head_sha: commits[commits.length - 1].sha, author_email: `${author}@demo`, commits, revert: false, merge_manuel: false, bot: false, non_verifie: false, ...extra });
  push('groupe/api-core', 'karim', at(7), [{ sha: sha20(), title: 'hotfix: timeout on /health', date: at(7.01), author: 'karim' }, { sha: sha20(), title: 'bump version 2.3.1', date: at(7), author: 'karim' }], { stat: { files: 2, additions: 84, deletions: 12 } });
  push('groupe/api-core', 'lina', at(4), [{ sha: sha20(), title: 'Revert "feat: cache Redis sur le catalogue"', date: at(4), author: 'lina' }], { revert: true, stat: { files: 2, additions: 3, deletions: 61 } });
  push('groupe/webapp-front', 'renovate[bot]', at(9), [{ sha: sha20(), title: 'chore(deps): update dependency react to v19.1.2', date: at(9), author: 'renovate[bot]' }], { bot: true, stat: { files: 2, additions: 4, deletions: 4 } });
  // Deux tags, une branche supprimée.
  item('groupe/api-core', 'tag', 'v2.3.1', 'karim', 'Hotfix /health', at(7), { sha: sha20() });
  item('groupe/api-core', 'tag', 'v2.4.0', 'sofia', 'Quotas et audit', at(2), { sha: sha20() });
  item('groupe/api-core', 'branch_gone', 'feat/PROJ-860-quotas', 'sofia', 'Quotas par organisation', at(8), { iid: 0 });
  // Un pipeline rouge sur main à la date du retour, deux tickets Jira qui ont bougé, et ce que
  // Mergerie a fait seul pendant ce temps (une passe d'agent planifié, une vérification rouge).
  item('groupe/api-core', 'pipeline', 'main', '', '#4812', at(1.2), { state: 'failed', url: 'https://gitlab.demo/groupe/api-core/-/pipelines/4812', sha: sha20(), branche: 'main' });
  const jiraItem = (key, title, author, when, extra) => insItem.run(pid, null, 'jira', key, author, title, when, JSON.stringify(extra), null);
  jiraItem('PROJ-860', 'Quotas par organisation', 'sofia', at(7.5), { objet: 'status', status: 'Done', category: 'done', url: 'https://jira.demo/browse/PROJ-860', type: 'Story', project: 'PROJ', done: true, status_changed: true });
  jiraItem('PROJ-902', 'Relance automatique des exports en échec', 'Amady', at(2.2), { objet: 'assigned', status: 'À faire', category: 'new', url: 'https://jira.demo/browse/PROJ-902', type: 'Story', project: 'PROJ', done: false });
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
  const fermees = db.prepare("SELECT id FROM mr WHERE status = 'done' ORDER BY id LIMIT 4").all();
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
    VALUES (?, 'commands', '', ?,?,?,1,?)`).run('e2e navigateur (démo)', 900, 0, 0, at(9)).lastInsertRowid;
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

  const panierV1 = `## Dépôts concernés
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
- Un article devenu indisponible entre-temps : retiré silencieusement, ou signalé ?`;
  const panierV2 = panierV1.replace('- Deux onglets ouverts : le dernier login gagne, c\'est acceptable', '- Deux onglets ouverts : le dernier login gagne, c\'est acceptable\n- Journaliser la fusion (quantités avant/après) pour le support N2');

  const paiementV1 = `## Dépôts concernés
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
- Montant minimum : 100 € comme en page Confluence, ou 150 € comme dans le ticket ?`;

  const logsV1 = `## Dépôts concernés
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
- —`;

  const specs = [
    { cle: 'PROJ-1421', epic: 'PROJ-1100', repos: ['groupe/api-core', 'groupe/webapp-front'], complement: 'Le panier est en session serveur, pas en cookie — c’est le point de départ.',
      pages: [{ url: 'https://confluence.demo/wiki/spaces/DEV/pages/1001/Panier-et-sessions', title: 'Panier et sessions', chars: 2140, truncated: false, fetched_at: at(2), error: null }],
      status: 'posted', comment_id: '31001', posted_version: 2, versions: [['ai', panierV1, null, at(2.1)], ['followup', panierV2, 'Ajoute ce que le support doit voir dans les logs.', at(2)]], created: at(2.2), updated: at(2) },
    // Le code décrit vit sur la release en cours de recette, pas sur la branche par défaut : la branche lue est choisie par dépôt.
    { cle: 'PROJ-1408', epic: 'PROJ-1100', repos: ['groupe/api-core', 'groupe/facturation'], branches: { 'groupe/facturation': 'release/2.4' }, complement: '',
      pages: [{ url: 'https://confluence.demo/wiki/spaces/PROD/pages/2048/Regles-3x', title: 'Règles 3×', chars: 3900, truncated: false, fetched_at: at(0.3), error: null },
        { url: 'https://confluence.demo/wiki/spaces/FIN/pages/777/Grille-tarifaire', title: '', chars: 0, truncated: false, fetched_at: at(0.3), error: 'non lue : 403' }],
      status: 'proposed', comment_id: null, posted_version: null, versions: [['ai', paiementV1, null, at(0.3)]], created: at(0.3), updated: at(0.3) },
    { cle: 'PROJ-1390', epic: 'PROJ-1050', repos: ['groupe/api-core', 'groupe/batch-jobs'], complement: '',
      pages: [], status: 'posted', stale: 1, comment_id: '30077', posted_version: 1, versions: [['ai', logsV1, null, at(9)]], created: at(9), updated: at(9),
      photoPerimee: JSON.stringify({ summary: 'Migrer les logs vers le nouveau format JSON', description: 'Ancienne description, avant que le PO ne la réécrive.', updated: at(12) }) },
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
    try { const f = plugins.installerDepuisDossier(dossier); await plugins.activer(f.nom); } catch (e) { console.log(`[demo] plugin ${dossier} ignoré : ${e.message}`); }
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
    project: 'groupe/tarification', title: 'Socle des remises : paliers et règles', branch: 'feature/remise-socle', status: 'to_review',
    changed: ['tarification.js', 'src/remise/calcul.js', 'src/remise/regles.js', 'src/remise/index.js',
      'src/abonnement/annuel.js', 'src/abonnement/mensuel.js', 'src/abonnement/index.js', 'src/facture/lignes.js', 'src/facture/total.js',
      'src/api/tarifs.js', 'src/api/remises.js', 'src/cli/simuler.js'],
    summary: 'pose les paliers et les règles de remise',
  }, { iid: 214, date: at(4) });
  insertMr({
    project: 'groupe/tarification', title: 'Remise fidélité portée à 10 %', branch: 'feature/remise-fidelite', status: 'to_review',
    changed: ['tarification.js', 'plafond.js', 'src/remise/calcul.js', 'src/remise/paliers.js', 'src/remise/regles.js', 'src/remise/index.js',
      'src/abonnement/annuel.js', 'src/abonnement/mensuel.js', 'src/abonnement/index.js', 'src/facture/lignes.js', 'src/facture/total.js',
      'src/api/tarifs.js', 'src/api/remises.js', 'src/cli/simuler.js', 'package.json', 'README.md'],
    summary: 'porte la remise fidélité à 10 % et ajoute un plafond',
  }, { iid: 260, date: at(2) });
  insertMr({
    project: 'groupe/tarification', title: 'TVA : taux réduit sur les abonnements annuels', branch: 'feature/tva-reduite', status: 'to_review',
    changed: ['tarification.js', 'tva.js', 'src/tva/taux.js', 'src/tva/regimes.js', 'src/facture/total.js', 'src/api/tarifs.js',
      'test/tva.test.js', 'test/tarification.test.js', 'docs/tva.md', 'package.json'],
    summary: 'applique le taux réduit de TVA aux abonnements annuels',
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
        fs.writeFileSync(mdPath, reviewMd(mr, note, (changed || []).slice(0, 2).map((file, i) => ({ file, line: 12 * (i + 1), severity: 'minor', title: ['documenter le contrat', 'ajouter un test'][i] }))), 'utf8');
        db.prepare('INSERT INTO review (mr_id, md_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?)').run(mr.id, mdPath, note / 10, at(jours + 1), at(jours + 1));
        /* Contrôle des constats de ces passes, pour que Statistiques → Qualité ait de quoi comparer deux
           agents : les deux constats du rapport confirmés, et une passe sur trois un constat du brouillon
           réfuté (un fichier inventé, ou un mineur que le code dément). */
        const items = (changed || []).slice(0, 2).map((file, i) => ({ fingerprint: `${iid}-${i}`, file, line: 12 * (i + 1), severity: 'minor', title: ['documenter le contrat', 'ajouter un test'][i], verdict: 'confirmed', source: 'ia', raison: '', repris: false }));
        if (iid % 3 === 0) items.push({ fingerprint: `${iid}-x`, file: 'src/remise/legacy.js', line: 4, severity: 'major', title: 'appel à un module supprimé', verdict: 'refuted', source: 'mecanique', raison: 'fichier absent du commit relu', repris: false });
        if (iid % 3 === 1) items.push({ fingerprint: `${iid}-y`, file: (changed || [])[0], line: 3, severity: 'minor', title: 'arrondi non géré', verdict: iid % 2 ? 'uncertain' : 'refuted', source: 'ia', raison: 'Math.round appliqué ligne 3', repris: false });
        db.prepare('INSERT INTO review_version (mr_id, version, md_path, note_value, reviewed_sha, kind, created_at, findings_check, findings_check_detail) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(mr.id, 1, mdPath, note / 10, mr.sha, 'review', at(jours + 1), 'verified', JSON.stringify({ agent: iid % 2 ? 'copilot' : 'claude', items }));
      }
      return mr;
    };
    const a1 = mergee('Paliers de remise par volume annuel', { iid: 301, note: 8.4, jours: 50, changed: ['src/remise/paliers.js', 'src/remise/calcul.js', 'src/api/remises.js'], summary: 'introduit les paliers de remise' });
    const b1 = mergee('Paliers : arrondi et borne haute du dernier palier', { iid: 302, note: 7.9, jours: 47, changed: ['src/remise/paliers.js', 'src/remise/calcul.js', 'src/api/remises.js'], summary: 'corrige l’arrondi des paliers' });
    const a2 = mergee('Cache des tarifs par pays', { iid: 303, note: 7.6, jours: 49, changed: ['src/api/tarifs.js', 'src/cache/pays.js'], summary: 'met les tarifs en cache par pays' });
    const b2 = mergee('Revert "Cache des tarifs par pays"', { iid: 304, note: null, jours: 48, changed: ['src/api/tarifs.js', 'src/cache/pays.js'], summary: 'annule le cache des tarifs' });
    const a3 = mergee('TVA : arrondi au centime sur les lignes de facture', { iid: 305, note: 8.9, jours: 55, changed: ['src/facture/lignes.js', 'src/tva/taux.js'], summary: 'arrondit la TVA au centime' });
    const b3 = mergee('Factures : regroupement des lignes par taux', { iid: 306, note: 8.1, jours: 51, changed: ['src/facture/lignes.js', 'src/facture/total.js'], summary: 'regroupe les lignes par taux de TVA' });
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
  counts.reprise_claire = db.prepare("SELECT COUNT(*) c FROM task WHERE label = 'Paliers de remise par pays'").get().c;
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
  ins.run(pg, 'Migration PostgreSQL 15', 'Toutes les bases en 15, l’ancien driver retiré.', 'Claire',
    JSON.stringify({ epics: ['PROJ-800'], tickets: [], branches: ['feat/PROJ-833', 'feat/PROJ-655', 'feat/PROJ-500'], repos: [], groups: [] }), at(20), at(1));
  // Le premier est partagé avec l'équipe ; le second, monté hier, pas encore.
  db.prepare('UPDATE workspace SET shared = 1 WHERE uid = ?').run(pg);
  /* Son agent de domaine : la fenêtre de session ouverte avec le chantier PROPOSE sa connaissance. La session du
     schéma des commandes l'a jointe — elle reste ordinaire (push, vérificateur), avec la carte en plus. */
  const agentBdd = db.prepare("SELECT uid FROM agent WHERE name = 'Accès base de données' AND knowledge_prompt IS NOT NULL").get();
  if (agentBdd) {
    db.prepare('UPDATE workspace SET agent_uid = ? WHERE uid = ?').run(agentBdd.uid, pg);
    db.prepare(`UPDATE task SET knowledge_agent_uid = ? WHERE id = (SELECT id FROM task WHERE kind = 'code' AND agent_id IS NULL
      AND branch = 'ai/orders-schema' ORDER BY id LIMIT 1)`).run(agentBdd.uid);
  }
  const v34 = ulid();
  ins.run(v34, 'Version 3.4', 'Livrer la 3.4 : paiement revu, remises par paliers, alertes Slack.', 'amady',
    JSON.stringify({ epics: [], tickets: ['PROJ-845'], branches: ['feat/PROJ-720-checkout', 'feature/remise-paliers'], repos: [], groups: [] }), at(3), at(0.2));
  // Le plan « Paiement et panier », rattaché à la main par le champ « Chantier » de Jira → Plans.
  const planPanier = db.prepare("SELECT uid FROM jira_plan WHERE label = 'Paiement et panier'").get();
  if (planPanier) {
    db.prepare('UPDATE workspace SET links_json = ? WHERE uid = ?')
      .run(JSON.stringify([{ kind: 'plan', ref: planPanier.uid, mode: 'include', added_by: 'amady', added_at: at(1) }]), v34);
  }
  /* Ses pages Confluence (la démo ne lit pas Confluence : une page jointe y rend un texte de démonstration) et une
     question posée « sur la sélection » — la MR du tunnel, le ticket et la page de séquence — où l'IA attend une
     précision avant de répondre : on y voit la pioche, la question rattachée, et le formulaire de réponse. */
  const pageSeq = 'https://confluence.demo/wiki/spaces/PAY/pages/731001/Sequence+paiement';
  db.prepare('UPDATE workspace SET confluence_json = ? WHERE uid = ?').run(JSON.stringify([
    { url: pageSeq, title: 'Diagramme de séquence — paiement', added_by: 'amady', added_at: at(2) },
    { url: 'https://confluence.demo/wiki/spaces/PAY/pages/731044/Remises+par+paliers', title: 'Règles des remises par paliers', added_by: 'Claire', added_at: at(1.5) },
  ]), v34);
  const mrTunnel = db.prepare("SELECT id FROM mr WHERE source_branch = 'feat/PROJ-720-checkout' LIMIT 1").get();
  {
    const prompt = 'Le diagramme de séquence du paiement est-il entièrement couvert par ce qui a été implémenté ?';
    const sel = { workspace_uid: v34, mrs: mrTunnel ? [mrTunnel.id] : [], tickets: ['PROJ-845'], pages: [pageSeq] };
    const qs = [
      { id: 'q1', question: 'L’étape « 3-D Secure » du diagramme est-elle à couvrir dans cette version ?', context: 'Le diagramme la montre, mais aucune MR du chantier n’y touche et le ticket n’en parle pas.', options: [{ value: 'oui', label: 'Oui, elle fait partie de la 3.4' }, { value: 'non', label: 'Non, elle viendra plus tard' }], answer: null },
      { id: 'q2', question: 'Le remboursement partiel (dernière flèche) est-il géré par le PSP ou par notre service ?', context: 'Les deux lectures sont possibles d’après la page.', options: null, answer: null },
    ];
    const qid = db.prepare(`INSERT INTO question (prompt, label, status, ask_questions, questions_json, chantier_selection_json, created_at, updated_at)
      VALUES (?, 'Couverture du paiement', 'needs_input', 1, ?, ?, ?, ?)`).run(prompt, JSON.stringify(qs), JSON.stringify(sel), at(0.1), at(0.1)).lastInsertRowid;
    const dir = ensureDir(path.join(TASKS_DIR, 'ask', String(qid)));
    fs.writeFileSync(path.join(dir, 'contexte-chantier.md'), 'ÉLÉMENTS DU CHANTIER « Version 3.4 » (contexte de démonstration, figé à la première passe).', 'utf8');
    const quid = db.prepare('SELECT uid FROM question WHERE id = ?').get(qid).uid;
    const liens = JSON.parse(db.prepare('SELECT links_json FROM workspace WHERE uid = ?').get(v34).links_json || '[]');
    liens.push({ kind: 'question', ref: quid, mode: 'include', added_by: 'amady', added_at: at(0.1) });
    db.prepare('UPDATE workspace SET links_json = ? WHERE uid = ?').run(JSON.stringify(liens), v34);
  }
  // La photo des tickets de l'epic, telle qu'un « Rafraîchir les tickets » l'aurait posée.
  const tk = db.prepare(`INSERT INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, assignee, epic_key, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, 'PROJ-800', ?)`);
  [['PROJ-833', 'Index sur orders(created_at) en 15', 'En cours', 'indeterminate', 'Lina'],
    ['PROJ-655', 'Cache catalogue compatible 15', 'Terminé', 'done', 'Karim'],
    ['PROJ-500', 'Reprise d’export sur la nouvelle base', 'Terminé', 'done', 'Claire'],
    ['PROJ-879', 'Retirer l’ancien driver pg', 'À faire', 'new', null],
    ['PROJ-880', 'Documenter la procédure de bascule', 'À faire', 'new', null],
    ['PROJ-890', 'Migrer les rapports BI (équipe Data)', 'À faire', 'new', null]].forEach(([k, sum, st, cat, who]) => tk.run(pg, k, sum, st, cat, who, at(0.5)));
  // PROJ-890 est dans l'epic mais pas dans l'objectif : Karim l'a SORTI du chantier (« Remettre » le ramène).
  db.prepare('UPDATE workspace SET links_json = ? WHERE uid = ?')
    .run(JSON.stringify([{ kind: 'ticket', ref: 'PROJ-890', mode: 'exclude', added_by: 'Karim', added_at: at(4) }]), pg);
  const dec = db.prepare(`INSERT INTO workspace_decision (uid, workspace_uid, title, body, status, replaced_by, source, source_ref, author,
    pinned, confirmed_at, scope_fingerprint, scope_file, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const remplacante = ulid();
  dec.run(ulid(), pg, 'Le pool de connexions passe en direct', 'Plus simple pour commencer.', 'remplacee', remplacante, 'manuelle', null, 'Claire', 0, at(18), null, null, at(18), at(9));
  dec.run(remplacante, pg, 'Le pool de connexions passe par pgbouncer, jamais en direct', 'Le direct a saturé la base de recette le 9.', 'active', null, 'manuelle', null, 'Claire', 1, at(9), null, null, at(9), at(9));
  dec.run(ulid(), pg, 'Les migrations sont réversibles', 'Chaque migration a son `down`, testé en CI.', 'active', null, 'manuelle', null, 'Karim', 0, at(2), null, null, at(16), at(2));
  dec.run(ulid(), pg, 'Pas de colonne JSONB nouvelle avant la bascule', 'On garde le schéma identique des deux côtés tant que la 12 tourne.', 'active', null, 'question', 'demo#q1', 'Lina', 0, at(12), null, null, at(12), at(12));
  dec.run(ulid(), pg, 'Les index se créent CONCURRENTLY', 'Jamais de verrou de table en production.', 'active', null, 'manuelle', null, 'amady', 0, at(6), null, null, at(6), at(6));
  // Une proposition d'agent, en attente de relecture : elle ne part dans aucun prompt.
  dec.run(ulid(), pg, 'Garder le driver actuel pour le batch jusqu’à la fin', 'Le batch tourne la nuit, on le bascule en dernier.', 'proposee', null, 'session', 'demo', null, 0, null, null, null, at(0.3), at(0.3));
  dec.run(ulid(), v34, 'Le total se recalcule côté serveur, jamais depuis le panier', 'Le front affiche, le serveur décide.', 'active', null, 'manuelle', null, 'amady', 0, at(2), null, null, at(2), at(2));
  // « Pas d'accord — retenir pourquoi » sur un constat du tunnel de paiement : la devise est déjà validée par le PSP.
  const fpDevise = fp('src/checkout/total.js', 'valider la devise');
  dec.run(ulid(), v34, 'Constat écarté : valider la devise', 'Le PSP refuse toute devise hors EUR : valider ici doublonne.', 'active', null, 'review',
    'gitlab/groupe/webapp-front!' + ((db.prepare("SELECT iid FROM mr WHERE source_branch = 'feat/PROJ-720-checkout'").get() || {}).iid || 0) + '#' + fpDevise,
    'amady', 0, at(1), fpDevise, 'src/checkout/total.js', at(1), at(1));
  const checkout = db.prepare("SELECT id FROM mr WHERE source_branch = 'feat/PROJ-720-checkout' LIMIT 1").get();
  if (checkout) {
    db.prepare(`UPDATE review_version SET workspace_dismissed_json = ? WHERE mr_id = ? AND version = (SELECT MAX(version) FROM review_version WHERE mr_id = ?)`)
      .run(JSON.stringify([{ fingerprint: fpDevise, file: 'src/checkout/total.js', title: 'valider la devise', decision: null, workspace: v34, workspace_name: 'Version 3.4' }]), checkout.id, checkout.id);
  }
  counts.chantiers = 2;
}

/* LE MODE LIVE (onglet Live) : la veille lit la semaine — merges et ouvertures d'hier pour le replay,
   reviews récentes pour la meilleure note et la tendance, tickets livrés et un ticket clos dont la
   merge request est encore ouverte (Jira tel que la base le connaît, aucun appel). Le direct, lui,
   s'allume dès qu'on lance quelque chose : rien à semer, il ne montre que ce qui tourne vraiment. */
function semerLive() {
  const hier = (h, m = 0) => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const feed = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)');
  feed.run('mr_opened', 205, 'groupe/api-core', 'lina', 'Pagination des commandes', hier(9, 12));
  feed.run('mr_merged', 186, 'groupe/batch-jobs', 'karim', 'Export CSV en flux', hier(11, 40));
  feed.run('mr_merged', 188, 'groupe/api-core', 'sofia', 'Cache des tarifs', hier(14, 32));
  feed.run('mr_opened', 207, 'groupe/webapp-front', 'noah', 'Tableau de bord client', hier(16, 5));
  feed.run('mr_merged', 191, 'groupe/webapp-front', 'lina', 'Correctif du formulaire de connexion', hier(17, 48));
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
    job.run('Review terminée', debut.toISOString(), new Date(debut.getTime() + s * 1000).toISOString());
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
    [['blocker', 'src/catalogue/cache.js', 31, 'clé de cache sans le pays : un client lit le catalogue d’un autre pays'],
      ['major', 'src/catalogue/cache.js', 58, 'aucune expiration : un prix modifié reste servi depuis le cache']]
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

semerDiffsLocaux().then(semerPlugins).then(() => {
  console.log('Base de démo semée dans data-demo/ :', JSON.stringify(counts));
});
