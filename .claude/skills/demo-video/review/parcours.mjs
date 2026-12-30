/* LE FILM « REVIEW » — lancer une review et lire son rapport (français, ~3 min). Une vraie capture : Playwright pilote
 * un Chromium sur la DÉMO de Mergerie (`relance.sh`, port 4343, données fictives semées à neuf). Les clics sont de
 * vrais clics ; l'agent est celui du mode démo (réponse simulée).
 *
 *   RAPIDE=1 node parcours.mjs   → sans tenir la pose, une capture par étape (travail/review/etapes/) — puis ./relance.sh
 *   node parcours.mjs            → le tournage (après `python3 synthese.py`, qui donne la durée de chaque étape)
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
      ? '<div><small>Reviews</small>Launch a review,<br>read its report<ol><li>The card and its badges</li><li>The verdict: ready, blocked, to decide</li><li>The findings and the report</li></ol></div>'
      : '<div><small>Reviews</small>Lancer une review,<br>lire son rapport<ol><li>La carte et ses badges</li><li>Le verdict : prête, bloquée, à décider</li><li>Les constats et le rapport</li></ol></div>', true);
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
  const carteAR = (iid) => page.locator('#toReviewList .card', { hasText: `!${iid} ` }).first();
  const carteR = (iid) => page.locator('#reportList .card', { hasText: `!${iid} ` }).first();
  const auRepos = () => page.waitForLoadState('networkidle').catch(() => {});
  async function jobsFinis(ms = 90000) {
    const fin2 = Date.now() + ms; await page.waitForTimeout(500);
    for (;;) {
      const b = await page.evaluate(() => fetch('/api/jobs/current').then((r) => r.json()).catch(() => null));
      if (b && !b.running && !b.queued && b.status !== 'running') return;
      if (Date.now() > fin2) throw new Error('job sans fin');
      await page.waitForTimeout(300);
    }
  }
  async function ouvreRapport(iid, verdict) {
    await clique(carteR(iid).locator('.title'));
    await page.waitForFunction(([i, v]) => { const t = document.querySelector('#reportDetail .title'); const d = document.querySelector('#reportDecision');
      return t && t.textContent.includes(`!${i}`) && d && (!v || d.dataset.verdict === v); }, [iid, verdict], { timeout: 20000 });
    await auRepos();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await pause(500);
  }
  /* Revenir au bloc Décision : on le CENTRE (les filtres de la liste sont collants, un bouton remonté tout en haut
     passe dessous et le clic part sur eux), et on attend que le défilement doux soit fini avant de viser. */
  const haut = async () => {
    await page.evaluate(() => document.querySelector('#reportDecision').scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await page.waitForFunction(() => {
      const y = document.querySelector('#reportDecision').getBoundingClientRect().top;
      const stable = window.__yDecision === y; window.__yDecision = y; return stable;
    }, null, { polling: 200 });
    await pause(400);
  };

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

  // 1 — la file « À reviewer » : ce que dit une carte
  await dit(async () => {
    await versEl('[data-seg="to_review"]');
    await pause(2600);
    await versEl(carteAR(217).locator('.title'), { dx: 0.3 });
    await pause(3200);
    await versEl(carteAR(217).locator('.tag.verify'));
    await pause(2200);
    await versEl(carteAR(217).locator('[data-ci-forge]'));
  });
  // 2 — juger avant de dépenser un appel : « Voir le diff »
  await dit(async () => {
    await clique(carteAR(217).locator('[data-diff]'));
    await page.waitForSelector('#splitView:not([hidden])', { timeout: 20000 });
    await auRepos();
    await pause(2600);
    await versEl('#fileContent', { dx: 0.4, dy: 0.25 });
    await pause(2600);
    await clique('#splitClose');
    await page.waitForSelector('#splitView', { state: 'hidden' });
  });
  // 3 — lancer la review
  await dit(async () => {
    await versEl(carteAR(217).locator('[data-review]'));
    await pause(1500);
    await clique(carteAR(217).locator('[data-review]'));
    await jobsFinis();
    await auRepos();
  });
  // 4 — l'onglet Reviewées : la note et le verdict
  await dit(async () => {
    await clique('[data-seg="reviewed"]');
    await page.waitForSelector('#reportList .card [data-decision]', { timeout: 20000 });
    await auRepos();
    await versEl(carteR(240).locator('.note').first());
    await pause(2600);
    await versEl(carteR(240).locator('[data-decision]'));
    await pause(3000);
    await versEl(carteR(241).locator('[data-decision]'));
  });
  // 5 — les badges de faits : vérification, CI, conflit
  await dit(async () => {
    await versEl(carteR(240).locator('.tag.verify'));
    await pause(2600);
    await versEl(carteR(241).locator('.tag.verify'));
    await pause(2800);
    await versEl(carteR(241).locator('[data-ci-forge]'));
    await pause(2600);
    await versEl(carteR(242).locator('.tag.verify'));
  });
  // 6 — ouvrir un rapport : trois zones, et « Prête »
  await dit(async () => {
    await ouvreRapport(240, 'ready');
    await versEl('#zoneDecisionTitre', { dx: 0.1 });
    await pause(1700);
    await versEl('#zoneConstatsTitre', { dx: 0.1 });
    await pause(1500);
    await versEl('#zoneRapportTitre', { dx: 0.1 });
    await pause(1500);
    await haut();
    await versEl('#reportDecision .rd-verdict');
  });
  // 7 — « Bloquée » malgré une bonne note : la raison mène à sa preuve
  await dit(async () => {
    await ouvreRapport(241, 'blocked');
    await versEl('#reportDetail .card .note');
    await pause(2200);
    await versEl('#reportDecision .rd-verdict');
    await pause(2400);
    await clique('#reportDecision [data-decision-code="verifier-red"]');
    await page.waitForSelector('#verifyModal:not([hidden])', { timeout: 20000 });
    await auRepos();
    await pause(4200);
    await clique('#verifyClose');
    await page.waitForSelector('#verifyModal', { state: 'hidden' });
  });
  // 8 — base rouge, branche verte : ça ne bloque pas
  await dit(async () => {
    await ouvreRapport(242, 'ready');
    await versEl('#reportDetail .meta .tag.verify');
    await pause(3200);
    await versEl('#reportDecision [data-decision-code="base-red-branch-green"]');
  });
  // 9 — « À décider », et le « i » qui explique la règle
  await dit(async () => {
    await ouvreRapport(243, 'undecided');
    await versEl('#reportDecision .rd-verdict');
    await pause(2600);
    await versEl('#reportDecision [data-decision-code="uncertain"]');
    await pause(2600);
    await clique('#reportDecision .rd-aide summary');
    await pause(5200);
    await clique('#reportDecision .rd-aide summary');
  });
  // 10 — les constats : gravité, état, et les gestes d'une ligne
  await dit(async () => {
    await versEl('#zoneConstatsCompte');
    await pause(2400);
    await versEl('#findingsList .finding [data-f-etat="uncertain"]');
    await pause(2600);
    await versEl('#findingsList .finding [data-f-etat="open"]');
    await pause(2200);
    const pourquoi = page.locator('#findingsList .finding').first().locator('[data-f-ask]');
    await versEl(page.locator('#findingsList .finding').first().locator('.f-title'));
    await pause(700);
    await clique(pourquoi);
    await page.waitForFunction(() => (document.querySelector('#askInput') || {}).value);
  });
  // 11 — le rapport : ses onglets, la question, les commentaires
  await dit(async () => {
    await versEl('#askInput', { dx: 0.4 });
    await pause(3400);
    await clique('#reportDetail .tabbar [data-view="comments"]');
    await auRepos();
    await pause(2800);
    await clique('#reportDetail .tabbar [data-view="review"]');
    await versEl('#mdView', { dx: 0.3, dy: 0.2 });
  });
  // 12 — « Ouvrir le code » : le diff, les constats sur leurs lignes
  await dit(async () => {
    await haut();
    await clique('#aSplit');
    await page.waitForSelector('#splitView:not([hidden])', { timeout: 20000 });
    await auRepos();
    await pause(2600);
    await versEl('#fileContent', { dx: 0.45, dy: 0.3 });
    await pause(4200);
    await clique('#splitClose');
    await page.waitForSelector('#splitView', { state: 'hidden' });
  });
  // 13 — agir
  await dit(async () => {
    await haut();
    await versEl('#aMerge');
    await pause(2300);
    await versEl('#aFix');
    await pause(2300);
    await versEl('#aDone');
  });
  // 14 — le carton de fin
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
