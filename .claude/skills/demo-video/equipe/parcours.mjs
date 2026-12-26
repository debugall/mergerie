/* LE FILM « SESSION D'ÉQUIPE » — une vraie capture : Playwright pilote un Chromium sur trois vraies instances de
 * Mergerie (`plateau.js`), une par personne, et passe d'un poste à l'autre. Les clics sont de vrais clics, ce qui
 * s'échange passe par le dépôt de données. Hors champ : la synchronisation est déclenchée par l'API au lieu
 * d'attendre son tour, et l'agent est le programme scénarisé `agent-film.js`.
 *
 *   RAPIDE=1 node parcours.mjs   → sans tenir la pose, une capture par étape (travail/equipe/etapes/)
 *   node parcours.mjs            → le tournage (après `python3 synthese.py`, qui donne la durée de chaque étape)
 */
import fs from 'node:fs';
import path from 'node:path';
import { ouvrir, poste, synchro, jobsFinis, dors, TRAVAIL, LARGEUR, HAUTEUR } from './lib.mjs';
import { NARRATION } from './narration.mjs';
import { createRequire } from 'node:module';
const { T } = createRequire(import.meta.url)('./textes.js');

const RAPIDE = process.env.RAPIDE === '1';
const SORTIE = path.join(TRAVAIL, 'video-brute');
const PHOTOS = path.join(TRAVAIL, 'etapes');
const DUREES = RAPIDE ? NARRATION.map(() => 0.15) : JSON.parse(fs.readFileSync(path.join(TRAVAIL, 'durees.json'), 'utf8'));
if (DUREES.length !== NARRATION.length) throw new Error(`durées (${DUREES.length}) ≠ narration (${NARRATION.length}) : relancer synthese.py`);
fs.rmSync(RAPIDE ? PHOTOS : SORTIE, { recursive: true, force: true });
fs.mkdirSync(PHOTOS, { recursive: true });

const GLISSE = RAPIDE ? 60 : 850;
const PAS = RAPIDE ? 3 : 28;
const APRES_CLIC = RAPIDE ? 150 : 550;
const FRAPPE = RAPIDE ? 0 : 26;
const attenue = (t) => 3 * t * t - 2 * t * t * t;

