// Paystreak — a gold mining season. Physics: Rapier2D (vendor/rapier.mjs).
// World units are metres, y points down. A cell of ground breaks into 2 balls of loose dirt; 8 balls = "1 yard".
// vendor/rapier.js is the official @dimforge/rapier2d-compat build bundled to a plain script, so index.html opens straight from disk.
(async () => {
const R = RAPIER;
await R.init();

// ---------- constants
const CS = 0.25, COLS = 560, ROWS = 64, Y0 = -4, WORLD_W = COLS * CS;
const PIT_X = 30, PIT_Y = 6, CLAIM_X = 40, CREEK_X = 6, YARD_X = 24, YARD_Y = 8, RAMP_X = 17.5; // 6..24 is the tailings yard, two metres below the plant floor. A ramp runs down to it from the road along the far wall of the cut and lands behind the heap. // 30..40 is the hard-packed haul road where the machines park
const SEASON_LEN = 390, OZ = 2000, DT = 1 / 60;
// GRAIN: how fine the loose dirt is, in balls per ball of the first build (index.html?grain=1..4 tries another). Ball counts, ball sizes and every rate counted in balls scale with it, so yards, seconds and dollars do not.
const GRAIN = Math.min(4, Math.max(1, Math.round(+new URLSearchParams(location.search).get('grain') || 2))), SQ = Math.sqrt(GRAIN), SP = 0.19 / SQ; // SP: spacing of balls poured side by side
const BPC = 2 * GRAIN, HAND_BPC = 4 * GRAIN, YD = 8 * GRAIN, CH_R = 0.088 / SQ, PEB_R = 0.06 / SQ; // the shovel cuts finer: HAND_BPC balls a cell, so less land goes per swing; a dug cell breaks into BPC balls; YD balls make the "yard" the HUD and the catalog talk in
const T_SOIL = 1, T_GRAVEL = 2, T_HARDPAN = 3, T_FRAC = 4, T_BEDROCK = 5, T_PAD = 6, T_FILL = 7, T_RUBBLE = 8, T_FROST = 9, T_REEF = 10;
const HARD = [0, 1, 1, 2, 3, 9, 9, 1, 2, 3, 9];
// Work an excavator bucket must put into one cell before it breaks, in soil-cells: nothing is off limits but solid bedrock and the haul road, only slow.
const TOUGH = [0, 1, 2, 7, 40, Infinity, Infinity, 0.6, 1.5, 25, 150];
// SOFT ground slumps to 45 degrees and irons flat under tracks. RIPTO: what a ripper shank (or a breaker) turns hard ground into, in place.
const SOFT = [0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0], RIPTO = [0, 0, 0, T_FILL, T_RUBBLE, 0, 0, 0, 0, T_FILL, 0];
const BRKTO = RIPTO.slice(); BRKTO[T_REEF] = T_RUBBLE; // a rock breaker also shatters reef quartz, which no shank can get under
const BRK = [0, 1, 2.2]; // breaker tiers, as a multiple of the excavator's own force
const K_DIRT = 0, K_ROCK = 1, K_PEBBLE = 2, K_TAIL = 3;
const REC = { pan: 0.45, sluice: 0.85 };
// Tailings: the water carries the fines off; TAIL_KEEP of what is washed is gravel that heaps in the yard as ground. The wash water cuts one cell off the top of the heap every TAIL_WASH seconds.
const TAIL_KEEP = 1 / 6, TAIL_WASH = 9;
// The plant is a matter of pace, not of percentages. Balls a second: what the feed rolls pass to the sluice at each sluice tier, what they manage of raw rock, and what a jaw crusher breaks ahead of them.
const FEED = [0, 5 * GRAIN, 14 * GRAIN], ROCK_FEED = 2 * GRAIN, JAW = 30 * GRAIN, FINE_R = 0.045 / SQ, HOP_CAP = 440 * GRAIN; // HOP_CAP: balls the hopper takes before a truck holds the rest of its load. ponytail: rolls and jaw pass one piece a tick at most, so no rate here can beat 60 a second; batch them if GRAIN goes past 4
// The deed ends the lease and nothing more. The game ends at retirement: cash, the deed and gear at half price, less the bank, must reach RETIRE; the rest is the score.
const DEED = 30000, RETIRE = 75000, SAVE_KEY = 'paystreak-save-v2', BEST_KEY = 'paystreak-best';

// collision groups
const TER = 1, CHK = 2, PLY = 4, VEH = 8, PLANT = 16, KIN = 32, STOP = 64, RAMP = 128, RAIL = 256;
const grp = (m, f) => ((m << 16) | f) >>> 0;
const GT = grp(TER, CHK | PLY | VEH), GC = grp(CHK, TER | CHK | VEH | PLANT | KIN), GP = grp(PLY, TER);
const GV = grp(VEH, TER | CHK | RAMP | RAIL), GVC = grp(VEH, TER | RAMP | RAIL), GVT = grp(VEH, TER | CHK | STOP), GPL = grp(PLANT, CHK), GK = grp(KIN, CHK), GS = grp(STOP, VEH);
const QP = grp(PLY, TER | RAMP), QP0 = grp(PLY, TER), QV = grp(VEH, TER | CHK | RAMP), QVC = grp(VEH, TER | RAMP); // boots find the ground itself; loose dirt is waded through, not stood on

// ---------- util
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const rand = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a);
const $ = id => document.getElementById(id);
const money = v => (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString();
const ozs = v => (v / OZ).toFixed(3) + ' oz';
function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ---------- audio (all synthesized)
let AC = null, master = null, engine = null, noiseBuf = null;
function audioInit() {
  if (AC) return;
  try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
  master = AC.createGain(); master.gain.value = 0.5; master.connect(AC.destination);
  const o = AC.createOscillator(), g = AC.createGain(), f = AC.createBiquadFilter();
  o.type = 'sawtooth'; o.frequency.value = 50; f.type = 'lowpass'; f.frequency.value = 240; g.gain.value = 0;
  o.connect(f); f.connect(g); g.connect(master); o.start(); engine = { o, g };
  noiseBuf = AC.createBuffer(1, AC.sampleRate * 0.5, AC.sampleRate);
  const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
}
function tone(freq, dur = 0.1, type = 'sine', vol = 0.15, slide = 0, delay = 0) {
  if (!AC) return;
  const t = AC.currentTime + delay, o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}
function noise(dur = 0.1, vol = 0.2, fq = 800, q = 1) {
  if (!AC) return;
  const t = AC.currentTime, s = AC.createBufferSource(), g = AC.createGain(), f = AC.createBiquadFilter();
  s.buffer = noiseBuf; f.type = 'bandpass'; f.frequency.value = fq; f.Q.value = q;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f); f.connect(g); g.connect(master); s.start(t, Math.random() * 0.3, dur + 0.05);
}
const SFX = {
  dig: () => noise(0.09, 0.25, 420 + rand(300), 0.8),
  clink: () => { tone(1800 + rand(400), 0.06, 'square', 0.05); noise(0.04, 0.1, 3000, 2); },
  drop: () => noise(0.05, 0.07, 280, 0.7),
  gold: (v = 1) => { const f = 880 * Math.pow(2, clamp(Math.log2(1 + v) / 6, 0, 1)); tone(f, 0.18, 'triangle', 0.13); tone(f * 1.5, 0.25, 'sine', 0.09, 0, 0.06); },
  nugget: () => [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.3, 'triangle', 0.13, 0, i * 0.08)),
  jump: () => tone(220, 0.1, 'sine', 0.05, 1.8),
  buy: () => { tone(523, 0.1, 'square', 0.06); tone(784, 0.2, 'square', 0.06, 0, 0.09); },
  slam: () => { noise(0.22, 0.4, 110, 0.7); tone(58, 0.2, 'sine', 0.3, 0.5); },
  groan: () => tone(70 + rand(12), 0.16, 'sawtooth', 0.045, 0.85),
  crunch: () => noise(0.12, 0.2, 160 + rand(120), 0.6),
  beep: f => tone(f, 0.05, 'square', 0.035),
  err: () => tone(140, 0.15, 'sawtooth', 0.07),
  splash: () => noise(0.15, 0.06, 1500, 0.5),
  horn: () => { tone(196, 0.6, 'sawtooth', 0.09); tone(247, 0.6, 'sawtooth', 0.09); },
  sample: () => { noise(0.5, 0.08, 1200, 0.4); },
  jet: () => noise(0.22, 0.05, 2200, 0.6),
};
const sfxAt = {};
function sfx(n, a, gap = 0) { if (!AC) return; const now = performance.now(); if (gap && now - (sfxAt[n] || 0) < gap) return; sfxAt[n] = now; SFX[n](a); }

// ---------- game state
const S = {
  seed: (Math.random() * 1e9) | 0, season: 1, cash: 0, mode: 'title', deed: false,
  up: { discover: 0, dig: 0, bucket: 0, force: 0, breaker: 0, land: 0, haul: 0, dozer: 0, ripper: 0, monitor: 0, crush: 0, sluice: 0, shake: 0 },
  gold: 0, conc: 0, tail: 0, t: SEASON_LEN, price: OZ, flags: [], det: 0, time: 0, loan: 0, int: 0, intN: 0,
  stats: { dug: 0, panned: 0, samples: 0, career: 0 }, tips: {},
};
// The claim is three tracts. The first is easy ground. Of the other two, leased later, one lies flat (frozen muck over wide pay: dozer and ripper ground)
// and one stands on end (quartz reefs through the gravel: rock breaker ground). Which comes second is the luck of the claim.
const TRACT_END = [72, 106, WORLD_W];
const TRACTS = { frost: { n: 'Frozen Bench', d: 'A blanket of frozen muck over wide, rich gravel. It lies flat: ground for a dozer and ripper.' }, reef: { n: 'Reef Ground', d: 'Quartz reefs stand on end through the gravel, gold in them and banked against them. Ground for a rock breaker.' } };
const tractKinds = () => (S.seed >> 3) & 1 ? ['reef', 'frost'] : ['frost', 'reef'];
let lockCol = COLS; // first column of ground not yet leased
function offClaim() { if (S.time - (S.nagT || -9) > 5) { S.nagT = S.time; toast('Not your ground yet. Lease the next tract in the catalog (<kbd>B</kbd>).'); sfx('err', 0, 500); } }
// The bank lends against the claim at any time (catalog, B). LOAN_RATE is added to the balance every 30 days, four marks a season;
// at freeze-up the season's interest plus LOAN_MIN of the balance must be paid. S.int: interest added this season, S.intN: marks passed.
const LOAN_RATE = 0.03, LOAN_MIN = 0.1, LOAN_STEP = 1000;
const creditFor = n => 5000 + 2000 * (n - 1);
function accrue() { S.intN++; if (S.loan <= 0) return; const i = S.loan * LOAN_RATE; S.loan += i; S.int += i; if (S.intN < 4) toast('Day ' + S.intN * 30 + '. The bank adds <b>' + money(i) + '</b> interest. You owe ' + money(S.loan) + '.'); }
// what the bank will want at freeze-up, counting the interest marks still to come
function loanDue() { const bal = S.loan * Math.pow(1 + LOAN_RATE, 4 - S.intN), int = S.int + bal - S.loan; return Math.min(bal, int + (bal - int) * LOAN_MIN); }
// Every new claim is one of three kinds of ground, so the prospecting plays differently each run. sp/sr: shallow pay and reach, dp: deep pay.
const CLAIMS = [
  { n: 'Bench ground', d: 'the pay lies shallow and wide, thin on bedrock', sp: 1.5, sr: 1.3, dp: 0.6 },
  { n: 'Deep channel', d: 'thin colour on top, fat pay down on bedrock', sp: 0.7, sr: 1, dp: 1.5 },
  { n: 'Pocket ground', d: 'small rich pockets with barren ground between', sp: 2.4, sr: 0.5, dp: 1 }];
const claim = () => CLAIMS[S.seed % 3];
const leaseFor = n => Math.round(300 * Math.pow(1.3, n - 1) / 50) * 50;
const saleMult = () => S.price / OZ;

// ---------- terrain grid
const typ = new Uint8Array(COLS * ROWS), gold = new Float32Array(COLS * ROWS), known = new Uint8Array(COLS * ROWS), dmg = new Float32Array(COLS * ROWS); // dmg: bucket work already sunk into a cell
const surf0 = new Int16Array(COLS);
const solid = (c, r) => c < 0 || c >= COLS || r >= ROWS ? true : r < 0 ? false : typ[r * COLS + c] !== 0;
const colOf = x => Math.floor(x / CS), rowOf = y => Math.floor((y - Y0) / CS);
const solidAt = (x, y) => solid(colOf(x), rowOf(y));
function hash(a, b, k) { let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(k + 1, 2147483647) + S.seed) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, k) { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return lerp(hash(i, k, 77), hash(i + 1, k, 77), u); }
const fbm = (x, k) => vnoise(x, k) * 0.6 + vnoise(x * 2.3, k + 7) * 0.3 + vnoise(x * 5.1, k + 13) * 0.1;
function surfY(x) {
  if (x < CREEK_X) return YARD_Y + 1;
  if (x < YARD_X) return YARD_Y;
  if (x < PIT_X) return PIT_Y;
  if (x < CLAIM_X + 2) return 0;
  const blend = Math.min(1, (x - CLAIM_X - 2) / 8);
  return Math.round((fbm(x / 22, 1) - 0.5) * 2.4 * blend / CS) * CS;
}
function genWorld() {
  const rnd = mulberry(S.seed), blobs = [], K = claim();
  // Deposits are compact lenses with barren ground between them, so prospecting decides the season.
  blobs.push({ x: CLAIM_X + 5 + rnd() * 4, y: 1.1, rx: 4.2, ry: 1.3, p: 30 }); // starter pay, showing colour at the surface
  for (let i = 0; i < 10; i++) blobs.push({ x: 55 + i * 8.5 + rnd() * 7 - 3.5, y: 1.3 + rnd() * 1.5, rx: (2.5 + rnd() * 2.5) * K.sr, ry: 0.8 + rnd() * 0.6, p: (12 + rnd() * 14) * K.sp });
  for (const b of blobs) b.y += surfY(b.x);
  for (let i = 0; i < 7; i++) blobs.push({ x: 48 + i * 13 + rnd() * 10 - 5, y: 4.6 + rnd() * 2.2, rx: 3 + rnd() * 3, ry: 1 + rnd() * 0.9, p: (55 + rnd() * 65) * K.dp });
  let total = 0;
  for (let c = 0; c < COLS; c++) {
    const x = (c + 0.5) * CS, sy = surfY(x), hy = sy + 2.6 + (fbm(x / 15, 2) - 0.5) * 1.6, by = 8.6 + (fbm(x / 18, 3) - 0.5) * 3.2;
    surf0[c] = Math.round((sy - Y0) / CS);
    for (let r = 0; r < ROWS; r++) {
      const y = Y0 + (r + 0.5) * CS, i = r * COLS + c;
      if (y < sy) { typ[i] = 0; gold[i] = 0; continue; }
      if (x < CLAIM_X) { typ[i] = T_PAD; gold[i] = 0; continue; }
      let t = y < sy + 0.75 ? T_SOIL : y < hy ? T_GRAVEL : y < by ? T_HARDPAN : y < by + 1.25 ? T_FRAC : T_BEDROCK;
      if (r >= ROWS - 2) t = T_BEDROCK;
      let g = [0, 0.03, 0.12, 0.25, 0.5, 0][t];
      if (t !== T_BEDROCK) {
        for (const b of blobs) { const dx = (x - b.x) / b.rx, dy = (y - b.y) / b.ry, q = dx * dx + dy * dy; if (q < 1) g += b.p * Math.pow(1 - q, 1.5); }
        const db = y - by;
        if (db > -1.25 && db < 1.25) { const k = Math.max(0, fbm(x / 7, 5) - 0.36) / 0.64; g += 230 * K.dp * k * k * (1 - Math.abs(db) / 1.6); }
        g *= 0.55 + 0.9 * hash(c, r, 3);
      }
      typ[i] = t; gold[i] = g; total += g;
    }
  }
  const kinds = tractKinds();
  for (let k = 0; k < 2; k++) {
    const x0 = TRACT_END[k], x1 = TRACT_END[k + 1];
    if (kinds[k] === 'frost') for (let c = colOf(x0); c < colOf(x1); c++) {
      // frozen muck from the grass down, barren; under it two metres of the best wide pay on the claim
      const x = (c + 0.5) * CS, th = Math.round((1 + fbm(x / 9, 21)) * Math.min(1, (x - x0) / 3, (x1 - x) / 3) / CS);
      for (let q = 0; q < th + 8; q++) {
        const r = surf0[c] + q, i = r * COLS + c, t = typ[i]; if (r >= ROWS || t > T_FRAC) break;
        if (q < th) { if (t <= T_HARDPAN) { typ[i] = T_FROST; gold[i] *= 0.2; } } else gold[i] = gold[i] * 3 + 14 * (0.5 + hash(c, r, 9));
      }
    } else for (let x = x0 + 3 + rnd() * 2; x < x1 - 3; x += 4.5 + rnd() * 3) {
      // a reef: a rib of gold-bearing quartz from bedrock to just under the surface, leaning a little, with gold banked against its upstream side
      const w = 0.75 + rnd() * 0.5, lean = (rnd() - 0.5) * 0.5, rich = 22 + rnd() * 22, sr = surf0[colOf(x)];
      for (let r = sr + Math.round((0.5 + rnd() * 1.2) / CS); r < ROWS - 2; r++) {
        const xc = x + lean * (r - sr) * CS, ca = colOf(xc - w / 2), cz = colOf(xc + w / 2);
        if (typ[r * COLS + ca] === T_BEDROCK) break;
        for (let c = colOf(xc - w / 2 - 1.5); c <= cz; c++) {
          if (c < colOf(x0) || c >= COLS) continue;
          const i = r * COLS + c, t = typ[i]; if (!t || t === T_BEDROCK) continue;
          if (c >= ca) { typ[i] = T_REEF; gold[i] = rich * (0.4 + 1.2 * hash(c, r, 11)); } else if (t !== T_REEF) gold[i] = gold[i] * 2 + 5 * hash(c, r, 12);
        }
      }
    }
  }
  S.groundTotal = gold.reduce((a, b) => a + b, 0);
}

// ---------- physics world + terrain colliders
// The grid stays the truth for digging. What you see and stand on is its smoothed outline:
// marching squares over a 1-2-1 blurred copy of the grid, one convex collider per boundary square.
const world = new R.World({ x: 0, y: 22 });
world.timestep = DT;
const DENW = COLS + 2, den = new Uint8Array(DENW * (ROWS + 2)), ISO = 7.5; // den: solid neighbours in sixteenths; 7.5 can never tie
const DW = COLS + 1, dualCol = new Array(DW * (ROWS + 1)), dualSig = new Int32Array(DW * (ROWS + 1));
const colDirty = new Set(), dirty = new Set(), QX = [0, 1, 1, 0], QY = [0, 0, 1, 1];
const D = (c, r) => den[(r + 1) * DENW + c + 1];
function calcDen(c, r) { let s = 0; for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (solid(c + dc, r + dr)) s += (dc ? 1 : 2) * (dr ? 1 : 2); den[(r + 1) * DENW + c + 1] = s; }
// corners of square (i, j) are the centres of cells (i, j) .. (i+1, j+1); returns how many are inside the ground
const dualState = (i, j) => j < -1 ? 0 : i < -1 || i >= COLS || j >= ROWS ? 4 : (D(i, j) > ISO) + (D(i + 1, j) > ISO) + (D(i + 1, j + 1) > ISO) + (D(i, j + 1) > ISO);
// the same blurred field sampled anywhere: above ISO is inside the ground
function field(x, y) {
  const u = x / CS - 0.5, v = (y - Y0) / CS - 0.5, i = clamp(Math.floor(u), -1, COLS - 1), j = Math.floor(v);
  if (j < -1) return 0; if (j >= ROWS) return 16;
  const fx = clamp(u - i, 0, 1), fy = v - j;
  return lerp(lerp(D(i, j), D(i + 1, j), fx), lerp(D(i, j + 1), D(i + 1, j + 1), fx), fy);
}
// outline of the solid part of a square as x, y, onSurface triples in cell units
function dualPts(i, j) {
  const v = [D(i, j), D(i + 1, j), D(i + 1, j + 1), D(i, j + 1)], out = [];
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) & 3, a = v[k], b = v[n], x = i + 0.5 + QX[k], y = j + 0.5 + QY[k];
    if (a > ISO) out.push(x, y, 0);
    if ((a > ISO) !== (b > ISO)) { const t = (ISO - a) / (b - a); out.push(x + (QX[n] - QX[k]) * t, y + (QY[n] - QY[k]) * t, 1); }
  }
  return out;
}
function refreshDual(i, j) {
  const k = (j + 1) * DW + i + 1, n = dualState(i, j);
  let sig = 0;
  if (n === 4) { for (let dj = -1; dj <= 1 && !sig; dj++) for (let di = -1; di <= 1; di++) if (dualState(i + di, j + dj) < 4) { sig = 1; break; } } // buried squares need no collider, only the layer under the surface
  else if (n) sig = 2 + D(i, j) + D(i + 1, j) * 17 + D(i + 1, j + 1) * 289 + D(i, j + 1) * 4913;
  if (sig === dualSig[k]) return;
  if (dualCol[k]) { world.removeCollider(dualCol[k], true); dualCol[k] = null; }
  dualSig[k] = sig;
  if (!sig) return;
  let desc;
  if (sig === 1) desc = R.ColliderDesc.cuboid(CS / 2, CS / 2).setTranslation((i + 1) * CS, Y0 + (j + 1) * CS);
  else { const p = dualPts(i, j), f = new Float32Array(p.length / 3 * 2); for (let q = 0; q < f.length / 2; q++) { f[q * 2] = p[q * 3] * CS; f[q * 2 + 1] = Y0 + p[q * 3 + 1] * CS; } desc = R.ColliderDesc.convexHull(f); }
  if (desc) dualCol[k] = world.createCollider(desc.setFriction(0.9).setCollisionGroups(GT));
}
function flushCols() { if (!colDirty.size) return; for (const k of colDirty) refreshDual(k % DW - 1, ((k / DW) | 0) - 1); colDirty.clear(); }
function initCols() {
  for (let r = -1; r <= ROWS; r++) for (let c = -1; c <= COLS; c++) calcDen(c, r);
  for (let j = -1; j < ROWS; j++) for (let i = -1; i < COLS; i++) refreshDual(i, j);
}
function setCell(c, r, t, g) {
  const i = r * COLS + c, flip = (typ[i] !== 0) !== (t !== 0); typ[i] = t; gold[i] = g; dmg[i] = 0;
  if (flip) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) calcDen(c + dc, r + dr);
  for (let dj = -3; dj <= 2; dj++) for (let di = -3; di <= 2; di++) {
    const a = c + di, b = r + dj; if (a < -1 || a >= COLS || b < -1 || b >= ROWS) continue;
    const k = (b + 1) * DW + a + 1; if (flip) colDirty.add(k); if (di >= -2 && di <= 1 && dj >= -2 && dj <= 1) dirty.add(k);
  }
}
// repaint the four squares a cell touches (its look changed, its shape did not)
function markCell(c, r) { for (let q = 0; q < 4; q++) dirty.add((r - QY[q] + 1) * DW + c - QX[q] + 1); }

// ---------- terrain texture: TP texels per cell, painted one marching square at a time.
// The look is a screen-printed poster: flat inks, hard edges, and a print pattern for every ground, so strata read by value and texture and not by hue alone.
const TP = 16, PT = 256;
const tex = document.createElement('canvas'); tex.width = COLS * TP; tex.height = ROWS * TP;
const tx = tex.getContext('2d');
const back = document.createElement('canvas'); back.width = COLS * 4; back.height = ROWS * 4;
const MPAT = [null]; // one wrapping tile per ground type
{
  const mk = (base, draw) => {
    const cv = document.createElement('canvas'); cv.width = cv.height = PT; const g = cv.getContext('2d'), rnd = mulberry(MPAT.length * 7919), R = (a, b) => a + rnd() * (b - a), pick = a => a[(rnd() * a.length) | 0];
    g.fillStyle = base; g.fillRect(0, 0, PT, PT); g.lineCap = 'round';
    // every mark is stamped nine times so the tile wraps
    const stamp = fn => { for (let ox = -PT; ox <= PT; ox += PT) for (let oy = -PT; oy <= PT; oy += PT) { g.save(); g.translate(ox, oy); fn(); g.restore(); } };
    const blob = (n, r0, r1, flat, cols, sh) => { for (let k = 0; k < n; k++) { const x = R(0, PT), y = R(0, PT), r = R(r0, r1), a = R(-0.5, 0.5), c = pick(cols); stamp(() => { if (sh) { g.fillStyle = sh; g.beginPath(); g.ellipse(x + 1.6, y + 1.6, r, r * flat, a, 0, 6.3); g.fill(); } g.fillStyle = c; g.beginPath(); g.ellipse(x, y, r, r * flat, a, 0, 6.3); g.fill(); }); } };
    const dash = (n, l0, l1, w, cols, ang, wob) => { for (let k = 0; k < n; k++) { const x = R(0, PT), y = R(0, PT), l = R(l0, l1), a = ang + R(-wob, wob), c = pick(cols); stamp(() => { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l / 2 + R(-3, 3) * 0, y + Math.sin(a) * l / 2 + w, x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); }); } };
    const shard = (n, r0, r1, cols) => { for (let k = 0; k < n; k++) { const x = R(0, PT), y = R(0, PT), r = R(r0, r1), a0 = R(0, 6.3), m = 3 + ((rnd() * 2) | 0), c = pick(cols), pts = []; for (let q = 0; q < m; q++) { const a = a0 + q * 6.283 / m + R(-0.4, 0.4), rr = r * R(0.6, 1); pts.push(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } stamp(() => { g.fillStyle = c; g.beginPath(); for (let q = 0; q < m; q++) g.lineTo(pts[q * 2], pts[q * 2 + 1]); g.fill(); }); } };
    draw({ g, R, stamp, blob, dash, shard }); MPAT.push(tx.createPattern(cv, 'repeat'));
  };
  mk('#3f2d20', p => { p.blob(90, 2, 4, 0.6, ['#52392a', '#33241a']); p.dash(16, 12, 24, 1.5, ['#6a4f38'], 1.2, 0.9); p.blob(8, 2, 3, 0.8, ['#7d6a55']); });                                   // topsoil: dark, rooty
  mk('#a58a62', p => { p.blob(120, 1.5, 3, 0.8, ['#86704e', '#c2ab84']); p.blob(70, 4, 10, 0.7, ['#bda888', '#8d8f8a', '#c9b99c', '#7f7460', '#b39a72'], '#7a6648'); });                                     // pay gravel: river cobbles
  mk('#6f4033', p => { p.dash(70, 24, 80, 2.5, ['#56302a', '#5e352c'], 0, 0.06); p.dash(24, 16, 40, 1.5, ['#875445'], 0, 0.06); p.shard(16, 2.5, 4, ['#93685a']); });                               // hardpan: tight bedding
  mk('#5e6b78', p => {                                                                                                                                                                      // fractured bedrock: a net of cracks
    const N = 5, C = PT / N, P = []; for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) P.push([a * C + p.R(-16, 16), b * C + p.R(-16, 16)]);
    const at = (a, b) => { const q = P[((a + N) % N) * N + (b + N) % N]; return [q[0] + Math.floor(a / N) * PT, q[1] + Math.floor(b / N) * PT]; };
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) if ((a * 3 + b * 5) % 4 === 0) { const q = [at(a, b), at(a + 1, b), at(a + 1, b + 1), at(a, b + 1)]; p.stamp(() => { p.g.fillStyle = (a + b) % 2 ? '#56626e' : '#687684'; p.g.beginPath(); for (const v of q) p.g.lineTo(v[0], v[1]); p.g.fill(); }); }
    for (const [ox, oy, col, w] of [[1.5, 1.5, '#7a8896', 1.5], [0, 0, '#333d48', 2.5]]) for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) { const o = at(a, b), r = at(a + 1, b), d = at(a, b + 1), j1 = [p.R(-7, 7), p.R(-7, 7)], j2 = [p.R(-7, 7), p.R(-7, 7)]; p.stamp(() => { p.g.strokeStyle = col; p.g.lineWidth = w; p.g.lineJoin = 'round'; p.g.beginPath(); p.g.moveTo(r[0] + ox, r[1] + oy); p.g.lineTo((o[0] + r[0]) / 2 + j1[0] + ox, (o[1] + r[1]) / 2 + j1[1] + oy); p.g.lineTo(o[0] + ox, o[1] + oy); p.g.lineTo((o[0] + d[0]) / 2 + j2[0] + ox, (o[1] + d[1]) / 2 + j2[1] + oy); p.g.lineTo(d[0] + ox, d[1] + oy); p.g.stroke(); }); }
  });
  mk('#2f3944', p => { p.dash(9, 90, 200, 2.5, ['#222a33'], 0.45, 0.05); p.dash(9, 40, 90, 1.5, ['#3d4958'], 0.45, 0.05); p.blob(30, 1, 2, 1, ['#3a4553']); });                                   // solid bedrock: long joints
  mk('#5f574e', p => { p.blob(150, 1.2, 2.6, 0.8, ['#6f665c', '#4f4840']); p.dash(14, 10, 26, 1.5, ['#544c44'], 0, 0.05); });                                                                  // haul road
  mk('#72553a', p => { p.blob(60, 4, 9, 0.65, ['#5f4630', '#826344']); p.blob(80, 1.5, 2.5, 0.9, ['#523c28', '#8f704d']); });                                                                  // loose fill: clods, no bedding
  mk('#666a6f', p => { p.shard(120, 4, 10, ['#9a9da0', '#878a8e', '#aeb1b3', '#7b7e83']); });                                                                                                  // rubble: shards
  mk('#3b454c', p => { p.dash(26, 14, 40, 1.5, ['#2e373d'], 0, 0.05); p.blob(12, 6, 13, 0.13, ['#86a8b0']); for (let k = 0; k < 16; k++) { const x = p.R(0, PT), y = p.R(0, PT), d = p.R(-3, 3), l = p.R(16, 40); p.stamp(() => { p.g.fillStyle = k % 3 ? '#9cc0c8' : '#b9d6db'; p.g.beginPath(); p.g.moveTo(x - 3, y); p.g.lineTo(x + 3, y); p.g.lineTo(x + d, y + l); p.g.fill(); }); } p.blob(40, 1, 1.6, 1, ['#aecbd1']); });                                    // frozen muck: ice lenses
  mk('#d2cab8', p => { p.shard(34, 6, 14, ['#dfd8c8', '#c5bcaa']); p.blob(10, 5, 11, 0.5, ['rgba(190,128,70,.5)']); p.dash(14, 30, 80, 2, ['#a89f8e'], 1.1, 0.5); p.dash(8, 20, 50, 1.5, ['#938a7a'], 0.3, 0.3); }); // quartz reef: veins and rust
  mk('#8f9092', p => { p.blob(110, 1.5, 3, 0.8, ['#7b7d80', '#a9aaab']); p.blob(60, 4, 9, 0.7, ['#b4b3ae', '#85888c', '#c2c0b8', '#74777b'], '#66696d'); });                                                        // tailings: washed gravel, no colour left in it
}
const tAt = (c, r) => { const t = r < 0 ? 0 : r >= ROWS ? T_BEDROCK : typ[r * COLS + clamp(c, 0, COLS - 1)]; return t === T_FILL && c < PIT_X / CS ? 11 : t; }; // 11: loose ground lying in the cut is tailings, and is drawn as such
const mw = new Float32Array(48), mf = [0, 0, 0, 0];
// fill one square with its ground. Where grounds meet, each takes the part where it holds the majority of the blurred grid, so contacts run as smooth as the surface does.
function paintTile(i, j, x0, y0) {
  let one = 0, mixed = false;
  for (let b = j - 1; b <= j + 2 && !mixed; b++) for (let a = i - 1; a <= i + 2; a++) { const t = tAt(a, b); if (t && t !== one) { if (one) { mixed = true; break; } one = t; } }
  if (!mixed) { tx.fillStyle = MPAT[one || T_SOIL]; tx.fillRect(x0, y0, TP, TP); return; }
  mw.fill(0);
  for (let k = 0; k < 4; k++) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) mw[k * 12 + tAt(i + QX[k] + dc, j + QY[k] + dr)] += (dc ? 1 : 2) * (dr ? 1 : 2);
  let dom = 1, best = -1;
  for (let m = 1; m < 12; m++) { const s = mw[m] + mw[12 + m] + mw[24 + m] + mw[36 + m]; if (s > best) { best = s; dom = m; } }
  tx.fillStyle = MPAT[dom]; tx.fillRect(x0, y0, TP, TP);
  for (let m = 1; m < 12; m++) {
    if (m === dom) continue;
    let any = false; for (let k = 0; k < 4; k++) { mf[k] = mw[k * 12 + m] - (16 - mw[k * 12]) / 2; if (mf[k] > 0) any = true; }
    if (!any) continue;
    const cut = []; tx.beginPath();
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) & 3, a = mf[k], b = mf[n], x = x0 + QX[k] * TP, y = y0 + QY[k] * TP;
      if (a > 0) tx.lineTo(x, y);
      if ((a > 0) !== (b > 0)) { const t = a / (a - b), px = x + (QX[n] - QX[k]) * TP * t, py = y + (QY[n] - QY[k]) * TP * t; tx.lineTo(px, py); cut.push(px, py); }
    }
    tx.closePath(); tx.fillStyle = MPAT[m]; tx.fill();
    if (cut.length === 4) { tx.strokeStyle = 'rgba(30,20,14,.32)'; tx.lineWidth = 1.5; tx.beginPath(); tx.moveTo(cut[0], cut[1]); tx.lineTo(cut[2], cut[3]); tx.stroke(); }
  }
}
// gold showing in one cell: every fleck carries its own dark rim, so it reads on gravel and on quartz alike
function cellDetail(c, r) {
  if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return;
  const i = r * COLS + c; if (!typ[i]) return;
  if (!(known[i] || !solid(c, r - 1) || !solid(c, r + 1) || !solid(c - 1, r) || !solid(c + 1, r))) return;
  const g = gold[i], n = g < 0.8 ? 0 : Math.min(5, 1 + Math.floor(Math.log2(g / 0.8) / 1.5));
  for (let k = 0; k < n; k++) {
    const s = k % 3 === 2 ? 5 : 4, x = c * TP + 1 + ((hash(c, r, 10 + k) * (TP - s - 2)) | 0), y = r * TP + 1 + ((hash(c, r, 30 + k) * (TP - s - 2)) | 0);
    const h = s / 2; tx.fillStyle = '#4a2f00'; tx.beginPath(); tx.arc(x + h, y + h, h + 1.2, 0, 6.2832); tx.fill(); tx.fillStyle = '#ffd23f'; tx.beginPath(); tx.arc(x + h, y + h, h + 0.2, 0, 6.2832); tx.fill();
    if (s === 5) { tx.fillStyle = '#fff6c2'; tx.fillRect(x + 1, y + 1, 2, 2); }
  }
}
function drawDual(i, j) {
  const x0 = (i + 0.5) * TP, y0 = (j + 0.5) * TP; tx.clearRect(x0, y0, TP, TP);
  const p = dualPts(i, j), n = p.length / 3; if (!n) return;
  tx.save(); tx.beginPath(); for (let q = 0; q < n; q++) tx.lineTo(p[q * 3] * TP, p[q * 3 + 1] * TP); tx.closePath(); tx.clip();
  paintTile(i, j, x0, y0);
  for (let q = 0; q < 4; q++) cellDetail(i + QX[q], j + QY[q]);
  // the surface line, lit from the upper left: grass on undisturbed topsoil, a pale edge on faces that catch the light, ink on the rest
  for (let q = 0; q < n; q++) {
    const e = (q + 1) % n; if (!p[q * 3 + 2] || !p[e * 3 + 2]) continue;
    const ax = p[q * 3], ay = p[q * 3 + 1], bx = p[e * 3], by = p[e * 3 + 1], len = Math.hypot(bx - ax, by - ay) || 1, up = bx - ax > 0.5 * len, lit = (bx - ax - by + ay) / len > 0.5;
    const c = clamp(Math.floor((ax + bx) / 2), 0, COLS - 1), r = clamp(Math.floor((ay + by) / 2 + 0.6), 0, ROWS - 1), grass = up && typ[r * COLS + c] === T_SOIL && r <= surf0[c] + 1;
    tx.strokeStyle = grass ? '#6d8c3f' : lit ? 'rgba(255,238,205,.42)' : 'rgba(24,16,10,.6)'; tx.lineWidth = TP * (grass ? 0.8 : lit ? 0.24 : 0.36);
    tx.beginPath(); tx.moveTo(ax * TP, ay * TP); tx.lineTo(bx * TP, by * TP); tx.stroke();
  }
  tx.restore();
}
function drawAllTerrain() {
  tx.clearRect(0, 0, tex.width, tex.height);
  for (let j = -1; j < ROWS; j++) for (let i = -1; i < COLS; i++) drawDual(i, j);
  // the wall behind a dig: flat bands, darker with depth
  const b = back.getContext('2d'), top = c => { let s = 0; for (let d = -2; d <= 2; d++) s += surf0[clamp(c + d, 0, COLS - 1)]; return s / 5 + 1.3; };
  b.clearRect(0, 0, back.width, back.height);
  ['#2c3037', '#272b32', '#22262d', '#1e2228', '#1a1d23'].forEach((col, k) => {
    b.fillStyle = col; b.beginPath(); b.moveTo(0, back.height);
    for (let c = 0; c < COLS; c++) b.lineTo((c + 0.5) * 4, (top(c) + k * (7 + 3 * fbm(c / 30, 40 + k))) * 4);
    b.lineTo(back.width, back.height); b.fill();
  });
  dirty.clear();
}
function flushDirty() { if (!dirty.size) return; for (const k of dirty) drawDual(k % DW - 1, ((k / DW) | 0) - 1); dirty.clear(); }

