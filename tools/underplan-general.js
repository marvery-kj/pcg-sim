// 通用队：一支**不挑主题**的队，塞进任何主题槽都能打
//
// 为什么要它：地下通道的主题是**完成即重抽**（K().next[bay] 随机抽），同一时段 4 个槽可能全是同一主题。
// 买满后一天 10 场（PER_DAY 8 + PER_BOUGHT[1,1,0]）需要 30 个不同个体；
// 到第 6 场之后候选已经掉到 R0，这时一支「不挑主题」的队能顶任何主题的缺口。
//
// 评分口径（保守）：**6 个主题里最差的那个中位层数**排序，再比平均值。
//   因为它是"兜底"用的，短板决定它值不值得占位。
//
// 用法：
//   node tools/underplan-general.js                          # 从 out-underplan-multi.json 读已用个体
//   node tools/underplan-general.js used=64602,289,250 pool=12 runs=4 workers=4
//   node tools/underplan-general.js fresh=1                  # 不管已用，从全池挑（看纯最强通用队长什么样）
'use strict';
const fs = require('fs');
const path = require('path');
const UJ = require('./underjudge.js');
const S = require('../src/searchUnder.js');
const ST = require('../src/underStats.js');
const E = require('../src/engine');
const U = require('../src/modes/underground');
const { speciesOf } = require('../src/searchLegend');

const ROOT = path.join(__dirname, '..');
const SAVE = JSON.parse(fs.readFileSync(process.env.PCG_SAVE || path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const DEX = E.DEX;

// pool/runs 默认值是按机器时间定的：pool 10 → 120 队 × 6 主题 × 8 场 = 5760 场 ≈ 9 分钟。
// runs 别低于 6 —— 4 场的「中位」等于两个数取中，噪声会盖过队与队的真实差（实测同队两次差 3~5 层）。
const DEF = { used: '', pool: 10, runs: 8, workers: 4, fresh: 0, minLv: 100 };
const opt = { ...DEF };
for (const a of process.argv.slice(2)) {
  const i = a.indexOf('=');
  if (i < 0) continue;
  const k = a.slice(0, i), v = a.slice(i + 1);
  opt[k] = /^\d+$/.test(v) ? +v : v;
}

// 已用个体：优先命令行，否则读多槽结果
let used = new Set(String(opt.used || '').split(',').map(x => +x).filter(Boolean));
if (!used.size && !opt.fresh) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'out-underplan-multi.json'), 'utf8'));
    for (const s of (j.plan || [])) for (const m of (s.team || [])) used.add(m.id);
    console.log(`已用个体（来自 out-underplan-multi.json）：${used.size} 只`);
  } catch (e) { console.log('读不到 out-underplan-multi.json，按「无已用」处理'); }
}

const THEMES = U.UG.THEMES;
// 闪光加成走 shinyDex 的地区阶梯（本档关都 30.1% → +6%），不是常数 +4%
const SD = require('../src/shinyDex');
const panel = m => {
  const s = DEX[m.id]?.stats; if (!s) return 0;
  const b = s.hp + s.atk + s.def + s.spa + s.spd + s.spe;
  const sb = m.shiny ? SD.bonusFor(SAVE, m.id) : 0;
  return b * (1 + sb) * 1.15 ** (m.rank || 0) * (m.level / 100);
};
// 对某个主题的克制率（0~1）：最能打的一招 × 主题三属性的克制乘积
const edgeOf = (m, theme) => {
  let best = 0;
  for (const [lv, key] of E.learnable(m.id)) {
    if (lv > m.level) continue;
    const M = E.MOVES[key];
    if (!M || E.power(key) <= 0) continue;
    let e = 1;
    for (const t of theme.types) e *= E.eff(M.type, [t]);
    const stab = DEX[m.id].types.includes(M.type) ? 1.5 : 1;
    best = Math.max(best, e * stab);
  }
  return Math.min(1, best / 3);
};

