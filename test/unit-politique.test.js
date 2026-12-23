'use strict';
/* LA POLITIQUE DE SÉCURITÉ, MODULE SEUL (secu_action_plan.md, P0) : lecture, signature, schéma,
 * expiration, propriétaire, et les règles qu'elle applique à la configuration — sans serveur.
 * Le fichier vit dans un dossier jetable désigné par `MERGERIE_POLICY_FILE`, posée AVANT le
 * chargement du module, qui la lit une fois. */
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { preparerPolitique } = require('./helpers/politique');

describe('Politique de sécurité — le module', () => {
  let pol;
  let politique;
  let events;
  before(() => {
    process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-politique-'));
    delete process.env.MERGERIE_SECURITY_POLICY;
    pol = preparerPolitique();
    // eslint-disable-next-line global-require
    politique = require('../src/core/politique');
    // eslint-disable-next-line global-require
    events = require('../src/core/events');
  });

  test('sans fichier : aucune politique, rien d’imposé, la configuration passe telle quelle', () => {
    pol.retirer();
    assert.equal(politique.relire().etat, 'absente');
    assert.equal(politique.valide(), true);
    assert.equal(politique.restreint(), false);
    const cfg = { agent_mode: 'yolo' };
    assert.equal(politique.superposer(cfg), cfg);
    assert.deepEqual(politique.contraindre({ agent_mode: 'yolo' }, cfg), { patch: { agent_mode: 'yolo' }, refus: [] });
    assert.deepEqual(politique.ecarts(cfg), []);
  });

  test('R5 : un poste administré se reconnaît à la clé du dossier système — politique disparue, il ne revient pas au standard', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-sys-'));
    assert.equal(politique.administreParDossier(d), false, 'poste jamais administré : rien ne change');
    fs.writeFileSync(path.join(d, 'mergerie-policy.pub'), 'cle');
    assert.equal(politique.administreParDossier(d), true);
    assert.equal(politique.administreParDossier(path.join(d, 'absent')), false);
    /* Revue : la clé de la DSI présente, la politique système absente, `MERGERIE_POLICY_FILE` posée (fichier signé par
       une clé à l'utilisateur) : restreint, jamais « appliquée ». Sans la clé système, la variable reste suivie. */
    assert.ok(politique.FICHIER_VARIABLE, 'la variable est posée dans ce fichier de test');
    pol.poser({ agents: { mode: 'secure' } });
    assert.equal(politique.calculer(new Date(), { dossierSysteme: path.join(d, 'absent') }).etat, 'appliquee', 'poste non administré : la variable vaut');
    const c = politique.calculer(new Date(), { dossierSysteme: d });
    assert.equal(c.etat, 'restreint');
    assert.equal(c.raison, 'absente');
    assert.notEqual(c.origine, 'variable');
    pol.retirer();
  });

  test('une politique signée s’applique ; modifiée d’un octet, elle donne le mode restreint', () => {
    pol.poser({ agents: { mode: 'secure' } });
    const e = politique.relire();
    assert.equal(e.etat, 'appliquee', JSON.stringify(e));
    assert.equal(e.version, 'test-1');
    assert.equal(e.origine, 'variable');
    assert.equal(e.droits, 'dispense', 'MERGERIE_POLICY_FILE : réservée aux tests, sans contrôle des droits');
    pol.poser({ agents: { mode: 'secure' } }, { falsifier: true });
    const r = politique.relire();
    assert.equal(r.etat, 'restreint');
    assert.equal(r.raison, 'signature');
    assert.equal(politique.valide(), false);
    assert.deepEqual(politique.imposes(), {}, 'une politique invalide n’impose rien : elle restreint');
  });

  test('expirée : mode restreint ; à J-14 : alerte, une fois par jour', async () => {
    pol.poser({ expire_le: new Date(Date.now() - 1000).toISOString() });
    assert.equal(politique.relire().raison, 'expiree');

    const recues = [];
    const off = events.on('politique.expiration_proche', (p) => { recues.push(p); });
    pol.poser({ expire_le: new Date(Date.now() + 10 * pol.JOUR).toISOString() });
    const e = politique.relire();
    assert.equal(e.etat, 'appliquee');
    assert.equal(e.expiration_proche, true);
    assert.equal(e.jours_restants, 10);
    politique.relire();
    await new Promise((r) => setImmediate(r));
    off();
    assert.equal(recues.length, 1, 'une seule alerte par jour');
    assert.equal(recues[0].jours, 10);
  });

  test('schéma strict : champ inconnu, valeur invalide, champ obligatoire absent', () => {
    assert.deepEqual(politique.valider({ version: '1', expire_le: '2030-01-01' }), []);
    assert.match(politique.valider({ version: '1', expire_le: '2030-01-01', agent: {} }).join(), /champ inconnu : agent/);
    assert.match(politique.valider({ version: '1', expire_le: '2030-01-01', agents: { mod: 'secure' } }).join(), /agents\.mod/);
    assert.match(politique.valider({ version: '1', expire_le: '2030-01-01', agents: { mode: 'yolo' } }).join(), /agents\.mode/);
    assert.match(politique.valider({ expire_le: '2030-01-01' }).join(), /obligatoire absent : version/);
    pol.poser({ plugins: { actif: false } });
    const e = politique.relire();
    assert.equal(e.raison, 'schema');
    assert.match(e.detail.join(), /plugins\.actif/);
  });

  test('propriétaire : root seul peut écrire, pour le fichier, la signature, la clé et le dossier', () => {
    const ok = { uid: 0, mode: 0o100644 };
    assert.equal(politique.proprietaireSur([ok, ok, ok, { uid: 0, mode: 0o40755 }]), true);
    assert.equal(politique.proprietaireSur([{ uid: 501, mode: 0o100644 }, ok, ok, ok]), false, 'pas à root');
    assert.equal(politique.proprietaireSur([{ uid: 0, mode: 0o100664 }, ok, ok, ok]), false, 'groupe en écriture');
    assert.equal(politique.proprietaireSur([ok, ok, ok, { uid: 0, mode: 0o40777 }]), false, 'dossier ouvert');
    // R6 : sous Windows aussi, Mergerie lit les droits (ACL NTFS) : plus rien n'est laissé à la seule DSI.
    assert.equal(politique.droitsDe('systeme', 'win32'), 'verifies');
    assert.equal(politique.droitsDe('systeme', 'linux'), 'verifies');
    assert.equal(politique.droitsDe('systeme', 'darwin'), 'verifies');
  });

  test('superposition : seules les valeurs imposées recouvrent, sans toucher l’objet de départ', () => {
    pol.poser({
      agents: { mode: 'secure', backends_autorises: ['copilot'], args_interdits: ['--yolo'] },
      pipelines: { actifs: false },
      verificateurs: { automatiques: false },
      retention: { historique_jours: 30, mr_jours: 60 },
    });
    assert.equal(politique.relire().etat, 'appliquee');
    const brute = { agent_mode: 'yolo', pipelines_enabled: '1', auto_review_new: '1', auto_rereview_stale: '0', agent_backend: 'claude', retention_days: 0 };
    const vue = politique.superposer(brute);
    assert.equal(vue.agent_mode, 'secure');
    assert.equal(vue.pipelines_enabled, '0');
    assert.equal(vue.auto_review_new, '0');
    assert.equal(vue.retention_days, 30);
    assert.equal(vue.mr_retention_days, 60);
    assert.equal(vue.agent_backend, 'claude', 'un champ à règle ne se superpose pas');
    assert.equal(brute.agent_mode, 'yolo', 'l’objet de départ est intact');
    const champs = politique.ecarts(brute).map((x) => x.champ).sort();
    assert.deepEqual(champs, ['agent_backend', 'agent_mode', 'auto_review_new', 'mr_retention_days', 'pipelines_enabled', 'retention_days']);
  });

  test('écriture : la valeur imposée est retirée, une autre est refusée ; une règle ne refuse qu’une valeur NOUVELLE contraire', () => {
    pol.poser({
      agents: { mode: 'secure', backends_autorises: ['copilot'], args_interdits: ['--yolo', '--allow-all-tools'] },
      forges: { hotes_autorises: ['gitlab.example.com'] },
      partage: { depot_impose: 'https://gitlab.example.com/equipe/donnees.git' },
    });
    politique.relire();
    const avant = { agent_mode: 'yolo', agent_backend: 'claude', agent_args: '--model x', gitlab_url: 'https://autre.example.org', data_repo_url: '' };

    let r = politique.contraindre({ agent_mode: 'secure', language: 'en' }, avant);
    assert.deepEqual(r, { patch: { language: 'en' }, refus: [] });
    r = politique.contraindre({ agent_mode: 'yolo' }, avant);
    assert.deepEqual(r.refus.map((x) => x.champ), ['agent_mode']);

    // Le formulaire renvoie la valeur déjà en base : un écart existant, pas une écriture.
    assert.deepEqual(politique.contraindre({ agent_backend: 'claude', gitlab_url: 'https://autre.example.org' }, avant).refus, []);
    assert.deepEqual(politique.contraindre({ agent_backend: 'codex' }, avant).refus.map((x) => x.raison), ['backend']);
    assert.deepEqual(politique.contraindre({ agent_backend: 'copilot' }, avant).refus, []);
    assert.deepEqual(politique.contraindre({ agent_backend: 'auto' }, avant).refus, [], '« auto » se contrôle au lancement');
    assert.deepEqual(politique.contraindre({ agent_args: '--model y' }, avant).refus, []);
    assert.deepEqual(politique.contraindre({ agent_args: '--model y --allow-all-tools' }, avant).refus.map((x) => x.raison), ['argument']);
    assert.deepEqual(politique.contraindre({ gitlab_url: 'https://ailleurs.example.net' }, avant).refus.map((x) => x.raison), ['hote']);
    assert.deepEqual(politique.contraindre({ gitlab_url: 'https://GitLab.example.com/' }, avant).refus, []);
    assert.deepEqual(politique.contraindre({ data_repo_url: 'https://gitlab.example.com/equipe/donnees' }, avant).refus, [], 'même dépôt, sans .git');
    assert.deepEqual(politique.contraindre({ data_repo_url: 'git@gitlab.example.com:moi/perso.git' }, avant).refus.map((x) => x.raison), ['depot']);
  });

  test('un changement d’état prévient les abonnés, une relecture identique non', () => {
    pol.poser({ agents: { mode: 'secure' } });
    politique.relire();
    const vus = [];
    const off = politique.surChangement((apres, avant) => vus.push(`${avant.etat}→${apres.etat}`));
    politique.relire();
    assert.deepEqual(vus, []);
    pol.retirer();
    politique.relire();
    pol.poser({ agents: { mode: 'secure' } }, { falsifier: true });
    politique.relire();
    off();
    assert.deepEqual(vus, ['appliquee→absente', 'absente→restreint']);
  });

  /* L'EXEMPLE DONNÉ AUX RSSI (`docs/admin/mergerie-policy.exemple.json`) : valide, et COMPLET — chaque clé du
     schéma y figure, pour qu'une clé ajoutée sans son exemple fasse échouer ce test. */
  test('l’exemple de politique des RSSI est valide et porte chaque clé du schéma', () => {
    const exemple = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'admin', 'mergerie-policy.exemple.json'), 'utf8'));
    assert.deepEqual(politique.valider(exemple), []);
    const manquantes = [];
    for (const [k, regle] of Object.entries(politique.SCHEMA)) {
      if (!(k in exemple)) { manquantes.push(k); continue; }
      if (typeof regle === 'object') for (const sk of Object.keys(regle)) if (!(sk in exemple[k])) manquantes.push(`${k}.${sk}`);
    }
    assert.deepEqual(manquantes, []);
  });

  /* R6 : LES ACL. Les lecteurs, sur des sorties réelles de chaque système ; puis, sur ce poste, une vraie ACL posée par
     un utilisateur ordinaire (macOS : `chmod +a`), que le contrôle doit voir. */
  test('R6 : ACL étendues — macOS, Linux, Windows : un compte ordinaire qui peut écrire est vu, un administrateur non', () => {
    assert.deepEqual(politique.aclMac('-rw-r--r--+ 1 root  wheel  10 Dec 20 10:00 f\n 0: user:alice allow write,append\n 1: group:admin allow write\n 2: group:staff allow read\n'), ['user:alice']);
    assert.deepEqual(politique.aclMac('-rw-r--r--  1 root  wheel  10 Dec 20 10:00 f\n'), []);
    assert.deepEqual(politique.aclMac(' 0: group:everyone deny write\n 1: user:bob inherited allow add_file,delete_child\n'), ['user:bob']);
    assert.deepEqual(politique.aclLinux('user::rw-\nuser:alice:rw-\ngroup::r--\nmask::rw-\nother::r--\n'), ['user:alice']);
    assert.deepEqual(politique.aclLinux('user::rw-\nuser:alice:rw-\ngroup::r--\nmask::r--\nother::r--\n'), [], 'le masque retire l’écriture');
    assert.deepEqual(politique.aclLinux('user::rw-\ngroup:dev:rwx\nmask::rwx\n'), ['group:dev']);
    // Revue n°2 (P1.1) : les ACL PAR DÉFAUT d'un dossier, héritées par ce qui y sera créé, sous leur propre masque.
    assert.deepEqual(politique.aclLinux('user::rwx\ngroup::r-x\nother::r-x\ndefault:user::rwx\ndefault:user:bob:rwx\ndefault:mask::rwx\n'), ['default:user:bob']);
    assert.deepEqual(politique.aclLinux('user::rwx\ndefault:user:bob:rwx\ndefault:mask::r-x\n'), [], 'le masque par défaut retire l’écriture héritée');
    const ADM = 'S-1-5-32-544'; const SYS = 'S-1-5-18'; const USERS = 'S-1-5-32-545'; const ALICE = 'S-1-5-21-1-2-3-1001';
    assert.deepEqual(politique.aclWindows(`PROPRIETAIRE|${ADM}\n${SYS}|Allow|2032127\n${ADM}|Allow|2032127\n${USERS}|Allow|1179817\n`), [], 'Utilisateurs en lecture/exécution : sûr');
    assert.deepEqual(politique.aclWindows(`PROPRIETAIRE|${ADM}\n${USERS}|Allow|1245631\n`), [USERS], 'Utilisateurs en modification');
    assert.deepEqual(politique.aclWindows(`PROPRIETAIRE|${ALICE}\n${SYS}|Allow|2032127\n`), [`proprietaire:${ALICE}`]);
    assert.deepEqual(politique.aclWindows(`${SYS}|Allow|2032127\n`), ['proprietaire-illisible'], 'fail-closed');
    assert.deepEqual(politique.aclWindows(`PROPRIETAIRE|${ADM}\n${ALICE}|Deny|2032127\n`), [], 'un refus n’ouvre rien');
  });

  test('R6 : sur ce poste, une vraie ACL d’écriture est vue', { skip: process.platform === 'darwin' ? false : 'chmod +a : macOS seulement' }, () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pol-acl-')), 'mergerie-policy.json');
    fs.writeFileSync(f, '{}');
    assert.deepEqual(politique.ecrituresTierces(f), []);
    const moi = os.userInfo().username;
    require('node:child_process').execFileSync('/bin/chmod', ['+a', `user:${moi} allow write,append`, f]);   // eslint-disable-line global-require
    assert.deepEqual(politique.ecrituresTierces(f), [`user:${moi}`]);
  });

  /* LE PROFIL PILOTE (retours RSSI) : la politique stricte du pilote, valide telle quelle — Copilot seul et prouvé,
     isolation sans Docker, rien de parti seul, ni plugin ni pipeline, audit, coffre, aucune mise à jour en ligne. */
  test('le profil pilote est valide et strict', () => {
    const pilote = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'admin', 'mergerie-policy.pilote.json'), 'utf8'));
    assert.deepEqual(politique.valider(pilote), []);
    assert.equal(pilote.verificateurs.docker, false);
    assert.equal(pilote.verificateurs.isolation, true);
    assert.equal(pilote.verificateurs.automatiques, false);
    assert.equal(pilote.agents.copilot.exiger_prouve, true);
    assert.equal(pilote.plugins.actifs, false);
    assert.equal(pilote.pipelines.actifs, false);
    assert.equal(pilote.mises_a_jour.autorisees, false);
    /* Revue n°2 (§4) : aucune restriction supposée d'une clé absente — chacune est posée. */
    assert.deepEqual(pilote.verificateurs.ports_locaux, [], 'boucle locale : aucun port implicite');
    assert.deepEqual(pilote.verificateurs.sockets_locales, []);
    assert.equal(pilote.verificateurs.home_jetable, true);
    assert.ok(Array.isArray(pilote.verificateurs.variables.noms_autorises));
    assert.deepEqual(pilote.verificateurs.variables.fichiers_sensibles, []);
    assert.deepEqual(pilote.agents.backends_autorises, ['copilot']);
    assert.equal(pilote.agents.binaires.length, 1, 'binaire homologué (empreinte à remplacer)');
    assert.deepEqual(pilote.agents.commandes_autorisees, []);
    assert.equal(pilote.partage.actif, false);
    assert.equal(pilote.audit.obligatoire, true);
    assert.equal(pilote.audit.bloquer_si_retard, true);
    assert.equal(pilote.reseau.connexions, 'refuser');
  });
});
