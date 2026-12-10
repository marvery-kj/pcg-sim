// 批量回归 v2：基线改用攻略站全部 top10（guide-teams-all.json），含普通 + 精英Ⅰ–Ⅴ
// 上一版标尺是「最低首通」（最便宜那套，胜率可能只有 3%），会把正常模型误判成偏高。
// 用法：node tools/regress.js [每档取样条数] [每队模拟次数]
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');

const ALL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'zh.json'), 'utf8')).pokemon;
const FLAV = { 辣: 'atk', 涩: 'def', 干: 'spa', 苦: 'spd', 甜: 'spe' };
const statOf = lbl => { for (const ch of (lbl || '')) if (FLAV[ch]) return FLAV[ch]; return null; };

const PER = +process.argv[2] || 3;    // 每档取几条（按排名均匀取）
const RUNS = +process.argv[3] || 40;

function toMon(id, b) {
  const m = { id, level: 100, shiny: !!b.s, rank: b.r || 0, uid: 'g' + id };
  const st = statOf(b.lbl);
  if (st && b.pct) m.taste = { h: null, up: { [st]: b.pct } };
  return m;
}

// 均匀抽样：top1 必取，其余等距
function pick(list, n) {
  if (list.length <= n) return list.slice();
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round(i * (list.length - 1) / (n - 1))]);
  return out;
}

const rows = [];
for (const b of ALL.bosses) {
  const zone = L.zoneOf(b.foeId);
  if (!zone) continue;
  const sets = [];
  if (b.normal) sets.push([0, b.normal.top10]);
  for (const [d, e] of Object.entries(b.elites || {})) sets.push([+d, e.top10]);
  for (const [tier, list] of sets) {
    if (!list || !list.length) continue;
    for (const t of pick(list, PER)) {
      rows.push({
        id: b.foeId, name: ZH[b.foeId] || b.nameZh, tier,
        gWin: t.winRate, gR: t.avgRounds ?? t.avgTurns,
        team: t.ids.map((id, i) => toMon(id, t.monBuilds[i] || {})),
        label: t.tierLabel,
      });
    }
  }
}
console.log('样本', rows.length, '（' + ALL.bosses.length + ' boss × 普通/精英Ⅰ–Ⅴ，每档取 ' + PER + ' 条）\n');

const t0 = Date.now();
const detail = [];
let sumW = 0, sumR = 0, over = 0, under = 0, bias = 0;
const byTier = {};
for (const r of rows) {
  const res = L.evaluate(r.team, r.id, r.tier, RUNS);
  const d = +(res.winRate - r.gWin).toFixed(1);
  const dR = +(res.avgRounds - r.gR).toFixed(1);
  sumW += Math.abs(d); sumR += Math.abs(dR); bias += d;
  if (d > 10) over++; else if (d < -10) under++;
  (byTier[r.tier] = byTier[r.tier] || []).push(d);
  detail.push({
    id: r.id, name: r.name, tier: r.tier, label: r.label,
    gWin: r.gWin, myWin: res.winRate, d, gR: r.gR, myR: res.avgRounds, dR,
  });
}
const n = rows.length;
console.log('整体：胜率 MAE ' + (sumW / n).toFixed(1) + '｜回合 MAE ' + (sumR / n).toFixed(1) +
  '｜偏差 ' + (bias / n).toFixed(1) + '｜高估>10 ' + over + '｜低估>10 ' + under);
for (const t of Object.keys(byTier).sort((a, b) => a - b)) {
  const v = byTier[t];
  console.log('  ' + (t === '0' ? '普通  ' : '精英T' + t) +
    ' MAE ' + (v.reduce((a, b) => a + Math.abs(b), 0) / v.length).toFixed(1) +
    '  偏差 ' + (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) + '  （' + v.length + ' 条）');
}

// BOSS 级偏差：同一 BOSS 所有档位的平均偏差
const byBoss = {};
for (const d of detail) (byBoss[d.id] = byBoss[d.id] || []).push(d);
const bossBias = Object.entries(byBoss).map(([id, list]) => ({
  id: +id, name: list[0].name,
  d: +(list.reduce((a, b) => a + b.d, 0) / list.length).toFixed(1),
  n: list.length,
})).sort((a, b) => a.d - b.d);

console.log('\n偏差最大的 10 只（负 = 模型偏低）：');
for (const b of [...bossBias.slice(0, 5), ...bossBias.slice(-5)]) {
  console.log('  ' + b.name.padEnd(10, '　') + ' Δ' + String(b.d).padStart(6) + '  （' + b.n + ' 个档位样本）');
}
console.log('\n耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');

fs.writeFileSync(path.join(__dirname, '..', 'out-regress.json'),
  JSON.stringify({ stats: [{ runs: RUNS, per: PER, maeWin: +(sumW / n).toFixed(1), maeRounds: +(sumR / n).toFixed(1), bias: +(bias / n).toFixed(1), over, under, n }], bossBias, detail }, null, 1));
console.log('written out-regress.json');
