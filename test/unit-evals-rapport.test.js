'use strict';
/* LE RAPPORT HTML DES ÉVALUATIONS (`evals/rapport.js`), sans rien lancer :
 *   - une ligne par étiquette et agent · modèle, la grille des cas, les runs non mesurables avec leur raison ;
 *   - la comparaison en tête quand elle est demandée ;
 *   - tout texte venu de l'historique est échappé (la raison d'un run non mesurable vient de la sortie d'un processus) ;
 *   - une page autonome : ni script, ni ressource extérieure. */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const rapport = require(path.join(ROOT, 'evals', 'rapport'));

const ligne = (etiquette, juste, o = {}) => ({
  evaluation: 'revue', agent: 'claude', modele: 'défaut', etiquette, commit: 'abc1234', date: '2027-01-01T10:00:00Z', cas: ['a', 'b'],
  score: { n: juste, sur: 2 }, rappel: { n: 1, sur: 1 }, propres: { n: juste - 1, sur: 1 }, bruit: 0, interdits: 0, instables: [],
  non_mesures: { n: 0, sur: 2 }, par_cas: { a: [1], b: [juste - 1] }, cout: { appels: 3, tokens_estimes: 1000, cout_usd: null, annonces: 0, duree_ms: 61000 }, code: 0, ...o,
});

describe('Rapport HTML des évaluations', () => {
  test('synthèse, grille des cas et runs non mesurables, raison échappée, page autonome', () => {
    const html = rapport.page([
      ligne('avant', 1), ligne('avant', 1), ligne('apres', 2), ligne('apres', 2),
      { evaluation: 'revue', etiquette: 'apres', commit: 'abc1234', date: '2027-01-01T11:00:00Z', score: null, code: 2, non_mesurable: 'route <script>alert(1)</script> absente' },
    ]);
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /<h2 id="revue">revue<\/h2>/);
    assert.match(html, /<b>avant<\/b><\/td><td>claude · défaut<\/td><td>2<\/td>/);
    assert.match(html, /<b>apres<\/b><\/td><td>claude · défaut<\/td><td>2 <span class="note">\+1 non mesuré<\/span>/, 'le run non mesurable rejoint son étiquette, sans compter');
    assert.match(html, /Cas par cas/);
    assert.match(html, /1 min 1 s/);
    assert.ok(html.includes('route &lt;script&gt;alert(1)&lt;/script&gt; absente'));
    assert.ok(!/<script/i.test(html), 'aucun script');
    assert.ok(!/(src|href)="https?:/i.test(html), 'aucune ressource extérieure');
  });

  test('la comparaison en tête, avec son verdict et les cas qui bougent', () => {
    const html = rapport.page([ligne('avant', 1), ligne('avant', 1), ligne('apres', 2), ligne('apres', 2)], { a: 'avant', b: 'apres' });
    assert.match(html, /Comparaison avant → apres/);
    assert.match(html, /<span class="verdict ok"[^>]*>mieux<\/span>/);
    assert.match(html, /↑ b 0 % → 100 %/);
  });

  /* LA SYNTHÈSE : une ligne par appel au LLM (toutes les évaluations du registre, même sans run), une colonne par modèle
     testé, le score de référence de seuils.json (ou la dernière mesure sans seuil) ; sous chaque ligne, les cas de la liste
     actuelle avec leur description et le dernier résultat de chaque modèle ; le faux agent n'est pas une colonne. */
  test('la synthèse : chaque appel, chaque modèle, la référence ; les cas décrits avec leur dernier résultat', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rapport-synthese-'));
    try {
      const seuils = path.join(d, 'seuils.json');
      fs.writeFileSync(seuils, JSON.stringify({ entrees: [
        { agent: 'claude', modele: 'défaut', score: '2/2', seuil: 0.5, runs: [{ date: '2027-01-01', commit: 'abc1234', score: '2/2' }] },
        { agent: 'copilot', modele: 'défaut', score: '0/2', seuil: 0.5, runs: [] },
        { agent: 'faux', modele: 'muet', score: '0/2', seuil: null }] }));
      const cas = { a: 'Le cas A vérifie ceci', b: 'Le cas B', nouveau: 'Un cas ajouté' };
      const registre = {
        revue: () => ({ EVALUATION: { titre: 'Évaluation de la review', question: 'Trouve-t-elle le défaut ?', seuils,
          cas: { nomsDesCas: () => Object.keys(cas), lireCas: (k) => ({ description: cas[k] }) } } }),
        vide: () => ({ EVALUATION: { titre: 'Évaluation du vide', seuils: path.join(d, 'absent.json'), cas: { nomsDesCas: () => ['x'], lireCas: () => ({}) } } }),
      };
      const vieux = ligne('v1', 1, { date: '2026-12-01T00:00:00Z', par_cas: { a: [0], b: [0], retire: [1] } });
      const html = rapport.page([vieux, ligne('v2', 2), ligne('v2', 2)], { registre });
      const tete = html.slice(html.indexOf('<table class="principal">'), html.indexOf('</tr></thead>', html.indexOf('<table class="principal">')));
      assert.match(tete, /<th>Claude Code<\/th><th>GitHub Copilot<\/th>$/, 'une colonne par modèle, le faux agent n’en est pas une');
      assert.match(html, /<b>Review<\/b>.*Trouve-t-elle le défaut \?/, 'l’appel et sa question en clair');
      assert.match(html, /<b>2\/2<\/b> ✓<div class="note">seuil 50 %/, 'Claude tient son seuil');
      assert.match(html, /background:var\(--ko\)[^>]*><b>0\/2<\/b> ✗/, 'Copilot sous son seuil, en rouge');
      const detail = html.slice(html.indexOf('Voir les 3 cas'), html.indexOf('<b>Vide</b>'));
      assert.match(detail, /<td class="mono">a<\/td><td class="libre">Le cas A vérifie ceci<\/td><td class="cas-res"[^>]*>✓<\/td>/, 'le dernier résultat : v2, pas v1');
      assert.match(detail, /<td class="mono">nouveau<\/td><td class="libre">Un cas ajouté<\/td><td class="rien">—/);
      assert.ok(!detail.includes('retire'), 'un cas retiré n’apparaît plus');
      assert.match(detail, /Témoins \(faux agent.*muet 0\/2/);
      assert.match(html.slice(html.indexOf('<b>Vide</b>')), /Aucun résultat par cas/);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });

  test('écrit le fichier demandé, depuis un historique vide aussi', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rapport-'));
    try {
      const f = path.join(d, 'r.html');
      assert.equal(rapport.principal(['--historique', path.join(d, 'vide'), '--sortie', f], { dire: () => {} }), 0);
      const html = fs.readFileSync(f, 'utf8');
      assert.match(html, /\(0 run\(s\)\)/);
      assert.match(html, /Synthèse : chaque appel au LLM/, 'la synthèse vient des seuils.json, même sans historique');
      assert.ok(!html.includes('Détails techniques'));
      assert.throws(() => rapport.lireArgs(['--inconnue']), /option inconnue/);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
});
