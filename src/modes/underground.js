// 地下通道（Souterrain / Expéditions）
// 规则全部来自 CONFIG.UNDERGROUND；敌方池按"已通关地区 + 主题同属性 + 非传说 + 进化链末端"生成
//
// ⚠️ 这是**离线兜底模型**，不要用它出推荐数字。
//   2026-12-08 对账（tools/undercheck.js，六主题 12 组）：中位 MAE **49.9 层**、偏差 **−46.7**、
//   over150 MAE **48.3** —— 系统性低估，且把「能不能上 150 层」判错（自研 27.5 vs 游戏 109）。
//   正路是 `tools/underjudge.js` → 官方 `Underground.simulate`（0.38s/场，可传 seed 复现）。
//   保留本文件的原因：无浏览器时可粗估，以及 `pools()` 的筛选逻辑还能当候选池预筛。
'use strict';
const E = require('../engine');
const { DEX, C } = E;
const UG = C.UNDERGROUND;

// 敌人池的图鉴上限：游戏 `ue(theme)` 用 `Tt = max(151, 已通关地区 maxDex)`。
// 本档 unova 已通关 → 649；未通关时要按实际进度传（gen5 之前的存档会小很多）。
const DEX_CAP_DONE = { kanto: 151, johto: 251, hoenn: 386, sinnoh: 493, unova: 649 };
const REGION_RANGE = { kanto: [1, 151], johto: [152, 251], hoenn: [252, 386], sinnoh: [387, 493], unova: [494, 649] };
const ALL_IDS = Object.keys(DEX).map(Number);

// 该 id 是否是进化链末端（没有仍存在于图鉴里的后续进化）
function isLineEnd(id) {
  const ev = require('../tables.json').EVOLUTIONS?.[id] || [];
  return !ev.some(e => DEX[e.to]);
}
function bst(id) {
  const s = DEX[id].stats;
  return s.hp + s.atk + s.def + s.spa + s.spd + s.spe;
}

// ---------- 楼层公式 ----------
function foeLevel(f) { return Math.min(100, Math.round(UG.LV0 + (f - 1) * UG.STEP)); }
function foeMult(f) {
  const flat = Math.ceil((100 - UG.LV0) / UG.STEP) + 1; // 101
  const top = UG.DEEP_FROM || Infinity;
  return 1 + Math.max(0, Math.min(f, top) - flat) * UG.OVER
           + Math.max(0, f - top) * (UG.DEEP_OVER ?? UG.OVER);
}

// ---------- 敌方池 ----------
// maxDex：图鉴上限（= 已通关地区 maxDex）。不截断会把 Gen6 的怪刷出来，游戏里根本不会出现。
const poolCache = new Map();
function pools(theme, maxDex = 649) {
  const key = theme.key + '@' + maxDex;
  if (poolCache.has(key)) return poolCache.get(key);
  const types = theme.types;
  const match = id => DEX[id].types.some(t => types.includes(t));
  const base = ALL_IDS.filter(id => {
    if (id > maxDex) return false;
    const p = DEX[id];
    return p && !p.legendary && !p.mythical && !p.baby && !p.unique && match(id) && isLineEnd(id);
  });
  const sin = base.filter(id => id >= 387 && id <= 493).sort((a, b) => bst(b) - bst(a)).slice(0, UG.GUARD_POOL || 10);
  const r = { wild: base.length ? base : sin, guard: sin.length ? sin : base };
  poolCache.set(key, r);
  return r;
}

// ---------- 一次远征 ----------
// team: [{id, level, shiny, rank, taste, ban}]
// 返回 { floors, minutes }
function runExpedition(team, theme, from, opts = {}) {
  const maxFloor = opts.maxFloor ?? UG.FLOORS;
  const P = pools(theme);
  const allies = team.map(m => E.unit(m));
  const heal = () => { for (const u of allies) u.hp = u.max; };
  const shuffle = () => { for (let i = allies.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [allies[i], allies[j]] = [allies[j], allies[i]]; } };

  let floors = from - 1, wall = 0;
  for (let f = from; f <= maxFloor; f++) {
    const foeId = P.wild[Math.floor(Math.random() * P.wild.length)];
    const foe = E.unit({ id: foeId, level: foeLevel(f), statMult: foeMult(f) });
    shuffle();
    if (!E.fightTeam(allies, foe)) break;
    if (Math.random() < UG.CAMP) heal();
    if (UG.GUARD_EVERY && f % UG.GUARD_EVERY === 0) {
      heal();
      const gid = P.guard[Math.floor(Math.random() * P.guard.length)];
      const guard = E.unit({ id: gid, level: foeLevel(f), statMult: foeMult(f) * UG.GUARD_MULT });
      if (!E.fightTeam(allies, guard)) break;
    }
    floors = f;
    const alive = allies.filter(u => u.hp > 0).length;
    wall += UG.FLOOR_EXTRA + (UG.WALL_FROM?.[from] ?? UG.WALL_MS) * UG.WALL_SLOW[Math.max(0, Math.min(3, alive))] / UG.STEP_MS;
  }
  return { floors, minutes: wall * UG.STEP_MS / 6e4 };
}

// 跑 N 次取均值
function evaluate(team, theme, from, runs = 30) {
  let sum = 0, best = 0, min = Infinity, mins = 0;
  for (let i = 0; i < runs; i++) {
    const r = runExpedition(team, theme, from);
    sum += r.floors; mins += r.minutes;
    if (r.floors > best) best = r.floors;
    if (r.floors < min) min = r.floors;
  }
  return { avg: +(sum / runs).toFixed(1), best, worst: min, minutes: +(mins / runs).toFixed(0), runs };
}

module.exports = { UG, foeLevel, foeMult, pools, runExpedition, evaluate, bst, isLineEnd, REGION_RANGE };
