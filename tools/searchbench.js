// t000019 A/B：搜索预算「单段 30」 vs 「三段 30→12→60→4→120」
// 口径：两支最终队都用同一个大样本（FINAL_N）复评，比胜率/回合/进度；同时记墙钟时间。
// 用法：node tools/searchbench.js [FINAL_N] [cases...]
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');
const S = require('../src/searchLegend');
const ZH = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'zh.json'), 'utf8')).pokemon;
const SAVE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '_cache', 'save.json'), 'utf8'));

const FINAL_N = +process.argv[2] || 600;
const CASES = process.argv.length > 3
  ? process.argv.slice(3).map(x => x.split(':').map(Number))
  : [[145, 0], [145, 3], [384, 5], [150, 3], [491, 4], [486, 2]];

const LEGACY = { growRuns: 30, swapRuns: 40, upRuns: 30 };
const STAGED = { growRuns: 30, growStages: [[12, 30], [4, 60]], swapStages: true, swapRuns: 40, upRuns: 30 };
// C：只换 swap 的接受门槛（2SE），不补场 —— 用来把「补场」和「门槛」两件事分开算账
const MARGIN = { growRuns: 30, swapStages: true, swapRuns: 40, upRuns: 30 };

function build(pool, zoneId, tier, cfg) {
  const go = cfg.growStages ? { stages: cfg.growStages } : {};
  const so = cfg.swapStages ? { stages: cfg.swapStages } : {};
  const g = S.grow(pool, zoneId, tier, Object.assign({ runs: cfg.growRuns, maxSize: 6 }, go));
  const o = S.swap(g.team, pool, zoneId, tier, Object.assign({ runs: cfg.swapRuns, rounds: 1 }, so));
  let team = o.team.slice();
  const powOf = m => S.bst(m.id) * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
  if (team.length < 6) {
    for (const c of pool.slice().sort((a, b) => powOf(b) - powOf(a))) {
      if (team.length >= 6) break;
      if (team.some(x => x.id === c.id)) continue;
      if (!S.legal([...team, c], tier)) continue;
      team.push(c);
    }
  }
  const u = S.upgradeTeam(team, pool, zoneId, tier, Object.assign({ runs: cfg.upRuns }, cfg.swapStages ? so : {}));
  return u.team;
}

function fmt(res) {
  return `${res.winRate}% / ${res.avgRounds}r / 进度${res.progress}%`;
}

console.log(`# 搜索预算三臂对照（最终队统一复评 ${FINAL_N} 场）`);
console.log('A = 单段 30（现行）  B = 三段 30→12→60→4→120 + swap 2SE 门槛  C = 只改 swap 门槛（不补场）\n');
console.log('| 场景 | A 的队 | A 复评 | B 的队 | B 复评 | C 复评 | B−A | C−A | 用时 A/B/C |');
console.log('|---|---|---|---|---|---|---|---|---|');

const vOf = r => (r.winRate >= 100 ? 1e6 - r.avgRounds * 100 : r.winRate * 1e4 + r.progress);
const out = [];
for (const [zoneId, tier] of CASES) {
  const zone = L.zoneOf(zoneId);
  if (!zone) { console.log(`| ${zoneId} | 无此区 |`); continue; }
  const pool = S.candidates(SAVE, zone, tier, { limit: 45 });

  const arm = cfg => {
    const t0 = Date.now();
    const team = build(pool, zoneId, tier, cfg);
    const res = L.evaluate(team, zoneId, tier, FINAL_N);
    return { team, res, ms: Date.now() - t0, v: vOf(res) };
  };
  const A = arm(LEGACY), B = arm(STAGED), C = arm(MARGIN);

  const name = `${ZH[zoneId] || zone.zone} ${tier ? '精英' + tier : '普通'}`;
  const mark = d => (Math.abs(d) < 1 ? '0' : (d > 0 ? '+' + (d / 1e4).toFixed(2) + '点' : (d / 1e4).toFixed(2) + '点'));
  console.log(`| ${name} | ${A.team.map(m => ZH[m.id] || m.id).join('+')} | ${fmt(A.res)} | ${B.team.map(m => ZH[m.id] || m.id).join('+')} | ${fmt(B.res)} | ${fmt(C.res)} | ${mark(B.v - A.v)} | ${mark(C.v - A.v)} | ${(A.ms / 1000).toFixed(0)}/${(B.ms / 1000).toFixed(0)}/${(C.ms / 1000).toFixed(0)}s |`);
  out.push({
    zoneId, tier,
    A: { ...A.res, v: A.v, team: A.team.map(m => m.id), ms: A.ms },
    B: { ...B.res, v: B.v, team: B.team.map(m => m.id), ms: B.ms },
    C: { ...C.res, v: C.v, team: C.team.map(m => m.id), ms: C.ms },
    dvBA: B.v - A.v, dvCA: C.v - A.v,
  });
}


fs.writeFileSync(path.join(__dirname, '..', 'out-searchbench.json'), JSON.stringify(out, null, 1));
const med = a => a.slice().sort((x, y) => x - y)[a.length >> 1];
const cnt = (k, lim) => out.filter(o => Math.abs(o[k]) >= lim).length;
const sgn = (k, hi) => out.filter(o => hi ? o[k] > 1 : o[k] < -1).length;
console.log(`\n汇总（|Δ| ≥1 分才算分出胜负）：`);
console.log(`- B 三段：更好 ${sgn('dvBA', 1)} / 更差 ${sgn('dvBA', 0)} / 平 ${out.length - cnt('dvBA', 1)}；用时中位 ${med(out.map(o => o.B.ms / o.A.ms)).toFixed(2)}×`);
console.log(`- C 只改门槛：更好 ${sgn('dvCA', 1)} / 更差 ${sgn('dvCA', 0)} / 平 ${out.length - cnt('dvCA', 1)}；用时中位 ${med(out.map(o => o.C.ms / o.A.ms)).toFixed(2)}×`);
console.log('→ out-searchbench.json');