/* Le curseur (les vrais événements souris), la pastille « Poste de … » et le rideau de changement de poste. */
const HABILLAGE = ({ postes, mots }) => {
  const qui = postes[location.port];
  const poser = () => {
    if (document.getElementById('__curseur')) return;
    const style = document.createElement('style');
    style.textContent = `
      #__curseur{position:fixed;left:-50px;top:-50px;z-index:2147483647;pointer-events:none;filter:drop-shadow(0 2px 4px rgba(0,0,0,.5))}
      @keyframes __onde{from{transform:translate(-50%,-50%) scale(.25);opacity:.85}to{transform:translate(-50%,-50%) scale(1);opacity:0}}
      .__onde{position:fixed;width:86px;height:86px;border:4px solid #2563eb;border-radius:50%;z-index:2147483646;pointer-events:none;animation:__onde .45s ease-out forwards}
      #__poste{position:fixed;left:14px;bottom:118px;z-index:2147483600;pointer-events:none;display:flex;align-items:center;gap:10px;
        padding:9px 14px 9px 10px;border-radius:12px;background:#0b1020;border:1px solid ${qui.couleur};color:#e8ecf6;font:600 14px/1.2 Inter,system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.45)}
      #__poste i{display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:${qui.couleur};color:#0b1020;font:700 15px/1 Inter,system-ui,sans-serif;font-style:normal}
      #__poste small{display:block;font-weight:500;font-size:11px;color:#9aa6c4;margin-bottom:2px}
      #__rideau{position:fixed;inset:0;z-index:2147483640;pointer-events:none;background:#0b1020;display:grid;place-items:center;transition:opacity .45s ease}
      #__rideau div{text-align:center;color:#e8ecf6;font:700 54px/1.15 Inter,system-ui,sans-serif}
      #__rideau div span{display:block;font:500 22px/1.4 Inter,system-ui,sans-serif;color:#9aa6c4;margin-bottom:14px}
      #__rideau div b{color:${qui.couleur}}`;
    document.documentElement.appendChild(style);
    const c = document.createElement('div');
    c.id = '__curseur';
    c.innerHTML = '<svg width="26" height="32" viewBox="0 0 26 32"><path d="M2 2 L2 26 L8.5 19.5 L13 29.5 L17.5 27.5 L13 17.5 L21 17.5 Z" fill="#fff" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    const p = document.createElement('div');
    p.id = '__poste';
    p.innerHTML = `<i>${qui.nom[0]}</i><span><small>${mots.posteDe}</small>${qui.nom}</span>`;
    document.documentElement.appendChild(p);
    const r = document.createElement('div');
    r.id = '__rideau';
    r.innerHTML = `<div><span>${qui.role}</span>${mots.surLePoste} <b>${qui.nom}</b></div>`;
    document.documentElement.appendChild(r);
    window.__leverRideau = () => { r.style.opacity = '0'; setTimeout(() => r.remove(), 500); };
    addEventListener('mousemove', (e) => { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px`; }, true);
    addEventListener('mousedown', (e) => {
      const o = document.createElement('div');
      o.className = '__onde'; o.style.left = `${e.clientX}px`; o.style.top = `${e.clientY}px`;
      document.documentElement.appendChild(o); setTimeout(() => o.remove(), 500);
    }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', poser); else poser();
};

const QUI = {
  lea: { nom: 'Léa', role: T.roles.lea, couleur: '#60a5fa' },
  claire: { nom: 'Claire', role: T.roles.claire, couleur: '#f472b6' },
  ali: { nom: 'Ali', role: T.roles.ali, couleur: '#34d399' },
};

async function principal() {
  const lea = poste('lea'); const claire = poste('claire'); const ali = poste('ali');
  const parPort = Object.fromEntries([lea, claire, ali].map((p) => [String(p.port), QUI[p.cle]]));
  const { nav, ctx } = await ouvrir(RAPIDE ? {} : { recordVideo: { dir: SORTIE, size: { width: LARGEUR, height: HAUTEUR } } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('ERREUR PAGE :', e.message));
  await page.addInitScript(HABILLAGE, { postes: parPort, mots: { posteDe: T.posteDe, surLePoste: T.surLePoste } });

  let sx = LARGEUR / 2; let sy = 40;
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
      const bas = innerHeight - 70;
      if (r.top < haut || r.bottom > bas) el.scrollIntoView({ block: r.height > bas - haut ? 'start' : 'center', behavior: 'instant' });
      const r2 = el.getBoundingClientRect();
      if (r2.top < haut) scrollBy(0, r2.top - haut);
    });
    await pause(300);
    // La carte se redessine seule : l'élément mesuré peut avoir été remplacé entre l'attente et la mesure.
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
    await pause(180);
    await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
    await pause(APRES_CLIC);
  }
  async function tape(cible, texte) {
    await clique(cible);
    if (RAPIDE) await loc(cible).fill(texte); else await page.keyboard.type(texte, { delay: FRAPPE });
    await pause(350);
  }
  /* Dit la phrase de l'étape. `pendant` : ce qui se joue PENDANT qu'elle est dite ; la pose dure au moins la phrase. */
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
  const carte = '#taskList .card[data-task]';
  const dansCarte = (sel) => page.locator(`${carte} ${sel}`).first();
  /* Change de poste : le rideau nomme la personne, l'onglet se prépare derrière, puis le rideau se lève. */
  async function chez(p, { onglet = 'task', attendre = null } = {}) {
    await synchro();
    await page.goto(p.base, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`nav button[data-tab="${onglet}"]`);
    await page.locator(`nav button[data-tab="${onglet}"]`).click();
    if (onglet === 'task') await page.waitForSelector(carte, { timeout: 20000 });
    if (attendre) await page.waitForSelector(attendre, { timeout: 20000 });
    await pause(1300);
    await page.evaluate(() => window.__leverRideau());
    await pause(650);
    await page.mouse.move(sx, sy);
  }
  const rafraichir = async () => { await synchro(); await page.evaluate(() => loadTasks()); await pause(500); };
  const filTexte = () => dansCarte('[data-fil-texte]');

  /* ================================================================== le film */
  await page.goto(lea.base, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('nav button[data-tab="jira"]');
  await page.locator('nav button[data-tab="jira"]').click();
  await page.waitForSelector('[data-jiracode="FACT-482"]', { timeout: 20000 });
  await pause(1200);
  t0 = Date.now();
  await page.evaluate(() => window.__leverRideau());
  await page.mouse.move(sx, sy);

  // 0 — le ticket
  await dit(async () => {
    await pause(11500);
    await versEl(page.locator('#tab-jira').getByText(T.ticket.titre).first());
    await pause(2600);
    await versEl(page.getByText(T.ticket.debut).first());
    await pause(2600);
    await versEl('[data-jiracode="FACT-482"]');
  });

  // 1 — Faire coder l'IA, le nom de la session
  await dit(async () => {
    await clique('[data-jiracode="FACT-482"]');
    await page.waitForFunction(() => { const p = document.querySelector('#taskPrompt'); return p && p.offsetParent && p.value.length > 20; });
    await pause(900);
    await tape('#taskForm [name=label]', T.saisie.nom);
  });
  // 2 — planifier d'abord
  await dit(async () => { await clique('#taskPlanFirstRow input'); });
  // 3 — en discuter avec l'équipe
  await dit(async () => { await clique('#taskDiscussionRow input'); });
  // 4 — la carte et son fil
  await clique('#taskSubmit');
  await page.locator('nav button[data-tab="task"]').click();
  await page.waitForSelector(`${carte} [data-fil-texte]`, { timeout: 20000 });
  await dit(async () => { await versEl(dansCarte('.fil, [data-fil-pli]')); await pause(2500); await versEl(dansCarte('[data-fil-accords], .fil-accords')); });

  // 5 — chez Claire
  await chez(claire);
  await dit(async () => { await versEl(dansCarte('.task-prompt, .prompt, [data-fil-pli]')); });
  // 6 — Claire écrit
  await dit(async () => {
    await tape(filTexte(), T.saisie.claire);
    await clique(dansCarte('[data-fil-envoyer]'));
  });

  // 7 — chez Ali : l'avis de l'IA
  await chez(ali);
  await dit(async () => {
    await clique(dansCarte('[data-fil-ia-demander]'));
    await tape('#filIaQuestion', T.saisie.questionAli);
    await clique('#confirmOk');
  });
  // 8 — l'avis arrive
  await page.waitForSelector(`${carte} [data-fil-ia-message]`, { timeout: 60000 });
  await dit(async () => { await versEl(dansCarte('[data-fil-ia-message]')); });

  // 9 — Léa lit, et complète le prompt
  await chez(lea);
  await dit(async () => {
    await versEl(dansCarte('[data-fil-ia-message]'));
    await pause(1500);
    await clique(dansCarte('[data-tedit]'));
    await page.waitForFunction(() => { const p = document.querySelector('#taskPrompt'); return p && p.offsetParent && p.value.length > 20; });
    await clique('#taskPrompt', { dy: 0.9 });
    await page.keyboard.press('Meta+ArrowDown').catch(() => {});
    await page.evaluate(() => { const p = document.querySelector('#taskPrompt'); p.value = p.value.replace(/\s*---\s*$/, ''); p.selectionStart = p.selectionEnd = p.value.length; p.scrollTop = p.scrollHeight; });
    const ajout = T.saisie.prompt;
    if (RAPIDE) await page.evaluate((a) => { const p = document.querySelector('#taskPrompt'); p.value += a; p.dispatchEvent(new Event('input', { bubbles: true })); }, ajout);
    else await page.keyboard.type(ajout, { delay: FRAPPE });
    await pause(400);
    await clique('#taskSubmit');
  });
  // 10 — le fil note le changement
  await page.waitForSelector(`${carte} [data-fil-texte]`, { timeout: 20000 });
  await dit(async () => { await versEl(dansCarte('.fil-messages > :last-child')); });

  // 11 — Claire d'accord
  await chez(claire);
  await dit(async () => { await clique(dansCarte('[data-fil-accord]')); });
  // 12 — Ali d'accord
  await chez(ali);
  await dit(async () => { await clique(dansCarte('[data-fil-accord]')); });

  // 13 — Léa lance
  await chez(lea, { attendre: `${carte} [data-fil-accords="2/2"]` });
  await dit(async () => { await versEl(dansCarte('[data-fil-accords]')); await pause(3500); await clique(dansCarte('[data-trun]')); });
  // 14 — le plan
  /* Le visualiseur s'ouvre sur « ce qui a été demandé », le prompt interne de Mergerie, écrit en français quelle que
     soit la langue : dans le film anglais, on amène la réponse de l'IA en haut de l'écran. */
  const versReponse = async () => {
    if (!T.ui.reponseIa) return;
    await pause(600);
    await page.getByText(T.ui.reponseIa, { exact: true }).last().evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' })).catch(() => {});
  };
  const lirePlan = () => page.locator(`${carte} [data-tgout]`, { hasText: T.ui.lirePlan }).last();
  await dit(async () => {
    await lirePlan().waitFor({ state: 'visible', timeout: 90000 });
    await jobsFinis(lea);
    await clique(lirePlan()); await versReponse(); await pause(3500);
  });
  await photo('14-plan');
  await page.keyboard.press('Escape'); await pause(500);

  // 15 — demander l'avis de l'équipe
  await dit(async () => {
    await clique(dansCarte('[data-fil-avis-demander]'));
    await tape('#filAvisNote', T.saisie.avisPlan);
    await clique('#confirmOk');
  });

  // 16 — chez Ali : ce qui l'attend, le plan, sa remarque
  await chez(ali);
  await dit(async () => {
    await clique(page.locator('header button', { hasText: T.ui.aFaire }));
    await pause(2600);
    await photo('16-afaire');
    await page.keyboard.press('Escape'); await page.mouse.click(700, 500); await pause(400);
    await tape(filTexte(), T.saisie.ali);
    await clique(dansCarte('[data-fil-envoyer]'));
  });

  // 17 — Léa reprend la remarque d'Ali dans son retour à l'agent
  await chez(lea);
  await dit(async () => {
    await clique(page.locator(`${carte} [data-fil-reprendre][data-vers="plan"]`).last());
    await pause(1800);
    await versEl(dansCarte('[data-planform] .plan-remark, [data-garde-texte^="plan:"]'));
    await pause(1500);
    await clique(dansCarte('[data-tgplanrevise]'));
  });
  // 18 — le plan révisé, approuvé
  await jobsFinis(lea);
  await page.waitForSelector(`${carte} [data-tgplanok]`, { timeout: 60000 });
  await dit(async () => {
    await clique(dansCarte('[data-fil-avis-clore]'));   // elle a sa réponse : la demande sort du « À faire » de l'équipe
    if (await page.locator('#confirmModal:not([hidden]) #confirmOk').count()) await clique('#confirmOk');
    await clique(lirePlan()); await versReponse(); await pause(3200);
    await photo('18-plan2');
    await page.keyboard.press('Escape'); await pause(500);
    await clique(dansCarte('[data-tgplanok]'));
  });
  // 19 — le code est là
  await jobsFinis(lea);
  await page.waitForSelector(`${carte} [data-tgdiff]`, { timeout: 60000 });
  await dit(async () => { await clique(dansCarte('[data-tgdiff]')); await pause(4000); });
  await photo('19-diff');
  await page.keyboard.press('Escape'); await pause(500);

  // 20 — l'avis de l'IA sur le code
  const nIa = await page.locator(`${carte} [data-fil-ia-message]`).count();
  await dit(async () => {
    await clique(dansCarte('[data-fil-ia-demander]'));
    await tape('#filIaQuestion', T.saisie.questionLea);
    await clique('#confirmOk');
  });
  // 21 — le verdict
  await page.waitForFunction(([s, k]) => document.querySelectorAll(`${s} [data-fil-ia-message]`).length > k, [carte, nIa], { timeout: 60000 });
  const dernierAvis = () => page.locator(`${carte} [data-fil-ia-message]`).last();
  await dit(async () => { await versEl(dernierAvis()); });
  // 22 — repris dans un suivi
  await dit(async () => {
    await clique(dernierAvis().locator('[data-fil-reprendre]'));
    await page.waitForSelector(`${carte} .mr-create[data-followform]:not([hidden])`, { timeout: 15000 });
    await pause(1500);
    await photo('22-suivi');
    await clique(dansCarte('[data-followsubmit]'));
  });
  await jobsFinis(lea);

  // 23 — push, puis merge request
  await page.waitForSelector(`${carte} [data-tgpush]`, { timeout: 60000 });
  await dit(async () => {
    await clique(dansCarte('[data-tgpush]'));
    await photo('23-push');
    if (await page.locator('#confirmModal:not([hidden]) #confirmOk').count()) await clique('#confirmOk');
    await jobsFinis(lea);
    await page.waitForSelector(`${carte} [data-tgmr]`, { timeout: 60000 });
    await clique(dansCarte('[data-tgmr]'));
    await pause(800);
    await photo('23-mr');
    await pause(1200);
    await clique('#mrGo');
  });
  await jobsFinis(lea);
  await page.waitForSelector(`${carte} [data-tgmerge]`, { timeout: 60000 });
  await photo('23-apres-mr');

  // 24, 25 — un dernier regard : Léa demande, Claire répond (Ali aussi, hors champ, depuis son poste)
  await dit(async () => {
    await clique(dansCarte('[data-fil-avis-demander]'));
    await tape('#filAvisNote', T.saisie.avisMr);
    await clique('#confirmOk');
  });
  await chez(claire);
  await dit(async () => {
    await clique(page.locator('header button', { hasText: T.ui.aFaire }));
    await pause(1800);
    await page.keyboard.press('Escape'); await page.mouse.click(700, 500); await pause(400);
    await tape(filTexte(), T.saisie.claireMr);
    await clique(dansCarte('[data-fil-envoyer]'));
  });
  const idTache = Number(await page.locator(carte).first().getAttribute('data-task'));
  await synchro();
  const idChezAli = ((await ali.api('GET', '/api/tasks')).body.tasks || (await ali.api('GET', '/api/tasks')).body)[0].id;
  await ali.api('POST', `/api/tasks/${idChezAli}/fil`, { kind: 'message', body: T.saisie.aliMr });

  // 26 — merge
  await chez(lea);
  await dit(async () => {
    await versEl(dansCarte('.fil-avis, [data-fil-avis]'));
    await pause(1800);
    await clique(dansCarte('[data-tgmerge]'));
    await pause(900);
    await photo('25-merge');
    await pause(1200);
    await clique(page.locator('.modal:not([hidden]) button', { hasText: T.ui.merger }).last());
  });
  await page.waitForFunction(() => !document.querySelector('.modal:not([hidden])'), null, { timeout: 30000 });
  await jobsFinis(lea);
  await versEl(page.locator(carte).getByText(T.ui.mergee, { exact: true }).last());
  await pause(2200);
  await photo('25-apres-merge');

  // 27 — le fil se relit, du début à la fin
  await dit(async () => {
    const liste = dansCarte('[data-fil-messages]');
    await versEl(liste, { dy: 0.3 });
    await liste.evaluate((el) => { el.scrollTop = 0; });
    await pause(1500);
    const haut = await liste.evaluate((el) => el.scrollHeight - el.clientHeight);
    const pas = RAPIDE ? 4 : 160;
    for (let k = 1; k <= pas; k += 1) { await liste.evaluate((el, y) => { el.scrollTop = y; }, (haut * k) / pas); await page.waitForTimeout(RAPIDE ? 10 : 55); }
  });
  // 28 — fin
  await dit(async () => { await versEl(dansCarte('[data-fil-pli]')); });

  await fin();

  async function fin() {
    await pause(1500);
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