// ---------- chunks (loose material)
const chunks = [];
function spawnChunk(x, y, rec, vx = 0, vy = 0) {
  const r = rec.r || (rec.kind === K_PEBBLE ? PEB_R : CH_R);
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y).setLinvel(vx, vy).setAngularDamping(1.6).setLinearDamping(0.05).setCcdEnabled(true));
  world.createCollider(R.ColliderDesc.ball(r).setDensity(rec.kind === K_ROCK ? 2.6 : 2).setFriction(0.7).setRestitution(0.03).setCollisionGroups(GC), b);
  const ch = { b, r, gold: rec.gold, kind: rec.kind, v: rec.v || 1 / BPC, shade: (Math.random() * 3) | 0, x, y, relS: 0, done: false, fade: 0, rest: 0, lock: false };
  chunks.push(ch); return ch;
}
function killChunk(i) { world.removeRigidBody(chunks[i].b); chunks[i] = chunks[chunks.length - 1]; chunks.pop(); }
function wakeNear(x, y, rad) { for (const ch of chunks) if (Math.abs(ch.x - x) < rad && Math.abs(ch.y - y) < rad) ch.b.wakeUp(); }

const collapseQ = [];
function queueCollapse(c, r, dt = rand(0.06, 0.22)) { if (r >= 0 && c >= 0 && c < COLS) collapseQ.push({ c, r, t: S.time + dt }); }
// a cell went away: the one above may fall, the ones beside it may now stand too steep
function queueNear(c, r) { queueCollapse(c, r - 1); for (const d of [-1, 1]) { queueCollapse(c + d, r); queueCollapse(c + d, r - 1); } }
// one cell out of the ground, as bpc balls (each 1/bpc of a cell) handed to emit()
function breakCell(c, r, emit, bpc) {
  const i = r * COLS + c, rec = { gold: gold[i] / bpc, kind: HARD[typ[i]] >= 2 ? K_ROCK : K_DIRT, v: 1 / bpc }, cx = (c + 0.5) * CS, cy = Y0 + (r + 0.5) * CS;
  setCell(c, r, 0, 0); queueNear(c, r);
  for (let k = 0; k < bpc; k++) emit({ ...rec }, cx + (k - (bpc - 1) / 2) * 0.12, cy);
}
// Remove every diggable cell in a disc; each breaks into bpc balls (each 1/bpc of a cell) handed to emit(). room() false = the bucket is full, treat cells as blocked.
function digCircle(x, y, rad, power, emit, room, bpc = BPC) {
  let dug = 0, blocked = 0;
  const c0 = Math.max(0, colOf(x - rad)), c1 = Math.min(COLS - 1, colOf(x + rad)), r0 = Math.max(0, rowOf(y - rad)), r1 = Math.min(ROWS - 1, rowOf(y + rad));
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    const i = r * COLS + c, t = typ[i]; if (!t) continue;
    const cx = (c + 0.5) * CS, cy = Y0 + (r + 0.5) * CS;
    if ((cx - x) * (cx - x) + (cy - y) * (cy - y) > rad * rad) continue;
    if (c >= lockCol) { offClaim(); continue; }
    if (HARD[t] > power || (room && !room())) { blocked++; continue; }
    breakCell(c, r, emit, bpc); dug++;
  }
  if (dug) { wakeNear(x, y, rad + 1.5); S.stats.dug += dug; }
  return { dug, blocked };
}
// An excavator bucket of v pressing at (x, y): `work` is spent on the cells in its way, nearest to (ox, oy) first, each needing TOUGH of it.
// A wide bucket has more in its way, so the same force advances it slower. Returns cells broken and the toughness of what stopped it (0: nothing did).
function rip(v, x, y, ox, oy, work) {
  const rad = v.br, cells = []; let n = 0, stop = 0;
  for (let r = Math.max(0, rowOf(y - rad)), r1 = Math.min(ROWS - 1, rowOf(y + rad)); r <= r1; r++) for (let c = Math.max(0, colOf(x - rad)), c1 = Math.min(COLS - 1, colOf(x + rad)); c <= c1; c++) {
    if (!typ[r * COLS + c]) continue;
    const cx = (c + 0.5) * CS, cy = Y0 + (r + 0.5) * CS; if ((cx - x) * (cx - x) + (cy - y) * (cy - y) > rad * rad) continue;
    cells.push({ c, r, d: (cx - ox) * (cx - ox) + (cy - oy) * (cy - oy) });
  }
  cells.sort((a, b) => a.d - b.d);
  for (const q of cells) {
    if (q.c >= lockCol) { offClaim(); continue; }
    const i = q.r * COLS + q.c, need = TOUGH[typ[i]] - dmg[i];
    if (need === Infinity) { stop = stop || Infinity; continue; }
    if (v.inv.length + BPC > v.cap) break;
    if (work < need) { dmg[i] += work; stop = TOUGH[typ[i]]; break; }
    work -= need; breakCell(q.c, q.r, v.emit, BPC); n++; if (stop === Infinity) stop = 0;
  }
  if (n) { wakeNear(x, y, rad + 1.5); S.stats.dug += n; }
  return { n, stop };
}
// How deep a disc sits in the ground: every solid cell inside it adds its depth past the rim, so the figure changes smoothly as the disc moves. hardOnly ignores ground loose enough to slump.
function discPen(x, y, rad, hardOnly) {
  let s = 0;
  for (let r = rowOf(y - rad), r1 = rowOf(y + rad); r <= r1; r++) for (let c = colOf(x - rad), c1 = colOf(x + rad); c <= c1; c++) {
    if (!solid(c, r)) continue;
    const d = Math.hypot((c + 0.5) * CS - x, Y0 + (r + 0.5) * CS - y); if (d >= rad) continue;
    if (hardOnly && c >= 0 && c < COLS && r >= 0 && r < ROWS && SOFT[typ[r * COLS + c]]) continue;
    s += rad - d;
  }
  return s;
}
function tickCollapse() {
  for (let k = collapseQ.length - 1; k >= 0; k--) {
    const q = collapseQ[k]; if (q.t > S.time) continue;
    collapseQ[k] = collapseQ[collapseQ.length - 1]; collapseQ.pop();
    const i = q.r * COLS + q.c, t = typ[i], c = q.c, r = q.r;
    const soft = !!SOFT[t];
    if (!soft && t !== T_HARDPAN) continue;
    // soft ground falls if nothing holds it up and slumps to 45 degrees; hardpan stands at about 63, still a slope you can walk
    const steep = d => !solid(c + d, r) && !solid(c + d, r + 1) && (soft || !solid(c + d, r + 2));
    const d = soft && !solid(c, r + 1) ? 0 : steep(-1) ? -1 : steep(1) ? 1 : 2;
    if (d === 2 || (c >= lockCol && c + d < lockCol)) continue; // unleased ground does not slump onto the claim
    // the cell itself moves one step and lands as loose fill: no loose balls, nothing to fall through the world
    const g = gold[i]; setCell(c, r, 0, 0); setCell(c + d, r + 1, T_FILL, g);
    queueNear(c, r); queueCollapse(c + d, r + 1, 0.04);
  }
}
// One cell of loose fill dropped down column c from row r: it runs downhill (only one way, if told) until it rests at 45 degrees or less.
function deposit(c, r, g, only) {
  while (r >= 0 && solid(c, r)) r--;
  if (r < 0) { gold[c] += g; return; }
  for (let n = 0; n < 16; n++) {
    while (!solid(c, r + 1)) r++;
    const s = only || (Math.random() < 0.5 ? 1 : -1), d = (only ? [s] : [s, -s]).find(d => c + d >= (only && c >= colOf(PIT_X) ? colOf(PIT_X) : 0) && c + d < COLS && !solid(c + d, r) && !solid(c + d, r + 1));
    if (!d) break; c += d; r++;
  }
  setCell(c, r, T_FILL, g);
}
// Machine weight irons soft ground: the top cell under (x, y) moves two columns downhill when the grade there beats 1 in 2.
function press(x, y) {
  const c = colOf(x); let r = Math.max(0, rowOf(y - 1.5));
  if (c < 2 || c >= COLS - 2 || solid(c, r)) return;
  for (let n = 0; n < 20 && !solid(c, r); n++) r++;
  const i = r * COLS + c, t = typ[i]; if (r >= ROWS || !SOFT[t]) return;
  const d = [1, -1].find(d => !solid(c + d, r - 1) && !solid(c + 2 * d, r) && !solid(c + 2 * d, r + 1));
  if (!d || (c >= lockCol && c + 2 * d < lockCol)) return;
  const g = gold[i]; setCell(c, r, 0, 0); deposit(c + 2 * d, r, g); queueNear(c, r); wakeNear(x, Y0 + r * CS, 1.2);
}
// Resting balls out on the claim pack back into the grid as loose fill, one cell per whole cell of ball volume.
let settleI = 0, pend = 0, pendV = 0; // gold and volume of packed balls still short of a whole cell
function pack(i) {
  const ch = chunks[i];
  pend += ch.gold; pendV += ch.v;
  if (pendV > 0.999) { deposit(clamp(colOf(ch.x), 0, COLS - 1), Math.max(0, rowOf(ch.y)), pend); pend = 0; pendV -= 1; wakeNear(ch.x, ch.y, 1.2); }
  killChunk(i);
}
function tickSettle() {
  for (let n = 0; n < 50 * GRAIN && chunks.length; n++) {
    settleI = (settleI + 1) % chunks.length;
    const ch = chunks[settleI];
    const yard = ch.x < YARD_X; // in the tailings yard everything that comes to rest packs down too; on the plant floor between it stays loose
    if (ch.kind > (yard ? K_PEBBLE : K_ROCK) || (!yard && ch.x < PIT_X + 0.6) || ch.rest < 1.5 || ch.wet > 0 || inAnyBed(ch.x, ch.y)) continue;
    const c = clamp(colOf(ch.x), 0, COLS - 1), r = Math.max(0, rowOf(ch.y));
    if (!solid(c, r) && !solid(c, r + 1) && !solid(c, r + 2) && !solid(c, r + 3)) continue; // resting on a machine, not on the ground
    pack(settleI);
  }
}

// ---------- fx
const parts = [], floaters = [];
function puff(x, y, n, col, sp = 2, life = 0.5, g = 6, size = 0.07) { for (let i = 0; i < n; i++) parts.push({ x, y, vx: rand(-sp, sp), vy: rand(-sp, sp * 0.3), life: life * rand(0.6, 1), max: life, col, g, size: size * rand(0.6, 1.4) }); }
function floater(x, y, text, col = '#ffd23f', size = 15) { floaters.push({ x, y, text, col, life: 1.6, size }); }
function toast(msg, ms = 4200) { const d = document.createElement('div'); d.className = 'toast'; d.innerHTML = msg; $('toasts').appendChild(d); setTimeout(() => d.remove(), ms); while ($('toasts').children.length > 3) $('toasts').firstChild.remove(); }
function tipOnce(k, msg) { if (S.tips[k]) return; S.tips[k] = 1; toast(msg, 7000); }
function addGold(amt, x, y, pop) {
  S.gold += amt; S.stats.career += amt;
  if (!pop) return;
  const big = amt >= 8;
  floater(x, y, (big ? 'NUGGET ' : amt < 0.3 ? 'speck ' : '') + '+$' + (amt * saleMult()).toFixed(amt < 10 ? 2 : 0), big ? '#fff6b0' : '#ffd23f', big ? 22 : 15);
  puff(x, y, big ? 14 : 4, '#ffd23f', 1.5, 0.7, 3, 0.05);
  if (big) sfx('nugget'); else sfx('gold', amt, 40);
}

// ---------- input
const keys = {}, edge = {}, mouse = { sx: 0, sy: 0, wx: 0, wy: 0, l: false, r: false };
const cam = { x: 33, y: -1, z: 46, user: 1 };

// ---------- player
const PL = { b: null, inv: [], face: 1, wantQ: 0, gr: false, coy: 0, air: 0, stride: 0, back: null, digT: 0, dumpT: 0, pickT: 0, panT: 0, veh: null, lad: false, ladCd: 0, busy: 0, walk: 0, swing: 0, aim: { x: 0, y: 0 }, aimOk: false, panning: false, atTub: false };
const handCap = () => (S.up.haul >= 1 ? 4 : 2) * YD;
const handPower = () => S.up.dig >= 1 ? 2 : 1;
const handRad = () => (S.up.dig >= 1 ? 0.4 : 0.3) / Math.sqrt(HAND_BPC / BPC); // smaller bite, same balls per swing
function makePlayer() {
  PL.b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(33, -0.8).lockRotations().setCanSleep(false));
  // The body floats: the capsule stops 0.45 m above the boots and a ground spring in tickPlayer carries it, so slopes and kerbs never snag.
  world.createCollider(R.ColliderDesc.capsule(0.225, 0.3).setTranslation(0, -0.225).setDensity(4).setFriction(0).setCollisionGroups(GP), PL.b);
}
const TUB_X0 = 26.3;
// dirt lying at the foot of the cut that can be panned by hand (below the sluice once there is one)
const inWash = ch => ch.kind <= K_PEBBLE && ch.x > YARD_X && ch.x < PIT_X + 0.1 && ch.y > (S.up.sluice ? 4.7 : 0.5);
function panOnce(p) {
  const w = chunks.filter(inWash).sort((a, b) => a.y - b.y).slice(0, YD); // one pan takes a yard off the top of the heap
  if (w.length) {
    let got = 0; for (const ch of w) got += ch.gold * REC.pan * (ch.kind === K_ROCK ? 0.5 : 1);
    if (Math.random() < 0.05) got = got * 3 + 8;
    addGold(got, w[0].x, w[0].y - 0.4, got > 0.05); puff(w[0].x, w[0].y, 5, '#9fd0e8', 1.5, 0.4, 8); sfx('splash', 0, 120);
    S.tail += w.length; S.stats.panned++; for (const ch of w) killChunk(chunks.indexOf(ch)); return;
  }
  if (S.conc > 0.01) { const amt = Math.min(S.conc, Math.max(S.conc * 0.25, 3)); S.conc -= amt; addGold(amt, p.x, p.y - 1.1, true); puff(p.x, p.y + 0.3, 5, '#9fd0e8', 1.5, 0.4, 8); return; }
  sfx('err', 0, 600);
}
function finishProspect() {
  const p = PL.b.translation(), feet = p.y + 0.75, tier = S.up.discover;
  if (p.x < CLAIM_X) { toast('That is the haul road. Your claim starts past the stakes to the right.'); return; }
  const depth = [2.5, 4.5, 30, 30][tier], half = [3, 4, 3, 3][tier], c0 = colOf(p.x), rTop = Math.max(0, rowOf(feet + 0.02)), rEnd = Math.min(ROWS - 1, rTop + Math.round(depth / CS));
  const avg = [];
  for (let r = rTop; r <= rEnd; r++) {
    let s = 0, k = 0;
    for (let c = c0 - half; c <= c0 + half; c++) { if (c < 0 || c >= COLS) continue; const i = r * COLS + c; if (!typ[i]) continue; known[i] = 1; markCell(c, r); s += gold[i]; k++; }
    avg.push(k ? s / k : 0);
  }
  let val = 0, at = 0;
  if (tier >= 2) { for (let a = 0; a + 8 <= avg.length; a++) { let s = 0; for (let k = 0; k < 8; k++) s += avg[a + k]; if (s / 8 > val) { val = s / 8; at = (a + 4) * CS; } } }
  else val = avg.reduce((a, b) => a + b, 0) / Math.max(1, avg.length);
  val *= 4.9; // dollars per foot of depth on a 1 m strip
  S.flags.push({ x: p.x, y: feet, v: val, d: at }); if (S.flags.length > 80) S.flags.shift();
  S.stats.samples++;
  const col = flagCol(val);
  floater(p.x, feet - 2, '$' + val.toFixed(val < 10 ? 1 : 0) + '/ft  ' + (val > 200 ? 'BONANZA' : val > 60 ? 'rich pay' : val > 15 ? 'good pay' : val > 4 ? 'some color' : 'barren'), col, 18);
  if (val > 15) sfx('gold', val / 4); else sfx('beep', 300);
}
const flagCol = v => v > 60 ? '#fff6b0' : v > 15 ? '#ffd23f' : v > 4 ? '#d09a5a' : '#a9a295';
function detectorSignal(x, y) {
  let best = 0; const c0 = colOf(x), r0 = rowOf(y);
  for (let dr = -2; dr <= 26; dr += 2) for (let dc = -22; dc <= 22; dc += 2) {
    const c = c0 + dc, r = r0 + dr; if (c < 0 || c >= COLS || r < 0 || r >= ROWS) continue;
    const i = r * COLS + c, g = gold[i]; if (g < 0.5 || !typ[i]) continue;
    const s = g / (1 + (dc * dc + dr * dr) * CS * CS / 5); if (s > best) best = s;
  }
  return clamp(Math.log2(1 + best) / 5, 0, 1);
}
let detT = 0, detBeep = 0;
function tickPlayer() {
  if (PL.veh) { if (edge.e) exitVehicle(); else if (edge.r) { spill(PL.veh); resetVehicle(PL.veh); } else if (edge.q && PL.veh.kind === 'ex' && S.up.breaker) { PL.veh.tool = PL.veh.tool ? 0 : 1; sfx('beep', 520); tipOnce('hammer', '<b>Rock breaker.</b> Rest the tip on hard ground and hold <b>click</b>: it shatters where it stands, and the bucket can scoop the rubble. <kbd>Q</kbd> swaps back to the bucket.'); } return; }
  const b = PL.b, p = b.translation(), v = b.linvel(), feet = p.y + 0.75;
  let ax = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0);
  const up = keys.w || keys.arrowup, dn = keys.s || keys.arrowdown, jump = edge[' '] || edge.w || edge.arrowup;
  // ground under the boots (0.75 below the body) and a little ahead and behind; anything taller than a 0.55 step is a wall
  const lead = 0.22 + Math.abs(v.x) * 0.02, probe = dx => { const h = world.castRay(new R.Ray({ x: p.x + dx, y: p.y }, { x: 0, y: 1 }), 1.4, true, undefined, dn ? QP0 : QP, undefined, b), d = h ? h.timeOfImpact : 9; return d < 0.2 ? -1 : d; };
  const gl = probe(-lead), gc = probe(0), gR = probe(lead);
  let gh = gc < 0 ? 9 : gc; if (gl >= 0) gh = Math.min(gh, gl + 0.15); if (gR >= 0) gh = Math.min(gh, gR + 0.15);
  const slope = gl >= 0 && gR >= 0 && gl < 2 && gR < 2 ? clamp((gl - gR) / (2 * lead), -1.5, 1.5) : 0; // rise per metre walking right
  PL.air -= DT;
  const buried = gc < 0 && solidAt(p.x, p.y); // spoil packed down around us: climb out of it
  PL.gr = buried || (PL.air <= 0 && gh < 0.75 + (PL.gr ? 0.4 : 0.05));
  PL.coy = PL.gr ? 0.1 : PL.coy - DT; PL.ladCd -= DT;
  if (PL.busy > 0) { PL.busy -= DT; ax = 0; if (PL.busy <= 0) finishProspect(); }
  // ladder on the face of the cut
  const inZone = p.x > 29.1 && p.x < 30.1 && p.y > -1 && p.y < PIT_Y;
  if (PL.lad) {
    if (!inZone || edge[' '] || (gh < 1.2 && !up && feet > 0.5)) { PL.lad = false; b.setGravityScale(1, true); if (edge[' ']) { v.y = -5; PL.ladCd = 0.4; } }
  } else if (inZone && PL.ladCd <= 0 && (!PL.gr || up)) { PL.lad = true; b.setGravityScale(0, true); }
  if (PL.lad) {
    v.x = ax * 2.6; v.y = ((dn ? 1 : 0) - (up ? 1 : 0)) * 4.8;
    if (p.x < 29.45 && v.x < 0 && feet < PIT_Y - 1.5) v.x = 0; // stay on the rungs until near the bottom; Space hops off
    if (p.y < -0.82 && v.y < 0) v.y = 0;
    PL.walk += Math.abs(v.y) * DT * 2;
  } else {
    // a few empty-handed strides in one direction build up to a sprint; a load and steep climbs slow it
    const load = PL.inv.length / handCap();
    PL.stride = load ? 0 : ax && ax === PL.face ? Math.min(1, PL.stride + DT / 1.2) : PL.gr ? 0 : PL.stride;
    const spd = (5.8 + 2.4 * PL.stride) * (1 - 0.25 * load);
    if (PL.gr) {
      v.x += (ax * spd * clamp(1.1 - 0.45 * ax * slope, 0.5, 1.25) - v.x) * 0.3; // downhill runs faster
      v.y = buried ? -4 : clamp((gh - 0.75) * 18 - v.x * slope, -9, 9); // spring to the ground plus the slope's own rise
    } else v.x += (ax * spd - v.x) * 0.1;
    if (jump && PL.coy > 0 && PL.busy <= 0) { v.y = -8.8; PL.coy = 0; PL.air = 0.12; PL.gr = false; sfx('jump'); }
    // scramble up a sheer bank: push into it and hold W (not the timbered face of the cut, that is what the ladder is for)
    if (ax && up) {
      const cc = colOf(p.x + ax * 0.42), bank = y => { const r = rowOf(y); if (cc < 0 || cc >= COLS || r < 0 || r >= ROWS) return false; const t = typ[r * COLS + cc]; return t !== 0 && t !== T_PAD; };
      if (bank(p.y + 0.5) || bank(p.y + 0.1) || bank(p.y - 0.3)) { v.y = Math.min(v.y, -3.8); PL.air = 0.06; PL.walk += DT * 2; }
    }
    PL.walk += Math.abs(v.x) * DT * 1.6;
  }
  if (ax) PL.face = ax;
  b.setLinvel(v, true);

  // aim
  const ox = p.x, oy = p.y - 0.25, dx = mouse.wx - ox, dy = mouse.wy - oy, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len, reach = Math.min(len, 2.1);
  let hit = false, ax2 = ox + ux * reach, ay2 = oy + uy * reach;
  for (let d = 0.3; d <= reach; d += 0.1) if (solidAt(ox + ux * d, oy + uy * d)) { ax2 = ox + ux * (d + 0.12); ay2 = oy + uy * (d + 0.12); hit = true; break; }
  PL.aim.x = ax2; PL.aim.y = ay2; PL.aimOk = hit;
  if (!ax && (mouse.l || mouse.r)) PL.face = dx >= 0 ? 1 : -1;
  PL.digT -= DT; PL.dumpT -= DT; PL.pickT -= DT; PL.swing = Math.max(0, PL.swing - DT * 4);
  if (PL.busy > 0) return;
  if (mouse.l && PL.digT <= 0) {
    PL.digT = 0.28; PL.swing = 1;
    const room = () => PL.inv.length + HAND_BPC <= handCap(), res = room() ? digCircle(ax2, ay2, handRad(), handPower(), rec => PL.inv.push(rec), room, HAND_BPC) : {};
    if (!room() && !res.dug) sfx('err', 0, 500); // full buckets dig nothing: carry them off or pour them out
    else if (res.dug) { sfx('dig'); puff(ax2, ay2, 5, '#8a6a3c', 2, 0.45); }
    else if (res.blocked) { sfx('clink'); puff(ax2, ay2, 4, '#ffe9a8', 3, 0.2, 0, 0.04); tipOnce('hard' + handPower(), handPower() === 1 ? 'Hardpan. A shovel will not cut it — the <b>Pick & Spade</b> will.' : 'Too hard for a pick. An <b>Excavator</b> will break it, given the force.'); }
  }
  if (mouse.r && PL.inv.length && PL.dumpT <= 0) {
    const d = Math.min(len, 1.3), sx = ox + ux * d, sy = oy + uy * d;
    if (!solidAt(sx, sy)) { const n = Math.round(2 * SQ); for (let k = 0; k < n && PL.inv.length; k++) { const o = (k - (n - 1) / 2) * 0.2 / SQ; spawnChunk(sx - uy * o, sy + ux * o, PL.inv.pop(), ux * 2.5, uy * 2.5); } PL.dumpT = Math.max(PL.dumpT, -DT) + 0.035 * n / GRAIN; sfx('drop', 0, 70); }
  }
  if (keys.f && PL.pickT <= 0 && PL.inv.length < handCap()) {
    let n = 0;
    for (let i = chunks.length - 1; i >= 0 && n < 3 * GRAIN && PL.inv.length < handCap(); i--) { const ch = chunks[i], ex = ch.x - p.x, ey = ch.y - p.y - 0.3; if (ch.kind <= K_PEBBLE && ex * ex + ey * ey < 2.6) { PL.inv.push({ gold: ch.gold, kind: ch.kind, v: ch.v }); killChunk(i); n++; } }
    PL.pickT = 0.05; if (n) sfx('drop', 0, 70);
  }
  if (edge.q) PL.wantQ = 0.5; // buffered so a tap mid-stride still counts
  if ((PL.wantQ -= DT) > 0 && PL.gr) { PL.wantQ = 0; PL.busy = S.up.discover >= 2 ? 1.4 : 1.0; sfx('sample'); }
  PL.atTub = p.x > YARD_X && p.x < 30.3 && p.y > 0.8;
  PL.panning = false;
  if (edge.e) { const nv = nearestVehicle(p); if (nv) { enterVehicle(nv); return; } }
  if (keys.e && PL.atTub) { PL.panning = true; PL.panT -= DT; if (PL.panT <= 0) { PL.panT = 0.3; panOnce(p); } }
  if (edge.h && PL.inv.length) { floater(p.x, p.y - 1.2, 'too heavy to hop: carry it or pour it out', '#fff', 13); sfx('err', 0, 300); }
  else if (edge.h) { // empty-handed only. Out on the claim: back to the cut. At the cut: back out to where you were digging.
    let to = { x: 32.5, y: -0.9 };
    if (p.x > CLAIM_X - 2 || !PL.back) { if (p.x > CLAIM_X - 2) PL.back = { x: p.x, y: p.y }; }
    else { to = PL.back; while (to.y > Y0 && (solidAt(to.x, to.y + 0.7) || solidAt(to.x, to.y))) to.y -= CS; }
    b.setTranslation(to, true); b.setLinvel({ x: 0, y: 0 }, true); PL.lad = false; b.setGravityScale(1, true);
  }
  // metal detector
  if (S.up.discover >= 1) {
    if (--detT <= 0) { detT = 8; S.det = lerp(S.det, p.x > CLAIM_X ? detectorSignal(p.x, feet) : 0, 0.35); }
    detBeep -= DT; if (S.det > 0.1 && detBeep <= 0) { detBeep = lerp(0.8, 0.07, S.det); sfx('beep', 500 + S.det * 900); }
  }
}

