/* LE FILM « PREMIER PAS » — le guide du premier lancement. Une vraie capture : Playwright pilote un Chromium sur une
 * vraie instance de Mergerie, vierge (`plateau.js`). On y montre QUOI FAIRE : lire l'assistant de démarrage, coller
 * une adresse dans son champ (un dépôt, puis un ticket, puis une merge request), donner ce qui est demandé, et où
 * aller ensuite. Les clics sont de vrais clics. Joués : la forge et Jira, et l'agent (`agent-film.js`). Les adresses
 * sont COLLÉES (insertion d'un bloc), pas tapées : c'est le geste qu'on enseigne. Le carton d'ouverture (prérequis,
 * commande) et celui de fin sont des habillages posés sur la page.
 *
 *   RAPIDE=1 node parcours.mjs   → sans tenir la pose, une capture par étape (travail/premier-pas/etapes/)
 *   node parcours.mjs            → le tournage (après `python3 synthese.py`, qui donne la durée de chaque étape)
 */
import fs from 'node:fs';
import path from 'node:path';
import { ouvrir, api, jobsFinis, P, TRAVAIL, LARGEUR, HAUTEUR } from './lib.mjs';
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
const HABILLAGE = () => {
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
      #__carton li{counter-increment:n;width:430px;padding:26px 24px 30px;border-radius:16px;background:#111a33;border:1px solid #26335a;font:500 24px/1.5 Inter,system-ui,sans-serif;color:#c9d2ea}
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
    const debut = carton('<div><small>Premier lancement</small>Mergerie<ol><li>Un agent en ligne de commande, connecté<br><code>claude</code> ou <code>copilot</code></li><li>Une commande<br><code>npx mergerie</code></li></ol></div>', true);
    c.style.display = 'none';
    window.__leverCarton = () => { debut.style.opacity = '0'; c.style.display = ''; setTimeout(() => debut.remove(), 700); };
    window.__carton = () => {
      const k = carton('<div>Mergerie<br><code class="grand">npx mergerie</code><span>Colle ton premier lien.</span></div>', false);
      c.style.display = 'none';
      requestAnimationFrame(() => { k.style.opacity = '1'; });
    };
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', poser); else poser();
};

