// t000024 达标率主指标 R@3（两种模式）
//   R@3 = 我的推荐 ≥ 参照最好那支 − 3 个胜率点（3 点 = 引擎自身 MAE）
//   分母只算「有胜解」场景（参照最好那支 > 0），否则 0% vs 0% 会自动达标、把数字刷虚。
//
// 模式：
//   node tools/reachability.js explicit 145:0,145:3 [REF_N] [GN] [N]
//   node tools/reachability.js auto [TARGET=60] [SCAN_N=80] [REF_N=10] [GN=300] [N=600]
//       ① 扫「普通 + 精英Ⅰ/Ⅱ」全部区×档，用低成本参照（SCAN_N 场）找**有胜解**的场景
//       ② 按参照强度分三层各取一批，跑到 TARGET，再跑完整流程（我的队 N 场、参照 GN 场）
//
// 我的队 = 页面同款三条来路：plain 搜索 / 传说分支（前 2 只传说各自当种子）/ 攻略队，取最优。
// ⚠️ 任何一条都不能少，否则测的是另一个系统（p000046）。
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');
const S = require('../src/searchLegend');
const ROOT = path.join(__dirname, '..');
const SAVE = JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));

const ST = [[12, 30], [4, 60]];
const EPS = 3;
const vOf = r => (r.winRate >= 100 ? 1e6 - r.avgRounds * 100 : r.winRate * 1e4 + r.progress);
const rankOf = m => S.bst(m.id) * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);

function guideList(zid, tier) {
  const b = ALL.bosses.find(x => x.foeId === zid);
  if (!b) return [];
  if (!tier) return (b.normal && b.normal.top10) || [];
  return (b.elites && b.elites[tier] && b.elites[tier].top10) || [];
}

// 参照：攻略 TOP-REF_N 里同练度评分最高的那支
function bestRef(zid, tier, refN, gn, minSize = 5) {
  let ref = null;
  for (const t of guideList(zid, tier).slice(0, refN)) {
    const tm = S.fromGuideIds(SAVE, t.ids || [], tier, { minSize });
    if (!tm) continue;
    const r = L.evaluate(tm, zid, tier, gn);
    const v = vOf(r);
    if (!ref || v > ref.v) ref = { ...r, v, team: tm };
  }
  return ref;
}

// 我的队：三条来路，取最优
function mineBest(pool, zid, tier, n) {
  const cands = [];
  const build = seed => {
    const g = S.grow(pool, zid, tier, { runs: 30, stages: ST, maxSize: 6, seed });
    const o = S.swap(g.team, pool, zid, tier, { runs: 40, rounds: 1, stages: ST });
    let t = o.team.slice();
    if (t.length < 6) {
      for (const c of pool.slice().sort((a, b) => rankOf(b) - rankOf(a))) {
        if (t.length >= 6) break;
        if (t.some(x => x.id === c.id)) continue;
        if (!S.legal([...t, c], tier)) continue;
        t.push(c);
      }
    }
    return S.upgradeTeam(t, pool, zid, tier, { runs: 30 }).team;
  };
  cands.push({ from: '搜索', team: build(null) });

  const legs = S.legendsOf(SAVE, L.zoneOf(zid), { cap: 8 });
  const base5 = pool.slice().sort((a, b) => rankOf(b) - rankOf(a)).slice(0, 5);
  if (legs.length) {
    const tops = legs.map(mon => {
      const r = L.evaluate([mon, ...base5], zid, tier, 30);
      return { mon, w: r.winRate + r.progress / 100 };
    }).sort((a, b) => b.w - a.w).slice(0, 2).map(x => x.mon);
    for (const mon of tops) cands.push({ from: '带传说', team: build([mon]) });
  }
  for (const t of guideList(zid, tier).slice(0, 10)) {
    const tm = S.fromGuideIds(SAVE, t.ids || [], tier, { minSize: 3 });
    if (tm) cands.push({ from: '攻略队', team: tm });
  }

  let best = null;
  for (const x of cands) {
    const r = L.evaluate(x.team, zid, tier, n);
    const v = vOf(r);
    if (!best || v > best.v) best = { ...x, r, v };
  }
  return best;
}

function runCase(zid, tier, refN, gn, n) {
  const pool = S.candidates(SAVE, L.zoneOf(zid), tier, { limit: 45 });
  const mine = mineBest(pool, zid, tier, n);
  const ref = bestRef(zid, tier, refN, gn);
  if (!ref) return { zid, tier, skip: '无参照' };
  const d = mine.r.winRate - ref.winRate;
  return {
    zid, tier, from: mine.from,
    mine: { win: mine.r.winRate, rounds: mine.r.avgRounds, team: mine.team.map(m => m.id), n: mine.team.length },
    ref: { win: ref.winRate, rounds: ref.avgRounds, team: ref.team.map(m => m.id) },
    d, ok: d >= -EPS, solve: ref.winRate > 0,
  };
}

