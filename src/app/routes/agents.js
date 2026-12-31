'use strict';
/* Les agents : profils de session, connaissance d’un agent de domaine, skills et sous-agents de fichier.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const { app } = require('../app');
const approbation = require('../../data/approbation');
const configModule = require('../../data/config');
const { getConfig, updateConfig } = configModule;
const i18n = require('../../core/i18n');
const { t } = i18n;
const agentsession = require('../../agent/session');
const skillscan = require('../../agent/skillscan');
const agentprofile = require('../../agent/profile');
const agentknowledge = require('../../agent/knowledge');
const knowledgeSkill = require('../../agent/knowledge-skill');
const agentschedule = require('../../agent/schedule');
const demoAgents = require('../../demo/agents');
const db = require('../../db');
const jobs = require('../../jobs');
const { wrap } = require('../http');
const { reposPourScan } = require('../lib/sessions');
const { contexteSkills, skillsNatifs } = require('../../session/skills-demande');
const { exigerMemeEtat } = require('../lib/verifications');

/* ---------- AGENTS : les profils de session ----------
   Toutes les routes rendent la MÊME forme (`agentprofile.lire`) : la liste et le détail ne
   divergent pas, et l'écran n'a qu'un rendu à écrire. `age()` n'est PAS dedans — il fait un
   fetch par dépôt, et la liste se recharge à chaque passage sur l'onglet. */
function agentOu404(id) {
  const a = agentprofile.lire(Number(id));
  if (!a) { const e = new Error(t('agents.err.not-found')); e.status = 404; throw e; }
  return a;
}
app.get('/api/agents', wrap((req, res) => { res.json(agentprofile.lister()); }));
app.get('/api/agents/:id', wrap((req, res) => { res.json(agentOu404(req.params.id)); }));
app.post('/api/agents', wrap((req, res) => {
  const errs = agentprofile.valider(req.body || {});
  if (errs.length) return res.status(400).json({ error: t(errs[0]), errors: errs });
  res.status(201).json(agentprofile.creer(req.body || {}));
}));
app.put('/api/agents/:id', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  const errs = agentprofile.valider({ ...a, ...(req.body || {}) }, a.id);
  if (errs.length) return res.status(400).json({ error: t(errs[0]), errors: errs });
  const r = agentprofile.modifier(a.id, req.body || {});
  agentknowledge.viderCacheAge(a.id);   // ses branches ont pu changer
  res.json(r);
}));
app.delete('/api/agents/:id', wrap((req, res) => {
  agentOu404(req.params.id);
  agentprofile.supprimer(Number(req.params.id));
  res.json({ ok: true });
}));
app.post('/api/agents/:id/approve', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  exigerMemeEtat((req.body || {}).signature, approbation.signature(approbation.empreinteAgent(a.id)));
  approbation.approuverAgent(a.id);
  res.json(agentprofile.lire(a.id));
}));
app.post('/api/agents/:id/duplicate', wrap((req, res) => {
  const source = agentOu404(req.params.id);
  /* LA COPIE D'UN AGENT EN ATTENTE SERAIT APPROUVÉE à sa création — une copie est un agent créé
     ici. Ce serait approuver les permissions de l'original sans les avoir regardées. */
  if (!approbation.agentApprouve(source.id)) {
    const e = new Error(t('agents.err.not-approved', { name: source.name }));
    e.code = 'APPROBATION'; e.status = 409;
    throw e;
  }
  res.status(201).json(agentprofile.dupliquer(Number(req.params.id)));
}));
app.post('/api/agents/:id/restore', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  if (!a.builtin_key) throw new Error(t('agents.err.not-builtin'));
  res.json(agentprofile.restaurer(a.id));
}));
/* Lancer. `ask` PART ; `code` ne part pas — il rend de quoi PRÉ-REMPLIR la modale de session,
   parce qu'un agent qui se met à écrire dans des dépôts sans qu'on ait vu lesquels serait
   exactement ce que la règle « un agent ne devine jamais un dépôt » interdit. */
app.post('/api/agents/:id/run', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  const mode = (req.body && req.body.mode) === 'code' ? 'code' : 'ask';
  if (mode === 'code' && a.kind !== 'code' && !a.is_domain) throw new Error(t('agents.err.no-code-mode'));
  const question = String((req.body && req.body.question) || '');
  const repoIds = (req.body && req.body.repo_ids) || null;
  if (mode === 'code') {
    /* Le mode « code » ne lance rien ici, il préremplit une session — qui tournera avec les
       permissions de l'agent. Même porte que le lancement direct. */
    if (!approbation.agentApprouve(a.id)) {
      const e = new Error(t('agents.err.not-approved', { name: a.name }));
      e.code = 'APPROBATION'; e.status = 409;
      throw e;
    }
    const m = agentprofile.materialize(a, { mode, question, repoIds });
    return res.json({ prefill: { kind: m.kind, targets: m.targets, prompt: m.prompt, agent_id: a.id, label: m.label } });
  }
  res.json(agentprofile.lancer(a, { mode, question, repoIds, triggeredBy: 'manual' }));
}));
/* ---------- La connaissance d'un agent de domaine ----------
   Trois gestes : relire, corriger à la main, faire refaire. Le troisième est le seul qui coûte
   un appel IA, et le seul dont le résultat ATTEND une validation. */
