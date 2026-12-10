// 游戏本体裁判：用游戏自己的战斗代码复算 regress 的同一批样本，与自研引擎对照
// 用法：node tools/gamesim.js [每档取样条数] [每队模拟次数] [--limit N]
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');
const clock = require('./simclock.js');
const L = require('../src/modes/legend');

const ROOT = path.join(__dirname, '..');
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;
const FLAV = { 辣: 'atk', 涩: 'def', 干: 'spa', 苦: 'spd', 甜: 'spe' };
const statOf = lbl => { for (const ch of (lbl || '')) if (FLAV[ch]) return FLAV[ch]; return null; };

const args = process.argv.slice(2);
const PER = +args[0] || 3;
const RUNS = +args[1] || 40;
const LIMIT = (() => { const i = args.indexOf('--limit'); return i >= 0 ? +args[i + 1] : 0; })();
const ONLY = (() => {
  const i = args.indexOf('--boss');
  return i >= 0 ? new Set(args[i + 1].split(',').map(Number)) : null;
})();
// 天气钉死（t000038 A）：游戏侧天气是按 time slot 掷的，真值若在随机天气上平均，
//   自研侧就必须知道那一刻是什么天气 —— 做不到就两侧同钉。'auto' = 不钉（旧行为）。
const WX = (() => { const i = args.indexOf('--weather'); return i >= 0 ? args[i + 1] : 'auto'; })();
const ONLY_TIER = (() => {
  const i = args.indexOf('--tier');
  return i >= 0 ? new Set(args[i + 1].split(',').map(Number)) : null;
})();

function toSpec(id, b) {
  const st = statOf(b.lbl);
  return { id, s: b.s ? 1 : 0, r: b.r || 0, ...(st && b.pct ? { t: st, pct: b.pct } : {}) };
}
function pick(list, n) {
  if (list.length <= n) return list.slice();
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round(i * (list.length - 1) / (n - 1))]);
  return out;
}

const rows = [];
for (const b of ALL.bosses) {
  if (!L.zoneOf(b.foeId)) continue;
  const sets = [];
  if (b.normal) sets.push([0, b.normal.top10]);
  for (const [d, e] of Object.entries(b.elites || {})) sets.push([+d, e.top10]);
  for (const [tier, list] of sets) {
    if (!list || !list.length) continue;
    for (const t of pick(list, PER)) {
      if (ONLY && !ONLY.has(b.foeId)) continue;
      if (ONLY_TIER && !ONLY_TIER.has(tier)) continue;
      rows.push({
        id: b.foeId, name: ZH[b.foeId] || b.nameZh, tier,
        gWin: t.winRate, gR: t.avgTurns ?? t.avgRounds, label: t.tierLabel,
        specs: t.ids.map((id, i) => toSpec(id, t.monBuilds[i] || {})),
      });
    }
  }
}
const work = LIMIT ? rows.slice(0, LIMIT) : rows;
console.log(`样本 ${work.length}/${rows.length}（每档取 ${PER} 条，每队 ${RUNS} 次）\n`);

