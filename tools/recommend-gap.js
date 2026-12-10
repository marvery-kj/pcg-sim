// 端到端「推荐后悔」的第一个代理测量（不跑游戏本体）：
//   我的队（页面同款流水线）  vs  攻略站 TOP1 同练度  —— 同一把引擎尺、600 场
// 为什么是代理：游戏实测只有攻略队的值（out-regress-game.json），我的队没上过裁判；
//   但 546 条已证引擎↔游戏 MAE 3.2，所以「引擎分差」可以当 3.2 点以内可信的近似。
// 用法：node tools/recommend-gap.js [cases 如 145:3,384:5]
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');
const S = require('../src/searchLegend');
const E = require('../src/engine');
const ROOT = path.join(__dirname, '..');
const SAVE = JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));

// 同 id 取最强个体（与 candidates 同口径）
const BEST = new Map();
for (const m of SAVE.mons || []) {
  if (!E.DEX[m.id]) continue;
  const v = S.bst(m.id) * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
  const c = BEST.get(m.id);
  if (!c || v > c.v) BEST.set(m.id, { m, v });
}

function build(pool, zid, tier) {
  const g = S.grow(pool, zid, tier, { runs: 30, stages: [[12, 30], [4, 60]], maxSize: 6 });
  const o = S.swap(g.team, pool, zid, tier, { runs: 40, rounds: 1, stages: [[12, 30], [4, 60]] });
  let team = o.team.slice();
  const pw = m => S.bst(m.id) * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
  if (team.length < 6) {
    for (const c of pool.slice().sort((a, b) => pw(b) - pw(a))) {
      if (team.length >= 6) break;
      if (team.some(x => x.id === c.id)) continue;
      if (!S.legal([...team, c], tier)) continue;
      team.push(c);
    }
  }
  return S.upgradeTeam(team, pool, zid, tier, { runs: 30 }).team;
}

const N = +(process.argv[2] || 600);
const CASES = (process.argv[3] || '145:3,384:5,486:2,150:5').split(',').map(x => x.split(':').map(Number));
// 参照物取「攻略 TOP-N 里同练度评分最高的那支」——单看 TOP1 会把「攻略站排序本来就不同」算成我的错
const REF_N = +(process.argv[4] || 10);
const GN = +(process.argv[5] || 300);
const label = m => (ZH[m.id] || m.id) + (m.rank ? '/R' + m.rank : '');

console.log(`# 推荐后悔（我的队 ${N} 场 vs 攻略 TOP${REF_N} 最好那支 ${GN} 场，同一把引擎尺）\n`);
console.log('| 场景 | 我的队 | 攻略最好（同练度） | 差 | 我的队在攻略 TOP10 里排第几 |');
console.log('|---|---|---|---|---|');
const out = [];
for (const [zid, tier] of CASES) {
  const zone = L.zoneOf(zid);
  if (!zone) continue;
  const pool = S.candidates(SAVE, zone, tier, { limit: 45 });
  const team = build(pool, zid, tier);
  const a = L.evaluate(team, zid, tier, N);

  const b = ALL.bosses.find(x => x.foeId === zid);
  const list = tier ? (b.elites && b.elites[tier] && b.elites[tier].top10) : (b.normal && b.normal.top10);
  const refs = [];
  for (const t of (list || []).slice(0, REF_N)) {
    const gt = t.ids.map(id => BEST.get(id) && BEST.get(id).m).filter(Boolean);
    if (gt.length < 6) continue;
    const r = L.evaluate(gt, zid, tier, GN);
    refs.push({ gt, r, g: t.winRate });
  }
  if (!refs.length) { console.log(`| ${ZH[zid]} 精英${tier} | ${a.winRate}% | 无可比参照（缺个体） | — | — |`); continue; }
  const best = refs.slice().sort((x, y) => (y.r.winRate - x.r.winRate) || (x.r.avgRounds - y.r.avgRounds))[0];
  const d = a.winRate - best.r.winRate;
  const rank = 1 + refs.filter(x => x.r.winRate > a.winRate).length;
  const name = (ZH[zid] || zone.zone) + (tier ? ' 精英' + tier : ' 普通');
  console.log(`| ${name} | ${a.winRate}% / ${a.avgRounds}r<br>${team.map(label).join('+')} | ${best.r.winRate}% / ${best.r.avgRounds}r<br>${best.gt.map(label).join('+')} | ${d >= 0 ? '+' : ''}${d.toFixed(1)} | ${rank} / ${refs.length} |`);
  out.push({ zid, tier, mine: { ...a, team: team.map(m => m.id) }, guideBest: { ...best.r, ids: best.gt.map(m => m.id) }, d, rank, n: refs.length });
}
fs.writeFileSync(path.join(ROOT, 'out-recommend-gap.json'), JSON.stringify(out, null, 1));
console.log('\n→ out-recommend-gap.json');
