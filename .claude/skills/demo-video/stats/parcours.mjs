/* LE FILM « STATS » — l'onglet Statistiques : comment lire chaque graphe et ce qu'il permet de voir (~4 min 30,
 * français ou anglais). Une vraie capture : Playwright pilote un Chromium sur la DÉMO de Mergerie (`relance.sh`,
 * port 4344, données fictives semées à neuf).
 *
 *   RAPIDE=1 node parcours.mjs   → sans tenir la pose, une capture par étape (travail/stats/etapes/)
 *   node parcours.mjs            → le tournage (après `python3 synthese.py`) ; LANGUE=en pour l'anglais
 */
import fs from 'node:fs';
import path from 'node:path';
import { ouvrir, BASE, TRAVAIL, LARGEUR, HAUTEUR, LANGUE } from './lib.mjs';
import { NARRATION } from './narration.mjs';

const RAPIDE = process.env.RAPIDE === '1';
const SORTIE = path.join(TRAVAIL, 'video-brute');
const PHOTOS = path.join(TRAVAIL, 'etapes');
const DUREES = RAPIDE ? NARRATION.map(() => 0.15) : JSON.parse(fs.readFileSync(path.join(TRAVAIL, 'durees.json'), 'utf8'));
if (DUREES.length !== NARRATION.length) throw new Error(`durées (${DUREES.length}) ≠ narration (${NARRATION.length}) : relancer synthese.py`);
fs.rmSync(RAPIDE ? PHOTOS : SORTIE, { recursive: true, force: true });
fs.mkdirSync(PHOTOS, { recursive: true });

const GLISSE = RAPIDE ? 60 : 750;
const PAS = RAPIDE ? 3 : 26;
const APRES_CLIC = RAPIDE ? 150 : 450;
const FRAPPE = RAPIDE ? 0 : 34;
const attenue = (t) => 3 * t * t - 2 * t * t * t;

