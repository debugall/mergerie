'use strict';
/* CE QUE L'OUTIL PRODUIT SUIT LA LANGUE, PAS SEULEMENT CE QU'IL AFFICHE.
 *
 * L'interface était traduite depuis longtemps (2200 clés × 2 langues) ; le SERVEUR, lui,
 * parlait français quoi qu'il arrive. Un utilisateur anglophone avait donc des écrans anglais
 * et, dès qu'il lançait quelque chose, un journal de job et des messages d'erreur en français —
 * c'est-à-dire précisément au moment où il a besoin de comprendre.
 *
 * Ce fichier vérifie les deux bouts de la chaîne : le journal d'un job réel, et l'erreur d'une
 * route. Sur des sorties RÉELLES, pas sur le dictionnaire — une clé traduite qu'on n'appelle
 * pas ne traduit rien.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

const ACCENTS = /[àâäçéèêëîïôöùûüÀÂÄÇÉÈÊËÎÏÔÖÙÛÜœ]/;

describe('Le serveur parle la langue choisie', () => {
  let app; let repoId;

  before(async () => {
    app = await startApp();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'lang-')));
    app.state.branches['grp/app'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: repo.mainSha } }];
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;
  });
  after(async () => { await app.stop(); });

  // Le journal complet d'une session de codage, lignes concaténées.
  async function journalDUneSession(branche) {
    const { body: t } = await app.api('POST', '/api/tasks', {
      prompt: 'Ajoute un endpoint /health', targets: [{ repo_id: repoId, branch: branche }],
    });
    /* On borne la lecture aux lignes de CE job : le test précédent a tourné en français, et
       relire tout le journal ferait échouer celui-ci sur les phrases du voisin. */
    const depuis = app.db.prepare('SELECT COALESCE(MAX(id), 0) m FROM job_log').get().m;
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api);
    return app.db.prepare('SELECT text FROM job_log WHERE id > ? ORDER BY id').all(depuis)
      .map((l) => l.text).join('\n');
  }

  test('en français, le journal d’un job est en français', async () => {
    await app.api('PUT', '/api/config', { language: 'fr' });
    const journal = await journalDUneSession('feat/fr');
    assert.match(journal, /création de la branche|exécution/, 'les lignes de journal sont traduites');
    assert.match(journal, /branche poussée|commit prêt/);
  });

  /* LE CŒUR DU TEST. Même geste, langue anglaise : plus un mot de français dans ce que
     l'outil vient d'écrire. On cherche les mots eux-mêmes, pas une clé. */
  test('en anglais, le même job est en anglais — sans un mot de français', async () => {
    await app.api('PUT', '/api/config', { language: 'en' });
    const journal = await journalDUneSession('feat/en');
    assert.match(journal, /creating branch|run \(/, 'le journal est passé à l’anglais');
    /* La règle générale plutôt qu'une liste de phrases : PLUS UN SEUL accent dans ce que
       l'outil vient d'écrire. Une liste ne protège que les phrases qu'on a pensé à y mettre —
       et c'est toujours celle qu'on a oubliée qui reste en français. Le décor est choisi pour
       n'apporter aucun accent de son côté (prompt et branche sans accent, git parle anglais). */
    const fautives = journal.split('\n').filter((l) => /[àâäçéèêëîïôöùûüÀÂÄÇÉÈÊËÎÏÔÖÙÛÜœ]/.test(l));
    assert.deepEqual(fautives, [], 'aucune ligne ne doit rester en français');
  });

  /* Les erreurs comptent double : c'est ce qu'on lit quand on ne comprend pas ce qui se passe.
     Une session de suivi sans branche produit une erreur qui vient du serveur. */
  test('les messages d’erreur suivent aussi la langue', async () => {
    await app.api('PUT', '/api/config', { language: 'en' });
    const { body: t } = await app.api('POST', '/api/tasks', {
      prompt: 'peu importe', targets: [{ repo_id: repoId, branch: 'jamais/creee' }],
    });
    await app.api('POST', `/api/tasks/${t.id}/followup`, { instruction: 'continue' });
    await waitForJobs(app.api);
    const erreur = (await app.api('GET', `/api/tasks/${t.id}`)).body.task.last_error || '';
    assert.ok(erreur, 'la session est en erreur');
    assert.doesNotMatch(erreur, /[àâçéèêëîïôùû]/,
      `l’erreur ne doit plus contenir de français : ${erreur.slice(0, 120)}`);

    await app.api('PUT', '/api/config', { language: 'fr' });   // on rend le décor
  });

  /* LA LANGUE DE L'ÉCRAN L'EMPORTE SUR CELLE DE LA BASE, le temps d'une requête. La langue de
     l'interface vit dans le navigateur ; le serveur, lui, lisait la configuration enregistrée.
     Passer l'écran en anglais laissait donc en français tout ce que le serveur FABRIQUE — les
     libellés du mode démo (« Mes dépôts (démo) ») au milieu d'un onglet traduit, et les
     messages d'erreur. L'en-tête `X-Mergerie-Lang` corrige les deux d'un coup. */
  test('l’en-tête de langue de l’écran prime sur la langue enregistrée', async () => {
    await app.api('PUT', '/api/config', { language: 'fr' });

    const enTete = async (lang) => {
      const res = await fetch(`${app.base}/api/tasks/999999`, { headers: { 'X-Mergerie-Lang': lang, Authorization: `Bearer ${app.localToken}` } });
      return (await res.json()).error || '';
    };
    const fr = await enTete('fr');
    const en = await enTete('en');
    assert.ok(fr && en, 'les deux appels doivent rendre une erreur');
    assert.notEqual(fr, en, 'la même route doit répondre dans deux langues différentes');
    /* On compare aux MOTS, pas aux accents : « session introuvable » n'en porte aucun, et une
       sonde par accents aurait déclaré ce français anglais. */
    assert.match(fr, /introuvable/i, `le français attendu, vu : ${fr}`);
    assert.match(en, /not found/i, `l’anglais attendu, vu : ${en}`);

    // Sans en-tête, on retombe sur la langue enregistrée : un script qui appelle l'API garde
    // le comportement d'avant.
    const sansEnTete = (await app.api('GET', '/api/tasks/999999')).body.error || '';
    assert.equal(sansEnTete, fr);
  });

  /* CE QUI PART À L'AGENT SUIT LA LANGUE AUSSI. Les gabarits de prompt étaient bilingues, mais les fragments que le
     serveur y ajoute (périmètre, instruction de questions, bloc de sortie) restaient français : un agent recevait
     une consigne anglaise finie en français, et répondait dans la langue de la fin. `agent_pass.prompt` est ce qui
     a RÉELLEMENT été envoyé. */
  test('en anglais, la consigne envoyée à l’agent ne porte plus de français', async () => {
    await app.api('PUT', '/api/config', { language: 'en' });
    await journalDUneSession('feat/en-prompt');
    const envoye = app.db.prepare('SELECT prompt FROM agent_pass ORDER BY id DESC LIMIT 1').get();
    assert.ok(envoye && envoye.prompt, 'la passe a gardé sa consigne');
    const fautives = envoye.prompt.split('\n').filter((l) => ACCENTS.test(l));
    assert.deepEqual(fautives, [], 'aucune ligne de la consigne ne doit rester en français');
    await app.api('PUT', '/api/config', { language: 'fr' });
  });

  /* LES COMMANDES GIT LIVRÉES sont semées en base, en français. Leur libellé suit la langue tant qu'il est resté
     celui du semis ; renommé, il appartient à l'utilisateur. */
  test('les commandes git livrées suivent la langue, pas celles qu’on a renommées', async () => {
    const lire = async (lang) => (await (await fetch(`${app.base}/api/git-commands`, { headers: { 'X-Mergerie-Lang': lang, Authorization: `Bearer ${app.localToken}` } })).json());
    const fr = await lire('fr');
    const en = await lire('en');
    assert.ok(fr.length >= 4 && fr.length === en.length);
    assert.ok(fr.some((c) => c.label === 'Récupérer tout (fetch)'), fr.map((c) => c.label).join(' | '));
    assert.deepEqual(en.filter((c) => ACCENTS.test(c.label)).map((c) => c.label), [], 'plus un libellé français en anglais');
    assert.ok(en.some((c) => c.label === 'Fetch everything'));
    assert.deepEqual(en.map((c) => c.command), fr.map((c) => c.command), 'seul le libellé change');

    const perso = 'Récup à ma façon';
    await app.api('PUT', `/api/git-commands/${fr[0].id}`, { label: perso });
    assert.equal((await lire('en')).find((c) => c.id === fr[0].id).label, perso, 'un libellé renommé ne bouge plus');
  });

  /* LE GABARIT DU COMMENTAIRE DE VÉRIFICATION : ses champs ont un nom anglais (`{verifier}`, `{commands}`,
     `{time}`), et les noms français d'origine restent lus — un gabarit déjà enregistré ne casse pas. */
  test('le commentaire de vérification accepte les champs en anglais comme en français', async () => {
    const verify = require('../src/verify/verify');
    const i18n = require('../src/core/i18n');
    i18n.setLang('en');
    try {
      const defaut = verify.gabaritCommentaireDefaut();
      assert.match(defaut, /\{commands\}/);
      assert.match(defaut, /\{time\}/);
      assert.doesNotMatch(defaut, /\{verificateur\}|\{commandes\}|\{heure\}/, 'le gabarit anglais ne montre plus de nom français');
      assert.ok(verify.champsCommentaire().includes('verifier') && !verify.champsCommentaire().includes('verificateur'));
    } finally { i18n.setLang('fr'); }
    assert.match(verify.gabaritCommentaireDefaut(), /\{commandes\}/, 'le français garde ses noms');
    assert.ok(verify.champsCommentaire().includes('verificateur'));
  });

  /* LES AGENTS LIVRÉS EN ANGLAIS nommaient leur sous-agent `chercheur` : le prompt disait « hand the search to the
     `chercheur` subagent ». Le nom du sous-agent et celui que cite le prompt vont ensemble. */
  test('les agents livrés en anglais n’ont plus de sous-agent au nom français', async () => {
    const defauts = require('../src/agent/defaults');
    for (const cle of defauts.CLES) {
      const en = defauts.ligneDefaut(cle, 'en');
      const noms = Object.keys(JSON.parse(en.subagents_json || '{}'));
      assert.ok(!noms.some((n) => /chercheur|explorateur/.test(n)), `${cle} : ${noms}`);
      for (const n of noms) assert.ok(en.system_prompt.includes(`\`${n}\``) || !/subagent/.test(en.system_prompt), `${cle} : le prompt cite son sous-agent « ${n} »`);
      assert.doesNotMatch(JSON.stringify(en), /chercheur|NON CONCERN/, cle);
    }
    const fr = defauts.ligneDefaut('investigator', 'fr');
    assert.deepEqual(Object.keys(JSON.parse(fr.subagents_json)), ['chercheur'], 'le jeu français est inchangé');
  });

  /* LA PAGE D'ACCÈS (poste ouvert au réseau) est servie avant tout écran : elle était écrite en dur. */
  test('la page d’accès suit la langue', async () => {
    const garde = require('../src/core/garde');
    const i18n = require('../src/core/i18n');
    i18n.setLang('en');
    try {
      const page = garde.pageAcces({ erreur: 'x' });
      assert.match(page, /<html lang="en">/);
      assert.match(page, /access token/i);
      assert.doesNotMatch(page, ACCENTS);
    } finally { i18n.setLang('fr'); }
    assert.match(garde.pageAcces(), /Jeton d’accès/);
  });
});
