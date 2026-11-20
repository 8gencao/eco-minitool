// Probe phase 2 only: after a shield block, player flees (60px/0.5s away
// from the predator) and pings every 2s. Does the predator keep tracking?
import { createRequire } from 'module';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/ascesa-minitool/verification/node_modules/playwright-core');
const DIR = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(DIR, '../dist');
const PORT = 8914;
const CHROME = '/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const p = path.join(DIST, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!p.startsWith(DIST) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const page = await context.newPage();
await page.goto('http://127.0.0.1:' + PORT + '/index.html');
await page.waitForTimeout(1000);
const snap = () => page.evaluate(() => {
  const p = window.game.predators[0];
  return { state: window.game.state, shield: window.game.shield,
    predState: p ? p.state : null, huntT: p ? +p.huntT.toFixed(1) : null,
    d: p ? Math.round(Math.hypot(p.x - window.game.player.x, p.y - window.game.player.y)) : null };
});
await page.evaluate(() => {
  window.AudioSys.ensure();
  window.startLevel(6);
  window.game.shield = 3;
  const p = window.game.predators[0];
  p.x = window.game.player.x + 5;
  p.y = window.game.player.y;
});
await page.waitForTimeout(400);
console.log('after forced catch:', JSON.stringify(await snap()));
console.log('--- flee 60px/0.5s + ping every 2s ---');
const t0 = Date.now();
let lastPing = 0;
while (Date.now() - t0 < 14000) {
  const now = Date.now();
  if (now - lastPing >= 2000) { lastPing = now; await page.evaluate(() => { window.tryPing(); }); }
  await page.evaluate(() => {
    const pl = window.game.player, p = window.game.predators[0];
    const dx = pl.x - p.x, dy = pl.y - p.y;
    const len = Math.hypot(dx, dy) || 1;
    pl.x += (dx / len) * 60;
    pl.y += (dy / len) * 60;
  });
  const s = await snap();
  console.log(((now - t0) / 1000).toFixed(1) + 's', JSON.stringify(s));
  if (s.state !== 'playing') { console.log('GAME STATE CHANGED:', s.state); break; }
  await page.waitForTimeout(500);
}
await browser.close();
server.close();
process.exit(0);