// ---------- vehicles
const VEHS = [];
function makeTruck(tier) {
  const s = tier ? 1.4 : 1, x = 33.4;
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, -1.1 * s).setAngularDamping(3).setLinearDamping(0.2).setCanSleep(false));
  const cd = d => d.setCollisionGroups(GVT).setFriction(0.1).setDensity(4);
  world.createCollider(cd(R.ColliderDesc.cuboid(2 * s, 0.28 * s)), b);
  const wheels = [-1.4, 0, 1.4]; // wheels are suspension rays, not colliders: see suspension()
  world.createCollider(cd(R.ColliderDesc.cuboid(0.6 * s, 0.55 * s).setTranslation(1.35 * s, -0.83 * s)).setDensity(0.6), b); // light cab keeps the weight over the middle axle
  const bed = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(x - 2.6 * s, -1.5 * s));
  const kc = d => d.setCollisionGroups(GK).setFriction(0.55);
  const L = 3.2 * s, H = 1.25 * s;
  world.createCollider(kc(R.ColliderDesc.cuboid(L / 2, 0.07).setTranslation(L / 2, 0)), bed);
  world.createCollider(kc(R.ColliderDesc.cuboid(0.07, H / 2).setTranslation(L, -H / 2)), bed);
  const gate = world.createCollider(kc(R.ColliderDesc.cuboid(0.07, H * 0.4).setTranslation(0, -H * 0.4)), bed);
  const v = { kind: 'truck', tier, s, b, bed, gate, tilt: 0, L, H, pivot: { x: -2.6 * s, y: -0.36 * s }, home: x, spd: tier ? 9.5 : 7.5, wheels, wr: 0.6 * s, wy: 0.35 * s, rest: 0.95 * s + 0.15, droop: 0.4 * s, wlen: [0, 0, 0], spin: 0, bx: 0, by: 0, ba: 0, inv: [], cap: (tier ? 70 : 30) * YD, dumpT: 0, name: tier ? 'Rock Truck' : 'Dump Truck' };
  VEHS.push(v); return v;
}
// ---------- bulldozer: the blade faces the cursor and its height follows it. Moving forward, whatever stands above the blade's bottom edge is cut
// and carried; any hollow ahead that lies below the edge is filled from the load. So one steady pass cuts the highs and fills the lows.
// At the cut the load goes over the edge into the plant. The ripper trails behind and loosens hard ground in place.
const DOZ = [{ s: 0.85, cap: 10, f: 40, h: 0.9, spd: 4.2, n: 'Dozer' }, { s: 1.05, cap: 18, f: 70, h: 1.15, spd: 4.6, n: 'Big Dozer' }, { s: 1.3, cap: 30, f: 120, h: 1.45, spd: 5, n: 'Mine Dozer' }];
const RIP_DEPTH = [0, 0.6, 0.95], RIP_FORCE = [0, 3, 6];
function makeDozer(tier) {
  const d = DOZ[tier], s = d.s, x = 38.4;
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, -0.7 * s).setAngularDamping(4).setLinearDamping(0.2).setCanSleep(false));
  world.createCollider(R.ColliderDesc.cuboid(1.5 * s, 0.32 * s).setTranslation(0, -0.1 * s).setCollisionGroups(GV).setFriction(0.1).setDensity(6), b);
  const v = { kind: 'dozer', tier, s, b, inv: [], cap: d.cap * YD, f: 1, bl: -0.4, xb: x, yb: 0, gr: 0, work: 0, rwork: 0, block: false, ripDown: false, strain: 0,
    spd: d.spd, wheels: [-1.45, -0.48, 0.48, 1.45], wr: 0.48 * s, wy: 0.1 * s, rest: 0.58 * s + 0.15, droop: 0.25 * s, wlen: [0, 0, 0, 0], home: x, spin: 0, name: d.n };
  v.emit = rec => { v.inv.push(rec); };
  VEHS.push(v); return v;
}
function tickDozer(v, driven, p, vel, a, ax) {
  const d = DOZ[v.tier], s = v.s, sa = Math.sin(a), ca = Math.cos(a);
  if (driven && Math.abs(mouse.wx - p.x) > 0.6) v.f = mouse.wx > p.x ? 1 : -1;
  // the ground line is where the leading track actually touches, so a blade held at the cursor's ground level sits flush
  const f = v.f, reach = 1.5 * s + 0.3, wi = f > 0 ? v.wheels.length - 1 : 0, gy = p.y + sa * v.wheels[wi] * s + ca * Math.min(v.wlen[wi] || v.rest, v.rest + 0.1), xb = p.x + f * reach;
  if (driven) { let want = clamp(mouse.wy - gy, -1.3 * s, 0.55 * s); if (Math.abs(want) < 0.18) want = 0; v.bl += clamp(want - v.bl, -1.6 * DT, 1.6 * DT); } // a detent at grade: close enough to level is level
  let yb = gy + v.bl; // the blade rides on ground it cannot cut (the road, the yard floor, bedrock), as far up as it can be raised; a wall taller than that still stops it
  for (const c of [clamp(colOf(xb), 0, COLS - 1), clamp(colOf(xb + f * 0.3), 0, COLS - 1)]) for (let r = rowOf(yb - 0.01); r >= 0 && r < ROWS && TOUGH[typ[r * COLS + c]] === Infinity && Y0 + r * CS >= gy - 1.3 * s; r--) yb = Y0 + r * CS;
  v.xb = xb; v.yb = yb; v.gr = p.y - sa * f * reach + ca * (v.rest - 0.1); v.block = false; v.ripDown = false;
  if (!driven) { v.strain = 0; return; }
  const fwd = ax === f || vel.x * f > 0.3, cb = clamp(colOf(xb), 0, COLS - 1), cols = fwd ? [cb, clamp(colOf(xb + f * 0.3), 0, COLS - 1)] : [cb];
  const r0 = Math.max(0, Math.ceil((yb - d.h - Y0) / CS - 0.5)), r1 = Math.min(ROWS - 1, Math.floor((yb - Y0) / CS - 0.5));
  // cut: every cell whose centre is inside the blade's span, top down, paid for out of a small store of work
  v.work = Math.min(v.work + d.f * DT, d.f * 0.25);
  let cut = 0, stop = 0;
  cutting: for (const c of cols) for (let r = r0; r <= r1; r++) {
    const i = r * COLS + c, t = typ[i]; if (!t) continue;
    if (c >= lockCol) { offClaim(); stop = -2; break cutting; }
    const need = TOUGH[t] - dmg[i];
    if (v.inv.length + BPC > v.cap) break cutting; // a full blade cuts no more: it rides over and carries what it has
    if (need === Infinity) { stop = Infinity; break cutting; }
    if (v.work < need) { dmg[i] += v.work; v.work = 0; stop = TOUGH[t]; break cutting; }
    v.work -= need; breakCell(c, r, v.emit, BPC); cut++;
  }
  if (cut) { S.stats.dug += cut; wakeNear(xb, yb, 2); sfx('dig', 0, 90); puff(xb + f * 0.2, yb - 0.2, Math.min(6, 1 + cut), '#8a6a3c', 2, 0.4); }
  v.block = stop !== 0 && fwd;
  if (v.block) {
    if (stop === Infinity) tipOnce('dozrock', 'The blade will not cut that. Raise it.');
    else if (stop >= 7) { sfx('groan', 0, 180); tipOnce('doztough', 'The blade skates on hard ground. Take a thinner cut, or loosen it first with a <b>Ripper</b>.'); }
  }
  if (v.inv.length + BPC > v.cap) tipOnce('dozfull', '<b>Blade is full.</b> It cuts no more until you unload: raise the blade to spread the load, or push it over the cut into the plant.');
  // loose balls in front of the blade ride along with the load
  for (let i = chunks.length - 1; i >= 0 && v.inv.length < v.cap; i--) { const ch = chunks[i]; if (ch.kind <= K_ROCK && Math.abs(ch.x - xb - f * 0.2) < 0.45 && ch.y < yb + 0.15 && ch.y > yb - d.h && ch.x > PIT_X + 0.3) { v.inv.push({ gold: ch.gold, kind: ch.kind, v: ch.v }); killChunk(i); } }
  if (v.inv.length) {
    const lip = f > 0 ? 0 : xb > PIT_X - 0.6 && xb < PIT_X + 1.2 ? PIT_X : xb < CREEK_X + 0.9 ? CREEK_X : 0; // over the edge of the cut it feeds the plant; off the bank of the tailings yard the creek takes it
    if (lip) { for (let k = 0, n = Math.round(4 * SQ); k < n && v.inv.length; k++) spawnChunk(lip - 0.15 - rand(0.25), (lip === PIT_X ? 0 : YARD_Y) - 0.35 - k * SP, v.inv.pop(), -2.5, 0); sfx('drop', 0, 70); }
    else for (let k = 0, cf = cb + f; k < 2 && v.inv.length >= BPC && cf >= 0 && cf < COLS && (cf >= colOf(PIT_X) || cf < colOf(YARD_X)); k++) { // never onto the plant floor from the ramp above it // ponytail: BPC balls make a cell whatever their size, so hand-cut balls swell a little here
      let r = r0; while (r < ROWS && !solid(cf, r)) r++;
      if (r < 1 || Y0 + (r - 0.5) * CS < yb) break; // no hollow below the blade's edge
      let g = 0; for (let q = 0; q < BPC; q++) g += v.inv.pop().gold; deposit(cf, r - 1, g, f);
    }
  }
  // ripper: hold click to drop the shank behind. Hard ground it passes through is loosened where it lies; ground it cannot break holds the dozer.
  const rt = S.up.ripper; let ripped = 0, rstop = 0;
  if (rt && mouse.l) {
    v.ripDown = true; const xr = p.x - f * (1.5 * s + 0.35), c = clamp(colOf(xr), 0, COLS - 1);
    v.rwork = Math.min(v.rwork + d.f * RIP_FORCE[rt] * DT, d.f * RIP_FORCE[rt] * 0.25);
    for (let r = Math.max(0, rowOf(v.gr - 0.1)), rEnd = Math.min(ROWS - 1, rowOf(v.gr + RIP_DEPTH[rt])); r <= rEnd; r++) {
      const i = r * COLS + c, t = typ[i]; if (!t || SOFT[t] || t === T_PAD) continue;
      if (c >= lockCol) offClaim();
      if (!RIPTO[t] || c >= lockCol) { rstop = c >= lockCol ? -1 : Infinity; break; }
      const need = TOUGH[t] * 0.15 - dmg[i];
      if (v.rwork < need) { dmg[i] += v.rwork; v.rwork = 0; rstop = TOUGH[t]; break; }
      v.rwork -= Math.max(0, need); setCell(c, r, RIPTO[t], gold[i]); queueCollapse(c, r); ripped++;
    }
    if (ripped) { sfx('crunch', 0, 90); puff(xr, v.gr, 2 + ripped, '#b9b2a4', 2.5, 0.5); cam.kick = Math.max(cam.kick || 0, 0.02); }
    if (rstop && fwd) { v.block = true; if (rstop === Infinity) tipOnce('riprock', 'The shank cannot get under that. Solid rock wants a <b>Rock Breaker</b>.'); else sfx('groan', 0, 180); }
  }
  v.strain = lerp(v.strain, v.block ? 1 : 0, 0.12);
}
// Excavator numbers: the frame sets reach and base figures, the Bucket upgrade scales the load, Breakout Force scales the digging force (soil-cells a second).
// ---------- hydraulic monitor ("giant"): a water cannon on a skid. The jet follows the cursor and stops at the first ground it meets.
// That cell takes the water's work, kept in dmg[] like a bucket's or a breaker's; soft ground washes out as loose dirt, frozen muck thaws
// to fill in place. Along the open stretch before it, the stream drives loose dirt, so the player herds slurry along the ground to the cut.
// Loose dirt the water touches stays wet for two seconds and does not pack, then packs as usual with its gold: nothing is lost, nothing jams.
const JET_R = 0.3; // radius of the patch of face the stream works
const MON = [null, { reach: 7, p: 6, push: 5, n: 'Hand Giant' }, { reach: 10.5, p: 12, push: 9, n: 'Big Giant' }]; // p: water pressure, in TOUGH work a second
// What the water turns a cell into once enough work has gone in. 0: it washes out as loose pieces. Frozen muck thaws to fill.
const JETTO = [0, 0, 0, T_FILL, 0, 0, 0, 0, 0, T_FILL, 0];
// How much of the jet's pressure goes into one cell of ground type t, hit dist metres from the nozzle, for monitor tier m.
// Returns work per second, in TOUGH units (a topsoil cell takes 1). 0: the water does nothing to it.
// The feel, as multiples of the tier's pressure. Defaults: soft ground at full pressure, so a Hand Giant feeds about what a Sluice Box washes
// and a Big Giant about what a Wash Plant washes. Frost thaws a cell in about a second: slow and exact, a window to the pay, not a ripper.
// Hardpan 0: the pick and the excavator stay the way through it. Full force out to half the reach, a quarter at the end of it.
// Open the game with ?tune for sliders; the address bar keeps the values, e.g. ?tune&frost=3&tail=0.5.
const JET = { soft: 1, rubble: 0.5, frost: 2.5, hard: 0, full: 0.5, tail: 0.25, push: 1 };
{ const q = new URLSearchParams(location.search); if (q.has('tune')) for (const k in JET) if (q.has(k) && isFinite(+q.get(k))) JET[k] = +q.get(k); }
function jetWork(t, dist, m) {
  const k = t === T_SOIL || t === T_GRAVEL || t === T_FILL ? JET.soft : t === T_RUBBLE ? JET.rubble : t === T_FROST ? JET.frost : t === T_HARDPAN ? JET.hard : 0;
  const f = dist / m.reach, fall = f <= JET.full ? 1 : lerp(1, JET.tail, (f - JET.full) / Math.max(0.01, 1 - JET.full));
  return m.p * k * fall;
}
function makeMonitor(tier) {
  const s = 0.8, x = 35.6;
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, -0.6).setAngularDamping(4).setLinearDamping(0.4).setCanSleep(false));
  world.createCollider(R.ColliderDesc.cuboid(0.9 * s, 0.22 * s).setTranslation(0, -0.05).setCollisionGroups(GV).setFriction(0.3).setDensity(5), b);
  const v = { kind: 'mon', tier, s, b, inv: [], cap: 0, aim: -0.3, jet: 0, jx: x, jy: 0, spd: 1.4, wheels: [-0.7, 0.7], wr: 0.3 * s, wy: 0.05, rest: 0.42, droop: 0.15,
    wlen: [0, 0], home: x, spin: 0, name: MON[tier + 1].n };
  VEHS.push(v); return v;
}
function tickMonitor(v, driven, p) {
  const m = MON[S.up.monitor]; v.jet = 0;
  if (!m || !driven) return;
  const nx = p.x, ny = p.y - 0.75, ax = mouse.wx - nx, ay = mouse.wy - ny, al = Math.hypot(ax, ay) || 1, ux = ax / al, uy = ay / al;
  v.aim = Math.atan2(uy, ux);
  if (!mouse.l) return;
  v.jet = 1; sfx('jet', 0, 200);
  let d = 0.3, ox = nx, oy = ny; // ox, oy: the last open air the stream passed through
  for (; d < m.reach; d += CS / 2) {
    const x = nx + ux * d, y = ny + uy * d, c = colOf(x), r = rowOf(y);
    if (c < 0 || c >= COLS || r >= ROWS) break;
    if (!solid(c, r)) { pushLoose(x, y, ux, uy, m.push * JET.push); ox = x; oy = y; continue; }
    if (c >= lockCol) { offClaim(); break; }
    // the stream spreads over a patch of the face, so it opens a hole the slurry can fall out of, not a one-cell tunnel; the pressure is shared, not multiplied
    const hit = [];
    for (let rr = Math.max(0, rowOf(y - JET_R)); rr <= Math.min(ROWS - 1, rowOf(y + JET_R)); rr++) for (let cc = Math.max(0, colOf(x - JET_R)); cc <= Math.min(lockCol - 1, colOf(x + JET_R)); cc++) {
      const i = rr * COLS + cc, ex = (cc + 0.5) * CS - x, ey = Y0 + (rr + 0.5) * CS - y; if (!typ[i] || ex * ex + ey * ey > JET_R * JET_R) continue;
      const w = jetWork(typ[i], d, m) || 0; if (w > 0) hit.push([i, cc, rr, w]);
    }
    for (const [i, cc, rr, w] of hit) {
      const t = typ[i]; dmg[i] += w * DT / hit.length;
      if (dmg[i] < TOUGH[t]) continue;
      if (JETTO[t]) { setCell(cc, rr, JETTO[t], gold[i]); queueCollapse(cc, rr); queueNear(cc, rr); }
      else breakCell(cc, rr, (rec, bx) => { spawnChunk(ox + bx - (cc + 0.5) * CS, oy, rec, -ux * 2, -2.5 - Math.max(0, uy) * 1.5).wet = 2; }, BPC); // the slurry comes out of the face into the open, toward the nozzle: a piece born inside the ground would be packed straight back
    }
    if (hit.length) wakeNear(x, y, 1.5);
    if (Math.random() < 0.5) puff(x, y, 1, '#bfe3f7', 2, 0.25, 6, 0.05); // spray: looks only
    break;
  }
  v.jx = nx + ux * d; v.jy = ny + uy * d;
}
// Loose pieces in the stream are shoved along it (never down into the ground) and kept wet, so they keep moving instead of packing.
function pushLoose(x, y, ux, uy, push) {
  for (const ch of chunks) {
    if (Math.abs(ch.x - x) > 0.35 || Math.abs(ch.y - y) > 0.35) continue;
    const k = push * ch.b.mass() * DT; ch.b.applyImpulse({ x: ux * k, y: Math.min(0, uy) * k }, true); ch.wet = 2;
  }
}
const EX_BASE = [{ cap: 6, br: 0.45, f: 60 }, { cap: 12, br: 0.58, f: 110 }, { cap: 22, br: 0.75, f: 200 }], BUCKET = [1, 1.5, 2.2], FORCE = [1, 1.6, 2.6, 4.2];
function exStats(v) { const e = EX_BASE[v.tier], k = BUCKET[S.up.bucket]; v.cap = Math.round(e.cap * k) * YD; v.br = e.br * Math.sqrt(k); v.force = e.f * FORCE[S.up.force]; }
function makeEx(tier) {
  const s = [0.75, 1, 1.3][tier], x = 37.6;
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, -0.7 * s).setAngularDamping(4).setLinearDamping(0.2).setCanSleep(false));
  const cd = d => d.setCollisionGroups(GV).setFriction(0.1).setDensity(5);
  world.createCollider(cd(R.ColliderDesc.cuboid(1.5 * s, 0.3 * s).setTranslation(0, -0.1 * s)), b);
  const wheels = [-1.45, -0.48, 0.48, 1.45];
  const v = { kind: 'ex', tier, s, b, L1: 3.1 * s, L2: 2.5 * s, inv: [], tool: 0, hamT: 0, bv: 0, air: 0, strain: 0, strainT: 0, rel: { x: 2.4 * s, y: -1.2 * s }, bcx: x, bcy: 0,
    spd: [4, 4.6, 5.2][tier], armSpd: [4.5, 5.2, 6][tier], dumpT: 0, dumpAnim: 0, lastDump: -9, wheels, wr: 0.48 * s, wy: 0.1 * s, rest: 0.58 * s + 0.15, droop: 0.25 * s, wlen: [0, 0, 0, 0], home: x, spin: 0, name: ['Mini Excavator', 'Excavator', 'Mining Shovel'][tier] };
  v.emit = rec => { v.inv.push(rec); }; exStats(v);
  VEHS.push(v); return v;
}
function removeVehicle(v) { world.removeRigidBody(v.b); if (v.bed) world.removeRigidBody(v.bed); VEHS.splice(VEHS.indexOf(v), 1); if (PL.veh === v) { PL.veh = null; PL.b.setEnabled(true); } }
function inBed(v, x, y) { const dx = x - v.bx, dy = y - v.by, c = Math.cos(v.ba), s = Math.sin(v.ba), lx = dx * c + dy * s, ly = -dx * s + dy * c; return lx > -0.15 && lx < v.L + 0.15 && ly < 0.25 && ly > -v.H - 1; }
function inAnyBed(x, y) { for (const v of VEHS) if (v.kind === 'truck' && inBed(v, x, y)) return true; return false; }
function nearestVehicle(p) { let best = null, bd = 3.2; for (const v of VEHS) { const q = v.b.translation(), d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = v; } } return best; }
function enterVehicle(v) {
  PL.veh = v; PL.b.setEnabled(false); PL.lad = false; PL.b.setGravityScale(1, true);
  if (v.kind === 'truck') tipOnce('truck', '<b>Dump truck.</b> <kbd>A</kbd>/<kbd>D</kbd> drive. Park against the stop-block at the cut and hold <kbd>W</kbd> to tip the bed. <kbd>E</kbd> gets out, <kbd>R</kbd> recovers it to the road.');
  else if (v.kind === 'dozer') tipOnce('dozer', '<b>Dozer.</b> The blade faces your mouse and follows its height. Drop it a little below the ground and drive: it cuts and carries. Raise it and the load spreads out. Push pay over the cut into the plant. <kbd>E</kbd> gets out.');
  else if (v.kind === 'mon') tipOnce('mon', '<b>Hydraulic monitor.</b> Hold <kbd>click</kbd> and the jet follows your mouse. It washes soft banks down and drives loose dirt along the ground: herd it to the cut. <kbd>A</kbd>/<kbd>D</kbd> drag the skid, <kbd>E</kbd> gets out.');
  else tipOnce('ex', '<b>Excavator.</b> The bucket follows your mouse and bites whatever it touches. Hold <kbd>click</kbd> to dump. <kbd>A</kbd>/<kbd>D</kbd> track, <kbd>E</kbd> gets out.');
}
function exitVehicle() {
  const v = PL.veh, q = v.b.translation(); PL.veh = null; PL.b.setEnabled(true);
  PL.b.setTranslation({ x: q.x, y: q.y - 1.5 * v.s - 0.8 }, true); PL.b.setLinvel({ x: 0, y: 0 }, true);
}
// A recovered machine leaves its load where it stood, as loose ground: recovery is not a way to haul.
function spill(v) {
  const p = v.b.translation(); if (!v.inv.length || p.x < CLAIM_X + 2) return; // on the haul road it is home already, and a pile there would bury the cut
  const c0 = clamp(colOf(p.x), colOf(PIT_X) + 4, COLS - 5), r = Math.max(0, rowOf(p.y) - 6); let g = 0, n = 0;
  while (v.inv.length) { g += v.inv.pop().gold; if (v.inv.length % BPC === 0) { deposit(c0 + (n++ % 9) - 4, r, g); g = 0; } }
  floater(p.x, p.y - 1.5, 'load left behind', '#fff', 13);
}
function resetVehicle(v) {
  v.b.setTranslation({ x: v.home, y: 0.12 - v.rest }, true); v.b.setRotation(0, true); v.b.setLinvel({ x: 0, y: 0 }, true); v.b.setAngvel(0, true);
  if (v.kind === 'ex') { v.rel.x = 2.4 * v.s; v.rel.y = -1.2 * v.s; } else v.tilt = 0;
}
// Ray-cast suspension: each wheel is a spring-damper strut, so ledges and holes are soaked up instead of snagging.
function suspension(v, p, vel, ca, sa) {
  const b = v.b, m = b.mass(), n = v.wheels.length, k = m * 150 / n, c = m * 12 / n, w = b.angvel(), maxL = v.rest + v.droop;
  let gnd = 0;
  for (let i = 0; i < n; i++) {
    const lx = v.wheels[i] * v.s, ox = p.x + ca * lx, oy = p.y + sa * lx;
    const hit = world.castRay(new R.Ray({ x: ox, y: oy }, { x: -sa, y: ca }), maxL, true, undefined, v.cut ? QVC : QV, undefined, b);
    const toi = hit ? hit.timeOfImpact : maxL; v.wlen[i] = toi;
    if (toi >= v.rest) continue;
    gnd++;
    const rx = ox - p.x, ry = oy - p.y, vs = (vel.x - w * ry) * -sa + (vel.y + w * rx) * ca;
    const f = clamp(k * (v.rest - toi) + c * vs, 0, k * 0.5) * DT;
    b.applyImpulseAtPoint({ x: sa * f, y: -ca * f }, { x: ox, y: oy }, true);
  }
  return gnd;
}
function tickVehicle(v) {
  const driven = PL.veh === v, b = v.b, p = b.translation(), vel = b.linvel(), a = b.rotation(), ca = Math.cos(a), sa = Math.sin(a), s = v.s;
  const ax = driven ? (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0) : 0;
  const cut = v.kind !== 'truck' && p.x < PIT_X + 0.3; // down the ramp: it runs behind the hopper and the sluice, so the machine no longer meets loose dirt
  if (cut !== !!v.cut) { v.cut = cut; for (let i = 0; i < b.numColliders(); i++) b.collider(i).setCollisionGroups(cut ? GVC : GV); }
  if (cut && p.x < YARD_X && driven) tipOnce('yard', '<b>The tailings yard.</b> Washed gravel heaps up here under the sluice tail, and when it buries the tail the plant chokes. ' + (v.kind === 'dozer' ? 'Drop the blade to the floor and push the heap left, off the bank: the creek takes it.' : 'Scoop the heap and dump it toward the creek, or over the bank into it.'));
  const gnd = suspension(v, p, vel, ca, sa);
  if (gnd) {
    const go = v.block && ax === v.f ? 0 : ax * (v.kind === 'dozer' ? 1 - 0.3 * v.inv.length / v.cap : 1); // a blade or shank that cannot cut holds the machine; a full blade is heavy
    vel.x += (go * v.spd - vel.x) * (ax ? 0.1 : 0.15);
    // spinning against a ledge: hop the wheels over it
    v.stuck = ax && !v.block && Math.abs(vel.x) < 0.8 ? (v.stuck || 0) + DT : 0;
    if (ax || Math.abs(vel.x) > 0.5) for (let k = 0; k < 2; k++) press(p.x + rand(-1, 1) * (v.wheels[v.wheels.length - 1] * v.s + 0.6), p.y);
    if (v.stuck > 0.45) { vel.y = -4.5; v.stuck = 0; }
    const now = b.linvel(); b.setLinvel({ x: vel.x, y: v.stuck === 0 && vel.y === -4.5 ? -4.5 : now.y }, true);
  }
  if (Math.abs(a) > 0.45) { const w = b.angvel(); b.setAngvel(w + (-a * 3 - w) * 0.15, true); } // never ends up on its roof
  v.spin += vel.x / v.wr * DT; v.thr = Math.abs(ax);
  if (p.y > Y0 + ROWS * CS + 5 || p.x < -2 || p.x > WORLD_W + 2) resetVehicle(v);
  if (v.kind === 'truck') {
    const want = driven && (keys.w || keys.arrowup || mouse.l);
    v.tilt = clamp(v.tilt + (want ? 0.9 : -1.3) * DT, 0, 0.98);
    v.bx = p.x + ca * v.pivot.x - sa * v.pivot.y + vel.x * DT; v.by = p.y + sa * v.pivot.x + ca * v.pivot.y + vel.y * DT; v.ba = a - v.tilt;
    v.bed.setNextKinematicTranslation({ x: v.bx, y: v.by }); v.bed.setNextKinematicRotation(v.ba);
    v.gate.setEnabled(v.tilt < 0.05);
    // the load rides as a count, not as loose balls: nothing bounces out on the road, and tipping pours it back out as dirt
    const cb = Math.cos(v.ba), sb = Math.sin(v.ba);
    if (v.tilt < 0.05) {
      const top = -v.H * (0.25 + 0.85 * v.inv.length / v.cap);
      for (let i = chunks.length - 1; i >= 0 && v.inv.length < v.cap; i--) { const ch = chunks[i]; if (ch.kind > K_ROCK) continue; const dx = ch.x - v.bx, dy = ch.y - v.by, lx = dx * cb + dy * sb, ly = -dx * sb + dy * cb; if (lx > 0 && lx < v.L && ly < 0.2 && ly > top) { v.inv.push({ gold: ch.gold, kind: ch.kind, v: ch.v }); killChunk(i); } }
    } else if (v.tilt > 0.45 && v.inv.length && S.up.sluice && hopN >= HOP_CAP && p.x < PIT_X + 4) {
      tipOnce('hopwait', 'The hopper is full. The bed holds the rest of the load until the plant catches up.'); // and nothing spills back over the haul road
    } else if (v.tilt > 0.45 && v.inv.length && (v.dumpT -= DT) <= 0) {
      v.dumpT = Math.max(v.dumpT, -DT) + 0.066 / SQ; sfx('drop', 0, 70);
      for (let k = 0, n = Math.floor(v.H * 0.8 / SP); k < n && v.inv.length; k++) { const lx = -0.12, ly = -0.12 - k * SP; spawnChunk(v.bx + cb * lx - sb * ly, v.by + sb * lx + cb * ly, v.inv.pop(), vel.x - cb * 3.5, vel.y - sb * 3.5); }
    }
    return;
  }
  if (v.kind === 'dozer') { tickDozer(v, driven, p, vel, a, ax); return; }
  if (v.kind === 'mon') { tickMonitor(v, driven, p); return; }
  // excavator arm: bucket centre chases the cursor, digs what it touches
  let bx = p.x + v.rel.x, by = p.y + v.rel.y;
  const ham = v.tool === 1, rad = ham ? 0.18 : v.br, full = ham || v.inv.length + BPC > v.cap; // the breaker tip digs nothing by leaning on it
  const f = bx >= p.x ? 1 : -1, py = p.y - 1.15 * s, lo = Math.abs(v.L1 - v.L2) + 0.5, hi = v.L1 + v.L2 - 0.1; let px = p.x + f * 0.35 * s;
  // The machine moving does not carry the bucket into the ground: the bucket stays where it was. Once the arm has no reach left to give, the bucket holds the machine.
  v.block = false;
  if (Math.hypot(v.bcx - bx, v.bcy - by) < 1 && discPen(bx, by, rad, ham) > discPen(v.bcx, v.bcy, rad, ham)) {
    const dx = v.bcx - px, dy = v.bcy - rad - py, d = Math.hypot(dx, dy) || 1, dd = clamp(d, lo, hi), sh = dd > Math.abs(dy) ? dx - Math.sign(dx) * Math.sqrt(dd * dd - dy * dy) : 9;
    bx = v.bcx; by = v.bcy;
    if (d !== dd && Math.abs(sh) < 0.2) { p.x += sh; px += sh; b.setTranslation(p, true); b.setLinvel({ x: 0, y: b.linvel().y }, true); v.block = true; v.f = (d > hi ? -1 : 1) * Math.sign(dx); }
    else if (d !== dd) { bx = px + dx / d * dd; by = py + dy / d * dd + rad; } // thrown about: the arm gives up and the bucket follows
  }
  if (driven) {
    let dx = mouse.wx - px, dy = mouse.wy - rad - py;
    const d = Math.hypot(dx, dy) || 1, dd = clamp(d, lo, hi);
    const txx = px + dx / d * dd, tyy = py + dy / d * dd + rad, mx = txx - bx, my = tyy - by, md = Math.hypot(mx, my);
    let moved = 0, hit = null; const push = clamp(md / 0.5, 0.3, 1);
    if (md > 0.01) {
      const st = Math.min(v.armSpd * DT, md), nx = bx + mx / md * st, ny = by + my / md * st, cur = discPen(bx, by, rad, ham), curH = cur && discPen(bx, by, rad, true), ox = bx, oy = by;
      // The bucket goes where the ground is not. Sunk in already (a bank slumped over it), it may only back out: never deeper, though it lifts up through loose dirt.
      const ok = (x, y) => { const n = discPen(x, y, rad, ham); return n === 0 || (cur > 0 && (n <= cur || (y < by && discPen(x, y, rad, true) <= curH))); };
      if (ok(nx, ny)) { bx = nx; by = ny; } else if (ok(nx, by)) bx = nx; else if (ok(bx, ny)) by = ny;
      moved = Math.hypot(bx - ox, by - oy) / DT;
      // Ground in the way takes the bucket's force. Cursor deep in the dirt presses hardest, and a bucket swung in from the air lands one heavy blow.
      if (!full && discPen(nx, ny, v.br)) {
        const blow = v.force * 0.12 * Math.min(1, v.air / 0.25) * Math.min(1, v.bv / v.armSpd); v.air = 0;
        hit = rip(v, nx, ny, bx, by, v.force * DT * push + blow);
        if (hit.n) { sfx('dig', 0, 70); puff(nx, ny + v.br * 0.4, Math.min(9, 2 + hit.n), '#8a6a3c', 2 + Math.min(4, hit.n), 0.45); }
        if (blow > 1 && hit.n > 2) { sfx('slam', 0, 150); cam.kick = Math.min(0.14, 0.02 * hit.n); puff(nx, ny + v.br * 0.4, 8, '#b08a55', 5, 0.5); }
      } else if (!full) v.air += DT;
    }
    v.bv = moved;
    if (ham) {
      // rock breaker: six blows a second into the nearest hard cell at the tip; enough of them and it shatters to rubble where it stands
      v.hamT -= DT;
      if (mouse.l && v.hamT <= 0) {
        v.hamT = 1 / 6; const ux = md > 0.01 ? mx / md : 0, uy = md > 0.01 ? my / md : 1, hx = bx + ux * 0.3, hy = by + uy * 0.3;
        let best = -1, bd = 0.36;
        for (let r = Math.max(0, rowOf(hy - 0.6)), r1 = Math.min(ROWS - 1, rowOf(hy + 0.6)); r <= r1; r++) for (let c = Math.max(0, colOf(hx - 0.6)), c1 = Math.min(COLS - 1, colOf(hx + 0.6)); c <= c1; c++) {
          if (!BRKTO[typ[r * COLS + c]]) continue;
          const ex = (c + 0.5) * CS - hx, ey = Y0 + (r + 0.5) * CS - hy, q = ex * ex + ey * ey; if (q < bd) { bd = q; best = r * COLS + c; }
        }
        if (best >= 0 && best % COLS >= lockCol) { offClaim(); best = -1; }
        if (best >= 0) {
          const t = typ[best], c = best % COLS, r = (best / COLS) | 0, cx = (c + 0.5) * CS, cy = Y0 + (r + 0.5) * CS;
          dmg[best] += v.force * BRK[S.up.breaker] / 4; sfx('clink', 0, 50); puff(cx, cy, 2, '#ffe9a8', 3, 0.2, 0, 0.04); cam.kick = Math.max(cam.kick || 0, 0.015);
          if (dmg[best] >= TOUGH[t] * 0.25) { for (const k of [best - 1, best + 1, best - COLS, best + COLS]) if (k >= 0 && k < typ.length && BRKTO[typ[k]]) dmg[k] += TOUGH[typ[k]] * 0.1; // the crack runs on into its neighbours
            setCell(c, r, BRKTO[t], gold[best]); queueCollapse(c, r); queueNear(c, r); wakeNear(cx, cy, 1.5); sfx('crunch', 0, 60); puff(cx, cy, 6, '#b9b2a4', 3, 0.5); cam.kick = 0.05; }
        } else sfx('drop', 0, 160);
      }
    }
    // overmatched: the bucket shudders, the engine lugs, and the push comes back through the boom and lifts the tracks
    const stuck = hit && !hit.n && hit.stop > 0;
    v.strain = lerp(v.strain, stuck ? push : v.block && ax === v.f ? 1 : 0, 0.12); v.strainT = stuck && hit.stop >= 7 ? v.strainT + DT : 0;
    if (stuck) {
      b.applyImpulseAtPoint({ x: -mx / md * b.mass() * 9 * DT * push, y: -my / md * b.mass() * 9 * DT * push }, { x: px, y: py }, true);
      if (hit.stop >= 7) { sfx('groan', 0, 180); if (Math.random() < 0.25) { sfx('clink', 0, 200); puff(bx, by + v.br * 0.7, 2, '#ffe9a8', 3, 0.2, 0, 0.04); } }
      if (hit.stop === Infinity) tipOnce('exrock', 'Solid ground. No bucket breaks that.');
      else if (v.strainT > 1.2) tipOnce('extough', 'Tough ground. It will break, slowly: hold the bucket hard against it. More <b>Breakout Force</b> rips it faster, and a narrower bucket bites better than a wide one.');
    }
    v.dumpT -= DT;
    if (!ham && mouse.l && v.inv.length) {
      v.dumpAnim = Math.min(1, v.dumpAnim + DT * 5);
      if (v.dumpT <= 0 && v.dumpAnim > 0.6) { for (let k = 0, n = Math.floor(v.br * 1.6 / SP); k < n && v.inv.length; k++) spawnChunk(bx + (k - (n - 1) / 2) * SP, by + v.br * 0.6, v.inv.pop(), rand(-0.2, 0.2), 3.5); v.dumpT = Math.max(v.dumpT, -DT) + 0.05 / SQ; v.lastDump = S.time; sfx('drop', 0, 70); }
    } else v.dumpAnim = Math.max(0, v.dumpAnim - DT * 4);
    if (!ham && !mouse.l && S.time - v.lastDump > 0.7 && v.inv.length < v.cap) {
      let n = 0; const rr = (v.br + 0.15) * (v.br + 0.15);
      for (let i = chunks.length - 1; i >= 0 && n < 6 * GRAIN && v.inv.length < v.cap; i--) {
        const ch = chunks[i]; if (ch.kind > K_ROCK) continue;
        const ex = ch.x - bx, ey = ch.y - by;
        if (ex * ex + ey * ey < rr && ch.x > PIT_X + 0.3) { v.inv.push({ gold: ch.gold, kind: ch.kind, v: ch.v }); killChunk(i); n++; }
      }
    }
  } else { v.dumpAnim = Math.max(0, v.dumpAnim - DT * 4); v.strain = 0; }
  v.rel.x = bx - p.x; v.rel.y = by - p.y; v.bcx = bx; v.bcy = by;
}
// arm joints for drawing (two-link IK, elbow up)
function exArm(v) {
  const p = v.b.translation(), a = v.b.rotation(), s = v.s, f = v.bcx >= p.x ? 1 : -1;
  const lx = f * 0.35 * s, ly = -1.15 * s, px = p.x + Math.cos(a) * lx - Math.sin(a) * ly, py = p.y + Math.sin(a) * lx + Math.cos(a) * ly;
  const wx = v.bcx + v.strain * rand(-0.025, 0.025), wy = v.bcy - v.br + v.strain * rand(-0.025, 0.025), dx = wx - px, dy = wy - py, L = clamp(Math.hypot(dx, dy), Math.abs(v.L1 - v.L2) + 0.05, v.L1 + v.L2 - 0.01);
  const base = Math.atan2(dy, dx), A = Math.acos(clamp((v.L1 * v.L1 + L * L - v.L2 * v.L2) / (2 * v.L1 * L), -1, 1)), ea = base - f * A;
  return { f, px, py, ex: px + Math.cos(ea) * v.L1, ey: py + Math.sin(ea) * v.L1, wx, wy };
}

