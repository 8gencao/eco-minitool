'use strict';

// ============================================================================
// 回声洞穴 — ECO 移植版（小红书小工具）
//
// 原作：Fede-Berga/eco（MIT），原生 JavaScript 回声定位游戏：漆黑洞穴里
// 发声波，声波碰到墙就照亮一小段，凭记忆和耳朵找出口；第 2 关起有捕食者
// 听声追来。本移植版改动：全量汉化；键盘改为触屏（左下虚拟摇杆移动，
// 右下发声按钮，右上重开按钮）；顶部留出 56px + 安全区；DPR 封顶 1.5；
// 音频唤醒接在触屏手势上；内联样式移至 style.css。
//
// 玩法：
//   - 洞穴生成：元胞自动机 + 洪水填充（只留最大连通区域）。
//   - 发声：540 条射线做 DDA 射线检测；声波前沿到达时才照亮命中点。
//   - 捕食者 AI：BFS 寻路；闲时游荡，听到声音就追声源。
//   - 音频：WebAudio 振荡器现场合成（无音频文件）。
// ============================================================================

// --- Tunables ---------------------------------------------------------------
var TILE = 26;              // world pixels per grid cell
var PLAYER_RADIUS = 7;
var PLAYER_SPEED = 135;     // px/s
var PING_COOLDOWN = 0.8;    // seconds between pings
var PING_RAYS = 540;        // rays cast per ping
var WAVE_SPEED = 330;       // px/s, wavefront expansion speed
var PING_MAX_R = 460;       // px, max wave radius
var MARK_LIFE = 4.5;        // seconds a revealed wall stays visible
var EXIT_MARK_LIFE = 6.5;
var CHEST_MARK_LIFE = 6.5;
var PREDATOR_MARK_LIFE = 1.8;
var BUMP_MARK_LIFE = 2.0;
var SHIELD_PER_CHEST = 3;   // 开一个宝箱得 3 点护盾，可挡 3 次捕食者攻击
var CHEST_PICKUP_R = TILE * 0.8;
var PREDATOR_RADIUS = 11;
var HEARTBEAT_RANGE = 320;  // px, you hear the predator's heartbeat inside this
var FOOTSTEP_RANGE = 140;   // px, the predator hears you *moving* inside this
var HUNT_ARRIVAL = 40;      // px, "close enough" to a heard sound — deliberately
                            // larger than the kill radius, so freezing saves you
var EXIT_REACH = TILE * 0.6;
var MAX_MARKS = 5000;
var TOP_PAD = 56;           // 顶部留白（状态栏 + 宿主按钮），HUD 从此往下排
var JOY_DEADZONE = 12;      // 摇杆死区 px
var JOY_MAX_TRAVEL = 48;    // 摇杆最大行程 px

var LEVELS = [
  { cols: 40, rows: 30, predators: [], exits: 1, chests: 0,
    hint: '点右侧按钮发声 · 找到出口' },
  { cols: 48, rows: 34, predators: [{ huntSpeed: 105, hearing: 900 }], exits: 1, chests: 0,
    hint: '有东西在听你……' },
  { cols: 56, rows: 40, predators: [{ huntSpeed: 130, hearing: 1300 }], exits: 1, chests: 0,
    hint: '别出声。' },
  { cols: 60, rows: 42, predators: [{ huntSpeed: 115, hearing: 1000 }, { huntSpeed: 100, hearing: 900 }], exits: 1, chests: 0,
    hint: '两个捕食者在听你……' },
  { cols: 64, rows: 44, predators: [{ huntSpeed: 125, hearing: 1100 }, { huntSpeed: 135, hearing: 1300 }], exits: 1, chests: 0,
    hint: '两个捕食者，别出声。' },
  { cols: 68, rows: 46, predators: [{ huntSpeed: 120, hearing: 1000 }, { huntSpeed: 130, hearing: 1200 }, { huntSpeed: 110, hearing: 900 }], exits: 2, chests: 1,
    hint: '两个出口，三个捕食者。先找宝箱。' },
  { cols: 72, rows: 48, predators: [{ huntSpeed: 120, hearing: 1000 }, { huntSpeed: 130, hearing: 1200 }, { huntSpeed: 115, hearing: 900 }], exits: 2, chests: 2,
    hint: '两个出口，三个捕食者。找宝箱拿护盾。' },
  { cols: 72, rows: 48, predators: [{ huntSpeed: 120, hearing: 1000 }, { huntSpeed: 130, hearing: 1200 }, { huntSpeed: 115, hearing: 900 }], exits: 2, chests: 2,
    hint: '和上一关一样：两个出口，三个捕食者。' },
  { cols: 76, rows: 50, predators: [{ huntSpeed: 130, hearing: 1200 }, { huntSpeed: 125, hearing: 1100 }, { huntSpeed: 135, hearing: 1400 }], exits: 3, chests: 2,
    hint: '三个出口，三个捕食者。' },
  { cols: 80, rows: 52, predators: [{ huntSpeed: 130, hearing: 1200 }, { huntSpeed: 135, hearing: 1400 }, { huntSpeed: 125, hearing: 1100 }, { huntSpeed: 115, hearing: 900 }], exits: 3, chests: 3,
    hint: '最后一关：四个捕食者，三个出口。' },
];
// 地图每次生成都是随机的：generateCave 用 Math.random() 起噪，每次进关、
// 每次重开都会得到不同的洞穴（起止点也由双 BFS 重新算）。

var COLORS = {
  wall: 'rgba(150, 214, 255, ',   // pale cyan (alpha appended)
  exit: 'rgba(255, 210, 120, ',   // warm gold
  predator: 'rgba(255, 92, 92, ', // red
  player: '#e8f6ff',
};

// --- Small helpers ----------------------------------------------------------
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }

// ============================================================================
// Cave generation
// ============================================================================
// Cellular automata: start from random noise, then repeatedly turn each cell
// into wall if enough of its neighbours are walls. This clumps the noise into
// organic cave shapes. We then keep only the largest connected open region.

