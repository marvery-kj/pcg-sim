// 地下通道裁判：拿官方 0.6.01 的 Underground.simulate 真跑（不是自研模型）
// 结构照 tools/judge.js：常驻无头 Chrome + 注入存档 + 一次 eval 跑完一批，避免每场一次 CDP 往返。
//
// 用法（当库）：
//   const UJ = require('./tools/underjudge.js');
//   const r = await UJ.runBatch([{ specs:[{uid:'u0',id:64602,level:100,rank:5}], runs:6 }], 'flooded', 1);
//   // → [{ floors:[269,265,...] }]
//
// 坑（p000052）：simulate 内部 k(rt) 要的是 **mon 对象数组**，不是 uid 数组 —— 传 uid 会在 curHp 里崩。
// 每次 eval 约 0.38s/场，所以一批控制在 ~80 场（≈30s），别撞看门狗。
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open } = require('./cdp.js');

const ROOT = path.join(__dirname, '..');
const SAVE = process.env.PCG_SAVE || path.join(ROOT, '_cache', 'save.json');

const envMs = (k, d) => { const v = +process.env[k]; return Number.isFinite(v) && v > 0 ? v : d; };
const BUDGET = {
  bootMs: envMs('PCG_UJ_BOOT_MS', 45000),
  evalMs: envMs('PCG_UJ_EVAL_MS', 120000),
  idleMs: envMs('PCG_UJ_IDLE_MS', 180000),
  // 一批最多跑多少场（用于 node 侧切片，防止单次 eval 超预算）
  batchSims: envMs('PCG_UJ_BATCH_SIMS', 80),
};

const HARNESS = `
  const U = __PCT__.Underground;

  // 一批队伍各跑 runs 场。items: [{specs:[mon对象...], runs:N}]
  globalThis.__under = async function (items, themeKey, startFloor, deadline) {
    const theme = U.themeOf(themeKey);
    if (!theme) return { __err: 'no theme: ' + themeKey };
    const out = [];
    for (const it of items) {
      const floors = [];
      const n = Math.max(1, Math.floor(it.runs || 1));
      for (let i = 0; i < n; i++) {
        if (deadline && Date.now() > deadline) return { __err: 'timeout', done: out };
        const res = await U.simulate(it.specs, theme, Math.max(1, Math.floor(startFloor || 1)));
        floors.push(Number(res.floors) || 0);
      }
      out.push({ floors });
    }
    return { done: out };
  };

  // 地区进度 → 敌人池的图鉴上限（游戏 ue(theme) 用的就是这套 regionDone 判定）
  globalThis.__prog = function () {
    const G = __PCT__.Game, S = __PCT__.STORY;
    const done = (S.REGIONS || []).filter(r => r.dex && !r.follows && G.regionDone(r.key));
    return {
      done: done.map(r => r.key),
      dexCap: Math.max(151, ...done.map(r => r.dex[1])),
    };
  };

  // 单场明细（诊断用：foes / camps / lost / steps）
  globalThis.__underOne = async function (specs, themeKey, startFloor) {
    const theme = U.themeOf(themeKey);
    if (!theme) return { __err: 'no theme: ' + themeKey };
    const res = await U.simulate(specs, theme, Math.max(1, Math.floor(startFloor || 1)));
    return {
      floors: res.floors, guards: res.guards, steps: res.steps, lost: res.lost || null,
      camps: (res.camps || []).length, end: res.end,
      foes: (res.foes || []).slice(0, 12),
      gfoes: Object.keys(res.gfoes || {}).slice(0, 8).map(Number),
      theme: theme.name || themeKey
    };
  };
  'ok';
`;

let sessions = [];          // [{ s: session, booting: Promise }]
let idleTimer = null;

function withTimeout(p, ms, what) {
  let t = null;
  const guard = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(`${what} 超过 ${ms / 1000}s 没响应（看门狗）`)), ms);
    t.unref?.();
  });
  return Promise.race([p, guard]).finally(() => { if (t) clearTimeout(t); });
}

function kill() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  for (const it of sessions) { if (it.s) { try { it.s.close(); } catch (e) {} } }
  sessions = [];
}

function touchIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { console.log('[underjudge] 空闲回收浏览器'); kill(); }, BUDGET.idleMs);
  idleTimer.unref?.();
}

