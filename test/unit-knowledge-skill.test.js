'use strict';
/* LA CONNAISSANCE EN SKILL : ce qui sort des notes de l'équipe, et sous quel nom. L'export lui-même se prouve à
   l'écran (`e2e-agents-domain`). */
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kskill-'));
let skill;
before(() => { skill = require('../src/agent/knowledge-skill'); });

test('les notes de l’équipe sortent en entier, quel que soit leur titre, et rien d’autre', () => {
  const r = skill.separerNotes(['# Carte', '## Pièges', 'garde 1', "## 3. Notes de l'équipe (interne)", 'SECRET 1', '### Détail', 'SECRET 2',
    '```bash', '# pas un titre', 'SECRET 3', '```', 'SECRET 4', '## Tests', 'garde 2', '### Team notes', 'SECRET 5', '### Suite', 'garde 3'].join('\n'));
  assert.doesNotMatch(r.sans, /SECRET/);
  assert.match(r.sans, /garde 1[\s\S]*garde 2[\s\S]*garde 3/);
  assert.equal(r.aDesNotes, true);
});
test('une section de notes vide ne propose pas de les joindre', () => {
  assert.equal(skill.separerNotes("## Notes de l'équipe\n\n## Tests\nx").aDesNotes, false);
  assert.equal(skill.separerNotes('## Tests\nx').aDesNotes, false);
});
test('le nom : minuscules, tirets, 64 caractères, sans tiret final', () => {
  assert.equal(skill.nomSkill('Accès « base » de données !'), 'acces-base-de-donnees');
  assert.equal(skill.nomSkill('!!'), '', 'rien de lisible : pas de nom inventé');
  const long = skill.nomSkill(`${'a'.repeat(63)} suite`);
  assert.ok(long.length <= 64 && !long.endsWith('-'));
});
test('le nom de l’application ne sort pas : en-tête retiré, tournure neutre, code cité intact', () => {
  require('../src/core/i18n').setLang('fr');
  const md = skill.sansApp(['# Sujet', '', '> Exploration du 12/09/2026 22:49:30 · amady/mergerie (`main`) · g/api (`dev`)', '', '---', '', '## Dépôts',
    '- **amady/mergerie** — NON concerné', '- supposition : Mergerie suit une autre cible', 'Mergerie voit tout. Le suivi de Mergerie aussi.',
    'Lire `.mergerie/x.yml`', '```', 'mergerie token', '```'].join('\n'));
  assert.equal(md, ['# Sujet', '', '## Dépôts', '- **un autre dépôt** — NON concerné', '- supposition : l\'outil de suivi suit une autre cible',
    'L\'outil de suivi voit tout. Le suivi de l\'outil de suivi aussi.', 'Lire `.mergerie/x.yml`', '```', 'mergerie token', '```'].join('\n'));
});
test('dans le doute, les notes sortent : clôture jamais fermée, fausse clôture, titre en gras', () => {
  for (const md of ['```js\nx\n## Notes de l\'équipe\nSECRET', '```a`b\n## Team notes\nSECRET', '## Team notes\n```\n```js\n# faux titre\nSECRET\n```\nSECRET',
    '**Notes de l’équipe**\nSECRET\n## Suite\ngarde', '   ## Team notes\nSECRET']) {
    const r = skill.separerNotes(md);
    assert.doesNotMatch(r.sans, /SECRET/, md);
    assert.equal(r.aDesNotes, true);
  }
  assert.match(skill.separerNotes('**Team notes**\nx\n## Suite\ngarde').sans, /garde/);
});
test('rien, dans SKILL.md, ne peut lancer une commande au chargement', () => {
  const f = '`';
  for (const md of [`rôle !${f}id${f}`, `!!${f}id${f}`, `${f.repeat(3)}!\nid\n${f.repeat(3)}`, `${f.repeat(3)} !!\nid`, `~~~!\nid`, '``!`! id ``!`', '`!`!`!id`']) {
    assert.doesNotMatch(skill.sansCommande(md), /!`|(`{3}|~{3})[ \t]*!/, md);
  }
  // Toutes les suites courtes de ces caractères : aucune ne doit survivre au nettoyage.
  let suites = [''];
  for (let n = 0; n < 8; n += 1) {
    suites = suites.flatMap((x) => ['`', '!', ' '].map((c) => x + c));
    for (const x of suites) assert.doesNotMatch(skill.sansCommande(x), /!`|`{3}[ \t]*!/, JSON.stringify(x));
  }
});
test('ni les fins de ligne Windows ni un bloc de code dans une puce ne referment la section des notes', () => {
  for (const md of ['## Team notes\n```bash\n# commentaire\nSECRET\n```\nSECRET\n## Suite\ngarde',
    '## Team notes\n- ```bash\n  # commentaire\n  SECRET\n  ```\n\n```\n# commentaire\nSECRET\n```\n## Suite\ngarde',
    '## Team notes\n1. - ~~~\n     # x\n     SECRET\n     ~~~\n```\n# x\nSECRET\n```\n## Suite\ngarde',
    '## Team notes\n> ```\n> # x\n> SECRET\n> ```\n   # retrait\nSECRET\n## Suite\ngarde']) {
    for (const fin of ['\n', '\r\n', '\r']) {
      const { sans } = skill.separerNotes(md.replace(/\n/g, fin));
      assert.doesNotMatch(sans, /SECRET/, JSON.stringify([md, fin]));
      assert.match(sans, /## Suite\ngarde/, JSON.stringify([md, fin]));
    }
  }
});
