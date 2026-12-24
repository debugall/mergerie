'use strict';
/* LA CHAÎNE DE VALIDATION D'UNE SESSION DE CODAGE (`jobs/chaine-verif.js`).
 *
 * Corps commun des fichiers `test/e2e-chaine-verif-<partie>.test.js` : d'un seul tenant, il dépassait le plafond de
 * 5 min par fichier sous charge. Chaque fichier monte sa propre application et joue sa partie.
 *
 * Sur de vrais dépôts, une vraie session (agent de test) qui pousse sa branche, et de vrais scripts :
 *   1. chaque vérificateur tourne sur la BASE puis sur la BRANCHE, l'un après l'autre ; un rouge se
 *      retente une fois ;
 *   2. un vérificateur qui ne couvre pas le dépôt de la session (celui du dépôt de tests) tourne quand
 *      même : le dépôt de la session est mis sur la base, puis sur la branche, dans le clone local ;
 *   3. base rouge deux fois : ce vérificateur s'arrête (« À toi », todo), les suivants continuent ;
 *      « Relancer » ne rejoue que lui ;
 *   4. un correctif poussé rejoue la BRANCHE de chaque vérificateur, pas la base ;
 *   5. un même vérificateur ne tourne jamais deux fois en même temps (clé de file) ;
 *   6. la fenêtre de session compose la chaîne dans l'ordre, la carte la montre.
 * Le côté est lu par le script dans le clone local : sur le SHA de main, c'est la base. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { cliquerAction } = require('./cartes');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./app');
const { ongletSessions } = require('./devia');

const { dispo } = navigateurDispo();


const PARTIES = ['diagnostic', 'reprise', 'ecran'];

function suiteChaineVerif(voulue) {
  if (!PARTIES.includes(voulue)) throw new Error(`partie inconnue : ${voulue}`);
  describe(`Chaîne de validation d’une session — ${voulue}`, () => {
    /* Le fichier d'origine, découpé : chaque fichier `e2e-chaine-verif-<partie>.test.js` monte sa propre application
       (le `before` ci-dessous) et ne joue que les tests de sa partie. */
    let courante = 'diagnostic';
    const partie = (p) => { courante = p; };
    const cas = (nom, ...reste) => { if (courante === voulue) test(nom, ...reste); };
    let app; let repo; let tests; let autre; let autreId; let repoId; let testsId; let bin; let cloneApp; let vTests; let vApp;

    before(async () => {
      app = await startApp();
      repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
      tests = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'tests-')), { branch: 'feature/scenarios' });
      // Le skill de diagnostic du dépôt de tests, sur sa branche par défaut.
      fs.mkdirSync(path.join(tests.work, '.claude/skills/diag-verif'), { recursive: true });
      fs.writeFileSync(path.join(tests.work, '.claude/skills/diag-verif/SKILL.md'),
        '---\nname: diag-verif\ndescription: Diagnostiquer un scénario rouge\n---\nMÉTHODE MAISON : relancer le scénario seul, puis lire ses captures.\n');
      execFileSync('git', ['add', '-A'], { cwd: tests.work });
      execFileSync('git', ['commit', '-qm', 'skill'], { cwd: tests.work });
      execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: tests.work });
      await app.configure();
      repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;
      testsId = (await app.api('POST', '/api/repos', { url: tests.url, project: 'grp/tests' })).body.id;
      // Un autre dépôt hors de la session : avec lui, le dépôt de tests ne se déduit plus.
      autre = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'autre-')));
      autreId = (await app.api('POST', '/api/repos', { url: autre.url, project: 'grp/autre' })).body.id;
      // Le clone LOCAL du dépôt de l'application : c'est là que le vérificateur du dépôt de tests le lit.
      const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'chaine-racine-'));
      cloneApp = path.join(racine, 'app');
      execFileSync('git', ['clone', '-q', repo.url, cloneApp], { stdio: 'pipe' });
      assert.equal((await app.api('POST', '/api/local-roots', { path: racine })).status, 200);

      bin = fs.mkdtempSync(path.join(os.tmpdir(), 'chaine-bin-'));
      /* Un script par vérificateur : il note le côté (base si le clone local est sur main), et échoue
         autant de fois que son fichier `fail-<nom>-<côté>` le demande. */
      const script = (nom, lireSha) => {
        const p = path.join(bin, `${nom}.sh`);
        fs.writeFileSync(p, `#!/bin/sh
  cur=$(${lireSha})
  if [ "$cur" = "${repo.mainSha}" ]; then cote=base; else cote=head; fi
  echo "$cote $cur" >> '${bin}/trace-${nom}'
  f='${bin}/fail-${nom}-'$cote
  n=$(cat "$f" 2>/dev/null || echo 0)
  if [ "$n" -gt 0 ]; then echo $((n-1)) > "$f"; cat '${bin}/cause' 2>/dev/null; exit 1; fi
  exit 0
  `, { mode: 0o755 });
        return p;
      };
      const creerV = async (nom, cmd, repos) => {
        const r = await app.api('POST', '/api/verifiers', {
          name: nom, kind: 'commands', commands: [cmd], timeout_s: 60, run_base: 0,
          repos: repos.map((id) => ({ repo_id: id, mode: 'worktree' })),
        });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        return r.body.id;
      };
      // Celui du dépôt de tests : il ne couvre PAS l'application, il la lit dans le clone local.
      vTests = await creerV('scenarios', script('scenarios', `git -C '${cloneApp}' rev-parse HEAD`), [testsId]);
      // Celui de l'application : il la couvre, et tourne dans son worktree.
      vApp = await creerV('unitaires', script('unitaires', 'git rev-parse HEAD'), [repoId]);
      /* Le clone du dépôt de tests par Mergerie : c'est là que se lisent ses skills (liste de la fenêtre, texte donné au
         diagnostic). Une vérification le crée en passant ; chaque partie le crée d'emblée, pour ne dépendre d'aucune autre. */
      assert.equal((await app.api('POST', `/api/repos/${testsId}/reclone`)).status, 200);
    });
    after(async () => { if (app) await app.stop(); });

    // La couverture réelle d'un vérificateur (ses dépôts déclarés), chargée après `startApp`.
    // eslint-disable-next-line global-require
    const groupesCouverture = (id) => require('../../src/data/groupes').couvertureVerifier(id);
    const cotes = (nom) => { try { return fs.readFileSync(path.join(bin, `trace-${nom}`), 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ')[0]); } catch { return []; } };
    const echouer = (nom, cote, n) => fs.writeFileSync(path.join(bin, `fail-${nom}-${cote}`), String(n));
    const vider = () => { for (const f of fs.readdirSync(bin)) if (/^(trace|fail)-/.test(f)) fs.unlinkSync(path.join(bin, f)); };
    const chaine = async (id) => (await app.api('GET', `/api/tasks/${id}/chaine`)).body;
    async function finie(id) {
      await attendreServeur(async () => {
        const c = await chaine(id);
        return c && c.status !== 'running';
      }, 'la chaîne s’arrête', 120000);
      await waitForJobs(app.api);
      return chaine(id);
    }
    async function session(branche, ids) {
      const t = await app.api('POST', '/api/tasks', {
        kind: 'code', prompt: `chaîne ${branche}`, auto_push: true, verify_chain: ids,
        targets: [{ repo_id: repoId, branch: branche }],
      });
      assert.equal(t.status, 200, JSON.stringify(t.body));
      assert.equal(t.body.verify_chain, JSON.stringify(ids), 'la chaîne est retenue, dans l’ordre');
      await app.api('POST', `/api/tasks/${t.body.id}/run`);
      return t.body.id;
    }

    cas('base puis branche, un vérificateur après l’autre ; un rouge se retente une fois ; le dépôt non couvert est mis sur la bonne ref', async () => {
      vider();
      echouer('scenarios', 'base', 1);
      const id = await session('ai/chaine-ok', [vTests, vApp]);
      const c = await finie(id);
      assert.equal(c.status, 'passed', JSON.stringify(c));
      assert.deepEqual(cotes('scenarios'), ['base', 'base', 'head'], 'base rouge, retentée verte, puis la branche');
      assert.deepEqual(cotes('unitaires'), ['base', 'head']);
      const ids = (await app.api('GET', `/api/tasks/${id}/chaine`)).body.steps.map((s) => [s.base.etat, s.head.etat]);
      assert.deepEqual(ids, [['pass', 'pass'], ['pass', 'pass']]);
      // L'ordre : tout le premier vérificateur passe avant le second.
      const lignes = app.db.prepare('SELECT verifier_id FROM verification WHERE chaine_id IS NOT NULL ORDER BY id').all().map((v) => v.verifier_id);
      assert.deepEqual(lignes, [vTests, vTests, vTests, vApp, vApp]);
      assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: cloneApp }).toString().trim(), 'main', 'le clone local est remis');
    });

    cas('base rouge deux fois : ce vérificateur attend, le suivant continue ; « Relancer » ne rejoue que lui', async () => {
      vider();
      echouer('scenarios', 'base', 2);
      const id = await session('ai/chaine-base', [vTests, vApp]);
      let c = await finie(id);
      assert.equal(c.status, 'attention');
      assert.equal(c.steps[0].base.etat, 'broken');
      assert.equal(c.steps[0].head.etat, 'waiting', 'la branche ne part pas sur une base cassée');
      assert.deepEqual([c.steps[1].base.etat, c.steps[1].head.etat], ['pass', 'pass'], 'le suivant ne dépend pas de lui');
      assert.ok(app.db.prepare("SELECT 1 FROM todo WHERE auto_kind = 'chaine_verif' AND auto_ref = ? AND status = 'open'").get(String(id)), 'une todo « À toi »');

      vider();   // la base est « corrigée »
      const r = await app.api('POST', `/api/tasks/${id}/chaine/relancer`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      c = await finie(id);
      assert.equal(c.status, 'passed');
      assert.deepEqual(cotes('scenarios'), ['base', 'head'], 'seul le vérificateur cassé repart');
      assert.deepEqual(cotes('unitaires'), [], 'le vert reste vert');
      assert.equal(app.db.prepare("SELECT 1 FROM todo WHERE auto_kind = 'chaine_verif' AND auto_ref = ? AND status = 'open'").get(String(id)), undefined, 'la todo est fermée');
    });

    cas('un correctif poussé à la main rejoue la branche de chacun, pas la base', async () => {
      vider();
      const id = await session('ai/chaine-main', [vTests, vApp]);
      assert.equal((await finie(id)).status, 'passed');
      vider();
      await app.api('POST', `/api/tasks/${id}/followup`, { instruction: 'Renomme la variable' });
      await waitForJobs(app.api);
      const c = await finie(id);
      assert.equal(c.status, 'passed', JSON.stringify(c));
      assert.deepEqual(cotes('scenarios'), ['head'], 'la branche du vérificateur déjà vert est rejouée');
      assert.deepEqual(cotes('unitaires'), ['head'], 'la base, elle, ne repart pas');
    });

    /* ---------------- étape 2 : le diagnostic par la session de la feature ---------------- */

    const passes = (id) => app.db.prepare("SELECT prompt, output_path FROM agent_pass WHERE scope = 'task' AND task_id = ? ORDER BY id").all(id);

    cas('branche rouge deux fois : la session diagnostique (cause branche), corrige, et la chaîne rejoue la branche', async () => {
      vider();
      echouer('scenarios', 'head', 2);
      const id = await session('ai/chaine-diag', [vTests, vApp]);
      const c = await finie(id);
      assert.equal(c.status, 'passed', JSON.stringify(c));
      assert.deepEqual(cotes('scenarios'), ['base', 'head', 'head', 'head'], 'rouge deux fois, puis vert sur le correctif');
      assert.deepEqual(cotes('unitaires'), ['base', 'head'], 'la chaîne a attendu le diagnostic, puis a continué');
      assert.equal(c.steps[0].diag.cause, 'branche');
      assert.equal(c.steps[0].diag.rounds, 1);
      const diag = passes(id).find((p) => /<<<DIAGNOSTIC /.test(p.prompt));
      assert.ok(diag, 'la session a reçu la consigne de diagnostic, en suivi');
      assert.match(diag.prompt, /scenarios/);
      assert.match(diag.prompt, /grp\/tests/, 'elle nomme le dépôt de tests');
      assert.ok(app.db.prepare('SELECT 1 FROM task_context_repo WHERE task_id = ? AND repo_id = ?').get(id, testsId),
        'le dépôt de tests est monté en lecture seule');
    });

    cas('cause « environnement » : rien n’est touché, la chaîne s’arrête sur « À toi » avec le diagnostic, sans nouveau tour', async () => {
      vider();
      echouer('unitaires', 'head', 9);
      fs.writeFileSync(path.join(bin, 'cause'), 'DRYRUN_CAUSE=environnement');
      const id = await session('ai/chaine-env', [vApp]);
      const c = await finie(id);
      fs.unlinkSync(path.join(bin, 'cause'));
      assert.equal(c.status, 'attention');
      assert.equal(c.steps[0].head.etat, 'broken');
      assert.equal(c.steps[0].diag.cause, 'environnement');
      assert.match(c.steps[0].diag.preuve, /simulé/);
      assert.deepEqual(cotes('unitaires'), ['base', 'head', 'head'], 'pas de correctif : la branche ne repart pas');
      assert.equal(passes(id).filter((p) => /<<<DIAGNOSTIC /.test(p.prompt)).length, 1, 'un seul diagnostic sur ces commits');
      assert.ok(app.db.prepare("SELECT 1 FROM todo WHERE auto_kind = 'chaine_verif' AND auto_ref = ? AND status = 'open'").get(String(id)));
      // Cause hors du code : rejouer a du sens (l'environnement a pu être réparé) — pas annoncé « sans changement ».
      assert.equal(c.rejeu_sans_changement, false);
      assert.equal(c.steps[0].corrigeable, true, 'corriger reste possible : c’est l’utilisateur qui tranche');
    });

    cas('deux tours de diagnostic au plus, puis « À toi »', async () => {
      vider();
      echouer('unitaires', 'head', 99);
      const id = await session('ai/chaine-cap', [vApp]);
      const c = await finie(id);
      assert.equal(c.status, 'attention', JSON.stringify(c));
      assert.equal(c.steps[0].diag.rounds, 2);
      assert.deepEqual(cotes('unitaires'), ['base', 'head', 'head', 'head', 'head', 'head', 'head'], 'deux rouges par commit, trois commits');
      assert.equal(passes(id).filter((p) => /<<<DIAGNOSTIC /.test(p.prompt)).length, 2);
    });

    /* DEUX VÉRIFICATEURS QUI CASSENT TOUJOURS SUR LA BRANCHE, VERTS SUR LA BASE : chacun a ses deux tours, mais la
       chaîne n'en enchaîne que trois en tout — sans quoi N vérificateurs qui se recassent l'un l'autre feraient 2 × N
       passes d'agent. « Relancer » rend ses tours à la chaîne. */
    cas('trois tours de diagnostic au plus pour toute la chaîne, même avec plusieurs vérificateurs rouges', async () => {
      vider();
      echouer('scenarios', 'head', 99);
      echouer('unitaires', 'head', 99);
      const id = await session('ai/chaine-cap-chaine', [vTests, vApp]);
      const c = await finie(id);
      assert.equal(c.status, 'attention', JSON.stringify(c));
      assert.equal(c.steps[0].diag.rounds, 2, 'le premier a eu ses deux tours');
      assert.equal(c.steps[1].diag.rounds, 1, 'le second n’a eu que le tour qui restait à la chaîne');
      assert.equal(passes(id).filter((p) => /<<<DIAGNOSTIC /.test(p.prompt)).length, 3);
      assert.equal(c.steps[1].head.etat, 'broken');

      // « Relancer » : la chaîne retrouve ses tours, le second vérificateur repart en diagnostic.
      assert.equal((await app.api('POST', `/api/tasks/${id}/chaine/relancer`)).status, 200);
      const apres = await finie(id);
      assert.equal(apres.status, 'attention');
      assert.ok(passes(id).filter((p) => /<<<DIAGNOSTIC /.test(p.prompt)).length > 3, 'de nouveaux tours après « Relancer »');
      assert.ok(passes(id).filter((p) => /<<<DIAGNOSTIC /.test(p.prompt)).length <= 6, 'et encore trois au plus');
    });

    /* LA BRANCHE CASSE TOUJOURS, LES DIAGNOSTICS SONT ÉPUISÉS : « Relancer » rejouerait les mêmes commits pour le même
       rouge. « Corriger avec l'agent » reprend la session avec l'échec, même au-delà du plafond ; elle pousse, et la
       chaîne rejoue la branche d'elle-même. */
    cas('diagnostics épuisés : « Corriger avec l’agent » reprend la session, qui pousse, et la chaîne rejoue la branche', async () => {
      vider();
      echouer('unitaires', 'head', 6);
      const id = await session('ai/chaine-corriger', [vApp]);
      const c = await finie(id);
      assert.equal(c.status, 'attention', JSON.stringify(c));
      assert.equal(c.steps[0].diag.rounds, 2);
      assert.equal(c.rejeu_sans_changement, true, 'mêmes commits, cause dans la branche : rejouer redonnerait le même rouge');
      assert.equal(c.steps[0].corrigeable, true);
      // La frise (carte de session, cockpit) propose le même geste.
      const frise = (await app.api('GET', '/api/tasks')).body.find((x) => x.id === id);
      assert.deepEqual(frise.workflow.continuer, { action: 'chaine-corriger', etape: 0 });

      // Le prompt se relit avant de partir, et s'ajuste : une directive ajoutée, le bloc DIAGNOSTIC effacé par erreur.
      const apercu = await app.api('GET', `/api/tasks/${id}/chaine/corriger?index=0`);
      assert.equal(apercu.status, 200, JSON.stringify(apercu.body));
      assert.equal(apercu.body.verifier_name, 'unitaires');
      assert.match(apercu.body.consigne, /te demande de CORRIGER/);
      const sansBloc = apercu.body.consigne.slice(0, apercu.body.consigne.indexOf('<<<DIAGNOSTIC'));
      const r = await app.api('POST', `/api/tasks/${id}/chaine/corriger`, { index: 0, consigne: `${sansBloc}\nDIRECTIVE-MAISON : regarde d’abord le cache.` });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const apres = await finie(id);
      assert.equal(apres.status, 'passed', JSON.stringify(apres));
      assert.equal(apres.steps[0].diag.rounds, 3, 'au-delà du plafond : c’était demandé');
      const envoyee = passes(id).filter((p) => /DIRECTIVE-MAISON/.test(p.prompt));
      assert.equal(envoyee.length, 1, 'la consigne ajustée est celle qui part');
      assert.match(envoyee[0].prompt, /<<<DIAGNOSTIC [0-9a-f]+/, 'le bloc effacé est remis : la chaîne lit la conclusion');
      const consignes = passes(id).filter((p) => /<<<DIAGNOSTIC /.test(p.prompt));
      assert.equal(consignes.length, 3);
      assert.match(consignes[consignes.length - 1].prompt, /te demande de CORRIGER/);
      // La commande en échec est nommée, avec son code de sortie : de quoi reproduire, même si le journal a été tronqué.
      assert.match(consignes[consignes.length - 1].prompt, /commandes du vérificateur, dans l’ordre/);
      assert.match(consignes[consignes.length - 1].prompt, /\[code de sortie 1\] .*unitaires\.sh/);
      // Elle a poussé : la carte et la frise le disent, avec le commit.
      const sha = app.db.prepare('SELECT commit_sha FROM task_target WHERE task_id = ?').get(id).commit_sha;
      assert.equal(apres.steps[0].diag.pousse, true);
      assert.equal(apres.steps[0].diag.sha, sha.slice(0, 8));
      // La frise nomme ce tour « Correction », pas « Diagnostic ».
      const etape = (await app.api('GET', '/api/tasks')).body.find((x) => x.id === id).workflow.etapes.find((e) => e.cle === 'diag');
      assert.equal(etape.corriger, true);
      assert.equal(etape.pousse, true);
      assert.equal(apres.steps[0].diag.corriger, true);
      assert.ok(!app.db.prepare("SELECT 1 FROM todo WHERE auto_kind = 'chaine_verif' AND auto_ref = ? AND status = 'open'").get(String(id)), 'la todo « À toi » est fermée');
      // Rien à corriger sur une étape verte.
      const refus = await app.api('POST', `/api/tasks/${id}/chaine/corriger`, { index: 0 });
      assert.equal(refus.status, 400);
    });

    partie('reprise');
    cas('« Corriger avec l’agent » sans rien pousser (les tests passent chez lui) : la branche est rejouée et la chaîne avance', async () => {
      vider();
      echouer('unitaires', 'head', 2);
      fs.writeFileSync(path.join(bin, 'cause'), 'DRYRUN_CAUSE=environnement');   // le diagnostic, puis la correction, ne touchent à rien
      const id = await session('ai/chaine-corriger-rien', [vApp]);
      const c = await finie(id);
      assert.equal(c.status, 'attention', JSON.stringify(c));
      const sha = app.db.prepare('SELECT commit_sha FROM task_target WHERE task_id = ?').get(id).commit_sha;
      const r = await app.api('POST', `/api/tasks/${id}/chaine/corriger`, { index: 0 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const apres = await finie(id);
      fs.unlinkSync(path.join(bin, 'cause'));
      assert.equal(app.db.prepare('SELECT commit_sha FROM task_target WHERE task_id = ?').get(id).commit_sha, sha, 'aucun commit poussé');
      assert.equal(apres.status, 'passed', JSON.stringify(apres));
      assert.deepEqual(cotes('unitaires'), ['base', 'head', 'head', 'head'], 'la branche rejouée une fois, sur les mêmes commits');
      assert.equal(apres.steps[0].diag.pousse, false, 'la frise et la carte disent « aucun commit »');
      // La branche est verte : le diagnostic « environnement » d'avant n'attend plus personne — la frise n'est pas orange.
      const ligne = (await app.api('GET', '/api/tasks')).body.find((x) => x.id === id);
      assert.equal(ligne.workflow.etapes.find((e) => e.cle === 'diag').etat, 'fait');
      assert.equal(ligne.workflow.continuer, null, 'pas de « Continuer » sur une chaîne passée');
    });

    cas('le skill de diagnostic du dépôt de tests est suivi : son texte est dans la consigne', async () => {
      vider();
      echouer('unitaires', 'head', 2);
      const t = await app.api('POST', '/api/tasks', {
        kind: 'code', prompt: 'chaîne skill', auto_push: true, verify_chain: [vApp],
        verify_chain_skill: { name: 'diag-verif', repo_id: testsId }, targets: [{ repo_id: repoId, branch: 'ai/chaine-skill' }],
      });
      assert.equal(JSON.parse(t.body.verify_chain_skill).name, 'diag-verif');
      await app.api('POST', `/api/tasks/${t.body.id}/run`);
      const c = await finie(t.body.id);
      assert.equal(c.status, 'passed', JSON.stringify(c));
      const diag = passes(t.body.id).find((p) => /<<<DIAGNOSTIC /.test(p.prompt));
      assert.match(diag.prompt, /MÉTHODE MAISON : relancer le scénario seul/, 'le corps du SKILL.md est recopié');
      const sans = await app.api('POST', '/api/tasks', {
        kind: 'code', prompt: 'p', auto_push: true, verify_chain: [vApp], verify_chain_skill: { name: '../x', repo_id: testsId }, targets: [{ repo_id: repoId, branch: 'ai/z' }],
      });
      assert.equal(sans.body.verify_chain_skill, null, 'un nom de skill qui sortirait du dossier est refusé');
    });

    cas('une chaîne jamais partie (code poussé, puis arrêt) : « Continuer » la démarre et elle va au bout', async () => {
      vider();
      const id = await session('ai/chaine-demarrer', [vApp]);
      await finie(id);
      // Comme si la session s'était arrêtée avant de lancer sa chaîne.
      app.db.prepare('DELETE FROM verif_chaine WHERE task_id = ?').run(id);
      const ligne = async () => Object.values((await app.api('GET', '/api/cockpit')).body).flat().find((l) => l && l.task_id === id);
      const avant = await ligne();
      assert.deepEqual(avant.workflow.continuer, { action: 'chaine' });
      assert.equal((await app.api('POST', `/api/tasks/${id}/chaine/relancer`)).status, 200);
      const c = await finie(id);
      assert.equal(c.status, 'passed', JSON.stringify(c));
      assert.equal((await ligne()).workflow.continuer, null);
    });

    /* LE DÉPÔT DE TESTS : réglé une fois pour tous les vérificateurs (Réglages → Vérificateurs), surchargé par
       vérificateur. L'étape tests elle-même : `test/e2e-chaine-tests.test.js`. */
    cas('le dépôt de tests se règle, se relit, et un dépôt inconnu est refusé', async () => {
      const pose = await app.api('PUT', '/api/config', { test_repo: 'gitlab/grp/tests' });
      assert.equal(pose.status, 200, JSON.stringify(pose.body));
      assert.equal((await app.api('GET', '/api/config')).body.test_repo, 'gitlab/grp/tests');
      const inconnu = await app.api('PUT', '/api/config', { test_repo: 'gitlab/grp/nulle-part' });
      assert.equal(inconnu.status, 400);
      assert.match(inconnu.body.error, /nulle-part/);
      assert.equal((await app.api('GET', '/api/config')).body.test_repo, 'gitlab/grp/tests', 'le refus ne touche à rien');
      await app.api('PUT', '/api/config', { test_repo: '' });
      assert.equal((await app.api('GET', '/api/config')).body.test_repo, '');
    });

    cas('un vérificateur peut surcharger le dépôt de tests : sa valeur passe avant le réglage général ; un dépôt de la session n’en est pas un', async () => {
      // eslint-disable-next-line global-require
      const { apercuDepots } = require('../../src/jobs/chaine-scenario');
      const v = (await app.api('POST', '/api/verifiers', {
        name: 'scenarios-surcharge', kind: 'commands', commands: ['true'], timeout_s: 60, test_repo: 'gitlab/grp/autre',
        repos: [{ repo_id: testsId, mode: 'worktree' }, { repo_id: autreId, mode: 'worktree' }],
      })).body;
      assert.equal(v.test_repo, 'gitlab/grp/autre', 'enregistré avec le vérificateur');
      const inconnu = await app.api('PUT', `/api/verifiers/${v.id}`, { test_repo: 'gitlab/grp/nulle-part' });
      assert.equal(inconnu.status, 400);
      const projets = (ids, session = [repoId]) => apercuDepots(ids, session).depots.map((d) => d.project);
      await app.api('PUT', '/api/config', { test_repo: 'gitlab/grp/tests' });
      try {
        assert.deepEqual(projets([v.id]), ['grp/autre'], 'la surcharge du vérificateur gagne');
        assert.deepEqual(projets([vTests]), ['grp/tests'], 'les autres gardent le réglage général');
        assert.deepEqual(projets([v.id, vTests]).sort(), ['grp/autre', 'grp/tests'], 'dédoublonnés, un par dépôt');
        assert.deepEqual(projets([vTests], [repoId, testsId]), [], 'un dépôt de la session est en zone Session, pas un dépôt de tests');
        // Vidée : le réglage général reprend ; sans réglage du tout, aucun dépôt de tests séparé (cas normal).
        assert.equal((await app.api('PUT', `/api/verifiers/${v.id}`, { test_repo: '' })).body.test_repo, null);
        assert.deepEqual(projets([v.id]), ['grp/tests']);
        await app.api('PUT', '/api/config', { test_repo: '' });
        assert.deepEqual(projets([v.id, vTests]), []);
      } finally {
        await app.api('PUT', '/api/config', { test_repo: '' });
        await app.api('DELETE', `/api/verifiers/${v.id}`);
      }
    });

    cas('un même vérificateur ne tourne jamais deux fois en même temps', async () => {
      // eslint-disable-next-line global-require
      const file = require('../../src/jobs/file');
      const ligne = (verifierId, repo) => app.db.prepare(`INSERT INTO verification (verifier_id, verifier_name, status, targets_json, created_at)
        VALUES (?, 'x', 'done', ?, ?)`).run(verifierId, JSON.stringify([{ repo_id: repo }]), new Date().toISOString()).lastInsertRowid;
      const a = file.jobKeys({ kind: 'verify', verificationId: ligne(vTests, testsId) });
      const b = file.jobKeys({ kind: 'verify', verificationId: ligne(vTests, repoId) });
      const autre = file.jobKeys({ kind: 'verify', verificationId: ligne(vApp, 99) });
      assert.equal(file.keysClash(a, b), true, 'même vérificateur, dépôts différents : il attend');
      assert.equal(file.keysClash(a, autre), false, 'un autre vérificateur sur un autre dépôt tourne en même temps');
    });

    /* DES DOSSIERS SALES CHEZ PLUSIEURS VÉRIFICATEURS : seul celui d'un dépôt DE LA SESSION refuse. Le clone local de
       l'application (que deux vérificateurs mettent en position) doit passer sur la base puis la branche : modifié, la
       chaîne le nomme sans rien lancer ni toucher. Le clone du dépôt de tests (en place pour le deuxième) est HORS de la
       session : pris tel quel, modifications comprises — il n'est pas nommé, et il n'a pas bougé après la passe. */
    cas('des dossiers en place modifiés : seul celui d’un dépôt de la session refuse, le dépôt hors session est pris tel quel', async () => {
      vider();
      const cloneTests = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chaine-tests-wd-')), 'tests');
      execFileSync('git', ['clone', '-q', tests.url, cloneTests], { stdio: 'pipe' });
      const integ = await app.api('POST', '/api/verifiers', {
        name: 'integ-en-place', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: 0,
        repos: [{ repo_id: testsId, mode: 'in_place', workdir: cloneTests, checkout_allowed: true }],
      });
      assert.equal(integ.status, 200, JSON.stringify(integ.body));
      fs.writeFileSync(path.join(cloneApp, 'README.md'), 'en cours\n');
      fs.writeFileSync(path.join(cloneTests, 'README.md'), 'en cours aussi\n');
      const avant = app.db.prepare('SELECT COUNT(*) n FROM verification').get().n;
      try {
        const id = await session('ai/chaine-sales', [vApp, integ.body.id, vTests]);
        let c = await finie(id);
        assert.equal(c.status, 'attention');
        const erreur = c.steps[0].erreur || '';
        assert.equal(erreur, `${cloneApp} a des modifications non commitées — vérification refusée`, erreur);
        assert.equal(app.db.prepare('SELECT COUNT(*) n FROM verification').get().n, avant, 'rien n’est lancé');
        assert.equal(fs.readFileSync(path.join(cloneApp, 'README.md'), 'utf8'), 'en cours\n', 'le travail est intact');

        // Le clone de l'application nettoyé, celui des tests toujours modifié : une relance, et la chaîne va au bout.
        execFileSync('git', ['checkout', '--', 'README.md'], { cwd: cloneApp });
        const brancheTests = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: cloneTests, encoding: 'utf8' }).trim();
        assert.equal((await app.api('POST', `/api/tasks/${id}/chaine/relancer`)).status, 200);
        c = await finie(id);
        assert.equal(c.status, 'passed', JSON.stringify(c.steps.map((s) => [s.verifier_name, s.base, s.head])));
        assert.equal(fs.readFileSync(path.join(cloneTests, 'README.md'), 'utf8'), 'en cours aussi\n', 'hors session : intact');
        assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: cloneTests, encoding: 'utf8' }).trim(), brancheTests, 'et pas déplacé');
      } finally {
        for (const d of [cloneApp, cloneTests]) { try { execFileSync('git', ['checkout', '--', 'README.md'], { cwd: d }); } catch { /* déjà propre */ } }
        await app.api('DELETE', `/api/verifiers/${integ.body.id}`);
      }
    });

    cas('sans auto-push la chaîne tombe ; une exploration n’en a pas', async () => {
      const t = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'p', auto_push: false, verify_chain: [vApp], targets: [{ repo_id: repoId, branch: 'ai/x' }] });
      assert.equal(t.body.verify_chain, null);
      const e = await app.api('POST', '/api/tasks', { kind: 'explore', prompt: 'q', auto_push: true, verify_chain: [vApp], targets: [{ repo_id: repoId, branch: 'main' }] });
      assert.equal(e.body.verify_chain, null);
      const avec = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'p', auto_push: true, verify_chain: [vApp, 99999], targets: [{ repo_id: repoId, branch: 'ai/y' }] })).body;
      assert.equal(avec.verify_chain, JSON.stringify([vApp]), 'un vérificateur inconnu est ignoré');
      assert.equal((await app.api('PUT', `/api/tasks/${avec.id}`, { auto_push: false })).body.verify_chain, null, 'retirer l’auto-push retire la chaîne');
    });

    /* ---------------- la branche en retard sur sa base : « Mettre à jour avec la base et relancer » ---------------- */

    /* Un dépôt à part : `main` porte le correctif (fix.txt) arrivé APRÈS le départ des branches, et une modification
       de src/app.js ; `ai/propre` ne touche pas ce fichier (merge propre), `ai/conflit` si (merge en conflit). */
    let retard = null;
    async function depotEnRetard() {
      if (retard) return retard;
      const r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'retard-')));
      const g = (args) => execFileSync('git', args, { cwd: r.work, stdio: 'pipe' }).toString().trim();
      for (const [branche, fichier, texte] of [['ai/propre', 'propre.txt', 'propre\n'], ['ai/ecran', 'ecran.txt', 'ecran\n'], ['ai/conflit', 'src/app.js', 'const a = 42;\nmodule.exports = { a };\n']]) {
        g(['checkout', '-q', '-b', branche, r.mainSha]);
        fs.writeFileSync(path.join(r.work, fichier), texte);
        g(['add', '-A']); g(['commit', '-qm', `travail ${branche}`]); g(['push', '-q', '-u', 'origin', branche]);
      }
      g(['checkout', '-q', 'main']);
      fs.writeFileSync(path.join(r.work, 'fix.txt'), 'le correctif\n');
      fs.writeFileSync(path.join(r.work, 'src/app.js'), 'const a = 7;\nmodule.exports = { a };\n');
      g(['add', '-A']); g(['commit', '-qm', 'fix: le correctif de la base']); g(['push', '-q', 'origin', 'main']);
      const id = (await app.api('POST', '/api/repos', { url: r.url, project: 'grp/retard' })).body.id;
      // Vert seulement avec le correctif ; rouge sans lui, un échec « environnement » pour que le diagnostic ne touche à rien.
      const sh = path.join(bin, 'retard.sh');
      fs.writeFileSync(sh, '#!/bin/sh\nif [ -f fix.txt ]; then exit 0; fi\necho DRYRUN_CAUSE=environnement\nexit 1\n', { mode: 0o755 });
      const v = await app.api('POST', '/api/verifiers', { name: 'retard', kind: 'commands', commands: [sh], timeout_s: 60, run_base: 0, repos: [{ repo_id: id, mode: 'worktree' }] });
      assert.equal(v.status, 200, JSON.stringify(v.body));
      retard = { id, verifier: v.body.id, r };
      return retard;
    }
    async function sessionEnRetard(branche) {
      const { id: rid, verifier } = await depotEnRetard();
      const t = await app.api('POST', '/api/tasks', { kind: 'code', prompt: `retard ${branche}`, auto_push: true, verify_chain: [verifier], targets: [{ repo_id: rid, branch: branche }] });
      assert.equal(t.status, 200, JSON.stringify(t.body));
      await app.api('POST', `/api/tasks/${t.body.id}/run`);
      const c = await finie(t.body.id);
      assert.equal(c.status, 'attention', JSON.stringify(c));
      assert.deepEqual([c.steps[0].base.etat, c.steps[0].head.etat], ['pass', 'broken'], 'base verte, branche rouge');
      // Le retard se mesure quand la chaîne s'arrête : la carte le reçoit.
      await attendreServeur(async () => !!(await chaine(t.body.id)).retard, 'le retard sur la base est mesuré', 60000);
      return t.body.id;
    }

    cas('branche en retard, merge propre : Mergerie la met à jour sans IA, pousse, et la chaîne la rejoue jusqu’au vert', async () => {
      const id = await sessionEnRetard('ai/propre');
      const avant = await chaine(id);
      assert.deepEqual([avant.retard.base, avant.retard.commits, avant.retard.conflits], ['main', 1, false]);
      const passesAvant = passes(id).length;
      const r = await app.api('POST', `/api/tasks/${id}/chaine/maj-base`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.maj_resultat, { recuperes: 1, conflits: 0, base: 'main' });
      const c = await finie(id);
      assert.equal(c.status, 'passed', JSON.stringify(c));
      assert.equal(passes(id).length, passesAvant, 'aucune passe d’agent : le merge propre se fait sans IA');
      assert.match(c.maj.sha, /^[0-9a-f]{8}$/);
      assert.equal(c.retard, null);
      // Le merge est sur la forge, sans forçage : le correctif de la base est dans la branche.
      const { r: depot } = await depotEnRetard();
      execFileSync('git', ['fetch', '-q', 'origin'], { cwd: depot.work });
      assert.equal(execFileSync('git', ['show', 'origin/ai/propre:fix.txt'], { cwd: depot.work }).toString(), 'le correctif\n');
      // À jour : un second clic le dit.
      const encore = await app.api('POST', `/api/tasks/${id}/chaine/maj-base`);
      assert.notEqual(encore.status, 200);
      assert.match(JSON.stringify(encore.body), /déjà sa base/);
    });

    cas('branche en retard, merge en conflit : la session reçoit le merge et les fichiers en conflit, pousse, et la chaîne rejoue', async () => {
      const id = await sessionEnRetard('ai/conflit');
      assert.equal((await chaine(id)).retard.conflits, true);
      const r = await app.api('POST', `/api/tasks/${id}/chaine/maj-base`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.maj_resultat, { recuperes: 0, conflits: 1, base: 'main' });
      await waitForJobs(app.api);
      const c = await finie(id);
      const consigne = passes(id).map((p) => p.prompt).find((p) => /git merge origin\/main/.test(p));
      assert.ok(consigne, 'la consigne de merge est partie à la session');
      assert.match(consigne, /src\/app\.js/, 'avec les fichiers en conflit');
      assert.match(consigne, /git commit --no-edit/);
      assert.equal(c.maj.conflits, 1);
      assert.equal(c.maj.agent_pousse, true, 'la passe a poussé : la branche est rejouée');
      // Rien d'ouvert dans Git → Merge : le merge de la vérification a été abandonné, l'agent le refait chez lui.
      assert.equal(app.db.prepare("SELECT COUNT(*) n FROM git_merge WHERE status = 'conflict'").get().n, 0);
    });

    if (voulue === 'ecran') describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
      let navigateur; let page; const erreurs = [];
      before(async () => {
        navigateur = await lancerNavigateur();
        page = await navigateur.newPage({ viewport: { width: 1400, height: 950 } });
        page.on('pageerror', (e) => erreurs.push(e.message));
        await page.goto(app.base);
        await page.locator('nav button[data-tab="task"]').click();
      });
      after(async () => { if (navigateur) await navigateur.close(); });

      test('la fenêtre compose la chaîne dans l’ordre coché, l’édition la relit, la carte la montre', async () => {
        await page.locator('#btnNewTask').click();
        await page.waitForSelector('#taskModal:not([hidden])');
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vApp}"]`).waitFor();
        await page.fill('#taskChaineFiltre', 'unit');
        assert.equal(await page.locator(`#taskChaineList .task-chaine-row:has([value="${vTests}"])`).isHidden(), true, 'le filtre cache');
        await page.fill('#taskChaineFiltre', '');
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vApp}"]`).check();
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vTests}"]`).check();
        assert.match(await page.locator(`#taskChaineList .task-chaine-row:has([value="${vTests}"]) .task-chaine-rang`).textContent(), /2\./);
        assert.equal(await page.locator('#taskForm [name="auto_push"]').isChecked(), true, 'la chaîne coche l’auto-push');
        assert.equal(await page.locator('#taskVerifier').isHidden(), true, 'elle remplace « Vérifier après »');
        // Le skill de diagnostic : ceux du dépôt de tests, que couvre un vérificateur coché.
        await page.locator('#taskChaineSkillRow:not([hidden])').waitFor();
        await page.locator(`#taskChaineSkill option[value="${testsId}:diag-verif"]`).waitFor({ state: 'attached' });
        await page.selectOption('#taskChaineSkill', `${testsId}:diag-verif`);
        // Étape 3 : les tests, et le scénario attendu (lu par l'agent à cette étape seulement).
        await page.locator('#taskChaineScen').check();
        await page.locator('#taskChaineScenBox:not([hidden])').waitFor();
        await page.fill('#taskChaineScenAttendu', 'Un devis renvoie trois échéances');
        await page.fill('#taskForm [name="prompt"]', 'session chaîne écran');
        const avant = (await app.api('GET', '/api/tasks')).body.length;
        await page.evaluate((id) => { renderTargetRows([{ repo_id: id, branch: 'ai/ecran' }]); }, repoId);
        await page.locator('#taskSubmit').click();
        await attendreServeur(async () => (await app.api('GET', '/api/tasks')).body.length === avant + 1, 'la session est créée');
        const cree = (await app.api('GET', '/api/tasks')).body.find((x) => x.prompt === 'session chaîne écran');
        assert.equal(cree.verify_chain, JSON.stringify([vApp, vTests]));
        assert.deepEqual(JSON.parse(cree.verify_chain_skill), { name: 'diag-verif', repo_id: testsId });
        assert.deepEqual(JSON.parse(cree.verify_chain_scenario), { actif: true, attendu: 'Un devis renvoie trois échéances', attendu_source: 'saisi' });
        // L'édition relit la chaîne, dans son ordre.
        await page.waitForSelector('#taskModal', { state: 'hidden' });
        await page.evaluate((id) => openTaskEdit(id), cree.id);
        await page.waitForSelector('#taskModal:not([hidden])');
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vTests}"]:checked`).waitFor({ state: 'attached' });
        assert.match(await page.locator(`#taskChaineList .task-chaine-row:has([value="${vApp}"]) .task-chaine-rang`).textContent(), /1\./);
        assert.match(await page.locator(`#taskChaineList .task-chaine-row:has([value="${vTests}"]) .task-chaine-rang`).textContent(), /2\./);
        await page.waitForFunction((v) => document.querySelector('#taskChaineSkill').value === v, `${testsId}:diag-verif`);
        assert.equal(await page.locator('#taskChaineScen').isChecked(), true, 'l’édition relit la case');
        await page.waitForFunction(() => document.querySelector('#taskChaineScenAttendu').value === 'Un devis renvoie trois échéances');
        await page.locator('#taskCancel').click();
        await page.waitForSelector('#taskModal', { state: 'hidden' });
        assert.deepEqual(erreurs, []);
      });

      test('la carte montre la chaîne, vérificateur par vérificateur, et « Relancer » quand elle attend', async () => {
        // La session créée par la fenêtre a pu partir : sa chaîne doit être finie avant de truquer les scripts.
        await waitForJobs(app.api);
        for (const x of (await app.api('GET', '/api/tasks')).body) if (x.chaine) await finie(x.id);
        vider();
        echouer('unitaires', 'base', 2);
        const id = await session('ai/chaine-carte', [vApp]);
        await finie(id);
        /* Un rechargement de fond parti AVANT la fin de la chaîne peut finir après le nôtre et réécrire la
           carte d'avant : on recharge jusqu'à voir l'état que le serveur tient. */
        const carte = page.locator(`.task-chaine[data-chaine-task="${id}"]`);
        const voir = (sel) => attendreServeur(async () => {
          await page.evaluate(() => loadTasks());
          return (await page.locator(sel).count()) > 0;
        }, `la carte montre ${sel}`);
        await voir(`.task-chaine[data-chaine-task="${id}"] .task-chaine-cote.is-broken`);
        assert.match(await carte.textContent(), /unitaires/);
        // L'en-tête dit en une phrase ce qui t'attend ; aucun historique tant que rien n'est conclu.
        assert.equal(await carte.locator('.task-chaine-maintenant').textContent(), 'unitaires est rouge sur la base : à toi de la réparer, puis Relancer');
        assert.equal(await carte.locator('[data-chaine-histo]').count(), 0);
        vider();
        // La liste se redessine pendant les jobs (l'animation d'entrée rend le bouton « instable ») : clic direct.
        await carte.locator(`[data-chaine-relancer="${id}"]`).dispatchEvent('click');
        const c = await finie(id);
        assert.equal(c.status, 'passed');
        await voir(`.task-chaine.is-passed[data-chaine-task="${id}"]`);
        assert.deepEqual(erreurs, []);
      });

      test('la carte d’une tâche validée « déjà couverte » cite le test existant et la raison', async () => {
        vider();
        const t = (await app.api('POST', '/api/tasks', {
          kind: 'code', prompt: 'carte validée', auto_push: true, verify_chain: [vApp],
          verify_chain_scenario: { actif: true, attendu: 'DRYRUN_COUVERT' },
          targets: [{ repo_id: repoId, branch: 'ai/carte-validee' }],
        })).body;
        await app.api('POST', `/api/tasks/${t.id}/run`);
        // Couvert selon l'IA : rien ne se valide avant qu'un humain confirme.
        assert.equal((await finie(t.id)).status, 'attention');
        assert.equal((await app.api('POST', `/api/tasks/${t.id}/chaine/couvert`, { decision: 'confirmer' })).status, 200);
        assert.equal((await app.api('GET', `/api/tasks/${t.id}/chaine`)).body.status, 'validated');
        await attendreServeur(async () => {
          await page.evaluate(() => loadTasks());
          return (await page.locator(`.task-chaine.is-validated[data-chaine-task="${t.id}"] .task-chaine-scenario`).count()) > 0;
        }, 'la carte montre la tâche validée');
        const bloc = await page.locator(`.task-chaine[data-chaine-task="${t.id}"] .task-chaine-scenario`).textContent();
        assert.match(bloc, /couvert par un test existant/);
        assert.match(bloc, /couvert par grp\/app:[^\s]+/);
        assert.match(bloc, /déjà couvert \(dry-run\)/);
        assert.doesNotMatch(bloc, /prouvé/);
        assert.match(bloc, /confirmé par/);
        assert.deepEqual(erreurs, []);
      });

      test('le formulaire d’un vérificateur surcharge le dépôt de tests : choisi dans « Avancé », enregistré, relu', async () => {
        await page.locator('nav button[data-tab="admin"]').click();
        await page.locator('#tab-admin .subnav [data-sub="verifiers"]').click();
        await page.locator(`#verifierList [data-vedit="${vTests}"]`).click();
        await page.waitForSelector('#verifierForm:not([hidden])');
        await page.locator('#verifierForm .verifier-avance > summary').click();
        const champ = page.locator('#verifierTestRepoBox .cb-search');
        await champ.click();
        await champ.fill('autre');
        await page.locator('#verifierTestRepoBox .combo-opt[data-v="gitlab/grp/autre"]').click();
        await page.locator('#verifierForm button[type="submit"]').click();
        try {
          await attendreServeur(async () => app.db.prepare('SELECT test_repo FROM verifier WHERE id = ?').get(vTests).test_repo === 'gitlab/grp/autre', 'la surcharge est enregistrée');
          await page.waitForFunction(() => /dépôt de tests : grp\/autre/.test(document.querySelector('#verifierList').textContent));
          await page.locator(`#verifierList [data-vedit="${vTests}"]`).click();
          await page.waitForFunction(() => document.querySelector('#verifierTestRepoBox .cb-search').value === 'grp/autre');
          assert.equal(await page.locator('#verifierForm .verifier-avance').evaluate((d) => d.open), true, 'l’avancé se déplie sur une surcharge');
        } finally { app.db.prepare('UPDATE verifier SET test_repo = NULL WHERE id = ?').run(vTests); }
        await page.locator('nav button[data-tab="task"]').click();
        assert.deepEqual(erreurs, []);
      });

      test('la carte d’une session de codage montre la frise de son déroulé, jusqu’à « Validée »', async () => {
        const { task_id: id } = app.db.prepare("SELECT task_id FROM verif_chaine WHERE status = 'validated' ORDER BY id LIMIT 1").get();
        await ongletSessions(page, 'code');
        const frise = page.locator(`#taskList .task-row[data-task="${id}"] .frise`);
        await frise.waitFor();
        const derniere = frise.locator('.frise-etape').last();
        assert.match(await derniere.textContent(), /Validée/);
        assert.match(await derniere.getAttribute('class'), /is-fait/);
        assert.ok(await frise.locator('.frise-etape', { hasText: 'Écriture des tests' }).count() > 0, 'l’étape tests fait partie du déroulé');
        assert.equal(await frise.locator('[data-frise-continuer]').count(), 0);
      });

      test('branche rouge sans rien de changé : la carte et la frise proposent « Corriger avec l’agent », et « Rejouer sans changement »', async () => {
        vider();
        echouer('unitaires', 'head', 6);
        const id = await session('ai/chaine-carte-corriger', [vApp]);
        await finie(id);
        const carte = page.locator(`.task-chaine[data-chaine-task="${id}"]`);
        await attendreServeur(async () => {
          await page.evaluate(() => loadTasks());
          return (await page.locator(`.task-chaine[data-chaine-task="${id}"] [data-chaine-corriger]`).count()) > 0;
        }, 'la carte propose de corriger');
        assert.equal((await carte.locator(`[data-chaine-relancer="${id}"]`).textContent()).trim(), 'Rejouer sans changement');
        // La frise de la session : les deux gestes, corriger en premier.
        const ligne = page.locator(`#taskList .task-row[data-task="${id}"]`);
        /* UN SEUL BOUTON PRINCIPAL PAR CARTE, et c'est « corriger » : la frise et le bloc de la chaîne proposent le même
           geste, la frise le porte en principal (c'est elle qui dit « à toi »), le bloc le garde en secondaire. */
        await page.waitForFunction((n) => [...document.querySelectorAll(`#taskList .task-row[data-task="${n}"] .btn-primary`)].filter((b) => b.getClientRects().length).length === 1, id);
        assert.equal(await ligne.locator('.btn-primary:visible').getAttribute('data-action'), 'chaine-corriger', 'corriger passe devant');
        assert.deepEqual(await ligne.locator('.frise-continuer').evaluateAll((bs) => bs.map((b) => b.dataset.action)), ['chaine-corriger', 'chaine']);
        // Celui de la frise ouvre la même fenêtre ; « Annuler » ne lance rien.
        await ligne.locator('.frise-continuer[data-action="chaine-corriger"]').dispatchEvent('click');
        await page.waitForSelector('#chaineCorrigerModal:not([hidden])');
        await page.locator('#chaineCorrigerAnnuler').click();
        await page.waitForSelector('#chaineCorrigerModal', { state: 'hidden' });
        assert.equal((await chaine(id)).status, 'attention', 'rien n’est parti');
        // Le bouton ouvre le prompt : relu, complété d'une directive, puis lancé.
        await carte.locator('[data-chaine-corriger]').dispatchEvent('click');
        await page.waitForSelector('#chaineCorrigerModal:not([hidden])');
        assert.equal(await page.locator('#chaineCorrigerTitre').textContent(), 'Corriger avec l’agent — unitaires');
        const consigne = page.locator('#chaineCorrigerConsigne');
        assert.match(await consigne.inputValue(), /\[code de sortie 1\] .*unitaires\.sh/, 'la commande en échec est dans le prompt');
        await consigne.fill(`DIRECTIVE-ECRAN : commence par les logs.\n${await consigne.inputValue()}`);
        await page.locator('#chaineCorrigerGo').click();
        await page.waitForSelector('#chaineCorrigerModal', { state: 'hidden' });
        const c = await finie(id);
        assert.ok(passes(id).some((p) => /DIRECTIVE-ECRAN : commence par les logs\./.test(p.prompt)), 'la directive est partie avec le prompt');
        assert.equal(c.status, 'passed', JSON.stringify(c));
        await attendreServeur(async () => {
          await page.evaluate(() => loadTasks());
          return (await page.locator(`.task-chaine.is-passed[data-chaine-task="${id}"]`).count()) > 0;
        }, 'la carte dit la chaîne validée');
        // La correction a poussé : l'historique, replié, le dit avec le commit — et reste ouvert au rafraîchissement.
        assert.equal(await carte.locator('[data-chaine-histo]').getAttribute('open'), null);
        await carte.locator('[data-chaine-histo] summary').click();
        await page.evaluate(() => loadTasks());
        await page.waitForFunction((i) => { const d = document.querySelector(`.task-chaine[data-chaine-task="${i}"] [data-chaine-histo]`); return d && d.open; }, id);
        assert.match(await carte.locator('[data-chaine-histo] li').first().textContent(), /unitaires · correction/);
        assert.match(await carte.locator('.task-chaine-pousse').textContent(), /^commit poussé [0-9a-f]{8}$/);
        assert.deepEqual(erreurs, []);
      });

      test('branche en retard sur sa base : la carte et la frise proposent « Mettre à jour avec main », devant ; la carte dit le commit poussé', async () => {
        const id = await sessionEnRetard('ai/ecran');
        const carte = page.locator(`.task-chaine[data-chaine-task="${id}"]`);
        await attendreServeur(async () => {
          await page.evaluate(() => loadTasks());
          return (await page.locator(`.task-chaine[data-chaine-task="${id}"] [data-chaine-maj]`).count()) > 0;
        }, 'la carte propose la mise à jour');
        const bouton = carte.locator('[data-chaine-maj]');
        assert.equal((await bouton.textContent()).trim(), 'Mettre à jour avec main (1 commit) et relancer');
        const ligne = page.locator(`#taskList .task-row[data-task="${id}"]`);
        assert.equal(await ligne.locator('.frise-continuer').first().getAttribute('data-action'), 'chaine-maj', 'la frise aussi, en premier');
        // Un seul bouton principal sur toute la carte : celui de la frise ; le bloc de la chaîne porte le même geste en secondaire.
        await page.waitForFunction((n) => [...document.querySelectorAll(`#taskList .task-row[data-task="${n}"] .btn-primary`)].filter((b) => b.getClientRects().length).length === 1, id);
        assert.equal(await ligne.locator('.btn-primary:visible').getAttribute('data-action'), 'chaine-maj', 'la mise à jour passe devant');
        await bouton.click();
        await finie(id);
        await attendreServeur(async () => {
          await page.evaluate(() => loadTasks());
          return (await page.locator(`.task-chaine.is-passed[data-chaine-task="${id}"] .task-chaine-maj`).count()) > 0;
        }, 'la chaîne validée dit la mise à jour');
        assert.match(await carte.locator('.task-chaine-maj').textContent(), /^mise à jour avec main : [0-9a-f]{8}$/);
        assert.equal(await carte.locator('[data-chaine-maj]').count(), 0, 'plus rien à récupérer');
        assert.deepEqual(erreurs, []);
      });

      test('la carte dit ce que le diagnostic a conclu, avec sa preuve', async () => {
        vider();
        echouer('unitaires', 'head', 9);
        fs.writeFileSync(path.join(bin, 'cause'), 'DRYRUN_CAUSE=instable');
        const id = await session('ai/chaine-carte-diag', [vApp]);
        await finie(id);
        fs.unlinkSync(path.join(bin, 'cause'));
        await attendreServeur(async () => {
          await page.evaluate(() => loadTasks());
          return (await page.locator(`.task-chaine[data-chaine-task="${id}"] .task-chaine-diag.is-instable`).count()) > 0;
        }, 'la carte montre le diagnostic');
        // Elle explique le rouge présent : dans la grille, pas dans l'historique.
        assert.match(await page.locator(`.task-chaine[data-chaine-task="${id}"] .task-chaine-etape .task-chaine-preuve`).textContent(), /simulé/);
        assert.match(await page.locator(`.task-chaine[data-chaine-task="${id}"] .task-chaine-maintenant`).textContent(), /unitaires est rouge sur la branche/);
        assert.deepEqual(erreurs, []);
      });

      test('Réglages → Vérificateurs : le dépôt de tests se choisit dans une liste filtrable, s’enregistre et se relit', async () => {
        const ouvrir = async () => {
          await page.reload();
          await page.locator('nav button[data-tab="admin"]').click();
          await page.locator('#tab-admin .subnav [data-sub="verifiers"]').click();
          await page.waitForSelector('#sub-verifiers.active');
        };
        await ouvrir();
        const champ = page.locator('#testRepoBox .cb-search');
        await champ.click();
        await champ.fill('tests');
        await page.locator('#testRepoBox .combo-opt[data-v="gitlab/grp/tests"]').click();
        await page.locator('#sub-verifiers button[type="submit"][form="configForm"]').last().click();
        try {
          await attendreServeur(async () => (await app.api('GET', '/api/config')).body.test_repo === 'gitlab/grp/tests', 'le dépôt de tests est enregistré');
          await ouvrir();
          await page.waitForFunction(() => document.querySelector('#testRepoBox .cb-search').value === 'grp/tests');
        } finally { await app.api('PUT', '/api/config', { test_repo: '' }); }
        assert.deepEqual(erreurs, []);
      });

      /* UNE VALIDATION AJOUTÉE APRÈS COUP : une session poussée sans chaîne (après sa convergence, typiquement) en
         reçoit une depuis sa carte. « Enregistrer » la garde sans la démarrer ; « Enregistrer et démarrer la chaîne »
         la lance. Le bouton ne s'offre ni à une création, ni une fois la chaîne partie. */
      test('une session poussée sans chaîne : « Ajouter une validation », Enregistrer la garde, « Enregistrer et démarrer » la lance', async () => {
        vider();
        const t = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'ajout de chaîne après coup', auto_push: true, targets: [{ repo_id: repoId, branch: 'ai/chaine-apres' }] });
        assert.equal(t.status, 200, JSON.stringify(t.body));
        const id = t.body.id;
        await app.api('POST', `/api/tasks/${id}/run`);
        await waitForJobs(app.api);
        await page.reload();
        await page.locator('nav button[data-tab="task"]').click();
        await ongletSessions(page, 'code');
        const ajout = page.locator(`#taskList .task-row[data-task="${id}"] [data-tchaine-ajout="${id}"]`);
        await ajout.click();
        await page.waitForSelector('#taskModal:not([hidden])');
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vApp}"]`).waitFor();
        assert.equal(await page.locator('#taskSubmitChaine').isVisible(), true, 'le bouton de démarrage s’offre');
        assert.equal(await page.locator('#taskSubmitChaine').isDisabled(), true, 'inactif tant qu’aucun vérificateur n’est coché');
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vApp}"]`).check();
        assert.equal(await page.locator('#taskSubmitChaine').isEnabled(), true);
        await page.locator('#taskChaineScen').check();
        await page.fill('#taskChaineScenAttendu', 'Une remise de 10 % s’applique au panier');
        await page.locator('#taskSubmit').click();
        await page.waitForSelector('#taskModal', { state: 'hidden' });
        await attendreServeur(async () => (await app.api('GET', '/api/tasks')).body.find((x) => x.id === id).verify_chain === JSON.stringify([vApp]), 'la chaîne est enregistrée');
        const gardee = (await app.api('GET', '/api/tasks')).body.find((x) => x.id === id);
        assert.equal(JSON.parse(gardee.verify_chain_scenario).attendu, 'Une remise de 10 % s’applique au panier');
        assert.equal((await chaine(id)) || null, null, 'Enregistrer ne démarre pas la chaîne');
        assert.deepEqual(cotes('unitaires'), [], 'aucun vérificateur n’a tourné');
        // La carte n'offre plus l'ajout : la chaîne est choisie, « Continuer » la démarrera.
        await page.locator(`#taskList .task-row[data-task="${id}"] [data-frise-continuer]`).waitFor();
        assert.equal(await ajout.count(), 0);

        // Rouverte : « Enregistrer et démarrer la chaîne » la lance.
        await cliquerAction(page.locator(`#taskList .task-row[data-task="${id}"] [data-tedit="${id}"]`));
        await page.waitForSelector('#taskModal:not([hidden])');
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vApp}"]:checked`).waitFor({ state: 'attached' });
        await page.locator('#taskSubmitChaine:not([disabled])').click();
        await page.waitForSelector('#taskModal', { state: 'hidden' });
        await attendreServeur(async () => !!(await chaine(id)), 'la chaîne démarre');
        await attendreServeur(async () => cotes('unitaires').length >= 2, 'le vérificateur tourne sur la base puis la branche', 120000);
        assert.deepEqual(cotes('unitaires').slice(0, 2), ['base', 'head']);

        // Partie : l'édition n'offre plus de la démarrer.
        await cliquerAction(page.locator(`#taskList .task-row[data-task="${id}"] [data-tedit="${id}"]`));
        await page.waitForSelector('#taskModal:not([hidden])');
        await page.locator(`#taskChaineList .task-chaine-pick[value="${vApp}"]:checked`).waitFor({ state: 'attached' });
        assert.equal(await page.locator('#taskSubmitChaine').isHidden(), true, 'chaîne déjà partie : pas de second démarrage');
        await page.locator('#taskCancel').click();
        // Une création ne l'offre jamais.
        await page.locator('#btnNewTask').click();
        await page.waitForSelector('#taskModal:not([hidden])');
        assert.equal(await page.locator('#taskSubmitChaine').isHidden(), true);
        await page.locator('#taskCancel').click();
        await page.waitForSelector('#taskModal', { state: 'hidden' });
        assert.deepEqual(erreurs, []);
      });
    });
  });
}

module.exports = { suiteChaineVerif, PARTIES };
