// Bateria completa: viewports, zoom de navegador, zoom de texto e densidade.
// Uso: node qa-full.mjs <baseUrl> <outDir> <user> <pass>
import pw from '/opt/GMJ-NetVision-production-alarm-chart/node_modules/playwright/index.js';
const { chromium } = pw;
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , baseUrl, outDir, user, pass] = process.argv;
const EXEC = '/opt/netvision-snapshot/browsers/chromium-1248/chrome-linux64/chrome';

// Zoom do navegador reduz a viewport CSS: 1366@125% -> 1093, @150% -> 911, @200% -> 683.
const VIEWPORTS = [
  { name: '390x844-phone', width: 390, height: 844, mobile: true },
  { name: '768x1024-tablet', width: 768, height: 1024, mobile: true },
  { name: '1366x768-notebook', width: 1366, height: 768 },
  { name: '1536x864-notebook', width: 1536, height: 864 },
  { name: '1920x1080-fhd', width: 1920, height: 1080 },
  { name: '2560x1440-qhd', width: 2560, height: 1440 },
  { name: '3840x2160-4k', width: 3840, height: 2160 },
  { name: 'zoom125-1093x614', width: 1093, height: 614 },
  { name: 'zoom150-911x512', width: 911, height: 512 },
  { name: 'zoom200-683x384', width: 683, height: 384 },
];

const VIEWS = [
  { name: 'mapa', tab: 'Mapa' },
  { name: 'hosts', tab: 'Hosts' },
  { name: 'bgp', tab: 'BGP' },
  { name: 'fisico', tab: 'Físico' },
];

