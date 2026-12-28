'use strict';
/* L'ÉCRAN D'UN LANCEMENT DE PIPELINE (catalogue E-RUN de `pipeline/pipeline.md`).
 *
 * Le même dessin que l'éditeur, en lecture : les boîtes changent d'état sans rechargement, la flèche empruntée se
 * marque, le bandeau « à toi » répond sur place ; à droite le nœud sélectionné (état, durée, sorties, tours,
 * journal du job, lien vers son objet) et le journal du pipeline ; arrêter, reprendre, rejouer, accorder une passe,
 * modifier la suite.
 *
 * Trois sortes de nœuds : `test.etape` (le test pose son état — le canevas en dessine la boîte, pas les flèches,
 * son type n'étant pas publié), le vrai nœud Approbation (flèches et boucles dessinées), et un vrai Codage en
 * dry-run pour l'objet qu'on ouvre et le journal d'un job. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { SAUT, monter, relire, allerPipelines, noeud, fleches } = require('./helpers/pipeline-ecran');

describe('Pipelines — l’écran d’un lancement', { skip: SAUT }, () => {
  let e; let page; let outil; let codage; let repo;
  const approb = (cle, col) => noeud(cle, 'approbation', col, { texte: `Continuer après ${cle} ?` });

  before(async () => {
    e = await monter();
    ({ page, outil } = e);
    // Un vrai Codage (agent en dry-run, vrai dépôt) : sa session et son job servent à E-RUN-04 et E-RUN-05.
    repo = await e.depot('grp/pl-run');
    const p = await e.creer('Vrai codage', [noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute un endpoint /health', push: true, mr: 'non' })],
      fleches(['depart', 'fait', 'codage']), [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }]);
    const run = await e.lancer(p.uid, { depots: [{ repo_id: repo.id, base: 'main', head: 'ai/pl-ecran-run' }] });
    const v = await e.attendreRun(run.id, (x) => x.etat === 'termine', 'le Codage se termine', 120000);
    const task = e.app.db.prepare('SELECT id FROM task WHERE pipeline_run_id = ?').get(run.id);
    const job = e.app.db.prepare('SELECT job_id AS id FROM job_log ORDER BY id DESC LIMIT 1').get();
    codage = { run: run.id, vue: v, task: task.id, job: job.id };
  });
  after(async () => { if (e) await e.fermer(); });

  const boite = (cle) => page.locator(`#plRunCanevas .pl-noeud[data-cle="${cle}"]`);
  const ecran = (id, etat) => page.locator(`#plLancement[data-run="${id}"]${etat ? `[data-etat="${etat}"]` : ''}`);
  async function ouvrir(id) {
    await page.evaluate((x) => plOuvrirLancement(x), id);
    await ecran(id).waitFor();
    await page.locator('#plRunCanevas .pl-noeud').first().waitFor();
  }

  test('E-RUN-01 suivre un lancement : les boîtes passent de « en cours » à « fait » sans recharger', async () => {
    const p = outil.creer([['r1a'], ['r1b']], [['depart', 'fait', 'r1a'], ['r1a', 'fait', 'r1b']], { nom: 'Suivre' });
    outil.poser('r1a', { etat: 'en_cours' });
    outil.poser('r1b', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await relire(page);
    // On y entre par la liste : la ligne « en cours », puis « Ouvrir ».
    await page.locator(`#plListe .pl-run[data-run="${run}"] .pl-actions [data-action="pl-ouvrir-lancement"]`).click();
    await ecran(run, 'en_cours').waitFor();
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r1a"][data-etat="en_cours"]').waitFor();
    assert.equal(await boite('r1b').getAttribute('data-etat'), 'a_venir');
    assert.equal(await boite('r1a').getAttribute('data-type'), 'test.etape');
    await page.evaluate(() => { window.temoinSansRechargement = 'là'; });
    outil.finir('r1a');
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r1a"][data-etat="fait"]').waitFor();
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r1b"][data-etat="en_cours"]').waitFor();
    outil.finir('r1b');
    await ecran(run, 'termine').waitFor();
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r1b"][data-etat="fait"]').waitFor();
    assert.equal(await page.evaluate(() => window.temoinSansRechargement), 'là', 'la page n’a pas été rechargée');
    assert.equal((await e.lire(run)).etat, 'termine');
  });

  test('E-RUN-02 E-RUN-03 la flèche empruntée est marquée, les autres non ; « Continuer » sur le bandeau le fait partir et démarre le nœud suivant', async () => {
    const p = await e.creer('Deux accords', [approb('r2a', 1), approb('r2b', 2)], fleches(['depart', 'fait', 'r2a'], ['r2a', 'continuer', 'r2b']));
    const run = (await e.lancer(p.uid)).id;
    await ouvrir(run);
    const fleche = (de, vers) => `#plRunCanevas g[data-de="${de}"][data-vers="${vers}"]`;
    await page.locator(`${fleche('depart', 'r2a')}[data-empruntee]`).first().waitFor({ state: 'attached' });
    assert.equal(await page.locator(`${fleche('r2a', 'r2b')}[data-empruntee]`).count(), 0, 'la flèche pas encore prise n’est pas marquée');
    assert.ok(await page.locator(fleche('r2a', 'r2b')).count() >= 1, 'elle est pourtant dessinée');

    const bandeau = (cle) => page.locator(`#plLancement .pl-bandeau[data-cle="${cle}"]`);
    await bandeau('r2a').waitFor();
    assert.equal(await bandeau('r2a').getAttribute('data-run'), String(run));
    await bandeau('r2a').locator('[data-action="pl-continuer"]').click();
    await bandeau('r2a').waitFor({ state: 'detached' });
    const v = await e.attendreRun(run, (x) => x.passages.some((q) => q.cle === 'r2b'), 'le nœud suivant démarre');
    assert.equal(v.passages.find((q) => q.cle === 'r2a').issue, 'continuer');
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r2a"][data-etat="fait"]').waitFor();
    await page.locator(`${fleche('r2a', 'r2b')}[data-empruntee]`).first().waitFor({ state: 'attached' });
    await bandeau('r2b').waitFor();
    await e.arreter(run);
  });

  test('E-RUN-04 cliquer un nœud : son état, sa durée, ses sorties, et le journal de son job en direct', async () => {
    const p = outil.creer([['r4a'], ['r4b']], [['depart', 'fait', 'r4a'], ['r4a', 'fait', 'r4b']], { nom: 'Détail d’un nœud' });
    outil.programmer('r4a', { issue: 'fait', sorties: { valeur: 'quarante-deux' } });
    // Le second nœud tourne, et dit quel job le porte : celui du vrai Codage, dont le journal existe.
    outil.poser('r4b', { etat: 'en_cours', progression: { job_id: codage.job } });
    const run = await outil.lancer(p.uid);
    await ouvrir(run);
    await boite('r4a').click();
    const detail = page.locator('#plLancement .pl-run-noeud[data-cle="r4a"]');
    await detail.waitFor();
    assert.equal(await detail.getAttribute('data-etat'), 'fait');
    assert.match(await detail.locator('.pl-run-meta').innerText(), /\d+:\d\d/, 'la durée du passage');
    assert.match(await detail.locator('.pl-valeurs').first().innerText(), /quarante-deux/);

    await boite('r4b').click();
    const actif = page.locator('#plLancement .pl-run-noeud[data-cle="r4b"]');
    await actif.waitFor();
    assert.equal(await actif.getAttribute('data-etat'), 'en_cours');
    await page.waitForFunction((id) => {
      const z = document.querySelector(`#plLancement [data-job-log="${id}"]`);
      return z && z.textContent.trim().length > 0;
    }, codage.job);
    const attendu = e.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id LIMIT 1').get(codage.job).text;
    assert.ok((await page.locator('#plLancement [data-job-log]').innerText()).includes(attendu.trim().slice(0, 30)), 'les lignes du journal du job');
    await e.arreter(run);
  });

  test('E-RUN-05 « Ouvrir » sur un nœud mène à son objet dans son écran habituel : la session, dans Dev IA', async () => {
    await ouvrir(codage.run);
    await boite('codage').click();
    const detail = page.locator('#plLancement .pl-run-noeud[data-cle="codage"]');
    await detail.waitFor();
    await detail.locator('[data-action="pl-ouvrir-lien"][data-genre="session"]').click();
    await page.locator(`#taskList .task-row[data-task="${codage.task}"]`).waitFor();
    assert.equal(await page.locator('#tab-task.active:not(.vue-pipelines)').count(), 1, 'on a quitté Pipelines pour la liste des sessions');
    await page.locator('#tab-task .subnav [data-vue="pipelines"]').click();
    await page.locator('#tab-task.vue-pipelines').waitFor();
  });

  test('E-RUN-06 le journal du pipeline : une ligne par étape, dans l’ordre', async () => {
    const p = outil.creer([['r6a'], ['r6b']], [['depart', 'fait', 'r6a'], ['r6a', 'fait', 'r6b']], { nom: 'Journal' });
    outil.programmer('r6a', { issue: 'fait' });
    outil.programmer('r6b', { issue: 'fait' });
    const run = await outil.lancer(p.uid);
    assert.equal((await e.lire(run)).etat, 'termine');
    const lignes = (await e.app.api('GET', `/api/pipeline-runs/${run}/log`)).body.lignes;
    await ouvrir(run);
    await page.waitForFunction((n) => document.querySelectorAll('#plLancement [data-plr="journal"] .pl-log-l').length === n, lignes.length);
    const vues = await page.$$eval('#plLancement [data-plr="journal"] .pl-log-l', (ls) => ls.map((l) => ({ cle: l.dataset.cle, texte: l.textContent })));
    vues.forEach((l, i) => assert.ok(l.texte.endsWith(lignes[i].texte), `ligne ${i + 1} : « ${l.texte} » finit par « ${lignes[i].texte} »`));
    const etapes = vues.map((l) => l.cle).filter(Boolean).filter((c, i, t) => t.indexOf(c) === i);
    assert.deepEqual(etapes, ['depart', 'r6a', 'r6b'], 'les étapes dans l’ordre où elles ont eu lieu, le déclencheur d’abord');
    assert.ok(vues.filter((l) => l.cle === 'r6a').length >= 1 && vues.filter((l) => l.cle === 'r6b').length >= 1);
  });

  test('E-RUN-07 « Arrêter », puis « Reprendre » : les états attendus, lus par l’API', async () => {
    const p = outil.creer([['r7a']], [['depart', 'fait', 'r7a']], { nom: 'Arrêter reprendre' });
    outil.poser('r7a', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await ouvrir(run);
    await page.locator('#plLancement .pl-run-tete [data-action="pl-arreter"]').click();
    const arrete = await e.attendreRun(run, (x) => x.etat === 'arrete', 'le lancement est arrêté');
    assert.ok(arrete.stopped_at);
    await ecran(run, 'arrete').waitFor();
    assert.equal(outil.appels.arreter.some((a) => a.cle === 'r7a'), true, 'le nœud actif a été arrêté');
    await page.locator('#plLancement .pl-run-tete [data-action="pl-reprendre"]').click();
    const repris = await e.attendreRun(run, (x) => x.etat !== 'arrete', 'le lancement est repris');
    assert.equal(repris.stopped_at, null);
    await page.waitForFunction((id) => { const r = document.querySelector('#plLancement'); return r.dataset.run === String(id) && r.dataset.etat !== 'arrete'; }, run);
    await e.arreter(run);
  });

  test('E-RUN-08 « Rejouer ce nœud » : un nouveau passage ; l’ancien reste consultable', async () => {
    const p = await e.creer('Rejouer', [noeud('r8a', 'approbation', 1, { texte: 'Premier accord ?' }), approb('r8b', 2)], fleches(['depart', 'fait', 'r8a'], ['r8a', 'continuer', 'r8b']));
    const run = (await e.lancer(p.uid)).id;
    await e.repondre(run, 'r8a', 'continuer');
    await e.attendreRun(run, (x) => x.passages.some((q) => q.cle === 'r8b'), 'le second accord attend');
    await ouvrir(run);
    await boite('r8a').click();
    const detail = page.locator('#plLancement .pl-run-noeud[data-cle="r8a"]');
    await detail.waitFor();
    await detail.locator('[data-action="pl-rejouer"]').click();
    const v = await e.attendreRun(run, (x) => x.passages.filter((q) => q.cle === 'r8a').length === 2, 'un second passage du nœud');
    assert.equal(v.passages.filter((q) => q.cle === 'r8a')[0].issue !== null, true, 'le premier passage garde son issue');
    await page.waitForFunction(() => document.querySelectorAll('#plLancement .pl-tours [data-action="pl-run-tour"]').length === 2);
    await page.locator('#plLancement .pl-tours [data-action="pl-run-tour"][data-tour="1"]').click();
    await page.locator('#plLancement .pl-run-noeud[data-cle="r8a"][data-tour="1"]').waitFor();
    await page.locator('#plLancement .pl-tours [data-action="pl-run-tour"][data-tour="2"]').click();
    await page.locator('#plLancement .pl-run-noeud[data-cle="r8a"][data-tour="2"]').waitFor();
    await e.arreter(run);
  });

  test('E-RUN-09 le canevas d’un lancement n’est pas éditable : aucun geste ne modifie le dessin', async () => {
    const p = await e.creer('Lecture seule', [approb('r9a', 1), approb('r9b', 2)], fleches(['depart', 'fait', 'r9a'], ['r9a', 'continuer', 'r9b']));
    const run = (await e.lancer(p.uid)).id;
    const avant = JSON.stringify((await e.lire(run)).definition);
    await ouvrir(run);
    assert.equal(await page.locator('#plRunCanevas').getAttribute('data-mode'), 'lecture');
    assert.equal(await page.locator('#plRunCanevas [data-ajouter]').count(), 0, 'pas de palette');
    const boites = await page.locator('#plRunCanevas .pl-noeud').count();
    // Supprimer, dupliquer, double-cliquer une flèche, glisser une boîte : rien ne doit bouger.
    await boite('r9b').click();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Control+d');
    await page.locator('#plRunCanevas g[data-de="r9a"][data-vers="r9b"]').first().dblclick({ force: true });
    const cadre = await boite('r9b').boundingBox();
    await page.mouse.move(cadre.x + 20, cadre.y + 10);
    await page.mouse.down();
    await page.mouse.move(cadre.x + 20, cadre.y + 220, { steps: 5 });
    await page.mouse.up();
    // L'écran est relu : le dessin est celui d'avant, à l'écran comme sur le serveur.
    await relire(page);
    assert.equal(await page.locator('#plRunCanevas .pl-noeud').count(), boites);
    assert.equal(JSON.stringify((await e.lire(run)).definition), avant);
    assert.equal(JSON.stringify((await e.app.api('GET', `/api/pipelines/${p.uid}`)).body.definition.noeuds.map((n) => [n.cle, n.col, n.lig])),
      JSON.stringify(JSON.parse(avant).noeuds.map((n) => [n.cle, n.col, n.lig])));
    await e.arreter(run);
  });

  test('E-RUN-10 un nœud sauté et un nœud à venir sont dessinés distinctement', async () => {
    // De vrais types : un type que le catalogue ne publie pas est dessiné « inconnu », quel que soit son état.
    const p = await e.creer('Sauté, à venir', [noeud('r10a', 'approbation', 1, { texte: 'Sauté ?' }, { inactif: true }), approb('r10b', 2), approb('r10c', 3)],
      fleches(['depart', 'fait', 'r10a'], ['r10a', 'continuer', 'r10b'], ['r10b', 'continuer', 'r10c']));
    const run = (await e.lancer(p.uid)).id;
    const v = await e.attendreRun(run, (x) => x.etat === 'a_toi', 'le second accord attend');
    assert.deepEqual([v.noeuds.r10a.etat, v.noeuds.r10b.etat, v.noeuds.r10c.etat], ['saute', 'a_toi', 'a_venir']);
    await ouvrir(run);
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r10a"][data-etat="saute"]').waitFor();
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r10c"][data-etat="a_venir"]').waitFor();
    const dessin = (cle) => boite(cle).evaluate((b) => { const s = getComputedStyle(b); return `${s.borderTopStyle}|${s.opacity}|${s.borderTopColor}`; });
    const [saute, actif, venir] = [await dessin('r10a'), await dessin('r10b'), await dessin('r10c')];
    assert.notEqual(saute, actif, 'sauté ne se dessine pas comme un nœud actif');
    assert.notEqual(venir, actif, 'à venir ne se dessine pas comme un nœud actif');
    assert.notEqual(saute, venir, 'sauté et à venir se distinguent');
    // …et l'état se lit aussi en mots, pas par la seule couleur.
    const mots = async (cle) => (await boite(cle).locator('.pl-noeud-etat').innerText()).trim();
    assert.ok((await mots('r10a')).length > 0 && (await mots('r10c')).length > 0);
    assert.notEqual(await mots('r10a'), await mots('r10c'));
    await e.arreter(run);
  });

  test('E-RUN-11 E-RUN-14 E-RUN-12 une boucle en cours porte son compteur sur la flèche ; les tours d’un nœud rejoué se consultent ; épuisée, « Accorder une passe de plus » fait repartir', async () => {
    const p = await e.creer('Boucle d’accords', [approb('r11a', 1), approb('r11b', 2)],
      fleches(['depart', 'fait', 'r11a'], ['r11a', 'continuer', 'r11b'], ['r11b', 'refuser', 'r11a', { max: 2 }]));
    const run = (await e.lancer(p.uid)).id;
    const tour = async (n) => {
      await e.attendreRun(run, (x) => x.passages.filter((q) => q.cle === 'r11a').length === n && x.a_toi.some((a) => a.cle === 'r11a' && a.code === 'approbation'), `r11a attend, passage ${n}`);
      await e.repondre(run, 'r11a', 'continuer');
      await e.attendreRun(run, (x) => x.passages.filter((q) => q.cle === 'r11b').length === n && x.a_toi.some((a) => a.cle === 'r11b' && a.code === 'approbation'), `r11b attend, passage ${n}`);
      await e.repondre(run, 'r11b', 'refuser');
    };
    await tour(1);
    const v1 = await e.attendreRun(run, (x) => x.passages.filter((q) => q.cle === 'r11a').length === 2, 'la boucle est empruntée une fois');
    assert.deepEqual([v1.fleches.f3.emprunts, v1.fleches.f3.max], [1, 2]);
    await ouvrir(run);
    // E-RUN-11 : le compteur, sur l'étiquette de la flèche de boucle.
    await page.waitForFunction(() => { const t = document.querySelector('#plRunCanevas .pl-etiq[data-etiq="f3"]'); return t && /1\s*\/\s*2/.test(t.textContent); });

    await tour(2);
    await e.attendreRun(run, (x) => x.passages.filter((q) => q.cle === 'r11a').length === 3, 'un troisième passage de r11a');
    await relire(page);
    await page.waitForFunction(() => { const t = document.querySelector('#plRunCanevas .pl-etiq[data-etiq="f3"]'); return t && /2\s*\/\s*2/.test(t.textContent); });
    // E-RUN-14 : les tours 1, 2, 3 du nœud rejoué par la boucle.
    await boite('r11a').click();
    await page.waitForFunction(() => document.querySelectorAll('#plLancement .pl-run-noeud[data-cle="r11a"] .pl-tours [data-action="pl-run-tour"]').length === 3);
    for (const n of [1, 2, 3]) {
      await page.locator(`#plLancement .pl-tours [data-action="pl-run-tour"][data-tour="${n}"]`).click();
      await page.locator(`#plLancement .pl-run-noeud[data-cle="r11a"][data-tour="${n}"]`).waitFor();
    }

    // E-RUN-12 : troisième refus, la boucle est épuisée — « à toi : n passes sans y arriver ».
    await tour(3);
    await e.attendreRun(run, (x) => x.a_toi.some((a) => a.code === 'epuisee'), 'la boucle est épuisée');
    await relire(page);
    const accorder = page.locator('#plLancement .pl-bandeau[data-code="epuisee"] [data-action="pl-accorder"]');
    await accorder.waitFor();
    await accorder.click();
    const apres = await e.attendreRun(run, (x) => x.passages.filter((q) => q.cle === 'r11a').length === 4, 'le lancement repart : un quatrième passage');
    assert.equal(apres.a_toi.some((a) => a.code === 'epuisee'), false);
    assert.equal(apres.fleches.f3.max, 3, 'une passe de plus, pour ce lancement');
    await page.locator('#plLancement .pl-bandeau[data-code="epuisee"]').waitFor({ state: 'detached' });
    await e.arreter(run);
  });

  test('E-RUN-13 « Modifier la suite » : les nœuds partis sont verrouillés, les autres éditables ; puis « Reprendre »', async () => {
    const p = await e.creer('Modifier la suite', [approb('r13a', 1), approb('r13b', 2)], fleches(['depart', 'fait', 'r13a'], ['r13a', 'continuer', 'r13b']));
    const run = (await e.lancer(p.uid)).id;
    await ouvrir(run);
    await page.locator('#plLancement .pl-run-tete [data-action="pl-suite"]').click();
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    const dans = (sel) => page.locator(`#plEditeurCorps ${sel}`);
    await dans('.pl-noeud[data-cle="r13b"]').waitFor();
    assert.equal(await dans('.pl-noeud[data-cle="depart"][data-verrou]').count(), 1);
    assert.equal(await dans('.pl-noeud[data-cle="r13a"][data-verrou]').count(), 1);
    assert.equal(await dans('.pl-noeud[data-cle="r13b"][data-verrou]').count(), 0);
    // Un nœud parti ne se règle plus…
    await dans('.pl-noeud[data-cle="r13a"]').click();
    await dans('[data-commun="inactif"]').waitFor();
    assert.equal(await dans('[data-commun="inactif"]').isDisabled(), true);
    // …celui qui n'est pas parti, si : on le désactive pour ce lancement.
    await dans('.pl-noeud[data-cle="r13b"]').click();
    await page.waitForFunction(() => { const c = document.querySelector('#plEditeurCorps [data-commun="inactif"]'); return c && !c.disabled; });
    await dans('[data-commun="inactif"]').check();
    await page.locator('#plEditeurModal [data-action="pl-ed-reprendre"]').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
    const v = await e.attendreRun(run, (x) => x.definition.noeuds.find((n) => n.cle === 'r13b').inactif === true, 'la suite du lancement est réécrite');
    assert.equal(v.definition.noeuds.find((n) => n.cle === 'r13a').inactif, undefined);
    const enregistre = (await e.app.api('GET', `/api/pipelines/${p.uid}`)).body.definition;
    assert.equal(enregistre.noeuds.find((n) => n.cle === 'r13b').inactif, undefined, 'le pipeline enregistré ne bouge pas');
    // Le lancement suit la suite modifiée : l'accord donné, le nœud désactivé est sauté.
    await e.repondre(run, 'r13a', 'continuer');
    const fin = await e.attendreRun(run, (x) => x.etat === 'termine', 'le lancement se termine');
    assert.equal(fin.noeuds.r13b.etat, 'saute');
    await ecran(run, 'termine').waitFor();
  });

  /* UN LANCEMENT SE REGARDE LÀ OÙ IL EN EST. Quatorze nœuds en ligne ne tiennent à l'écran qu'à une échelle où l'on
     ne lit plus aucun nom : la vue se pose à 100 % sur le nœud qui tourne, le suit quand le lancement avance, et
     ne bouge plus dès qu'on a déplacé le canevas soi-même. */
  test('E-RUN-15 un long pipeline s’ouvre à 100 % sur le nœud qui tourne, la vue le suit, puis respecte un déplacement fait à la main', async () => {
    const cles = Array.from({ length: 14 }, (_, i) => `r15n${i + 1}`);
    const p = outil.creer(cles.map((c) => [c]), cles.map((c, i) => [i ? cles[i - 1] : 'depart', 'fait', c]), { nom: 'Quatorze' });
    const run = await outil.lancer(p.uid);
    for (const c of cles.slice(0, 9)) { outil.finir(c); await outil.avancer(run); }
    await ouvrir(run);
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r15n10"][data-etat="en_cours"]').waitFor();
    const zone = page.locator('#plRunCanevas .pl-zone');
    const dedans = async (cle) => {
      const z = await zone.boundingBox(); const b = await boite(cle).boundingBox();
      return b.x >= z.x && b.x + b.width <= z.x + z.width && b.y >= z.y && b.y + b.height <= z.y + z.height;
    };
    assert.equal(await page.locator('#plRunCanevas').getAttribute('data-zoom'), '100', 'lisible, pas tout cadré');
    assert.ok(await dedans('r15n10'), 'le nœud qui tourne est à l’écran');
    assert.ok(!(await dedans('r15n1')), 'le début du dessin, lui, ne l’est plus');

    outil.finir('r15n10'); await outil.avancer(run); await relire(page);
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r15n11"][data-etat="en_cours"]').waitFor();
    await page.waitForFunction(() => { const z = document.querySelector('#plRunCanevas .pl-zone').getBoundingClientRect(); const b = document.querySelector('#plRunCanevas .pl-noeud[data-cle="r15n11"]').getBoundingClientRect(); return b.left >= z.left && b.right <= z.right; });

    // Un déplacement à la main : la vue est à l'utilisateur, le lancement qui avance ne la reprend plus.
    const z = await zone.boundingBox();
    await page.mouse.move(z.x + z.width / 2, z.y + z.height - 80);
    await page.mouse.wheel(600, 0);
    await page.waitForFunction(() => document.querySelector('#plRunCanevas .pl-plan').style.transform !== '');
    const avant = await page.locator('#plRunCanevas .pl-plan').evaluate((el) => el.style.transform);
    outil.finir('r15n11'); await outil.avancer(run); await relire(page);
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r15n12"][data-etat="en_cours"]').waitFor();
    assert.equal(await page.locator('#plRunCanevas .pl-plan').evaluate((el) => el.style.transform), avant);
    await e.arreter(run);
  });

  /* ---------- Les cartes « à toi » de la liste, et les gestes du détail d'un nœud ---------- */

  /* La liste, relue tout de suite : les cartes d'un lancement créé derrière l'écran. */
  async function liste() {
    await page.evaluate(() => plAfficherListe());
    await relire(page);
    await page.locator('#plListe:not([hidden])').waitFor();
  }
  const carte = (run, cle) => page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${run}"]${cle ? `[data-cle="${cle}"]` : ''}`);
  const passagesDe = (v, cle) => v.passages.filter((q) => q.cle === cle);
  const reponsesA = (cle) => outil.appels.repondre.filter((r) => r.cle === cle);

  test('E-RUN-16 « Refuser » sur une carte « à toi » : la carte part, le passage sort sur « refuser »', async () => {
    const p = await e.creer('Refuser', [approb('r16a', 1), approb('r16b', 2)], fleches(['depart', 'fait', 'r16a'], ['r16a', 'continuer', 'r16b']));
    const run = (await e.lancer(p.uid)).id;
    await liste();
    await carte(run, 'r16a').locator('[data-action="pl-refuser"]').click();
    await carte(run, 'r16a').waitFor({ state: 'detached' });
    const v = await e.attendreRun(run, (x) => passagesDe(x, 'r16a')[0].issue === 'refuser', 'le refus est enregistré');
    assert.equal(passagesDe(v, 'r16b').length, 0, 'la flèche « continuer » n’est pas prise');
    await e.arreter(run);
  });

  test('E-RUN-17 « Répondre » en texte libre : vide, le champ est signalé et rien ne part ; rempli, la carte part et la réponse arrive au nœud', async () => {
    const p = outil.creer([['r17a'], ['r17b']], [['depart', 'fait', 'r17a'], ['r17a', 'fait', 'r17b']], { nom: 'Réponse libre' });
    outil.poser('r17a', { etat: 'a_toi', raison: 'Quel format pour l’export ?' });
    outil.poser('r17b', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await liste();
    const c = carte(run, 'r17a');
    await c.locator('[data-action="pl-repondre"]').click();
    await c.locator('textarea[data-texte][aria-invalid="true"]').waitFor();
    assert.equal(reponsesA('r17a').length, 0, 'rien n’est parti');
    assert.equal((await e.lire(run)).etat, 'a_toi');
    await c.locator('textarea[data-texte]').fill('CSV, séparateur point-virgule');
    await c.locator('[data-action="pl-repondre"]').click();
    await c.waitFor({ state: 'detached' });
    const v = await e.attendreRun(run, (x) => passagesDe(x, 'r17b').length === 1, 'le nœud suivant démarre');
    assert.equal(passagesDe(v, 'r17a')[0].sorties.valeur, 'CSV, séparateur point-virgule');
    assert.equal(reponsesA('r17a').length, 1);
    await e.arreter(run);
  });

  test('E-RUN-18 une question d’agent : une zone par question, toutes exigées ; un plan s’approuve sans texte', async () => {
    const p = outil.creer([['r18a']], [['depart', 'fait', 'r18a']], { nom: 'Questions d’agent' });
    outil.poser('r18a', { etat: 'a_toi', code: 'question', raison: 'L’agent demande', question: { genre: 'questions', cibles: [{ target_id: 41, project: 'grp/pl-run',
      questions: [{ id: 'q1', question: 'Quel format ?' }, { id: 'q2', question: 'Quel séparateur ?' }] }] } });
    const run = await outil.lancer(p.uid);
    await liste();
    const c = carte(run, 'r18a');
    await c.locator('textarea[data-q="q1"]').fill('CSV');
    await c.locator('[data-action="pl-repondre"]').click();
    await c.locator('textarea[data-q="q2"][aria-invalid="true"]').waitFor();
    assert.equal(reponsesA('r18a').length, 0, 'une question sans réponse bloque l’envoi');
    await c.locator('textarea[data-q="q2"]').fill('point-virgule');
    await c.locator('[data-action="pl-repondre"]').click();
    await c.waitFor({ state: 'detached' });
    await e.attendreRun(run, (x) => x.etat === 'termine', 'le lancement se termine');
    assert.deepEqual(reponsesA('r18a')[0].reponse, { reponses: { 41: { q1: 'CSV', q2: 'point-virgule' } } });

    // Un plan : le bouton dit « Approuver », et un plan approuvé sans un mot est accepté.
    const q = outil.creer([['r18p']], [['depart', 'fait', 'r18p']], { nom: 'Plan à approuver' });
    outil.poser('r18p', { etat: 'a_toi', code: 'plan', raison: 'Le plan de l’agent', actions: ['repondre'], question: { genre: 'plan' } });
    const run2 = await outil.lancer(q.uid);
    await liste();
    const plan = carte(run2, 'r18p');
    assert.equal((await plan.locator('[data-action="pl-repondre"]').innerText()).trim(), 'Approuver');
    await plan.locator('[data-action="pl-repondre"]').click();
    await plan.waitFor({ state: 'detached' });
    await e.attendreRun(run2, (x) => x.etat === 'termine', 'le plan approuvé, le lancement se termine');
    assert.deepEqual(reponsesA('r18p')[0].reponse, { texte: '' });
  });

  test('E-RUN-19 un nœud en échec : « Rejouer » sur sa carte donne un nouveau passage, « Passer » le saute et le lancement avance', async () => {
    const p = outil.creer([['r19a'], ['r19b']], [['depart', 'fait', 'r19a'], ['r19a', 'fait', 'r19b']], { nom: 'Échec à reprendre' });
    outil.programmer('r19a', { issue: 'echec' });
    outil.poser('r19b', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await liste();
    assert.equal(await carte(run, 'r19a').getAttribute('data-code'), 'echec');
    await carte(run, 'r19a').locator('[data-action="pl-rejouer"]').click();
    await e.attendreRun(run, (x) => passagesDe(x, 'r19a').length === 2 && x.a_toi.some((a) => a.cle === 'r19a' && a.code === 'echec'), 'un second passage, de nouveau en échec');
    await relire(page);
    await carte(run, 'r19a').locator('[data-action="pl-passer"]').click();
    await carte(run, 'r19a').waitFor({ state: 'detached' });
    const v = await e.attendreRun(run, (x) => passagesDe(x, 'r19b').length === 1, 'le lancement avance');
    assert.equal(passagesDe(v, 'r19a')[1].etat, 'saute');
    assert.equal(v.noeuds.r19a.etat, 'saute');
    await e.arreter(run);
  });

  test('E-RUN-20 une flèche « demander confirmation » : la carte « confirmer », puis le nœud suivant part', async () => {
    const p = outil.creer([['r20a'], ['r20b']], [['depart', 'fait', 'r20a'], ['r20a', 'fait', 'r20b', { pause: { confirmer: true } }]], { nom: 'Confirmer' });
    outil.programmer('r20a', { issue: 'fait' });
    outil.poser('r20b', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    assert.equal((await e.lire(run)).fleches.f2.en_pause, true);
    await liste();
    const c = page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${run}"][data-code="confirmer"]`);
    await c.locator('[data-action="pl-confirmer"]').click();
    await c.waitFor({ state: 'detached' });
    const v = await e.attendreRun(run, (x) => passagesDe(x, 'r20b').length === 1, 'le nœud suivant démarre');
    assert.equal(v.fleches.f2.en_pause, undefined);
    await e.arreter(run);
  });

  test('E-RUN-21 « Ouvrir le lancement » sur une carte montre d’emblée le nœud de la carte', async () => {
    const p = outil.creer([['r21a'], ['r21b']], [['depart', 'fait', 'r21a'], ['depart', 'fait', 'r21b']], { nom: 'Deux à toi' });
    outil.poser('r21a', { etat: 'a_toi', raison: 'Premier' });
    outil.poser('r21b', { etat: 'a_toi', raison: 'Second' });
    const run = await outil.lancer(p.uid);
    const v = await e.lire(run);
    assert.deepEqual(v.a_toi.map((a) => a.cle).sort(), ['r21a', 'r21b']);
    // Sans `data-cle`, l'écran montrerait le premier « à toi » : on ouvre par la carte de l'AUTRE.
    const autre = v.a_toi[1].cle;
    await liste();
    await carte(run, autre).locator(`[data-action="pl-ouvrir-lancement"][data-cle="${autre}"]`).click();
    await page.locator(`#plLancement[data-run="${run}"] .pl-run-noeud[data-cle="${autre}"]`).waitFor();
    await e.arreter(run);
  });

  test('E-RUN-22 « Ouvrir » l’objet d’un nœud depuis sa carte : MR, vérification, fusion, page, todo — chacun dans son écran', async () => {
    const pageNote = (await e.app.api('POST', '/api/notes', { title: 'Note du pipeline', content: 'Contenu' })).body;
    const liens = { r22mr: { genre: 'mr', id: 9101 }, r22ve: { genre: 'verification', id: 9102 }, r22me: { genre: 'merge', id: 1 }, r22pa: { genre: 'page', id: pageNote.id }, r22to: { genre: 'todo', id: 1 } };
    const cles = Object.keys(liens);
    const p = outil.creer(cles.map((c) => [c]), cles.map((c) => ['depart', 'fait', c]), { nom: 'Des objets' });
    for (const c of cles) outil.poser(c, { etat: 'a_toi', raison: `Voir ${c}`, actions: ['passer'], lien: liens[c] });
    const run = await outil.lancer(p.uid);
    const ouvrirObjet = async (cle) => {
      await liste();
      await carte(run, cle).locator(`[data-action="pl-ouvrir-lien"][data-genre="${liens[cle].genre}"]`).click();
    };
    await ouvrirObjet('r22mr');
    await page.waitForFunction((id) => selectedMr === id && !!document.querySelector('#tab-review.active'), liens.r22mr.id);
    await allerPipelines(page);
    await ouvrirObjet('r22ve');
    await page.locator('#verifyModal:not([hidden])').waitFor();
    assert.equal(await page.evaluate(() => verifyReportId), liens.r22ve.id);
    await page.keyboard.press('Escape');
    await page.locator('#verifyModal').waitFor({ state: 'hidden' });
    await allerPipelines(page);
    await ouvrirObjet('r22me');
    await page.locator('#tab-git.active #gsub-merge.active').waitFor();
    await allerPipelines(page);
    await ouvrirObjet('r22pa');
    await page.locator('#tab-notes.active #notesSubPages:not([hidden])').waitFor();
    await page.waitForFunction((id) => NOTES.pageId === id && window.location.hash === `#/notes/${id}`, pageNote.id);
    await allerPipelines(page);
    await ouvrirObjet('r22to');
    await page.locator('#tab-notes.active #notesSubTodos:not([hidden])').waitFor();
    await allerPipelines(page);
    await e.arreter(run);
  });

  test('E-RUN-23 « Passer ce nœud » dans le détail d’un nœud en échec : sauté, le lancement avance', async () => {
    const p = outil.creer([['r23a'], ['r23b']], [['depart', 'fait', 'r23a'], ['r23a', 'fait', 'r23b']], { nom: 'Passer depuis le détail' });
    outil.programmer('r23a', { issue: 'echec' });
    outil.poser('r23b', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await ouvrir(run);
    await boite('r23a').click();
    await page.locator('#plLancement .pl-run-noeud[data-cle="r23a"] [data-action="pl-passer"]').click();
    const v = await e.attendreRun(run, (x) => passagesDe(x, 'r23b').length === 1, 'le lancement avance');
    assert.equal(v.noeuds.r23a.etat, 'saute');
    await page.locator('#plRunCanevas .pl-noeud[data-cle="r23a"][data-etat="saute"]').waitFor();
    await e.arreter(run);
  });

  test('E-RUN-24 « repris de #n » et « parent #n » ramènent au lancement d’origine', async () => {
    // Repris : « Relancer » un lancement fini en crée un autre, qui dit d'où il vient.
    const p = outil.creer([['r24a']], [['depart', 'fait', 'r24a']], { nom: 'Repris' });
    outil.programmer('r24a', { issue: 'fait' });
    const source = await outil.lancer(p.uid);
    assert.equal((await e.lire(source)).etat, 'termine');
    const repris = (await e.app.api('POST', `/api/pipeline-runs/${source}/rerun`, {})).body;
    assert.equal(repris.source_run_id, source);
    await ouvrir(repris.id);
    await page.locator(`#plLancement .pl-run-tete [data-action="pl-ouvrir-lancement"][data-run="${source}"]`).click();
    await ecran(source).waitFor();

    // Parent : un « Pour chaque » lance un sous-lancement par dépôt ; son « à toi » remonte au parent, avec le
    // lien vers le sous-lancement, qui porte la puce de son parent.
    const q = await e.creer('Pour chaque dépôt', [noeud('r24c', 'pour_chaque', 1, { liste: 'depots' }), approb('r24x', 2)],
      fleches(['depart', 'fait', 'r24c'], ['r24c', 'chaque', 'r24x']), [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }]);
    const parent = (await e.lancer(q.uid, { depots: [{ repo_id: repo.id, base: 'main', head: 'ai/pl-chacun' }] })).id;
    const v = await e.attendreRun(parent, (x) => x.a_toi.some((a) => a.lien && a.lien.genre === 'lancement'), 'le « à toi » du sous-lancement remonte');
    const enfant = v.a_toi.find((a) => a.lien && a.lien.genre === 'lancement').lien.id;
    await liste();
    await carte(parent, 'r24c').locator(`[data-action="pl-ouvrir-lien"][data-genre="lancement"][data-id="${enfant}"]`).click();
    await ecran(enfant).waitFor();
    await page.locator(`#plLancement .pl-run-tete [data-action="pl-ouvrir-lancement"][data-run="${parent}"]`).click();
    await ecran(parent).waitFor();
    /* ET DANS L'AUTRE SENS, SANS « À TOI » : le panneau du « Pour chaque » liste ses sous-lancements — le corps ne se
       joue jamais dans le parent, c'était le seul écran d'où un sous-lancement terminé restait introuvable. */
    await page.locator('#plLancement .pl-noeud[data-cle="r24c"]').click();
    const ligne = page.locator(`#plLancement .pl-run-panneau .pl-run-sous-lien[data-run="${enfant}"]`);
    await ligne.waitFor();
    assert.equal(await page.locator('#plLancement .pl-run-panneau .pl-run-sous-lien').count(), 1, 'un dépôt, une ligne');
    assert.match(await ligne.innerText(), /pl-chacun|grp\//, 'la ligne nomme l’élément');
    assert.deepEqual((await e.lire(parent)).sous_lancements.map((s) => [s.id, s.cle, s.etat]), [[enfant, 'r24c', 'a_toi']]);
    await ligne.click();
    await ecran(enfant).waitFor();
    await page.locator(`#plLancement .pl-run-tete [data-action="pl-ouvrir-lancement"][data-run="${parent}"]`).click();
    await ecran(parent).waitFor();
    await e.arreter(parent);
  });

  test('E-RUN-25 « Modifier la suite » puis « Enregistrer » sans reprendre : la suite est réécrite, le lancement n’a pas bougé', async () => {
    const p = await e.creer('Suite sans reprendre', [approb('r25a', 1), approb('r25b', 2)], fleches(['depart', 'fait', 'r25a'], ['r25a', 'continuer', 'r25b']));
    const run = (await e.lancer(p.uid)).id;
    const avant = await e.lire(run);
    await ouvrir(run);
    await page.locator('#plLancement .pl-run-tete [data-action="pl-suite"]').click();
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    await page.locator('#plEditeurCorps .pl-noeud[data-cle="r25b"]').click();
    await page.waitForFunction(() => { const c = document.querySelector('#plEditeurCorps [data-commun="inactif"]'); return c && !c.disabled; });
    await page.locator('#plEditeurCorps [data-commun="inactif"]').check();
    await page.locator('#plEditeurModal [data-action="pl-ed-enregistrer"]').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
    const v = await e.attendreRun(run, (x) => x.definition.noeuds.find((n) => n.cle === 'r25b').inactif === true, 'la suite est réécrite');
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.stopped_at, null);
    assert.equal(v.passages.length, avant.passages.length, 'aucun passage de plus');
    assert.equal(v.adjusted, true);
    await e.arreter(run);
  });

  test('E-RUN-26 « Modifier la suite » d’un lancement arrêté, puis « Reprendre » : il repart', async () => {
    const p = await e.creer('Suite d’un arrêté', [approb('r26a', 1), approb('r26b', 2)], fleches(['depart', 'fait', 'r26a'], ['r26a', 'continuer', 'r26b']));
    const run = (await e.lancer(p.uid)).id;
    await e.arreter(run);
    assert.ok((await e.lire(run)).stopped_at);
    await ouvrir(run);
    await ecran(run, 'arrete').waitFor();
    await page.locator('#plLancement .pl-run-tete [data-action="pl-suite"]').click();
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    await page.locator('#plEditeurCorps .pl-noeud[data-cle="r26b"]').click();
    await page.waitForFunction(() => { const c = document.querySelector('#plEditeurCorps [data-commun="inactif"]'); return c && !c.disabled; });
    await page.locator('#plEditeurCorps [data-commun="inactif"]').check();
    await page.locator('#plEditeurModal [data-action="pl-ed-reprendre"]').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
    const v = await e.attendreRun(run, (x) => x.stopped_at === null, 'le lancement est repris');
    assert.equal(v.definition.noeuds.find((n) => n.cle === 'r26b').inactif, true);
    await page.waitForFunction((id) => { const r = document.querySelector('#plLancement'); return r.dataset.run === String(id) && r.dataset.etat !== 'arrete'; }, run);
    await e.arreter(run);
  });

  test('E-RUN-27 « Modifier la suite » refusée — le nœud retouché est parti entre-temps : alerte rouge, la fenêtre reste ouverte', async () => {
    const p = await e.creer('Suite refusée', [approb('r27a', 1), approb('r27b', 2)], fleches(['depart', 'fait', 'r27a'], ['r27a', 'continuer', 'r27b']));
    const run = (await e.lancer(p.uid)).id;
    await ouvrir(run);
    await page.locator('#plLancement .pl-run-tete [data-action="pl-suite"]').click();
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    await page.locator('#plEditeurCorps .pl-noeud[data-cle="r27b"]').click();
    await page.waitForFunction(() => { const c = document.querySelector('#plEditeurCorps [data-commun="inactif"]'); return c && !c.disabled; });
    await page.locator('#plEditeurCorps [data-commun="inactif"]').check();
    // Pendant qu'on retouche r27b, quelqu'un donne l'accord ailleurs : r27b part.
    await e.repondre(run, 'r27a', 'continuer');
    await e.attendreRun(run, (x) => passagesDe(x, 'r27b').length === 1, 'r27b est parti');
    await page.locator('#plEditeurModal [data-action="pl-ed-enregistrer"]').click();
    await page.locator('#plEditeurAlerte .pl-rouge').waitFor();
    assert.match(await page.locator('#plEditeurAlerte').innerText(), /r27b/);
    assert.equal(await page.locator('#plEditeurModal').isHidden(), false, 'la fenêtre reste ouverte');
    assert.equal((await e.lire(run)).definition.noeuds.find((n) => n.cle === 'r27b').inactif, undefined, 'rien n’est réécrit');
    // On renonce : la fermeture demande confirmation, la retouche n'étant pas enregistrée.
    await page.locator('#plEditeurModal [data-action="pl-ed-fermer"]').click();
    await page.locator('#confirmModal:not([hidden]) #confirmOk').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
    await e.arreter(run);
  });

  test('E-RUN-28 « Ouvrir le journal du job » : le panneau des journaux montre les lignes du job du nœud', async () => {
    const p = outil.creer([['r28a']], [['depart', 'fait', 'r28a']], { nom: 'Journal du job' });
    outil.poser('r28a', { etat: 'en_cours', progression: { job_id: codage.job } });
    const run = await outil.lancer(p.uid);
    await ouvrir(run);
    await boite('r28a').click();
    await page.locator('#plLancement .pl-run-noeud[data-cle="r28a"] [data-action="pl-run-job"]').click();
    await page.locator('#logPanel:not([hidden])').waitFor();
    const volet = page.locator(`#logBox .logpane[data-job="${codage.job}"]`);
    await volet.waitFor();
    const attendu = e.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id LIMIT 1').get(codage.job).text;
    await page.waitForFunction(([id, t]) => { const v = document.querySelector(`#logBox .logpane[data-job="${id}"]`); return v && !v.hidden && v.textContent.includes(t); }, [codage.job, attendu.trim().slice(0, 30)]);
    await e.arreter(run);
  });

  /* Le dessin n'a pas pu se charger (script bloqué, erreur réseau) : l'écran d'un lancement se rabat sur la liste
     des nœuds, cliquable. Une page à part, où `canevas.js` n'arrive jamais. */
  test('E-RUN-29 sans le composant de dessin : la liste de secours des nœuds, cliquable', async () => {
    const p = outil.creer([['r29a'], ['r29b']], [['depart', 'fait', 'r29a'], ['r29a', 'fait', 'r29b']], { nom: 'Sans dessin' });
    outil.programmer('r29a', { issue: 'fait', sorties: { valeur: 'secours' } });
    outil.poser('r29b', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    const ctx = await e.navigateur.newContext({ viewport: { width: 1500, height: 950 } });
    try {
      const autre = await ctx.newPage();
      await autre.route('**/js/ecrans/pipelines/canevas.js', (r) => r.abort());
      await autre.goto(e.app.base);
      await allerPipelines(autre);
      assert.equal(await autre.evaluate(() => typeof plEditeurMonter), 'undefined');
      await autre.evaluate((x) => plOuvrirLancement(x), run);
      await autre.locator(`#plLancement[data-run="${run}"] #plRunCanevas .pl-secours`).waitFor();
      assert.equal(await autre.locator('#plRunCanevas .pl-secours [data-action="pl-run-noeud"][data-cle="r29b"]').getAttribute('data-etat'), 'en_cours');
      await autre.locator('#plRunCanevas .pl-secours [data-action="pl-run-noeud"][data-cle="r29a"]').click();
      await autre.locator('#plLancement .pl-run-noeud[data-cle="r29a"][data-etat="fait"]').waitFor();
      assert.match(await autre.locator('#plLancement .pl-run-noeud .pl-valeurs').first().innerText(), /secours/);
    } finally { await ctx.close(); }
    await e.arreter(run);
  });

  test('aucune erreur de page pendant le parcours', () => { assert.deepEqual(e.erreurs, []); });
});