// 候选池：剔已用 → 每物种留最强 → 按「面板 × 六主题平均克制」取前 N
const bySp = new Map();
for (const m of SAVE.mons || []) {
  if (!DEX[m.id] || m.level < (opt.minLv || 0)) continue;
  if (used.has(m.id)) continue;
  const k = speciesOf(m.id) ?? ('sp:' + m.id);
  const cur = bySp.get(k);
  if (!cur || panel(m) > panel(cur)) bySp.set(k, m);
}
const scored = [...bySp.values()].map(m => {
  const avgEdge = THEMES.reduce((a, t) => a + edgeOf(m, t), 0) / THEMES.length;
  return { m, v: panel(m) * (1 + 0.3 * avgEdge) };
}).sort((a, b) => b.v - a.v);

const pool = scored.slice(0, opt.pool).map(x => x.m);
if (pool.length < 3) { console.error('候选不足 3 只'); process.exit(1); }
console.log(`候选池 ${pool.length} 只：` + pool.map(m => `${DEX[m.id].name}${m.rank ? 'R' + m.rank : ''}${m.shiny ? '闪' : ''}`).join(' / '));

const { triples } = S.triples(pool);
console.log(`组合 ${triples.length} 支 × ${THEMES.length} 主题 × ${opt.runs} 场 = ${triples.length * THEMES.length * opt.runs} 场`);

(async () => {
  const t0 = Date.now();
  // 每支队在每个主题下的 floors
  const recs = triples.map(t => ({
    idx: t,
    specs: t.map((i, n) => S.specOf(pool[i], n)),
    per: THEMES.map(() => []),
  }));

  for (let ti = 0; ti < THEMES.length; ti++) {
    const theme = THEMES[ti];
    const res = await UJ.runBatch(recs.map(r => ({ specs: r.specs, runs: opt.runs })), theme.key, 1, { workers: opt.workers });
    for (let i = 0; i < recs.length; i++) recs[i].per[ti].push(...((res[i] && res[i].floors) || []));
    process.stderr.write(` ${theme.key}(${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  process.stderr.write('\n');

  const rows = recs.map(r => {
    const stats = r.per.map(f => ST.computeStats(f));
    const meds = stats.map(s => s.median);
    const worst = Math.min(...meds);
    const avg = meds.reduce((a, b) => a + b, 0) / meds.length;
    return { team: r.idx.map(i => pool[i]), stats, meds, worst, avg };
  });
  rows.sort((a, b) => (b.worst - a.worst) || (b.avg - a.avg));

  console.log('\n=== 通用队候选（按「最差主题的中位层数」排）===');
  for (const r of rows.slice(0, 6)) {
    console.log(
      `最差 ${String(r.worst).padStart(6)} · 平均 ${r.avg.toFixed(1).padStart(6)}  ` +
      r.team.map(m => `${DEX[m.id].name}${m.rank ? 'R' + m.rank : ''}${m.shiny ? '闪' : ''}`).join(' / ')
    );
  }
  const best = rows[0];
  console.log('\n各主题中位：' + THEMES.map((t, i) => `${t.key} ${best.meds[i]}`).join(' · '));

  const out = {
    at: new Date().toISOString(),
    used: [...used],
    pool: pool.map(m => ({ id: m.id, name: DEX[m.id].name, rank: m.rank || 0, shiny: !!m.shiny })),
    best: {
      team: best.team.map(m => ({ uid: m.uid, id: m.id, name: DEX[m.id].name, rank: m.rank || 0, shiny: !!m.shiny })),
      worstMedian: best.worst, avgMedian: +best.avg.toFixed(1),
      byTheme: Object.fromEntries(THEMES.map((t, i) => [t.key, best.meds[i]])),
    },
    top: rows.slice(0, 6).map(r => ({
      team: r.team.map(m => ({ uid: m.uid, id: m.id })), worst: r.worst, avg: +r.avg.toFixed(1),
    })),
    ms: Date.now() - t0,
  };
  fs.writeFileSync(path.join(ROOT, 'out-underplan-general.json'), JSON.stringify(out, null, 1));
  console.log(`\n用时 ${((Date.now() - t0) / 1000).toFixed(0)}s → out-underplan-general.json`);
  await UJ.close();
  process.exit(0);
})().catch(async e => { console.error(e); await UJ.close(); process.exit(1); });