app.get('/api/agents/:id/knowledge', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  res.json(agentknowledge.versions(a.id));
}));
app.get('/api/agents/:id/knowledge/:version', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  const v = agentknowledge.versionDe(a.id, req.params.version);
  if (!v) throw new Error(t('agents.err.version-not-found'));
  res.json(v);
}));
app.put('/api/agents/:id/knowledge', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  const r = agentknowledge.editer(a, (req.body || {}).content);
  agentknowledge.viderCacheAge(a.id);
  res.json(r);
}));
app.post('/api/agents/:id/knowledge/refresh', wrap(async (req, res) => {
  const a = agentOu404(req.params.id);
  if (!a.is_domain) throw new Error(t('agents.err.not-domain'));
  const corps = req.body || {};
  // « Dessiner les workflows » est une mise à jour qui DEMANDE la carte ; sans le champ, on suit la version en service.
  res.json(await agentprofile.refreshKnowledge(a, 'manual', { workflows: 'workflows' in corps ? !!corps.workflows : null }));
}));
app.post('/api/agents/:id/knowledge/:version/activate', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  const r = agentknowledge.activer(a, req.params.version);
  if (r.error) throw new Error(t(r.error));
  agentknowledge.viderCacheAge(a.id);
  res.json(r);
}));
/* EN SKILL : l'aperçu d'abord, puis l'archive — un POST, elle ne part que sur un geste de l'application. */
const optsSkill = ({ name, description, notes, workflows } = {}) => ({ nom: name, description, notes: notes === true, workflows: workflows !== false });
app.post('/api/agents/:id/knowledge/:version/skill/preview', wrap((req, res) => {
  res.json(knowledgeSkill.preparer(agentOu404(req.params.id), req.params.version, optsSkill(req.body || {})));
}));
app.post('/api/agents/:id/knowledge/:version/skill', wrap((req, res) => {
  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss -- un zip en pièce jointe, jamais du HTML ; `nom` est réduit à [a-z0-9-] (`nomSkill`)
  const { nom, buffer } = knowledgeSkill.construire(agentOu404(req.params.id), req.params.version, optsSkill(req.body || {}));
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
  res.send(buffer);
}));
app.post('/api/agents/:id/knowledge/publish', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  res.json(agentknowledge.publierDansNotes(a));
}));
app.post('/api/agents/:id/repos/:repoId/remettre', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  const r = agentprofile.remettreRepo(a.id, req.params.repoId);
  res.json(r);
}));
/* L'ÂGE fait un fetch par dépôt : jamais dans la liste, qui se recharge à chaque passage sur
   l'onglet. Route à part, appelée par la carte APRÈS son rendu, et mise en cache une heure. */
app.get('/api/agents/:id/age', wrap(async (req, res) => {
  const a = agentOu404(req.params.id);
  if (!a.is_domain) return res.json([]);
  if (demoAgents.isDemo()) return res.json(demoAgents.age(a));
  res.json(await agentknowledge.age(a));
}));
/* LES AGENTS EN PRÉPARATION : l'agent de domaine n'existe qu'à la fin de sa cartographie. La liste montre d'ici là
   chaque cartographie en file ou en cours — « en cours » se lit sur la file de jobs, pas sur le statut de la session,
   qui reste « nouvelle » tant qu'elle attend. */
app.get('/api/agents/domain/en-cours', wrap((req, res) => {
  const lignes = db.prepare(`SELECT t.id, t.agent_question, t.agent_domain_name, t.created_at FROM task t
    JOIN agent a ON a.id = t.agent_id WHERE a.output_kind = 'agent' AND t.status IN ('new', 'running') ORDER BY t.id DESC`).all();
  res.json(lignes.map((l) => ({ l, job: jobs.jobEnCoursPour(l.id) })).filter((x) => x.job).map(({ l, job }) => ({
    task_id: l.id, name: l.agent_domain_name || null, subject: l.agent_question || '', created_at: l.created_at, queued: !!job.enFile,
  })));
}));
/* Créer un agent de domaine : on donne un SUJET, le cartographe fait le reste. La route ne
   crée aucun agent — elle lance une exploration dont la SORTIE en créera un. */
