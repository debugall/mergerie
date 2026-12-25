#!/bin/sh
# De la source au registre npm, en un seul passage — pour que `npx mergerie demo` marche.
#
#   sh scripts/publish-npm.sh             contrôles, archive, puis ESSAI RÉEL : `npx mergerie demo`
#                                         depuis un dossier vide, avec un HOME jetable
#   sh scripts/publish-npm.sh --publish   la même chose, puis `npm publish` — depuis main, arbre
#                                         propre, après `npm login` (le code OTP est demandé).
#                                         LE SECOURS : une version publiée ainsi n'a pas d'attestation.
#
# LA VOIE NORMALE est .github/workflows/publish.yml, à l'arrivée d'une étiquette vX.Y.Z, en DEUX jobs — pour que le
# droit de publier ne côtoie jamais du code de dépendances :
#   sh scripts/publish-npm.sh --ci-verifier   job `verify`, SANS droit de publier : contrôles, archive, essai réel ;
#                                             écrit l'intégrité de l'archive essayée dans $GITHUB_OUTPUT
#   sh scripts/publish-npm.sh --ci-publier    job `publish`, sur un clone neuf, SANS `npm ci` ni code du projet :
#                                             refuse si ce qu'il empaquette n'a pas l'intégrité INTEGRITE_ATTENDUE,
#                                             puis `npm publish --ignore-scripts` par publication de confiance
#                                             (OIDC) — aucun jeton, et le registre attache l'attestation de provenance
#
# L'essai est ce qui compte : il prouve que le binaire natif de better-sqlite3 se télécharge, que
# la démo se sème dans ~/.mergerie/demo (pas dans le cache de npx), et que le serveur répond avec
# la bannière de démo. Un `npm pack` qui passe ne prouve rien de tout cela.
set -eu
cd "$(dirname "$0")/.."
PUBLISH=0
CI_MODE=0
CI_PUBLIER=0
for a in "$@"; do
  [ "$a" = "--publish" ] && PUBLISH=1
  [ "$a" = "--ci-verifier" ] && CI_MODE=1
  [ "$a" = "--ci-publier" ] && { PUBLISH=1; CI_MODE=1; CI_PUBLIER=1; }
