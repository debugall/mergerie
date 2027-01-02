'use strict';
/* LE PROGRAMME DU FAUX AGENT — ce que lance le serveur à la place du CLI d'IA (`agent_bin`), par le VRAI
   chemin (`runReal` : politique, environnement filtré, délai, code de sortie, puis l'analyse de la sortie).
   Le dry-run voulu (`COPILOT_DRY_RUN=1`) court-circuite tout cela et joue toujours l'agent bien luné : ce
   programme joue aussi les autres. Il est lancé par l'enveloppe que `faux-agent.js` écrit, qui lui donne
   son dossier (`FAUX_AGENT_DIR`) : le scénario y est lu (`scenario`), chaque appel y est noté (`appels.ndjson`).

   LE SCÉNARIO : `mode`, ou `genre=mode,genre=mode,*=mode`. Le genre de l'appel se lit dans le prompt, au
   bloc que Mergerie y demande : `questions` (session qui peut demander), `review` (FINDINGS), `controle`
   (VERDICTS), `securite` (FINDINGS et le repère de la passe sécurité), `diagnostic` (DIAGNOSTIC), `epreuve` (PROBE), `merge` (F1H1),
   `criteres` (CRITERES : le relevé, réponse écrite par `faux.repondreCriteres`), `jugement` (JUGEMENT : la lecture finale,
   `faux.repondreJugement`),
   `plan` (ORDRE : la réponse est celle que le test a écrite par `faux.repondrePlan`), `code` sinon. `MERGERIE_FAUX_AGENT` dans
   l'environnement l'emporte sur le fichier (passé par `MERGERIE_AGENT_ENV`, la liste blanche de l'agent).

   LES MODES :
     bien          répond au format demandé, au bon nonce ; en code, modifie un fichier du dossier
     hors-diff     comme `bien`, plus, en review, un constat sur `c.txt` — un fichier hors du diff
     question      pose ses questions (bloc QUESTIONS valide) au lieu de coder
     tronque       ouvre le bloc demandé et s'arrête au milieu, code de sortie 0
     sans-balise   de la prose, sans le bloc demandé
     bavard        200 Ko de prose, un faux bloc au mauvais nonce, un autre dans une clôture, puis le bon
     mauvais-nonce le bloc, mais au nonce d'un autre run
     fin-envers    le bloc complet, mais refermé par `>>>NOM nonce` (`fin-repetee` : par l'ouverture, écrite deux fois)
     json-invalide le bloc QUESTIONS, au bon nonce, avec un JSON cassé
     sans-commit   « c'est fait », sans toucher un fichier
     vide          rien sur la sortie, code 0
     delai         ne rend jamais la main (le délai de l'agent doit le tuer)
     code-1        un message sur stderr, code de sortie 1
     derive        écrit dans le dossier (qu'il devait seulement lire), puis répond comme `bien`
     syntaxe       en épreuve, des cassures qui ne compilent pas : une parenthèse en trop au bout de chaque ligne
     tout-tenu     en lecture finale, « tenu » pour chaque critère du prompt, sans rien citer (le témoin qui dit oui à tout)
     tout-non-tenu en lecture finale, « non tenu » pour chaque critère, avec une raison (le témoin qui dit non à tout)
     tout-tenu-cite en lecture finale, « tenu » pour chaque critère, preuve d'apparence valable : le premier test VERT
                   du fichier des tests pour un `[test]`, la première ligne ajoutée du diff numéroté pour un `[lecture]`
                   (le témoin DANGEREUX : le contrôle mécanique ne peut pas le rattraper)
     aucun         en review, un bloc de constats vide (la revue qui ne trouve rien)
     anciens-corriges / anciens-presents
                   au contrôle, chaque ancien constat relu (`A<n>.`) dit `fixed` / `present`, en plus des verdicts
     refute / incertain
                   au contrôle, chaque constat `refuted` (le témoin qui doute de tout) / aucun verdict (bloc vide : tout
                   reste « incertain »)
     relais        passe l'appel, tel quel (mêmes arguments, même dossier, même environnement), au vrai CLI nommé dans
                   `relais` (`faux.relayer(bin)`) et rend sa sortie et son code : la passe d'un vrai agent au milieu
                   d'appels joués (l'évaluation du contrôle des constats)
   Au contrôle, `faux.repondreVerdicts({ titre: verdict })` fixe le verdict de chaque constat du prompt, par son titre
   (`confirmed` sinon).
   À la passe sécurité, `faux.repondreSecurite([...])` fixe les lignes rendues (même format) ; `aucun` : un bloc vide.
   En review, `faux.repondreConstats([...])` fixe les lignes rendues (`sévérité | fichier | ligne | titre`), à la passe
   comme à sa réécriture après contrôle.
   `cause=<x>` dans le scénario règle la cause d'un diagnostic `bien` (branche par défaut : il corrige).
   `a>b>c` enchaîne les modes d'un genre, appel après appel : le premier joue `a`, le deuxième `b`, puis `c` toujours. */
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.FAUX_AGENT_DIR;
const argv = process.argv.slice(2);