/* Le curseur (les vrais événements souris), l'onde du clic, et le carton de fin. */
const HABILLAGE = (langue) => {
  const EN = langue === 'en';
  const poser = () => {
    if (document.getElementById('__curseur')) return;
    const style = document.createElement('style');
    style.textContent = `
      #__curseur{position:fixed;left:-50px;top:-50px;z-index:2147483647;pointer-events:none;filter:drop-shadow(0 2px 4px rgba(0,0,0,.5))}
      @keyframes __onde{from{transform:translate(-50%,-50%) scale(.25);opacity:.85}to{transform:translate(-50%,-50%) scale(1);opacity:0}}
      .__onde{position:fixed;width:86px;height:86px;border:4px solid #2563eb;border-radius:50%;z-index:2147483646;pointer-events:none;animation:__onde .45s ease-out forwards}
      #__carton{position:fixed;inset:0;z-index:2147483640;pointer-events:none;background:#0b1020;display:grid;place-items:center;opacity:0;transition:opacity .6s ease}
      #__carton div{text-align:center;color:#e8ecf6;font:700 64px/1.15 Inter,system-ui,sans-serif}
      #__carton small{display:block;margin-bottom:10px;font:600 24px/1.3 Inter,system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#79a8ff}
      #__carton ol{margin:46px auto 0;padding:0;list-style:none;counter-reset:n;display:flex;gap:34px;justify-content:center}
      #__carton li{counter-increment:n;width:360px;padding:26px 24px 30px;border-radius:16px;background:#111a33;border:1px solid #26335a;font:500 24px/1.5 Inter,system-ui,sans-serif;color:#c9d2ea}
      #__carton li::before{content:counter(n);display:grid;place-items:center;width:40px;height:40px;margin:0 auto 14px;border-radius:50%;background:#2f6fe0;color:#fff;font:700 20px/1 Inter,system-ui,sans-serif}
      #__carton code{display:inline-block;margin-top:12px;padding:8px 16px;border-radius:10px;background:#0b1020;border:1px solid #2f6fe0;color:#79a8ff;font:600 26px/1 ui-monospace,SFMono-Regular,Menlo,monospace}
      #__carton code.grand{margin-top:34px;padding:16px 30px;border-radius:14px;background:#111a33;font-size:40px}
      #__carton span{display:block;margin-top:30px;font:500 26px/1.4 Inter,system-ui,sans-serif;color:#9aa6c4}`;
    document.documentElement.appendChild(style);
    const c = document.createElement('div');
    c.id = '__curseur';
    c.innerHTML = '<svg width="26" height="32" viewBox="0 0 26 32"><path d="M2 2 L2 26 L8.5 19.5 L13 29.5 L17.5 27.5 L13 17.5 L21 17.5 Z" fill="#fff" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px`; }, true);
    addEventListener('mousedown', (e) => {
      const o = document.createElement('div');
      o.className = '__onde'; o.style.left = `${e.clientX}px`; o.style.top = `${e.clientY}px`;
      document.documentElement.appendChild(o); setTimeout(() => o.remove(), 500);
    }, true);
    const carton = (html, visible) => {
      const k = document.createElement('div');
      k.id = '__carton';
      k.innerHTML = html;
      if (visible) k.style.opacity = '1';
      document.documentElement.appendChild(k);
      return k;
    };
    /* LE CARTON D'OUVERTURE est là dès le premier rendu : ce qu'il faut AVANT d'ouvrir Mergerie. */
    const debut = carton(EN
      ? '<div><small>Statistics</small>Reading the charts<ol><li>Overview: where the team stands</li><li>Flow and quality: what passes, and is it right</li><li>Cost: how much, and where</li></ol></div>'
      : '<div><small>Statistiques</small>Lire les graphes<ol><li>Vue d’ensemble : où en est l’équipe</li><li>Flux et qualité : ce qui passe, et si c’est juste</li><li>Coût : combien, et où</li></ol></div>', true);
    c.style.display = 'none';
    window.__leverCarton = () => { debut.style.opacity = '0'; c.style.display = ''; setTimeout(() => debut.remove(), 700); };
    window.__carton = () => {
      const k = carton('<div>Mergerie<br><code class="grand">npx mergerie demo</code><span>' + (EN ? 'Try it on fictional data.' : 'Pour essayer sur des données fictives.') + '</span></div>', false);
      c.style.display = 'none';
      requestAnimationFrame(() => { k.style.opacity = '1'; });
    };
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', poser); else poser();
};

async function principal() {
  const { nav, ctx } = await ouvrir(RAPIDE ? {} : { recordVideo: { dir: SORTIE, size: { width: LARGEUR, height: HAUTEUR } } });
  const page = await ctx.newPage();
  globalThis.__page = page;
  page.on('pageerror', (e) => console.error('ERREUR PAGE :', e.message));
  await page.addInitScript(HABILLAGE, LANGUE);

  let sx = LARGEUR / 2; let sy = 60;
  const repere = []; let t0 = 0; let n = 0;
  const pause = (ms) => page.waitForTimeout(RAPIDE ? Math.min(ms, 120) : ms);
  const EN = LANGUE === 'en';
  const loc = (sel) => (typeof sel === 'string' ? page.locator(sel).first() : sel);

  async function versEl(cible, { dx = 0.5, dy = 0.5 } = {}) {
    const l = loc(cible);
    await l.waitFor({ state: 'visible', timeout: 20000 });
    await l.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const entete = document.querySelector('body > header');
      const haut = (entete ? entete.getBoundingClientRect().height : 0) + 24;
      const bas = innerHeight - 90;
      if (r.top < haut || r.bottom > bas) el.scrollIntoView({ block: r.height > bas - haut ? 'start' : 'center', behavior: 'instant' });
      const r2 = el.getBoundingClientRect();
      if (r2.top < haut) scrollBy(0, r2.top - haut);
    });
    await pause(250);
    let b = null;
    for (let k = 0; k < 20 && !b; k += 1) { b = await l.boundingBox().catch(() => null); if (!b) await page.waitForTimeout(150); }
    if (!b) throw new Error(`pas de boîte pour ${cible}`);
    const x = b.x + Math.min(b.width - 4, Math.max(4, b.width * dx)); const y = b.y + Math.min(b.height - 4, Math.max(4, b.height * dy));
    for (let i = 1; i <= PAS; i += 1) {
      const k = attenue(i / PAS);
      await page.mouse.move(sx + (x - sx) * k, sy + (y - sy) * k);
      await page.waitForTimeout(GLISSE / PAS);
    }
    sx = x; sy = y;
  }
  async function clique(cible, opts) {
    await versEl(cible, opts);
    await pause(160);
    await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
    await pause(APRES_CLIC);
  }
  /* COLLER : le texte arrive d'un bloc, comme un Cmd-V. */
  async function colle(cible, texte) {
    await clique(cible, { dx: 0.3 });
    await page.keyboard.insertText(texte);
    await pause(500);
  }
  async function tape(cible, texte) {
    await clique(cible, { dx: 0.3 });
    if (RAPIDE) await page.keyboard.insertText(texte); else await page.keyboard.type(texte, { delay: FRAPPE });
    await pause(300);
  }
  async function dit(pendant) {
    if (n >= NARRATION.length) throw new Error('plus d’étapes que de phrases');
    const i = n; n += 1;
    const debut = Date.now();
    repere.push({ i, t: debut - t0 });
    console.log(`${String(i).padStart(2, '0')} · ${NARRATION[i].slice(0, 70)}`);
    if (pendant) await pendant();
    const reste = DUREES[i] * 1000 - (Date.now() - debut);
    if (reste > 0) await page.waitForTimeout(reste);
    if (RAPIDE) await page.screenshot({ path: path.join(PHOTOS, `${String(i).padStart(2, '0')}.png`) });
  }
  const photo = async (nom) => { if (RAPIDE) await page.screenshot({ path: path.join(PHOTOS, `${nom}.png`) }); };

  /* ------------------------------------------------------------ aides du film */
  const auRepos = () => page.waitForLoadState('networkidle').catch(() => {});
  const carteDe = (titre) => page.locator('#dashboard .dash-card', { has: page.locator('h3, h4', { hasText: titre }) }).first();
  /* Amener une carte sous les yeux : centrée (ou son haut, si elle dépasse l'écran), défilement doux ATTENDU. */
  async function montre(cible, bloc = 'center') {
    const l = loc(cible);
    await l.waitFor({ state: 'visible', timeout: 20000 });
    await l.evaluate((el, b) => el.scrollIntoView({ block: b, behavior: 'smooth' }), bloc);
    await page.waitForFunction((el) => { const y = el.getBoundingClientRect().top; const stable = window.__y === y; window.__y = y; return stable; }, await l.elementHandle(), { polling: 200 });
    await pause(350);
  }
  async function sousOnglet(cle, attendu) {
    await page.evaluate(() => { for (const e of [document.scrollingElement, ...document.querySelectorAll('main, #tab-dashboard')]) if (e) e.scrollTo({ top: 0, behavior: 'instant' }); });
    await clique(`[data-stats-sub="${cle}"]`);
    await page.waitForSelector(attendu, { timeout: 20000 });
    await auRepos();
    await pause(600);
  }

  /* ================================================================== le film */
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#toReviewList .card', { timeout: 20000 });
  await auRepos();
  await pause(1200);
  t0 = Date.now();

  // 0 — le carton d'ouverture
  await dit();
  await page.evaluate(() => window.__leverCarton());
  await pause(800);
  await page.mouse.move(sx, sy);

  // 1 — l'onglet, la période, le dépôt, les quatre sous-onglets
  await dit(async () => {
    await clique('nav button[data-tab="dashboard"]');
    await page.waitForSelector('#dashKpi .stat-tile', { timeout: 20000 });
    await auRepos();
    await versEl('[data-stats-jours="30"]');
    await pause(2200);
    await versEl('#statsProjetBox .cb-search', { dx: 0.4 });
    await pause(2200);
    for (const c of ['apercu', 'flux', 'qualite', 'cout']) { await versEl(`[data-stats-sub="${c}"]`); await pause(900); }
  });
  // 2 — les six tuiles
  await dit(async () => {
    await versEl('#dashKpi [data-kpi-seg="to_review"]');
    await pause(1500);
    await versEl('#dashKpi [data-kpi-seg="reviewed"]');
    await pause(1100);
    await versEl('#dashKpi [data-kpi-seg="done"]');
    await pause(1500);
    const autres = page.locator('#dashKpi [data-stats-go]');
    for (let k = 0; k < 3; k += 1) { await versEl(autres.nth(k)); await pause(1700); }
  });
  // 3 — une tuile est une porte : Reviews au bon stade, et retour
  await dit(async () => {
    await clique('#dashKpi [data-kpi-seg="reviewed"]');
    await page.waitForSelector('#reportList .card', { timeout: 20000 });
    await auRepos();
    await pause(3200);
    await clique('nav button[data-tab="dashboard"]');
    await page.waitForSelector('#dashKpi .stat-tile', { timeout: 20000 });
    await auRepos();
  });
  // 4 — l'équipe, sur sept jours
  await dit(async () => {
    await montre('#dashEquipe', 'start');
    await versEl('#dashEquipe li >> nth=0', { dx: 0.2 });
    await pause(4200);
    await versEl('#dashEquipe li ul li >> nth=0', { dx: 0.3 });
    await pause(3600);
    await versEl('#dashEquipe button');
  });
  // 5 — l'activité des projets
  await dit(async () => {
    await montre('#dashActivity');
    await versEl('#dashActivity', { dx: 0.35, dy: 0.42 });
    await pause(5200);
    await versEl('#dashActivity', { dx: 0.75, dy: 0.42 });
    await pause(4200);
    await versEl('#dashActivity', { dx: 0.45, dy: 0.52 });
    await pause(4200);
    await versEl('#dashActivity', { dx: 0.12, dy: 0.84 });
  });
  // 6 — Flux : reviews par semaine
  await dit(async () => {
    await sousOnglet('flux', '#dashboard .dash-card');
    const c = carteDe(EN ? 'Reviews per week' : 'Reviews par semaine');
    await versEl(c, { dx: 0.2, dy: 0.3 });
    await pause(3000);
    await versEl(c, { dx: 0.5, dy: 0.4 });
    await pause(3000);
    await versEl(c, { dx: 0.93, dy: 0.25 });
  });
  // 7 — Flux : délai de cycle
  await dit(async () => {
    const c = carteDe(EN ? 'Cycle time' : 'Délai de cycle');
    const t = c.locator('.stat-tile, .stat');
    for (let k = 0; k < 3; k += 1) { await versEl(t.nth(k)); await pause(k === 0 ? 3400 : 2600); }
    await versEl(c.locator('table tbody tr').first(), { dx: 0.4 });
    await pause(3000);
    await versEl(c.locator('table tbody tr').nth(1), { dx: 0.75 });
  });
  // 8 — Flux : les sessions de dev
  await dit(async () => {
    const c = carteDe(EN ? 'Dev sessions' : 'Sessions de dev');
    await montre(c);
    await versEl(c, { dx: 0.3, dy: 0.5 });
    await pause(2600);
    await versEl(c, { dx: 0.7, dy: 0.5 });
  });
  // 9 — Qualité : les quatre chiffres, le tableau par projet
  await dit(async () => {
    await sousOnglet('qualite', '#dashQualiteBref .stat-tile');
    const t = page.locator('#dashQualiteBref .stat-tile');
    for (let k = 0; k < 4; k += 1) { await versEl(t.nth(k)); await pause(1100); }
    await versEl('#dashProjets tbody tr >> nth=1', { dx: 0.52 });
    await pause(2600);
    await versEl('#dashProjets .res-rate >> nth=0');
    await pause(2600);
    await versEl('#dashProjets .proj-trend >> nth=0');
  });
  // 10 — distribution et tendance
  await dit(async () => {
    await montre('#dashNotes');
    await versEl('#dashNotes', { dx: 0.5, dy: 0.72 });
    await pause(4600);
    const c = carteDe(EN ? 'Average score per week' : 'Note moyenne par semaine');
    await versEl(c, { dx: 0.2, dy: 0.6 });
    await pause(2600);
    await versEl(c, { dx: 0.8, dy: 0.62 });
  });
  // 11 — contrôle des constats : la barre
  await dit(async () => {
    await montre('#dashControle', 'start');
    await versEl('#dashControle .check-part.is-rejected');
    await pause(4600);
    await versEl('#dashControle .check-part.is-uncertain');
    await pause(3600);
    await versEl('#dashControle .check-barre', { dx: 0.6 });
    await pause(2600);
    await clique('#dashControle details > summary');
    await pause(3400);
    await clique('#dashControle details > summary');
  });
  // 12 — où la review se trompe
  await dit(async () => {
    const t = page.locator('#dashControle table');
    await montre(t.first());
    for (let k = 0; k < 3; k += 1) { await versEl(t.nth(k).locator('tbody tr').first(), { dx: 0.6 }); await pause(3900); }
  });
  // 13 — retouches
  await dit(async () => {
    await montre('#dashFix', 'start');
    await versEl(page.locator('#dashFix > p:visible, #dashFix > div > p:visible').nth(1), { dx: 0.3 });
    await pause(6200);
    const t = page.locator('#dashFix table').first();
    await versEl(t.locator('tbody tr').nth(0), { dx: 0.6 });
    await pause(3600);
    await versEl(t.locator('tbody tr').nth(1), { dx: 0.6 });
    await pause(3600);
    await versEl('#dashFix [data-stat-mr] >> nth=0');
  });
  // 14 — où agir : taux de vert, constats qui reviennent
  await dit(async () => {
    await montre('#dashVerifs');
    await versEl('#dashVerifs table tbody tr >> nth=0', { dx: 0.5 });
    await pause(4200);
    await versEl('#dashboard .dash-card:not(#dashDementis) [data-rec-rule][data-rec-files]');
  });
  // 15 — du constat à la règle
  await dit(async () => {
    await clique('#dashboard .dash-card:not(#dashDementis) [data-rec-rule][data-rec-files]');
    await page.waitForFunction(() => { const f = document.querySelector('#ruleForm'); return f && f.offsetParent && f.content && f.content.value; });
    await pause(1500);
    await versEl('#ruleForm [name="content"]', { dx: 0.3 });
    await pause(2600);
    await versEl('#ruleForm [name="path_match"]', { dx: 0.3 });
    await pause(3000);
    await clique('nav button[data-tab="dashboard"]');
    await page.waitForSelector('#dashQualiteBref .stat-tile', { timeout: 20000 });
    await auRepos();
  });
  // 16 — filtrer sur un dépôt
  await dit(async () => {
    await page.evaluate(() => { for (const e of [document.scrollingElement, ...document.querySelectorAll('main, #tab-dashboard')]) if (e) e.scrollTo({ top: 0, behavior: 'smooth' }); });
    await pause(900);
    const avant = await page.locator('#dashQualiteBref').innerText();
    await tape('#statsProjetBox .cb-search', 'tarif');
    await clique('#statsProjetBox .combo-opt >> nth=0');
    await page.waitForFunction((a) => { const b = document.querySelector('#dashQualiteBref'); return b && b.innerText !== a; }, avant, { timeout: 20000 });
    await auRepos();
    const t = page.locator('#dashQualiteBref .stat-tile');
    for (let k = 0; k < 4; k += 1) { await versEl(t.nth(k)); await pause(900); }
  });
  // 17 — Coût : le camembert, le coût par MR
  await dit(async () => {
    await clique('#statsProjetBox .cb-search', { dx: 0.3 });
    await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace');
    await clique('#statsProjetBox .combo-opt >> nth=0');
    await auRepos();
    await sousOnglet('cout', '#dashboard .dash-card');
    const c = carteDe(EN ? 'Token cost' : 'Coût en tokens');
    await versEl(c.locator('svg, canvas, .donut, .pie').first());
    await pause(3600);
    await versEl(c.locator('.stat-tile, .stat').first());
  });
  // 18 — les plus coûteuses
  await dit(async () => {
    const s = carteDe(EN ? 'most expensive sessions' : 'sessions les plus coûteuses');
    await montre(s);
    await versEl(s.locator('table tbody tr').first(), { dx: 0.3 });
    await pause(3600);
    const r = carteDe(EN ? 'most expensive reviews' : 'reviews les plus coûteuses');
    await versEl(r.locator('table tbody tr').first(), { dx: 0.4 });
  });
  // 19 — envoyé contre reçu
  await dit(async () => {
    const c = carteDe(EN ? 'What goes in' : 'Ce qu’on envoie');
    await montre(c);
    await versEl(c.locator('table tbody tr').nth(2), { dx: 0.25 });
    await pause(4600);
    await versEl(c.locator('table tbody tr').first(), { dx: 0.6 });
  });
  // 20 — le carton de fin
  await page.evaluate(() => window.__carton());
  await pause(500);
  await dit(async () => { await pause(2600); });

  await fin();

  async function fin() {
    await pause(1200);
    const total = Date.now() - t0;
    await ctx.close(); await nav.close();
    if (!RAPIDE) {
      const fichier = fs.readdirSync(SORTIE).find((f) => f.endsWith('.webm'));
      fs.writeFileSync(path.join(TRAVAIL, 'reperes.json'), JSON.stringify({ reperes: repere, fin: total, video: path.join(SORTIE, fichier) }, null, 1));
      console.log(`vidéo brute : ${fichier}`);
    }
    console.log(`durée pilotée : ${(total / 1000).toFixed(1)} s · ${repere.length} repères sur ${NARRATION.length}`);
  }
}

/* À l'échec, l'écran tel qu'il était : c'est lui qui dit pourquoi le sélecteur n'a rien trouvé. */
principal().catch(async (e) => {
  console.error('ÉCHEC :', e.message);
  try { await globalThis.__page.screenshot({ path: path.join(TRAVAIL, 'echec.png') }); } catch { /* page fermée */ }
  process.exit(1);
});