function generateCave(cols, rows) {
  for (var attempt = 0; attempt < 60; attempt++) {
    var cells = new Uint8Array(cols * rows); // 1 = wall, 0 = open
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var border = x === 0 || y === 0 || x === cols - 1 || y === rows - 1;
        cells[y * cols + x] = border || Math.random() < 0.44 ? 1 : 0;
      }
    }

    for (var iter = 0; iter < 5; iter++) {
      var next = new Uint8Array(cells);
      for (var yy = 1; yy < rows - 1; yy++) {
        for (var xx = 1; xx < cols - 1; xx++) {
          var walls = 0;
          for (var dy = -1; dy <= 1; dy++)
            for (var dx = -1; dx <= 1; dx++)
              walls += cells[(yy + dy) * cols + (xx + dx)];
          next[yy * cols + xx] = walls >= 5 ? 1 : 0;
        }
      }
      cells = next;
    }

    // Keep only the largest open region; fill the rest with wall.
    var region = new Int32Array(cols * rows).fill(-1);
    var bestId = -1, bestSize = 0, id = 0;
    for (var i = 0; i < cells.length; i++) {
      if (cells[i] === 1 || region[i] !== -1) continue;
      var size = 0;
      var queue = [i];
      region[i] = id;
      while (queue.length) {
        var c = queue.pop();
        size++;
        var cx = c % cols, cy = (c / cols) | 0;
        var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (var d = 0; d < dirs.length; d++) {
          var nx = cx + dirs[d][0], ny = cy + dirs[d][1], n = ny * cols + nx;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          if (cells[n] === 0 && region[n] === -1) { region[n] = id; queue.push(n); }
        }
      }
      if (size > bestSize) { bestSize = size; bestId = id; }
      id++;
    }
    for (var j = 0; j < cells.length; j++) {
      if (cells[j] === 0 && region[j] !== bestId) cells[j] = 1;
    }

    // Reject degenerate caves (too small to be interesting).
    if (bestSize < cols * rows * 0.28) continue;

    // Start and exit: the two ends of the cave's "diameter", found with a
    // double BFS (farthest cell from an arbitrary cell, then farthest from
    // that). Guarantees the longest possible walk.
    var firstOpen = cells.indexOf(0);
    var distA = bfsDistances(cells, cols, rows, firstOpen);
    var a = farthestCell(distA);
    var distFromA = bfsDistances(cells, cols, rows, a);
    var b = farthestCell(distFromA);

    return {
      cols: cols, rows: rows, cells: cells,
      startCell: a, exitCell: b,
      distFromStart: distFromA,
    };
  }
  throw new Error('cave generation failed after 60 attempts');
}