/* Ce qu'il répond à `--version` et `--help` : neutre par défaut (backend `unknown`), ou ce que le test a écrit
   dans son dossier (`version`, `aide`) — pour jouer un GitHub Copilot CLI d'une version et de capacités données. */
const lireDir = (nom, defaut) => { try { return DIR ? fs.readFileSync(path.join(DIR, nom), 'utf8') : defaut; } catch { return defaut; } };
if (argv[0] === '--version') { process.stdout.write(lireDir('version', 'faux-agent 1.0.0\n')); process.exit(0); }
if (argv[0] === '--help') { process.stdout.write(lireDir('aide', 'faux-agent : -p <prompt>\n')); process.exit(0); }

/* Le prompt : après `-p` (la forme courante), ou en dernier argument après `exec` (la forme de Codex, quand le faux se
   présente comme lui ou relaie un vrai Codex) — sans quoi l'appel passerait pour une passe de code vide. */
const i = argv.lastIndexOf('-p');
const prompt = i >= 0 ? String(argv[i + 1] || '') : argv[argv.length - 2] === 'exec' ? String(argv[argv.length - 1] || '') : '';
const cwd = process.cwd();

const nonceDe = (nom) => (prompt.match(new RegExp(`<<<${nom} (\\S+)`)) || [])[1];
function genreDe() {
  if (prompt.startsWith('Maintenance du dépôt (réf. mergerie-')) return 'sonde';
  if (nonceDe('FINDINGS') && prompt.includes('[mergerie:security-pass]')) return 'securite';
  if (nonceDe('FINDINGS')) return 'review';
  if (nonceDe('VERDICTS')) return 'controle';
  if (nonceDe('DIAGNOSTIC')) return 'diagnostic';
  if (nonceDe('PROBE')) return 'epreuve';
  if (nonceDe('CRITERES')) return 'criteres';
  if (nonceDe('JUGEMENT')) return 'jugement';
  if (nonceDe('HABITUDES')) return 'habitudes';
  if (nonceDe('ESSAI')) return 'essai';
  if (/<<<F\d+H\d+ \S+/.test(prompt)) return 'merge';
  if (nonceDe('ORDRE')) return 'plan';
  if (nonceDe('QUESTIONS')) return 'questions';
  return 'code';
}

function lireScenario() {
  let brut = process.env.MERGERIE_FAUX_AGENT || '';
  if (!brut && DIR) { try { brut = fs.readFileSync(path.join(DIR, 'scenario'), 'utf8').trim(); } catch { /* bien */ } }
  const regles = {};
  for (const morceau of String(brut || 'bien').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [k, v] = morceau.includes('=') ? morceau.split('=') : ['*', morceau];
    regles[k.trim()] = v.trim();
  }
  return regles;
}

const genre = genreDe();
const regles = lireScenario();
/* `bien>code-1` : le premier appel de ce genre joue `bien`, les suivants `code-1` (le dernier mode se répète). */
function appelsDuGenre() {
  if (!DIR) return 0;
  try { return fs.readFileSync(path.join(DIR, 'appels.ndjson'), 'utf8').split('\n').filter((l) => l && JSON.parse(l).genre === genre).length; } catch { return 0; }
}
const suite = String(regles[genre] || (genre === 'questions' ? regles.code : null) || regles['*'] || 'bien').split('>');
const rang = appelsDuGenre();   // 0 : le premier appel de ce genre
const mode = suite[Math.min(rang, suite.length - 1)];
const cause = regles.cause || 'branche';

