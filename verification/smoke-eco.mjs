// ECO minitool smoke test — drives the real touch controls via CDP.
// Serves dist/ on localhost, opens 390x844 touch emulation, checks:
//  title -> start -> playing; joystick drag moves the player (analog);
//  ping button emits a ping and reveals wall marks; restart double-tap
//  regenerates; joystick + ping work simultaneously; no console/page errors.
import { createRequire } from 'module';
import { spawn } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/ascesa-minitool/verification/node_modules/playwright-core');

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(DIR, '../dist');
const PORT = 8912;
const OUT = path.resolve(DIR);
const CHROME = '/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

let passed = 0, failed = 0;
const results = [];
function check(name, ok, extra) {
  results.push({ name, ok: !!ok, extra: extra || '' });
  if (ok) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name + (extra ? ' :: ' + extra : '')); }
}

const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const p = path.join(DIST, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!p.startsWith(DIST) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
});
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto('http://127.0.0.1:' + PORT + '/index.html');
await page.waitForTimeout(1200);

const state = () => page.evaluate(() => ({
  state: window.game.state,
  px: window.game.player ? window.game.player.x : null,
  py: window.game.player ? window.game.player.y : null,
  pings: window.game.pings.length,
  marks: window.game.marks.length,
  joy: { x: window.joy.x, y: window.joy.y },
  level: window.game.level,
}));

// --- 1. Title screen ---
let s = await state();
check('title state on load', s.state === 'title', s.state);
check('start button visible on title', await page.evaluate(() => {
  const b = document.getElementById('startBtn');
  return !b.classList.contains('hidden') && b.textContent === '开始游戏';
}));
check('footer present, made by 八根草, last element before script', await page.evaluate(() => {
  const f = document.querySelector('footer');
  const kids = Array.from(document.body.children);
  return f && f.textContent.indexOf('made by 八根草') !== -1 &&
    kids.indexOf(f) === kids.length - 2 && kids[kids.length - 1].tagName === 'SCRIPT';
}));
check('no horizontal overflow', await page.evaluate(() => document.documentElement.scrollWidth <= 390));
await page.screenshot({ path: OUT + '/shot-title-390x844.png' });

// --- 2. Start via tap on the start button ---
await page.touchscreen.tap(195, 748); // startBtn center approx (bottom 96px)
await page.waitForTimeout(600);
s = await state();
check('tap start -> playing', s.state === 'playing', s.state);
check('start button hidden while playing', await page.evaluate(() => document.getElementById('startBtn').classList.contains('hidden')));
check('restart button visible while playing', await page.evaluate(() => !document.getElementById('restartBtn').classList.contains('hidden')));
check('HUD shows 第 1/10 关 (canvas has level text)', await page.evaluate(() => {
  // HUD is canvas-drawn; verify level data instead + screenshot for visual check
  return window.game.level === 0;
}));

