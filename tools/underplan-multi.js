// 地下通道 **多通道同日规划**（阶段 4 真跑：B2 锁定 + B3 跨队不重复 + B4 多样性 + B7 分组合并）
//
// 用法（零参 = 打印默认模板并按默认值执行）：
//   node tools/underplan-multi.js
//   node tools/underplan-multi.js pool=14 workers=4 keep=24 themes=galleries,flooded,dark,ancient
//   node tools/underplan-multi.js lock=galleries:64602        # 把焰白酋雷姆锁进 Galeries 第 1 位
//   node tools/underplan-multi.js lock=galleries:64602@1      # 指定锁在队内第 2 位（@0/1/2）
//
// 参数：
//   pool=N        每主题候选池（默认 14；少于 3×通道数时一定凑不出不重复方案）
//   workers=N     无头 Chrome 会话数（默认 4）
//   s1/s2/sf      三阶段场次（默认 3/12/40）
//   keep=N        每槽保留候选队数（默认 24；B&B 与贪心都用它）
//   maxPerMon=N   同一只怪在一槽候选里最多出现几次（默认 6，B4）
//   themes=a,b,c  通道主题（默认：galleries,flooded,dark,ancient，即游戏里能买的 4 个队伍槽）
//   startFloor=N  起始层（默认 1）
//   reuse=1       额外打印「允许复用同一只怪」的上界（对照用，不参与求解）
//   force=bnb|greedy  强制求解方式（默认先 B&B，不可行再贪心）
//
// 求解两条路（都是真打，结果落在 out-underplan-multi.json）：
//   B&B    — 每槽只搜一次（全池），在候选集合上做精确分支定界（∑over150 最优）
//   greedy — B&B 不可行时：按单槽强度排序，逐槽「剔除前面已用个体」重新搜索再取最好
//            （实测原因：候选前 20 支几乎全是「焰白 + 请假王 + 凤王」的变体，
//              在同一批候选上再怎么做多样性筛选，也凑不出 4 支互不重复的队）
'use strict';
const fs = require('fs');
const path = require('path');
const UJ = require('./underjudge.js');
const S = require('../src/searchUnder.js');
const ST = require('../src/underStats.js');
const P = require('../src/underPlan.js');
const E = require('../src/engine');
const U = require('../src/modes/underground');