async function principal() {
  const { nav, ctx } = await ouvrir(RAPIDE ? {} : { recordVideo: { dir: SORTIE, size: { width: LARGEUR, height: HAUTEUR } } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('ERREUR PAGE :', e.message));
  await page.addInitScript(HABILLAGE);

  let sx = LARGEUR / 2; let sy = 60;
  const repere = []; let t0 = 0; let n = 0;
  const pause = (ms) => page.waitForTimeout(RAPIDE ? Math.min(ms, 120) : ms);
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

  const PP = '#toReviewList .pp';
  const champ = (nom) => `${PP} [data-pp="${nom}"]`;
  const GO = `${PP} [data-pp-go]`;
  const repos = () => page.waitForFunction(() => { const f = document.querySelector('#toReviewList .pp'); return f && !f.classList.contains('pp-occupe'); });
  const carte = (id) => `#taskList .card[data-task="${id}"]`;
  const sessions = async () => (await api('GET', '/api/tasks')).body || [];
  async function sessionNee(kind) {
    for (let k = 0; k < 160; k += 1) { const s = (await sessions()).find((x) => x.kind === kind); if (s) return s; await page.waitForTimeout(200); }
    throw new Error(`pas de session ${kind}`);
  }
  async function versAssistant() {
    await page.keyboard.press('Escape');
    await pause(300);
    await clique('nav button[data-tab="review"]');
    await page.waitForSelector(champ('adresse'), { timeout: 15000 });
    await pause(500);
  }

  /* ================================================================== le film */
  const etape = (n2) => `#toReviewList .step[data-step="${n2}"]`;
  await page.goto(P.base, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(champ('adresse'), { timeout: 20000 });
  await pause(1200);
  t0 = Date.now();

  // 0 — le carton : ce qu'il faut avant, et la commande
  await dit();
  await page.evaluate(() => window.__leverCarton());
  await pause(800);
  await page.mouse.move(sx, sy);

  // 1 — l'assistant ; la ligne de l'agent
  await dit(async () => {
    await pause(4300);
    await versEl('#toReviewList .pp-titre', { dx: 0.2 });
    await pause(1500);
    await versEl(`${etape(0)} .step-n`);
    await pause(4200);
    await versEl('nav button[data-tab="admin"]');
  });
  // 2 — le champ : coller l'adresse d'un dépôt, Commencer
  await dit(async () => {
    await versEl(champ('adresse'), { dx: 0.3 });
    await pause(6200);
    await colle(champ('adresse'), `${P.forge}/${P.projet}`);
    await pause(900);
    await clique(GO);
    await page.waitForSelector(`${PP} [data-besoin="jeton"]`, { timeout: 20000 }); await repos();
  });
  // 3 — ce qui est reconnu ; le jeton, son lien, ses droits
  await dit(async () => {
    await versEl(`${PP} [data-pp-vu]`, { dx: 0.25 });
    await pause(3300);
    await versEl(`${PP} [data-besoin="jeton"] a`);
    await pause(4300);
    await versEl(`${PP} [data-besoin="jeton"] .pp-besoin-t`, { dx: 0.75 });
  });
  // 4 — coller le jeton, la question, lancer
  let exploration;
  await dit(async () => {
    await colle(champ('jeton'), P.jetonForge);
    await versEl(champ('question'), { dx: 0.4 });
    await pause(3000);
    await clique(GO);
    await page.waitForSelector('#tab-task.active', { timeout: 30000 });
  });
  exploration = await sessionNee('explore');
  await page.waitForSelector(carte(exploration.id), { timeout: 20000 });
  // 5 — Dev IA, onglet Exploration ; la carte ; « Voir la réponse »
  await dit(async () => {
    await versEl('nav button[data-tab="task"]');
    await pause(1500);
    await versEl(carte(exploration.id), { dx: 0.3, dy: 0.3 });
    await jobsFinis();
    await page.waitForSelector(`${carte(exploration.id)} [data-tmd]`, { timeout: 30000 });
    await pause(3600);
    await versEl(`${carte(exploration.id)} [data-tmd]`);
  });
  // 6 — la réponse, et ce qu'on peut en faire
  await clique(`${carte(exploration.id)} [data-tmd]`);
  await pause(900);
  await photo('06-reponse-ouverte');
  await dit(async () => {
    await page.mouse.move(820, 330, { steps: RAPIDE ? 2 : 24 }); sx = 820; sy = 330;
    await pause(2600);
    await page.mouse.move(1330, 14, { steps: RAPIDE ? 2 : 24 }); sx = 1330; sy = 14;
    await pause(1500);
    await page.mouse.move(1180, 14, { steps: RAPIDE ? 2 : 14 }); sx = 1180;
    await pause(1500);
    await page.mouse.move(1050, 14, { steps: RAPIDE ? 2 : 14 }); sx = 1050;
  });

  // 7 — retour à l'assistant : la forge et le dépôt sont cochés
  await versAssistant();
  await page.waitForSelector(`${etape(1)}.done`, { timeout: 15000 });
  await page.waitForSelector(`${etape(2)}.done`, { timeout: 15000 });
  await dit(async () => {
    await pause(1500);
    await versEl(`${etape(1)} .step-n`);
    await pause(1900);
    await versEl(`${etape(2)} .step-n`);
  });
  // 8 — coller un ticket ; Jira demande l'e-mail et un jeton
  await dit(async () => {
    await colle(champ('adresse'), `${P.forge}/browse/${P.ticket}`);
    await pause(700);
    await clique(GO);
    await page.waitForSelector(`${PP} [data-besoin="jira"]`, { timeout: 20000 }); await repos();
    await pause(900);
    await versEl(`${PP} [data-besoin="jira"] a`);
  });
  // 9 — remplir, « Préparer le plan »
  let codage;
  await dit(async () => {
    await tape(champ('jira_email'), 'lea@boutique.test');
    await colle(champ('jira_token'), 'ATATT3xFfGF0kq8ZrW2mPv7LdYs');
    await clique(GO);
    codage = await sessionNee('code');
    await page.waitForSelector(carte(codage.id), { timeout: 30000 });
  });
  await jobsFinis();
  await page.waitForSelector(`${carte(codage.id)} [data-tgplanok]`, { timeout: 30000 });
  await pause(500);
  // 10 — la session : sa branche, arrêtée à l'étape Plan
  await dit(async () => {
    await versEl(page.locator(`${carte(codage.id)}`).getByText(/feature\/FACT-482/).first(), { dx: 0.4 });
    await pause(3200);
    await versEl(`${carte(codage.id)} [data-frise-bascule^="plan"]`);
  });
  // 11 — lire le plan, puis les deux choix
  await dit(async () => {
    await clique(page.locator(`${carte(codage.id)} [data-tgout]`).last());
    await pause(900);
    // Le plan est sous la consigne : on le remonte à l'image.
    await page.mouse.move(800, 520, { steps: RAPIDE ? 2 : 22 }); sx = 800; sy = 520;
    await page.mouse.wheel(0, 330);
    await pause(700);
    await photo('11-plan-ouvert');
    await pause(4200);
    await page.keyboard.press('Escape');
    await pause(600);
    await versEl(`${carte(codage.id)} .plan-remark`, { dx: 0.3 });
    await pause(1700);
    await versEl(`${carte(codage.id)} [data-tgplanrevise]`);
    await pause(1500);
    await versEl(`${carte(codage.id)} [data-tgplanok]`);
  });

  // 12 — coller une merge request : plus rien n'est demandé
  await versAssistant();
  await dit(async () => {
    await pause(600);
    await colle(champ('adresse'), `${P.forge}/${P.projet}/-/merge_requests/${P.mr}`);
    await pause(2600);
    await clique(GO);
    await pause(1500);
    await photo('12-review-partie');
  });
  // 13 — le rapport s'ouvre seul ; les constats
  await dit(async () => {
    await page.waitForFunction(() => /^#\/reviews\/\d+/.test(location.hash), null, { timeout: 120000 });
    await page.waitForSelector('[data-finding-go]', { timeout: 30000 });
    await pause(1200);
    await versEl(page.locator('[data-f-sev-chip]').nth(0));
    await pause(1300);
    await versEl(page.locator('[data-finding-go]').nth(0));
    await pause(2200);
    await versEl(page.locator('[data-finding-go]').nth(1));
  });
  // 14 — les trois gestes
  await dit(async () => {
    await pause(1500);
    await versEl('#aSplit');
    await pause(2500);
    await versEl('#aFix');
    await pause(2300);
    await versEl('#aMerge');
  });
  // 15 — la suite : chercher les MR, les réglages
  await dit(async () => {
    await pause(900);
    await versEl('#btnDiscover');
    await pause(3000);
    await versEl('nav button[data-tab="admin"]');
  });
  // 16 — le carton de fin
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

principal().catch((e) => { console.error('ÉCHEC :', e.message); process.exit(1); });
