'use strict';
/* EXPORTER LE REVIEWER EN SKILL — CE QUE L'ARCHIVE CONTIENT.
 *
 * Sur une base temporaire : le skill est UN fichier `SKILL.md`, au front matter valide, AUTONOME — il ne
 * nomme jamais l'application, ni dans son texte ni dans ses chemins — et porte le gabarit de review de la
 * configuration mot pour mot (le chemin du diff rempli, `{source}`/`{target}`/`{project}` laissés à
 * l'agent), les deux commandes git que l'agent lance lui-même (le diff `cible...HEAD` depuis l'ancêtre
 * commun, les messages de commit en guise d'intention), la cible en argument avec son défaut, les
 * consignes (numéros de ligne, note sur 10, sortie), les règles de review actives avec condition et portée
 * — et rien d'une règle désactivée —, l'explication quand le réglage l'active et pas sinon. L'archive zip
 * se relit entrée par entrée. */
const { test, before, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

/* Lit les entrées locales d'un zip (signature 0x04034b50) : nom, données dégonflées (méthode 8) ou brutes (0). */
function dezipper(buf) {
  const out = []; let o = 0;
  while (o + 30 <= buf.length && buf.readUInt32LE(o) === 0x04034b50) {
    const methode = buf.readUInt16LE(o + 8); const taille = buf.readUInt32LE(o + 18);
    const nomLen = buf.readUInt16LE(o + 26); const extraLen = buf.readUInt16LE(o + 28);
    const nom = buf.slice(o + 30, o + 30 + nomLen).toString('utf8');
    const data = buf.slice(o + 30 + nomLen + extraLen, o + 30 + nomLen + extraLen + taille);
    out.push({ nom, data: methode === 8 ? zlib.inflateRawSync(data) : data });
    o += 30 + nomLen + extraLen + taille;
  }
  return out;
}

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-'));

describe('Exporter le reviewer en skill', () => {
  let db; let skill; let i18n; let prompts;
  const cfg = () => require('../src/data/config').getConfig();

  before(() => {
    db = require('../src/db');
    skill = require('../src/review/skill-export');
    i18n = require('../src/core/i18n');
    prompts = require('../src/core/prompts');
    i18n.setLang('fr');
  });

  test('SKILL.md : front matter, gabarit de la configuration mot pour mot, chemin du diff rempli, variables de branche à remplir, commandes git, consignes — et jamais le nom de l’application', () => {
    db.prepare("UPDATE config SET prompt_review = ?, review_explain = '1', review_check_findings = '0' WHERE id = 1").run('# Mon gabarit\nRelis {source} vers {target} dans {project}.\nDiff : {diff_file} ; titre : {title}\nÉcris dans {out_file}.');
    const md = skill.skillMd(cfg(), { lang: 'fr' });
    assert.match(md, /^---\nname: branch-review\ndescription: "[^\n]+"\ncontext: fork\nagent: general-purpose\nbackground: false\n---\n/, 'la description entre guillemets : elle contient des « : » qui, nus, cassent le YAML ; la review tourne dans un sous-agent neuf, attendu');
    const fm = md.split('\n---\n')[0];
    assert.ok(/description: "/.test(fm) && !/\n[^"\n]*: [^\n]*: /.test(fm.replace(/"[^"]*"/g, '""')), 'aucun « : » hors guillemets dans le front matter');
    assert.ok(!/(^|[^\\])"[^"]*"[^"\n]*"/.test(fm.split('\n')[2].slice('description: '.length)), 'les guillemets internes sont échappés');
    assert.ok(md.includes('# Mon gabarit\nRelis {source} vers {target} dans {project}.'), 'le gabarit personnalisé, mot pour mot, branches et projet à remplir');
    assert.ok(md.includes('Diff : .branch-review/diff.patch ; titre : (voir « L’intention »'), 'le chemin du diff rempli, le titre de MR renvoyé à l’intention');
    assert.ok(md.includes('Écris dans .branch-review/<branche>/<branche>-<date>.md'), 'le rapport rangé par branche, daté');
    assert.ok(md.includes('AAAA-MM-JJ-HH-mm-ss') && md.includes('date +%Y-%m-%d-%H-%M-%S'), 'le format de la date');
    assert.ok(md.includes('supprime `.branch-review/diff.patch`'), 'le diff est effacé à la fin, le rapport reste');
    assert.ok(md.includes('.branch-review/<branche>/<branche>-<date>-explication.md'), 'l’explication à côté du rapport');
    /* Pas de date d'export dans le texte : le skill est un fichier versionné, que deux exports identiques ne doivent
       pas faire différer, et la date n'apprend rien à l'agent qui l'applique. */
    assert.ok(!/Exporté le|\d{4}-\d{2}-\d{2}/.test(md), 'aucune date dans le skill');
    /* Une seule suppression du diff, APRÈS la dernière étape qui le lit (l'explication). */
    assert.equal(md.split('supprime `.branch-review/diff.patch`').length - 1, 1, 'le diff est supprimé une fois');
    assert.ok(md.indexOf('## Pour finir') > md.indexOf('l’explication pédagogique'), 'et c’est la dernière chose du skill');
    assert.ok(!md.includes('avant de supprimer le diff') && !md.includes('termine le rapport par une note'), 'ni ordre contradictoire, ni deux « fins » de rapport');
    assert.ok(!md.includes('numéroté dans'), 'la consigne de contrôle ne promet pas un diff numéroté qui n’existe pas');
    assert.ok(md.includes('`/branch-review [cible]`') && md.includes('$ARGUMENTS'), 'la cible en argument');
    assert.ok(md.includes('refs/remotes/origin/HEAD'), 'le défaut de la cible : la branche par défaut du dépôt');
    assert.ok(md.includes('git diff --text --no-ext-diff --no-textconv --ignore-submodules=none origin/<cible>...HEAD > .branch-review/diff.patch'), 'le diff depuis l’ancêtre commun, lancé par l’agent, tout en texte, sans pilote externe ni sous-module tu');
    assert.ok(md.includes('un `.gitattributes` de la branche déclare binaire'), 'un attribut de la branche ne cache pas de code');
    assert.ok(!md.includes('-- <fichier>'), 'aucun nom de fichier venu de la branche dans une commande');
    assert.ok(md.includes('arrête-toi et dis-le. La **source**'), 'un nom de branche hors `[A-Za-z0-9._/-]` arrête : il passe dans le shell');
    assert.ok(md.includes("git log --no-merges --format='- %s%n%b' origin/<cible>..HEAD"), 'l’intention : les messages de commit');
    for (const s of ['NUMÉROS DE LIGNE', 'NOTE GLOBALE', 'SORTIE —', '.git/info/exclude']) assert.ok(md.includes(s), `consigne « ${s} »`);
    assert.ok(md.includes('## Étape 3') && md.includes('Explique de façon pédagogique'), 'l’explication, puisque le réglage l’active, avec le gabarit livré');
    assert.ok(!md.includes('## Ce que ce skill ne sait pas'), 'pas de section sur ce qui manque');
    assert.ok(!/mergerie/i.test(md), 'autonome : l’application n’est nommée nulle part');
    assert.ok(!md.includes('preparer.js') && !md.includes('scripts/'), 'aucun script');
    // Sans gabarit personnalisé : le défaut livré dans la langue configurée ; sans explication quand décochée.
    db.prepare("UPDATE config SET prompt_review = '', review_explain = '0' WHERE id = 1").run();
    const md2 = skill.skillMd(cfg(), { lang: 'fr' });
    assert.ok(md2.includes(prompts.PROMPTS.fr.prompt_review.split('\n')[0]), 'le gabarit par défaut');
    assert.ok(!md2.includes('## Étape 3'), 'pas d’explication quand le réglage est décoché');
    // En anglais : le squelette traduit, le gabarit (configuré en français) tel quel.
    i18n.setLang('en');
    const en = skill.skillMd(cfg(), { lang: 'en' });
    assert.ok(en.includes('## Step 1 — the diff') && en.includes('`/branch-review [target]`') && !/mergerie/i.test(en));
    i18n.setLang('fr');
  });

  /* LE CONTRÔLE DES CONSTATS AVANT DE NOTER, quand le réglage l'active (son défaut) : le gabarit écrit un brouillon,
     l'étape 3 contrôle chaque constat — mécaniquement, puis par un sous-agent avec la consigne de l'application mot pour
     mot —, réécrit le rapport et refait la note ; l'explication passe en étape 4. Décoché : rien de tout ça. */
  test('contrôler les constats avant de noter : brouillon, contrôle mécanique puis indépendant, note refaite — seulement si le réglage l’active', () => {
    db.prepare("UPDATE config SET prompt_review = ?, review_explain = '1', review_check_findings = '1' WHERE id = 1").run('Relis {source}. Écris dans {out_file}.');
    const md = skill.skillMd(cfg(), { lang: 'fr' });
    assert.ok(md.includes('Relis {source}. Écris dans .branch-review/brouillon.md.'), 'le gabarit écrit un brouillon');
    assert.ok(md.includes('## Étape 3 — contrôler les constats avant de noter'));
    assert.ok(md.indexOf('## Étape 3 — contrôler') < md.indexOf('## Étape 4 (optionnelle) — l’explication'), 'l’explication devient l’étape 4');
    assert.ok(md.includes('**réfuté** d’office'), 'le contrôle mécanique');
    assert.ok(md.includes('**sous-agent**') && md.includes('`spawn_agent` sous Codex'), 'le contrôle par un agent séparé, l’outil nommé pour chaque CLI');
    assert.ok(md.includes('sous Gemini ou Codex —, fais-le toi-même'), 'le repli quand un sous-agent ne peut pas en lancer un autre');
    const consigne = i18n.t('review.check.prompt', { list: '§', n: '§', diff: '§', lines: '§', draft: '§', start: '§', end: '§' }).split('§')[0];
    assert.ok(md.includes(consigne), 'la consigne du contrôleur de l’application, mot pour mot');
    assert.ok(md.includes('**REFAIS la note globale**') && md.includes('« Contrôle des constats »'));
    assert.ok(md.indexOf('Supprime `.branch-review/brouillon.md`') < md.lastIndexOf('SORTIE — écris le rapport final'), 'le rapport final vient après le contrôle');
    assert.ok(md.includes('dans `.branch-review/<branche>/<branche>-<date>.md`'));
    assert.ok(!/mergerie|l’application ajoute/i.test(md), 'toujours autonome');
    i18n.setLang('en');
    assert.ok(skill.skillMd(cfg(), { lang: 'en' }).includes('## Step 3 — check the findings before scoring'));
    i18n.setLang('fr');
    db.prepare("UPDATE config SET review_check_findings = '0' WHERE id = 1").run();
    const sans = skill.skillMd(cfg(), { lang: 'fr' });
    assert.ok(!sans.includes('brouillon') && !sans.includes('contrôler les constats') && sans.includes('## Étape 3 (optionnelle)'));
  });

  /* LA PASSE SÉCURITÉ, quand le réglage l'active (défaut : non) : un sous-agent neuf, `/security-review` sous Claude
     Code et Copilot suivie du périmètre imposé (la cible, jamais la branche par défaut), la consigne de l'application
     ailleurs ; une section à la fin du rapport, sans effet sur la note. L'explication passe après. */
  test('la passe sécurité : un second avis sur la cible, `/security-review` ou la consigne de l’application — seulement si le réglage l’active', () => {
    db.prepare("UPDATE config SET review_explain = '1', review_check_findings = '1', review_security = '1' WHERE id = 1").run();
    const md = skill.skillMd(cfg(), { lang: 'fr' });
    assert.ok(md.includes('## Étape 4 — la passe sécurité'), 'après le contrôle des constats');
    assert.ok(md.indexOf('## Étape 4 — la passe sécurité') < md.indexOf('## Étape 5 (optionnelle) — l’explication'), 'l’explication passe après');
    assert.ok(md.includes('`/security-review`') && md.includes('**Sous Claude Code et Copilot**'), 'la commande du CLI quand il l’a');
    assert.ok(md.includes('ls -d .claude .github/skills') && md.includes("git ls-files -- ':(top,icase,glob)**/.claude'") && md.includes('celle de l’auteur de la branche'), 'jamais la commande quand l’arbre peut la redéfinir, à la racine ou plus bas — la règle de l’application');
    assert.ok(md.includes(i18n.t('review.security.prompt')), 'la consigne de l’application, mot pour mot, pour les autres');
    assert.ok(md.includes('la base est `origin/<cible>`') && md.includes('`origin/HEAD`, branche par défaut'), 'le périmètre imposé : la cible, jamais la branche par défaut');
    assert.ok(md.includes('**Confie-la à un sous-agent** neuf, en lecture seule'), 'un second avis indépendant');
    assert.ok(md.includes('une section « Passe sécurité »') && md.includes('préfixé « Sécurité : »') && md.includes('ne changent pas la note'), 'une section du rapport, sans effet sur la note');
    assert.ok(!/mergerie/i.test(md));
    i18n.setLang('en');
    assert.ok(skill.skillMd(cfg(), { lang: 'en' }).includes('## Step 4 — the security pass'));
    i18n.setLang('fr');
    db.prepare("UPDATE config SET review_check_findings = '0' WHERE id = 1").run();
    const sansControle = skill.skillMd(cfg(), { lang: 'fr' });
    assert.ok(sansControle.includes('## Étape 3 — la passe sécurité') && sansControle.includes('## Étape 4 (optionnelle)'), 'numérotation sans le contrôle');
    db.prepare("UPDATE config SET review_security = '0' WHERE id = 1").run();
    assert.ok(!skill.skillMd(cfg(), { lang: 'fr' }).includes('passe sécurité'), 'décoché : pas de passe sécurité');
  });

  /* LES MOTIFS DE LA CONFIGURATION D'AGENT, ÉPROUVÉS PAR GIT : sur un vrai dépôt, chaque chemin que l'application tient
     pour sensible (`configagent.estSensible`) est trouvé par la commande du skill — à toute profondeur, sans casse,
     lancée d'un sous-dossier, lien symbolique compris — et un chemin ordinaire ne l'est pas. Une entrée ajoutée à
     SENSIBLE sans son motif ici fait échouer ce test. Idem pour la détection des commandes redéfinissables. */
  test('les motifs de configuration d’agent couvrent tout ce que l’application tient pour sensible, et rien d’ordinaire', () => {
    const { execFileSync } = require('node:child_process');
    const { estSensible } = require('../src/data/configagent');
    const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-motifs-'));
    git(dir, 'init', '-q'); git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'a'); git(dir, 'branch', 'base');
    const sensibles = ['CLAUDE.md', 'pkg/CLAUDE.local.md', 'AGENTS.md', 'sub/AGENTS.override.md', 'GEMINI.md', '.mcp.json', '.claude/skills/x/SKILL.md',
      'sub/.Claude/settings.json', '.github/copilot-instructions.md', '.github/instructions/a.md', '.github/agents/r.md', '.github/chatmodes/c.md',
      '.agents/skills/y/SKILL.md', '.gemini/settings.json', '.codex/config.toml', '.copilot/x'];
    const ordinaires = ['docs/agents-guide.md', 'src/claude.js', 'README.md'];   // « docs/agents.md » serait trouvé, et à raison : sans casse, c'est un AGENTS.md sur macOS
    for (const f of [...sensibles, ...ordinaires]) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x'); }
    fs.mkdirSync(path.join(dir, 'sub', 'deep'), { recursive: true }); fs.writeFileSync(path.join(dir, 'sub', 'deep', 'ok.txt'), 'x');
    git(dir, 'add', '-A'); git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'b');
    const motifs = skill.MOTIFS_CONFIG.split(' ').map((m) => m.slice(1, -1));
    const trouves = git(path.join(dir, 'sub', 'deep'), 'diff', '--name-only', 'base...HEAD', '--', ...motifs).split('\n').filter(Boolean);
    for (const f of [...sensibles, ...ordinaires].filter(estSensible)) assert.ok(trouves.includes(f), `sensible pour l’application, trouvé par le skill : ${f}`);
    for (const f of sensibles) assert.ok(trouves.includes(f), `trouvé : ${f}`);
    for (const f of ordinaires) assert.ok(!trouves.includes(f), `pas trouvé : ${f}`);
    // La détection des commandes redéfinissables : à la racine (`ls`) ou plus bas (`git ls-files`).
    const md = (db.prepare("UPDATE config SET review_security = '1' WHERE id = 1").run(), skill.skillMd(cfg(), { lang: 'fr' }));
    const cmd = md.match(/\(`(cd "\$\(git rev-parse --show-toplevel\)" && \{[^`]+\})`/)[1];
    const sortie = execFileSync('bash', ['-c', cmd], { cwd: path.join(dir, 'sub', 'deep'), encoding: 'utf8' });
    assert.ok(/\.claude/.test(sortie) && /sub\/\.Claude\/settings\.json/.test(sortie), 'trouvé à la racine et plus bas');
    db.prepare("UPDATE config SET review_security = '0' WHERE id = 1").run();
  });

  test('les règles de review actives, avec leur condition et leur portée ; une règle désactivée n’y est pas', () => {
    const repoId = Number(db.prepare("INSERT INTO repo (project, url, enabled, forge) VALUES ('grp/paiement', 'https://gitlab.test/grp/paiement.git', 1, 'gitlab')").run().lastInsertRowid);
    const gid = Number(db.prepare("INSERT INTO repo_group (name, created_at) VALUES ('backend', '2026-01-01')").run().lastInsertRowid);
    db.prepare("INSERT INTO review_rule (branch_match, content, enabled, created_at) VALUES ('PAY-', 'Vérifier les arrondis monétaires.', 1, '2026-01-01')").run();
    db.prepare("INSERT INTO review_rule (branch_match, path_match, content, enabled, repo_id, created_at) VALUES ('', 'migrations/**', 'Une migration est réversible.', 1, ?, '2026-01-01')").run(repoId);
    db.prepare("INSERT INTO review_rule (branch_match, content, enabled, group_id, created_at) VALUES ('hotfix/', 'Un hotfix porte son test de non-régression.', 1, ?, '2026-01-01')").run(gid);
    db.prepare("INSERT INTO review_rule (branch_match, content, enabled, created_at) VALUES ('SECRET-', 'RÈGLE DÉSACTIVÉE', 0, '2026-01-01')").run();
    const md = skill.skillMd(cfg(), { lang: 'fr' });
    assert.ok(md.includes('- si la branche courante contient « PAY- » · tous les dépôts\n  Vérifier les arrondis monétaires.'));
    assert.ok(md.includes('- si un fichier du diff correspond à `migrations/**` · seulement le dépôt grp/paiement\n  Une migration est réversible.'));
    assert.ok(md.includes('- si la branche courante contient « hotfix/ » · seulement les dépôts du groupe « backend »'));
    assert.ok(!md.includes('RÈGLE DÉSACTIVÉE') && !md.includes('SECRET-'), 'une règle désactivée ne part pas');
    assert.equal(skill.regles().length, 3);
  });

  /* LA BOUCLE DE CONVERGENCE EN SKILL : elle applique `branch-review` à chaque passe au lieu de le recopier, porte le
     seuil et le plafond des réglages, le gabarit de correction de la configuration, les arrêts de l'application —
     et ne pousse jamais. */
  test('branch-converge : applique branch-review sans le recopier, seuil et plafond des réglages, gabarit de correction, arrêts de l’application, jamais de push', () => {
    db.prepare("UPDATE config SET prompt_review = 'GABARIT-REVIEW {out_file}', prompt_fix = ?, converge_threshold = '8.5', converge_max_passes = '4' WHERE id = 1")
      .run('Corrige {source} vers {target}.\n=== RAPPORT ===\n{report}');
    const md = skill.convergeMd({ ...cfg(), review_security: '1', review_explain: '1' });
    assert.match(md, /^---\nname: branch-converge\ndescription: "[^\n]+"\n---\n/);
    assert.ok(!md.includes('GABARIT-REVIEW'), 'la review n’est pas recopiée : le skill branch-review la fait');
    assert.ok(md.includes('le skill `branch-review`') && md.includes('**sous-agent** neuf'), 'chaque review par branch-review, dans un sous-agent neuf');
    for (const outil of ['Agent ou Task sous Claude Code', '`task` sous Copilot', '`generalist` sous Gemini', '`spawn_agent` sous Codex']) assert.ok(md.includes(outil), `l’outil de délégation : ${outil}`);
    assert.ok(md.includes('**Cette délégation est obligatoire.**') && md.includes('« review non faite »'), 'pas de relecture par l’agent principal : il s’arrête');
    assert.ok(!md.includes('applique toi-même `branch-review`'), 'plus de repli où le correcteur se note lui-même');
    assert.ok(md.includes('fichier **nouveau**') && md.includes('git log -1 --format=%cI'), 'la preuve : un rapport neuf, plus récent que le dernier commit');
    assert.ok(md.includes('`.agents/skills/branch-review/`'), 'l’emplacement lu par Copilot, Gemini et Codex');
    assert.ok(md.includes('**Fixe la cible maintenant**') && md.includes('git rev-parse --verify origin/<cible>') && md.indexOf('**Fixe la cible maintenant**') < md.indexOf('## Étape 1'), 'la cible fixée et vérifiée en amont, là où l’on peut encore demander');
    assert.ok(md.includes('`/branch-converge [cible] [seuil] [passes]`') && md.includes('$ARGUMENTS'));
    assert.ok(md.includes('8.5 par défaut') && md.includes('4 par défaut') && md.includes('au moins 8.5/10'), 'seuil et plafond des réglages');
    assert.ok(md.includes('Corrige {source} vers {target}.\n=== RAPPORT ===\n(le rapport de la dernière review'), 'le gabarit de correction mot pour mot, le rapport renvoyé à son fichier');
    assert.ok(md.includes('« Note globale : X/10 »') && md.includes('« note illisible »'), 'la note lue dans sa ligne, sinon arrêt');
    for (const etat of ['« convergé »', '« régression »', '« plafond atteint »', '« rien à corriger »']) assert.ok(md.includes(etat), `l’arrêt ${etat}`);
    assert.ok(md.includes('inférieure ou égale à la précédente'), 'une note qui stagne arrête aussi');
    assert.ok(md.includes('git commit -m "convergence passe N"') && md.includes('le nom de la branche n’entre pas dans la commande') && md.includes('Jamais de push'), 'un commit local par passe, jamais poussé, sans nom de branche dans le shell');
    assert.ok(md.includes('**Configuration d’agent touchée par la branche**') && md.includes("':(top,icase,glob)**/.claude/**'") && md.includes("':(top,icase,glob)**/AGENTS.md'") && md.includes('--ignore-submodules=none -- ') && md.includes('accord explicite'), 'une branche qui touche la configuration des agents demande l’accord');
    assert.ok(md.includes('**avant** la section « Passe sécurité »') && md.includes('plusieurs notes différentes'), 'la note lue avant l’annexe sécurité, unique, hors blocs de code');
    assert.ok(md.includes('`git status --porcelain`') && md.includes('.git/info/exclude'), 'arbre propre, dossiers de travail exclus');
    assert.ok(md.includes('.branch-review/<branche>/<branche>-<date>-convergence.md'), 'le bilan à côté des rapports');
    assert.ok(!/Exporté le|\d{4}-\d{2}-\d{2}/.test(md), 'aucune date dans le skill');
    assert.ok(md.includes('sans l’explication optionnelle'));
    /* LA BOUCLE NE PARLE QUE DE CE QUE LE SKILL DE REVIEW PORTE : passe sécurité et explication décochées, elle
       ne cite ni l'une ni l'autre — une « section Passe sécurité » annoncée et jamais écrite fait chercher. */
    const nu = skill.convergeMd({ ...cfg(), review_security: '0', review_explain: '0' });
    assert.ok(!/sécurité »|explication optionnelle|\{\w+\}(?<!\{source\}|\{target\})/.test(nu.replace(/```text[\s\S]*?```/, '')), 'ni passe sécurité, ni explication, ni variable oubliée');
    assert.ok(nu.includes('« Note globale : X/10 » (ou « Overall score: X/10 »), hors bloc de code'), 'la phrase reste entière');
    assert.ok(nu.includes('à lire et appliquer), puis répondre'));
    assert.ok(nu.includes('Si la cible est la branche courante'), 'la cible se compare une fois fixée');
    assert.ok(!/mergerie/i.test(md), 'autonome');
    // Réglages hors bornes : bornés comme dans l'application.
    db.prepare("UPDATE config SET converge_threshold = '42', converge_max_passes = '0' WHERE id = 1").run();
    const borne = skill.convergeMd(cfg());
    assert.ok(borne.includes('10 par défaut') && borne.includes('1 par défaut'));
    i18n.setLang('en');
    const en = skill.convergeMd(cfg());
    assert.ok(en.includes('`/branch-converge [target] [threshold] [passes]`') && en.includes('Never push') && !/mergerie/i.test(en));
    i18n.setLang('fr');
    db.prepare("UPDATE config SET prompt_fix = '', converge_threshold = '8', converge_max_passes = '3' WHERE id = 1").run();
  });

  test('l’archive : `branch-review/SKILL.md` et `branch-converge/SKILL.md`, relus entrée par entrée identiques au texte', () => {
    const out = skill.construire(cfg(), { lang: 'fr' });
    assert.equal(out.nom, 'branch-review.zip');
    assert.deepEqual(out.fichiers, ['branch-review/SKILL.md', 'branch-converge/SKILL.md']);
    const entrees = dezipper(out.buffer);
    assert.deepEqual(entrees.map((e) => e.nom), ['branch-review/SKILL.md', 'branch-converge/SKILL.md']);
    assert.equal(entrees[0].data.toString('utf8'), skill.skillMd(cfg(), { lang: 'fr' }), 'le même texte que le générateur');
    assert.ok(/^---\nname: branch-review\n/.test(entrees[0].data.toString('utf8')));
    assert.ok(/^---\nname: branch-converge\n/.test(entrees[1].data.toString('utf8')));
  });
});
