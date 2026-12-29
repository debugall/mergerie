'use strict';
/* LA SORTIE DE GITHUB COPILOT CLI EN ÉVÉNEMENTS (`--output-format json` : un objet JSON par ligne).
 *
 * En texte, sa sortie standard mêle tout : ses messages intermédiaires (« je vais regarder… »), une ligne par outil
 * (`$ Shell …`, `{} Edit …`), puis son compte rendu. Le « Retour de l'IA » la gardait entière. En événements, chaque
 * chose a son type : le journal en direct continue de tout montrer, le retour ne garde que la RÉPONSE FINALE
 * (`assistant.message` à `phase: "final_answer"`, sinon le dernier message non vide).
 *
 * Un bloc de protocole (`<<<NOM … NOM>>>` : question, rapport…) émis dans un message INTERMÉDIAIRE n'est pas perdu : il
 * est ajouté au retour, comme il l'aurait été en texte. Une sortie où aucune ligne n'est un événement (un CLI qui ignore
 * l'option, une erreur en clair) est rendue brute, comme avant. */
const { t } = require('../core/i18n');

const TEXTE_MAX = 600;
const BLOC = /<<<([A-Z]+)(?: [^\n]*)?\n[\s\S]*?\n\1(?: [^\n]*)?>>>/g;

function indice(a) {
  if (!a || typeof a !== 'object') return '';
  const v = a.command || a.path || a.file_path || a.pattern || a.query || a.url || '';
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? ` ${s.length > 100 ? `${s.slice(0, 100)} …` : s}` : '';
}

function lecteur(onLog = () => {}) {
  const messages = [];   // { texte, final }
  const brut = [];
  let vu = false;
  function ligne(l) {
    const s = String(l || '').trim();
    if (!s) return;
    let ev;
    try { ev = JSON.parse(s); } catch { ev = null; }
    if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') { brut.push(s); onLog(s.slice(0, 300)); return; }
    vu = true;
    const d = ev.data || {};
    if (ev.type === 'assistant.message') {
      const texte = String(d.content || '').trim();
      if (!texte) return;
      messages.push({ texte, final: d.phase === 'final_answer' });
      if (texte.length > TEXTE_MAX) onLog(`${texte.slice(0, TEXTE_MAX)} …`, { kind: 'text', text: texte });
      else onLog(texte);
    } else if (ev.type === 'tool.execution_start') {
      onLog(`» ${d.toolTitle || d.toolName || t('log.copilot.outil')}${indice(d.arguments)}`);
    } else if (ev.type === 'tool.execution_complete' && d.success === false) {
      const m = d.error && (d.error.message || d.error);
      onLog(`✗ ${String(m || t('log.copilot.outil-echec')).split('\n')[0].slice(0, 200)}`);
    }
  }
  // Ce que l'agent rend : sa réponse finale, plus les blocs de protocole émis avant elle.
  function texte(stdoutBrut) {
    if (!vu) return String(stdoutBrut || '').trim();
    if (!messages.length) return brut.join('\n').trim();
    const finals = messages.filter((m) => m.final);
    const fin = (finals.length ? finals[finals.length - 1] : messages[messages.length - 1]).texte;
    const avant = messages.filter((m) => m.texte !== fin).flatMap((m) => m.texte.match(BLOC) || []).filter((b) => !fin.includes(b));
    return [fin, ...avant].join('\n\n').trim();
  }
  return { ligne, texte };
}

module.exports = { lecteur };