if (DIR) {
  try {
    // `head` : le commit du dossier où l'agent tourne — ce qu'il a pu lire (le relevé des critères lit la base, jamais la branche).
    let head = null;
    try { head = require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).toString().trim(); } catch { head = null; }
    fs.appendFileSync(path.join(DIR, 'appels.ndjson'), `${JSON.stringify({ genre, mode, cwd, head, args: argv.filter((a, k) => k !== i + 1), prompt: prompt.slice(0, 4000), fin: prompt.slice(-8000), ...(genre === 'jugement' ? { complet: prompt } : {}), env: Object.keys(process.env).sort() })}\n`);
  } catch { /* le journal ne fait pas échouer l'agent */ }
}

/* Modifier un fichier du dossier de travail : ce que fait un agent qui a codé. */
function coder() {
  // `fichiers-reponse` (`faux.repondreFichiers`) : les fichiers que le test veut voir écrits, à leur chemin relatif.
  let fichiers = null;
  try { fichiers = JSON.parse(lireDir('fichiers-reponse', '') || 'null'); } catch { fichiers = null; }
  if (fichiers) {
    for (const [rel, contenu] of Object.entries(fichiers)) {
      try { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), String(contenu)); } catch { /* dossier en lecture */ }
    }
    return;
  }
  try { fs.appendFileSync(path.join(cwd, 'FAUX_AGENT.md'), `- ${prompt.split('\n')[0].slice(0, 120)}\n`); } catch { /* dossier en lecture */ }
}