// ---------- wash plant: hopper -> crusher -> sluice -> tailings
const SA = { x: 28.9, y: 3.95 }, SB = { x: 13.5, y: 5.34 }; // the sluice runs out over the tailings yard and drops its tailings in the middle of it
const SLEN = Math.hypot(SB.x - SA.x, SB.y - SA.y), SU = { x: (SB.x - SA.x) / SLEN, y: (SB.y - SA.y) / SLEN }, SN = { x: -SU.y, y: SU.x };
const DRUMS_X = [27.42, 28.38], DRUM_Y = 3.15, DRUM_R = 0.46; // the nip between the rolls is 4 cm: narrower than the finest piece, so nothing slips through unmetered
let plantCols = [], plantSegs = [];
const RAMP_L = Math.hypot(PIT_X - RAMP_X, YARD_Y), STACK = { x: 10.75, y: 4.2 }; // STACK: where the stacker belt of a Wash Plant drops its tailings
// Where tailings land, how full the yard is under that point (1: the heap has buried it and the sluice is blinded), and the row of the ground's top in a column.
const tailOut = () => S.up.sluice >= 2 ? STACK : { x: SB.x - 0.25, y: SB.y + 0.15 };
const topRow = c => { let r = 0; while (r < ROWS && !solid(c, r)) r++; return r; };
const tailFill = () => { const o = tailOut(); return clamp((YARD_Y - Y0 - topRow(colOf(o.x)) * CS) / (YARD_Y - o.y - 0.25), 0, 1); };
let tailV = 0, washT = 0, tailFull = false, tailBlind = false, tailSay = 0, creekI = 0; // tailBlind: the heap is over the tail this tick, and the rolls wait; tailFull: the same, held until a fair bite is out of the heap, for the HUD
const flakes = [], flow = () => S.up.sluice >= 2 ? 3.4 : 2.2; // water speed down the sluice, m/s
function seg(x1, y1, x2, y2, th = 0.07) {
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
  plantCols.push(world.createCollider(R.ColliderDesc.cuboid(len / 2, th).setTranslation((x1 + x2) / 2, (y1 + y2) / 2).setRotation(Math.atan2(dy, dx)).setFriction(0.3).setCollisionGroups(GPL)));
  plantSegs.push([x1, y1, x2, y2]);
}
function buildPlant() {
  for (const c of plantCols) world.removeCollider(c, true);
  plantCols = []; plantSegs = [];
  plantCols.push(world.createCollider(R.ColliderDesc.cuboid(0.13, 0.8).setTranslation(30.14, -0.8).setCollisionGroups(GS)));
  seg(TUB_X0, 4.5, TUB_X0, PIT_Y);
  // the ramp into the cut is a deck only machines and boots meet, and a rail at the creek bank keeps machines out of the water
  plantCols.push(world.createCollider(R.ColliderDesc.cuboid(RAMP_L / 2, 0.1).setTranslation((PIT_X + RAMP_X) / 2 + 0.1 * YARD_Y / RAMP_L, YARD_Y / 2 + 0.1 * (PIT_X - RAMP_X) / RAMP_L).setRotation(-Math.atan2(YARD_Y, PIT_X - RAMP_X)).setFriction(0.9).setCollisionGroups(grp(RAMP, VEH | PLY))));
  plantCols.push(world.createCollider(R.ColliderDesc.cuboid(0.1, 0.6).setTranslation(CREEK_X + 0.4, YARD_Y - 0.6).setCollisionGroups(grp(RAIL, VEH))));
  if (!S.up.sluice) return;
  seg(24.8, -1.6, 24.8, 0.5); // backboard: a backed-up hopper heaps against it instead of spilling past the rolls
  seg(24.8, 0.5, 27.3, 2.7); seg(30, 1.7, 28.5, 2.7);
  seg(27.3, 2.7, 26.95, 2.95); seg(26.95, 2.95, 26.95, 3.45); // box in the feed rolls
  seg(28.5, 2.7, 28.9, 2.95); seg(28.9, 2.95, 28.9, 4.05);
  const n = plantSegs.length;
  seg(SA.x - SN.x * 0.07, SA.y - SN.y * 0.07, SB.x - SN.x * 0.07, SB.y - SN.y * 0.07);
  for (let k = 2; k < SLEN - 0.5; k++) { const x = SA.x + SU.x * k + SN.x * 0.03, y = SA.y + SU.y * k + SN.y * 0.05; seg(x, y, x + SU.x * 0.08, y + SU.y * 0.08, 0.03); }
  plantSegs.length = n; // sluice is drawn on its own
  // The rolls only look as if they turn. Rolls that really gripped would drag balls through the nip faster than the feed rate, and that pace is the whole plant.
  for (const x of DRUMS_X) plantCols.push(world.createCollider(R.ColliderDesc.ball(DRUM_R).setFriction(0.3).setTranslation(x, DRUM_Y).setCollisionGroups(GPL)));
}
// Everything goes through the feed rolls, one ball at a time, lowest first: that pace is the plant's throughput and the hopper backs up behind it.
// Raw rock goes through slowly unless a jaw crusher above the rolls has broken it. Nothing can jam: the rolls lift each ball out and set it down below.
let feedT = 0, jawT = 0, hopN = 0, shakeAcc = 0, shakeAt = 0, shakeFx = 0;
function tickPlant() {
  feedT -= DT; jawT -= DT;
  let feed = null, jaw = null; hopN = 0;
  for (let i = chunks.length - 1; i >= 0; i--) {
    const ch = chunks[i];
    if (ch.x > PIT_X - 0.1 && ch.x < PIT_X + 0.7 && ch.y < 0 && ch.rest > 0.4) ch.b.applyImpulse({ x: -1.2 * ch.b.mass(), y: 0 }, true); // nothing loiters on the lip of the cut
    if (ch.x > PIT_X + 0.2) continue;
    if (ch.x < CREEK_X + 0.2 && ch.y > YARD_Y + 0.1) { puff(ch.x, YARD_Y + 0.3, 4, '#bfe3f7', 2, 0.4, 8); sfx('splash', 0, 150); killChunk(i); continue; }
    if (S.up.sluice) {
      if (!ch.fed && ch.x > 24.8 && ch.y < 3.7 && ch.kind <= K_PEBBLE) {
        hopN++;
        const v = ch.b.linvel();
        if (ch.y > 1.6 && v.x * v.x + v.y * v.y < 0.25) { const m = ch.b.mass(); ch.b.applyImpulse({ x: rand(-0.7, 0.7) * m, y: rand(-0.6, 0.1) * m }, true); } // the throat shakes, so nothing arches over it
        if (S.up.crush && ch.kind === K_ROCK && ch.y > 1.7 && ch.y < 2.5 && (!jaw || ch.y > jaw.y)) jaw = ch;
        if (ch.y >= 2.5 && ch.y < 3.3 && ch.x > 26.95 && ch.x < 28.9 && (!feed || ch.y > feed.y)) feed = ch;
      }
      const rx = ch.x - SA.x, ry = ch.y - SA.y, s = rx * SU.x + ry * SU.y, h = rx * SN.x + ry * SN.y;
      if (s > -0.3 && s < SLEN + 0.3 && h > -0.2 && h < 1.1 && ch.x < 28.9) {
        if (!ch.relS) ch.relS = rand(2, SLEN - 2.5);
        const v = ch.b.linvel(), m = ch.b.mass(), dv = (flow() - (v.x * SU.x + v.y * SU.y)) * 6 * DT;
        let ix = SU.x * dv * m, iy = SU.y * dv * m;
        if (Math.random() < 0.1) { ix += SN.x * 2 * m; iy += SN.y * 2 * m; } // turbulence hops it over the riffles
        ch.b.applyImpulse({ x: ix, y: iy }, true);
        if (!ch.done && s > ch.relS) {
          ch.done = true; const got = ch.gold * REC.sluice;
          S.conc += got; if (got * GRAIN > 0.05 && flakes.length < 160) { const k = Math.ceil(s), n = Math.min(3, 1 + Math.floor(Math.log2(1 + got * GRAIN))); for (let q = 0; q < n; q++) flakes.push({ x: SA.x + SU.x * (k - 0.18 - q * 0.07) + SN.x * 0.06, y: SA.y + SU.y * (k - 0.18 - q * 0.07) + SN.y * 0.06, life: 7 }); }
          S.tail++; tailV += ch.v * TAIL_KEEP; ch.gold = 0; ch.kind = K_TAIL;
        }
      }
    }
    if (ch.kind === K_TAIL && (ch.x < SB.x || ch.rest > 1)) { ch.fade += DT; if (ch.fade > (S.up.sluice >= 2 ? 0 : 0.5)) killChunk(i); } // off the tail: its gravel lands as ground (below), the rest is silt for the creek
  }
  if (jaw && jawT <= 0) {
    jawT = Math.max(jawT, -DT) + 1 / JAW; const q = jaw.b.linvel();
    spawnChunk(jaw.x, jaw.y, { gold: jaw.gold, kind: K_PEBBLE, v: jaw.v }, q.x, q.y);
    if (Math.random() < 0.3) puff(jaw.x, jaw.y, 3, '#c9c2b6', 2, 0.4); sfx('crunch', 0, 70); shakeFx = 0.12;
    killChunk(chunks.indexOf(jaw));
  }
  if (feed && feedT <= 0 && !tailBlind) {
    const rock = feed.kind === K_ROCK;
    feedT = Math.max(feedT, -DT) + 1 / (rock ? ROCK_FEED : FEED[S.up.sluice]);
    spawnChunk(27.9 + rand(-0.3, 0.3), 3.74, feed.kind === K_DIRT ? { gold: feed.gold, kind: K_DIRT, v: feed.v } : { gold: feed.gold, kind: K_PEBBLE, v: feed.v, r: FINE_R }, rand(-0.6, 0.1), 1.5).fed = true;
    if (rock) { puff(27.9, 3.2, 4, '#c9c2b6', 2, 0.4); sfx('crunch', 0, 70); shakeFx = 0.12; }
    killChunk(chunks.indexOf(feed));
    if (rock && !S.up.crush && hopN > 30 * GRAIN) tipOnce('hoprock', 'Rock goes through the feed rolls a piece at a time, and everything behind it waits. A <b>Jaw Crusher</b> breaks it small first, and then it washes as fast as dirt.');
    else if (hopN > 200 * GRAIN && S.up.sluice < 2) tipOnce('hopfull', 'The hopper is backing up: a sluice box only washes so fast. A <b>Wash Plant</b> runs three times the water.');
  }
  if (S.up.shake && S.conc > 0) {
    const amt = Math.min(S.conc, Math.max(S.conc * 0.9, 6) * DT); S.conc -= amt; S.gold += amt; S.stats.career += amt; shakeAcc += amt;
    if (shakeAcc > 5 && S.time - shakeAt > 1.2) { shakeAt = S.time; floater(25.3, 4.9, '+$' + (shakeAcc * saleMult()).toFixed(0)); sfx('gold', shakeAcc, 200); shakeAcc = 0; }
  }
  for (let i = flakes.length - 1; i >= 0; i--) if ((flakes[i].life -= DT) <= 0) { flakes[i] = flakes[flakes.length - 1]; flakes.pop(); }
  if (S.up.sluice) {
    const o = tailOut(), c = colOf(o.x);
    for (; tailV >= 1; tailV--) deposit(c, rowOf(o.y), 0);
    if ((washT -= DT) <= 0) { washT = TAIL_WASH; const r = topRow(c); if (r < ROWS && typ[r * COLS + c] === T_FILL) { setCell(c, r, 0, 0); queueNear(c, r); } }
    const f = tailFill(); tailBlind = f >= 1; tailFull = tailBlind || (tailFull && f > 0.9); // buried, the plant is choked, not dead: it passes what the water cuts away. Nothing jams for good
    if (f > 0.8) tipOnce('tail', '<b>Tailings are heaping up</b> under the sluice tail. When they bury it the plant chokes down to a trickle. Take a dozer down the ramp into the cut and push the heap off into the creek. An excavator bucket or a shovel will shift it too.');
    if (tailFull && S.time > tailSay) { tailSay = S.time + 4; floater(o.x, o.y - 0.9, 'buried in tailings: plant choked', '#e0604a', 15); }
  }
  // the creek takes whatever loose ground reaches it
  creekI = (creekI + 1) % colOf(CREEK_X); { const r = topRow(creekI); if (r < ROWS && SOFT[typ[r * COLS + creekI]]) { setCell(creekI, r, 0, 0); queueNear(creekI, r); puff((creekI + 0.5) * CS, YARD_Y + 0.4, 3, '#bfe3f7', 2, 0.4, 8); } }
}

// ---------- catalog
const CAT = [
  { k: 'land', name: 'Ground', sec: 'The Ground', tiers: [
    { n: 'Discovery Tract', d: 'Thirty-two metres of easy ground past the stakes.' },
    { n: 'Second Tract', c: 3000, d: '' },
    { n: 'Third Tract', c: 8000, d: '' }] },
  { k: 'discover', sec: 'Prospecting & Digging', name: 'Discovery', tiers: [
    { n: 'Test Pan', d: 'Q: pan a sample from the ground under your boots.' },
    { n: 'Metal Detector', c: 350, d: 'Live signal meter as you walk. Samples read deeper.' },
    { n: 'Core Drill', c: 1400, d: 'Q: pull a core all the way to bedrock.' },
    { n: 'Seismic Survey', c: 4000, d: 'Maps every deposit on the claim.' }] },
  { k: 'dig', name: 'Excavating', tiers: [
    { n: 'Shovel', d: 'Digs topsoil and gravel.' },
    { n: 'Pick & Spade', c: 250, d: 'Bigger bite. Breaks hardpan.' },
    { n: 'Mini Excavator', c: 1800, d: 'Tracks, a boom, and a bucket that follows your mouse. Hold click to dump.' },
    { n: 'Excavator', c: 7000, d: 'Bigger frame: longer reach, twice the bucket, nearly twice the force.' },
    { n: 'Mining Shovel', c: 14000, d: 'The biggest frame there is. Moves mountains.' }] },
  { k: 'bucket', name: 'Bucket', req: 'dig', reqLv: 2, reqMsg: 'Needs an excavator first.', tiers: [
    { n: 'Trenching Bucket', d: 'Narrow. Small loads, but it bites hard ground well.' },
    { n: 'General Bucket', c: 700, d: 'Half as much again per scoop.' },
    { n: 'Mass-Excavation Bucket', c: 2000, d: 'More than twice the load. Its wide lip wants strong hydraulics in hard ground.' }] },
  { k: 'force', name: 'Breakout Force', req: 'dig', reqLv: 2, reqMsg: 'Needs an excavator first.', tiers: [
    { n: 'Stock Hydraulics', d: 'Rips soil and gravel. Hardpan is slow going, fractured bedrock slower still.' },
    { n: 'Tiger Teeth', c: 600, d: 'Sharp teeth put the force on a point. +60% digging force.' },
    { n: 'High-Pressure Pump', c: 1800, d: 'Hardpan stops being a fight. 2.6x stock force.' },
    { n: 'Heavy Rams', c: 4500, d: 'Tears into fractured bedrock, where the best gold hides. 4.2x stock force.' }] },
  { k: 'breaker', name: 'Rock Breaker', req: 'dig', reqLv: 2, reqMsg: 'Needs an excavator first.', tiers: [
    { n: 'None', d: 'Reef quartz laughs at a bucket.' },
    { n: 'Hydraulic Hammer', c: 2600, d: 'Q in the excavator swaps bucket for hammer. Hold click on hard ground and it shatters to rubble where it stands. Slow, exact, and nothing but solid bedrock resists it.' },
    { n: 'Heavy Hammer', c: 6500, d: 'More than twice the blow.' }] },
  { k: 'haul', sec: 'Moving Dirt', name: 'Hauling', tiers: [
    { n: 'Buckets', d: 'Carry 2 yards by hand.' },
    { n: 'Wheelbarrow', c: 200, d: 'Carry 4 yards by hand.' },
    { n: 'Dump Truck', c: 1900, d: '30 yards a trip. Load it, drive it to the cut, tip the bed.' },
    { n: 'Rock Truck', c: 6500, d: '70 yards a trip and more speed.' }] },
  { k: 'dozer', name: 'Dozing', tiers: [
    { n: 'None', d: 'No blade on the claim.' },
    { n: 'Dozer', c: 3400, d: 'The blade follows your mouse. Cuts a layer, carries 10 yards, fills the hollows, and shoves pay straight over the cut. Takes the ramp into the cut to push tailings off into the creek. Best on short pushes.' },
    { n: 'Big Dozer', c: 8000, d: '18-yard blade and nearly twice the push.' },
    { n: 'Mine Dozer', c: 16000, d: '30-yard blade. Strips a claim in an afternoon.' }] },
  { k: 'ripper', name: 'Ripping', req: 'dozer', reqMsg: 'Needs a dozer first.', tiers: [
    { n: 'None', d: 'Hard ground has to be fought with the bucket.' },
    { n: 'Ripper Shank', c: 1300, d: 'Hold click to drop the shank behind the dozer. Hardpan it passes through turns to loose dirt, fractured bedrock to rubble.' },
    { n: 'Deep Ripper', c: 3500, d: 'Rips half as deep again with twice the pull.' }] },
  { k: 'monitor', name: 'Hydraulic Monitor', tiers: [
    { n: 'None', d: 'No water on the claim.' },
    { n: 'Hand Giant', c: 1500, d: 'A water cannon on a skid. E to man it, A / D to drag it, the jet follows your mouse: hold click. It washes soft banks down and drives loose dirt along the ground, over the cut and into the plant. It thaws frozen muck. Hardpan shrugs it off.' },
    { n: 'Big Giant', c: 4200, d: 'Twice the pressure and half again the reach.' }] },
  { k: 'sluice', sec: 'Wash Plant', name: 'Sluicing', tiers: [
    { n: 'None', d: 'Every yard is panned by hand, and a pan loses half the gold.' },
    { n: 'Sluice Box', c: 500, d: 'Dump into the hopper. Feed rolls pull the dirt down and water does the work: about 35 yards a minute, and it catches most of the gold. Dump faster than that and the hopper backs up. Washed gravel heaps under its tail and has to be pushed clear now and then.' },
    { n: 'Wash Plant', c: 3200, d: 'Three times the water. Washes about 100 yards a minute, enough to keep up with trucks. A stacker belt throws the tailings out over the yard, so it takes three times the washing before it needs clearing.' }] },
  { k: 'crush', name: 'Crushing', req: 'sluice', tiers: [
    { n: 'Feed Rolls', d: 'They chew through rock a piece at a time, 15 yards a minute, and the dirt behind it waits.' },
    { n: 'Jaw Crusher', c: 1500, d: 'Breaks rock small above the rolls. Hardpan and bedrock wash as fast as dirt.' }] },
  { k: 'shake', name: 'Clean-up', req: 'sluice', tiers: [
    { n: 'Gold Pan', d: 'Hold E at the tub to clean up concentrate.' },
    { n: 'Shaker Table', c: 2200, d: 'Cleans up the concentrate by itself. No more trips down to the tub.' }] },
];
function applyUpgrades() {
  buildPlant();
  const want = { truck: S.up.haul - 2, ex: S.up.dig - 2, dozer: S.up.dozer - 1, mon: S.up.monitor - 1 }, make = { truck: makeTruck, ex: makeEx, dozer: makeDozer, mon: makeMonitor };
  for (const kind in want) {
    let v = VEHS.find(q => q.kind === kind);
    let load = null;
    if (v && v.tier !== want[kind]) { if (PL.veh === v) exitVehicle(); load = v.inv; removeVehicle(v); v = null; }
    if (!v && want[kind] >= 0) { v = make[kind](want[kind]); if (load) v.inv.push(...load.slice(0, v.cap)); }
  }
  { const ex = VEHS.find(q => q.kind === 'ex'); if (ex) exStats(ex); }
  lockCol = colOf(TRACT_END[S.up.land]);
  if (S.up.discover >= 3 && !S.surveyed) { known.fill(1); S.surveyed = true; drawAllTerrain(); }
  $('detWrap').hidden = S.up.discover < 1;
}

// ---------- save / load (taken at the start of every season)
function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); }
function unb64(s) { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
function save() {
  try {
    const g16 = new Uint16Array(gold.length); for (let i = 0; i < gold.length; i++) g16[i] = Math.min(65535, Math.round(gold[i] * 40));
    localStorage.setItem(SAVE_KEY, JSON.stringify({ seed: S.seed, season: S.season, cash: S.cash, loan: S.loan, up: S.up, flags: S.flags, deed: S.deed, stats: S.stats, tips: S.tips, typ: b64(typ), gold: b64(new Uint8Array(g16.buffer)), known: b64(known) }));
  } catch (e) { console.warn('save failed', e); }
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(SAVE_KEY)); if (!d || !d.typ) return false;
    const t = unb64(d.typ), g16 = new Uint16Array(unb64(d.gold).buffer), k = unb64(d.known);
    if (t.length !== typ.length || g16.length !== gold.length) return false;
    Object.assign(S, { seed: d.seed, season: d.season, cash: d.cash, loan: d.loan || 0, up: Object.assign(S.up, d.up), flags: d.flags || [], deed: !!(d.deed || d.won), stats: Object.assign(S.stats, d.stats), tips: d.tips || {} });
    typ.set(t); known.set(k); for (let i = 0; i < gold.length; i++) gold[i] = g16[i] / 40;
    for (let c = 0; c < COLS; c++) surf0[c] = Math.round((surfY((c + 0.5) * CS) - Y0) / CS);
    for (let c = 0; c < colOf(PIT_X); c++) for (let r = 0; r < ROWS; r++) { const i = r * COLS + c; if (r >= surf0[c]) typ[i] = T_PAD; else if (typ[i] === T_PAD) typ[i] = 0; } // a save from before the tailings yard was dug
    return true;
  } catch (e) { return false; }
}
const hasSave = () => { try { return !!localStorage.getItem(SAVE_KEY); } catch (e) { return false; } };

