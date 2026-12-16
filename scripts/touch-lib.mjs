// Shared helpers for driving Sledline with real (CDP) multi-touch input.
import { chromium } from 'playwright';

export const DEVICES = {
  'phone-portrait': { width: 390, height: 844, dpr: 3 },
  'phone-small': { width: 360, height: 640, dpr: 2 },
  'phone-landscape': { width: 844, height: 390, dpr: 3 },
  'tablet-portrait': { width: 820, height: 1180, dpr: 2 },
  'tablet-landscape': { width: 1180, height: 820, dpr: 2 },
};
export const URL_ = process.env.URL || 'http://127.0.0.1:5240/';
export const launch = () => chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });

export async function openDevice(browser, name, { seed = 4242, storage = {} } = {}) {
  const d = DEVICES[name];
  const context = await browser.newContext({ viewport: { width: d.width, height: d.height }, deviceScaleFactor: d.dpr, hasTouch: true, isMobile: true });
  await context.addInitScript((s) => { for (const [k, v] of Object.entries(s)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v); }, { 'sledline:seenHelp': '1', ...storage });
  const page = await context.newPage();
  const errors = [];
  page.on('crash', () => errors.push('page crashed'));
  let loads = 0;
  page.on('framenavigated', () => { if (++loads > 1) errors.push('page reloaded itself'); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${URL_}?seed=${seed}`);
  await page.waitForFunction(() => window.__sledline);
  await page.waitForTimeout(900);
  const cdp = await context.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ x: p[0], y: p[1], id })) });
  return { d, context, page, errors, touch };
}

// world -> screen, and state, as seen by the live game
export const toScreen = (page, pt) => page.evaluate(([x, y]) => {
  const s = window.__sledline;
  const v = s.sim.riders[0].sled.p.clone().set(x, y, 0).project(s.camera);
  return [(v.x * 0.5 + 0.5) * innerWidth, (-v.y * 0.5 + 0.5) * innerHeight];
}, pt);
export const routeEnd = (page) => page.evaluate(() => { const l = window.__sledline.lines.strokes; return l.length ? l.at(-1).pts.at(-1) : null; });
export const strokes = (page) => page.evaluate(() => window.__sledline.lines.serialize());