// BFS over open cells (4-neighbour). Returns an Int32Array of distances in
// cells, -1 where unreachable.
function bfsDistances(cells, cols, rows, from) {
  var distMap = new Int32Array(cells.length).fill(-1);
  distMap[from] = 0;
  var queue = [from];
  var head = 0;
  while (head < queue.length) {
    var c = queue[head++];
    var cx = c % cols, cy = (c / cols) | 0;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (var d = 0; d < dirs.length; d++) {
      var nx = cx + dirs[d][0], ny = cy + dirs[d][1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      var n = ny * cols + nx;
      if (cells[n] === 0 && distMap[n] === -1) {
        distMap[n] = distMap[c] + 1;
        queue.push(n);
      }
    }
  }
  return distMap;
}

function farthestCell(distMap) {
  var best = 0, bestD = -1;
  for (var i = 0; i < distMap.length; i++) {
    if (distMap[i] > bestD) { bestD = distMap[i]; best = i; }
  }
  return best;
}

function cellCenter(map, cell) {
  return {
    x: (cell % map.cols) * TILE + TILE / 2,
    y: ((cell / map.cols) | 0) * TILE + TILE / 2,
  };
}

// ============================================================================
// Grid queries
// ============================================================================

function isWall(map, cx, cy) {
  if (cx < 0 || cy < 0 || cx >= map.cols || cy >= map.rows) return true;
  return map.cells[cy * map.cols + cx] === 1;
}

// DDA raycast: walk the grid cell by cell along the ray and return the
// distance (in px) to the first wall, or Infinity if none within maxDist.
function raycast(map, x, y, dx, dy, maxDist) {
  var cx = Math.floor(x / TILE), cy = Math.floor(y / TILE);
  if (isWall(map, cx, cy)) return 0;
  var stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1;
  var tDeltaX = dx !== 0 ? Math.abs(TILE / dx) : Infinity;
  var tDeltaY = dy !== 0 ? Math.abs(TILE / dy) : Infinity;
  var tMaxX = dx !== 0 ? ((cx + (dx > 0 ? 1 : 0)) * TILE - x) / dx : Infinity;
  var tMaxY = dy !== 0 ? ((cy + (dy > 0 ? 1 : 0)) * TILE - y) / dy : Infinity;
  var t = 0;
  while (t <= maxDist) {
    if (tMaxX < tMaxY) { t = tMaxX; tMaxX += tDeltaX; cx += stepX; }
    else { t = tMaxY; tMaxY += tDeltaY; cy += stepY; }
    if (isWall(map, cx, cy)) return t;
  }
  return Infinity;
}

// True if a straight line from (ax,ay) to (bx,by) is not blocked by walls.
function lineOfSight(map, ax, ay, bx, by) {
  var d = dist(ax, ay, bx, by);
  if (d < 1) return true;
  return raycast(map, ax, ay, (bx - ax) / d, (by - ay) / d, d) >= d;
}

// Circle vs. wall-grid collision. Returns the contact point or null.
function circleHitsWalls(map, x, y, r) {
  var minCx = Math.floor((x - r) / TILE), maxCx = Math.floor((x + r) / TILE);
  var minCy = Math.floor((y - r) / TILE), maxCy = Math.floor((y + r) / TILE);
  for (var cy = minCy; cy <= maxCy; cy++) {
    for (var cx = minCx; cx <= maxCx; cx++) {
      if (!isWall(map, cx, cy)) continue;
      var nx = clamp(x, cx * TILE, (cx + 1) * TILE);
      var ny = clamp(y, cy * TILE, (cy + 1) * TILE);
      var ddx = x - nx, ddy = y - ny;
      if (ddx * ddx + ddy * ddy < r * r) return { x: nx, y: ny };
    }
  }
  return null;
}

// Axis-separated movement: try X and Y independently so blocking one axis
// still lets the other slide along the wall.
function moveActor(map, actor, dx, dy) {
  var bumped = null;
  if (dx !== 0) {
    var hit = circleHitsWalls(map, actor.x + dx, actor.y, actor.r);
    if (!hit) actor.x += dx; else bumped = hit;
  }
  if (dy !== 0) {
    var hit2 = circleHitsWalls(map, actor.x, actor.y + dy, actor.r);
    if (!hit2) actor.y += dy; else bumped = hit2;
  }
  return bumped;
}

// BFS path from one cell to another. Returns an array of cell-center points
// (excluding the start cell), or an empty array if unreachable.
function findPath(map, fromCell, toCell) {
  if (fromCell === toCell) return [];
  var cameFrom = new Int32Array(map.cells.length).fill(-1);
  cameFrom[fromCell] = fromCell;
  var queue = [fromCell];
  var head = 0;
  while (head < queue.length) {
    var c = queue[head++];
    if (c === toCell) break;
    var cx = c % map.cols, cy = (c / map.cols) | 0;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (var d = 0; d < dirs.length; d++) {
      var nx = cx + dirs[d][0], ny = cy + dirs[d][1];
      if (nx < 0 || ny < 0 || nx >= map.cols || ny >= map.rows) continue;
      var n = ny * map.cols + nx;
      if (map.cells[n] === 0 && cameFrom[n] === -1) {
        cameFrom[n] = c;
        queue.push(n);
      }
    }
  }
  if (cameFrom[toCell] === -1) return [];
  var path = [];
  for (var cc = toCell; cc !== fromCell; cc = cameFrom[cc]) {
    path.push(cellCenter(map, cc));
  }
  path.reverse();
  return path;
}

// ============================================================================
// Audio — everything synthesized with plain oscillators.
// ============================================================================

var AudioSys = {
  ctx: null,

  // Browsers only allow audio after a user gesture; we call this on keydown
  // and on every touch-button press.
  ensure: function () {
    if (!this.ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  },

  // One enveloped oscillator: frequency glides f0 -> f1 over dur seconds.
  blip: function (f0, f1, dur, vol, type, pan, delay) {
    if (!this.ctx) return;
    type = type || 'sine';
    pan = pan || 0;
    delay = delay || 0;
    var t = this.ctx.currentTime + delay;
    var osc = this.ctx.createOscillator();
    var gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    var out = gain;
    if (this.ctx.createStereoPanner && pan !== 0) {
      var panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(clamp(pan, -1, 1), t);
      gain.connect(panner);
      out = panner;
    }
    out.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  },

  ping: function () { this.blip(760, 180, 0.4, 0.22); },
  exitChime: function (vol, pan) {
    this.blip(1240, 1240, 0.25, vol, 'triangle', pan);
    this.blip(1860, 1860, 0.35, vol * 0.6, 'triangle', pan, 0.09);
  },
  heartbeat: function (vol) { this.blip(70, 40, 0.22, vol); },
  growl: function (vol, pan) { this.blip(95, 55, 0.6, vol, 'sawtooth', pan); },
  chestReveal: function (vol, pan) {
    this.blip(1560, 1560, 0.2, vol, 'triangle', pan);
  },
  chestPickup: function () {
    var self = this;
    [659, 784, 1047].forEach(function (f, i) {
      self.blip(f, f, 0.3, 0.22, 'triangle', 0, i * 0.1);
    });
  },
  shieldBlock: function () {
    this.blip(180, 90, 0.25, 0.35, 'square');
    this.blip(880, 880, 0.3, 0.18, 'triangle', 0, 0.02);
  },
  death: function () {
    this.blip(300, 55, 0.7, 0.4, 'square');
    this.blip(150, 40, 0.9, 0.3, 'sawtooth', 0, 0.1);
  },
  levelClear: function () {
    var self = this;
    [523, 659, 784].forEach(function (f, i) {
      self.blip(f, f, 0.35, 0.2, 'triangle', 0, i * 0.13);
    });
  },
  win: function () {
    var self = this;
    [523, 659, 784, 1047, 1319].forEach(function (f, i) {
      self.blip(f, f, 0.5, 0.2, 'triangle', 0, i * 0.15);
    });
  },
};

// ============================================================================
// Game state
// ============================================================================

var game = {
  state: 'title', // title | playing | dead | clear | won
  stateT: 0,      // seconds spent in current state
  level: 0,
  deaths: 0,
  time: 0,        // total time spent in 'playing', for the win screen
  map: null,
  player: null,
  predators: [],
  pings: [],
  marks: [],
  exits: [],     // [{x, y}] — 到达其中任意一个即过关
  chests: [],    // [{cell, x, y, taken}] — 开箱得 SHIELD_PER_CHEST 点护盾
  shield: 0,     // 可挡的捕食者攻击次数（跨关保留，新开一局清零）
  invulnT: 0,    // 挡下一击后的短暂无敌秒数
  pulse: 0,       // red vignette intensity (heartbeat)
  hintT: 0,       // seconds the level hint has been shown
  rArmedUntil: 0, // R pressed once: second press before this time regenerates
};

// 虚拟摇杆向量（-1..1），由触屏摇杆与鼠标摇杆写入；键盘方向与之叠加。
var joy = { x: 0, y: 0, id: null, mouseId: null };

function startLevel(index) {
  var spec = LEVELS[index];
  game.level = index;
  game.map = generateCave(spec.cols, spec.rows);
  game.map.exitCells = pickExits(spec.exits);
  var start = cellCenter(game.map, game.map.startCell);
  game.player = {
    x: start.x, y: start.y, r: PLAYER_RADIUS,
    cooldown: 0, lastBump: 0, moving: false,
  };
  game.exits = game.map.exitCells.map(function (cell) { return cellCenter(game.map, cell); });
  game.pings = [];
  game.marks = [];
  game.hintT = 0;
  game.rArmedUntil = 0;
  game.invulnT = 0;
  game.predators = spawnPredators(spec.predators);
  game.chests = spawnChests(spec.chests);
  setState('playing');
}

// 额外出口：离出生点远的空地，彼此隔开（两个出口不挤在同一个角落）。
// 主出口永远是洞穴直径的最远端。
function pickExits(count) {
  var cells = [game.map.exitCell];
  if (count <= 1) return cells;
  var d = game.map.distFromStart;
  var maxD = 0;
  for (var i = 0; i < d.length; i++) maxD = Math.max(maxD, d[i]);
  var threshold = 0.7;
  while (cells.length < count && threshold > 0.3) {
    var cands = [];
    for (var j = 0; j < d.length; j++) {
      if (d[j] < maxD * threshold || game.map.cells[j] === 1) continue;
      if (cells.indexOf(j) !== -1) continue;
      var ok = true;
      for (var k = 0; k < cells.length; k++) {
        var dx = (j % game.map.cols) - (cells[k] % game.map.cols);
        var dy = ((j / game.map.cols) | 0) - ((cells[k] / game.map.cols) | 0);
        if (dx * dx + dy * dy < 144) { ok = false; break; } // 12 格以上
      }
      if (ok) cands.push(j);
    }
    if (cands.length) cells.push(cands[(Math.random() * cands.length) | 0]);
    else threshold -= 0.1;
  }
  return cells;
}

// 宝箱：放在离出生点有一定距离的空地上，不与出口、捕食者出生点重叠，
// 彼此也隔开。开一个宝箱得 SHIELD_PER_CHEST 点护盾。
function spawnChests(count) {
  var out = [];
  if (!count) return out;
  var d = game.map.distFromStart;
  var maxD = 0;
  for (var i = 0; i < d.length; i++) maxD = Math.max(maxD, d[i]);
  var blocked = [game.map.startCell].concat(game.map.exitCells);
  for (var p = 0; p < game.predators.length; p++) blocked.push(game.predators[p].spawnCell);
  var threshold = 0.4;
  while (out.length < count && threshold > 0.15) {
    var cands = [];
    for (var j = 0; j < d.length; j++) {
      if (d[j] < maxD * threshold || game.map.cells[j] === 1) continue;
      if (blocked.indexOf(j) !== -1) continue;
      var ok = true;
      for (var k = 0; k < out.length; k++) {
        var dx = (j % game.map.cols) - (out[k].cell % game.map.cols);
        var dy = ((j / game.map.cols) | 0) - ((out[k].cell / game.map.cols) | 0);
        if (dx * dx + dy * dy < 64) { ok = false; break; } // 8 格以上
      }
      if (ok) cands.push(j);
    }
    while (out.length < count && cands.length > 0) {
      var cell = cands.splice((Math.random() * cands.length) | 0, 1)[0];
      var pos = cellCenter(game.map, cell);
      out.push({ cell: cell, x: pos.x, y: pos.y, taken: false });
    }
    threshold -= 0.1;
  }
  return out;
}

function setState(s) {
  game.state = s;
  game.stateT = 0;
  syncButtons();
}

// Place each predator in a different open cell far from the player (at
// least 60% of the cave's diameter away), so none spawns on top of you.
function spawnPredators(specs) {
  var out = [];
  if (!specs || !specs.length) return out;
  var d = game.map.distFromStart;
  var maxD = 0;
  for (var i = 0; i < d.length; i++) maxD = Math.max(maxD, d[i]);
  var threshold = maxD * 0.6;
  var chosen = [];
  while (chosen.length < specs.length && threshold > 0.2) {
    var candidates = [];
    for (var j = 0; j < d.length; j++) {
      if (d[j] >= threshold && game.map.exitCells.indexOf(j) === -1 && chosen.indexOf(j) === -1) candidates.push(j);
    }
    while (chosen.length < specs.length && candidates.length > 0) {
      chosen.push(candidates.splice((Math.random() * candidates.length) | 0, 1)[0]);
    }
    threshold -= 0.2;
  }
  for (var n = 0; n < chosen.length; n++) {
    var pos = cellCenter(game.map, chosen[n]);
    var spec = specs[n] || specs[specs.length - 1];
    out.push({
      x: pos.x, y: pos.y, r: PREDATOR_RADIUS,
      huntSpeed: spec.huntSpeed, hearing: spec.hearing,
      wanderSpeed: 42,
      state: 'idle', // idle | hunt | sniff
      locked: false, // 锁定：亲眼抓到过你，追你的实时位置，不追旧声点
      huntX: 0, huntY: 0, huntT: 0, sniffT: 0,
      wanderTarget: null,
      path: [], repathT: 0,
      nextGrowl: 4 + Math.random() * 5,
    });
  }
  return out;
}

// ============================================================================
// Pings
// ============================================================================

function emitPing(x, y) {
  var rays = new Array(PING_RAYS);
  for (var i = 0; i < PING_RAYS; i++) {
    var angle = (i / PING_RAYS) * Math.PI * 2;
    var dx = Math.cos(angle), dy = Math.sin(angle);
    var hitDist = raycast(game.map, x, y, dx, dy, PING_MAX_R);
    rays[i] = { dx: dx, dy: dy, angle: angle, hitDist: hitDist, done: false };
  }
  var exitDists = [];
  for (var e = 0; e < game.exits.length; e++) {
    var ed = dist(x, y, game.exits[e].x, game.exits[e].y);
    exitDists.push({ dist: ed <= PING_MAX_R ? ed : Infinity, done: false });
  }
  game.pings.push({
    x: x, y: y, t0: performance.now() / 1000,
    rays: rays,
    exitDists: exitDists,
    predDone: [], // one flag per predator: the wave may cross each of them
    chestDone: [], // one flag per chest
  });
  AudioSys.ping();

  // 捕食者们隔着墙也能听见发声（声音会传过去）。
  for (var pi = 0; pi < game.predators.length; pi++) {
    var p = game.predators[pi];
    if (dist(x, y, p.x, p.y) <= p.hearing) {
      p.state = 'hunt';
      p.huntX = x; p.huntY = y;
      p.huntT = 8;
      p.repathT = 0; // force immediate repath
    }
  }
}

function addMark(kind, x, y, angle) {
  game.marks.push({ kind: kind, x: x, y: y, angle: angle, born: performance.now() / 1000 });
  if (game.marks.length > MAX_MARKS) game.marks.splice(0, game.marks.length - MAX_MARKS);
}

function updatePings(now) {
  for (var pi = 0; pi < game.pings.length; pi++) {
    var ping = game.pings[pi];
    var r = (now - ping.t0) * WAVE_SPEED;

    // Reveal each wall hit the moment the wavefront reaches it.
    for (var ri = 0; ri < ping.rays.length; ri++) {
      var ray = ping.rays[ri];
      if (!ray.done && ray.hitDist <= r && ray.hitDist <= PING_MAX_R) {
        ray.done = true;
        addMark('wall',
          ping.x + ray.dx * ray.hitDist,
          ping.y + ray.dy * ray.hitDist,
          ray.angle + Math.PI / 2);
      }
    }

    // The wave crossing an exit: always an audible chime (louder and panned
    // toward it), visible gold mark only with line of sight.
    for (var e2 = 0; e2 < ping.exitDists.length; e2++) {
      var xd = ping.exitDists[e2];
      if (!xd.done && xd.dist <= r) {
        xd.done = true;
        var ex = game.exits[e2];
        var vol = 0.08 + 0.4 * (1 - xd.dist / PING_MAX_R);
        var pan = clamp((ex.x - game.player.x) / 400, -1, 1);
        AudioSys.exitChime(vol, pan);
        if (lineOfSight(game.map, ping.x, ping.y, ex.x, ex.y)) {
          addMark('exit', ex.x, ex.y, 0);
        }
      }
    }

    // The wave crossing a chest: a gold diamond mark + a higher chime.
    for (var ci = 0; ci < game.chests.length; ci++) {
      var ch = game.chests[ci];
      if (ch.taken || ping.chestDone[ci]) continue;
      var cd = dist(ping.x, ping.y, ch.x, ch.y);
      if (cd <= r && cd <= PING_MAX_R) {
        ping.chestDone[ci] = true;
        AudioSys.chestReveal(0.06 + 0.3 * (1 - cd / PING_MAX_R),
          clamp((ch.x - game.player.x) / 400, -1, 1));
        if (lineOfSight(game.map, ping.x, ping.y, ch.x, ch.y)) {
          addMark('chest', ch.x, ch.y, 0);
        }
      }
    }

    // The wave crossing a predator: a red snapshot of where it *was*.
    for (var qi = 0; qi < game.predators.length; qi++) {
      var p = game.predators[qi];
      if (!ping.predDone[qi]) {
        var dp = dist(ping.x, ping.y, p.x, p.y);
        if (dp <= r && dp <= PING_MAX_R) {
          ping.predDone[qi] = true;
          if (lineOfSight(game.map, ping.x, ping.y, p.x, p.y)) {
            addMark('predator', p.x, p.y, 0);
          }
        }
      }
    }
  }
  game.pings = game.pings.filter(function (ping) {
    return (now - ping.t0) * WAVE_SPEED <= PING_MAX_R;
  });
}

// ============================================================================
// Update
// ============================================================================

var keys = {};

function update(dt, now) {
  game.stateT += dt;

  if (game.state === 'dead') {
    if (game.stateT > 1.4) respawn();
    return;
  }
  if (game.state === 'clear') {
    if (game.stateT > 1.8) {
      if (game.level + 1 < LEVELS.length) startLevel(game.level + 1);
      else setState('won');
    }
    return;
  }
  if (game.state !== 'playing') return;

  game.time += dt;
  game.hintT += dt;

  // --- Player movement: keyboard + joystick merged.
  // 摇杆是模拟量：倾斜幅度控制速度（半推半速，推满全速）；键盘方向叠加。
  var pl = game.player;
  var mx = 0, my = 0;
  if (keys['KeyW'] || keys['ArrowUp']) my -= 1;
  if (keys['KeyS'] || keys['ArrowDown']) my += 1;
  if (keys['KeyA'] || keys['ArrowLeft']) mx -= 1;
  if (keys['KeyD'] || keys['ArrowRight']) mx += 1;
  mx += joy.x;
  my += joy.y;
  var len = Math.hypot(mx, my);
  pl.moving = len > 0.001;
  if (pl.moving) {
    var nx = mx / Math.max(1, len);
    var ny = my / Math.max(1, len);
    var sp = PLAYER_SPEED * Math.min(1, len);
    var bump = moveActor(game.map, pl, nx * sp * dt, ny * sp * dt);
    // Touching a wall reveals the contact point — a tactile sense.
    if (bump && now - pl.lastBump > 0.09) {
      pl.lastBump = now;
      addMark('bump', bump.x, bump.y, 0);
    }
  }
  pl.cooldown = Math.max(0, pl.cooldown - dt);
  game.invulnT = Math.max(0, game.invulnT - dt);

  // 走到宝箱上：开箱得护盾（每箱 3 点，可挡 3 次捕食者攻击）。
  for (var ci2 = 0; ci2 < game.chests.length; ci2++) {
    var chest = game.chests[ci2];
    if (!chest.taken && dist(pl.x, pl.y, chest.x, chest.y) < CHEST_PICKUP_R) {
      chest.taken = true;
      game.shield += SHIELD_PER_CHEST;
      AudioSys.chestPickup();
      addMark('chest', chest.x, chest.y, 0);
    }
  }

  updatePings(now);
  for (var ei = 0; ei < game.predators.length; ei++) {
    updatePredator(game.predators[ei], dt, now);
    if (game.state !== 'playing') return; // caught this very frame
  }

  // --- Exit reached? Any exit completes the level. ---
  for (var e3 = 0; e3 < game.exits.length; e3++) {
    if (dist(pl.x, pl.y, game.exits[e3].x, game.exits[e3].y) < EXIT_REACH) {
      setState('clear');
      if (game.level + 1 < LEVELS.length) AudioSys.levelClear();
      else AudioSys.win();
      break;
    }
  }

  game.pulse = Math.max(0, game.pulse - dt * 2.5);
}

function updatePredator(p, dt, now) {
  var pl = game.player;
  var dToPlayer = dist(p.x, p.y, pl.x, pl.y);

  // It hears footsteps at close range: continuously refreshed hunt target.
  var heardNow = pl.moving && dToPlayer < FOOTSTEP_RANGE;
  if (heardNow) {
    p.state = 'hunt';
    p.huntX = pl.x; p.huntY = pl.y;
    p.huntT = Math.max(p.huntT, 2.5);
  }

  if (p.state === 'hunt') {
    p.huntT -= dt;
    if (p.locked) {
      // 锁定：亲眼见过你，追你的实时位置，不在旧声点放弃。
      p.huntX = pl.x; p.huntY = pl.y;
    }
    // 到了声源处、线索断了才放弃；锁定状态下只有 huntT 耗尽才放弃。
    if (p.huntT <= 0 || (!p.locked && !heardNow && dist(p.x, p.y, p.huntX, p.huntY) < HUNT_ARRIVAL)) {
      p.state = 'sniff';
      p.sniffT = 1.2;
      p.path = [];
      p.locked = false;
    }
  }

  if (p.state === 'sniff') {
    p.sniffT -= dt;
    if (p.sniffT <= 0) {
      p.state = 'idle';
      p.wanderTarget = null;
      p.path = [];
    }
  }

  if (p.state === 'idle') {
    if (!p.wanderTarget || dist(p.x, p.y, p.wanderTarget.x, p.wanderTarget.y) < 18) {
      // Pick a random open cell to amble toward.
      var cell;
      do {
        cell = (Math.random() * game.map.cells.length) | 0;
      } while (game.map.cells[cell] === 1);
      p.wanderTarget = cellCenter(game.map, cell);
      p.repathT = 0;
    }
  }

  if (p.state !== 'sniff') {
    // Recompute the BFS path periodically (targets move, corridors twist).
    p.repathT -= dt;
    if (p.repathT <= 0) {
      p.repathT = 0.4;
      var target = p.state === 'hunt' ? { x: p.huntX, y: p.huntY } : p.wanderTarget;
      var fromCell = Math.floor(p.y / TILE) * game.map.cols + Math.floor(p.x / TILE);
      var toCell = Math.floor(target.y / TILE) * game.map.cols + Math.floor(target.x / TILE);
      p.path = findPath(game.map, fromCell, toCell);
    }

    // Follow the path; when BFS has no waypoints left (the target sits in the
    // predator's own cell), close the remaining gap in a straight line.
    while (p.path.length && dist(p.x, p.y, p.path[0].x, p.path[0].y) < 6) p.path.shift();
    var target2 = p.path.length ? p.path[0]
      : p.state === 'hunt' ? { x: p.huntX, y: p.huntY } : p.wanderTarget;
    var d = dist(p.x, p.y, target2.x, target2.y);
    if (d > 2) {
      var speed = p.state === 'hunt' ? p.huntSpeed : p.wanderSpeed;
      moveActor(game.map, p, ((target2.x - p.x) / d) * speed * dt, ((target2.y - p.y) / d) * speed * dt);
    }
  }

  // Heartbeat: the closer it is, the faster and louder your own heart.
  if (dToPlayer < HEARTBEAT_RANGE) {
    var closeness = 1 - dToPlayer / HEARTBEAT_RANGE; // 0..1
    var interval = 1.1 - closeness * 0.65;
    if (!p.lastBeat || now - p.lastBeat > interval) {
      p.lastBeat = now;
      AudioSys.heartbeat(0.1 + closeness * 0.35);
      game.pulse = 0.25 + closeness * 0.5;
    }
  }

  // Occasional growl, panned toward where it actually is.
  p.nextGrowl -= dt;
  if (p.nextGrowl <= 0) {
    p.nextGrowl = 5 + Math.random() * 5;
    if (dToPlayer < 800) {
      AudioSys.growl(0.05 + 0.25 * (1 - dToPlayer / 800),
        clamp((p.x - pl.x) / 400, -1, 1));
    }
  }

  // Caught!
  if (dToPlayer < p.r + pl.r) {
    if (game.invulnT > 0) return; // 刚挡过一击，短暂无敌中
    if (game.shield > 0) {
      game.shield--;
      game.invulnT = 1.2;
      AudioSys.shieldBlock();
      game.pulse = 0.6;
      // 弹开一段距离，但它亲眼见过你：锁定你的实时位置继续追，
      // 不再回头去嗅旧声点。护盾是喘息之机，不是免死金牌。
      var kx = p.x - pl.x, ky = p.y - pl.y;
      var kl = Math.hypot(kx, ky) || 1;
      moveActor(game.map, p, (kx / kl) * 40, (ky / kl) * 40);
      p.state = 'hunt';
      p.huntX = pl.x; p.huntY = pl.y;
      p.huntT = 8;
      p.locked = true;
      p.path = [];
      p.repathT = 0;
      return;
    }
    game.deaths++;
    AudioSys.death();
    game.pulse = 1;
    setState('dead');
  }
}

function respawn() {
  // Same cave, same knowledge (marks persist) — but the predators are moved
  // far away again and forget about you.
  var start = cellCenter(game.map, game.map.startCell);
  game.player.x = start.x;
  game.player.y = start.y;
  game.player.cooldown = 0;
  game.pings = [];
  game.invulnT = 0;
  game.predators = spawnPredators(LEVELS[game.level].predators);
  setState('playing');
}

// ============================================================================
// Rendering
// ============================================================================

var canvas = document.getElementById('game');
var ctx = canvas.getContext('2d');
var viewW = 0, viewH = 0;

var appliedDpr = 0;

function resize() {
  // DPR 封顶 1.5：小工具性能指引，超了也看不出区别。
  var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  appliedDpr = dpr;
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  canvas.width = viewW * dpr;
  canvas.height = viewH * dpr;
  canvas.style.width = viewW + 'px';
  canvas.style.height = viewH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

function cameraPos() {
  var ww = game.map.cols * TILE, wh = game.map.rows * TILE;
  var cx = game.player.x - viewW / 2;
  var cy = game.player.y - viewH / 2;
  cx = ww <= viewW ? (ww - viewW) / 2 : clamp(cx, 0, ww - viewW);
  cy = wh <= viewH ? (wh - viewH) / 2 : clamp(cy, 0, wh - viewH);
  return { x: cx, y: cy };
}

function markLife(kind) {
  switch (kind) {
    case 'exit': return EXIT_MARK_LIFE;
    case 'chest': return CHEST_MARK_LIFE;
    case 'predator': return PREDATOR_MARK_LIFE;
    case 'bump': return BUMP_MARK_LIFE;
    default: return MARK_LIFE;
  }
}

function render(now) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, viewW, viewH);

  if (game.state === 'title') { renderTitle(now); return; }
  if (game.state === 'won') { renderWon(); return; }

  var cam = cameraPos();
  ctx.save();
  ctx.translate(-cam.x, -cam.y);
  ctx.globalCompositeOperation = 'lighter';

  // --- Reveal marks (fading memories of what the sound touched) ---
  var w = 0;
  for (var i = 0; i < game.marks.length; i++) {
    var m = game.marks[i];
    var age = now - m.born;
    var life = markLife(m.kind);
    if (age > life) continue;      // expired: drop it (compaction below)
    game.marks[w++] = m;
    var alpha = 1 - age / life;

    if (m.kind === 'wall') {
      ctx.strokeStyle = COLORS.wall + (alpha * 0.85) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(m.x - Math.cos(m.angle) * 3, m.y - Math.sin(m.angle) * 3);
      ctx.lineTo(m.x + Math.cos(m.angle) * 3, m.y + Math.sin(m.angle) * 3);
      ctx.stroke();
    } else if (m.kind === 'bump') {
      ctx.fillStyle = COLORS.wall + (alpha * 0.6) + ')';
      ctx.beginPath();
      ctx.arc(m.x, m.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (m.kind === 'exit') {
      var g = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, 16);
      g.addColorStop(0, COLORS.exit + (alpha * 0.9) + ')');
      g.addColorStop(1, COLORS.exit + '0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(m.x, m.y, 16, 0, Math.PI * 2);
      ctx.fill();
    } else if (m.kind === 'chest') {
      // 金色菱形，与圆形的出口标记区分。
      ctx.fillStyle = COLORS.exit + (alpha * 0.9) + ')';
      ctx.beginPath();
      ctx.moveTo(m.x, m.y - 9);
      ctx.lineTo(m.x + 9, m.y);
      ctx.lineTo(m.x, m.y + 9);
      ctx.lineTo(m.x - 9, m.y);
      ctx.closePath();
      ctx.fill();
    } else if (m.kind === 'predator') {
      var g2 = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, 14);
      g2.addColorStop(0, COLORS.predator + (alpha * 0.95) + ')');
      g2.addColorStop(1, COLORS.predator + '0)');
      ctx.fillStyle = g2;
      ctx.beginPath();
      ctx.arc(m.x, m.y, 14, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  game.marks.length = w;

  // --- Ping wavefronts: a dot per ray that hasn't hit anything yet, so the
  // ring visually gets "absorbed" where it meets walls. ---
  for (var pi = 0; pi < game.pings.length; pi++) {
    var ping = game.pings[pi];
    var r = (now - ping.t0) * WAVE_SPEED;
    var alpha2 = 0.5 * (1 - r / PING_MAX_R);
    if (alpha2 <= 0) continue;
    ctx.fillStyle = COLORS.wall + alpha2 + ')';
    for (var ri = 0; ri < ping.rays.length; ri++) {
      var ray = ping.rays[ri];
      if (ray.hitDist <= r) continue;
      ctx.fillRect(ping.x + ray.dx * r - 1, ping.y + ray.dy * r - 1, 2, 2);
    }
  }

  // --- Exit shimmer when you're right next to one ---
  var de = Infinity, nearExit = null;
  for (var e4 = 0; e4 < game.exits.length; e4++) {
    var dd = dist(game.player.x, game.player.y, game.exits[e4].x, game.exits[e4].y);
    if (dd < de) { de = dd; nearExit = game.exits[e4]; }
  }
  if (de < 70) {
    var a = (1 - de / 70) * 0.8;
    var g3 = ctx.createRadialGradient(nearExit.x, nearExit.y, 0, nearExit.x, nearExit.y, 22);
    g3.addColorStop(0, COLORS.exit + a + ')');
    g3.addColorStop(1, COLORS.exit + '0)');
    ctx.fillStyle = g3;
    ctx.beginPath();
    ctx.arc(nearExit.x, nearExit.y, 22, 0, Math.PI * 2);
    ctx.fill();
  }

  // --- Chest glint when you're close (so you don't walk past one) ---
  for (var c3 = 0; c3 < game.chests.length; c3++) {
    var ch3 = game.chests[c3];
    if (ch3.taken) continue;
    var dc = dist(game.player.x, game.player.y, ch3.x, ch3.y);
    if (dc < 90) {
      var ca = (1 - dc / 90) * (0.45 + 0.25 * Math.sin(now * 4));
      ctx.fillStyle = 'rgba(255, 210, 120, ' + ca + ')';
      ctx.beginPath();
      ctx.moveTo(ch3.x, ch3.y - 7);
      ctx.lineTo(ch3.x + 7, ch3.y);
      ctx.lineTo(ch3.x, ch3.y + 7);
      ctx.lineTo(ch3.x - 7, ch3.y);
      ctx.closePath();
      ctx.fill();
    }
  }

  // --- Player: a faint self-glow (you always know where *you* are) ---
  var pl = game.player;
  var breath = 1 + Math.sin(now * 2.2) * 0.08;
  var glow = ctx.createRadialGradient(pl.x, pl.y, 0, pl.x, pl.y, 36);
  glow.addColorStop(0, 'rgba(200, 230, 255, 0.10)');
  glow.addColorStop(1, 'rgba(200, 230, 255, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(pl.x, pl.y, 36, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = COLORS.player;
  ctx.beginPath();
  ctx.arc(pl.x, pl.y, pl.r * breath, 0, Math.PI * 2);
  ctx.fill();

  // 有护盾时：玩家周围一圈金环。
  if (game.shield > 0) {
    ctx.strokeStyle = 'rgba(255, 210, 120, ' + (0.5 + 0.2 * Math.sin(now * 3)) + ')';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(pl.x, pl.y, pl.r + 9, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Ping cooldown: a thin recharge arc around the player.
  if (pl.cooldown > 0) {
    var frac = 1 - pl.cooldown / PING_COOLDOWN;
    ctx.strokeStyle = 'rgba(200, 230, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(pl.x, pl.y, pl.r + 6, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
  ctx.globalCompositeOperation = 'source-over';

  // --- Screen-space overlays ---

  // Permanent soft vignette + red heartbeat pulse.
  var vg = ctx.createRadialGradient(
    viewW / 2, viewH / 2, Math.min(viewW, viewH) * 0.3,
    viewW / 2, viewH / 2, Math.max(viewW, viewH) * 0.7);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, viewW, viewH);

  if (game.pulse > 0) {
    var rg = ctx.createRadialGradient(
      viewW / 2, viewH / 2, Math.min(viewW, viewH) * 0.25,
      viewW / 2, viewH / 2, Math.max(viewW, viewH) * 0.7);
    rg.addColorStop(0, 'rgba(120,0,0,0)');
    rg.addColorStop(1, 'rgba(120,0,0,' + game.pulse * 0.5 + ')');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, viewW, viewH);
  }

  // Death flash + message.
  if (game.state === 'dead') {
    var da = Math.max(0, 0.6 - game.stateT * 0.5);
    ctx.fillStyle = 'rgba(150, 20, 20, ' + da + ')';
    ctx.fillRect(0, 0, viewW, viewH);
    ctx.fillStyle = 'rgba(255, 200, 200, 0.9)';
    ctx.font = '28px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('它找到你了。', viewW / 2, viewH / 2);
  }

  if (game.state === 'clear') {
    ctx.fillStyle = 'rgba(255, 220, 150, ' + Math.min(1, game.stateT * 2) + ')';
    ctx.font = '28px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('你找到出口了。', viewW / 2, viewH / 2);
  }

  // HUD：顶留 TOP_PAD，避开状态栏与宿主按钮。
  ctx.fillStyle = 'rgba(180, 210, 235, 0.55)';
  ctx.font = '14px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('第 ' + (game.level + 1) + '/' + LEVELS.length + ' 关', 16, TOP_PAD + 26);
  if (game.deaths > 0) ctx.fillText('死亡：' + game.deaths, 16, TOP_PAD + 46);
  if (game.shield > 0) ctx.fillText('护盾：' + game.shield, 16, TOP_PAD + (game.deaths > 0 ? 66 : 46));

  // Level hint：移到顶部 HUD 下方，底部留给摇杆与按钮。
  // HUD 行数随死亡/护盾变化，提示行跟着下移，避免与「护盾：N」撞行。
  var hudLines = 1 + (game.deaths > 0 ? 1 : 0) + (game.shield > 0 ? 1 : 0);
  var hintAlpha = clamp(1 - (game.hintT - 5) / 2, 0, 1);
  if (hintAlpha > 0 && game.state === 'playing') {
    ctx.fillStyle = 'rgba(180, 210, 235, ' + hintAlpha * 0.7 + ')';
    ctx.font = '16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(LEVELS[game.level].hint, viewW / 2, TOP_PAD + 26 + (hudLines - 1) * 20 + 32);
  }

  // R pressed once: ask for confirmation before wiping the level.
  if (game.state === 'playing' && now < game.rArmedUntil) {
    ctx.fillStyle = 'rgba(255, 210, 120, 0.85)';
    ctx.font = '15px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('再点一次重开，重新生成洞穴（会丢掉已记住的地图）',
      viewW / 2, TOP_PAD + 84);
  }
}

// Decorative expanding rings for the title screen.
var titleRings = [0, 0.25, 0.5, 0.75];

function renderTitle(now) {
  var cx = viewW / 2, cy = viewH / 2 - 40;
  ctx.globalCompositeOperation = 'lighter';
  for (var i = 0; i < titleRings.length; i++) {
    var t = (now * 0.22 + titleRings[i]) % 1;
    var r = t * Math.min(viewW, viewH) * 0.45;
    ctx.strokeStyle = COLORS.wall + (0.35 * (1 - t)) + ')';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';

  ctx.textAlign = 'center';
  ctx.fillStyle = '#e8f6ff';
  ctx.font = '300 64px system-ui, sans-serif';
  ctx.fillText('E C O', cx, cy);
  ctx.fillStyle = 'rgba(180, 210, 235, 0.7)';
  ctx.font = '16px system-ui, sans-serif';
  ctx.fillText('回声洞穴 · 回声定位游戏', cx, cy + 40);
  ctx.font = '15px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(180, 210, 235, 0.55)';
  ctx.fillText('拖动左下摇杆移动 · 点右侧按钮发声', cx, cy + 100);
  ctx.fillText('找到出口，听声辨位。', cx, cy + 126);
  ctx.fillStyle = 'rgba(255, 210, 120, 0.55)';
  ctx.fillText('宝箱能挡捕食者，一箱挡 3 次。', cx, cy + 152);
  ctx.fillStyle = 'rgba(255, 120, 120, 0.5)';
  ctx.fillText('黑暗里，有东西也在听你。', cx, cy + 178);
  var blink = 0.4 + 0.3 * Math.sin(now * 3);
  ctx.fillStyle = 'rgba(232, 246, 255, ' + blink + ')';
  ctx.fillText('点下方按钮开始', cx, cy + 210);
}

function renderWon() {
  var cx = viewW / 2, cy = viewH / 2;
  var mins = Math.floor(game.time / 60);
  var secs = Math.floor(game.time % 60);
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.exit + '0.95)';
  ctx.font = '300 44px system-ui, sans-serif';
  ctx.fillText('走出黑暗。', cx, cy - 40);
  ctx.fillStyle = 'rgba(180, 210, 235, 0.7)';
  ctx.font = '17px system-ui, sans-serif';
  var secStr = secs < 10 ? '0' + secs : '' + secs;
  ctx.fillText('用时：' + mins + ':' + secStr +
    ' · 死亡：' + game.deaths, cx, cy + 10);
  ctx.fillStyle = 'rgba(232, 246, 255, 0.6)';
  ctx.fillText('点下方按钮再玩一次', cx, cy + 60);
}

// ============================================================================
// Touch controls — 触屏操作
// ============================================================================
// 摇杆：左下 160px 底座，按住拖动；死区 12px，行程 48px；松手回中。
// 发声：右下 96px 圆钮，点按即发声（冷却 0.8s）。
// 重开：右上小按钮，点一次进入确认态，1.5s 内再点才重生成。
// 开始：标题 / 通关画面底部大按钮。
// 摇杆与发声按钮按触点 identifier 分别跟踪，可同时操作（边走边发声）。

var joyBase = document.getElementById('joystick');
var joyKnob = document.getElementById('stick');
var pingBtn = document.getElementById('pingBtn');
var restartBtn = document.getElementById('restartBtn');
var startBtn = document.getElementById('startBtn');

function syncButtons() {
  // 标题与通关画面只留开始按钮；摇杆与发声钮是游玩控件，进游戏才出现。
  if (game.state === 'title') {
    startBtn.textContent = '开始游戏';
    startBtn.classList.remove('hidden');
    restartBtn.classList.add('hidden');
    joyBase.classList.add('hidden');
    pingBtn.classList.add('hidden');
  } else if (game.state === 'won') {
    startBtn.textContent = '再玩一次';
    startBtn.classList.remove('hidden');
    restartBtn.classList.add('hidden');
    joyBase.classList.add('hidden');
    pingBtn.classList.add('hidden');
  } else {
    startBtn.classList.add('hidden');
    restartBtn.classList.remove('hidden');
    joyBase.classList.remove('hidden');
    pingBtn.classList.remove('hidden');
  }
}

function joyCenter() {
  var rect = joyBase.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function joyUpdate(clientX, clientY) {
  var c = joyCenter();
  var dx = clientX - c.x;
  var dy = clientY - c.y;
  var len = Math.hypot(dx, dy);
  if (len < JOY_DEADZONE) {
    joy.x = 0; joy.y = 0;
    joyKnob.style.transform = 'translate(0px, 0px)';
    return;
  }
  var cl = Math.min(len, JOY_MAX_TRAVEL);
  var nx = dx / len, ny = dy / len;
  joy.x = nx * (cl / JOY_MAX_TRAVEL);
  joy.y = ny * (cl / JOY_MAX_TRAVEL);
  joyKnob.style.transform = 'translate(' + (nx * cl) + 'px, ' + (ny * cl) + 'px)';
}

function joyReset() {
  joy.x = 0; joy.y = 0; joy.id = null; joy.mouseId = null;
  joyKnob.style.transform = 'translate(0px, 0px)';
}

function tryPing() {
  AudioSys.ensure();
  if (game.state !== 'playing') return;
  if (game.player.cooldown > 0) return;
  game.player.cooldown = PING_COOLDOWN;
  emitPing(game.player.x, game.player.y);
}

function armRegen() {
  if (game.state !== 'playing') return;
  var t = performance.now() / 1000;
  if (t < game.rArmedUntil) startLevel(game.level);
  else game.rArmedUntil = t + 1.5;
}

joyBase.addEventListener('touchstart', function (e) {
  e.preventDefault();
  AudioSys.ensure();
  for (var i = 0; i < e.changedTouches.length; i++) {
    var t = e.changedTouches[i];
    if (joy.id === null) {
      joy.id = t.identifier;
      joyUpdate(t.clientX, t.clientY);
    }
  }
}, { passive: false });

joyBase.addEventListener('touchmove', function (e) {
  e.preventDefault();
  for (var i = 0; i < e.changedTouches.length; i++) {
    var t = e.changedTouches[i];
    if (t.identifier === joy.id) joyUpdate(t.clientX, t.clientY);
  }
}, { passive: false });

function joyTouchEnd(e) {
  for (var i = 0; i < e.changedTouches.length; i++) {
    if (e.changedTouches[i].identifier === joy.id) joyReset();
  }
}
joyBase.addEventListener('touchend', joyTouchEnd);
joyBase.addEventListener('touchcancel', joyTouchEnd);

// 桌面端也可用鼠标拖摇杆（顺带方便调试）。
joyBase.addEventListener('mousedown', function (e) {
  e.preventDefault();
  AudioSys.ensure();
  joy.mouseId = 'mouse';
  joyUpdate(e.clientX, e.clientY);
});
window.addEventListener('mousemove', function (e) {
  if (joy.mouseId === 'mouse') joyUpdate(e.clientX, e.clientY);
});
window.addEventListener('mouseup', function () {
  if (joy.mouseId === 'mouse') joyReset();
});

pingBtn.addEventListener('touchstart', function (e) {
  e.preventDefault();
  pingBtn.classList.add('pressed');
  tryPing();
}, { passive: false });
pingBtn.addEventListener('touchend', function () {
  pingBtn.classList.remove('pressed');
});
pingBtn.addEventListener('mousedown', function (e) {
  e.preventDefault();
  tryPing();
});

restartBtn.addEventListener('touchstart', function (e) {
  e.preventDefault();
  AudioSys.ensure();
  armRegen();
}, { passive: false });
restartBtn.addEventListener('click', function () {
  AudioSys.ensure();
  armRegen();
});

startBtn.addEventListener('touchstart', function (e) {
  e.preventDefault();
  AudioSys.ensure();
  if (game.state === 'title') {
    game.deaths = 0;
    game.time = 0;
    game.shield = 0;
    startLevel(0);
  } else if (game.state === 'won') {
    setState('title');
  }
}, { passive: false });
startBtn.addEventListener('click', function () {
  AudioSys.ensure();
  if (game.state === 'title') {
    game.deaths = 0;
    game.time = 0;
    game.shield = 0;
    startLevel(0);
  } else if (game.state === 'won') {
    setState('title');
  }
});

// 全屏游戏不滚动：拦截页面级触摸移动。
document.addEventListener('touchmove', function (e) {
  e.preventDefault();
}, { passive: false });

// ============================================================================
// Input & main loop
// ============================================================================

// Normalize a keyboard event to a KeyboardEvent.code-style name, falling back
// to e.key for browsers/synthetic events that don't populate e.code.
var KEY_ALIASES = {
  ' ': 'Space', 'Spacebar': 'Space',
  'w': 'KeyW', 'a': 'KeyA', 's': 'KeyS', 'd': 'KeyD', 'r': 'KeyR',
  'W': 'KeyW', 'A': 'KeyA', 'S': 'KeyS', 'D': 'KeyD', 'R': 'KeyR',
  'ArrowUp': 'ArrowUp', 'ArrowDown': 'ArrowDown',
  'ArrowLeft': 'ArrowLeft', 'ArrowRight': 'ArrowRight',
};
function keyCode(e) { return e.code || KEY_ALIASES[e.key] || ''; }

window.addEventListener('keydown', function (e) {
  // Never fight browser/OS chords (Cmd/Ctrl/Alt combos). macOS also swallows
  // the keyup of a key released while Cmd is held, which would strand it in
  // the pressed set forever.
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  var code = keyCode(e);
  var isModifier = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].indexOf(e.key) !== -1;

  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(code) !== -1) {
    e.preventDefault();
  }
  AudioSys.ensure();

  // Track held keys in every state, so a key pressed during the death or
  // level-clear pause moves you the instant play resumes.
  if (!isModifier) keys[code] = true;

  if (game.state === 'title') {
    if (isModifier || e.repeat) return;
    game.deaths = 0;
    game.time = 0;
    startLevel(0);
    return;
  }
  if (game.state === 'won') {
    if (code === 'KeyR' && !e.repeat) setState('title');
    return;
  }
  if (game.state !== 'playing') return;

  if (code === 'Space' && !e.repeat && game.player.cooldown <= 0) {
    game.player.cooldown = PING_COOLDOWN;
    emitPing(game.player.x, game.player.y);
  }
  // R regenerates the current level — it wipes the memorized map, so it asks
  // for a confirming second press.
  if (code === 'KeyR' && !e.repeat) {
    var t = performance.now() / 1000;
    if (t < game.rArmedUntil) startLevel(game.level);
    else game.rArmedUntil = t + 1.5;
  }
});

window.addEventListener('keyup', function (e) {
  // Releasing a modifier may have eaten other keyups (macOS Cmd behavior):
  // reset the whole set to be safe.
  if (e.key === 'Meta' || e.key === 'Control') keys = {};
  delete keys[keyCode(e)];
});
window.addEventListener('blur', function () { keys = {}; joyReset(); });

syncButtons();

var lastTs = 0;
function frame(ts) {
  // Dragging the window between displays changes devicePixelRatio without
  // firing a resize event; re-apply the backing-store scale when it drifts.
  if (Math.min(window.devicePixelRatio || 1, 1.5) !== appliedDpr) resize();
  var now = ts / 1000;
  var dt = Math.min(0.05, lastTs ? now - lastTs : 0.016);
  lastTs = now;
  update(dt, performance.now() / 1000);
  render(performance.now() / 1000);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
