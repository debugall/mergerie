'use strict';
/* CE QUE LA MODALE DE SESSION EMPORTE : skills, sous-agents (`@nom`), et l'agent qui la porte.
 *
 * Retrouver le nom exact d'un skill se faisait au `ls` dans `~/.claude/skills/`, et deviner
 * ensuite si l'agent l'avait vraiment utilisé. La modale les liste, les fait cocher, et la
 * demande s'autocomplète au « / ». Trois choses doivent tenir ensemble et se cassent
 * séparément : la liste (avec son filtre, exigé par `check-front` 13), l'insertion (qui ne
 * doit JAMAIS écrire sans sélection explicite), et ce qui part au serveur.
 *
 * Un seul `startApp()` : les `describe` ci-dessous partagent l'app et le navigateur. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// AVANT `startApp` : le scan lit cette variable, et `paths.js` fige les siennes au chargement.
const faussHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-home-'));
process.env.MERGERIE_CLAUDE_HOME = faussHome;

// eslint-disable-next-line import/order
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { cliquerAction } = require('./helpers/cartes');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();
const ecrire = (p, texte) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, texte, 'utf8'); };

describe('Session : skills et sous-agents', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repoId; let repoLibId; let racine;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    await app.configure();
    const r = await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/app', project: 'grp/app' });
    repoId = r.body.id;

    /* Un skill « de dépôt » suppose un clone. On le fabrique là où `cloneDirFor` ira le
       chercher, plutôt que de faire tourner une vraie session pour l'obtenir. */
    const cfg = (await app.api('GET', '/api/config')).body;
    const clone = path.join(cfg.clone_path, 'grp__app');
    ecrire(path.join(clone, '.claude/skills/revue-de-code/SKILL.md'),
      '---\nname: revue-de-code\ndescription: Relit un diff avec les conventions du dépôt.\n---\n\nRelis selon CONVENTIONS-MAISON.\n');
    ecrire(path.join(clone, '.claude/skills/reserve/SKILL.md'),
      '---\nname: reserve\ndescription: Reserve au modele.\nuser-invocable: false\n---\n');
    ecrire(path.join(clone, '.claude/agents/chercheur.md'),
      '---\nname: chercheur\ndescription: Cherche dans UN depot.\n---\n');
    ecrire(path.join(faussHome, '.claude/skills/perso/SKILL.md'),
      '---\nname: perso\ndescription: Le mien.\n---\n');
    // Un second dépôt, sans skill : une session à deux dépôts n'y trouve pas ceux du premier.
    repoLibId = (await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/lib', project: 'grp/lib' })).body.id;
    fs.mkdirSync(path.join(cfg.clone_path, 'grp__lib'), { recursive: true });
    // Une racine locale et un dossier : la saveur hors dépôt.
    racine = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-racine-'));
    fs.mkdirSync(path.join(racine, 'atelier'));
    assert.equal((await app.api('POST', '/api/local-roots', { path: racine, label: 'racine' })).status, 200);
    ecrire(path.join(faussHome, '.copilot/skills/cop-global/SKILL.md'), '---\nname: cop-global\ndescription: Copilot.\n---\nRegle-COPILOT.\n');
    ecrire(path.join(faussHome, '.copilot/agents/relit.agent.md'), '---\ndescription: Relit.\n---\n');
    await app.configure({ agent_backend: 'claude' });   // l'outil du poste ne doit pas décider de ce que `@` propose
    await app.api('POST', '/api/skills/rescan');

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
    try { fs.rmSync(faussHome, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(racine, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const ouvrirCodage = async () => {
    /* Une modale restée ouverte pose un voile qui intercepte tous les clics : un test en échec
       en ferait échouer quatre autres, et la vraie cause se perdrait dans la cascade. */
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    // Les skills vivent dans l'accordéon « Avancé », replié par défaut : on le déplie.
    if (!await page.locator('#taskAdvanced').evaluate((e) => e.open)) await page.locator('#taskAdvanced > summary').click();
    // La liste arrive d'un appel API : on attend qu'elle soit peuplée, pas qu'elle existe.
    await page.waitForFunction(() => document.querySelectorAll('#taskSkills [data-skill]').length > 0);
  };
  const fermer = async () => {
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal', { state: 'hidden' });
  };

  test('l’onglet Agents existe et porte son sous-onglet Skills', async () => {
    await page.locator('nav button[data-tab="agents"]').click();
    await page.waitForSelector('#tab-agents.active');
    await page.locator('#tab-agents .subnav [data-sub="skills"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#skillList .skill-row').length > 0);
    const noms = await page.$$eval('#skillList .skill-row strong', (els) => els.map((e) => e.textContent));
    for (const n of ['revue-de-code', 'reserve', 'chercheur', 'perso']) assert.ok(noms.includes(n), `${n} absent : ${noms}`);
  });

  test('le panneau Skills se filtre, et ne montre jamais un chemin absolu', async () => {
    await page.locator('#skillFilter').fill('perso');
    await page.waitForFunction(() => [...document.querySelectorAll('#skillList .skill-row')]
      .filter((e) => !e.hidden).length === 1);
    const visible = await page.$eval('#skillList .skill-row:not([hidden]) strong', (e) => e.textContent);
    assert.equal(visible, 'perso');
    const chemins = await page.$$eval('#skillList .skill-path', (els) => els.map((e) => e.textContent));
    for (const c of chemins) assert.ok(!c.startsWith('/'), `chemin absolu affiché : ${c}`);
    await page.locator('#skillFilter').fill('');
  });

  /* Cocher un sous-agent ne le transmettait pas : la case est partie, le `@nom` tapé dans la demande
     reste la seule façon de le désigner. */
  test('la modale liste les skills, sans case de sous-agent', async () => {
    await ouvrirCodage();
    const skills = await page.$$eval('#taskSkills [data-skill]', (els) => els.map((e) => e.dataset.skill));
    assert.ok(skills.some((s) => s.endsWith('|revue-de-code')), skills.join(','));
    assert.ok(skills.some((s) => s.endsWith('|perso')), skills.join(','));
    assert.ok(!skills.some((s) => s.endsWith('|chercheur')), 'un sous-agent ne doit pas être dans les skills');
    assert.equal(await page.locator('#taskSubagents').count(), 0);
  });

  test('le filtre MASQUE les lignes sans jamais décocher', async () => {
    // Filtrer en retirant du DOM ferait perdre un choix sans le dire.
    await page.locator('#taskSkills [data-skill$="|perso"]').check();
    await page.locator('#taskSkillFilter').fill('revue');
    await page.waitForFunction(() => {
      const l = document.querySelector('#taskSkills [data-skill$="|perso"]');
      return l && l.closest('label').hidden;
    });
    assert.equal(await page.locator('#taskSkills [data-skill$="|perso"]').isChecked(), true);
    await page.locator('#taskSkillFilter').fill('');
    await page.waitForFunction(() => !document.querySelector('#taskSkills [data-skill$="|perso"]').closest('label').hidden);
  });

  test('« / » propose les skills invocables, et Échap n’insère rien', async () => {
    const champ = page.locator('#taskPrompt');
    await champ.fill('Corrige le bug puis ');
    await champ.type('/re');
    await page.waitForSelector('.ac-menu:not([hidden])');
    const props = await page.$$eval('.ac-menu .combo-opt', (els) => els.map((e) => e.textContent.trim()));
    assert.ok(props.some((p) => p.startsWith('/revue-de-code')), props.join(','));
    // `user-invocable: false` : le CLI refuserait le `/nom`, on ne le propose donc pas.
    assert.ok(!props.some((p) => p.startsWith('/reserve')), props.join(','));
    await page.keyboard.press('Escape');
    // `waitForSelector` attend la VISIBILITÉ par défaut : sur un élément qu'on veut voir
    // disparaître, c'est une attente qui n'aboutit jamais.
    await page.waitForFunction(() => document.querySelector('.ac-menu').hidden);
    assert.equal(await champ.inputValue(), 'Corrige le bug puis /re', 'Échap ne doit rien insérer');
    // …et la modale, elle, est restée ouverte : Échap n'a fermé que le menu.
    assert.equal(await page.locator('#taskModal').isVisible(), true);
  });

  test('un menu ouvert intercepte Échap même si le focus a glissé ailleurs', async () => {
    /* LE DÉFAUT QUE CE TEST GARDE. Échap n'était intercepté qu'à la condition que la frappe
       vienne du champ qui avait ouvert le menu. Il suffisait que le focus glisse un instant —
       un rendu de liste, un repositionnement — pour que le menu reste affiché et qu'Échap
       tombe sur le gestionnaire global : la fenêtre se fermait, et la demande à moitié écrite
       partait avec elle. Vu sur un runner chargé, jamais sur une machine au repos.

       La touche est envoyée depuis `document.body`, et non par le clavier : c'est exactement
       la situation à décrire (« le menu est là, le focus n'y est plus »), et elle ne dure que
       le temps du délai de fermeture — l'attendre au clavier serait un pari sur l'horloge. */
    const champ = page.locator('#taskPrompt');
    await champ.fill('Corrige le bug puis ');
    await champ.type('/revu');
    await page.waitForSelector('.ac-menu:not([hidden])');
    const etat = await page.evaluate(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return {
        menuFerme: document.querySelector('.ac-menu').hidden,
        modaleOuverte: !document.querySelector('#taskModal').hidden,
        texte: document.querySelector('#taskPrompt').value,
      };
    });
    assert.deepEqual(etat, {
      menuFerme: true, modaleOuverte: true, texte: 'Corrige le bug puis /revu',
    });
  });

  test('Entrée insère le nom du skill dans la demande', async () => {
    const champ = page.locator('#taskPrompt');
    await champ.fill('Corrige le bug puis ');
    await champ.type('/revu');
    await page.waitForSelector('.ac-menu:not([hidden])');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#taskPrompt').value.includes('/revue-de-code '));
    assert.equal(await champ.inputValue(), 'Corrige le bug puis /revue-de-code ');
  });

  test('« @ » propose les sous-agents, pas les skills', async () => {
    const champ = page.locator('#taskPrompt');
    await champ.fill('Demande à ');
    await champ.type('@che');
    await page.waitForSelector('.ac-menu:not([hidden])');
    const props = await page.$$eval('.ac-menu .combo-opt', (els) => els.map((e) => e.textContent.trim()));
    assert.ok(props.some((p) => p.startsWith('@chercheur')), props.join(','));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#taskPrompt').value.includes('chercheur'));
    assert.match(await champ.inputValue(), /@"chercheur \(agent\)" $/);
  });

  test('« / » propose aussi un skill de Copilot ; « @ » seulement les sous-agents de l’outil de la session', async () => {
    const champ = page.locator('#taskPrompt');
    await champ.fill('Fais ');
    await champ.type('/cop-g');
    await page.waitForSelector('.ac-menu:not([hidden]) .combo-opt[data-v="/cop-global "]');
    await page.keyboard.press('Escape');
    await champ.fill('Demande à ');
    await champ.type('@');
    await page.waitForSelector('.ac-menu:not([hidden])');
    const props = await page.$$eval('.ac-menu .combo-opt', (els) => els.map((x) => x.textContent.trim()));
    assert.ok(!props.some((p) => p.startsWith('@relit')), props.join(','));
    await page.keyboard.press('Escape');
    const items = (await app.api('GET', '/api/skills')).body.items;
    assert.equal(items.find((x) => x.name === 'relit').mention, null);
    await app.configure({ agent_backend: 'copilot' });
    const cop = (await app.api('GET', '/api/skills')).body.items;
    assert.equal(cop.find((x) => x.name === 'relit').mention, 'le sous-agent relit');
    await app.configure({ agent_backend: 'claude' });
  });

  test('un `/nom` tapé part avec son texte : session, réédition, question et suivi', async () => {
    const cree = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Avec /cop-global', targets: [{ repo_id: repoId, branch: 'feature/tape' }] });
    assert.equal(cree.status, 200, cree.text);
    assert.match(cree.body.prompt, /^Avec \/cop-global\n\n[^]*Regle-COPILOT/);
    const encore = await app.api('PUT', `/api/tasks/${cree.body.id}`, { prompt: `${cree.body.prompt}\nEt vite.` });
    assert.equal(encore.status, 200, encore.text);
    const relu = (await app.api('GET', `/api/tasks/${cree.body.id}`)).body.task.prompt;
    assert.equal(relu.split('Regle-COPILOT').length, 2, 'recopié une seule fois');
    const q = await app.api('POST', '/api/questions', { prompt: 'Selon /cop-global ?' });
    assert.match(q.body.prompt, /Regle-COPILOT/);
    const { avecSkillsTapes } = require('../src/session/skills-demande');
    assert.match(avecSkillsTapes('task', cree.body.id, 'Reprends avec /cop-global'), /Regle-COPILOT/);
    assert.equal(avecSkillsTapes('task', cree.body.id, 'Reprends avec /revue-de-code'), 'Reprends avec /revue-de-code');
    // Un texte qui ne vient pas d'un formulaire (ticket, pipeline) ne fait charger aucun skill.
    const { champsDeSession } = require('../src/session/champs');
    assert.doesNotMatch(champsDeSession({ kind: 'code', prompt: 'x /cop-global', targets: [{ repo_id: repoId, branch: 'b' }] }).prompt, /Regle-COPILOT/);
  });

  test('un « / » au milieu d’un chemin n’ouvre aucun menu', async () => {
    // Sinon écrire `src/app.js` ferait surgir un menu à chaque barre oblique.
    const champ = page.locator('#taskPrompt');
    await champ.fill('');
    await champ.type('Regarde src/re');
    await page.waitForFunction(() => {
      const m = document.querySelector('.ac-menu');
      return !m || m.hidden;
    });
  });

  test('les skills cochés ouvrent le prompt de la session créée', async () => {
    // Le binaire du poste peut être Claude Code (`.env`) : on fixe un CLI qui ne charge pas `.claude/skills`.
    await app.configure({ agent_backend: 'copilot' });
    const champ = page.locator('#taskPrompt');
    await champ.fill('Ajoute un endpoint /health');
    await page.locator('#taskSkills [data-skill$="|revue-de-code"]').check();
    // Le test du filtre a laissé « perso » coché : on le retire pour que la ligne de tête
    // soit prévisible — et cela vérifie au passage que décocher se répercute bien.
    await page.locator('#taskSkills [data-skill$="|perso"]').uncheck();
    // Une branche est obligatoire en codage.
    await page.locator('#targetRows .target-row input.t-branch').first().fill('feature/skills');
    await page.locator('#taskSubmitOnly').click();
    await page.waitForSelector('#taskModal', { state: 'hidden' });
    const { body } = await app.api('GET', '/api/tasks');
    const t = (Array.isArray(body) ? body : body.tasks).find((x) => /health/.test(x.prompt));
    assert.ok(t, 'session introuvable');
    // Copilot ne charge pas `.claude/skills` : le skill est RECOPIÉ en tête, un `/revue-de-code` ne lui dirait rien.
    assert.match(t.prompt, /^Applique le skill « revue-de-code »/, t.prompt);
    assert.match(t.prompt, /CONVENTIONS-MAISON/);
    assert.match(t.prompt, /Ajoute un endpoint \/health/);
    await app.configure({ agent_backend: 'claude' });
  });

  /* Le `/nom` n'est écrit que là où le CLI le CHARGE : Claude Code, dans le dépôt qui porte le skill. */
  test('avec Claude Code : `/nom` sur le dépôt du skill, le texte recopié sur deux dépôts', async () => {
    await app.configure({ agent_backend: 'claude' });
    try {
      const skills = [{ name: 'revue-de-code', source: 'repo', repo_id: repoId }, { name: 'perso', source: 'user', repo_id: null }];
      const seul = await app.api('POST', '/api/tasks', {
        kind: 'code', prompt: 'Seul', targets: [{ repo_id: repoId, branch: 'feature/seul' }], skills,
      });
      assert.equal(seul.status, 200, seul.text);
      assert.match(seul.body.prompt, /^\/revue-de-code \/perso\n\nSeul/, seul.body.prompt);

      const deux = await app.api('POST', '/api/tasks', {
        kind: 'code', prompt: 'Deux',
        targets: [{ repo_id: repoId, branch: 'feature/deux' }, { repo_id: repoLibId, branch: 'feature/deux' }], skills,
      });
      assert.equal(deux.status, 200, deux.text);
      // L'agent de grp/lib ne trouverait pas `revue-de-code` ; celui du home, Claude le charge partout.
      assert.match(deux.body.prompt, /^\/perso\n\nApplique le skill « revue-de-code »/, deux.body.prompt);
      assert.match(deux.body.prompt, /CONVENTIONS-MAISON/);
    } finally {
      await app.configure({ agent_backend: 'claude' });
    }
  });

  /* La saveur hors dépôt a son propre envoi : les skills cochés y partaient à la poubelle. */
  test('hors dépôt, les skills cochés dans le formulaire ouvrent la demande', async () => {
    await app.configure({ agent_backend: 'copilot' });
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'local');
    await page.waitForSelector('#btnNewTask:not([hidden])');
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForSelector('#taskLocalDirRows .cb-search');
    await page.locator('#taskLocalDirRows .cb-search').first().click();
    const choix = page.locator('.combo-options:not([hidden]) .combo-opt[data-v$="atelier"]');
    await choix.click();
    await page.waitForFunction(() => /atelier$/.test(document.querySelector('#taskLocalDirRows .cb-search').value));
    if (!await page.locator('#taskAdvanced').evaluate((e) => e.open)) await page.locator('#taskAdvanced > summary').click();
    await page.waitForSelector('#taskSkills [data-skill$="|revue-de-code"]');
    await page.locator('#taskSkills [data-skill$="|revue-de-code"]').check();
    await page.locator('#taskPrompt').fill('Range le dossier atelier');
    await page.locator('#taskSubmitOnly').click();
    await page.waitForSelector('#taskModal', { state: 'hidden' });
    const { body } = await app.api('GET', '/api/local-tasks');
    const lt = (Array.isArray(body) ? body : body.tasks || body.items || []).find((x) => /atelier/.test(x.prompt || ''));
    assert.ok(lt, JSON.stringify(body).slice(0, 300));
    assert.match(lt.prompt, /^Applique le skill « revue-de-code »/, lt.prompt);
    assert.match(lt.prompt, /CONVENTIONS-MAISON/);
    assert.match(lt.prompt, /Range le dossier atelier$/);
    await app.configure({ agent_backend: 'claude' });
  });

  test('un skill non invocable est NOMMÉ dans le prompt, jamais préfixé d’un /', async () => {
    const r = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Refais la revue',
      targets: [{ repo_id: repoId, branch: 'feature/reserve' }],
      skills: [{ name: 'reserve', source: 'repo', repo_id: repoId }],
    });
    assert.equal(r.status, 200, r.text);
    assert.ok(!r.body.prompt.includes('/reserve'), r.body.prompt);
    assert.match(r.body.prompt, /reserve/);
  });

  /* ---------- La ligne Agent : un agent se lance depuis l'onglet Agents, la fenêtre le montre ---------- */

  test('une session ordinaire n’a pas de ligne Agent, mais la connaissance de domaine à joindre', async () => {
    await ouvrirCodage();
    assert.equal(await page.locator('#taskAgentRow').isVisible(), false);
    assert.equal(await page.locator('#taskConnaissanceRow').isVisible(), true);
    await fermer();
  });

  test('il est MASQUÉ hors dépôt et en question libre — et ignoré à la sauvegarde', async () => {
    // Un profil parle de dépôts ; sans dépôt, le proposer promettrait quelque chose de faux.
    for (const kind of ['local', 'ask']) {
      await page.locator('nav button[data-tab="task"]').click();
      await ongletSessions(page, kind);
      await page.locator('#btnNewTask').click();
      await page.waitForSelector('#taskModal:not([hidden])');
      assert.equal(await page.locator('#taskAgentRow').isVisible(), false, kind);
      await fermer();
    }
    // …et le champ existe toujours dans le formulaire unique : il est simplement inerte.
    assert.equal(await page.locator('#taskAgentRow').count(), 1);
    const r = await app.api('POST', '/api/questions', { prompt: 'Une question libre', label: '' });
    assert.equal(r.status, 200, r.text);
  });

  test('choisir un agent l’applique, et il est relu à l’édition de la session', async () => {
    const enq = (await app.api('GET', '/api/agents')).body.find((a) => a.builtin_key === 'investigator');
    const cree = (await app.api('POST', '/api/tasks', {
      kind: 'explore', prompt: 'Où est ce code ?', targets: [{ repo_id: repoId }], agent_id: enq.id,
    })).body;
    await page.locator('nav button[data-tab="task"]').click();
    await page.locator('#tab-task .subnav [data-kind="explore"]').click();
    await page.waitForFunction((id) => document.querySelector(`#taskList .task-row[data-task="${id}"]`), cree.id);
    await cliquerAction(page.locator(`#taskList .task-row[data-task="${cree.id}"] [data-tedit]`));
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction(() => {
      const c = document.querySelector('#taskAgentBox [data-combo="taskAgentVal"]');
      return c && c.value.length > 0;
    });
    assert.match(await page.locator('#taskAgentBox [data-combo="taskAgentVal"]').inputValue(), /Enquêteur/);
    // En lecture : on ne choisit plus un agent ici. La connaissance jointe n'a pas de sens pour un run d'agent.
    assert.equal(await page.locator('#taskAgentBox [data-combo="taskAgentVal"]').isDisabled(), true);
    assert.equal(await page.locator('#taskConnaissanceRow').isVisible(), false);
    // « Retirer l'agent » en refait une session ordinaire : la ligne part, la connaissance revient.
    await page.click('#taskAgentRetirer');
    await page.locator('#taskAgentRow').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#taskConnaissanceRow').isVisible(), true);
    await fermer();
  });

  /* « PLANIFIER D'ABORD » N'EXISTE PAS POUR UN AGENT (le serveur l'ignore) : la case restait affichée, cochable, et la
     session codait sans plan. Elle se retire avec un agent, revient quand on le retire. */
  test('un agent de codage retire « Planifier d’abord », « Retirer l’agent » la rend', async () => {
    const ag = (await app.api('POST', '/api/agents', { name: 'Codeur', kind: 'code' })).body;
    const cree = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Corrige le bug', targets: [{ repo_id: repoId, branch: 'ai/plan-agent' }], agent_id: ag.id, plan_first: true,
    })).body;
    assert.equal(cree.plan_first, 0, 'le serveur ignore la case pour un agent');
    await page.locator('nav button[data-tab="task"]').click();
    // L'édition, ouverte comme le fait le bouton de la carte (la liste de codage regroupe ses lignes autrement).
    await page.evaluate((id) => openTaskEdit(id), cree.id);
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.locator('#taskAgentRow').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#taskPlanFirstRow').hidden === true);
    await page.click('#taskAgentRetirer');
    await page.waitForFunction(() => document.querySelector('#taskPlanFirstRow').hidden === false);
    await fermer();
  });

  test('un agent supprimé laisse son nom lisible, et le combo devient inerte', async () => {
    const cree = (await app.api('POST', '/api/agents', { name: 'Passager', kind: 'explore' })).body;
    const t = (await app.api('POST', '/api/tasks', {
      kind: 'explore', prompt: 'Question du passager', targets: [{ repo_id: repoId }], agent_id: cree.id,
    })).body;
    await app.api('DELETE', `/api/agents/${cree.id}`);
    await page.locator('nav button[data-tab="task"]').click();
    await page.locator('#tab-task .subnav [data-kind="explore"]').click();
    await page.waitForFunction((id) => document.querySelector(`#taskList .task-row[data-task="${id}"]`), t.id);
    await cliquerAction(page.locator(`#taskList .task-row[data-task="${t.id}"] [data-tedit]`));
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction(() => {
      const c = document.querySelector('#taskAgentBox [data-combo="taskAgentVal"]');
      return c && c.value === 'Passager';
    });
    assert.equal(await page.locator('#taskAgentBox [data-combo="taskAgentVal"]').isDisabled(), true);
    await fermer();
  });

  test('l’autocomplétion vaut pour un champ de suivi CRÉÉ APRÈS le chargement', async () => {
    /* Les champs de suivi n'existent pas au chargement : ils naissent avec la carte, qui se
       redessine toutes les secondes et demie. Le câblage doit donc passer par la délégation —
       une référence gardée sur un textarea pointerait un élément déjà jeté. On fabrique ici un
       champ de suivi APRÈS coup, ce qui est exactement ce que fait le rendu d'une carte. */
    await page.evaluate(() => {
      const ta = document.createElement('textarea');
      ta.className = 'followup-text';
      ta.id = 'faux-suivi';
      document.body.appendChild(ta);
    });
    const champ = page.locator('#faux-suivi');
    await champ.click();
    await champ.type('Reprends avec /revu');
    await page.waitForSelector('.ac-menu:not([hidden])');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#faux-suivi').value.includes('/revue-de-code '));
    await page.evaluate(() => { document.querySelector('#faux-suivi').remove(); });
  });

  test('aucune erreur JavaScript pendant tout ce parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