done
NAME=$(node -p "require('./package.json').name")
VERSION=$(node -p "require('./package.json').version")
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m✗ %s\033[0m\n' "$*"; exit 1; }
EMBARQUES=$(node -p "require('./package.json').files.join(' ')")
# Dans la CI, l'archive ne contient QUE ce que le commit étiqueté suit : ni fichier suivi modifié, ni fichier non
# suivi sous `files` — ignoré par git ou non, npm l'empaquetterait quand même. Rejoué juste avant d'empaqueter :
# les contrôles et l'installation tournent entre-temps.
arbre_exact() {
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fail "$1 : un fichier suivi a été modifié"
  # shellcheck disable=SC2086
  EN_TROP=$(git ls-files --others -- $EMBARQUES)
  [ -z "$EN_TROP" ] || fail "$1 : fichiers hors du commit qui partiraient dans l'archive : $EN_TROP"
}
# Une version vient du mainteneur ou ne part pas : l'étiquette doit être SIGNÉE par une clé de
# .github/allowed_signers (signature SSH de git). L'objet étiquette est relu sur origin d'abord : sur un push
# d'étiquette, actions/checkout peut ne garder qu'une référence légère vers le commit, qui n'a rien à vérifier.
etiquette_signee() {
  [ "$CI_MODE" = 1 ] && { git fetch --quiet --force origin "refs/tags/v$VERSION:refs/tags/v$VERSION" || fail "impossible de relire l'étiquette v$VERSION sur origin"; }
  [ "$(git cat-file -t "refs/tags/v$VERSION" 2>/dev/null)" = tag ] || fail "v$VERSION n'est pas une étiquette annotée et signée (git tag -s)"
  [ "$(git rev-parse "refs/tags/v$VERSION^{commit}")" = "$(git rev-parse HEAD)" ] || fail "l'étiquette v$VERSION ne désigne pas HEAD"
  # Une signature SSH, et rien d'autre : git choisit son vérificateur d'après l'en-tête de la signature — une
  # étiquette signée en PGP ou X.509 serait jugée par gpg et le trousseau de la machine, pas par allowed_signers.
  git cat-file tag "refs/tags/v$VERSION" | grep -q '^-----BEGIN SSH SIGNATURE-----$' || fail "l'étiquette v$VERSION ne porte pas de signature SSH"
  if git cat-file tag "refs/tags/v$VERSION" | grep -Eq '^-----BEGIN (PGP|SIGNED) '; then fail "l'étiquette v$VERSION porte une signature d'un autre format que SSH"; fi
  git -c gpg.format=ssh -c gpg.program=false -c gpg.openpgp.program=false -c gpg.x509.program=false \
    -c gpg.ssh.allowedSignersFile="$PWD/.github/allowed_signers" verify-tag "v$VERSION" \
    || fail "l'étiquette v$VERSION n'est pas signée par une clé de .github/allowed_signers"
}
integrite_du_dossier() {
  npm pack --dry-run --json --ignore-scripts 2>/dev/null | node -e 'let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => { console.log(JSON.parse(s)[0].integrity || ""); })'
}

say "1/6  $NAME $VERSION — état des lieux"
BRANCH=$(git branch --show-current)
echo "branche : $BRANCH, node $(node --version), npm $(npm --version)"
if [ "$CI_MODE" = 1 ]; then
  # Dans la CI, HEAD est détaché sur l'étiquette : pas de branche à lire. Ce qui compte : l'étiquette est celle de
  # CETTE version, et son commit est dans main — une étiquette posée sur une branche de travail ne publie rien.
  ETIQUETTE=$(git describe --tags --exact-match 2>/dev/null || true)
  [ "$ETIQUETTE" = "v$VERSION" ] || fail "l'étiquette de HEAD (${ETIQUETTE:-aucune}) n'est pas v$VERSION, la version de package.json"
  git fetch --quiet origin main || fail "impossible de lire main sur origin"
  git merge-base --is-ancestor HEAD FETCH_HEAD || fail "le commit étiqueté n'est pas dans main : on ne publie que ce qui y est mergé"
  arbre_exact "à l'arrivée"
  etiquette_signee
  # La publication de confiance demande npm 11.5.1 au moins (docs.npmjs.com/trusted-publishers). Les deux jobs
  # tournent sous le même Node et le même npm : c'est ce qui rend leurs archives comparables octet pour octet.
  node -e 'const [a, b, c] = process.argv[1].split(".").map(Number); process.exit(a > 11 || (a === 11 && (b > 5 || (b === 5 && c >= 1))) ? 0 : 1)' "$(npm --version)" \
    || fail "npm $(npm --version) : la publication de confiance demande npm 11.5.1 ou plus"
elif [ "$PUBLISH" = 1 ]; then
  [ "$BRANCH" = main ] || fail "on publie depuis main (ici : $BRANCH) — la version taguée, jamais develop"
  # Un fichier suivi modifié bloque. Un fichier non suivi ne bloque que s'il partirait dans l'archive (sous `files`
  # de package.json) : une note de travail à la racine (IA.md…) n'y entre pas.
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fail "arbre de travail sale : commiter ou remiser avant de publier"
  # shellcheck disable=SC2086
  NON_SUIVIS=$(git ls-files --others --exclude-standard -- $EMBARQUES)
  [ -z "$NON_SUIVIS" ] || fail "fichiers non suivis qui partiraient dans l'archive : $NON_SUIVIS"
  git describe --tags --exact-match >/dev/null 2>&1 || fail "HEAD n'est pas tagué : la release (vX.Y.Z) vient avant la publication"
  etiquette_signee
  npm whoami >/dev/null 2>&1 || fail "pas connecté au registre : npm login d'abord (compte npmjs.com avec 2FA)"
fi

if [ "$CI_PUBLIER" = 1 ]; then
  say "2/2  Publication de confiance"
  [ -n "${INTEGRITE_ATTENDUE:-}" ] || fail "INTEGRITE_ATTENDUE manque : c'est l'intégrité de l'archive essayée par le job verify"
  [ ! -d node_modules ] || fail "node_modules présent : le job qui publie n'installe rien"
  PREVUE=$(integrite_du_dossier)
  echo "essayée : $INTEGRITE_ATTENDUE"
  echo "à publier : $PREVUE"
  [ "$PREVUE" = "$INTEGRITE_ATTENDUE" ] || fail "ce clone n'empaquette pas l'archive que le job verify a contrôlée et essayée"
  # Depuis le DOSSIER (c'est ce qui fait écrire `gitHead`, le commit, dans la fiche du registre), sans script de
  # cycle de vie. npm échange le jeton OIDC du workflow et attache l'attestation de provenance.
  npm publish --ignore-scripts
  # Le registre écrit plus vite qu'il ne relit (voir plus bas), et une version attestée est d'abord « being
  # processed » : la 4.5.0 a mis plus d'une minute à être relisible, le job a fini vert SANS avoir comparé. On lui
  # laisse dix minutes ; la comparaison est la raison d'être de cette étape.
  SERVIE=""
  i=0
  while [ $i -lt 60 ]; do
    SERVIE=$(npm view "$NAME@$VERSION" dist.integrity --prefer-online 2>/dev/null || true)
    [ -n "$SERVIE" ] && break
    i=$((i + 1)); sleep 10
  done
  echo "publié : $VERSION — https://www.npmjs.com/package/$NAME"
  if [ -z "$SERVIE" ]; then
    echo "le registre ne relit pas encore cette version — à revérifier : npm view $NAME@$VERSION dist.integrity"
  elif [ "$SERVIE" != "$INTEGRITE_ATTENDUE" ]; then
    fail "le registre sert $SERVIE, pas l'archive contrôlée : NE PAS annoncer la version"
  else
    echo "✓ le registre sert l'archive contrôlée ($SERVIE)"
  fi
  exit 0
fi

say "2/6  Contrôles du projet"
npm run check
# R10 : SBOM, vulnérabilités connues (élevée ou critique : arrêt), scripts d'installation, SHA-256 de l'archive,
# commit — dans dist/chaine/<version>/, à joindre à la release.
node scripts/chaine-approvisionnement.js

say "3/6  Ce que l'archive contiendra"
npm pack --dry-run --json 2>/dev/null | node -e '
  let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => {
    const [p] = JSON.parse(s); const files = p.files.map((f) => f.path);
    const requis = ["bin/mergerie.js", "src/server.js", "src/db/index.js", "public/index.html", "public/html/ecrans/reviews.html", "public/js/demarrage.js", "public/i18n/index.js", "public/vendor/mermaid.min.js", "scripts/demo-seed.js", "README.md", "LICENSE"];
    const interdits = [/^data(-demo)?\//, /^test\//, /^docs\//, /^\.env/, /^PLAN\.md$/, /^social_network\//, /\.mp4$/, /\.gif$/, /\.db(-wal|-shm)?$/, /^src\/data\/shared\//];
    const manquants = requis.filter((f) => !files.includes(f));
    const fuites = files.filter((f) => interdits.some((re) => re.test(f)));
    console.log(`${files.length} fichiers, ${(p.size / 1e6).toFixed(1)} Mo archivés, ${(p.unpackedSize / 1e6).toFixed(1)} Mo décompressés`);
    if (manquants.length) { console.error("manquants : " + manquants.join(", ")); process.exit(1); }
    if (fuites.length) { console.error("ne doivent pas partir : " + fuites.join(", ")); process.exit(1); }
    /* Un garde-fou contre une inclusion accidentelle (données, vidéos, node_modules : des dizaines de Mo), pas un budget :
       mermaid seul pèse 5,5 Mo, et la 4.4.0 décompressée dépassait l’ancien seuil de 15 Mo par la seule croissance du code. */
    if (p.unpackedSize > 20e6) { console.error("archive trop lourde (> 20 Mo) : vérifier `files` dans package.json"); process.exit(1); }
  });' || fail "le contenu de l'archive n'est pas celui attendu (liste \`files\` de package.json)"

say "4/6  Archive"
[ "$CI_MODE" = 1 ] && arbre_exact "avant d'empaqueter"
TMP=$(mktemp -d)
TGZ="$TMP/$(npm pack --pack-destination "$TMP" 2>/dev/null | tail -1)"
echo "$TGZ"

say "5/6  Essai réel depuis un dossier vide : npx mergerie demo"
PORT=$(node -e "const s=require('net').createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})")
FAKE_HOME="$TMP/home"; mkdir -p "$FAKE_HOME" "$TMP/vide"
# HOME jetable : npm y met son cache (donc TOUT est téléchargé comme chez un inconnu) et Node y
# résout ~/.mergerie — on vérifie ensuite que la démo est bien allée là, et nulle part ailleurs.
( cd "$TMP/vide" && HOME="$FAKE_HOME" PORT="$PORT" npm exec --yes --package="$TGZ" -- mergerie demo > "$TMP/demo.log" 2>&1 ) &
RUNNER=$!
i=0
# La page elle-même : toute route /api/ exige le jeton de session local, qu'on ne connaît pas encore.
until curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ $i -gt 240 ] || ! kill -0 "$RUNNER" 2>/dev/null; then cat "$TMP/demo.log"; fail "le serveur de démo n'a pas répondu sur :$PORT"; fi
  sleep 1