app.post('/api/agents/domain', wrap((req, res) => {
  const carto = agentprofile.parCle('cartographer');
  if (!carto) throw new Error(t('agents.err.no-cartographer'));
  const subject = String((req.body || {}).subject || '').trim();
  if (!subject) throw new Error(t('agents.err.subject-required'));
  /* Un sous-ensemble de dépôts restreint le RUN, jamais le profil : le cartographe est
     `all_repos` et le reste — on ne modifie pas un profil livré pour un lancement. C'est
     `ciblesDe` qui applique la restriction, une fois, pour tous les appelants : la
     cartographie comme les mises à jour de connaissance qui la relanceront. */
  /* `repos: [{ repo_id, branch }]` porte aussi la branche ; `repo_ids` reste accepté. */
  const corps = req.body || {};
  const choisis = Array.isArray(corps.repos) ? corps.repos : [];
  const repoIds = choisis.length ? choisis.map((r) => r.repo_id) : corps.repo_ids;
  // Plus tard : l'agent est créé tel quel, sans session ni appel IA.
  if (corps.later) {
    const repos = choisis.length ? choisis : (repoIds || []).map((id) => ({ repo_id: id }));
    return res.status(201).json(agentknowledge.creerSansCarte({ name: corps.name || '', subject, repos, workflows: !!corps.workflows }));
  }
  const branches = Object.fromEntries(choisis.filter((r) => r.branch).map((r) => [Number(r.repo_id), String(r.branch)]));
  res.json(agentprofile.lancer(carto, {
    mode: 'ask', question: subject, repoIds, branches, triggeredBy: 'manual', workflows: !!corps.workflows,
    // Le libellé saisi : il nommera l'agent créé (sinon, le nom que propose le cartographe).
    nomDomaine: String(corps.name || '').trim() || null,
  }));
}));
/* Déclencher un tick d'horaire à la main. Attendre la minute dans un test serait un pari sur
   l'horloge d'une machine chargée ; et sur une installation réelle, c'est le bouton qui répond
   à « est-ce que mon horaire part vraiment ? » sans attendre demain matin. */
app.post('/api/agents/tick', wrap((req, res) => {
  const journal = [];
  const lances = agentschedule.tick(new Date(), (m) => journal.push(m));
  res.json({ started: lances.length, log: journal });
}));
app.get('/api/agents/:id/preview', wrap((req, res) => {
  const a = agentOu404(req.params.id);
  res.json({ argv: agentprofile.previewFor(a, agentsession.backendName()) });
}));
// L'aperçu d'un formulaire NON ENREGISTRÉ : l'éditeur montre ce que produirait la sauvegarde.
app.post('/api/agents/preview', wrap((req, res) => {
  const corps = req.body || {};
  res.json({
    argv: agentprofile.previewFor({
      kind: corps.kind, model: corps.model, permission_mode: corps.permission_mode,
      system_prompt: corps.system_prompt,
      allowed_tools_json: JSON.stringify(corps.allowed_tools_json || []),
      disallowed_tools_json: JSON.stringify(corps.disallowed_tools_json || []),
      max_turns: corps.max_turns,
      subagents_json: JSON.stringify(corps.subagents_json || {}),
    }, agentsession.backendName()),
    errors: agentprofile.valider(corps, corps.id || null),
  });
}));
/* `pour` : une session existante (`task-12`, `local-3`, `ask`) ; sinon `repos` et `cli`, ce que la modale a choisi.
   `tapable` : `/nom` désigne bien ce skill-là, et pas un homonyme.
   `mention` : ce qu'on écrit pour désigner un sous-agent à CET outil, null s'il ne le connaît pas. */
app.get('/api/skills', wrap((req, res) => {
  const m = String(req.query.pour || '').match(/^(task|local|ask)(?:-(\d+))?$/);
  const cliId = Number(req.query.cli) || null;
  const ctx = m ? contexteSkills(m[1], Number(m[2]) || null)
    : (() => {
      const ids = String(req.query.repos || '').split(',').map(Number).filter((n) => n > 0);
      return { repos: reposPourScan(req.query.repos), cfg: getConfig(), horsDepot: !ids.length, ...skillsNatifs(cliId, ids.map((id) => ({ repo_id: id })), false) };
    })();
  // En démo, aucun dépôt n'est cloné : le scan ne trouverait rien, et l'écran serait vide.
  const demo = demoAgents.isDemo();
  const r = demo ? demoAgents.scan() : skillscan.scan(ctx);
  const tapables = skillscan.proposables(r.items, ctx);
  res.json({ ...r, items: r.items.map((x) => ({ ...x, tapable: tapables.has(x), mention: skillscan.mentionSousAgent(x, demo ? 'claude' : ctx.backend) })) });
}));
app.post('/api/skills/rescan', wrap((req, res) => {
  skillscan.invalidate();
  res.json({ ok: true });
}));
/* « TESTER LE SANDBOX » (plan_secure.md, lot A) — Réglages → Session IA. Un appel RÉEL, payant,
   déclenché seulement par ce clic. Le résultat écrit directement les TROIS colonnes
   `agent_sandbox_*` — hors de `ALLOWED`/`updateConfig` : un `PUT /api/config` ne peut PAS se
   faire passer pour « vérifié », seul ce banc d'essai le peut. */