const HARNESS = `
  const G = __PCT__.Game, LZ = __PCT__.LegendZones, A = __PCT__.Adventure;
  // 试验台开关：神兽区有「开启条件 / 时间窗」，正式玩法里未达成会 zoneShut。
  // 我们只测战斗数值，所以在内存里把这两道门禁放开（不改战斗算法、不落盘）。
  LZ.shut = () => false;
  LZ.over = () => false;
  globalThis.__PRIS = (() => { const s = JSON.parse(JSON.stringify(G.S)); s.mons = []; s.road = null; s.link = null;
    s.seen = {}; s.seenShiny = {}; return JSON.stringify(s); })();

  globalThis.__one = function (specs, zoneId, tier, maxSteps) {
    const S = JSON.parse(globalThis.__PRIS);
    const zone = LZ.ZONES.find(z => z.id === zoneId);
    const team = specs.map(sp => {
      const m = G.makeMon(sp.id, 100, { shiny: !!sp.s });
      if (sp.r) m.rank = sp.r;
      if (sp.t && sp.pct) m.taste = { h: null, n: 0, sw: {}, up: { [sp.t]: sp.pct } };
      m.reg = zone.region;
      return m;
    });
    S.mons = team; S.team = team.map(m => m.uid); S.road = S.team.slice();
    const adv = S.adv;
    adv.league = null; adv.event = null; adv.tower = null; adv.pending = null;
    const back = adv.chapter;
    adv.zone = tier ? { id: zoneId, foe: LZ.eliteFoe(zone), level: 100, back, elite: tier }
                    : { id: zoneId, foe: LZ.foe(zone), level: zone.level || 100, back };
    const base = { name: zone.zone, bg: zone.bg, fallback: zone.fallback, scene: zone.scene,
                   sky: zone.sky, habitat: zone.habitat, ch: back };
    const WX = ${JSON.stringify(WX)};
    if (WX && WX !== 'auto') base.weather = WX === 'none' ? undefined : WX;
    else if ('weather' in zone) base.weather = zone.weather;
    adv.nodes = [{ ...base, type: 'static', id: adv.zone.foe ?? zone.id,
                   level: tier ? 100 : (zone.level || 100), zone: zone.id,
                   ...(tier ? { elite: tier } : {}), text: '' }];
    adv.node = 0; adv.battle = null;
    return G.sandbox(S, () => {
      let done = null, turn = 0, bossMax = 0, hpLeft = 0;
      for (let i = 0; i < (maxSteps || 2500); i++) {
        if (globalThis.__simNow) globalThis.__simNow((__PCT__.CONFIG && __PCT__.CONFIG.ACTION_MS) || 1000);
        const ev = A.step();
        const b = S.adv.battle;
        if (b) {
          if (b.turn > turn) turn = b.turn;
          if (b.enemies && b.enemies[0]) {
            const e = b.enemies[0];
            if (!bossMax) bossMax = G.maxHp(e);
            hpLeft = e.hp;
          }
        }
        for (const e of ev || []) if (['victory','defeat','eliteWin','fled','stall','zoneDone'].includes(e.type)) done = e.type;
        if (done) break;
      }
      return { done, turn, bossMax: Math.round(bossMax), hpLeft: Math.max(0, Math.round(hpLeft)), steps: 0 };
    });
  };

  globalThis.__batch = function (specs, zoneId, tier, runs, maxSteps) {
    let wins = 0, rsum = 0, prog = 0;
    const outs = [];
    for (let i = 0; i < runs; i++) {
      const o = globalThis.__one(specs, zoneId, tier, maxSteps);
      const win = o.done === 'victory' || o.done === 'eliteWin';
      if (win) wins++;
      rsum += o.turn;
      prog += win ? 1 : (o.bossMax > 0 ? 1 - Math.max(0, Math.min(1, o.hpLeft / o.bossMax)) : 0);
      outs.push(o);
    }
    return { winRate: +(wins / runs * 100).toFixed(1), avgTurns: +(rsum / runs).toFixed(1),
             progress: +(prog / runs * 100).toFixed(1), timeouts: outs.filter(o => !o.done).length };
  };
  'ok';
`;

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9400 });
  await clock.attach(s);            // 假时钟（非 localhost 场景兜底；localhost 本就豁免令牌桶）
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  const ready = await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000);
  if (!ready) { console.error('游戏没起来'); process.exit(1); }
  await s.eval(HARNESS);

  const t0 = Date.now();
  const detail = [];
  let sumW = 0, sumR = 0, bias = 0, over = 0, under = 0;
  const byTier = {};
  for (let i = 0; i < work.length; i++) {
    const r = work[i];
    const res = await s.eval(`return globalThis.__batch(${JSON.stringify(r.specs)}, ${r.id}, ${r.tier}, ${RUNS}, 2500);`);
    if (!res || res.__err || typeof res.winRate !== 'number') {
      console.error('\n[FAIL] #' + i + ' zone=' + r.id + ' T' + r.tier + ' label=' + r.label + ' → ' + JSON.stringify(res).slice(0, 300));
      detail.push({ i, id: r.id, name: r.name, tier: r.tier, label: r.label, gWin: r.gWin, win: null, d: null, gR: r.gR, turns: null, dR: null, prog: null, timeouts: null, fail: true });
      continue;
    }
    const d = +(res.winRate - r.gWin).toFixed(1);
    const dR = +(res.avgTurns - r.gR).toFixed(1);
    sumW += Math.abs(d); sumR += Math.abs(dR); bias += d;
    if (d > 10) over++; else if (d < -10) under++;
    (byTier[r.tier] = byTier[r.tier] || []).push(d);
    detail.push({ i, id: r.id, name: r.name, tier: r.tier, label: r.label,
      gWin: r.gWin, win: res.winRate, d, gR: r.gR, turns: res.avgTurns, dR, prog: res.progress, timeouts: res.timeouts });
    if ((i + 1) % 25 === 0 || i === work.length - 1) {
      const el = (Date.now() - t0) / 1000;
      process.stdout.write(`\r${i + 1}/${work.length}  ${el.toFixed(0)}s  `);
    }
  }
  console.log('\n');
  const n = work.length;
  console.log('【游戏本体裁判】整体：胜率 MAE ' + (sumW / n).toFixed(1) + '｜回合 MAE ' + (sumR / n).toFixed(1) +
    '｜偏差 ' + (bias / n).toFixed(1) + '｜高估>10 ' + over + '｜低估>10 ' + under);
  for (const t of Object.keys(byTier).sort((a, b) => a - b)) {
    const v = byTier[t];
    console.log('  ' + (t === '0' ? '普通  ' : '精英T' + t) +
      ' MAE ' + (v.reduce((a, b) => a + Math.abs(b), 0) / v.length).toFixed(1) +
      '  偏差 ' + (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) + '  （' + v.length + ' 条）');
  }

  // 与自研引擎逐条对照
  let mine = null;
  try { mine = JSON.parse(fs.readFileSync(path.join(ROOT, 'out-regress.json'), 'utf8')); } catch (e) {}
  if (mine && mine.detail && mine.detail.length === rows.length) {
    let mW = 0, mBias = 0, gW = 0;
    for (let i = 0; i < work.length; i++) {
      mW += Math.abs(mine.detail[i].d); mBias += mine.detail[i].d; gW += Math.abs(detail[i].d);
    }
    console.log('\n【对照】同一批 ' + n + ' 条：');
    console.log('  自研引擎   MAE ' + (mW / n).toFixed(1) + '｜偏差 ' + (mBias / n).toFixed(1));
    console.log('  游戏本体   MAE ' + (gW / n).toFixed(1) + '｜偏差 ' + (bias / n).toFixed(1));
  }

  const byBoss = {};
  for (const d of detail) (byBoss[d.id] = byBoss[d.id] || []).push(d);
  const bossBias = Object.entries(byBoss).map(([id, list]) => ({
    id: +id, name: list[0].name, d: +(list.reduce((a, b) => a + b.d, 0) / list.length).toFixed(1), n: list.length,
  })).sort((a, b) => a.d - b.d);
  console.log('\n偏差最大的 10 只（负 = 游戏胜率比攻略低）：');
  for (const b of [...bossBias.slice(0, 5), ...bossBias.slice(-5)]) {
    console.log('  ' + b.name.padEnd(10, '　') + ' Δ' + String(b.d).padStart(6) + '  （' + b.n + ' 条）');
  }
  console.log('\n耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');

  fs.writeFileSync(path.join(ROOT, 'out-regress-game.json'), JSON.stringify({
    meta: { runs: RUNS, per: PER, n, maeWin: +(sumW / n).toFixed(1), maeRounds: +(sumR / n).toFixed(1), bias: +(bias / n).toFixed(1), over, under },
    byTier: Object.fromEntries(Object.entries(byTier).map(([k, v]) => [k, { mae: +(v.reduce((a, b) => a + Math.abs(b), 0) / v.length).toFixed(1), bias: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1), n: v.length }])),
    bossBias, detail,
  }, null, 1));
  console.log('written out-regress-game.json');

  await s.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