// ---------- seasons, shop, screens
function showModal(html) { const m = $('modal'); m.innerHTML = '<div class="sheet">' + html + '</div>'; m.classList.add('on'); }
function hideModal() { $('modal').classList.remove('on'); $('modal').style.background = ''; }
function startSeason() {
  S.gold = 0; S.conc = 0; S.tail = 0; S.t = SEASON_LEN; S.warned = 0; tailV = 0;
  S.price = Math.round(OZ * (0.9 + mulberry(S.seed + S.season * 977)() * 0.25) / 10) * 10;
  for (let i = chunks.length - 1; i >= 0; i--) killChunk(i);
  collapseQ.length = 0; PL.inv.length = 0; flakes.length = 0;
  if (PL.veh) exitVehicle();
  PL.b.setTranslation({ x: 32, y: -0.8 }, true); PL.b.setLinvel({ x: 0, y: 0 }, true); PL.lad = false; PL.b.setGravityScale(1, true);
  for (const v of VEHS) { resetVehicle(v); if (v.inv) v.inv.length = 0; }
  save(); hideModal(); S.mode = 'play'; $('hud').hidden = false;
  toast('<b>Season ' + S.season + '.</b> ' + claim().n + '. Gold is at ' + money(S.price) + '/oz. Lease of <b>' + money(leaseFor(S.season)) + '</b> is due at freeze-up' + '.' + (S.loan > 0 ? ' The bank is owed ' + money(S.loan) + '.' : ''), 6000);
}
function endSeason() {
  S.mode = 'summary'; sfx('horn'); if (engine) engine.g.gain.value = 0;
  while (S.intN < 4) accrue();
  const lease = S.deed ? 0 : leaseFor(S.season), half = S.conc * 0.5, rev = (S.gold + half) * saleMult(), pay = loanDue(), int = S.int, net = rev - lease - pay;
  S.cash += net; S.loan -= pay; if (S.loan < 1) S.loan = 0; S.int = 0; S.intN = 0;
  let h = '<h2>Freeze-up — Season ' + S.season + '</h2><p class="sub">The creek is icing over. Time to settle up.</p><table class="ledger">';
  h += row('Gold recovered', ozs(S.gold));
  if (half > 0.01) h += row('Unpanned concentrate, sold rough at half', ozs(half));
  h += row('Gold price', money(S.price) + ' / oz');
  h += row('Sale', '<span class="pos">' + money(rev) + '</span>');
  if (pay > 0) h += row('The bank: ' + money(int) + ' interest and a tenth of the balance · ' + (S.loan > 0 ? money(S.loan) + ' still owed' : 'loan cleared'), '<span class="neg">' + money(-pay) + '</span>');
  h += S.deed ? row('Lease on the claim', 'none: deed held') : row('Lease on the claim', '<span class="neg">' + money(-lease) + '</span>');
  h += row('Season profit', '<span class="' + (net >= 0 ? 'pos' : 'neg') + '">' + money(net) + '</span>', 'tot');
  h += row('Cash in the bank', money(S.cash)) + '</table>';
  if (S.cash < 0) {
    S.mode = 'over'; try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    h += '<p><b>You could not pay what you owe.</b> The claim goes back to the landowner. You lasted ' + S.season + ' season' + (S.season > 1 ? 's' : '') + ' and pulled ' + ozs(S.stats.career) + ' out of the ground.</p><div class="btns"><button class="btn" id="mA">Stake a new claim</button></div>';
    showModal(h); $('mA').onclick = () => location.reload();
    return;
  }
  h += '<p class="sub">' + (net > lease ? 'A fine season. Spend it wisely.' : net >= 0 ? 'You made the lease. Better ground and better gear will make the next one easier.' : 'A losing season, covered from savings. Find richer ground.') + '</p>';
  h += '<div class="btns"><button class="btn" id="mA">Open the supply catalog</button></div>';
  showModal(h); $('mA').onclick = () => { S.season++; openShop(true); };
}
// what the outfit fetches on the way out of the country: half of everything paid into the catalog
const gearValue = () => CAT.reduce((a, c) => a + c.tiers.slice(1, S.up[c.k] + 1).reduce((b, t) => b + t.c, 0), 0) / 2;
const estate = () => S.cash - S.loan + (S.deed ? DEED : 0) + gearValue();
const bestScore = () => { try { return +localStorage.getItem(BEST_KEY) || 0; } catch (e) { return 0; } };
const row = (a, b, cls) => '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td>' + a + '</td><td>' + b + '</td></tr>';
function openShop(between) {
  if (!between) { if (S.mode !== 'play') return; S.mode = 'shop'; if (engine) engine.g.gain.value = 0; }
  let h = '<div class="row shophead"><div><h2>Supply Catalog</h2><p class="sub">' + (between ? 'Winter. ' + (S.deed ? 'No lease to make' : 'Next lease: ' + money(leaseFor(S.season)) + ', due at the end of season ' + S.season) + '.' : 'Delivered to the claim the moment you pay.') + '</p></div><div style="text-align:right"><span class="lbl" style="color:#6b5a3a">Cash</span><div class="big" style="font-size:30px">' + money(S.cash) + '</div></div></div>';
  let sec = '';
  for (const cat of CAT) {
    const lv = S.up[cat.k], cur = cat.tiers[lv], nx = cat.tiers[lv + 1], locked = cat.req && S.up[cat.req] < (cat.reqLv || 1);
    if (cat.sec) { h += (sec ? '</div>' : '') + '<h3 class="sec">' + cat.sec + '</h3><div class="grid">'; sec = cat.sec; }
    h += '<div class="card' + (cat.k === 'land' ? ' feat' : '') + '"><div class="row"><h3>' + cat.name + '</h3><div class="pips">' + cat.tiers.slice(1).map((t, i) => '<i class="' + (i < lv ? 'on' : '') + '"></i>').join('') + '</div></div><div class="pic">' + icon(cat.k, lv || +(cur.n === 'None'), cur.n === 'None' || locked) + '<div class="own">' + cur.n + '</div><div class="sub">' + cur.d + '</div></div>';
    if (nx) h += '<div class="next"><div class="row"><b>' + nx.n + '</b><button class="btn" data-buy="' + cat.k + '"' + (S.cash < nx.c || locked ? ' disabled' : '') + '>' + money(nx.c) + '</button></div><div class="sub">' + (locked ? cat.reqMsg || 'Needs a sluice box first.' : nx.d) + '</div></div>';
    else h += '<div class="next sub">' + (cat.k === 'land' ? 'The whole claim is under lease.' : 'Top of the line.') + '</div>';
    h += '</div>';
  }
  h += '</div><h3 class="sec">Town</h3><div class="grid">';
  h += '<div class="card"><h3>The Deed</h3><div class="own">' + (S.deed ? 'The ground is yours' : 'Leased ground') + '</div><div class="sub">' + (S.deed ? 'No lease at freeze-up, ever again. The deed sells for what you paid when you retire.' : 'Own the claim and the lease stops for good. Land holds its price: the deed sells for what you paid when you retire.' + (S.loan > 0 ? ' The landowner will not sell while the bank holds a note on you.' : '')) + '</div>' + (S.deed ? '' : '<div class="next"><div class="row"><b>Title to the land</b><button class="btn" ' + (S.cash < DEED || S.loan > 0 ? 'disabled ' : '') + 'data-buy="deed">' + money(DEED) + '</button></div></div>') + '</div>';
  { const room = Math.max(0, creditFor(S.season) - S.loan), bor = Math.min(LOAN_STEP, room), rep = Math.min(LOAN_STEP, S.loan, Math.max(0, S.cash));
    h += '<div class="card"><h3>The Bank</h3><div class="own">' + (S.loan > 0 ? 'Owed ' + money(S.loan) : 'No debt') + '</div><div class="sub">Lends up to ' + money(creditFor(S.season)) + '. ' + LOAN_RATE * 100 + '% interest every 30 days. Due at freeze-up: that interest plus a tenth of the balance' + (S.loan > 0 ? ', ' + money(loanDue()) + ' so far' : '') + '.</div><div class="next"><div class="row"><b>Borrow</b><button class="btn" data-buy="borrow"' + (bor < 1 ? ' disabled' : '') + '>+' + money(bor || LOAN_STEP) + '</button></div>' + (S.loan > 0 ? '<div class="row" style="margin-top:6px"><b>Pay down</b><span><button class="btn" data-buy="repay"' + (rep < 1 ? ' disabled' : '') + '>' + money(rep || Math.min(LOAN_STEP, S.loan)) + '</button> <button class="btn" data-buy="repayall"' + (S.cash < S.loan ? ' disabled' : '') + '>All</button></span></div>' : '') + '</div></div>'; }
  { const e = estate(), can = e >= RETIRE;
    h += '<div class="card" style="background:#2b2115;color:#efe2c4"><h3 style="color:#f4c430">Retirement</h3><div class="own">Your outfit is worth ' + money(e) + '</div><div class="sub" style="color:#c9b78d">Cash, the deed, and your gear sold at half price, less the bank. Sell up with ' + money(RETIRE) + ' or better and you are done: every dollar past it is your score.</div><div class="next" style="border-color:#6b5a3a"><div class="row"><b>' + (can ? 'Score ' + money(e - RETIRE) : money(RETIRE - e) + ' short') + '</b>' + (between ? '<button class="btn" ' + (can ? 'style="background:#f4c430;color:#2b2115"' : 'disabled') + ' data-buy="retire">Retire</button>' : '') + '</div>' + (between ? '' : '<div class="sub" style="color:#c9b78d">Sell up in the winter catalog, after freeze-up.</div>') + '</div></div>'; }
  h += '</div><div class="btns"><button class="btn" id="mA">' + (between ? 'Start season ' + S.season : 'Back to work') + '</button></div>';
  showModal(h);
  $('mA').onclick = () => { if (between) startSeason(); else { hideModal(); S.mode = 'play'; } };
  const again = () => { const y = $('modal').firstChild.scrollTop; S.mode = between ? 'summary' : 'play'; openShop(between); $('modal').firstChild.scrollTop = y; };
  for (const b of $('modal').querySelectorAll('[data-buy]')) b.onclick = () => {
    const k = b.dataset.buy;
    if (k === 'borrow' || k === 'repay' || k === 'repayall') {
      const amt = k === 'borrow' ? Math.min(LOAN_STEP, creditFor(S.season) - S.loan) : -Math.min(k === 'repay' ? LOAN_STEP : S.loan, S.loan, S.cash);
      if (k === 'borrow' ? amt < 1 : amt > -0.005 || (k === 'repayall' && S.cash < S.loan)) return;
      S.loan += amt; S.cash += amt; if (amt < 0) S.int = Math.max(0, S.int + amt); if (S.loan < 1) { S.cash -= S.loan; S.loan = 0; } sfx('buy'); again(); return;
    }
    if (k === 'retire') { if (b.dataset.sure) showRetire(); else { b.dataset.sure = 1; b.textContent = 'Sure? For good'; } return; }
    if (k === 'deed') { S.cash -= DEED; S.deed = true; sfx('nugget'); again(); return; }
    const cat = CAT.find(c => c.k === k), nx = cat.tiers[S.up[k] + 1];
    if (!nx || S.cash < nx.c) return;
    S.cash -= nx.c; S.up[k]++; sfx('buy'); applyUpgrades(); again();
  };
}
function showRetire() {
  const e = estate(), score = Math.round(e - RETIRE), best = bestScore();
  S.mode = 'over'; sfx('nugget');
  try { localStorage.removeItem(SAVE_KEY); if (score > best) localStorage.setItem(BEST_KEY, score); } catch (err) {}
  let h = '<h1>Retired.</h1><p class="sub">' + S.season + ' season' + (S.season > 1 ? 's' : '') + ' on the creek and ' + ozs(S.stats.career) + ' of gold out of the ground.</p><table class="ledger">' + row('Cash in the bank', money(S.cash)) + row('The outfit, sold at half price', money(gearValue()));
  if (S.deed) h += row('The deed, sold', money(DEED));
  if (S.loan > 0) h += row('The bank, paid off', '<span class="neg">' + money(-S.loan) + '</span>');
  h += row('What you leave with', money(e)) + row('Enough to live on', '<span class="neg">' + money(-RETIRE) + '</span>') + row('Final score', money(score), 'tot') + '</table>';
  h += '<p class="sub">' + (score > best ? (best ? 'Your best yet. The old mark was ' + money(best) + '.' : 'That is the mark to beat.') : 'Your best is still ' + money(best) + '.') + '</p><div class="btns"><button class="btn" id="mA">Stake a new claim</button></div>';
  showModal(h); $('mA').onclick = () => location.reload();
}
const HELP = '<div class="keys">' + [
  ['A / D', 'walk or drive'], ['W / Space', 'jump · hold W into a sheer bank to scramble up · ladder'], ['S at the cut', 'the ladder down to the tub · walk or drive on for the ramp to the tailings yard'], ['Left mouse', 'dig — or dump the excavator bucket'], ['Right mouse', 'pour out what you carry'],
  ['F', 'scoop up loose dirt'], ['Q', 'prospect the ground here'], ['E', 'pan at the tub, get in or out of a machine'], ['W in the truck', 'tip the bed'],
  ['R', 'recover a stuck machine to the road'], ['H', 'empty-handed: hop between the cut and your diggings'], ['In the dozer', 'the blade follows the mouse height · click drops the ripper'], ['Q in the excavator', 'swap bucket and rock breaker'], ['B', 'supply catalog'], ['Esc', 'this page · end the season early'], ['Mouse wheel', 'zoom']].map(k => '<div><kbd>' + k[0] + '</kbd> ' + k[1] + '</div>').join('') + '</div>';
function showHelp() {
  if (S.mode !== 'play') return; S.mode = 'help'; if (engine) engine.g.gain.value = 0;
  showModal('<h2>How a season goes</h2><p><b>Prospect</b> to find rich ground. <b>Dig</b> it. <b>Haul</b> it to the cut and dump it over the edge. <b>Wash</b> it for gold. Cover the lease before freeze-up and spend the profit on bigger iron.</p>' + HELP + '<div class="btns"><button class="btn" id="mA">Back to work</button><button class="btn ghost" id="mE">End the season now</button></div>');
  $('mA').onclick = () => { hideModal(); S.mode = 'play'; };
  $('mE').onclick = () => { if ($('mE').dataset.sure) endSeason(); else { $('mE').dataset.sure = 1; $('mE').textContent = 'Sure? Whatever is unwashed stays unwashed'; } };
}
function showTitle() {
  const sv = hasSave();
  showModal('<p class="lbl" style="color:#8a6d2f">A gold mining season</p><h1>PAYSTREAK</h1><p style="font-size:16px;max-width:60ch">A tract of land is leased to you for the season. Find the gold, move the dirt, wash it out, and make the lease before the creek freezes. Whatever is left buys bigger iron for next year. Build the outfit up to <b>' + money(RETIRE) + '</b> and you can retire: every dollar past that is your score.' + (bestScore() ? ' Best so far: <b>' + money(bestScore()) + '</b>.' : '') + '</p>' + HELP + '<div class="btns">' + (sv ? '<button class="btn" id="mC">Continue</button><button class="btn ghost" id="mA">New claim</button>' : '<button class="btn" id="mA">Stake the claim</button>') + '</div>');
  $('modal').style.background = 'rgba(10,8,5,.22)'; // the title sits on the poster itself
  $('mA').onclick = () => { audioInit(); boot(false); };
  if (sv) $('mC').onclick = () => { audioInit(); boot(true); };
}
let booted = false;
function boot(cont) {
  if (booted) return; booted = true;
  const fresh = !(cont && load()); if (fresh) genWorld();
  tractKinds().forEach((k, n) => Object.assign(CAT.find(c => c.k === 'land').tiers[n + 1], TRACTS[k]));
  initCols();
  for (const x of [-0.5, WORLD_W + 0.5]) world.createCollider(R.ColliderDesc.cuboid(0.5, 40).setTranslation(x, 0).setCollisionGroups(GT));
  drawAllTerrain(); makePlayer(); applyUpgrades(); if (fresh) showOffer(); else startSeason();
}
function showOffer() {
  const k = claim();
  showModal('<p class="lbl" style="color:#8a6d2f">Your claim</p><h2>' + k.n + '</h2><p class="sub">Word is ' + k.d + '.</p><p>You have a shovel, two buckets and a pan. Prospect first: know where the gold lies before you move dirt.</p><p>The bank in town lends against the claim, up to <b>' + money(creditFor(1)) + '</b>: enough for an excavator, a truck and a sluice box. Borrow any time in the catalog (<kbd>B</kbd>). It adds <b>' + LOAN_RATE * 100 + '%</b> every 30 days and wants a payment at freeze-up, so borrow against gold you have found, not gold you hope for.</p><p class="sub">Past your far stakes lie two more tracts, ' + tractKinds().map(q => TRACTS[q].n).join(' and then ') + '. Walk out and prospect them whenever you like; lease them in the catalog when the easy ground runs thin.</p><div class="btns"><button class="btn" id="mA">Start season 1</button></div>');
  $('mA').onclick = () => startSeason();
}

