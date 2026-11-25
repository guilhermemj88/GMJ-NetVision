// Auditoria visual/responsiva do GMJ-NetVision Web.
// Uso: node audit.mjs <baseUrl> <outDir> <user> <pass>
import pw from '/opt/GMJ-NetVision-production-alarm-chart/node_modules/playwright/index.js';
const { chromium } = pw;
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , baseUrl, outDir, user, pass] = process.argv;
const EXEC = '/opt/netvision-snapshot/browsers/chromium-1248/chrome-linux64/chrome';

const VIEWPORTS = [
  { name: '390x844-phone', width: 390, height: 844, mobile: true },
  { name: '768x1024-tablet', width: 768, height: 1024, mobile: true },
  { name: '1366x768-notebook', width: 1366, height: 768 },
  { name: '1536x864-notebook', width: 1536, height: 864 },
  { name: '1920x1080-fhd', width: 1920, height: 1080 },
  { name: '2560x1440-qhd', width: 2560, height: 1440 },
  { name: '3840x2160-4k', width: 3840, height: 2160 },
];

const VIEWS = [
  { name: 'mapa', tab: 'Mapa' },
  { name: 'hosts', tab: 'Hosts' },
  { name: 'bgp', tab: 'BGP' },
  { name: 'fisico', tab: 'Físico' },
];

const measureScript = () => {
  const doc = document.documentElement;
  const vw = window.innerWidth;
  const nav = document.querySelector('.primary-nav');
  const navButtons = [...document.querySelectorAll('.primary-nav button')];

  const clipped = [];
  for (const btn of navButtons) {
    const r = btn.getBoundingClientRect();
    if (r.width === 0) continue;
    if (r.left < -0.5 || r.right > vw + 0.5) {
      clipped.push({ label: (btn.textContent || '').trim(), left: Math.round(r.left), right: Math.round(r.right) });
    }
  }

  const topbarClipped = [];
  for (const el of document.querySelectorAll('.topbar > *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > vw + 0.5) {
      const cls = typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 2).join('.') : '';
      topbarClipped.push({ sel: el.tagName.toLowerCase() + (cls ? '.' + cls : ''), right: Math.round(r.right) });
    }
  }

  const overflowers = [];
  for (const el of document.querySelectorAll('body *')) {
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.position === 'fixed' || st.position === 'absolute') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > vw + 1 && st.overflowX === 'visible' && overflowers.length < 6) {
      const cls = typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 2).join('.') : '';
      overflowers.push({ sel: el.tagName.toLowerCase() + (cls ? '.' + cls : ''), right: Math.round(r.right), overflowX: st.overflowX });
    }
  }

  const sizeHistogram = {};
  let tiny = 0;
  let sampled = 0;
  for (const el of document.querySelectorAll('body *')) {
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!hasText) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const px = Math.round(parseFloat(st.fontSize) * 10) / 10;
    sizeHistogram[px] = (sizeHistogram[px] || 0) + 1;
    sampled += 1;
    if (px < 12) tiny += 1;
  }

  const topbar = document.querySelector('.topbar');
  return {
    vp: `${window.innerWidth}x${window.innerHeight}`,
    dpr: window.devicePixelRatio,
    pageOverflowX: doc.scrollWidth - doc.clientWidth,
    bodyOverflowX: document.body.scrollWidth - document.body.clientWidth,
    nav: nav ? {
      clientWidth: nav.clientWidth,
      scrollWidth: nav.scrollWidth,
      overflowX: getComputedStyle(nav).overflowX,
      scrollable: nav.scrollWidth > nav.clientWidth + 1,
      buttons: navButtons.length,
      clipped,
    } : null,
    topbarClipped,
    topbarHeight: topbar ? topbar.clientHeight : null,
    overflowers,
    fonts: { sampled, tiny, tinyPct: sampled ? Math.round((tiny / sampled) * 100) : 0, histogram: sizeHistogram },
  };
};

const run = async () => {
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: EXEC, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const results = [];

  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: !!vp.mobile,
      hasTouch: !!vp.mobile,
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();

    const login = await context.request.post(`${baseUrl}/api/auth/login`, {
      data: { usernameOrEmail: user, password: pass },
    });
    if (!login.ok()) throw new Error(`login falhou: ${login.status()}`);

    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.topbar .primary-nav', { timeout: 60000 });
    await page.waitForTimeout(5000);

    for (const view of VIEWS) {
      const btn = page.locator('.primary-nav button', { hasText: view.tab }).first();
      if (await btn.count()) {
        await btn.click({ force: true }).catch(() => {});
        await page.waitForTimeout(3000);
      }
      const m = await page.evaluate(measureScript);
      await page.screenshot({ path: join(outDir, `${vp.name}--${view.name}.png`) });
      results.push({ viewportName: vp.name, view: view.name, ...m });
    }

    if (vp.width <= 1366) {
      const navInfo = await page.evaluate(() => {
        const nav = document.querySelector('.primary-nav');
        if (!nav) return null;
        const before = nav.scrollLeft;
        nav.scrollLeft = nav.scrollWidth;
        const after = nav.scrollLeft;
        return { before, after, max: nav.scrollWidth - nav.clientWidth };
      });
      results.push({ viewportName: vp.name, view: 'nav-scroll-probe', navScroll: navInfo });
    }

    await context.close();
  }

  await browser.close();
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  console.log('OK', results.length, 'amostras em', outDir);
};

run().catch((e) => { console.error(e); process.exit(1); });