done
curl -sf "http://127.0.0.1:$PORT/" | grep -q demoBanner || { cat "$TMP/demo.log"; fail "pas de bannière de démo : MERGERIE_DEMO n'est pas passé"; }
[ -f "$FAKE_HOME/.mergerie/demo/reviewer.db" ] || fail "la base de démo n'est pas dans ~/.mergerie/demo"
[ -z "$(find "$FAKE_HOME/.npm" -name reviewer.db 2>/dev/null)" ] || fail "une base a été écrite dans le cache de npx"
# L'API n'appartient qu'au navigateur (jeton local, `mergerie token`) : on le lit là où la démo l'a écrit.
JETON=$(cat "$FAKE_HOME/.mergerie/demo/local-token" 2>/dev/null || true)
[ -n "$JETON" ] || fail "pas de jeton de session local dans ~/.mergerie/demo"
MRS=$(curl -sf -H "Authorization: Bearer $JETON" "http://127.0.0.1:$PORT/api/mrs" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).length))')
echo "démo levée en ${i}s sur :$PORT — $MRS merge requests fictives, base dans ~/.mergerie/demo, rien dans le cache"
# Le serveur est l'enfant de la commande ; on tue par le port, ce qui marche quel que soit le
# nombre d'intermédiaires que npm exec a mis entre nous et lui.
(lsof -ti "tcp:$PORT" 2>/dev/null || true) | xargs kill 2>/dev/null || true
kill "$RUNNER" 2>/dev/null || true
wait "$RUNNER" 2>/dev/null || true