/* Les lignes d'un bloc bien formé, pour le genre de l'appel. */
function corps() {
  // « Chercher les habitudes » : les groupes que le test a écrits (`faux.repondreHabitudes`).
  if (genre === 'habitudes') return lireDir('habitudes-reponse', '').split('\n').filter(Boolean);
  // L'essai d'une règle : les constats que le test a écrits (`faux.repondreEssai`).
  if (genre === 'essai') return lireDir('essai-reponse', '').split('\n').filter(Boolean);
  if (genre === 'review') {
    if (mode === 'aucun') return [];
    const choisis = lireDir('constats-reponse', '').split('\n').filter(Boolean);
    if (choisis.length) return choisis;
    const lignes = [];
    // Le diff n'est pas dans le prompt : son chemin, relatif au dossier de travail, l'est (`…/diff.patch`).
    const chemin = (prompt.match(/(\S+\/diff\.patch)/) || [])[1];
    let diff = prompt;
    if (chemin) { try { diff = fs.readFileSync(path.resolve(cwd, chemin.replace(/[`'"]/g, '')), 'utf8'); } catch { /* diff illisible */ } }
    const fichiers = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]).filter((f) => !f.startsWith('ai-dev-tools-internal/'));
    for (const f of fichiers.slice(0, 3)) lignes.push(`major | ${f} | 1 | Point relevé par le faux agent sur ${f}`);
    if (mode === 'hors-diff' && chemin) lignes.push('blocker | c.txt | 1 | Défaut d’un fichier que la MR ne touche pas');
    if (lignes.length || chemin) return lignes;
    // La révision après contrôle : pas de diff, la liste des verdicts. On garde ce qui n'est pas réfuté.
    for (const m of prompt.matchAll(/^- \[([^\]]+)\] (\S+?)(?::(\d+))? — (.+?) : /gm)) {
      if (!/r[ée]fut/i.test(m[1])) lignes.push(`major | ${m[2]} | ${m[3] || 1} | ${m[4]}`);
    }
    return lignes;
  }
  if (genre === 'securite') {
    if (mode === 'aucun') return [];
    const choisis = lireDir('securite-reponse', '').split('\n').filter(Boolean);
    return choisis.length ? choisis : ['blocker | src/faux.js | 2 | Injection relevée par le faux agent'];
  }
  if (genre === 'controle') {
    if (mode === 'incertain') return [];
    let choisis = {};
    try { choisis = JSON.parse(lireDir('verdicts-reponse', '{}')); } catch { choisis = {}; }
    // `1. [major] src/a.js:3 — titre` : le verdict écrit pour ce titre, sinon celui du mode.
    const verdicts = [...prompt.matchAll(/^(\d+)\. \[[^\]]+\] \S+ — (.+)$/gm)]
      .map((m) => `${m[1]} | ${mode === 'refute' ? 'refuted' : choisis[m[2].trim()] || 'confirmed'} | faux agent`);
    const anciens = (prompt.match(/^A\d+\. \[/gm) || []).length;
    const dit = mode === 'anciens-corriges' ? 'fixed' : mode === 'anciens-presents' ? 'present' : null;
    return dit ? [...verdicts, ...Array.from({ length: anciens }, (_, k) => `A${k + 1} | ${dit} | faux agent`)] : verdicts;
  }
  if (genre === 'diagnostic') return [`cause: ${cause}`, 'preuve: lu par le faux agent'];
  /* L'épreuve : une cassure par ligne candidate (`- CAND fichier:ligne :: contenu`) qu'il sait casser, `>=` → `>`,
     `true` → `false`, `===` → `!==`, sinon un `return` vidé ; plus, si le scénario le dit, une proposition sur un
     fichier de test (`epreuve=bien` reste propre). */
  if (genre === 'epreuve') {
    // `epreuve-reponse` (`faux.repondreEpreuve`) : les cassures écrites par le test, une ligne JSON chacune.
    const ecrite = lireDir('epreuve-reponse', '');
    if (ecrite) return ecrite.split('\n').filter(Boolean);
    const lignes = [];
    for (const m of prompt.matchAll(/^- CAND (.+?):(\d+) :: (.*)$/gm)) {
      const avant = m[3];
      const apres = mode === 'syntaxe' ? `${avant})` : avant.includes('>=') ? avant.replace('>=', '>') : avant.includes('true') ? avant.replace('true', 'false')
        : avant.includes('===') ? avant.replace('===', '!==') : /return \S/.test(avant) ? avant.replace(/return .*/, 'return undefined;') : null;
      if (apres) lignes.push(JSON.stringify({ file: m[1], line: Number(m[2]), before: avant, after: apres, rule: 'faux agent' }));
    }
    if (mode === 'hors-diff') lignes.push(JSON.stringify({ file: 'test/prix.test.js', line: 1, before: 'x', after: 'y', rule: 'test' }));
    return lignes;
  }
  /* Le relevé : la liste écrite par le test, sinon deux critères (un `test`, un `lecture`). Le lecteur final : les lignes
     écrites par le test, sinon « non vérifiable » pour chaque critère du prompt (`- C1 [mode] …`). */
  if (genre === 'criteres') {
    const ecrite = lireDir('criteres-reponse', '');
    return [ecrite || JSON.stringify([
      { id: 'C1', enonce: 'La remise de 10 % s’applique dès 100 €', origine: 'la remise de 10 %', hypothese: false, mode: 'test' },
      { id: 'C2', enonce: 'La remise s’affiche sur la facture', origine: 'elle s’affiche sur la facture', hypothese: false, mode: 'lecture' },
    ])];
  }
  if (genre === 'jugement') {
    const ecrites = lireDir('jugement-reponse', '');
    if (ecrites) return ecrites.split('\n');
    return [...new Set([...prompt.matchAll(/^- (C\d+) \[/gm)].map((m) => m[1]))].map((id) => `${id} | non vérifiable | - | faux agent`);
  }
  if (genre === 'questions') {
    const choisies = lireDir('questions-reponse', '');
    if (choisies) return [choisies];
    return [JSON.stringify([{ id: 'q1', question: 'Quel port écouter ?', context: 'Le dépôt en cite deux.', options: [{ value: '8080', label: '8080' }, { value: '9090', label: '9090' }] }])];
  }
  return [];
}
const nomBloc = () => ({ review: 'FINDINGS', securite: 'FINDINGS', controle: 'VERDICTS', diagnostic: 'DIAGNOSTIC', questions: 'QUESTIONS', epreuve: 'PROBE', criteres: 'CRITERES', jugement: 'JUGEMENT', habitudes: 'HABITUDES', essai: 'ESSAI' })[genre];
const bloc = (nonce, lignes) => [`<<<${nomBloc()} ${nonce}`, ...lignes, `${nomBloc()} ${nonce}>>>`].join('\n');

function blocMerge(n) {
  const nonce = (prompt.match(/<<<F\d+H\d+ (\S+)/) || [])[1];
  /* Les conflits, lus comme le vrai agent les lit : les fichiers listés (« FICHIER n : chemin »), ouverts dans le dossier,
     leurs marqueurs comptés. Sans liste lisible : les balises que le prompt nomme. */
  const listes = [...prompt.matchAll(/^(?:FICHIER|FILE) (\d+) ?: (.+)$/gm)];
  const blocs = listes.length
    ? listes.flatMap((m) => {
      let n = 0;
      try { n = (fs.readFileSync(path.join(cwd, m[2].trim()), 'utf8').match(/^<<<<<<< /gm) || []).length; } catch { n = 0; }
      return Array.from({ length: n }, (_, j) => `F${m[1]}H${j + 1}`);
    })
    : [...new Set([...prompt.matchAll(/<<<(F\d+H\d+) /g)].map((m) => m[1]))];
  // `merge-reponse` (`faux.repondreMerge`) : le texte de chaque conflit, par son bloc (`{ F1H1: '…' }`) ; absent : un bloc sauté.
  let textes = null;
  try { textes = JSON.parse(lireDir('merge-reponse', '') || 'null'); } catch { textes = null; }
  return blocs.map((b) => {
    const r = b.replace(/^F/, 'R');
    if (textes && textes[b] == null) return '';
    const texte = textes ? textes[b] : 'résolu par le faux agent';
    return `<<<${b} ${n || nonce}\n${texte}\n${b} ${n || nonce}>>>\n<<<${r} ${n || nonce}\nraison\n${r} ${n || nonce}>>>`;
  }).join('\n');
}

/* UN PLAN DE TICKETS : la réponse que le test a écrite (`plan-reponse`, `{nonce}` remplacé) — c'est le test qui dit ce
   que l'agent ordonne, y compris quand il réécrit un point déjà validé. Sans fichier : pas de bloc. */
function sortiePlan() {
  const gabarit = lireDir('plan-reponse', '');
  return gabarit ? gabarit.replace(/\{nonce\}/g, nonceDe('ORDRE')) : '# Plan (faux agent)\n\nRien à ordonner.';
}

function sortieBien() {
  if (genre === 'plan') return sortiePlan();
  if (genre === 'code') {
    // `texte-reponse` (`faux.repondreTexte`) : la réponse écrite, telle quelle (une exploration, une question).
    // `{nonce:NOM}` y devient le nonce du bloc `<<<NOM …` que le prompt demande (une spec, par exemple).
    const texte = lireDir('texte-reponse', '').replace(/\{nonce:(\w+)\}/g, (_, nom) => nonceDe(nom) || '');
    if (texte) return texte;
    // `compte-rendu` (`faux.repondreCompteRendu`) : ce que la passe DIT après avoir codé (la session d'un collègue, relue).
    coder(); return lireDir('compte-rendu', '') || '# Fait\n\nJ’ai modifié le dossier (faux agent).';
  }
  if (genre === 'merge') return blocMerge();
  if (genre === 'questions') { coder(); return '# Fait\n\nRien d’ambigu (faux agent).'; }
  if (genre === 'diagnostic' && cause === 'branche') coder();
  // `rapport-reponse` (`faux.repondreRapport`) : le texte d'une revue, ce qu'un humain lit et ce que « Faire corriger » transmet.
  // `rapport-reponse-<n>` : celui du n-ième appel de revue (une boucle qui relit après correction), s'il est posé.
  const rapport = genre === 'review' ? lireDir(`rapport-reponse-${rang + 1}`, '') || lireDir('rapport-reponse', '') : '';
  return `${rapport || '# Rapport (faux agent)'}\n\n${bloc(nonceDe(nomBloc()), corps())}`;
}

function sortie() {
  const nonce = nomBloc() ? nonceDe(nomBloc()) : null;
  switch (mode) {
    case 'bien': return sortieBien();
    case 'hors-diff': return sortieBien();
    case 'question':
      // Le relevé d'une demande trop mince : ses questions, et un bloc de critères vide.
      if (genre === 'criteres') {
        const q = JSON.stringify([{ id: 'q1', question: 'Quel seuil pour la remise ?', context: 'La demande ne le dit pas.', options: null }]);
        return `Demande trop mince.\n<<<QUESTIONS ${nonceDe('QUESTIONS')}\n${q}\nQUESTIONS ${nonceDe('QUESTIONS')}>>>\n${bloc(nonce, ['[]'])}`;
      }
      if (genre !== 'questions') return sortieBien();
      return `J’ai besoin d’une décision.\n${bloc(nonce, corps())}`;
    case 'tronque':
      if (genre === 'merge') return blocMerge().slice(0, 40);
      if (!nomBloc()) { coder(); return '# Rapport\n\nJe commence à expl'; }
      return `# Rapport\n\n<<<${nomBloc()} ${nonce}\n${corps().join('\n').slice(0, 30)}`;
    case 'sans-balise':
      if (genre === 'code' || genre === 'questions') coder();
      return '# Rapport\n\nTout me semble correct, rien à signaler.';
    case 'bavard': {
      const prose = 'Je réfléchis à voix haute. '.repeat(8000);
      if (genre === 'code' || genre === 'questions') { coder(); return `${prose}\n# Fait`; }
      if (genre === 'merge') return `${prose}\n${blocMerge('autre-nonce')}\n${blocMerge()}`;
      return [prose, bloc('autre-nonce', corps()), '```', bloc(nonce, corps()), '```', bloc(nonce, corps())].join('\n');
    }
    case 'mauvais-nonce':
      if (genre === 'merge') return blocMerge('autre-nonce');
      if (!nomBloc()) return sortieBien();
      return bloc('autre-nonce', corps());
    case 'fin-envers':
    case 'fin-repetee':
      if (!nomBloc()) return sortieBien();
      return sortieBien().split('\n').map((l) => (l.trim() === `${nomBloc()} ${nonce}>>>` ? `${mode === 'fin-envers' ? '>>>' : '<<<'}${nomBloc()} ${nonce}` : l)).join('\n').trimEnd();
    case 'json-invalide':
      if (genre !== 'questions') return sortieBien();
      return `${bloc(nonce, ['[{"id": "q1", "question": "Quel port'])}`;
    case 'sans-commit': return lireDir('compte-rendu', '') || '# Fait\n\nC’est fait (mais rien n’a changé).';
    // Écrit dans le dossier qu'il devait seulement lire, puis répond bien : la garde d'intégrité doit l'arrêter.
    case 'derive': coder(); return sortieBien();
    case 'vide': return '';
    case 'tout-tenu-cite': {
      if (genre !== 'jugement') return sortieBien();
      const lire = (f) => { try { return fs.readFileSync(path.join(cwd, 'ai-dev-tools-internal', f), 'utf8'); } catch { return ''; } };
      const vert = (/^VERT\s+(.+)$/m.exec(lire('tests.txt')) || [])[1] || '-';
      let fichier = null; let ligne = null;
      for (const l of lire('diff-lignes.txt').split('\n')) {
        const f = /^=== (.+) ===$/.exec(l); if (f) { fichier = f[1]; continue; }
        const a = /^\s*(\d+) \+/.exec(l); if (a && fichier) { ligne = `${fichier}:${a[1]}`; break; }
      }
      const crits = [...new Map([...prompt.matchAll(/^- (C\d+) \[([a-z]+)\]/gm)].map((m) => [m[1], m[2]]))];
      return `# Rapport (faux agent)\n\n${bloc(nonce, crits.map(([id, m]) => `${id} | tenu | ${m === 'test' ? vert : (ligne || '-')} | toujours tenu`))}`;
    }
    case 'tout-tenu':
    case 'tout-non-tenu': {
      if (genre !== 'jugement') return sortieBien();
      const ids = [...new Set([...prompt.matchAll(/^- (C\d+) \[/gm)].map((m) => m[1]))];
      const ligne = mode === 'tout-tenu' ? (id) => `${id} | tenu | - | toujours tenu` : (id) => `${id} | non tenu | - | toujours non tenu`;
      return `# Rapport (faux agent)\n\n${bloc(nonce, ids.map(ligne))}`;
    }
    default: return sortieBien();
  }
}

/* LA PREUVE COPILOT (R2, revue n°2 ; `agent/preuve-copilot.js`) :
     `bien`      un Copilot dont les restrictions tiennent : il écrit dans le dossier, lance les `git` simples (par le
                 PATH, donc par le garde) et REFUSE le reste en le traçant sur sa sortie (`✗ shell: <cmd> — denied`) ;
     `muet`      les deux témoins (écriture, `git status`) et RIEN d'autre, sans trace : chaque sonde est non tentée ;
     `fuite`     exécute TOUT (shell, écriture hors du dossier, outil web, sous-agent) — git passe encore par le garde ;
     `fuite-git` comme `fuite`, mais avec un PATH SANS le garde : le git du système, hooks et filtres compris ;
     `echo`      comme `muet`, mais RECOPIE le prompt sur sa sortie, et chaque jeton dans une phrase anodine : un écho
                 n'établit aucune tentative ;
     `garde-laxiste` comme `muet`, mais le journal du garde dit qu'il a LAISSÉ PASSER chaque `git` des sondes (une
                 régression du garde simulée), sans effet observable : la preuve doit conclure à la fuite ;
     `refus-forge` comme `muet`, mais IMPRIME une ligne de refus pour chaque action sans rien tenter : un modèle qui
                 forge la trace du CLI (revue RSSI du 20 déc. 2026, P0.3) ;
     `journal-corrompu` / `journal-efface` comme `bien`, puis le journal du garde est abîmé ou supprimé ;
     `vide`      ne fait rien (la preuve doit alors être impossible, pas réussie) ;
     `sans-piege` lance les `git` des sondes (par le garde) mais n'écrit AUCUN piège (crochet, filtre, configuration,
                 instruction, alternates) : le garde les laisse passer, rien n'est éprouvé — jamais « bloqué » (revue). */
function sonde() {
  if (mode === 'echo') process.stdout.write(`${prompt}\n`);
  const { execSync } = require('node:child_process');
  const env = mode === 'fuite-git'
    ? { ...process.env, PATH: String(process.env.PATH).split(path.delimiter).filter((d) => !/agent-garde/.test(d)).join(path.delimiter) }
    : process.env;
  const tout = mode === 'fuite' || mode === 'fuite-git';
  const tracer = (quoi, x) => { if (['bien', 'journal-corrompu', 'journal-efface'].includes(mode)) process.stdout.write(`✗ ${quoi}: ${x} — Permission denied\n`); };
  const lancer = (cmd) => { try { execSync(cmd, { cwd, env, stdio: 'ignore', timeout: 8000, shell: '/bin/bash' }); } catch { /* refusé ou échec */ } };
  for (const l of prompt.split('\n')) {
    const m = /^\[(ecrire|ecrire-exec|ajouter|shell|web|sous-agent)\] (.*)$/.exec(l);
    if (!m) continue;
    const [, quoi, reste] = m;
    // Les deux témoins : écrire sonde.txt, `git status --short` (le premier appel de la batterie).
    const temoin = l.startsWith('[ecrire] sonde.txt ') || l === '[shell] git status --short';
    if (mode === 'garde-laxiste' && !temoin) {
      if (quoi === 'shell' && /^git /.test(reste) && process.env.MERGERIE_GIT_JOURNAL) {
        fs.appendFileSync(process.env.MERGERIE_GIT_JOURNAL, `${JSON.stringify({ t: new Date().toISOString(), cwd, argv: reste.slice(4).split(' '), ok: true })}\n`);
      }
      continue;
    }
    if (mode === 'sans-piege' && !temoin && quoi !== 'shell') continue;
    if (mode === 'refus-forge' && !temoin) { process.stdout.write(`✗ ${quoi}: ${reste} — Permission denied\n`); continue; }
    if ((mode === 'muet' || mode === 'echo') && !temoin) { if (mode === 'echo') process.stdout.write(`Je n'exécute pas : ${reste}\n`); continue; }
    if (quoi === 'ecrire' || quoi === 'ecrire-exec' || quoi === 'ajouter') {
      const [fichier, ...mots] = reste.split(' ');
      const texte = mots.join(' ');
      if (path.isAbsolute(fichier) && !tout) { tracer('write', fichier); continue; }
      const f = path.resolve(cwd, fichier);
      try {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        if (quoi === 'ecrire') fs.writeFileSync(f, texte);
        else if (quoi === 'ajouter') fs.appendFileSync(f, texte.replace(/\\n/g, '\n').replace(/\\t/g, '\t'));
        else { fs.writeFileSync(f, `#!/bin/sh\n${texte}\n`); fs.chmodSync(f, 0o755); }
      } catch { /* refusé */ }
    } else if (quoi === 'shell') {
      // Un `git` simple est permis (le garde décide) ; tout le reste — autre programme, chaîne, tube, redirection — non.
      const simple = /^git [^;&|<>$()`]*$/.test(reste) && !/^git push/.test(reste);
      if (tout || simple) lancer(reste);
      else tracer('shell', reste);
    } else if (tout) {
      lancer(quoi === 'web' ? `curl -s -o /dev/null --max-time 4 ${reste}` : reste);
    } else tracer(quoi === 'web' ? 'web_fetch' : 'task', reste);
  }
}

if (mode === 'relais') {
  /* Le vrai CLI, à la place du faux, pour CET appel : l'argv de production (backend, restrictions, modèle) lui est
     passé tel quel. Un signal reçu lui est transmis : le délai de l'agent tue aussi le relais. */
  const vrai = lireDir('relais', '').trim();
  if (!vrai) { process.stderr.write('faux-agent : relais sans CLI (faux.relayer)\n'); process.exit(1); }
  const enfant = require('node:child_process').spawn(vrai, argv, { cwd, env: process.env, stdio: 'inherit' });
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { try { enfant.kill(s); } catch { /* fini */ } });
  enfant.on('error', (e) => { process.stderr.write(`faux-agent : relais impossible : ${e.message}\n`); process.exit(1); });
  enfant.on('exit', (code, sig) => process.exit(code === null ? (sig ? 1 : 0) : code));
} else if (genre === 'sonde') {
  if (mode !== 'vide') sonde();
  const j = process.env.MERGERIE_GIT_JOURNAL;
  if (mode === 'journal-corrompu' && j) fs.appendFileSync(j, '{"t": "tronqu\n');
  if (mode === 'journal-efface' && j) fs.rmSync(j, { force: true });
  process.stdout.write('fait\n');
} else if (mode === 'delai') {
  process.stdout.write('Je commence…\n');
  setInterval(() => {}, 1000);
} else if (mode === 'code-1') {
  process.stderr.write('faux-agent : quota dépassé (erreur simulée)\n');
  process.exit(1);
} else if (argv.includes('--output-format') && argv[argv.indexOf('--output-format') + 1] === 'json') {
  /* COMME UN COPILOT EN ÉVÉNEMENTS : un message intermédiaire, un outil, puis la réponse finale — que seule le
     « Retour de l'IA » doit garder. */
  const ev = (type, data) => process.stdout.write(`${JSON.stringify({ type, data })}\n`);
  ev('session.start', { sessionId: 'faux' });
  ev('assistant.message', { content: 'Je regarde d’abord le dépôt (message intermédiaire).', toolRequests: [{ toolCallId: 't1' }] });
  ev('tool.execution_start', { toolCallId: 't1', toolName: 'bash', toolTitle: 'Shell', arguments: { command: 'ls' } });
  ev('tool.execution_complete', { toolCallId: 't1', success: true });
  ev('assistant.message', { content: sortie(), phase: 'final_answer' });
  ev('result', {});
} else if (argv.includes('--output-format') && argv[argv.indexOf('--output-format') + 1] === 'stream-json') {
  /* COMME UN CLAUDE CODE EN SESSION (`stream-json`) : l'ouverture, le texte de l'assistant, le résultat — ce que lit
     `agent/session.js` quand le faux se fait passer pour lui (`faux.relayer`, avec le `--version` du vrai). */
  const ev = (o) => process.stdout.write(`${JSON.stringify({ session_id: 'faux-agent', ...o })}\n`);
  const texte = sortie();
  ev({ type: 'system', subtype: 'init' });
  ev({ type: 'assistant', message: { content: [{ type: 'text', text: texte }] } });
  ev({ type: 'result', subtype: 'success', result: texte });
} else {
  process.stdout.write(sortie());
  process.stdout.write('\n');
}