// ---------- rendering
const cv = $('c'), ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
function resize() { DPR = Math.min(2, window.devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * DPR; cv.height = H * DPR; }
addEventListener('resize', resize); resize();
const line = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
const circ = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill(); };
const poly = pts => { ctx.beginPath(); ctx.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]); ctx.closePath(); };
const CH_COL = [['#6a4a2e', '#5a3f28', '#775637'], ['#6f7780', '#5e6670', '#808891'], ['#b9a88a', '#a8977a', '#c9b99c'], ['#8f8a80', '#807b72', '#9d988e']];
const grain = document.createElement('canvas'); grain.width = grain.height = 256;
{ const g = grain.getContext('2d'); for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { const v = Math.random(); g.fillStyle = v < 0.5 ? 'rgba(20,12,4,' + (0.14 * v).toFixed(3) + ')' : 'rgba(255,244,214,' + (0.12 * (v - 0.5)).toFixed(3) + ')'; g.fillRect(x, y, 1, 1); } }
{ const d = document.createElement('div'); d.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:url(' + grain.toDataURL() + ')'; cv.after(d); } // paper tooth over the whole print, laid on by the compositor so it costs the canvas nothing
// ---------- backdrop: boreal placer country as a printed poster. Four flat layers, each with a lit side and a shade side, and inks that turn with the season.
const hex3 = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const SEAS_K = [0, 0.4, 0.78, 1]; // break-up, high summer, fall colours, freeze-up
const SEAS = Object.fromEntries(Object.entries({
  skyTop: ['#7fb2d0', '#5f9ec9', '#8a8fb5', '#7f889c'], skyBot: ['#e6dfc4', '#f0e2b8', '#f4c88e', '#d9dce0'],
  far: ['#a9bcc8', '#9db4c6', '#b9a9b6', '#b4bac4'], hill: ['#86a596', '#7f9f93', '#a39c80', '#b9c2c4'], spruce: ['#4f6f5c', '#48695a', '#4c5f50', '#566466'], near: ['#3a5242', '#354e3d', '#3a4739', '#3b4648'],
  birch: ['#9cba6e', '#86a55e', '#e0a83c', '#98938a'], cloud: ['#f6f1e2', '#f8f3e4', '#f7dcc0', '#c4c8d2'], sun: ['#fff4cc', '#fff4cc', '#ffdfa6', '#f2eee4'], }).map(([k, v]) => [k, v.map(hex3)])), SNOWLINE = [0.6, 0.8, 0.72, 0.28];
let seasI = 0, seasT = 0;
function ink(name, dark = 0) { const a = SEAS[name][seasI], b = SEAS[name][seasI + 1]; return 'rgb(' + [30, 36, 52].map((d, i) => Math.round(lerp(lerp(a[i], b[i], seasT), d, dark))).join(',') + ')'; }
const LAYERS = [[0.05, 250, 420, 'far'], [0.14, 150, 300, 'hill'], [0.26, 95, 210, 'spruce'], [0.4, 60, 170, 'near']]; // parallax, height, wavelength, ink
const ridge = new Float32Array(400);
function spruces(l, off, hy, amp, scale, step, h0, h1, col) {
  // black spruce: narrow spires with a few ragged tiers
  ctx.fillStyle = col; ctx.beginPath();
  for (let u = Math.floor(off / step) * step - step; u < off + W + step; u += step) {
    if (hash(u, l, 62) < 0.22) continue;
    const x = u - off + hash(u, l, 60) * step * 0.7, h = h0 + hash(u, l, 61) * hash(u, l, 63) * (h1 - h0), w = h * 0.17, y = hy - fbm((x + off) / scale, 90 + l * 10) * amp + 5;
    ctx.moveTo(x, y - h);
    for (let t = 1; t <= 3; t++) { ctx.lineTo(x + w * t / 3, y - h + h * t / 3.2); ctx.lineTo(x + w * t / 6, y - h + h * t / 3.2); }
    ctx.lineTo(x + w * 0.2, y); ctx.lineTo(x - w * 0.2, y);
    for (let t = 3; t >= 1; t--) { ctx.lineTo(x - w * t / 6, y - h + h * t / 3.2); ctx.lineTo(x - w * t / 3, y - h + h * t / 3.2); }
    ctx.closePath();
  }
  ctx.fill();
}
function drawBackdrop(k, time) {
  seasI = k < SEAS_K[1] ? 0 : k < SEAS_K[2] ? 1 : 2; seasT = clamp((k - SEAS_K[seasI]) / (SEAS_K[seasI + 1] - SEAS_K[seasI]), 0, 1);
  const g = ctx.createLinearGradient(0, 0, 0, H * 0.6); g.addColorStop(0, ink('skyTop')); g.addColorStop(1, ink('skyBot')); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const sx = W * (0.15 + 0.7 * k), sy = H * (0.12 + 0.2 * (2 * k - 1) * (2 * k - 1));
  ctx.fillStyle = ink('sun'); ctx.globalAlpha = 0.16; circ(sx, sy, 70); ctx.globalAlpha = 0.24; circ(sx, sy, 46); ctx.globalAlpha = 1; circ(sx, sy, 27);
  // flat clouds on the wind
  ctx.fillStyle = ink('cloud'); ctx.globalAlpha = 0.92;
  for (let n = 0; n < 6; n++) {
    const span = W + 600, x = ((hash(n, 1, 80) * span + time * (3 + n % 3 * 2) - cam.x * cam.z * 0.03) % span + span) % span - 300, y = H * (0.07 + 0.27 * hash(n, 2, 81)), s = 0.7 + hash(n, 3, 82) * 0.9;
    for (const [dx, dy, w, h] of [[0, 0, 170, 22], [36, -15, 96, 22], [-30, 13, 130, 18]]) { ctx.beginPath(); ctx.roundRect(x + dx * s, y + dy * s, w * s, h * s, h * s / 2); ctx.fill(); }
  }
  ctx.globalAlpha = 1;
  const N = Math.ceil(W / 10) + 9;
  LAYERS.forEach(([par, amp, scale, name], l) => {
    const off = cam.x * cam.z * par, hy = H * 0.5 - cam.y * cam.z * par + 34;
    for (let q = 0; q < N; q++) { const u = (q * 10 - 40 + off) / scale; ridge[q] = hy - (l ? fbm(u, 90 + l * 10) : (1 - Math.abs(2 * vnoise(u, 90) - 1)) * 0.75 + fbm(u * 2.3, 95) * 0.25) * amp; }
    if (l === 2) { ctx.fillStyle = 'rgba(255,250,235,.24)'; ctx.fillRect(0, hy - amp * 0.55, W, 30); spruces(l, off, hy, amp, scale, 11, 12, 46, ink(name, 0.12)); } // valley mist behind the timber
    if (l === 3) spruces(l, off, hy, amp, scale, 34, 40, 110, ink(name, 0.1));
    // the lit side
    ctx.fillStyle = ink(name); ctx.beginPath(); ctx.moveTo(-40, H); for (let q = 0; q < N; q++) ctx.lineTo(q * 10 - 40, ridge[q]); ctx.lineTo(W + 50, H); ctx.fill();
    // the shade side: everything a ridge to the upper left stands in front of
    ctx.fillStyle = ink(name, l ? 0.17 : 0.1); ctx.beginPath(); ctx.moveTo(-40, H); for (let q = 0; q < N; q++) ctx.lineTo(q * 10 - 40, Math.max(ridge[q], ridge[Math.max(0, q - 4)] + 9 + amp * 0.06)); ctx.lineTo(W + 50, H); ctx.fill();
    if (l === 0) { // snow on the high country: down to the valley at freeze-up
      const line = hy - amp * lerp(SNOWLINE[seasI], SNOWLINE[seasI + 1], seasT);
      ctx.fillStyle = '#f3f1ea'; ctx.beginPath(); for (let q = 0; q < N; q++) ctx.lineTo(q * 10 - 40, ridge[q]); for (let q = N - 1; q >= 0; q--) ctx.lineTo(q * 10 - 40, ridge[q] + clamp((line - ridge[q]) * 0.55, 0, 50) * (0.7 + 0.3 * hash(Math.round((q * 10 - 40 + off) / 10), 7, 69))); ctx.fill();
      ctx.fillStyle = ink(name, 0.1); ctx.globalAlpha = 0.3; ctx.beginPath(); ctx.moveTo(-40, H); for (let q = 0; q < N; q++) ctx.lineTo(q * 10 - 40, Math.max(ridge[q], ridge[Math.max(0, q - 4)] + 9 + amp * 0.06)); ctx.lineTo(W + 50, H); ctx.fill(); ctx.globalAlpha = 1;
    }
    if (l === 1) { // birch and aspen on the hills: they carry the season
      ctx.fillStyle = ink('birch'); ctx.beginPath();
      for (let u = Math.floor(off / 52) * 52 - 52; u < off + W + 52; u += 52) if (hash(u, 5, 64) > 0.45) for (let m = 0; m < 7; m++) { const x = u - off + hash(u, m, 65) * 30, y = hy - fbm((u + 15) / scale, 100) * amp + 24 + hash(u, 6, 66) * 40 + hash(u, m, 68) * 9, r = 3 + hash(u, m, 67) * 2.5; ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 6.2832); }
      ctx.fill();
    }
  });
}
function drawPlant(time) {
  ctx.lineCap = 'butt';
  // the ramp into the cut, graded along its far wall: machines and boots take it, and loose dirt falls past in front of it
  ctx.fillStyle = '#39342e'; poly([PIT_X, 0, RAMP_X, YARD_Y, PIT_X, YARD_Y]); ctx.fill();
  ctx.fillStyle = '#2f2b26'; poly([PIT_X, 1.6, RAMP_X + 2.8, YARD_Y, PIT_X, YARD_Y]); ctx.fill();
  ctx.strokeStyle = '#7a7166'; ctx.lineWidth = 0.16; line(PIT_X, 0.08, RAMP_X, YARD_Y + 0.08);
  ctx.strokeStyle = '#4d463e'; ctx.lineWidth = 0.05; for (let s = 0.5; s < RAMP_L; s += 0.5) { const x = PIT_X - (PIT_X - RAMP_X) * s / RAMP_L, y = YARD_Y * s / RAMP_L; line(x, y + 0.02, x + 0.07, y + 0.15); }
  // claim office: a log cabin, window lit, stove going
  ctx.fillStyle = '#6e4428'; ctx.fillRect(30.6, -2.2, 2.3, 2.2); ctx.fillStyle = '#573420'; ctx.fillRect(32.5, -2.2, 0.4, 2.2);
  ctx.strokeStyle = '#4a2c1a'; ctx.lineWidth = 0.05; for (let y = -1.88; y < 0; y += 0.31) line(30.6, y, 32.9, y);
  ctx.fillStyle = '#26282c'; ctx.fillRect(32.36, -3.3, 0.16, 0.7);
  ctx.fillStyle = '#2f2118'; poly([30.3, -2.15, 31.75, -3.15, 33.2, -2.15]); ctx.fill(); ctx.fillStyle = '#4b3627'; poly([30.3, -2.15, 31.75, -3.15, 31.75, -2.93, 30.62, -2.15]); ctx.fill();
  ctx.fillStyle = '#2a1c12'; ctx.fillRect(31.0, -1.45, 0.7, 1.45); ctx.fillStyle = '#d5b25a'; circ(31.58, -0.7, 0.045);
  ctx.fillStyle = '#ffe9a8'; ctx.fillRect(32.0, -1.7, 0.6, 0.55); ctx.strokeStyle = '#2f2118'; ctx.lineWidth = 0.06; ctx.strokeRect(32.0, -1.7, 0.6, 0.55); line(32.3, -1.7, 32.3, -1.15);
  ctx.fillStyle = '#f3efe4'; for (let k = 0; k < 4; k++) { const t = (time * 0.22 + k / 4) % 1; ctx.globalAlpha = 0.55 * (1 - t); circ(32.44 + t * t * 1.3 + Math.sin(time * 0.9 + k * 2) * 0.06, -3.35 - t * 1.7, 0.1 + t * 0.24); } ctx.globalAlpha = 1;
  // claim stakes
  ctx.strokeStyle = '#e8e0d0'; ctx.lineWidth = 0.09; line(CLAIM_X, 0, CLAIM_X, -1.1); ctx.fillStyle = '#e0604a'; poly([CLAIM_X, -1.1, CLAIM_X + 0.6, -0.9, CLAIM_X, -0.7]); ctx.fill();
  if (lockCol < COLS) { const lx = lockCol * CS, ly = surfY(lx); ctx.strokeStyle = 'rgba(232,224,208,.55)'; ctx.lineWidth = 0.06; ctx.setLineDash([0.3, 0.3]); line(lx, ly, lx, Y0 + ROWS * CS); ctx.setLineDash([]); ctx.strokeStyle = '#e8e0d0'; ctx.lineWidth = 0.09; line(lx, ly, lx, ly - 1.3); ctx.fillStyle = '#7fb4e0'; poly([lx, ly - 1.3, lx + 0.7, ly - 1.08, lx, ly - 0.86]); ctx.fill(); }
  // stop block and ladder
  ctx.fillStyle = Y1; ctx.fillRect(30.01, -1.1, 0.26, 1.1); ctx.fillStyle = ST2; for (let y = -0.95; y < 0; y += 0.3) ctx.fillRect(30.01, y, 0.26, 0.12);
  ctx.strokeStyle = '#8a6a3c'; ctx.lineWidth = 0.07; line(29.35, -0.7, 29.35, PIT_Y); line(29.85, -0.7, 29.85, PIT_Y);
  for (let y = -0.4; y < PIT_Y; y += 0.4) line(29.35, y, 29.85, y);
  if (S.up.sluice) {
    ctx.strokeStyle = '#7a5a36'; ctx.lineWidth = 0.16;
    line(25.4, PIT_Y, 25.4, 1.1); line(27, PIT_Y, 27, 2.9); line(28.85, PIT_Y, 28.85, 4);
    for (let s = 2; s < SLEN; s += 3) line(SA.x + SU.x * s, surfY(SA.x + SU.x * s), SA.x + SU.x * s, SA.y + SU.y * s);
    ctx.strokeStyle = '#5c4328'; ctx.lineWidth = 0.07; for (let s = 2; s + 3 < SLEN; s += 3) line(SA.x + SU.x * s, surfY(SA.x + SU.x * s) - 0.1, SA.x + SU.x * (s + 3), SA.y + SU.y * (s + 3) + 0.3); // trestle bracing
    ctx.strokeStyle = '#3f6f7c'; ctx.lineWidth = 0.1; ctx.beginPath(); ctx.moveTo(5.5, YARD_Y + 0.6); ctx.lineTo(6.6, YARD_Y - 0.1); ctx.lineTo(YARD_X + 0.1, YARD_Y - 0.1); ctx.lineTo(YARD_X + 0.1, PIT_Y - 0.1); ctx.lineTo(29.1, PIT_Y - 0.1); ctx.lineTo(29.1, 3.6); ctx.lineTo(28.7, 3.6); ctx.stroke();
    // sluice trough
    ctx.fillStyle = '#8a6238'; poly([SA.x + SN.x * 0.5, SA.y + SN.y * 0.5, SB.x + SN.x * 0.5, SB.y + SN.y * 0.5, SB.x - SN.x * 0.16, SB.y - SN.y * 0.16, SA.x - SN.x * 0.16, SA.y - SN.y * 0.16]); ctx.fill();
    ctx.fillStyle = '#4f3620'; poly([SA.x, SA.y, SB.x, SB.y, SB.x - SN.x * 0.16, SB.y - SN.y * 0.16, SA.x - SN.x * 0.16, SA.y - SN.y * 0.16]); ctx.fill();
    ctx.strokeStyle = '#b08a56'; ctx.lineWidth = 0.05; line(SA.x + SN.x * 0.48, SA.y + SN.y * 0.48, SB.x + SN.x * 0.48, SB.y + SN.y * 0.48); // lit top board
    ctx.strokeStyle = '#2f2114'; ctx.lineWidth = 0.09;
    for (let k = 2; k < SLEN - 0.5; k++) { const x = SA.x + SU.x * k, y = SA.y + SU.y * k; line(x, y, x + SN.x * 0.1, y + SN.y * 0.1); }
    if (S.up.sluice >= 2) { // stacker: a belt from the sluice tail up and out over the yard, so the heap can stand taller and wider
      const ax = SB.x + 0.3, ay = SB.y + 0.45, dx = STACK.x - ax, dy = STACK.y - 0.25 - ay, len = Math.hypot(dx, dy), run = feedT > -0.5 && !tailFull;
      ctx.strokeStyle = '#7a5a36'; ctx.lineWidth = 0.14; for (const t of [0.35, 0.8]) { line(ax + dx * t, ay + dy * t, ax + dx * t + 0.5, YARD_Y); line(ax + dx * t, ay + dy * t, ax + dx * t - 0.5, YARD_Y); }
      ctx.lineCap = 'round'; ctx.strokeStyle = ST2; ctx.lineWidth = 0.3; line(ax, ay, ax + dx, ay + dy); ctx.strokeStyle = '#22252a'; ctx.lineWidth = 0.16; line(ax, ay, ax + dx, ay + dy);
      ctx.strokeStyle = '#8f9092'; ctx.lineWidth = 0.07; ctx.lineCap = 'butt'; for (let k = 0; k < 9; k++) { const t = ((run ? time * 0.5 : 0) + k / 9) % 1; line(ax + dx * t, ay + dy * t - 0.09, ax + dx * t + dx / len * 0.22, ay + dy * t + dy / len * 0.22 - 0.09); }
      ctx.fillStyle = Y1; circ(ax, ay, 0.17); circ(ax + dx, ay + dy, 0.17); ctx.fillStyle = '#22252a'; circ(ax, ay, 0.07); circ(ax + dx, ay + dy, 0.07);
    }
    // hopper plates
    ctx.lineCap = 'round'; ctx.strokeStyle = ST2; ctx.lineWidth = 0.22; for (const s of plantSegs.slice(1)) line(s[0], s[1], s[2], s[3]);
    ctx.strokeStyle = '#7b828c'; ctx.lineWidth = 0.11; for (const s of plantSegs.slice(1)) line(s[0], s[1], s[2], s[3]);
    DRUMS_X.forEach((x, i) => {
      const a = time * (i ? -5 : 5), jx = shakeFx > 0 ? rand(-0.02, 0.02) : 0;
      ctx.fillStyle = ST2; circ(x + jx, DRUM_Y, DRUM_R + 0.03); ctx.fillStyle = ST1; circ(x + jx, DRUM_Y, DRUM_R - 0.16); ctx.fillStyle = Y1;
      for (let t = 0; t < 8; t++) { const q = a + t * 0.785; circ(x + jx + Math.cos(q) * (DRUM_R - 0.07), DRUM_Y + Math.sin(q) * (DRUM_R - 0.07), 0.07); }
      ctx.fillStyle = '#22252a'; circ(x + jx, DRUM_Y, 0.12);
    });
    if (S.up.crush) { // jaw crusher in the throat: a fixed plate, a swing jaw worked by a flywheel
      const w = Math.sin(time * 14) * 0.07, fa = time * 7;
      ctx.lineCap = 'butt'; ctx.strokeStyle = Y2; ctx.lineWidth = 0.3; line(26.45, 1.82, 27.25, 2.52); ctx.strokeStyle = Y1; ctx.lineWidth = 0.2; line(26.45, 1.82, 27.25, 2.52);
      ctx.strokeStyle = ST2; ctx.lineWidth = 0.3; line(29.2, 1.95, 28.55 + w, 2.55); ctx.strokeStyle = ROD; ctx.lineWidth = 0.07; line(29.08, 1.9, 28.43 + w, 2.5);
      ctx.fillStyle = ST2; circ(29.45, 1.85, 0.46); ctx.fillStyle = Y1; circ(29.45, 1.85, 0.36); ctx.fillStyle = ST2; circ(29.45, 1.85, 0.26);
      ctx.strokeStyle = Y1; ctx.lineWidth = 0.07; for (let q = 0; q < 3; q++) line(29.45, 1.85, 29.45 + Math.cos(fa + q * 2.094) * 0.3, 1.85 + Math.sin(fa + q * 2.094) * 0.3);
    }
  }
  // wash tub
  ctx.fillStyle = '#5a4126'; ctx.fillRect(TUB_X0 - 0.1, 4.45, 0.2, 1.55);
  ctx.fillStyle = 'rgba(63,127,140,.5)'; ctx.fillRect(TUB_X0 + 0.1, 5.5, PIT_X - TUB_X0 - 0.1, 0.5);
  if (S.up.shake) {
    ctx.strokeStyle = '#7a5a36'; ctx.lineWidth = 0.12; line(24.6, PIT_Y, 24.6, 5.4); line(26, PIT_Y, 26, 5.55);
    const j = S.conc > 0 ? Math.sin(time * 40) * 0.03 : 0;
    ctx.fillStyle = '#3f7a5a'; poly([24.35 + j, 5.25, 26.2 + j, 5.4, 26.2 + j, 5.6, 24.35 + j, 5.45]); ctx.fill();
    ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 0.03; for (let k = 0; k < 4; k++) line(24.5 + j + k * 0.42, 5.28 + k * 0.034, 24.8 + j + k * 0.42, 5.3 + k * 0.034);
  }
}
function drawSluiceWater(time) {
  if (!S.up.sluice) return;
  ctx.fillStyle = 'rgba(150,205,214,.42)'; poly([SA.x + SN.x * 0.22, SA.y + SN.y * 0.22, SB.x + SN.x * 0.2, SB.y + SN.y * 0.2, SB.x, SB.y, SA.x, SA.y]); ctx.fill();
  ctx.strokeStyle = 'rgba(235,248,255,.55)'; ctx.lineWidth = 0.04; ctx.lineCap = 'round';
  for (let i = 0; i < 34; i++) { const s = (time * flow() + i * SLEN / 34) % SLEN, h = 0.12 + 0.06 * Math.sin(i * 5.3), x = SA.x + SU.x * s + SN.x * h, y = SA.y + SU.y * s + SN.y * h; line(x, y, x + SU.x * 0.3, y + SU.y * 0.3); }
  ctx.fillStyle = 'rgba(150,205,240,.4)'; ctx.fillRect(SB.x - 0.35, SB.y, 0.4, Y0 + topRow(colOf(SB.x - 0.2)) * CS - SB.y);
  ctx.strokeStyle = 'rgba(150,205,240,.6)'; ctx.lineWidth = 0.06; for (let k = 0; k < 3; k++) line(28.7, 3.6, 28.5 - k * 0.15, 3.95);
  for (const f of flakes) { ctx.fillStyle = Math.sin(time * 9 + f.x * 40) > 0.3 ? '#fff6b0' : '#ffd23f'; ctx.globalAlpha = Math.min(1, f.life); circ(f.x, f.y, 0.04); }
  ctx.globalAlpha = 1;
}
// ---------- machines: three flat inks each (base, shade, highlight), light from the upper left, outline in the panel's own darker ink
const Y1 = '#e0a21a', Y2 = '#a8700f', Y3 = '#f7c948', ST1 = '#4a4f55', ST2 = '#26282c', ROD = '#d5dadf', GLASS = '#2e4a57', GLINT = '#bfe3ea', DIRT = '#6a4a2e', DIRT2 = '#523824';
// ---------- catalog pictures: one inline SVG per category and tier, 64 x 48 units
const icon = (() => {
  const rc = (x, y, w, h, f, r = 0) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + r + '" fill="' + f + '"/>';
  const el = (x, y, rx, ry, f) => '<ellipse cx="' + x + '" cy="' + y + '" rx="' + rx + '" ry="' + ry + '" fill="' + f + '"/>';
  const ci = (x, y, r, f) => el(x, y, r, r, f);
  const pa = (d, f) => '<path d="' + d + '" fill="' + f + '"/>';
  const ln = (d, s, w) => '<path d="' + d + '" fill="none" stroke="' + s + '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round"/>';
  const gr = (t, s) => '<g transform="' + t + '">' + s + '</g>';
  const AU = '#ffd23f', AUD = '#4a2f00', WD = '#8a6238', WD2 = '#5c4328', WA = '#3f7f8c', INK = '#2b2115', LT = '#7b828c', TR = '#3a3e44';
  const gnd = (y = 42) => rc(0, y, 64, 48 - y, DIRT) + rc(0, y, 64, 1.2, DIRT2);
  const fleck = (x, y, r = 1.3) => ci(x, y, r + 0.6, AUD) + ci(x, y, r, AU);
  const pan = (n, muck) => el(32, 26, 23, 12, ST2) + el(32, 25, 21, 10.5, LT) + el(32, 26, 19, 9, ST1) + el(33, 28, 14, 6, WA) + el(27, 29, 8, 3.2, muck)
    + [[36, 30], [40, 27.5], [31, 31.5], [43, 30], [37, 26.5], [34, 28.5]].slice(0, n).map(p => fleck(p[0], p[1])).join('');
  const shovel = rc(-1.5, -30, 3, 30, WD) + rc(-5, -33, 10, 3.5, WD2, 1.7) + pa('M-7 0H7V9Q7 17 0 19Q-7 17 -7 9Z', ST1) + pa('M-7 0H-2V18Q-7 16 -7 9Z', LT) + rc(-2.5, -3, 5, 4, ST2);
  const pick = rc(-1.5, -28, 3, 46, WD) + pa('M-20 -18Q0 -34 20 -18Q0 -25 -20 -18Z', ST1) + pa('M-20 -18Q-10 -27 0 -29V-25.5Q-10 -24 -20 -18Z', LT) + rc(-3, -29, 6, 5, ST2);
  const trk = (x, w, h) => rc(x, -h, w, h, ST2, h / 2) + rc(x + 1.5, -h + 1.5, w - 3, h - 3, TR, h / 2 - 1.5) + ci(x + h / 2, -h / 2, 2.1, ST1) + ci(x + w - h / 2, -h / 2, 2.1, ST1) + ci(x + w / 2, -h / 2, 1.5, ST1);
  const arm = d => ln(d, Y2, 5) + gr('translate(-.5 -.6)', ln(d, Y1, 3.2));
  const excavator = (s, big) => gr('translate(' + (32 - 6.5 * s) + ' 42) scale(' + s + ')',
    trk(-22, 34, 8) + rc(-10, -10.5, 10, 3, ST1) + rc(-25, -21, 6, 10, ST1, 1.5) + rc(-21, -22, 22, 12, Y1, 2) + rc(-21, -13, 22, 3, Y2)
    + [-17, -14, -11].map(x => rc(x, -19.5, 1.2, 5, Y2)).join('') + rc(-4, -28, 10, 18, Y1, 1.5) + rc(-2, -26, 7, 8, GLASS, 1) + ln('M-.5 -20L2 -24.5', GLINT, 0.9)
    + (big ? ln('M-20 -22V-25.5H-6V-22', ST2, 0.9) : '') + ln('M5 -17L15 -29', ROD, 1.8) + arm('M2 -18L18 -36L30 -26') + arm('M30 -26L33 -13') + ci(18, -36, 1.4, ST2) + ci(30, -26, 1.4, ST2)
    + pa('M28.5 -14H37L36.5 -6Q32 -2 27.5 -6.5Z', ST1) + pa('M27.5 -6.5l-2.4 3.4 4.2 -1.6Z', ROD));
  const ram = s => gr('scale(' + s + ')', ci(-19, 0, 3.4, ST1) + ci(-19, 0, 1.3, ROD) + ci(19, 0, 3.2, ST1) + ci(19, 0, 1.3, ROD) + rc(2, -1.6, 15, 3.2, ROD) + rc(-17, -3.8, 20, 7.6, ST2, 2) + rc(-17, -3.8, 20, 2.4, LT, 1.2) + rc(1, -4.4, 2.6, 8.8, Y1, 1));
  const truck = (s, big) => gr('translate(32 42) scale(' + s + ')',
    rc(-26, -12, 51, 3.5, ST2) + pa('M-26 -30Q-12 -41 4 -30Z', DIRT) + pa('M-20 -30Q-12 -36 -3 -30Z', DIRT2) + pa('M-28 -30H6L2 -12H-22Z', Y1) + pa('M-23 -15H2.7L2 -12H-22Z', Y2)
    + (big ? [-19, -11, -3] : [-15, -5]).map(x => ln('M' + x + ' -28L' + (x + 1.5) + ' -16', Y2, 1.2)).join('') + pa('M4 -31.5H17V-28.5H5Z', Y1)
    + (big ? rc(8.5, -36, 2, 9, ST2) : '') + rc(8, -26, 13, 15, Y1, 1.5) + rc(12.5, -24, 7, 6.5, GLASS, 1) + ln('M14 -19.5L16.5 -23', GLINT, 0.9) + rc(19, -17.5, 8.5, 6.5, Y1, 1) + rc(19, -13, 8.5, 2, Y2) + rc(26, -16.5, 1.6, 3.6, ST2)
    + [-17, 16].map(x => ci(x, -6, 6, ST2) + ci(x, -6, 2.6, Y1) + ci(x, -6, 1, ST2)).join(''));
  const dozer = s => gr('translate(' + (30 - 6 * s) + ' 42) scale(' + s + ')',
    pa('M25 0Q31 -10 38 0Z', DIRT) + trk(-20, 36, 9) + rc(-16, -18.5, 30, 10, Y1, 1.5) + rc(-16, -11, 30, 2.5, Y2) + [5, 8, 11].map(x => rc(x, -16.5, 1.2, 4.5, Y2)).join('') + rc(6, -26, 2, 8, ST2)
    + rc(-12, -29, 13, 11, Y1, 1.5) + rc(-10, -27, 9, 7, GLASS, 1) + ln('M-8.5 -21.5L-6 -25.5', GLINT, 0.9) + rc(-14, -31, 17, 2.6, ST2, 1) + ln('M-2 -5.5L20 -8', ST1, 2.4) + ln('M8 -13L20 -15', ROD, 1.5)
    + pa('M19.5 -23Q27 -11.5 19.5 0H24Q31 -11.5 23 -23Z', ST1) + ln('M20.6 -21.5Q26.4 -11.5 21 -1.5', LT, 1));
  const pail = x => pa('M' + (x - 8) + ' 22Q' + x + ' 11 ' + (x + 8) + ' 22Z', DIRT) + ln('M' + (x - 8) + ' 22Q' + x + ' 2 ' + (x + 8) + ' 22', ST2, 1.3) + pa('M' + (x - 8) + ' 22H' + (x + 8) + 'L' + (x + 5.5) + ' 42H' + (x - 5.5) + 'Z', ST1)
    + pa('M' + (x - 8) + ' 22H' + (x - 4) + 'L' + (x - 3) + ' 42H' + (x - 5.5) + 'Z', LT) + rc(x - 9, 21, 18, 2.6, ST2, 1.3);
  const D = {
    discover: lv => [
      () => pan(2, DIRT),
      () => gnd(33) + ln('M16 37Q22 41 28 37M18.5 41Q22 43.5 25.5 41', Y3, 1.1) + fleck(22, 45.5, 1.5) + ln('M47 5L25 31', ST1, 2.6) + ln('M44 4L52 8', ST2, 3.2) + rc(37, 10, 9, 6.5, Y1, 1.2) + ci(41.5, 13.2, 1.5, ST2) + el(22, 32, 11, 2.7, ST2) + el(22, 31.4, 7.5, 1.4, LT),
      () => rc(0, 30, 64, 6, DIRT) + rc(0, 36, 64, 5, '#a58a62') + rc(0, 41, 64, 4, '#6f4033') + rc(0, 45, 64, 3, '#2f3944') + rc(0, 30, 64, 1.2, DIRT2) + fleck(40, 43.5, 1.1) + fleck(22, 44, 1.2) + fleck(47, 44.5, 0.9)
        + ln('M32 5L17 30M32 5L47 30M23 20H41', WD2, 2.4) + rc(30, 12, 4, 34, ST2) + rc(31, 12, 2, 33, ROD) + rc(26.5, 5, 11, 9, Y1, 1.5) + rc(26.5, 11.5, 11, 2.5, Y2),
      () => rc(0, 14, 64, 9, DIRT) + rc(0, 23, 64, 10, '#a58a62') + rc(0, 33, 64, 9, '#6f4033') + rc(0, 42, 64, 6, '#2f3944') + rc(0, 14, 64, 1.2, DIRT2) + [9, 18, 27].map(r => ln('M' + (32 - r) + ' 15A' + r + ' ' + r + ' 0 0 0 ' + (32 + r) + ' 15', '#fff6c2', 1.1)).join('')
        + el(16, 36, 6, 2.2, AUD) + el(16, 36, 5.2, 1.6, AU) + el(47, 29, 5, 2, AUD) + el(47, 29, 4.2, 1.4, AU) + el(37, 44, 7, 2, AUD) + el(37, 44, 6.2, 1.4, AU) + ln('M32 7V2M29 3.5H35', ST2, 1.1) + rc(27.5, 6, 9, 8, Y1, 1.2) + rc(27.5, 11.5, 9, 2.5, Y2),
    ][lv](),
    dig: lv => lv === 0 ? gr('translate(28 30) rotate(35)', shovel) : lv === 1 ? gr('translate(33 27) rotate(-38) scale(.82)', shovel) + gr('translate(31 28) rotate(38) scale(.82)', pick) : gnd() + excavator([0.6, 0.8, 1][lv - 2], lv === 4),
    bucket: lv => { const w = [16, 27, 42][lv], n = [2, 3, 5][lv], x0 = 32 - w / 2;
      return rc(28.5, 3, 7, 11, ST2, 1.5) + ci(32, 6.5, 1.5, ROD) + Array.from({ length: n }, (q, i) => { const x = x0 + 4 + i * (w - 8) / (n - 1); return pa('M' + (x - 2.4) + ' 35h4.8l-2.4 8Z', ROD) + rc(x - 3, 32.5, 6, 3.5, Y1, 0.8); }).join('')
        + pa('M' + x0 + ' 13H' + (x0 + w) + 'L' + (x0 + w - 2) + ' 34H' + (x0 + 2) + 'Z', ST1) + pa('M' + (x0 + 1.5) + ' 29H' + (x0 + w - 1.5) + 'L' + (x0 + w - 2) + ' 34H' + (x0 + 2) + 'Z', ST2) + pa('M' + (x0 + 1) + ' 15h3l.8 13h-2.6Z', LT) + rc(x0 - 1, 11, w + 2, 4, ST2, 1.2); },
    force: lv => [
      () => gr('translate(32 24) rotate(-24)', ram(1)),
      () => [18, 32, 46].map(x => pa('M' + (x - 3.6) + ' 25h7.2l-3.6 17Z', ROD) + pa('M' + x + ' 25h3.6l-3.6 17Z', '#9aa1a8') + rc(x - 4.5, 18, 9, 8, Y1, 1.2) + rc(x - 4.5, 23.5, 9, 2.5, Y2)).join('') + rc(8, 8, 48, 12, ST1, 2) + rc(8, 16.5, 48, 3.5, ST2, 1.2) + rc(10, 9.5, 44, 2, LT, 1),
      () => ln('M30 30Q47 30 47 40H62', ST2, 3.4) + rc(9, 35, 6, 4, ST2) + rc(25, 35, 6, 4, ST2) + rc(6, 16, 28, 20, Y1, 3) + rc(6, 31, 28, 5, Y2, 2) + [12, 16, 20].map(x => rc(x, 19, 1.4, 9, Y2)).join('') + rc(25, 12, 6, 5, ST1, 1)
        + ci(47, 16, 10, ST2) + ci(47, 16, 8, '#f7eed8') + ln('M41.5 18A6 6 0 0 1 47 10', '#3c6e1d', 1.4) + ln('M47 10A6 6 0 0 1 52.5 18', '#a5371f', 1.4) + ln('M47 16L51.5 12', INK, 1.4) + ci(47, 16, 1.4, INK),
      () => gr('translate(32 16) rotate(-18)', ram(1.3)) + gr('translate(32 33) rotate(-18)', ram(1.3)),
    ][lv](),
    breaker: lv => { const s = lv > 1 ? 0.95 : 0.72;
      return pa('M9 48L14 39L27 35L41 36L51 41L54 48Z', '#d2cab8') + pa('M41 36L51 41L54 48H43Z', '#a9a08c') + ln('M32 36L30 41L34 45', INK, 1) + (lv > 1 ? ln('M32 36L39 41L38 46M30 41L23 44', INK, 1) + pa('M15 31l5 -2 -1 4Z', '#d2cab8') + pa('M47 30l5 1 -3 3Z', '#d2cab8') + pa('M9 24l3 -1 -1 3Z', '#a9a08c') : '')
        + gr('translate(32 ' + (36 - 37 * s) + ') scale(' + s + ')', pa('M-2.6 23H2.6V32L0 37L-2.6 32Z', ROD) + pa('M-8 0H8L6 9H-6Z', ST2) + ci(0, 3.5, 1.6, ROD) + rc(-6, 8, 12, 17, Y1, 1.5) + rc(2, 8, 4, 17, Y2, 1.5) + rc(-6, 22, 12, 3, ST2, 1) + ci(-3, 12, 0.9, Y2) + ci(-3, 18, 0.9, Y2)); },
    land: lv => rc(0, 34, 64, 14, DIRT) + [0, 1, 2].map(i => { const x = 3 + i * 20, own = i <= lv;
      return own ? rc(x, 31, 18, 3.5, '#6d8c3f') + rc(x, 34.5, 18, 6, '#3f2d20') + rc(x, 40.5, 18, 7.5, '#a58a62') + fleck(x + 5, 44) + fleck(x + 12, 42.5, 1) + ln('M' + (x + 9) + ' 31V13', WD2, 1.4) + pa('M' + (x + 9.6) + ' 13h9l-2.5 3.2 2.5 3.2h-9Z', '#b5412f')
        : '<rect x="' + (x + 0.6) + '" y="31" width="16.8" height="16.4" fill="none" stroke="#efe2c4" stroke-width="1" stroke-dasharray="2.4 2"/>'; }).join(''),
    haul: lv => lv === 0 ? pail(19) + pail(45) + rc(0, 42, 64, 6, DIRT)
      : lv === 1 ? gnd(43) + ln('M20 31L15 37M40 30L45 43', ST2, 2.2) + ln('M42 27L61 19', WD, 2.6) + pa('M15 17Q31 2 47 17Z', DIRT) + pa('M22 17Q31 9 38 17Z', DIRT2) + pa('M12 17H50L43 31H21Z', Y1) + pa('M19.5 28H44.5L43 31H21Z', Y2) + ci(14, 37.5, 5.5, ST2) + ci(14, 37.5, 2.2, ROD)
      : gnd() + truck(lv === 2 ? 0.74 : 1, lv === 3),
    dozer: lv => gnd() + dozer([0.62, 0.62, 0.8, 1][lv]),
    monitor: lv => { const big = lv > 1; return gnd() + rc(6, 36, 18, 5, ST2, 1) + rc(7, 31, 16, 5, Y1, 1.5) + rc(7, 34.5, 16, 1.5, Y2) + rc(13, 24, 4, 8, ST1, 1)
      + ln('M15 25L' + (big ? 30 : 27) + ' ' + (big ? 15 : 17), ST2, big ? 4.2 : 3.4) + ln('M' + (big ? 31 : 28) + ' ' + (big ? 14 : 16) + 'Q46 6 58 ' + (big ? 38 : 40), '#bfe3f7', big ? 3.4 : 2.4) + ci(56, 41, 3.5, '#bfe3f7'); },
    ripper: lv => { const d = lv > 1 ? 17 : 10, y = 27 + d;
      return rc(0, 27, 64, 21, '#6f4033') + [31, 35, 40, 44].map(q => ln('M26 ' + q + 'h9m5 0h12', '#56302a', 0.8)).join('') + pa('M0 27H25V' + (y - 2) + 'L20 ' + y + 'H0Z', DIRT) + [[5, 31], [13, 29.5], [9, 35], [17, 33], [4, 38], [14, 40], [8, 42]].filter(p => p[1] < y - 2).map(p => ci(p[0], p[1], 1.3, DIRT2)).join('') + rc(0, 27, 64, 1.2, DIRT2)
        + rc(37, 12, 30, 15, ST2, 7.5) + rc(38.5, 13.5, 28, 12, TR, 6) + ci(44.5, 19.5, 2.4, ST1) + rc(42, 1, 24, 11, Y1, 1.5) + rc(42, 9, 24, 3, Y2) + ln('M40 10L28 13M40 18L29 19', ST1, 2.6)
        + pa('M22.5 9h7.5V' + (y - 7) + 'Q30 ' + (y - 1) + ' 36 ' + y + 'Q24 ' + (y + 2) + ' 22.5 ' + (y - 8) + 'Z', ST1) + pa('M22.5 9h2.4V' + (y - 6) + 'Q23 ' + (y - 8) + ' 22.5 ' + (y - 8) + 'Z', LT) + pa('M30.5 ' + (y - 3.4) + 'L37 ' + (y + 0.4) + 'L29 ' + (y + 0.6) + 'Z', ROD); },
    sluice: lv => { const big = lv > 1;
      return gnd() + ln(big ? 'M14 20V42M33 26V42M52 31V42M14 40L33 28M33 40L52 33' : 'M16 22V42M50 32V42M16 40L50 34', WD2, 2.2) + ln('M57 32Q61 36 60 42', WA, 2.2)
        + pa('M8 ' + (big ? 12 : 15) + 'L58 ' + (big ? 26 : 29) + 'V34L8 20Z', WD) + pa('M9 16.5L58 30.3V32L9 18.2Z', WA) + ln('M8 ' + (big ? 12 : 15) + 'L58 ' + (big ? 26 : 29), '#b08a56', 1.3)
        + Array.from({ length: big ? 9 : 5 }, (q, i) => { const x = 14 + i * (big ? 5 : 9); return ln('M' + x + ' ' + (18 + (x - 9) * 0.28) + 'v2.4', ST2, 1.1); }).join('')
        + (big ? pa('M1 1H25L21 14H5Z', Y1) + pa('M4 11H22L21 14H5Z', Y2) + [7, 11, 15, 19].map(x => ln('M' + x + ' 2.5V9', Y2, 1)).join('') + ln('M28 9L58 17.5', ST1, 1.3) + [34, 42, 50].map(x => ci(x, 14 + (x - 28) * 0.28, 0.9, WA) + ci(x - 1, 17 + (x - 28) * 0.28, 0.7, WA)).join('')
          : pa('M3 5H19L16 15H6Z', ST1) + pa('M3 5H7L8 15H6Z', LT)); },
    crush: lv => { const roll = x => ci(x, 27, 9.5, ST2) + ci(x, 27, 6.5, ST1) + [0, 1, 2, 3, 4, 5, 6, 7].map(q => ci(x + Math.cos(q * 0.785) * 8, 27 + Math.sin(q * 0.785) * 8, 1.3, Y1)).join('') + ci(x, 27, 2, ST2);
      return lv ? gnd() + rc(15, 37, 6, 5, ST2) + rc(40, 37, 6, 5, ST2) + pa('M25 3l6 -2 5 4 -3 5 -7 -1Z', '#8d8f8a') + pa('M34 7l4 -1 2 4 -4 2Z', '#a9a08c') + rc(11, 10, 38, 28, Y1, 2) + rc(11, 33, 38, 5, Y2, 2) + pa('M19 10H41L33 34H27Z', ST2) + ln('M20.5 11L28 33M39.5 11L32 33', ROD, 2)
      + pa('M27 15l4 -1 2 3 -3 3 -3 -1Z', '#8d8f8a') + [[29, 40.5, 1.3], [32.5, 41, 1.1], [31, 38.6, 1], [34.5, 40.6, 0.9]].map(p => ci(p[0], p[1], p[2], '#8d8f8a')).join('') + ci(50, 22, 9.5, ST2) + ci(50, 22, 7, ST1) + ln('M50 15.5V28.5M43.5 22H56.5', ST2, 1.4) + ci(50, 22, 2.2, ROD)
        : gnd() + rc(9, 37, 6, 5, ST2) + rc(49, 37, 6, 5, ST2) + ln('M6 8L21 19M58 8L43 19', ST1, 3) + rc(8, 16, 48, 22, ST1, 2) + rc(8, 33, 48, 5, ST2, 2) + roll(22.5) + roll(41.5) + pa('M28 9l5 -2 4 3 -2 5 -6 -1Z', '#8d8f8a') + ci(32, 40.5, 1.1, '#8d8f8a') + ci(29.5, 40, 0.9, '#8d8f8a'); },
    shake: lv => lv === 0 ? pan(6, '#26282c') : gnd() + rc(12, 36, 4, 6, ST2) + rc(48, 36, 4, 6, ST2) + rc(8, 32, 48, 5, Y1, 1.2) + rc(8, 35, 48, 2, Y2, 1) + pa('M5 15L59 9V26L5 32Z', '#5e6b78') + pa('M5 29.5L59 23.5V26L5 32Z', '#333d48')
      + [0, 1, 2, 3].map(i => ln('M9 ' + (18.5 + i * 3) + 'L55 ' + (13.4 + i * 3), '#333d48', 0.8)).join('') + ln('M28 14.4L55 11.4', AUD, 2.6) + ln('M28 14.4L55 11.4', AU, 1.5),
  };
  return (k, lv, off) => '<svg class="ic' + (off ? ' off' : '') + '" viewBox="0 0 64 48">' + D[k](lv) + '</svg>';
})();
function panel(x, y, w, h, r) {
  ctx.fillStyle = Y1; ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill();
  ctx.fillStyle = Y2; ctx.beginPath(); ctx.roundRect(x, y + h * 0.76, w, h * 0.24, [0, 0, r, r]); ctx.fill();
  ctx.fillStyle = Y3; ctx.fillRect(x + r, y + 0.035, w - 2 * r, 0.06);
  ctx.strokeStyle = Y2; ctx.lineWidth = 0.04; ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.stroke();
}
// cab window: dark glass with a glint, or lit with the operator in it
function cabGlass(x, y, w, h, driven) {
  ctx.fillStyle = driven ? '#6b98a0' : GLASS; ctx.beginPath(); ctx.roundRect(x, y, w, h, 0.06); ctx.fill();
  if (driven) { ctx.fillStyle = '#b5412f'; ctx.beginPath(); ctx.roundRect(x + w * 0.3, y + h * 0.56, w * 0.44, h * 0.44, 0.05); ctx.fill(); ctx.fillStyle = '#e8b98f'; circ(x + w * 0.54, y + h * 0.42, h * 0.17); ctx.fillStyle = Y1; ctx.beginPath(); ctx.arc(x + w * 0.54, y + h * 0.38, h * 0.2, Math.PI, 0); ctx.fill(); }
  else { ctx.strokeStyle = GLINT; ctx.lineCap = 'round'; ctx.lineWidth = 0.06; line(x + w * 0.2, y + h * 0.75, x + w * 0.42, y + h * 0.22); ctx.lineWidth = 0.03; line(x + w * 0.42, y + h * 0.75, x + w * 0.58, y + h * 0.35); }
}
// hydraulic ram: the dark barrel keeps its length, the chrome rod is whatever is left
function ram(x1, y1, x2, y2, w, barrel) {
  const l = Math.hypot(x2 - x1, y2 - y1) || 1, t = Math.min(0.9, barrel / l), mx = lerp(x1, x2, t), my = lerp(y1, y2, t);
  ctx.lineCap = 'butt'; ctx.strokeStyle = ROD; ctx.lineWidth = w * 0.42; line(mx, my, x2, y2); ctx.strokeStyle = ST2; ctx.lineWidth = w; line(x1, y1, mx, my);
  ctx.fillStyle = ST2; circ(x1, y1, w * 0.6); circ(x2, y2, w * 0.5);
}
// box-section boom: yellow with its underside in shade
function beam(x1, y1, x2, y2, w1, w2) {
  const dx = x2 - x1, dy = y2 - y1, l = Math.hypot(dx, dy) || 1; let nx = -dy / l, ny = dx / l; if (ny < 0) { nx = -nx; ny = -ny; }
  ctx.fillStyle = Y1; poly([x1 + nx * w1, y1 + ny * w1, x2 + nx * w2, y2 + ny * w2, x2 - nx * w2, y2 - ny * w2, x1 - nx * w1, y1 - ny * w1]); ctx.fill(); ctx.strokeStyle = Y2; ctx.lineWidth = 0.04; ctx.stroke();
  ctx.fillStyle = Y2; poly([x1 + nx * w1, y1 + ny * w1, x2 + nx * w2, y2 + ny * w2, x2 + nx * w2 * 0.3, y2 + ny * w2 * 0.3, x1 + nx * w1 * 0.3, y1 + ny * w1 * 0.3]); ctx.fill();
}
// crawler undercarriage in unit scale: the grousers travel round the belt with the drive
function tracks(spin) {
  const a = 1.47, r = 0.48, cy = 0.1, per = 4 * a + 6.2832 * r, n = 28, gap = per / n, o = ((spin * 0.34) % gap + gap) % gap;
  ctx.strokeStyle = ST2; ctx.lineWidth = 0.09; ctx.lineCap = 'butt'; ctx.beginPath();
  for (let k = 0; k < n; k++) {
    let t = k * gap + o, x, y, nx, ny;
    if (t < 2 * a) { x = -a + t; y = cy - r; nx = 0; ny = -1; }
    else if ((t -= 2 * a) < 3.1416 * r) { const q = t / r - 1.5708; nx = Math.cos(q); ny = Math.sin(q); x = a + nx * r; y = cy + ny * r; }
    else if ((t -= 3.1416 * r) < 2 * a) { x = a - t; y = cy + r; nx = 0; ny = 1; }
    else { const q = (t - 2 * a) / r + 1.5708; nx = Math.cos(q); ny = Math.sin(q); x = -a + nx * r; y = cy + ny * r; }
    ctx.moveTo(x - nx * 0.03, y - ny * 0.03); ctx.lineTo(x + nx * 0.075, y + ny * 0.075);
  }
  ctx.stroke();
  ctx.fillStyle = ST2; ctx.beginPath(); ctx.roundRect(-a - r, cy - r, 2 * (a + r), 2 * r, r); ctx.fill();
  ctx.fillStyle = '#3a3e44'; ctx.beginPath(); ctx.roundRect(-a - r + 0.1, cy - r + 0.1, 2 * (a + r) - 0.2, 2 * r - 0.2, r - 0.1); ctx.fill();
  ctx.strokeStyle = '#5b6068'; ctx.lineWidth = 0.035; line(-a, cy - r + 0.035, a, cy - r + 0.035);
  for (const x of [-a, a]) { ctx.fillStyle = ST1; circ(x, cy, 0.33); ctx.strokeStyle = ST2; ctx.lineWidth = 0.07; for (let q = 0; q < 3; q++) line(x, cy, x + Math.cos(spin + q * 2.094) * 0.3, cy + Math.sin(spin + q * 2.094) * 0.3); ctx.fillStyle = ST2; circ(x, cy, 0.11); }
  ctx.fillStyle = ST1; for (const x of [-0.84, -0.28, 0.28, 0.84]) circ(x, cy + 0.2, 0.14); for (const x of [-0.5, 0.5]) circ(x, cy - 0.24, 0.09);
}
function tyre(x, y, r, spin) {
  ctx.strokeStyle = '#1b1c1f'; ctx.lineWidth = r * 0.17; ctx.lineCap = 'butt'; ctx.beginPath();
  for (let q = 0; q < 12; q++) { const c = Math.cos(spin + q * 0.5236), s = Math.sin(spin + q * 0.5236); ctx.moveTo(x + c * r * 0.9, y + s * r * 0.9); ctx.lineTo(x + c * r * 1.07, y + s * r * 1.07); }
  ctx.stroke();
  ctx.fillStyle = '#1b1c1f'; circ(x, y, r); ctx.fillStyle = '#34363b'; circ(x, y, r * 0.72);
  ctx.strokeStyle = '#54585f'; ctx.lineWidth = r * 0.07; ctx.beginPath(); ctx.arc(x, y, r * 0.86, 3.3, 4.6); ctx.stroke();
  ctx.fillStyle = Y1; circ(x, y, r * 0.44); ctx.fillStyle = Y2; circ(x, y, r * 0.18);
  ctx.fillStyle = ST2; for (let q = 0; q < 5; q++) circ(x + Math.cos(spin + q * 1.2566) * r * 0.31, y + Math.sin(spin + q * 1.2566) * r * 0.31, r * 0.055);
}
function drawVehicle(v, time) {
  const p = v.b.translation(), a = v.b.rotation(), s = v.s, driven = PL.veh === v;
  ctx.lineJoin = 'round';
  if (v.kind === 'truck') {
    const L = v.L / s, H = v.H / s, k = v.inv.length / v.cap;
    ctx.save(); ctx.translate(v.bx, v.by); ctx.rotate(v.ba); ctx.scale(s, s);
    ctx.fillStyle = '#5b3d10'; ctx.fillRect(0, -H, L, H);
    if (k > 0) {
      const y0 = -H * 0.75 * k, yc = -H * (0.2 + 1.5 * k);
      ctx.fillStyle = DIRT; ctx.beginPath(); ctx.moveTo(0.08, 0); ctx.lineTo(0.08, y0); ctx.quadraticCurveTo(L / 2, yc, L - 0.08, y0); ctx.lineTo(L - 0.08, 0); ctx.fill();
      ctx.fillStyle = DIRT2; ctx.beginPath(); ctx.moveTo(L / 2, (y0 + yc) / 2); ctx.quadraticCurveTo(L * 0.75 - 0.04, (yc + y0) / 2, L - 0.08, y0); ctx.lineTo(L - 0.08, 0); ctx.lineTo(L * 0.64, 0); ctx.fill();
    }
    // the box: ribbed side, open above it so the load shows; headboard with a canopy over the cab; tailgate while it is latched
    ctx.fillStyle = Y1; ctx.fillRect(0, -H * 0.5, L, H * 0.5); ctx.fillStyle = Y2; ctx.fillRect(0, -H * 0.1, L, H * 0.1);
    ctx.strokeStyle = Y2; ctx.lineWidth = 0.05; ctx.lineCap = 'butt'; for (let q = 1; q < 6; q++) line(L * q / 6, -H * 0.5, L * q / 6, 0);
    ctx.fillStyle = Y3; ctx.fillRect(0, -H * 0.5, L, 0.06);
    ctx.lineCap = 'round';
    for (const [col, w] of [[Y2, 0.15], [Y1, 0.07]]) { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); if (v.tilt < 0.05) { ctx.moveTo(0, -H * 0.8); ctx.lineTo(0, 0); } else ctx.moveTo(0, 0); ctx.lineTo(L, 0); ctx.lineTo(L, -H); ctx.lineTo(L + 0.55, -H - 0.06); ctx.stroke(); }
    ctx.restore();
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a); ctx.scale(s, s);
    if (v.tilt > 0.02) ram(-0.4, -0.2, -2.6 + Math.cos(-v.tilt) * 1.92, -0.36 + Math.sin(-v.tilt) * 1.92, 0.17, 1.3);
    ctx.fillStyle = ST2; ctx.fillRect(-2, -0.3, 3.92, 0.38); ctx.fillRect(-2.06, -0.3, 0.08, 0.72);
    ctx.fillRect(0.6, -1.84, 0.11, 1.56); ctx.fillRect(0.56, -1.9, 0.19, 0.08); // exhaust stack
    panel(0.78, -1.42, 1.17, 1.16, 0.12);
    cabGlass(1.1, -1.3, 0.72, 0.54, driven);
    ctx.strokeStyle = Y2; ctx.lineWidth = 0.035; line(1.08, -0.7, 1.08, -0.32);
    ctx.fillStyle = ST1; ctx.fillRect(1.9, -0.56, 0.16, 0.44);
    ctx.fillStyle = driven ? '#fff6c2' : '#cfc7b0'; ctx.fillRect(1.86, -0.76, 0.1, 0.16);
    v.wheels.forEach((wx, i) => tyre(wx, (v.wlen[i] - v.wr) / s, v.wr / s, v.spin));
    ctx.restore();
    return;
  }
  if (v.kind === 'mon') {
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a);
    ctx.fillStyle = ST2; ctx.fillRect(-0.8, -0.2, 1.6, 0.26); ctx.fillStyle = Y1; ctx.fillRect(-0.7, -0.42, 1.4, 0.24); ctx.fillStyle = Y2; ctx.fillRect(-0.7, -0.24, 1.4, 0.06);
    ctx.fillStyle = ST1; ctx.fillRect(-0.12, -0.78, 0.24, 0.38);
    v.wheels.forEach((wx, i) => tyre(wx, v.wlen[i] - v.wr, v.wr, v.spin));
    ctx.restore();
    const nx = p.x, ny = p.y - 0.75, bx = nx + Math.cos(v.aim) * 0.9, by = ny + Math.sin(v.aim) * 0.9;
    ctx.lineCap = 'round'; ctx.strokeStyle = ST2; ctx.lineWidth = 0.2; line(nx, ny, bx, by); ctx.strokeStyle = ROD; ctx.lineWidth = 0.09; line(nx, ny, bx, by);
    if (v.jet) { ctx.strokeStyle = 'rgba(191,227,247,0.75)'; ctx.lineWidth = 0.12 + 0.03 * Math.sin(time * 40); line(bx, by, v.jx, v.jy); }
    return;
  }
  const f = v.kind === 'dozer' ? v.f : v.bcx >= p.x ? 1 : -1, ca = Math.cos(a), sa = Math.sin(a);
  const out = (lx, ly) => [p.x + (ca * lx * f - sa * ly) * s, p.y + (sa * lx * f + ca * ly) * s]; // a point on the mirrored upper works, in the world
  ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a); ctx.scale(s, s);
  tracks(v.spin);
  ctx.scale(f, 1);
  if (v.kind === 'dozer') {
    const h = DOZ[v.tier].h;
    ctx.fillStyle = ST2; ctx.fillRect(-1.35, -0.52, 2.7, 0.2);
    ctx.fillRect(0.5, -1.66, 0.1, 0.5); ctx.fillRect(0.46, -1.72, 0.18, 0.07); ctx.fillStyle = ST1; ctx.fillRect(0.88, -1.42, 0.18, 0.24);
    panel(-0.15, -1.2, 1.55, 0.78, 0.08);
    ctx.fillStyle = ST2; ctx.fillRect(1.22, -1.08, 0.12, 0.5); ctx.fillRect(-0.15, -0.68, 1.35, 0.06);
    ctx.fillStyle = Y2; ctx.fillRect(-1.4, -1.02, 0.24, 0.52);
    panel(-1.22, -1.98, 1.14, 1.56, 0.1);
    cabGlass(-1.1, -1.86, 0.9, 0.74, driven);
    ctx.restore();
    ctx.lineCap = 'round';
    if (S.up.ripper) { const xr = p.x - f * (1.5 * s + 0.35), ty = v.ripDown ? v.gr + RIP_DEPTH[S.up.ripper] : v.gr - 0.45; ctx.strokeStyle = ST1; ctx.lineWidth = 0.17; ctx.beginPath(); ctx.moveTo(p.x - f * 1.3 * s, p.y - 0.25 * s); ctx.lineTo(xr, ty - 0.7); ctx.lineTo(xr - f * 0.12, ty); ctx.stroke(); ctx.strokeStyle = ROD; ctx.lineWidth = 0.08; line(xr - f * 0.05, ty - 0.3, xr - f * 0.12, ty); }
    const xb = v.xb + v.strain * rand(-0.02, 0.02), yb = v.yb, [ax, ay] = out(0.7, 0.12), [rx, ry] = out(1.12, -1.02);
    for (const [col, w] of [[Y2, 0.2], [Y1, 0.1]]) { ctx.strokeStyle = col; ctx.lineWidth = w * s; line(ax, ay, xb - f * 0.22, yb - h * 0.3); }
    ram(rx, ry, xb - f * 0.24, yb - h * 0.8, 0.13 * s, 0.45 * s);
    if (v.inv.length) {
      const k = v.inv.length / v.cap, w = h * (0.6 + 1.7 * k), hh = h * (0.3 + 0.75 * k);
      ctx.fillStyle = DIRT; ctx.beginPath(); ctx.moveTo(xb, yb); ctx.lineTo(xb + f * w, yb); ctx.quadraticCurveTo(xb + f * w * 0.4, yb - hh * 1.1, xb, yb - hh); ctx.fill();
      ctx.fillStyle = DIRT2; ctx.beginPath(); ctx.moveTo(xb, yb); ctx.lineTo(xb + f * w, yb); ctx.quadraticCurveTo(xb + f * w * 0.4, yb - hh * 0.4, xb, yb - hh * 0.3); ctx.fill();
    }
    ctx.fillStyle = ST1; ctx.beginPath(); ctx.moveTo(xb - f * 0.02, yb - h); ctx.quadraticCurveTo(xb - f * 0.34, yb - h * 0.45, xb + f * 0.12, yb); ctx.lineTo(xb - f * 0.1, yb + 0.02); ctx.quadraticCurveTo(xb - f * 0.52, yb - h * 0.45, xb - f * 0.2, yb - h); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = ROD; ctx.lineWidth = 0.07; ctx.beginPath(); ctx.moveTo(xb - f * 0.02, yb - h); ctx.quadraticCurveTo(xb - f * 0.34, yb - h * 0.45, xb + f * 0.12, yb); ctx.stroke();
    return;
  }
  // excavator house, front to +x: counterweight, engine house with its stack and rail, cab
  ctx.fillStyle = ST2; ctx.fillRect(-0.55, -0.54, 1.1, 0.18);
  ctx.fillStyle = Y2; ctx.beginPath(); ctx.roundRect(-1.44, -1.4, 0.64, 0.9, [0.3, 0.04, 0.04, 0.3]); ctx.fill();
  ctx.fillStyle = ST2; ctx.fillRect(-0.6, -1.86, 0.11, 0.34); ctx.fillRect(-0.64, -1.92, 0.19, 0.07);
  ctx.strokeStyle = ST2; ctx.lineWidth = 0.04; ctx.beginPath(); ctx.moveTo(-0.9, -1.55); ctx.lineTo(-0.9, -1.74); ctx.lineTo(-0.72, -1.74); ctx.stroke();
  panel(-0.96, -1.56, 1.2, 1.08, 0.08);
  ctx.strokeStyle = Y2; ctx.lineWidth = 0.05; ctx.lineCap = 'round'; for (let q = 0; q < 4; q++) line(-0.8 + q * 0.15, -1.02, -0.72 + q * 0.15, -1.3);
  ctx.fillStyle = ST2; ctx.fillRect(-0.96, -0.78, 1.16, 0.06);
  panel(0.2, -1.96, 0.98, 1.48, 0.1);
  cabGlass(0.32, -1.84, 0.76, 0.8, driven);
  ctx.restore();
  const A = exArm(v), [hx, hy] = out(0.98, -0.66);
  const ux = A.ex - A.px, uy = A.ey - A.py, ul = Math.hypot(ux, uy) || 1, vx = A.wx - A.ex, vy = A.wy - A.ey, vl = Math.hypot(vx, vy) || 1;
  const tx = A.ex - vx / vl * 0.42 * s, ty = A.ey - vy / vl * 0.42 * s; // the stick's tail past the elbow, where its ram pushes
  ram(hx, hy, A.px + ux * 0.42, A.py + uy * 0.42, 0.17 * s, 1.0 * s);
  beam(A.px, A.py, A.ex, A.ey, 0.21 * s, 0.15 * s);
  beam(tx, ty, A.wx, A.wy, 0.13 * s, 0.1 * s);
  let nx = -uy / ul, ny = ux / ul; if (ny > 0) { nx = -nx; ny = -ny; }
  ram(A.px + ux * 0.38 + nx * 0.27 * s, A.py + uy * 0.38 + ny * 0.27 * s, tx, ty, 0.13 * s, 0.9 * s);
  let mx = -vy / vl, my = vx / vl; if (mx * A.f - my * 0.3 < 0) { mx = -mx; my = -my; }
  ram(A.ex + vx * 0.15 + mx * 0.2 * s, A.ey + vy * 0.15 + my * 0.2 * s, A.ex + vx * 0.86 + mx * 0.17 * s, A.ey + vy * 0.86 + my * 0.17 * s, 0.1 * s, 0.75 * s);
  for (const [x, y, r] of [[A.px, A.py, 0.16], [A.ex, A.ey, 0.13], [A.wx, A.wy, 0.11]]) { ctx.fillStyle = ST2; circ(x, y, r * s); ctx.fillStyle = ROD; circ(x, y, r * s * 0.35); }
  if (v.tool) { const k = v.hamT > 0.1 ? 0.07 : 0, by = v.bcy - 0.3 + k; ctx.lineCap = 'butt'; ctx.strokeStyle = ST2; ctx.lineWidth = 0.36 * s; line(A.wx, A.wy, v.bcx, by); ctx.strokeStyle = Y1; line(A.wx, A.wy, lerp(A.wx, v.bcx, 0.35), lerp(A.wy, by, 0.35)); ctx.strokeStyle = ROD; ctx.lineWidth = 0.12; line(v.bcx, by, v.bcx, v.bcy + 0.18 + k); return; }
  // bucket: half disc, opening up; rolls over to dump
  ctx.save(); ctx.translate(v.bcx, v.bcy); ctx.rotate(A.f * v.dumpAnim * 2.3);
  const br = v.br, load = v.inv.length / v.cap;
  ctx.fillStyle = ST2; poly([-br * 0.45, 0, br * 0.45, 0, 0.09 * s, -br, -0.09 * s, -br]); ctx.fill();
  ctx.beginPath(); ctx.arc(0, 0, br, 0, Math.PI); ctx.fill();
  ctx.fillStyle = ST1; ctx.beginPath(); ctx.arc(-br * 0.07, 0, br * 0.85, 0, Math.PI); ctx.fill();
  if (load > 0) { ctx.fillStyle = DIRT2; ctx.beginPath(); ctx.arc(0, 0, br * 0.9, 0, Math.PI); ctx.fill(); ctx.fillStyle = DIRT; ctx.beginPath(); ctx.ellipse(0, 0, br * 0.9, br * 0.65 * load, 0, Math.PI, 0); ctx.fill(); if (v.inv.some(q => q.gold > 0.75)) { ctx.fillStyle = '#ffd23f'; for (let k = 0; k < 5; k++) ctx.fillRect(Math.cos(k * 2.4) * br * 0.5, -Math.abs(Math.sin(k * 1.7)) * br * 0.4 * load, 0.06, 0.06); } }
  ctx.fillStyle = ROD; poly([A.f * br, -0.05, A.f * (br + 0.26), -0.2, A.f * (br - 0.08), 0.16]); ctx.fill(); ctx.strokeStyle = ST2; ctx.lineWidth = 0.03; ctx.stroke();
  ctx.restore();
}
function drawPlayer(time) {
  if (PL.veh || !PL.b) return;
  const p = PL.b.translation(), f = PL.face, sw = Math.sin(PL.walk * 6) * (PL.gr || PL.lad ? 1 : 0.4);
  ctx.save(); ctx.translate(p.x, p.y); ctx.scale(f, 1); ctx.lineCap = 'round';
  ctx.strokeStyle = '#2f3b52'; ctx.lineWidth = 0.17; line(-0.05, 0.2, -0.05 + sw * 0.2, 0.66); line(0.05, 0.2, 0.05 - sw * 0.2, 0.66);
  ctx.strokeStyle = '#3a2a1a'; ctx.lineWidth = 0.15; line(-0.05 + sw * 0.2, 0.68, 0.08 + sw * 0.2, 0.68); line(0.05 - sw * 0.2, 0.68, 0.18 - sw * 0.2, 0.68);
  ctx.fillStyle = '#b5412f'; ctx.beginPath(); ctx.roundRect(-0.22, -0.36, 0.44, 0.64, 0.1); ctx.fill();
  ctx.strokeStyle = '#2f3b52'; ctx.lineWidth = 0.05; line(-0.1, -0.34, -0.08, 0.2); line(0.1, -0.34, 0.08, 0.2);
  ctx.fillStyle = '#e8b98f'; circ(0.03, -0.53, 0.17);
  ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.arc(0.03, -0.57, 0.19, Math.PI, 0); ctx.fill(); ctx.fillRect(-0.18, -0.59, 0.5, 0.05);
  const n = PL.inv.length;
  if (n) { ctx.fillStyle = '#8b9099'; poly([-0.42, 0.0, -0.18, 0.0, -0.22, 0.3, -0.38, 0.3]); ctx.fill(); ctx.fillStyle = '#7a5632'; ctx.fillRect(-0.4, -0.02 - 0.08 * Math.min(1, n / handCap()), 0.2, 0.05 + 0.08 * Math.min(1, n / handCap())); }
  ctx.restore();
  const sx = p.x + f * 0.05, sy = p.y - 0.2;
  if (PL.panning || PL.busy > 0) {
    const w = Math.sin(time * 14) * 0.08;
    ctx.strokeStyle = '#e8b98f'; ctx.lineWidth = 0.1; line(sx, sy, sx + f * 0.35 + w, sy + 0.3);
    ctx.fillStyle = '#3f4650'; ctx.beginPath(); ctx.ellipse(sx + f * 0.45 + w, sy + 0.34, 0.3, 0.09, w, 0, 6.3); ctx.fill();
    ctx.fillStyle = '#9fd0e8'; ctx.beginPath(); ctx.ellipse(sx + f * 0.45 + w, sy + 0.33, 0.22, 0.05, w, 0, 6.3); ctx.fill();
    return;
  }
  let ang = Math.atan2(PL.aim.y - sy, PL.aim.x - sx); const side = Math.cos(ang) >= 0 ? 1 : -1; ang -= side * PL.swing * 0.9;
  const hx = sx + Math.cos(ang) * 0.35, hy = sy + Math.sin(ang) * 0.35, ex = sx + Math.cos(ang) * 1.2, ey = sy + Math.sin(ang) * 1.2;
  ctx.strokeStyle = '#e8b98f'; ctx.lineWidth = 0.1; line(sx, sy, hx, hy);
  ctx.strokeStyle = '#8a6a3c'; ctx.lineWidth = 0.06; line(sx + Math.cos(ang) * 0.1, sy + Math.sin(ang) * 0.1, ex, ey);
  ctx.strokeStyle = '#b9bec8'; ctx.lineWidth = S.up.dig >= 1 ? 0.2 : 0.16; line(ex, ey, ex + Math.cos(ang) * 0.24, ey + Math.sin(ang) * 0.24);
}
let hudT = 0, tubCount = 0;
function render(dt, time) {
  // camera
  let fx = 31, fy = -13, z = 40;
  if (booted) {
    if (PL.veh) { const q = PL.veh.b.translation(), ex = PL.veh.kind === 'ex'; fx = ex ? (q.x * 2 + PL.veh.bcx) / 3 : q.x; fy = q.y - 1.2; z = (ex ? 34 : 36) / Math.sqrt(PL.veh.s); }
    else { const p = PL.b.translation(); fx = p.x + (mouse.sx / W - 0.5) * 3; fy = p.y - 0.8 + (mouse.sy / H - 0.5) * 2; z = 46; }
  }
  const k = 1 - Math.exp(-dt * 5); z *= cam.user * clamp(H / 820, 0.6, 1.6);
  if (!booted || S.mode === 'play') { cam.x = lerp(cam.x, fx, k); cam.y = lerp(cam.y, fy, k); cam.z = lerp(cam.z, z, k); } // behind a menu the view holds still
  const hw = W / 2 / cam.z, hh = H / 2 / cam.z;
  if (hw * 2 < WORLD_W) cam.x = clamp(cam.x, hw, WORLD_W - hw);
  cam.y = Math.min(cam.y, Y0 + ROWS * CS - hh) + (cam.kick || 0); cam.kick = (cam.kick || 0) * 0.7;
  mouse.wx = cam.x + (mouse.sx - W / 2) / cam.z; mouse.wy = cam.y + (mouse.sy - H / 2) / cam.z;
  const season = booted ? clamp(1 - S.t / SEASON_LEN, 0, 1) : 0.2;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.globalAlpha = 1;
  drawBackdrop(season, time);
  if (!booted) return;
  if (S.t < 75 && S.mode === 'play') { ctx.fillStyle = 'rgba(255,255,255,.8)'; const n = Math.round((75 - S.t) * 1.6); for (let i = 0; i < n; i++) circ((hash(i, 1, 70) * W + time * (20 + i % 7 * 6)) % W, (time * (50 + i % 5 * 22) + hash(i, 2, 71) * H) % H, 1.2 + (i % 3) * 0.6); }
  const jx = shakeFx > 0 ? rand(-0.03, 0.03) : 0; shakeFx -= dt;
  ctx.setTransform(DPR * cam.z, 0, 0, DPR * cam.z, DPR * (W / 2 - (cam.x + jx) * cam.z), DPR * (H / 2 - cam.y * cam.z));
  ctx.imageSmoothingEnabled = true;
  flushDirty();
  ctx.drawImage(back, 0, Y0, WORLD_W, ROWS * CS);
  drawPlant(time);
  ctx.drawImage(tex, 0, Y0, WORLD_W, ROWS * CS);
  // prospect flags
  for (const f of S.flags) { ctx.strokeStyle = '#e8e0d0'; ctx.lineWidth = 0.05; line(f.x, f.y, f.x, f.y - 0.9); ctx.fillStyle = flagCol(f.v); poly([f.x, f.y - 0.9, f.x + 0.4, f.y - 0.75, f.x, f.y - 0.6]); ctx.fill(); }
  for (const v of VEHS) drawVehicle(v, time);
  const vx0 = cam.x - hw - 1, vx1 = cam.x + hw + 1;
  // loose dirt is hundreds of small balls: one path per colour
  ctx.beginPath(); for (const ch of chunks) if (!ch.fade && ch.x > vx0 && ch.x < vx1) { ctx.moveTo(ch.x + ch.r + 0.016, ch.y + 0.022); ctx.arc(ch.x + 0.016, ch.y + 0.022, ch.r, 0, 6.2832); }
  ctx.fillStyle = 'rgba(24,14,8,.5)'; ctx.fill();
  for (let g = 0; g < 12; g++) {
    const kind = (g / 3) | 0, shade = g % 3; ctx.beginPath();
    for (const ch of chunks) if (ch.kind === kind && ch.shade === shade && !ch.fade && ch.x > vx0 && ch.x < vx1) { ctx.moveTo(ch.x + ch.r, ch.y); ctx.arc(ch.x, ch.y, ch.r, 0, 6.2832); }
    ctx.fillStyle = CH_COL[kind][shade]; ctx.fill();
  }
  for (const ch of chunks) {
    if (ch.x < vx0 || ch.x > vx1) continue;
    if (ch.fade) { ctx.globalAlpha = clamp(1 - ch.fade / 2.5, 0, 1); ctx.fillStyle = CH_COL[ch.kind][ch.shade]; circ(ch.x, ch.y, ch.r); ctx.globalAlpha = 1; }
    else if (ch.gold > 0.6 * ch.v) { const q = ch.r / 0.088; ctx.fillStyle = '#ffd23f'; circ(ch.x - 0.012 * q, ch.y - 0.018 * q, 0.022 * q + 0.006); if (ch.gold > 2.4 * ch.v) circ(ch.x + 0.03 * q, ch.y + 0.025 * q, 0.018 * q + 0.004); } // flecks by richness of the ground it came from, not by the size of the piece
  }
  ctx.globalAlpha = 1;
  drawSluiceWater(time);
  drawPlayer(time);
  for (const p of parts) { ctx.globalAlpha = clamp(p.life / p.max, 0, 1); ctx.fillStyle = p.col; circ(p.x, p.y, p.size * 0.56); }
  ctx.globalAlpha = 1;
  // creek
  ctx.fillStyle = '#3f7f8c'; ctx.fillRect(0, YARD_Y + 0.35, CREEK_X, 0.7); ctx.fillStyle = '#356c78'; ctx.fillRect(0, YARD_Y + 0.7, CREEK_X, 0.35);
  ctx.strokeStyle = 'rgba(220,240,255,.6)'; ctx.lineWidth = 0.04; for (let i = 0; i < 6; i++) { const x = ((time * 0.8 + i) % 6); line(x, YARD_Y + 0.38, x + 0.4, YARD_Y + 0.38); }
  // reticle
  if (S.mode === 'play') {
    if (!PL.veh) { ctx.strokeStyle = PL.aimOk ? 'rgba(255,255,255,.75)' : 'rgba(255,255,255,.3)'; ctx.lineWidth = 0.03; ctx.beginPath(); ctx.arc(PL.aim.x, PL.aim.y, handRad(), 0, 6.2832); ctx.stroke(); }
    else if (PL.veh.kind === 'ex') { ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 0.04; line(mouse.wx - 0.2, mouse.wy, mouse.wx + 0.2, mouse.wy); line(mouse.wx, mouse.wy - 0.2, mouse.wx, mouse.wy + 0.2); }
  }
  // screen-space text
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const sxy = (x, y) => [(x - cam.x) * cam.z + W / 2, (y - cam.y) * cam.z + H / 2];
  ctx.textAlign = 'center'; ctx.lineJoin = 'round';
  const label = (x, y, text, col, size, pill) => { const [a, b] = sxy(x, y); ctx.font = '700 ' + size + 'px Rockwell, "Roboto Slab", Georgia, serif'; if (pill) { const w = ctx.measureText(text).width + 18; ctx.fillStyle = '#241d16'; ctx.beginPath(); ctx.roundRect(a - w / 2, b - size - 4, w, size + 12, 5); ctx.fill(); ctx.fillStyle = col; ctx.fillText(text, a, b); return; } ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(20,14,8,.85)'; ctx.strokeText(text, a, b); ctx.fillStyle = col; ctx.fillText(text, a, b); };
  for (const f of S.flags) if (f.x > vx0 && f.x < vx1) label(f.x + 0.2, f.y - 1.05, '$' + f.v.toFixed(f.v < 10 ? 1 : 0) + '/ft' + (f.d ? ' @' + Math.round(f.d * 3.28) + 'ft' : ''), flagCol(f.v), 12);
  for (const f of floaters) { ctx.globalAlpha = clamp(f.life, 0, 1); label(f.x, f.y - (1.6 - f.life) * 0.9, f.text, f.col, f.size); }
  ctx.globalAlpha = 1;
  if (S.mode === 'play' && !PL.veh) {
    const p = PL.b.translation();
    if (PL.busy > 0) label(p.x, p.y - 1.1, 'panning a sample…', '#f3ead7', 13, 1);
    else if (nearestVehicle(p)) label(p.x, p.y - 1.1, 'E — climb in', '#f3ead7', 13, 1);
    else if (PL.atTub && !PL.panning && (tubCount || (S.conc > 1 && !S.up.shake))) label(p.x, p.y - 1.1, 'hold E — pan', '#f3ead7', 13, 1);
  }
  if ((hudT -= dt) <= 0) { hudT = 0.12; updateHud(); }
}

// ---------- HUD
for (let i = 0; i < 12; i++) $('det').appendChild(document.createElement('i'));
function coachText() {
  if (tailFull) return '<b>The sluice tail is buried in tailings and the plant is choked</b>: it washes only as fast as the water cuts the heap away. Take a dozer down the ramp into the cut and push the heap left, off the bank into the creek. A bucket or a shovel shifts it too.';
  if (PL.veh && PL.veh.kind === 'ex' && PL.veh.inv.length + BPC > PL.veh.cap) return '<b>Bucket full.</b> Swing it over the truck bed or the hopper and hold <b>click</b> to dump.';
  if (PL.veh && PL.veh.kind === 'dozer') return 'Blade faces the <b>mouse</b> and follows its height: below the ground it cuts, above it spreads · <kbd>A</kbd> <kbd>D</kbd> drive' + (S.up.ripper ? ' · hold <b>click</b> to rip behind you' : '') + ' · <kbd>E</kbd> get out';
  if (PL.veh && PL.veh.kind === 'mon') return 'Hold <b>click</b>: the jet follows your <b>mouse</b> · wash the bank down, then drive the slurry to the cut · <kbd>A</kbd> <kbd>D</kbd> drag the skid · <kbd>E</kbd> get out';
  if (PL.veh) return PL.veh.kind === 'truck'
    ? '<kbd>A</kbd> <kbd>D</kbd> drive · hold <kbd>W</kbd> to tip the bed · <kbd>E</kbd> get out · <kbd>R</kbd> recover to the road'
    : 'The bucket follows your <b>mouse</b> and digs what it touches · hold <b>click</b> to dump · <kbd>A</kbd> <kbd>D</kbd> track · <kbd>E</kbd> get out' + (S.up.breaker ? ' · <kbd>Q</kbd> swaps bucket and breaker' : '');
  const cap = handCap(), n = PL.inv.length, where = S.up.sluice ? 'into the hopper' : 'into the wash tub';
  if (S.season === 1 && S.stats.career <= 0) {
    if (!S.stats.samples) return 'Walk right, past the stakes onto your claim, and press <kbd>Q</kbd> to pan a sample. You want <b>gold specks</b> and a high <b>$/ft</b>.';
    if (tubCount > 0 && !n) return 'At the edge of the cut press <kbd>S</kbd> to take the ladder down (<kbd>W</kbd> climbs back up) and hold <kbd>E</kbd> at the wash tub to pan your dirt.';
    if (n >= cap) return 'Buckets full. Carry them left to the edge of the cut and hold <b>right click</b> to pour them ' + where + '.';
    if (S.stats.dug < 8) return 'Found some color? Aim with the mouse and hold <b>left click</b> to dig. Pay dirt goes in your buckets. Rich ground? <kbd>B</kbd>: the bank lends enough for an excavator and a truck.';
  }
  if (PL.atTub) return (tubCount || (S.conc > 1 && !S.up.shake)) ? 'Hold <kbd>E</kbd> to pan.' : S.up.shake ? 'The shaker table is cleaning up for you. Keep the hopper fed.' : 'Nothing to pan yet. Pour pay dirt over the edge of the cut above.';
  if (n >= cap) return 'Full load. Carry it to the cut and pour it over the edge with <b>right click</b>, ' + where + '. Empty-handed, <kbd>H</kbd> hops you back to the diggings.';
  if (S.conc > 20 && !S.up.shake) return '<b>' + money(S.conc * saleMult()) + '</b> of concentrate is waiting. Pan it at the tub with <kbd>E</kbd> before freeze-up, or it sells at half.';
  return '<b>Left click</b> dig · <b>right click</b> pour · <kbd>F</kbd> scoop loose dirt · <kbd>Q</kbd> prospect · <kbd>B</kbd> catalog';
}
function updateHud() {
  if (!booted) return;
  const lease = (S.deed ? 0 : leaseFor(S.season)) + loanDue(), val = S.gold * saleMult(), t = Math.max(0, S.t);
  $('hSeason').textContent = 'Season ' + S.season; $('hDay').textContent = 'Day ' + Math.min(120, 1 + Math.floor((1 - t / SEASON_LEN) * 120)) + ' of 120';
  $('bTime').style.width = (100 * (1 - t / SEASON_LEN)) + '%';
  $('hTime').textContent = Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); $('hTime').style.color = t < 60 ? '#e0604a' : '';
  $('hGold').textContent = ozs(S.gold); $('hGoldUsd').textContent = money(val); $('hPrice').textContent = money(S.price) + '/oz';
  $('bLease').style.width = Math.min(100, 100 * val / (lease || 1)) + '%'; $('bLease').style.background = val >= lease ? '#8fc45a' : '#ffd23f';
  $('hLease').textContent = !lease ? 'Deed held — no lease' : (S.loan > 0 ? (S.deed ? 'Bank ' : 'Lease + bank ') : 'Lease ') + (val >= lease ? 'covered ✓ ' : 'due ') + money(lease);
  $('hConc').textContent = S.up.sluice ? 'concentrate ' + money(S.conc * saleMult()) : '';
  $('hCash').textContent = money(S.cash); { const f = tailFill(); $('hTail').textContent = !S.up.sluice ? 'none: the pan makes none' : tailFull ? 'BURIED · plant choked' : 'yard ' + Math.round(f * f * 100) + '% full'; $('hTail').style.color = tailFull ? '#e0604a' : ''; }
  tubCount = 0; for (const ch of chunks) if (inWash(ch)) tubCount++;
  let name, lbl, n, cap;
  const v = PL.veh;
  if (!v) { name = CAT.find(c => c.k === 'dig').tiers[Math.min(1, S.up.dig)].n; lbl = CAT.find(c => c.k === 'haul').tiers[Math.min(1, S.up.haul)].n; n = PL.inv.length; cap = handCap(); }
  else if (v.kind === 'ex') { name = v.name; lbl = 'Bucket'; n = v.inv.length; cap = v.cap; }
  else if (v.kind === 'dozer') { name = v.name; lbl = 'Blade'; n = v.inv.length; cap = v.cap; }
  else if (v.kind === 'mon') { name = v.name; lbl = 'Jet'; n = v.jet ? YD : 0; cap = YD; }
  else { name = v.name; lbl = 'Bed'; n = v.inv.length; cap = v.cap; }
  $('hTool').textContent = name; $('hLoadL').textContent = lbl; $('hLoad').textContent = (n / YD).toFixed(1) + ' / ' + cap / YD + ' yd'; if (v && v.kind === 'mon') $('hLoad').textContent = v.jet ? 'on' : 'off';
  $('bLoad').style.width = Math.min(100, 100 * n / cap) + '%';
  if (S.up.discover >= 1) { const on = Math.round(S.det * 12), kids = $('det').children; for (let i = 0; i < 12; i++) kids[i].className = i < on && !v ? 'on' : ''; }
  const c = coachText(); if ($('coach').innerHTML !== c) $('coach').innerHTML = c;
}