say "6/6  Publication"
if [ "$PUBLISH" = 1 ]; then
  npm publish "$TGZ"
  # LE REGISTRE ÉCRIT PLUS VITE QU'IL NE RELIT. Interrogé dans la foulée du `publish`, `npm view`
  # répond 404 — le paquet est bien parti, la lecture n'a pas encore propagé. La ligne annonçait
  # alors « publié :  » (version vide) précédée d'une erreur 404 en travers d'une publication
  # RÉUSSIE : de quoi la croire ratée et la refaire. On laisse au registre le temps de se relire,
  # et on ne redescend jamais en échec — ce qui est publié est publié.
  PUBLIEE=""
  i=0
  while [ $i -lt 12 ]; do
    PUBLIEE=$(npm view "$NAME" version --prefer-online 2>/dev/null || true)
    [ "$PUBLIEE" = "$VERSION" ] && break
    i=$((i + 1)); sleep 3
  done
  if [ "$PUBLIEE" = "$VERSION" ]; then
    echo "publié : $VERSION — https://www.npmjs.com/package/$NAME"
    # Revue RSSI n°2 (P1.5) : ce que le registre sert est l'archive analysée (SBOM, audit) — sinon on le dit, fort.
    node scripts/chaine-approvisionnement.js --verifier-publie \
      || echo "⚠ l'intégrité annoncée par le registre n'est pas celle de l'archive analysée : NE PAS annoncer la version, voir dist/chaine/$VERSION/publie.json"
  else
    echo "publié : $VERSION — https://www.npmjs.com/package/$NAME"
    echo "le registre ne le relit pas encore${PUBLIEE:+ (il annonce $PUBLIEE)} — à revérifier dans une minute : npm view $NAME version"
  fi
  cat <<EOF

Reste à faire, à la main :
  - dans ../mergerie_site/deploy/deploy.sh, retirer les lignes SITE_TRY_COMMAND et SITE_RUN_COMMAND
    (le site affichera alors « npx mergerie demo » et « npx mergerie »), puis npm run deploy
  - vérifier depuis une autre machine : npx mergerie@latest demo
EOF
elif [ "$CI_MODE" = 1 ]; then
  ESSAYEE=$(node -e 'const c = require("crypto"), f = require("fs"); console.log("sha512-" + c.createHash("sha512").update(f.readFileSync(process.argv[1])).digest("base64"))' "$TGZ")
  # Ce que le job publish empaquettera depuis son clone neuf doit être CETTE archive : on le vérifie déjà ici.
  [ "$(integrite_du_dossier)" = "$ESSAYEE" ] || fail "le dossier n'empaquette pas l'archive essayée ($ESSAYEE)"
  echo "archive contrôlée et essayée : $ESSAYEE"
  [ -z "${GITHUB_OUTPUT:-}" ] || echo "integrite=$ESSAYEE" >> "$GITHUB_OUTPUT"
else
  cat <<EOF

Essai réussi, rien n'a été publié. Pour publier :
  git checkout main            # la version taguée
  npm login                    # une fois par machine
  sh scripts/publish-npm.sh --publish
EOF
fi
rm -rf "$TMP"
