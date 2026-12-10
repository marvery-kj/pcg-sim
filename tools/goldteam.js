// B：强参照（黄金队）—— 多起点 + beam + 补场，用来标定「≥攻略 TOP10」这个弱参照乐观了多少
//
// 为什么需要它：弱参照只证明「不比人类攻略差」；要谈「接近最优」，参照必须比攻略更强。
// 做法（全部用同一把引擎尺，靠"搜得更狠"而不是"调系数"）：
//   池 60（比页面 45 大，减少池漏对参照的影响）
//   第 1 步：按对 BOSS 的期望伤害取前 20 只，各评 30 场，保留 beam 宽 4
//   第 2..6 步：每条分支只从「off 前 20 ∪ pow 前 10」里加人，每步 30 场，保留 4 条
//   收尾：每条终点队 swap 2 轮 @60 场，终评 600 场，取最好
// 用法：node tools/goldteam.js 145:0,145:3 [N=600] [BEAM=4]
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');
const S = require('../src/searchLegend');
const E = require('../src/engine');
const R = require('../src/reach');

const ROOT = path.join(__dirname, '..');
const SAVE = R.loadSave();
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;

const CASES = (process.argv[2] || '145:0,145:3').split(',').map(x => x.split(':').map(Number));
const N = +(process.argv[3] || 600);
const BEAM = +(process.argv[4] || 4);
const SIZE = 6;
const label = m => (ZH[m.id] || m.id) + (m.rank ? '/R' + m.rank : '');

// 池内候选（off 前 20 ∪ pow 前 10），用于 beam 的加人集合
function shortlist(pool, zone, tier) {
  const foe = (() => { try { return L.makeBoss(L.zoneOf(zone.id), tier || 0, [], null); } catch (e) { return null; } })();
  const val = m => {
    if (!foe) return R.rankOf(m);
    const u = E.unit(m, { hpBoost: 1 });
    let best = 0;
    for (const [lv, k] of E.learnable(m.id)) {
      if (lv > m.level) continue;
      const M = E.MOVES[k];
      if (!M || E.power(k) <= 0) continue;
      if (E.eff(M.type, E.DEX[foe.id].types) === 0) continue;
      const v = E.moveScore(u, foe, k);
      if (v > best) best = v;
    }
    return best;
  };
  const byOff = pool.map(m => ({ m, v: val(m) })).sort((a, b) => b.v - a.v).slice(0, 20).map(x => x.m);
  const byPow = pool.slice().sort((a, b) => R.rankOf(b) - R.rankOf(a)).slice(0, 10);
  const out = [];
  const seen = new Set();
  for (const m of [...byOff, ...byPow]) { if (!seen.has(m.id)) { seen.add(m.id); out.push(m); } }
  // ⚠️ 精英档的池子按设计不含传说（candidates 末尾按 ELITE.LEGENDS 剔除），
  // 若 gold 也不带，它会在「我的队靠传说打到 100%」的场景里结构性更弱（实测 8 例里 2 例差 9~23 点）。
  // 所以把传说并进 gold 的候选集合，让它自己去选。
  for (const m of S.legendsOf(SAVE, zone, { cap: 2 })) { if (!seen.has(m.id)) { seen.add(m.id); out.push(m); } }
  return out;
}

function gold(zid, tier) {
  const zone = L.zoneOf(zid);
  const pool = S.candidates(SAVE, zone, tier, { limit: 60 });
  const short = shortlist(pool, zone, tier);

  // 第 1 步：单选，保留 BEAM 条
  let live = short.map(m => ({ team: [m], r: L.evaluate([m], zid, tier, 30) }));
  live.sort((a, b) => R.vOf(b.r) - R.vOf(a.r));
  live = live.slice(0, BEAM);

  // 第 2..SIZE 步
  for (let k = 2; k <= SIZE; k++) {
    const next = [];
    for (const br of live) {
      for (const c of short) {
        if (br.team.some(x => x.id === c.id)) continue;
        const t = [...br.team, c];
        if (!S.legal(t, tier)) continue;
        next.push({ team: t, r: L.evaluate(t, zid, tier, 30) });
      }
    }
    next.sort((a, b) => R.vOf(b.r) - R.vOf(a.r));
    // 去重（同 6 只不同顺序）
    const picked = [];
    const sig = new Set();
    for (const x of next) {
      const key = x.team.map(m => m.id).sort().join(',');
      if (sig.has(key)) continue;
      sig.add(key); picked.push(x);
      if (picked.length >= BEAM) break;
    }
    live = picked;
  }

  // 收尾：swap 2 轮 @60
  const polished = live.map(x => {
    const o = S.swap(x.team, short, zid, tier, { runs: 40, rounds: 1 });
    return { team: o.team, r: L.evaluate(o.team, zid, tier, N) };
  });
  // 再和「我的队」比：补满 6 只 + upgradeTeam
  polished.sort((a, b) => R.vOf(b.r) - R.vOf(a.r));
  const best = polished[0];
  return { team: best.team, r: best.r, pool: pool.length, short: short.length };
}

console.log(`# 强参照（黄金队）：beam ${BEAM}，池 60，终评 ${N} 场\n`);
console.log('| 场景 | 我的队 | 黄金队 | 差（黄金−我的） | 说明 |');
console.log('|---|---|---|---|---|');
const out = [];
for (const [zid, tier] of CASES) {
  if (!L.zoneOf(zid)) continue;
  const zone = L.zoneOf(zid);
  const pool = S.candidates(SAVE, zone, tier, { limit: 45 });
  const mine = R.mineBest(SAVE, pool, zid, tier, N);
  const g = gold(zid, tier);
  const d = g.r.winRate - mine.r.winRate;
  console.log(`| ${ZH[zid]} ${tier ? '精英' + tier : '普通'} | ${mine.r.winRate}% / ${mine.r.avgRounds}r<br>${mine.team.map(label).join('+')} | ${g.r.winRate}% / ${g.r.avgRounds}r<br>${g.team.map(label).join('+')} | ${d > 0 ? '+' : ''}${d.toFixed(1)} | 我的来自 ${mine.from} |`);
  out.push({
    zid, tier, from: mine.from,
    mine: { win: mine.r.winRate, rounds: mine.r.avgRounds, team: mine.team.map(m => m.id) },
    gold: { win: g.r.winRate, rounds: g.r.avgRounds, team: g.team.map(m => m.id) },
    d, ok: d <= 3,
  });
}
fs.writeFileSync(path.join(ROOT, 'out-gold.json'), JSON.stringify(out, null, 1));
const okN = out.filter(x => x.ok).length;
console.log(`\n**我的队距黄金队 ≤3 点的比例：${okN} / ${out.length} = ${(okN / Math.max(1, out.length) * 100).toFixed(0)}%**`);
console.log('→ out-gold.json');