// ---------- input
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'tab' || k.startsWith('arrow')) e.preventDefault();
  if (e.repeat) return;
  audioInit(); keys[k] = true; edge[k] = true;
  if (k === 'b') { if (S.mode === 'play') openShop(false); else if (S.mode === 'shop') { hideModal(); S.mode = 'play'; } }
  if (k === 'escape') { if (S.mode === 'play') showHelp(); else if (S.mode === 'help' || S.mode === 'shop') { hideModal(); S.mode = 'play'; } }
});
addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; mouse.l = mouse.r = false; });
addEventListener('mousemove', e => { mouse.sx = e.clientX; mouse.sy = e.clientY; });
cv.addEventListener('mousedown', e => { audioInit(); if (e.button === 0) mouse.l = true; if (e.button === 2) mouse.r = true; });
addEventListener('mouseup', e => { if (e.button === 0) mouse.l = false; if (e.button === 2) mouse.r = false; });
addEventListener('contextmenu', e => e.preventDefault());
// ---------- controller: an Xbox pad (or any pad the browser reads in its standard mapping), over Bluetooth or USB, polled every frame.
// In play it drives the game through the same key events as the keyboard, so every control behaves the same: the D-pad and the left stick
// (past half way) are the arrow keys, A jump, X interact (hold it at the tub to pan), Y prospect, B scoop, LB recover, RB hop, View help,
// Menu catalog. The triggers are the mouse buttons (RT left, LT right) and the right stick moves the cursor; clicking it cycles the zoom.
// Behind a menu the D-pad and the stick move the focus to the nearest button that way, A presses it, B backs out (Esc), Menu closes the catalog.
const pad = { st: {}, held: {}, l: false, r: false, inMenu: false, rumbleT: 0, seen: false };
const reticle = document.createElement('div');
reticle.style.cssText = 'position:fixed;z-index:9;width:22px;height:22px;margin:-11px 0 0 -11px;border:2px solid #f4c430;border-radius:50%;box-shadow:0 0 0 2px #15110c;pointer-events:none;display:none';
document.body.appendChild(reticle);
addEventListener('mousemove', () => { reticle.style.display = 'none'; }); // the real mouse takes the cursor back
addEventListener('gamepadconnected', e => { if (booted) toast('<b>Controller connected.</b> Right stick aims, <b>RT</b> digs, <b>X</b> gets in, <b>Menu</b> opens the catalog.'); });
const padKey = (type, k) => dispatchEvent(new KeyboardEvent(type, { key: k }));
const padTap = k => { padKey('keydown', k); padKey('keyup', k); };
function padFocus(el) {
  for (const o of document.querySelectorAll('.padfocus')) o.classList.remove('padfocus');
  if (el) { el.focus({ preventScroll: true }); el.classList.add('padfocus'); el.scrollIntoView({ block: 'nearest' }); }
}
// the focus moves to the nearest button in the direction (dx, dy): closest along it, with a penalty for being off to the side
function padMove(dx, dy) {
  const all = [...$('modal').querySelectorAll('button:not([disabled]),a[href]')].filter(el => el.offsetParent), at = document.activeElement;
  if (!all.length) return;
  if (!all.includes(at)) { padFocus(all[0]); return; } // nothing focused yet: the first button in tab order, as a browser would
  const r = at.getBoundingClientRect(), cx = r.x + r.width / 2, cy = r.y + r.height / 2; let best = null, bd = Infinity;
  for (const el of all) {
    if (el === at) continue;
    const q = el.getBoundingClientRect(), ex = q.x + q.width / 2 - cx, ey = q.y + q.height / 2 - cy, along = ex * dx + ey * dy;
    if (along <= 1) continue;
    const score = along + 2 * Math.abs(ex * dy - ey * dx); if (score < bd) { bd = score; best = el; }
  }
  if (best) padFocus(best);
}
function padRelease() {
  for (const k in pad.held) if (pad.held[k]) { pad.held[k] = false; padKey('keyup', k); }
  if (pad.l) { pad.l = false; mouse.l = false; } if (pad.r) { pad.r = false; mouse.r = false; }
}
function pollPad(dt) {
  const gp = navigator.getGamepads ? [...navigator.getGamepads()].find(p => p && p.connected) : null;
  if (!gp) { if (pad.seen) { pad.seen = false; padRelease(); pad.st = {}; } return; }
  pad.seen = true;
  const b = i => !!(gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5)), ax = i => gp.axes[i] || 0;
  const st = { a: b(0), b: b(1), x: b(2), y: b(3), lb: b(4), rb: b(5), lt: b(6), rt: b(7), view: b(8), menu: b(9), rs: b(11),
    left: b(14) || ax(0) < -0.5, right: b(15) || ax(0) > 0.5, up: b(12) || ax(1) < -0.5, down: b(13) || ax(1) > 0.5 };
  const was = pad.st, press = k => st[k] && !was[k]; pad.st = st;
  if ($('modal').classList.contains('on')) {
    if (!pad.inMenu) { pad.inMenu = true; padRelease(); padMove(0, 0); } // stop the miner, and put the focus on the menu's first button
    if (press('left')) padMove(-1, 0); if (press('right')) padMove(1, 0); if (press('up')) padMove(0, -1); if (press('down')) padMove(0, 1);
    if (press('a')) {
      const el = document.activeElement, list = () => [...$('modal').querySelectorAll('button:not([disabled]),a[href]')].filter(q => q.offsetParent);
      if (!$('modal').contains(el)) padMove(0, 0);
      else { const i = list().indexOf(el); audioInit(); el.click(); setTimeout(() => { if ($('modal').contains(document.activeElement)) return; const l = list(); padFocus(l[Math.min(i, l.length - 1)] || null); }, 0); } // a menu that redraws keeps the focus where it was
    }
    if (press('b') || press('view')) padTap('escape');
    if (press('menu')) padTap('b');
    return;
  }
  if (pad.inMenu) { pad.inMenu = false; padFocus(null); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }
  // play: held buttons are held keys, so holds (panning at the tub, climbing) work as they do on the keyboard
  const want = { ' ': st.a, e: st.x, q: st.y, f: st.b, r: st.lb, h: st.rb, escape: st.view, b: st.menu, arrowleft: st.left, arrowright: st.right, arrowup: st.up, arrowdown: st.down };
  for (const k in want) if (want[k] !== !!pad.held[k]) { pad.held[k] = want[k]; padKey(want[k] ? 'keydown' : 'keyup', k); }
  if (st.rt !== pad.l) { pad.l = mouse.l = st.rt; if (st.rt) audioInit(); }
  if (st.lt !== pad.r) { pad.r = mouse.r = st.lt; }
  // the right stick moves the cursor: slow near the middle for fine aim, quick at the edge
  const rx = ax(2), ry = ax(3), m = Math.hypot(rx, ry);
  if (m > 0.15) {
    const v = 1100 * Math.pow((m - 0.15) / 0.85, 2) / m * dt;
    mouse.sx = clamp(mouse.sx + rx * v, 0, W); mouse.sy = clamp(mouse.sy + ry * v, 0, H); reticle.style.display = 'block';
  }
  if (reticle.style.display === 'block') { reticle.style.left = mouse.sx + 'px'; reticle.style.top = mouse.sy + 'px'; }
  if (press('rs')) cam.user = cam.user > 1.2 ? 0.7 : cam.user < 0.9 ? 1 : 1.4;
  // rumble: a jolt when ground breaks or a machine strains, a light buzz while the monitor's jet runs
  const act = gp.vibrationActuator;
  if (act && act.playEffect && clock > pad.rumbleT) {
    const v = PL.veh, strong = clamp((cam.kick || 0) * 14, 0, 1), weak = v && v.jet ? 0.18 : v && v.strain > 0.5 ? 0.3 : 0;
    if (strong > 0.2 || weak) { pad.rumbleT = clock + 0.07; act.playEffect('dual-rumble', { duration: 80, strongMagnitude: strong > 0.2 ? strong : 0, weakMagnitude: weak }).catch(() => {}); }
  }
}
// ---------- ?tune: sliders for the hydraulic monitor's feel, for playtesting. The address bar keeps the values so a setting can be shared as a link.
if (new URLSearchParams(location.search).has('tune')) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:10px;top:110px;z-index:5;width:250px;background:#241d16;border:1px solid #6b5a3a;border-radius:4px;padding:8px 12px;color:#f3ead7;font:12px/1.3 system-ui,sans-serif;box-shadow:3px 3px 0 rgba(20,14,8,.45)';
  const rows = [['soft', 'Soil, gravel, fill', 3, 0.05], ['rubble', 'Rubble', 3, 0.05], ['frost', 'Frozen muck (thaws)', 8, 0.1], ['hard', 'Hardpan (loosens)', 2, 0.05],
    ['full', 'Full force out to (share of reach)', 1, 0.05], ['tail', 'Force left at full reach', 1, 0.05], ['push', 'Shove on loose dirt', 4, 0.1]];
  box.innerHTML = '<div style="text-transform:uppercase;letter-spacing:.12em;color:#b9ab8e;font-size:11px;margin-bottom:6px">Monitor tuning</div>'
    + rows.map(([k, n, max, st]) => '<label style="display:block;margin:5px 0">' + n + ' <b id="tv-' + k + '" style="float:right"></b><input id="tn-' + k + '" type="range" min="0" max="' + max + '" step="' + st + '" style="width:100%;accent-color:#f4c430"></label>').join('')
    + '<div style="display:flex;gap:6px;margin-top:6px"><button id="tg1">Hand Giant</button><button id="tg2">Big Giant</button><button id="tg0">Defaults</button></div>';
  document.body.appendChild(box);
  const DEF = { ...JET }, show = () => {
    for (const [k] of rows) { $('tn-' + k).value = JET[k]; $('tv-' + k).textContent = '\u00d7' + (+JET[k]).toFixed(2).replace(/\.?0+$/, ''); }
    const q = new URLSearchParams(location.search); for (const k in JET) if (JET[k] !== DEF[k]) q.set(k, JET[k]); else q.delete(k);
    history.replaceState(null, '', '?' + q.toString().replace(/tune=(&|$)/, 'tune$1'));
  };
  for (const [k] of rows) { const el = $('tn-' + k); el.oninput = () => { JET[k] = +el.value; show(); }; el.onchange = () => el.blur(); } // blur: arrow keys go back to the miner
  const give = n => { if (!booted) return; S.up.monitor = n; applyUpgrades(); toast('Tuning: ' + MON[n].n + ' on the road.'); };
  $('tg1').onclick = () => give(1); $('tg2').onclick = () => give(2); $('tg0').onclick = () => { Object.assign(JET, DEF); show(); };
  show();
}
addEventListener('wheel', e => { if (S.mode === 'play') cam.user = clamp(cam.user * (e.deltaY > 0 ? 0.92 : 1.08), 0.5, 1.8); }, { passive: true });

