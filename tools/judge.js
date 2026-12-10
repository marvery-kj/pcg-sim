// 游戏本体裁判（常驻）：给本地服务调用，把一套 6 只真打个 N 场，返回真实胜率/回合
// 只在页面请求时懒启动：本地 CDN(8796) + 无头 Chrome + 注入存档，之后复用同一个会话
//
// 可靠性（照 Helper 的「任务预算 + 看门狗」思路）：
//   · 预算：启动 45s、单场任务 90s、空闲 3 分钟自动回收
//   · 看门狗：任何一次 eval 超过 45s 没回 → 判定会话僵死 → 杀掉重建，重试一次
//   · 并发去重：同一组 (zone,tier,runs,uids) 的请求复用同一个进行中的 Promise
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open } = require('./cdp.js');
const clock = require('./simclock.js');

const ROOT = path.join(__dirname, '..');
const SAVE = path.join(ROOT, '_cache', 'save.json');

const envMs = (k, d) => { const v = +process.env[k]; return Number.isFinite(v) && v > 0 ? v : d; };
const BUDGET = {
  bootMs: envMs('PCG_JUDGE_BOOT_MS', 45000),   // 起浏览器 + 载入游戏
  evalMs: envMs('PCG_JUDGE_EVAL_MS', 45000),   // 单次 eval 的看门狗
  runMs: envMs('PCG_JUDGE_RUN_MS', 90000),     // 一次 /judge 任务的总预算
  idleMs: envMs('PCG_JUDGE_IDLE_MS', 180000),  // 空闲这么久就回收浏览器
};

const HARNESS = `
  const G = __PCT__.Game, LZ = __PCT__.LegendZones, A = __PCT__.Adventure, C = __PCT__.CONFIG;
  LZ.shut = () => false; LZ.over = () => false;     // 试算时放开「区域未开启/不在时间窗」的门禁
  // 假时钟（Helper simNow 同款）：本地域名 $o 已让令牌桶放行，这条是给「非 localhost」场景兜底。
  globalThis.__clock = globalThis.__CLOCK_OFF ? () => {}
    : (typeof globalThis.__simNow === 'function' ? globalThis.__simNow : () => {});
  globalThis.__PRIS = (() => { const s = JSON.parse(JSON.stringify(G.S));
    s.link = null; return JSON.stringify(s); })();

  globalThis.__one = function (uids, zoneId, tier, maxSteps) {
    const S = JSON.parse(globalThis.__PRIS);
    const zone = LZ.ZONES.find(z => z.id === zoneId);
    if (!zone) return { err: 'no zone' };
    S.road = uids.slice(); S.team = uids.slice();
    const adv = S.adv;
    adv.league = null; adv.event = null; adv.tower = null; adv.pending = null;
    const back = adv.chapter;
    adv.zone = tier ? { id: zoneId, foe: LZ.eliteFoe(zone), level: 100, back, elite: tier }
                    : { id: zoneId, foe: LZ.foe(zone), level: zone.level || 100, back };
    const base = { name: zone.zone, bg: zone.bg, fallback: zone.fallback, scene: zone.scene,
                   sky: zone.sky, habitat: zone.habitat, ch: back };
    if ('weather' in zone) base.weather = zone.weather;
    const node = { ...base, type: 'static', id: adv.zone.foe ?? zone.id,
                   level: tier ? 100 : (zone.level || 100), zone: zone.id, text: '' };
    if (tier) node.elite = tier;
    adv.nodes = [node]; adv.node = 0; adv.battle = null;
    return G.sandbox(S, () => {
      let done = null, turn = 0, bossMax = 0, hpLeft = 0;
      for (let i = 0; i < (maxSteps || 2500); i++) {
        globalThis.__clock((C && C.ACTION_MS) || 1000);
        const ev = A.step();
        const b = S.adv.battle;
        if (b) {
          if (b.turn > turn) turn = b.turn;
          const e = b.enemies && b.enemies[0];
          if (e) { if (!bossMax) bossMax = G.maxHp(e); hpLeft = e.hp; }
        }
        for (const x of ev || []) if (['victory','defeat','eliteWin','fled','stall','zoneDone'].includes(x.type)) done = x.type;
        if (done) break;
      }
      return { done, turn, bossMax: Math.round(bossMax), hpLeft: Math.max(0, Math.round(hpLeft)) };
    });
  };

  // deadline：到点就停，返回已完成的部分（预算用完不等于失败）
  globalThis.__judge = function (uids, zoneId, tier, runs, deadline) {
    let wins = 0, rsum = 0, prog = 0, done = 0;
    for (let i = 0; i < runs; i++) {
      if (deadline && Date.now() > deadline) break;
      const o = globalThis.__one(uids, zoneId, tier, 2500);
      if (o.err) return o;
      const win = o.done === 'victory' || o.done === 'eliteWin';
      if (win) wins++;
      rsum += o.turn || 0;
      prog += win ? 1 : (o.bossMax > 0 ? 1 - Math.max(0, Math.min(1, o.hpLeft / o.bossMax)) : 0);
      done++;
    }
    if (!done) return { error: '预算内一场都没跑完' };
    return { winRate: +(wins / done * 100).toFixed(1), avgTurns: +(rsum / done).toFixed(1),
             progress: +(prog / done * 100).toFixed(1), runs: done, wanted: runs, partial: done < runs };
  };
  'ok';
`;