const row = x => {
  const nm = `${ZH[x.zid] || (L.zoneOf(x.zid) || {}).zone || x.zid} ${x.tier ? '精英' + x.tier : '普通'}`;
  if (x.skip) return `| ${nm} | ${x.skip} | — | — | — | — |`;
  return `| ${nm} | ${x.from} | ${x.mine.win}% / ${x.mine.rounds}r | ${x.ref.win}% / ${x.ref.rounds}r | ${x.d >= 0 ? '+' : ''}${x.d.toFixed(1)} | ${x.ok ? '✅' : '❌'} |`;
};

const HEAD = '| 场景 | 我的推荐（来自） | 我的 | 参照最好 | 差 | 达标 |\n|---|---|---|---|---|---|';

function auto(TARGET, SCAN_N, REF_N, GN, N) {
  const cases = [];
  const t0 = Date.now();
  console.log(`# 扫描有胜解的场景（普通 + 精英Ⅰ/Ⅱ，低成本参照 ${SCAN_N} 场）…`);
  for (const z of L.ZONES) {
    for (const tier of [0, 1, 2]) {
      const ref = bestRef(z.id, tier, REF_N, SCAN_N);
      if (ref && ref.winRate > 0) cases.push({ zid: z.id, tier, scan: ref.winRate });
    }
    process.stderr.write('.');
  }
  process.stderr.write(`\n扫描完：${cases.length} 个有胜解场景，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
  if (!cases.length) return;

  // 分层：强（≥60%）/ 中（20~60%）/ 弱（>0~20%），各取 1/3，避免全是「白给」场景
  const buck = [
    cases.filter(c => c.scan >= 60),
    cases.filter(c => c.scan >= 20 && c.scan < 60),
    cases.filter(c => c.scan > 0 && c.scan < 20),
  ];
  const picked = [];
  const usedZone = new Set();
  const per = Math.ceil(TARGET / 3);
  for (const b of buck) {
    let k = per;
    for (const c of b) { if (k <= 0 || picked.length >= TARGET) break; if (usedZone.has(c.zid)) continue; usedZone.add(c.zid); picked.push(c); k--; }
  }
  if (picked.length < TARGET) {
    for (const c of cases) { if (picked.length >= TARGET) break; if (!picked.some(p => p.zid === c.zid && p.tier === c.tier)) picked.push(c); }
  }

  console.log(`\n# R@${EPS}（${picked.length} 个有胜解场景；我的队 ${N} 场、参照 ${GN} 场）\n`);
  console.log(HEAD);
  const rows = [];
  for (const c of picked) {
    const r = runCase(c.zid, c.tier, REF_N, GN, N);
    rows.push(r); console.log(row(r));
    fs.writeFileSync(path.join(ROOT, 'out-reachability-auto.json'), JSON.stringify({ target: TARGET, scanN: SCAN_N, refN: REF_N, gn: GN, n: N, rows }, null, 1));
  }
  const okN = rows.filter(r => r.ok).length;
  const byTier = {};
  for (const r of rows) { const k = r.tier; byTier[k] = byTier[k] || [0, 0]; byTier[k][1]++; if (r.ok) byTier[k][0]++; }
  console.log(`\n**达标率 ${okN} / ${rows.length} = ${(okN / Math.max(1, rows.length) * 100).toFixed(1)}%**（目标 95%）`);
  console.log('分档：' + Object.keys(byTier).sort((a, b) => a - b).map(k => `${k ? '精英' + k : '普通'} ${byTier[k][0]}/${byTier[k][1]}`).join(' · '));
  const fails = rows.filter(r => !r.ok);
  if (fails.length) console.log('未达标：' + fails.map(f => `${ZH[f.zid]}${f.tier ? 'T' + f.tier : ''} ${f.d.toFixed(1)}`).join(' · '));
  console.log('→ out-reachability-auto.json');
}

function explicit(casesArg, REF_N, GN, N) {
  const CASES = casesArg.split(',').map(x => x.split(':').map(Number));
  console.log(`# R@${EPS}（${CASES.length} 个指定场景；我的 ${N} 场、参照 ${GN} 场）\n`);
  console.log(HEAD);
  const rows = [];
  for (const [zid, tier] of CASES) {
    if (!L.zoneOf(zid)) continue;
    const r = runCase(zid, tier, REF_N, GN, N);
    rows.push(r); console.log(row(r));
  }
  // ⚠️ 分母纪律：只算「参照最好那支 > 0」的有胜解场景。
  //    参照实测 0% 的场景，我方 0% 也判 ✅ —— 那是把达标率刷虚（2026-12-09 B 第一批 12/12 里 9 条就是这么来的）。
  const solved = rows.filter(r => r.solve);
  const okN = solved.filter(r => r.ok).length;
  console.log(`\n**达标率 ${okN} / ${solved.length}**（有胜解；另有 ${rows.length - solved.length} 条参照实测 0%，不计入分母）`);
  fs.writeFileSync(path.join(ROOT, 'out-reachability.json'), JSON.stringify(rows, null, 1));
}

const args = process.argv.slice(2);
const mode = args[0] || 'explicit';
if (mode === 'auto') auto(+(args[1] || 60), +(args[2] || 80), +(args[3] || 10), +(args[4] || 300), +(args[5] || 600));
else explicit(args[1] || '145:0,145:3,486:2', +(args[2] || 10), +(args[3] || 300), +(args[4] || 600));