// ---------- main loop
function tick() {
  S.time += DT; S.t -= DT; while (S.intN < Math.min(3, Math.floor((1 - S.t / SEASON_LEN) * 4))) accrue();
  mouse.wx = cam.x + (mouse.sx - W / 2) / cam.z; mouse.wy = cam.y + (mouse.sy - H / 2) / cam.z;
  tickPlayer();
  for (const v of VEHS) tickVehicle(v);
  flushCols(); world.step();
  const roll = PIT_X + 0.6; // out on the claim dirt is sluggish and heaps up; in the plant it rolls
  for (let i = chunks.length - 1; i >= 0; i--) {
    const ch = chunks[i], t = ch.b.translation();
    if (field(t.x, t.y) > ISO + 2.5) { // squeezed, buried or shot into the ground: never through the world. On the claim it becomes ground, in the plant it comes back out on top
      if ((t.x > roll || t.x < YARD_X) && ch.kind <= K_ROCK) { ch.x = t.x; ch.y = t.y; pack(i); dbg.packed++; continue; }
      do t.y -= CS / 2; while (field(t.x, t.y) > ISO - 2);
      ch.b.setTranslation(t, true); ch.b.setLinvel({ x: 0, y: 0 }, true); dbg.rescued++;
    }
    const mv = Math.abs(t.x - ch.x) + Math.abs(t.y - ch.y); ch.rest = mv < 0.003 ? ch.rest + DT : mv > 0.03 ? 0 : ch.rest; ch.x = t.x; ch.y = t.y; if (ch.wet > 0) ch.wet -= DT; // a nudge from packing neighbours does not restart the clock
    if ((t.x > roll || t.x < YARD_X) !== ch.lock) { ch.lock = !ch.lock; ch.b.setAngularDamping(ch.lock ? 40 : 1.6); }
  }
  tickPlant(); tickCollapse(); tickSettle();
  for (let i = parts.length - 1; i >= 0; i--) { const p = parts[i]; p.life -= DT; p.vy += p.g * DT; p.x += p.vx * DT; p.y += p.vy * DT; if (p.life <= 0) { parts[i] = parts[parts.length - 1]; parts.pop(); } }
  for (let i = floaters.length - 1; i >= 0; i--) if ((floaters[i].life -= DT) <= 0) floaters.splice(i, 1);
  if (S.t <= 60 && !S.warned) { S.warned = 1; toast('<b>One minute to freeze-up.</b> Get your dirt washed and your concentrate panned. Done already? <kbd>Esc</kbd> ends the season early.', 7000); sfx('horn'); }
  for (const k in edge) delete edge[k];
  if (S.t <= 0) endSeason();
}
let last = performance.now(), acc = 0, clock = 0;
function frame(ts) {
  const dt = Math.min(0.05, (ts - last) / 1000); last = ts; clock += dt;
  pollPad(dt);
  if (S.mode === 'play') {
    acc += dt; let n = 0;
    while (acc >= DT && n < 3 && S.mode === 'play') { tick(); acc -= DT; n++; }
    if (n === 3) acc = 0;
    if (engine) { const v = PL.veh; engine.g.gain.value = v ? 0.035 + 0.05 * Math.max(v.thr || 0, v.strain || 0) : 0; if (v) engine.o.frequency.value = 42 + Math.abs(v.b.linvel().x) * 7 + (v.thr || 0) * 12 - (v.strain || 0) * 9; }
  }
  render(dt, clock);
  requestAnimationFrame(frame);
}
// debug / test handle
const dbg = { rescued: 0, packed: 0 };
window.G = { tailFill, tailOut, topRow, deposit, YARD_X, YARD_Y, TAIL_KEEP, tickPlant, tailState: () => ({ tailV, tailFull, tailBlind }), dbg, GRAIN, FEED, discPen, estate, loanDue, field, YD, BPC, S, PL, VEHS, chunks, world, spawnChunk, setCell, solid, surfY, digCircle, collapseQ, enterVehicle, exitVehicle, cam, keys, edge, mouse, typ, gold, known, tick, endSeason, openShop, CAT, icon, applyUpgrades, startSeason, boot, save, render, COLS, ROWS, CS, Y0 };
// ---------- self-check: open index.html?selftest
function selfTest() {
  const fails = [], ok = (c, m) => { if (!c) fails.push(m); }, run = n => { for (let i = 0; i < n; i++) tick(); };
  boot(false); startSeason();
  { let fr = 0, rf = 0, early = 0; for (let k = 0; k < typ.length; k++) { const t = typ[k]; if (t === T_FROST) fr++; else if (t === T_REEF) rf++; else continue; if (k % COLS < colOf(TRACT_END[0])) early++; } ok(fr > 200 && rf > 200 && !early, 'tracts two and three must hold frozen muck and reefs, tract one neither: ' + [fr, rf, early]); }
  ok(digCircle(80, surfY(80) + 0.3, 0.5, 9, () => {}).dug === 0, 'ground past the lease line must not dig'); S.up.land = 2; applyUpgrades();
  const sum = () => gold.reduce((a, b) => a + b, 0);
  let got = 0; const before = sum();
  const res = digCircle(60, surfY(60) + 0.5, 1, 1, rec => { got += rec.gold; });
  ok(res.dug > 0 && Math.abs(before - sum() - got) < 0.01, 'digging must conserve gold');
  ok(digCircle(60, 11.8, 0.5, 3, () => {}).dug === 0, 'bedrock must not dig');
  { let n = 0, vol = 0; const r4 = digCircle(62, surfY(62) + 0.5, 0.5, 1, rec => { n++; vol += rec.v; }, null, HAND_BPC); ok(r4.dug > 0 && n === r4.dug * HAND_BPC && Math.abs(vol - r4.dug) < 1e-9, 'shovel cut: HAND_BPC balls a cell, volume kept'); }
  { const c = colOf(70); let r = 0; while (!solid(c, r)) r++; setCell(c, r - 1, T_FILL, 3); setCell(c, r - 2, T_FILL, 5); const g0 = sum(); press(70, Y0 + (r - 2) * CS); ok(!solid(c, r - 2) && Math.abs(sum() - g0) < 1e-9, 'machine weight must knock down a spike and keep its gold'); }
  { const bk = { br: 0.5, cap: 999, inv: [] }; bk.emit = rec => bk.inv.push(rec); const y = surfY(67) + 0.3, g1 = sum(); const a = rip(bk, 67, y, 67, y - 1, 0.5), b2 = rip(bk, 67, y, 67, y - 1, 2.5); ok(a.n === 0 && a.stop === 1 && b2.n === 3 && Math.abs(g1 - sum() - bk.inv.reduce((s, q) => s + q.gold, 0)) < 0.01, 'bucket work must add up: 0.5 breaks nothing, 2.5 more breaks three soil cells, got ' + a.n + ' then ' + b2.n); }
  { const c = colOf(69); let r = 0; while (!solid(c, r)) r++; for (let k = 1; k <= 3; k++) setCell(c, r - k, T_FILL, 1); const g1 = sum(); let left = 0; for (let k = 0; k < 6; k++) { deposit(c, r - 4, 1, 1); } for (let k = 1; k <= 8; k++) for (let q = r - 6; q < r; q++) if (solid(c - k, q) && typ[q * COLS + c - k] === T_FILL) left++; ok(left === 0 && Math.abs(sum() - g1 - 6) < 1e-9, 'a one-way deposit must not run back the other way, strays ' + left); }
  const g0 = sum(); run(900); // the pit walls slump in place, cell by cell
  let steep = 0; const top = c => { let r = 0; while (!solid(c, r)) r++; return r; };
  for (let c = colOf(56); c < colOf(64); c++) { const a = top(c), b = top(c + 1); if (Math.abs(a - b) > 1 && HARD[typ[Math.min(a, b) * COLS + (a < b ? c : c + 1)]] === 1) steep++; }
  ok(steep === 0 && chunks.length === 0 && Math.abs(sum() - g0) < 0.01, 'dug soft ground must slump to 45 degrees in place and keep its gold, steep ' + steep + ' loose ' + chunks.length);
  keys.d = true; run(540); keys.d = false;
  ok(PL.b.translation().x > 66, 'the player must walk through a dug pit without jumping, reached ' + PL.b.translation().x.toFixed(1));
  // balls buried in the ground or shot at it must come back out on top
  for (let i = 0; i < 60; i++) spawnChunk(84 + (i % 12) * 0.4, surfY(86) + (i < 30 ? 2.5 : -3 - (i % 5) * 0.3), { gold: 1, kind: K_DIRT }, 0, i < 30 ? 0 : 40);
  const m0 = sum(); run(90); ok(chunks.every(ch => field(ch.x, ch.y) < ISO + 2.5) && Math.abs(sum() + chunks.reduce((a, ch) => a + ch.gold, 0) + Math.max(0, pend) - m0 - 60) < 0.01, 'no ball may end up inside the ground or vanish');
  run(420); ok(chunks.length === 0, 'loose balls must pack down, left ' + chunks.length);
  for (let k = 0; k < BPC; k++) spawnChunk(90 + k * 0.3, surfY(90) - 1, { gold: 5 / BPC, kind: K_DIRT }); const s0 = sum(); run(420);
  ok(chunks.length === 0 && Math.abs(sum() - s0 - 5) < 0.01, 'a cell of resting balls must settle back into the ground with its gold');
  S.up.sluice = 1; S.up.crush = 1; applyUpgrades();
  for (let i = 0; i < 12; i++) spawnChunk(28 + (i % 4) * 0.5, -1 - (i >> 2) * 0.5, { gold: 10, kind: K_ROCK });
  run(1800);
  ok(Math.abs(S.conc - 12 * 10 * REC.sluice) < 0.5, 'jaw, rolls and sluice must recover the sluice rate from rock, got ' + S.conc.toFixed(1));
  ok(chunks.length === 0 && S.tail === 12, 'tailings must wash away, left ' + chunks.length);
  // the plant's pace is the feed rolls: 10 yards of dirt at 5/8 of a yard a second cannot be through in 8 seconds, and none may be left after 40; raw rock is slower still
  S.up.crush = 0; applyUpgrades(); S.conc = 0; S.tail = 0;
  { const per = Math.round(8 * SQ); for (let i = 0; i < 10 * YD; i++) spawnChunk(26.5 + (i % per) * 0.3 / SQ, -3 + Math.floor(i / per) * 0.3 / SQ, { gold: 1, kind: K_DIRT }); }
  run(480); const t8 = S.tail; run(1920);
  ok(t8 > 6 * GRAIN && t8 <= FEED[1] * 8 && S.tail === 10 * YD && chunks.length === 0, 'sluice box must wash at the pace of its rolls and never jam: ' + t8 + ' in 8 s, ' + S.tail + ' in 40 s, left ' + chunks.length);
  S.tail = 0; { const per = Math.round(5 * SQ); for (let i = 0; i < 20 * GRAIN; i++) spawnChunk(27 + (i % per) * 0.3 / SQ, -1 + Math.floor(i / per) * 0.3 / SQ, { gold: 1, kind: K_ROCK }); }
  run(720); ok(S.tail > 4 * GRAIN && S.tail <= ROCK_FEED * 12, 'raw rock must crawl through the rolls, washed ' + S.tail + ' in 12 s'); run(1500); ok(chunks.length === 0, 'rock must clear the rolls, left ' + chunks.map(ch => ch.kind + '@' + ch.x.toFixed(1) + ',' + ch.y.toFixed(1) + (ch.fed ? 'f' : '') + (ch.done ? 'd' : '') + ' rest ' + ch.rest.toFixed(1)).join(' '));
  // tailings: a sixth of what is washed heaps in the yard as ground; when the heap buries the sluice tail the rolls stop, and they run again once it is cleared
  { const yard = () => { let n = 0; for (let c = 0; c < colOf(YARD_X); c++) for (let r = 0; r < rowOf(YARD_Y); r++) if (typ[r * COLS + c] === T_FILL) n++; return n; }, o = tailOut(), c = colOf(o.x), wipe = () => { for (let q = 0; q < colOf(YARD_X); q++) for (let r = 0; r < rowOf(YARD_Y); r++) if (typ[r * COLS + q] === T_FILL) setCell(q, r, 0, 0); };
    wipe(); washT = 99; tailV = 6.5; run(1); ok(yard() === 6, 'six cells of tailings must land in the yard, got ' + yard());
    let cap = 6; while (tailFill() < 1 && cap < 2000) { deposit(c, rowOf(o.y), 0); cap++; } run(1);
    for (let i = 0; i < 3 * YD; i++) spawnChunk(27 + (i % 8) * 0.2, -1 - Math.floor(i / 8) * 0.2, { gold: 1, kind: K_DIRT }); S.tail = 0; run(600);
    ok(tailFull && S.tail === 0 && cap > 40 && cap < 400, 'a buried sluice tail must stop the rolls: washed ' + S.tail + ', yard held ' + cap + ' cells');
    wipe(); run(900); ok(!tailFull && S.tail === 3 * YD, 'a cleared yard must start the rolls again, washed ' + S.tail); wipe(); }
  { const r0 = surfY(60) + 3, pin = discPen(60, r0, 0.5), pout = discPen(60, surfY(60) - 2, 0.5); ok(pin > 0 && pout === 0 && discPen(60.02, r0, 0.5) !== pin, 'bucket depth in the ground must be zero in the air and change smoothly underground'); }
  S.cash = 1000; S.loan = 400; S.deed = true; S.up.sluice = 2; S.up.crush = 1; ok(Math.abs(estate() - (1000 - 400 + DEED + gearValue())) < 1e-6 && gearValue() >= (500 + 3200 + 1500) / 2, 'estate must be cash, deed and gear at half price, less the bank'); S.deed = false; S.cash = 0; S.loan = 0;
  S.gold = 1000; S.conc = 0; S.tail = 0; S.t = 0; S.loan = 1000; S.intN = 0; run(1);
  ok(S.mode === 'summary' && Math.abs(S.loan - 900) < 0.01 && Math.abs(S.cash - (1000 * saleMult() - 300 - (1000 * Math.pow(1 + LOAN_RATE, 4) - 900))) < 1, 'season must settle gold sale minus lease minus the bank (four interest marks and a tenth), loan left ' + S.loan.toFixed(2));
  ok([T_HARDPAN, T_FRAC, T_REEF, T_BEDROCK, T_PAD].every(t => jetWork(t, 1, MON[1]) === 0), 'water must not cut hardpan, bedrock, reef or the road');
  ok(jetWork(T_SOIL, 1, MON[1]) > jetWork(T_SOIL, MON[1].reach * 0.95, MON[1]) && jetWork(T_SOIL, MON[2].reach * 0.95, MON[2]) > 0, 'the jet must weaken with distance and still cut at full reach');
  for (const c of CAT) c.tiers.forEach((t, i) => { const s = icon(c.k, i || +(t.n === 'None')); if (new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror') || /NaN|undefined/.test(s)) fails.push('icon ' + c.k + i); });
  const msg = fails.length ? 'SELFTEST FAIL: ' + fails.join(' | ') : 'SELFTEST PASS';
  console.log(msg); document.title = msg; return fails;
}
if (location.search.includes('selftest')) selfTest(); else showTitle();
requestAnimationFrame(frame);
})();