let sess = null, booting = null, idleTimer = null;
const inflight = new Map();

// 看门狗：任何 CDP 调用超过 evalMs 没回，就认为会话僵死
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
  const s = sess; sess = null; booting = null;
  if (s) { try { s.close(); } catch (e) {} }
}

function touchIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { console.log('[judge] 空闲回收浏览器'); kill(); }, BUDGET.idleMs);
  idleTimer.unref?.();
}

async function boot() {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const saveText = fs.readFileSync(SAVE, 'utf8');
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9400 });
  try {
    if (process.env.PCG_JUDGE_CLOCK !== '0') await clock.attach(s);   // 假时钟：注入对后面的导航生效
    await s.goto('http://127.0.0.1:8796/min.html');
    await new Promise(r => setTimeout(r, 1200));
    await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
    await s.goto('http://127.0.0.1:8796/min.html');
    const ok = await withTimeout(
      s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, BUDGET.bootMs),
      BUDGET.bootMs + 5000, '游戏启动');
    if (!ok) throw new Error('游戏没起来');
    // 先声明「关时钟」，再注入 harness（harness 里读这个标志）
    if (process.env.PCG_JUDGE_CLOCK === '0') await s.eval('globalThis.__CLOCK_OFF = 1; return 1;');
    await withTimeout(s.eval(HARNESS), BUDGET.evalMs, '注入 harness');
    return s;
  } catch (e) {
    try { s.close(); } catch (e2) {}
    throw e;
  }
}

async function ensure() {
  if (sess) return sess;
  if (booting) return booting;
  booting = (async () => {
    sess = await boot();
    console.log('[judge] 裁判就绪');
    return sess;
  })();
  try { return await booting; } finally { booting = null; }
}

async function runOnce(uids, zone, tier, runs) {
  const s = await ensure();
  const deadline = Date.now() + BUDGET.runMs;
  const out = await withTimeout(
    s.eval(`return globalThis.__judge(${JSON.stringify(uids)}, ${+zone}, ${+tier}, ${runs}, ${deadline});`),
    BUDGET.runMs + 10000, '战斗复算');
  if (out && out.__err) throw new Error(out.__err);
  return out;
}

async function judge(uids, zone, tier = 0, runs = 30) {
  const n = Math.max(1, Math.min(200, +runs || 30));
  const key = `${zone}|${+tier}|${n}|${uids.join(',')}`;
  if (inflight.has(key)) return inflight.get(key);      // 连点/多标签页：复用同一份计算

  const p = (async () => {
    try {
      return await runOnce(uids, zone, tier, n);
    } catch (e) {
      // 会话僵死/崩溃：销毁重建，重试一次
      console.log('[judge] 第一次失败：' + e.message + ' → 重建浏览器重试');
      kill();
      try {
        return await runOnce(uids, zone, tier, n);
      } catch (e2) {
        throw e2;
      }
    } finally {
      touchIdle();
    }
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

async function close() { kill(); }

module.exports = { judge, ensure, close, BUDGET, _pid: () => (sess && sess.pid) || null };
