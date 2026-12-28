'use strict';
/* LE CLI D'UN NŒUD : le binaire d'agent qu'un nœud d'IA lance. Trois étages, le premier renseigné gagne :
   le champ `cli` du nœud, celui du déclencheur (le défaut du pipeline), puis le binaire par défaut du poste.
   — Le document porte le NOM du profil (Réglages → Session IA → autres binaires) : un profil est de poste, jamais
     partagé, et son id ne veut rien dire chez un collègue.
   — Un nom que ce poste ne connaît pas n'arrête rien : le nœud part sur le binaire par défaut, et le journal le dit.
   — Un nœud qui CONTINUE une session (Codage « suite », Tests et Diagnostic après un Codage) n'a pas de champ : la
     conversation d'un binaire ne se reprend pas avec un autre, il garde celui de la session. */
const agentcli = require('../../data/agentcli');
const { t } = require('../../core/i18n');

const nomDe = (v) => String(v == null ? '' : v).trim();
const profilParNom = (nom) => agentcli.lister().find((c) => c.name === nom) || null;

/* Le défaut du pipeline : le champ `cli` de son déclencheur. */
function duPipeline(definition) {
  // Par le préfixe du type, sans lire le catalogue (qui importe les nœuds, qui importent ce module).
  const depart = ((definition && definition.noeuds) || []).find((n) => String(n && n.type).startsWith('declencheur.'));
  return nomDe(depart && depart.params && depart.params.cli);
}

/** Le profil à lancer pour ce nœud : `{ cli_id, cli_name }`, ou null (le binaire par défaut du poste). */
function cliDe(ctx, params) {
  const nom = nomDe(params && params.cli) || duPipeline(ctx.definition);
  if (!nom) return null;
  const profil = profilParNom(nom);
  if (!profil) { ctx.journal(t('pl.log.cli-absent', { nom })); return null; }
  ctx.journal(t('pl.log.cli', { nom: profil.name }));
  return { cli_id: profil.id, cli_name: profil.name };
}

module.exports = { cliDe, duPipeline, profilParNom };