async function boot(idx) {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const saveText = fs.readFileSync(SAVE, 'utf8');
  const port = 9401 + idx;
  const profile = path.join(ROOT, '_cache', idx ? `_chrome_u${idx}` : '_chrome_u');
  const s = await open('http://127.0.0.1:8796/min.html', { port, profile });
  try {
    await s.goto('http://127.0.0.1:8796/min.html');
    await new Promise(r => setTimeout(r, 1200));
    await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
    await s.goto('http://127.0.0.1:8796/min.html');
    const ok = await withTimeout(
      s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Underground && __PCT__.Game.S);`, BUDGET.bootMs),
      BUDGET.bootMs + 5000, '游戏启动');
    if (!ok) throw new Error('游戏没起来（__PCT__.Underground 不可见）');
    await withTimeout(s.eval(HARNESS), BUDGET.evalMs, '注入 harness');
    console.log(`[underjudge] 会话 ${idx} 就绪（:${port}）`);
    return s;
  } catch (e) {
    try { s.close(); } catch (e2) {}
    throw e;
  }
}

async function ensureAt(idx) {
  if (!sessions[idx]) sessions[idx] = { s: null, booting: null };
  const it = sessions[idx];
  if (it.s) return it.s;
  if (!it.booting) {
    it.booting = (async () => { it.s = await boot(idx); return it.s; })();
  }
  try { return await it.booting; } finally { it.booting = null; }
}

async function ensure() { return ensureAt(0); }

// 一个会话跑一批（内部按 batchSims 切片）
async function runChunk(items, themeKey, startFloor, idx, opts) {
  const batchSims = opts.batchSims || BUDGET.batchSims;
  const all = items.map(() => ({ floors: [] }));
  let cursor = 0;
  while (cursor < items.length) {
    let n = 0, take = 0;
    while (cursor + take < items.length) {
      const c = Math.max(1, items[cursor + take].runs || 1);
      if (take > 0 && n + c > batchSims) break;
      n += c; take++;
    }
    const slice = items.slice(cursor, cursor + take);
    const deadline = Date.now() + (opts.budgetMs || BUDGET.evalMs - 15000);
    const res = await withTimeout(
      (async () => {
        const s = await ensureAt(idx);
        return s.eval(`return (async () => await globalThis.__under(${JSON.stringify(slice)}, ${JSON.stringify(themeKey)}, ${startFloor}, ${deadline}))();`);
      })(),
      BUDGET.evalMs, `地下通道批量复算(会话${idx})`);
    if (res && res.__err) {
      if (res.__err === 'timeout' && Array.isArray(res.done)) {
        for (let i = 0; i < res.done.length; i++) all[cursor + i].floors.push(...res.done[i].floors);
        cursor += res.done.length;
        continue;
      }
      throw new Error(res.__err);
    }
    for (let i = 0; i < take; i++) all[cursor + i].floors.push(...((res.done[i] || {}).floors || []));
    cursor += take;
  }
  return all;
}

// 多会话并行：按场次把 items 贪心分成 W 份
async function runBatch(items, themeKey, startFloor = 1, opts = {}) {
  const W = Math.max(1, Math.min(opts.workers || 1, 8, items.length || 1));
  if (W === 1) {
    const out = await runChunk(items, themeKey, startFloor, 0, opts);
    touchIdle();
    return out;
  }
  // 贪心分片：每片总场次尽量均衡
  const bins = Array.from({ length: W }, () => ({ items: [], idx: [], sims: 0 }));
  const order = items.map((it, i) => ({ it, i })).sort((a, b) => (b.it.runs || 1) - (a.it.runs || 1));
  for (const x of order) {
    bins.sort((a, b) => a.sims - b.sims);
    bins[0].items.push(x.it); bins[0].idx.push(x.i); bins[0].sims += (x.it.runs || 1);
  }
  const parts = await Promise.all(bins.filter(b => b.items.length).map((b, n) =>
    runChunk(b.items, themeKey, startFloor, n, opts).then(res => ({ idx: b.idx, res }))
  ));
  const out = items.map(() => ({ floors: [] }));
  for (const p of parts) for (let i = 0; i < p.idx.length; i++) out[p.idx[i]] = { floors: p.res[i].floors };
  if (opts.onProgress) opts.onProgress(items.length, items.length);
  touchIdle();
  return out;
}

// 单场明细（诊断）
async function runOne(specs, themeKey, startFloor = 1) {
  const s = await ensureAt(0);
  const res = await withTimeout(
    s.eval(`return (async () => await globalThis.__underOne(${JSON.stringify(specs)}, ${JSON.stringify(themeKey)}, ${startFloor}))();`),
    BUDGET.evalMs, '地下通道单场');
  touchIdle();
  if (res && res.__err) throw new Error(res.__err);
  return res;
}

// 地区进度（权威：问引擎的 Game.regionDone）
async function progression() {
  const s = await ensureAt(0);
  const res = await withTimeout(s.eval(`return globalThis.__prog();`), 20000, '地区进度');
  touchIdle();
  return res;
}

async function close() { kill(); }

module.exports = { runBatch, runOne, progression, ensure, ensureAt, close, BUDGET };