const measure = () => {
  const doc = document.documentElement;
  const vw = window.innerWidth;
  const navViewport = document.querySelector('.topbar__navigation .horizontal-scroll__viewport');
  const controlsViewport = document.querySelector('.topbar__controls .horizontal-scroll__viewport');
  const nav = document.querySelector('.primary-nav');
  const navButtons = [...document.querySelectorAll('.primary-nav button')];

  // Acessível = visível agora OU alcançável rolando a faixa (o mecanismo real
  // da base é o componente HorizontalScroll, não `.topbar__scroll`).
  const reachableAfterScroll = (viewport, el) => {
    // Sem faixa rolável (builds antigos) a única prova possível é a visibilidade.
    if (!viewport) {
      const r = el.getBoundingClientRect();
      return r.left >= -0.5 && r.right <= vw + 0.5;
    }
    const v = viewport.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left >= v.left - 0.5 && r.right <= v.right + 0.5) return true;
    const saved = viewport.scrollLeft;
    viewport.scrollLeft = saved + (r.left - v.left) - 8;
    const after = el.getBoundingClientRect();
    const ok = after.left >= v.left - 1 && after.right <= v.right + 1;
    viewport.scrollLeft = saved;
    return ok;
  };
  const tabs = navButtons.map((b) => ({
    label: (b.textContent || '').trim().replace(/\s+/g, ' '),
    reachable: reachableAfterScroll(navViewport, b),
  }));
  const unreachableTabs = tabs.filter((t) => !t.reachable).map((t) => t.label);

  const scrollInfo = (vp) => {
    if (!vp) return null;
    const saved = vp.scrollLeft;
    vp.scrollLeft = vp.scrollWidth;
    const max = vp.scrollLeft;
    vp.scrollLeft = saved;
    const box = vp.closest('.horizontal-scroll');
    return {
      scrollable: vp.scrollWidth > vp.clientWidth + 1,
      maxScroll: Math.round(max),
      overflowX: getComputedStyle(vp).overflowX,
      indicator: box ? `${box.dataset.left}/${box.dataset.right}` : null,
    };
  };

  const hist = {};
  let sampled = 0;
  let below11 = 0;
  let below12 = 0;
  for (const el of document.querySelectorAll('body *')) {
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!hasText) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const px = Math.round(parseFloat(st.fontSize) * 10) / 10;
    hist[px] = (hist[px] || 0) + 1;
    sampled += 1;
    if (px < 11) below11 += 1;
    if (px < 12) below12 += 1;
  }

  const bodyStyle = getComputedStyle(document.body);
  return {
    vp: `${window.innerWidth}x${window.innerHeight}`,
    bodyFontPx: parseFloat(bodyStyle.fontSize),
    pageOverflowX: doc.scrollWidth - doc.clientWidth,
    bodyOverflowX: document.body.scrollWidth - document.body.clientWidth,
    nav: nav ? { sw: nav.scrollWidth, cw: nav.clientWidth } : null,
    navTabs: navButtons.length,
    navTabsReachable: tabs.length - unreachableTabs.length,
    unreachableTabs,
    navScroll: scrollInfo(navViewport),
    controlsScroll: scrollInfo(controlsViewport),
    density: document.documentElement.getAttribute('data-ui-density'),
    fonts: { sampled, below11, below12, below11Pct: sampled ? Math.round((below11 / sampled) * 100) : 0, hist },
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
    const login = await context.request.post(`${baseUrl}/api/auth/login`, { data: { usernameOrEmail: user, password: pass } });
    if (!login.ok()) throw new Error(`login ${login.status()}`);
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.topbar .primary-nav', { timeout: 60000 });
    await page.waitForTimeout(5000);

    for (const view of VIEWS) {
      const btn = page.locator('.primary-nav button', { hasText: view.tab }).first();
      if (await btn.count()) {
        await btn.click({ force: true }).catch(() => {});
        await page.waitForTimeout(2500);
      }
      // espera conteúdo real nas telas com tabela
      await page
        .waitForFunction(() => !document.body.innerText.includes('Carregando'), { timeout: 20000 })
        .catch(() => {});
      await page.waitForTimeout(1200);
      const m = await page.evaluate(measure);
      await page.screenshot({ path: join(outDir, `${vp.name}--${view.name}.png`) });
      results.push({ viewport: vp.name, view: view.name, ...m });
    }
    await context.close();
  }

  // ---- Densidade: Compacto / Normal / Ampliado ----
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await context.request.post(`${baseUrl}/api/auth/login`, { data: { usernameOrEmail: user, password: pass } });
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.topbar .primary-nav', { timeout: 60000 });
    await page.waitForTimeout(4500);
    for (const d of ['compact', 'normal', 'large']) {
      const hasSelect = await page.locator('select[aria-label="Tamanho da interface"]').count();
      if (!hasSelect) break; // build sem a preferência de densidade
      await page.selectOption('select[aria-label="Tamanho da interface"]', d);
      await page.waitForTimeout(900);
      const m = await page.evaluate(measure);
      await page.screenshot({ path: join(outDir, `density-${d}--mapa.png`) });
      results.push({ viewport: 'density', view: `density-${d}`, ...m });
    }
    await context.close();
  }

  // ---- Zoom de TEXTO (aumento de fonte do navegador) ----
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await context.request.post(`${baseUrl}/api/auth/login`, { data: { usernameOrEmail: user, password: pass } });
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.topbar .primary-nav', { timeout: 60000 });
    await page.waitForTimeout(4500);
    for (const pct of [125, 150]) {
      await page.evaluate((p) => {
        document.documentElement.style.fontSize = `${p}%`;
      }, pct);
      await page.waitForTimeout(1200);
      const m = await page.evaluate(measure);
      await page.screenshot({ path: join(outDir, `textzoom-${pct}--mapa.png`) });
      results.push({ viewport: 'textzoom', view: `text-${pct}pct`, ...m });
    }
    await context.close();
  }

  await browser.close();
  writeFileSync(join(outDir, 'qa-full.json'), JSON.stringify(results, null, 2));
  console.log('OK', results.length, 'amostras em', outDir);
};

run().catch((e) => { console.error(e); process.exit(1); });