/* « RÉESSAYER » — la bannière « aucun agent trouvé » et l'enregistrement des réglages : on refait la
   détection du binaire sans redémarrer (le cache d'avant valait pour toute la vie du processus). */
app.post('/api/agent/redetect', wrap((req, res) => {
  const copilot = require('../../agent/copilot');
  const ok = copilot.redetecter();
  res.json({ ok, bin: copilot.binActuel(), dryRun: copilot.isDryRun(), dryRunForced: copilot.dryRunForce() });
}));
/* « TESTER » L'AGENT (Réglages → Session IA, et l'étape « agent » de l'assistant) : UN appel réel,
   court, en lecture seule — la réponse attendue est un mot. C'est la preuve que le chemin, les
   arguments et l'authentification du CLI tiennent ensemble, avant la première review. En
   dry-run, la réponse est simulée et dite telle. */
async function testerAgent() {
  const copilot = require('../../agent/copilot');
  const { TMP_DIR, ensureDir } = require('../../core/paths');
  const fs = require('fs');
  const path = require('path');
  const cwd = fs.mkdtempSync(path.join(ensureDir(TMP_DIR), 'agent-test-'));
  const logs = [];
  const debut = Date.now();
  try {
    const output = await copilot.runPrompt(i18n.t('agents.sonde.ok'), cwd,
      { kind: 'ask', saveur: 'ask' }, (m) => logs.push(String(m)));
    return {
      ok: /\bOK\b/i.test(String(output || '')) || copilot.isDryRun(),
      dryRun: copilot.isDryRun(), dryRunForced: copilot.dryRunForce(),
      bin: copilot.binActuel(), args: copilot.argsActuels(),
      backend: require('../../agent/policy').backendDe(copilot.binActuel()),
      ms: Date.now() - debut, output: String(output || '').slice(0, 400), logs: logs.slice(-20),
    };
  } catch (e) {
    return { ok: false, dryRun: copilot.isDryRun(), dryRunForced: copilot.dryRunForce(), bin: copilot.binActuel(), args: copilot.argsActuels(), ms: Date.now() - debut, error: e.message, logs: logs.slice(-20) };
  } finally {
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}
// Le même essai, posé sur un autre binaire : `POST /api/agent-clis/:id/test` (routes/agent-clis.js).
module.exports.testerAgent = testerAgent;
app.post('/api/agent/test', wrap(async (req, res) => { res.json(await testerAgent()); }));
/* Le dernier rapport de preuve Copilot (revue n°2, P0.2) : chaque sonde, son état et ce qui l'établit — consultable et
   exportable par l'administrateur (`?telecharger=1` : en pièce jointe). */
app.get('/api/agent/preuve', (req, res) => {
  const r = require('../../agent/preuve-copilot').dernierRapport();
  if (!r) return res.status(404).json({ error: 'aucune preuve' });
  if (req.query.telecharger) res.setHeader('Content-Disposition', `attachment; filename="preuve-copilot-${String(r.le).slice(0, 10)}.json"`);
  return res.json(r);
});

app.post('/api/agent/sandbox-test', wrap(async (req, res) => {
  const sandboxtest = require('../../agent/sandboxtest');
  const db = require('../../db');
  const logs = [];
  const r = await sandboxtest.testerSandbox((m) => logs.push(m));
  if (r.backend === 'copilot') {
    /* Copilot (P2) : la preuve est rattachée à l'empreinte du binaire ; le sandbox `--settings` de claude, lui,
       n'est ni prouvé ni démenti par cet essai. */
    if (r.ok) require('../../agent/conformite').enregistrerPreuve(r.empreinte, r.restrictions || null, r.version || null);
    db.prepare('UPDATE local_config SET agent_sandbox_tested_at = ?, agent_sandbox_detail = ? WHERE id = 1')
      .run(new Date().toISOString(), String(r.detail || '').slice(0, 500));
    return res.json({ ...r, logs });
  }
  db.prepare(`UPDATE local_config SET agent_sandbox_verified = ?, agent_sandbox_tested_at = ?, agent_sandbox_detail = ? WHERE id = 1`)
    .run(r.ok ? 1 : 0, new Date().toISOString(), String(r.detail || '').slice(0, 500));
  res.json({ ...r, logs });
}));