// --- 3. Joystick drag (CDP multi-point) ---
const cdp = await context.newCDPSession(page);
let active = [];
async function touch(type, points) {
  if (type === 'touchStart') active = points;
  else if (type === 'touchEnd' || type === 'touchCancel') active = [];
  else if (type === 'touchMove') active = points;
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: active.map((p) => ({ x: p.x, y: p.y, id: p.id })) });
}
const joyBox = await page.evaluate(() => {
  const r = document.getElementById('joystick').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
// Pick an open direction from the player's current cell: the cave is
// organic, so pushing toward a wall cell would barely move the player.
const openDir = await page.evaluate(() => {
  const m = window.game.map, p = window.game.player;
  const cx = Math.floor(p.x / 26), cy = Math.floor(p.y / 26);
  const open = (x, y) => x >= 0 && y >= 0 && x < m.cols && y < m.rows && m.cells[y * m.cols + x] === 0;
  if (open(cx + 1, cy)) return { dx: 1, dy: 0 };
  if (open(cx - 1, cy)) return { dx: -1, dy: 0 };
  if (open(cx, cy + 1)) return { dx: 0, dy: 1 };
  return { dx: 0, dy: -1 };
});
const before = await state();
await touch('touchStart', [{ x: joyBox.x, y: joyBox.y, id: 1 }]);
await page.waitForTimeout(120);
// drag toward open space in steps
for (let i = 1; i <= 5; i++) {
  await touch('touchMove', [{ x: joyBox.x + openDir.dx * i * 9, y: joyBox.y + openDir.dy * i * 9, id: 1 }]);
  await page.waitForTimeout(60);
}
await page.waitForTimeout(900); // hold full tilt ~1s
const mid = await state();
check('joystick tilt sets vector in drag direction', Math.abs(mid.joy.x) > 0.5 || Math.abs(mid.joy.y) > 0.5, 'joy=' + mid.joy.x.toFixed(2) + ',' + mid.joy.y.toFixed(2));
check('player moves in joystick direction while held',
  (mid.px - before.px) * openDir.dx + (mid.py - before.py) * openDir.dy > 15,
  'x ' + before.px.toFixed(0) + ' -> ' + mid.px.toFixed(0) + ', y ' + before.py.toFixed(0) + ' -> ' + mid.py.toFixed(0) + ', dir ' + openDir.dx + ',' + openDir.dy);
await touch('touchEnd', []);
await page.waitForTimeout(200);
s = await state();
check('joystick resets on release', Math.abs(s.joy.x) < 0.01 && Math.abs(s.joy.y) < 0.01, JSON.stringify(s.joy));

// --- 4. Ping button ---
const pingBox = await page.evaluate(() => {
  const r = document.getElementById('pingBtn').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await page.touchscreen.tap(pingBox.x, pingBox.y);
await page.waitForTimeout(300);
s = await state();
check('ping button emits a ping', s.pings === 1, 'pings=' + s.pings);
await page.waitForTimeout(1800); // wavefront expands, marks appear
s = await state();
check('ping reveals wall marks', s.marks > 10, 'marks=' + s.marks);
await page.screenshot({ path: OUT + '/shot-ping-390x844.png' });

// --- 5. Simultaneous joystick + ping (two fingers) ---
const p0 = await state();
const dir2 = await page.evaluate(() => {
  const m = window.game.map, p = window.game.player;
  const cx = Math.floor(p.x / 26), cy = Math.floor(p.y / 26);
  const open = (x, y) => x >= 0 && y >= 0 && x < m.cols && y < m.rows && m.cells[y * m.cols + x] === 0;
  if (open(cx + 1, cy)) return { dx: 1, dy: 0 };
  if (open(cx - 1, cy)) return { dx: -1, dy: 0 };
  if (open(cx, cy + 1)) return { dx: 0, dy: 1 };
  return { dx: 0, dy: -1 };
});
await touch('touchStart', [{ x: joyBox.x, y: joyBox.y, id: 1 }]);
await touch('touchMove', [{ x: joyBox.x + dir2.dx * 45, y: joyBox.y + dir2.dy * 45, id: 1 }]);
await page.waitForTimeout(150);
// add second finger on ping button while joystick held
await cdp.send('Input.dispatchTouchEvent', {
  type: 'touchStart',
  touchPoints: [
    { x: joyBox.x + dir2.dx * 45, y: joyBox.y + dir2.dy * 45, id: 1 },
    { x: pingBox.x, y: pingBox.y, id: 2 },
  ],
});
await page.waitForTimeout(700);
const p1 = await state();
check('second finger ping while joystick held', p1.pings > p0.pings, 'pings ' + p0.pings + ' -> ' + p1.pings);
check('player still moving with both fingers',
  (p1.px - p0.px) * dir2.dx + (p1.py - p0.py) * dir2.dy > 10,
  'x ' + p0.px.toFixed(0) + ' -> ' + p1.px.toFixed(0) + ', y ' + p0.py.toFixed(0) + ' -> ' + p1.py.toFixed(0));
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: joyBox.x + dir2.dx * 45, y: joyBox.y + dir2.dy * 45, id: 1 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await page.waitForTimeout(200);

// --- 6. Restart double-tap ---
await page.touchscreen.tap(360, 84); // restartBtn approx (top 56px + height)
await page.waitForTimeout(200);
const armed = await page.evaluate(() => performance.now() / 1000 < window.game.rArmedUntil);
check('first restart tap arms (no regen yet)', armed === true);
const marksBefore = (await state()).marks;
await page.touchscreen.tap(360, 84);
await page.waitForTimeout(400);
s = await state();
check('second restart tap regenerates level', s.state === 'playing' && s.marks === 0, 'state=' + s.state + ' marks=' + s.marks + ' (was ' + marksBefore + ')');

// --- 7. Cooldown: rapid double ping only fires once ---
await page.touchscreen.tap(pingBox.x, pingBox.y);
await page.touchscreen.tap(pingBox.x, pingBox.y);
await page.waitForTimeout(200);
s = await state();
check('ping cooldown blocks instant second ping', s.pings === 1, 'pings=' + s.pings);

// --- 8. Level 2 regression: walk into the exit, level 2 must start with a
// live predator (findPath bug: level 1 has no predator, so this was missed).
await page.evaluate(() => {
  window.game.player.x = window.game.exits[0].x;
  window.game.player.y = window.game.exits[0].y;
});
await page.waitForTimeout(600);
s = await state();
check('reaching exit -> clear state', s.state === 'clear', s.state);
await page.waitForTimeout(2200); // clear lasts 1.8s, then startLevel(1)
s = await state();
check('level 2 starts (playing, level 1)', s.state === 'playing' && s.level === 1, 'state=' + s.state + ' level=' + s.level);
const pred0 = await page.evaluate(() => ({
  n: window.game.predators.length,
  x: window.game.predators[0] ? window.game.predators[0].x : null,
  y: window.game.predators[0] ? window.game.predators[0].y : null,
  t: window.game.time,
}));
check('level 2 has 1 predator at finite position',
  pred0.n === 1 && Number.isFinite(pred0.x) && Number.isFinite(pred0.y),
  JSON.stringify(pred0));
await page.waitForTimeout(3000); // predator repaths every 0.4s, wanders/hunts
const pred1 = await page.evaluate(() => ({
  x: window.game.predators[0] ? window.game.predators[0].x : null,
  y: window.game.predators[0] ? window.game.predators[0].y : null,
  path: window.game.predators[0] ? window.game.predators[0].path.length : -1,
  t: window.game.time,
  state: window.game.state,
}));
check('main loop alive in level 2 (time advances)', pred1.t > pred0.t + 2, 't ' + pred0.t.toFixed(1) + ' -> ' + pred1.t.toFixed(1));
check('predator pathfinding runs (has path or moved)',
  pred1.path > 0 || Math.hypot(pred1.x - pred0.x, pred1.y - pred0.y) > 5,
  'path=' + pred1.path + ' moved=' + Math.hypot(pred1.x - pred0.x, pred1.y - pred0.y).toFixed(0));
check('still playing after 3s in level 2', pred1.state === 'playing', pred1.state);
await page.screenshot({ path: OUT + '/shot-level2-390x844.png' });

// --- 8b. Warp chain: L3 (1 pred) -> L4 (2) -> L5 (2) -> L6 (3 pred, 2 exits)
// -> L7 (3 pred, 2 exits, 2 chests) -> L8 (same) -> L9 (3 pred, 3 exits, 2 chests)
// -> L10 (4 pred, 3 exits, 3 chests) -> won.
// Teleporting to an exit is the real transition path (clear 1.8s -> next).
async function warpToNext(expectedLevel, expectedPredators, expectedExits, expectedChests) {
  await page.evaluate(() => {
    window.game.player.x = window.game.exits[0].x;
    window.game.player.y = window.game.exits[0].y;
  });
  await page.waitForTimeout(600);
  let s2 = await state();
  if (s2.state !== 'clear') return 'expected clear, got ' + s2.state;
  await page.waitForTimeout(2200);
  s2 = await state();
  const info = await page.evaluate(() => ({
    level: window.game.level, n: window.game.predators.length,
    exits: window.game.exits.length, chests: window.game.chests.length,
    allFinite: window.game.predators.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)) &&
      window.game.exits.every(e => Number.isFinite(e.x) && Number.isFinite(e.y)),
  }));
  if (s2.state !== 'playing' || info.level !== expectedLevel || info.n !== expectedPredators ||
      info.exits !== expectedExits || info.chests !== expectedChests || !info.allFinite) {
    return 'state=' + s2.state + ' level=' + info.level + ' predators=' + info.n +
      ' exits=' + info.exits + ' chests=' + info.chests + ' finite=' + info.allFinite;
  }
  return null;
}
let w = await warpToNext(2, 1, 1, 0);
check('level 3 starts, 1 predator, 1 exit', w === null, w || '');
w = await warpToNext(3, 2, 1, 0);
check('level 4 starts, 2 predators, 1 exit', w === null, w || '');
w = await warpToNext(4, 2, 1, 0);
check('level 5 starts, 2 predators, 1 exit', w === null, w || '');
w = await warpToNext(5, 3, 2, 1);
check('level 6 starts, 3 predators, 2 exits, 1 chest', w === null, w || '');
await page.screenshot({ path: OUT + '/shot-level6-390x844.png' });
// level 6's SECOND exit also completes the level
await page.evaluate(() => {
  window.game.player.x = window.game.exits[1].x;
  window.game.player.y = window.game.exits[1].y;
});
await page.waitForTimeout(600);
s = await state();
check('level 6 second exit -> clear state', s.state === 'clear', s.state);
await page.waitForTimeout(2200);
s = await state();
check('level 7 starts, 3 predators, 2 exits, 2 chests',
  s.state === 'playing' && s.level === 6 &&
  (await page.evaluate(() => window.game.predators.length)) === 3 &&
  (await page.evaluate(() => window.game.exits.length)) === 2 &&
  (await page.evaluate(() => window.game.chests.length)) === 2,
  'state=' + s.state + ' level=' + s.level);
await page.screenshot({ path: OUT + '/shot-level7-390x844.png' });

// --- 8c. Chests in level 7: pickup -> shield, block -> invuln, no shield -> death.
const chest0 = await page.evaluate(() => ({
  shield: window.game.shield,
  n: window.game.chests.length,
  taken0: window.game.chests[0].taken,
}));
check('level 7 starts with 0 shield, 2 untaken chests',
  chest0.shield === 0 && chest0.n === 2 && chest0.taken0 === false, JSON.stringify(chest0));
await page.evaluate(() => {
  window.game.player.x = window.game.chests[0].x;
  window.game.player.y = window.game.chests[0].y;
});
await page.waitForTimeout(400);
let sh = await page.evaluate(() => ({ shield: window.game.shield, taken0: window.game.chests[0].taken }));
check('picking up chest 1 gives 3 shield', sh.shield === 3 && sh.taken0 === true, JSON.stringify(sh));
await page.evaluate(() => {
  window.game.player.x = window.game.chests[1].x;
  window.game.player.y = window.game.chests[1].y;
});
await page.waitForTimeout(400);
sh = await page.evaluate(() => ({ shield: window.game.shield, taken1: window.game.chests[1].taken }));
check('picking up chest 2 gives 3 more shield (6 total)', sh.shield === 6 && sh.taken1 === true, JSON.stringify(sh));
// shield block: put a predator on the player
await page.evaluate(() => {
  window.game.predators[0].x = window.game.player.x + 5;
  window.game.predators[0].y = window.game.player.y;
});
await page.waitForTimeout(400);
let blk = await page.evaluate(() => ({
  shield: window.game.shield, state: window.game.state,
  predState: window.game.predators[0].state,
  locked: window.game.predators[0].locked,
  invuln: window.game.invulnT,
}));
check('shield blocks the catch (5 left, still playing, predator locked on and re-hunting)',
  blk.shield === 5 && blk.state === 'playing' && blk.predState === 'hunt' && blk.locked === true && blk.invuln > 0,
  JSON.stringify(blk));
await page.screenshot({ path: OUT + '/shot-shield-390x844.png' });
// invulnerability: predator still on the player must not eat another charge
await page.evaluate(() => {
  window.game.predators[0].x = window.game.player.x + 5;
  window.game.predators[0].y = window.game.player.y;
});
await page.waitForTimeout(500);
blk = await page.evaluate(() => ({ shield: window.game.shield, state: window.game.state }));
check('invulnerability holds (still 5 shield after 0.5s)', blk.shield === 5 && blk.state === 'playing', JSON.stringify(blk));
// 锁定追踪：被挡后捕食者锁定玩家实时位置；玩家瞬移到出生点，它会追过来
const d0 = await page.evaluate(() => {
  const pos = window.cellCenter(window.game.map, window.game.map.startCell);
  window.game.player.x = pos.x;
  window.game.player.y = pos.y;
  return Math.round(Math.hypot(window.game.predators[0].x - pos.x, window.game.predators[0].y - pos.y));
});
await page.waitForTimeout(2500);
const trk = await page.evaluate(() => ({
  state: window.game.predators[0].state,
  locked: window.game.predators[0].locked,
  d: Math.round(Math.hypot(window.game.predators[0].x - window.game.player.x, window.game.predators[0].y - window.game.player.y)),
}));
check('locked predator keeps tracking the live player (hunt, locked, closing in)',
  trk.state === 'hunt' && trk.locked === true && trk.d < d0, 'd0=' + d0 + ' ' + JSON.stringify(trk));
// no shield + caught -> death, then respawn in the same cave
await page.evaluate(() => {
  window.game.shield = 0;
  window.game.invulnT = 0;
  window.game.predators[0].x = window.game.player.x + 5;
  window.game.predators[0].y = window.game.player.y;
});
await page.waitForTimeout(400);
s = await state();
check('no shield + caught -> dead', s.state === 'dead', s.state);
await page.waitForTimeout(1800);
s = await state();
check('respawn back to playing in level 7', s.state === 'playing' && s.level === 6, 'state=' + s.state + ' level=' + s.level);

// --- 8d. Continue: L8 (same as L7) -> L9 (3 exits, 3 pred, 2 chests) -> L10 (4 pred, 3 exits, 3 chests) -> won.
w = await warpToNext(7, 3, 2, 2);
check('level 8 starts, same as level 7', w === null, w || '');
w = await warpToNext(8, 3, 3, 2);
check('level 9 starts, 3 predators, 3 exits, 2 chests', w === null, w || '');
w = await warpToNext(9, 4, 3, 3);
check('level 10 starts, 4 predators, 3 exits, 3 chests', w === null, w || '');
await page.screenshot({ path: OUT + '/shot-level10-390x844.png' });
// finish level 10 -> won
await page.evaluate(() => {
  window.game.player.x = window.game.exits[2].x;
  window.game.player.y = window.game.exits[2].y;
});
await page.waitForTimeout(600);
s = await state();
check('level 10 third exit -> clear state', s.state === 'clear', s.state);
await page.waitForTimeout(2200);
s = await state();
check('clearing level 10 -> won', s.state === 'won', s.state);

// --- 8e. Maps are random: same level regenerated twice must differ.
const hashes = await page.evaluate(() => {
  function hash() {
    var h = 0; var c = window.game.map.cells;
    for (var i = 0; i < c.length; i++) h = (h * 31 + c[i]) | 0;
    return h + ':' + window.game.map.startCell + ':' + window.game.map.exitCell;
  }
  var h1 = hash();
  window.startLevel(0);
  var h2 = hash();
  window.startLevel(0);
  var h3 = hash();
  return [h1, h2, h3];
});
check('maps random per generation (same level, 3 gens differ)',
  hashes[0] !== hashes[1] && hashes[1] !== hashes[2] && hashes[0] !== hashes[2],
  hashes.join(' / '));

// --- 9. Errors ---
check('no console/page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await page.screenshot({ path: OUT + '/shot-playing-390x844.png' });
await browser.close();
server.close();

console.log('\n' + passed + '/' + (passed + failed) + ' PASS');
process.exit(failed ? 1 : 0);