const ROOT = path.join(__dirname, '..');
const SAVE = JSON.parse(fs.readFileSync(process.env.PCG_SAVE || path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const ZH = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')); } catch (e) { return {}; } })();

const DEF = {
  pool: 14, workers: 4, s1: 3, s2: 12, sf: 40, keep: 24, maxPerMon: 6,
  themes: 'galleries,flooded,dark,ancient,crystal,volcanic', startFloor: 1, reuse: 0, force: '', plays: 0,
};
const opt = { ...DEF };
const locks = [];
for (const a of process.argv.slice(2)) {
  const i = a.indexOf('=');
  if (i < 0) continue;
  const k = a.slice(0, i), v = a.slice(i + 1);
  if (k === 'lock') locks.push(v);
  else if (k in opt) opt[k] = (typeof DEF[k] === 'number') ? +v : v;
}

const D = E.DEX;
const name = m => {
  const zh = (ZH.pokemon && ZH.pokemon[m.id]) || (D[m.id] && D[m.id].name) || m.id;
  return `${zh}${m.rank ? '·R' + m.rank : ''}${m.shiny ? '·闪' : ''}`;
};
const pad = (s, n) => { s = String(s); let w = 0; for (const ch of s) w += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1; return s + ' '.repeat(Math.max(0, n - w)); };

// 从存档里按 id 找最强的那只（锁栏位时用）
function monById(id) {
  const c = (SAVE.mons || []).filter(m => m.id === +id);
  if (!c.length) return null;
  const score = m => (m.level || 0) * 100 + (m.rank || 0) * 10 + (m.shiny ? 1 : 0);
  return c.sort((a, b) => score(b) - score(a))[0];
}

const byUid = new Map((SAVE.mons || []).map(m => [String(m.uid), m]));
const CACHE = path.join(ROOT, 'out-multi-cache');
const SAVE_META = {
  path: process.env.PCG_SAVE || '_cache/save.json',
  updatedAt: SAVE.updatedAt || null,
  mons: (SAVE.mons || []).length,
};
fs.mkdirSync(CACHE, { recursive: true });

// 一个搜索组一次真打（带磁盘缓存：调 B&B / 贪心的参数不用重跑）
async function getCandidates(g, exclude = [], th) {
  const lkSig = (g.locked || []).map(m => m ? P.keyOf(m) : '_').join('|');
  const xSig = exclude.length ? exclude.slice().sort().join(',') : '_';
  const ck = [
    g.themeKey, 'f' + g.startFloor, lkSig, 'p' + opt.pool,
    `${opt.s1}-${opt.s2}-${opt.sf}`, 'k' + opt.keep, 'm' + opt.maxPerMon,
    'd' + (3 * g.slots.length), 'x' + xSig,
  ].join('@');
  const cf = path.join(CACHE, ck.replace(/[^\w.@-]+/g, '_').slice(0, 180) + '.json');
  if (fs.existsSync(cf)) {
    try {
      const j = JSON.parse(fs.readFileSync(cf, 'utf8'));
      return {
        ...j, fromCache: true,
        top: j.top.map(t => ({ ...t, team: t.team.map(x => byUid.get(String(x.uid)) || x) })),
      };
    } catch (e) { /* 坏缓存就当没有 */ }
  }
  const s2Pool = Math.max(30, opt.keep + 16);
  const s3Pool = Math.max(10, opt.keep + 8);
  const r = await S.search(g.themeKey, {
    save: SAVE, theme: th, maxPool: opt.pool, startFloor: g.startFloor, locked: g.locked,
    exclude, stage1Runs: opt.s1, stage2Runs: opt.s2, finalRuns: opt.sf,
    stage2Pool: s2Pool, stage3Pool: s3Pool,
    keep: opt.keep, maxPerMon: opt.maxPerMon, diverse: true,
    minDistinct: 3 * g.slots.length,
    evalFn: (items, tk, sf) => UJ.runBatch(items, tk, sf, { workers: opt.workers }),
  });
  fs.writeFileSync(cf, JSON.stringify({
    ...r,
    top: r.top.map(t => ({ ...t, team: t.team.map(m => ({ uid: m.uid, id: m.id, level: m.level, rank: m.rank || 0, shiny: !!m.shiny })) })),
  }, null, 1));
  return { ...r, fromCache: false };
}

const report = (r, label, extra = '') => {
  const distinct = new Set(r.top.flatMap(t => t.team.filter(Boolean).map(P.keyOf))).size;
  console.log(`${pad(label, 16)} ${r.combos} 队 / ${r.totalSims} 场 / ${(r.ms / 1000).toFixed(0)}s${r.fromCache ? '（缓存）' : ''} · 最好 ${r.best ? r.best.stats.median + ' 层 (>150 ' + r.best.stats.over150 + ')' : '无'} · 候选 ${r.top.length} 支 / 覆盖 ${distinct} 个体${extra}`);
  return distinct;
};

(async () => {
  const themeList = opt.themes.split(',').map(s => s.trim()).filter(Boolean);
  // plays=N：按主题列表循环铺 N 个通道（= 一天要打 N 场）。
  // ⚠️ 游戏里主题是**完成即重抽**（K().next[bay] = 随机抽），这个顺序不是「游戏会照此出现」，
  //    只是给「每主题强度库」取样：N=10 → 6 主题各 1 次 + 前 4 个再来 1 次。
  const seq = opt.plays > 0
    ? Array.from({ length: opt.plays }, (_, i) => themeList[i % themeList.length])
    : themeList;
  const slots = [];
  for (const tk of seq) {
    const th = U.UG.THEMES.find(t => t.key === tk);
    if (!th) { console.log(`未知主题 ${tk}，可选：${U.UG.THEMES.map(t => t.key).join(' / ')}`); process.exit(1); }
    slots.push({ themeKey: th.key, themeName: th.name, startFloor: opt.startFloor, locked: [null, null, null], label: th.name });
  }
  for (const spec of locks) {
    const [tk, rest] = spec.split(':');
    const [idRaw, posRaw] = (rest || '').split('@');
    const slot = slots.find(s => s.themeKey === tk);
    if (!slot) { console.log(`lock 指向未知主题 ${tk}`); process.exit(1); }
    const m = monById(idRaw);
    if (!m) { console.log(`存档里没有 id=${idRaw} 的精灵`); process.exit(1); }
    slot.locked[+(posRaw || 0)] = m;
  }

  const chk = P.collectLocked(slots);
  if (chk.error) { console.log('✗ ' + chk.error); process.exit(1); }

  const groups = P.groupSlots(slots);
  const s2Pool = Math.max(30, opt.keep + 16), s3Pool = Math.max(10, opt.keep + 8);
  const combos = (opt.pool * (opt.pool - 1) * (opt.pool - 2)) / 6;
  const perTheme = combos * opt.s1 + Math.min(s2Pool, combos) * (opt.s2 - opt.s1) + Math.min(s3Pool, s2Pool) * (opt.sf - opt.s2);
  const need = slots.length * 3;

  console.log(`# 多通道规划 · ${slots.length} 个通道 / ${groups.length} 个搜索组`);
  // 当日上限从配置现算（别写死：2026-12-08 更新把 PER_BOUGHT [1,1,2]→[1,1,0]、FLOORS 500→1000）
  const UGC = E.C.UNDERGROUND;
  const dayMax = (UGC.PER_DAY || 8) + (UGC.PER_BOUGHT || []).reduce((a, b) => a + b, 0);
  const slotMax = (UGC.SLOTS || 1) + (UGC.SLOT_BUY || []).length;
  console.log(`配置（现 bundle）：PER_DAY ${UGC.PER_DAY} + PER_BOUGHT [${(UGC.PER_BOUGHT || []).join(',')}] → 不买 ${UGC.PER_DAY} 场 / 买满 ${dayMax} 场；槽位 ${slotMax}；FLOORS ${UGC.FLOORS}`);
  if (opt.plays > dayMax) console.log(`⚠ plays=${opt.plays} 超过当日上限 ${dayMax}，超出部分游戏里发不出去`);
  console.log(`池 ${opt.pool} → ${combos} 队/主题；每主题 ≈ ${perTheme} 场 ≈ ${Math.round(perTheme * 0.38 / opt.workers)}s；B&B 一次跑完 ≈ ${(perTheme * groups.length * 0.38 / opt.workers / 60).toFixed(1)} 分钟（贪心最多再跑 ${groups.length - 1} 组）\n`);
  for (const s of slots) {
    const lk = s.locked.map(m => m ? name(m) : '—').join(' / ');
    console.log(`  ${pad(s.themeName, 16)} ${s.themeKey}  起始层 ${s.startFloor}  锁定 [${lk}]`);
  }
  console.log('');

  const prog = await UJ.progression();
  console.log(`地区进度：${prog.done.join('/')} → 敌人池上限 ${prog.dexCap}\n`);

  const t0 = Date.now();
  const thOf = tk => U.UG.THEMES.find(t => t.key === tk);

  // ---------- 第一轮：全池搜索（B&B 的输入） ----------
  const full = new Map();   // sig -> result
  const distinctOf = new Map();
  for (const g of groups) {
    const r = await getCandidates(g, [], thOf(g.themeKey));
    full.set(g.sig, r);
    distinctOf.set(g.sig, report(r, thOf(g.themeKey).name, ''));
  }

  const slotLists = slots.map((s, i) => {
    const g = groups.find(x => x.slots.includes(s));
    const r = full.get(g.sig);
    return { slotIdx: i, label: s.themeName, themeKey: s.themeKey, startFloor: s.startFloor, candidates: r.top };
  });
  const sol = P.solveDisjoint(slotLists);

  // 允许复用的上界（同一只怪可以出现在多个通道）
  const reusePlan = () => {
    let tot = 0;
    const rows = slotLists.map(sl => {
      const c = sl.candidates[0];
      tot += c.stats.over150;
      return { label: sl.label, themeKey: sl.themeKey, startFloor: sl.startFloor, team: c.team, stats: c.stats };
    });
    return { total: +tot.toFixed(1), rows };
  };
  const RU = reusePlan();
  console.log(`\n# 违规上界（仅供对照）：假设同一只怪能重复出发`);
  console.log(`  游戏实测不允许 —— bundle 里出发前逐个查 \`today().used[uid]\`，命中就报 "Déjà parti aujourd'hui"，`);
  console.log(`  且同一个体也不能同时占两个队伍槽（"Déjà dans l'équipe {n}"）。所以下面这个数字拿不到。`);
  console.log('| 通道 | 主题 | 队伍 | 中位 | >150 |');
  console.log('|---|---|---|---|---|');
  for (const a of RU.rows) console.log(`| ${a.label} | ${a.themeKey} | ${a.team.map(name).join(' / ')} | ${a.stats.median} | ${a.stats.over150} |`);
  console.log(`合计 ∑over150 **${RU.total}**（违规上界）`);

  // ---------- B&B（跨队不重复的最优解） ----------
  let mode = 'bnb', plan = null, nodes = 0, truncated = false;
  // 库里要放「还派得出去」的队，不是全池 top —— 全池 top 全是焰白那一套，早被前几槽吃掉了
  const avail = new Map();
  if (opt.force !== 'greedy') {
    console.log(`\n# B&B 求解（目标 ∑ over150，跨队个体不重复，需 ${need} 个不同个体）`);
    if (sol.feasible) {
      plan = sol.assignments; nodes = sol.nodes; truncated = sol.truncated;
      console.log(`✓ 节点 ${nodes}${truncated ? '（截断）' : ''} · 合计 ∑over150 **${sol.totalOver150}** · ∑中位 ${sol.totalMedian}`);
    } else {
      console.log(`✗ 不可行：${sol.reason}（节点 ${sol.nodes}）`);
      console.log(`  原因：候选前 ${opt.keep} 支几乎都是「焰白酋雷姆 + 请假王 + 凤王」的变体，`);
      console.log(`  在同一批候选上换着挑也凑不出 ${slots.length} 支互不重复的队。`);
    }
  }

  // ---------- greedy：逐槽剔重再搜 ----------
  if (!plan && opt.force !== 'bnb') {
    mode = 'greedy';
    const order = [...slotLists].sort((a, b) => b.candidates[0].stats.over150 - a.candidates[0].stats.over150);
    console.log(`\n# 贪心求解（按单槽强度依次搜：${order.map(s => s.themeKey + ' ' + s.candidates[0].stats.over150).join(' → ')}）`);
    const used = new Set(); const usedBy = new Map();
    plan = [];
    for (const sl of order) {
      const g = groups.find(x => x.slots.some(s => s.themeKey === sl.themeKey && s.startFloor === sl.startFloor));
      const excl = [...used];
      let r;
      try { r = excl.length ? await getCandidates(g, excl, thOf(g.themeKey)) : full.get(g.sig); }
      catch (e) { console.log(`  ✗ ${sl.themeKey} 第 ${sl.slotIdx + 1} 槽：${e.message} —— 后面没人可派了，计划到此为止`); break; }
      if (excl.length) report(r, thOf(g.themeKey).name + '（剔重）', `· 剔除 ${excl.length} 只`);
      avail.set(sl.themeKey, r.top);
      const c = r.top.find(t => t.team.every(m => !used.has(P.keyOf(m)))) || r.top[0];
      plan.push({ slotIdx: sl.slotIdx, label: sl.label, themeKey: sl.themeKey, startFloor: sl.startFloor, team: c.team, stats: c.stats, over150: c.stats.over150 });
      for (const m of c.team) { used.add(P.keyOf(m)); usedBy.set(P.keyOf(m), sl.themeKey); }
    }
    // 按输入顺序回排，输出更好读
    plan.sort((a, b) => a.slotIdx - b.slotIdx);
    const tot = +plan.reduce((a, x) => a + x.over150, 0).toFixed(1);
    const dup = [...used].length !== need;
    console.log(`\n✓ 合计 ∑over150 **${tot}** · 覆盖 ${used.size} 个个体${dup ? ' ⚠ 有重复' : ''}`);
  }

  if (plan) {
    console.log('\n| 通道 | 主题 | 队伍 | 中位 | >150 |');
    console.log('|---|---|---|---|---|');
    for (const a of plan) console.log(`| ${a.label} | ${a.themeKey} | ${a.team.map(name).join(' / ')} | ${a.stats.median} | ${a.over150} |`);
  }

  const totalOver = plan ? +plan.reduce((a, x) => a + x.over150, 0).toFixed(1) : null;
  if (plan) console.log(`\n与违规上界（${RU.total}）差 ${(RU.total - totalOver).toFixed(1)} 点 over150 —— 这个差不是可优化空间，是「每只怪每天只能出发一次」的硬代价。`);

  fs.writeFileSync(path.join(ROOT, 'out-underplan-multi.json'), JSON.stringify({
    feasible: !!plan, mode, nodes, truncated,
    totalOver150: totalOver, reuseTotalOver150: RU.total,
    saveMeta: SAVE_META, at: new Date().toISOString(),
    opts: opt,
    slots: slots.map(s => ({ themeKey: s.themeKey, startFloor: s.startFloor, locked: s.locked.map(m => m && { id: m.id, uid: m.uid, rank: m.rank || 0 }) })),
    plan: plan ? plan.map(a => ({
      label: a.label, themeKey: a.themeKey, startFloor: a.startFloor,
      team: a.team.map(m => ({ uid: m.uid, id: m.id, level: m.level, rank: m.rank || 0, shiny: !!m.shiny })),
      stats: a.stats,
    })) : [],
    reuse: RU.rows.map(a => ({ themeKey: a.themeKey, team: a.team.map(m => ({ uid: m.uid, id: m.id })), stats: a.stats })),
    candidates: [...new Set(slotLists.map(s => s.themeKey))].map(tk => {
      const list = avail.get(tk) || slotLists.find(s => s.themeKey === tk).candidates;
      return { themeKey: tk, count: list.length, from: avail.get(tk) ? '剔重后' : '全池',
               top: list.slice(0, 8).map(c => ({ team: c.team.map(m => m.id), stats: c.stats })) };
    }),
  }, null, 1));
  console.log(`\n用时 ${((Date.now() - t0) / 1000).toFixed(0)}s → out-underplan-multi.json`);
  await UJ.close();
  process.exit(0);
})().catch(async e => { console.error(e); try { await UJ.close(); } catch (_) { } process.exit(1); });
