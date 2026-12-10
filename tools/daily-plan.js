// 每日派队表：把「多通道规划 + 通用队」合成一张**可执行**的表
//
// 为什么不是「槽 1 = Galeries、槽 2 = Inondés…」：游戏里主题是**完成即重抽**
// （bundle `K().next[bay] = D([...])`），你排的顺序不会照你的来。
// 所以这张表输出的是三样东西：
//   ① 得分位排行（哪些队值得占今天的名额，按 over150 降）
//   ② 每主题的可用库（标出哪些个体已被占用）
//   ③ 通用兜底队 + 开局三步规则
//
// 迭代方式（游戏更新后重跑即可，别手改表）：
//   node tools/config-drift.js                      # 先确认配置没漂
//   node tools/underplan-multi.js plays=10 ...      # 重算当日计划（有缓存，只重跑剔重步）
//   node tools/underplan-general.js                 # 重算通用队
//   node tools/daily-plan.js                        # 合成表
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const argOf = (k, d) => { const a = args.find(x => x.startsWith(k + '=')); return a ? a.slice(k.length + 1) : d; };
const MULTI = path.join(ROOT, argOf('multi', 'out-underplan-multi.json'));
const GENERAL = path.join(ROOT, argOf('general', 'out-underplan-general.json'));
const OUT_MD = path.join(ROOT, argOf('out', '每日派队表.md'));
const OUT_JSON = path.join(ROOT, argOf('json', 'out-daily-plan.json'));

const ZH = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')); } catch (e) { return {}; } })();
const E = require('../src/engine');
const U = require('../src/modes/underground');

const ZN = require('../src/zhnames');   // 简中名：图鉴 → 形态 → 官方词条三层兜底
const nm = m => ZN.mon(m.id);
const tag = m => ZN.tag(m);
const pad = (s, n) => { s = String(s); let w = 0; for (const ch of s) w += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1; return s + ' '.repeat(Math.max(0, n - w)); };

const multi = JSON.parse(fs.readFileSync(MULTI, 'utf8'));
const general = fs.existsSync(GENERAL) ? JSON.parse(fs.readFileSync(GENERAL, 'utf8')) : null;

// 通用队条目补齐 uid：老版本 general.json 只有 id，没有 uid 时页面只能按「同物种」判已用（会误判）
const SAVE_MONS = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8')).mons || []; } catch (e) { return []; } })();
if (general && general.best && general.best.team) {
  for (const m of general.best.team) {
    if (m.uid) continue;
    const cand = SAVE_MONS.filter(x => x.id === m.id)
      .sort((a, b) => (b.rank || 0) - (a.rank || 0) || (b.shiny ? 1 : 0) - (a.shiny ? 1 : 0) || (b.level || 0) - (a.level || 0));
    if (cand.length) { m.uid = cand[0].uid; m.rank = cand[0].rank || 0; m.shiny = !!cand[0].shiny; }
  }
}
const plan = multi.plan || [];
const opts = multi.opts || {};

// 计划基于哪份存档：面板要显示这个，用户才能判断「划掉的是不是今天真用过的」
const SAVE_META = multi.saveMeta || null;
const UGC = E.C.UNDERGROUND;
const dayMax = (UGC.PER_DAY || 8) + (UGC.PER_BOUGHT || []).reduce((a, b) => a + b, 0);
const slotMax = (UGC.SLOTS || 1) + (UGC.SLOT_BUY || []).length;

// ---------- 已用个体 ----------
const usedKeys = new Set();
const usedBy = new Map();          // key -> 槽号
for (const p of plan) for (const m of p.team) {
  const k = String(m.uid || ('id:' + m.id));
  usedKeys.add(k); usedBy.set(k, (p.slot ?? 0) + 1);
}
const keyOf = m => String(m.uid || ('id:' + m.id));

// ---------- ① 得分位排行 ----------
const ranked = [...plan].sort((a, b) => (b.stats.over150 - a.stats.over150) || (b.stats.median - a.stats.median));
const totalOver = +plan.reduce((a, x) => a + x.stats.over150, 0).toFixed(1);

// ---------- ② 每主题可用库 ----------
// candidates 由 underplan-multi 落在 out-underplan-multi.json（每槽 top8，未剔重前的强度序）
// 同主题多个槽只保留一份，并标注「被今天用掉」的个体
const libByTheme = new Map();
for (const c of (multi.candidates || [])) {
  const cur = libByTheme.get(c.themeKey) || [];
  for (const t of (c.top || [])) {
    const sig = (t.team || []).join(',');
    if (!cur.some(x => x.sig === sig)) cur.push({ sig, ids: t.team, stats: t.stats });
  }
  libByTheme.set(c.themeKey, cur);
}
for (const [k, list] of libByTheme) {
  list.sort((a, b) => (b.stats.over150 - a.stats.over150) || (b.stats.median - a.stats.median));
  libByTheme.set(k, list.slice(0, 6));
}

const themeName = tk => ZN.theme(tk);
const clashOf = ids => ids.filter(id => plan.some(p => p.team.some(m => m.id === id)));

// ---------- 输出 ----------
const L = [];
L.push('# 每日派队表 · 地下通道');
L.push('');
L.push(`生成：${new Date().toLocaleString('zh-CN')}　·　数据源 \`${path.basename(MULTI)}\`${general ? ` + \`${path.basename(GENERAL)}\`` : ''}`);
L.push('');
L.push('## 0. 前提（都是从游戏 bundle 读的，不是估的）');
L.push('');
L.push('| 项 | 值 | 含义 |');
L.push('|---|---|---|');
L.push(`| 每日场次 | **${dayMax}**（PER_DAY ${UGC.PER_DAY} + PER_BOUGHT [${(UGC.PER_BOUGHT || []).join(',')}] 买满） | 不买是 ${UGC.PER_DAY} 场 |`);
L.push(`| 并行槽位 | **${slotMax}**（SLOTS ${UGC.SLOTS} + SLOT_BUY ${(UGC.SLOT_BUY || []).length} 档） | 只是并行容量 |`);
L.push(`| 个体消耗 | 每场 3 只，**每只每天只能用一次** | ${dayMax} 场要 **${dayMax * 3} 只**不同个体 |`);
L.push(`| 层数上限 | FLOORS ${UGC.FLOORS} | 中位/{>150} 口径 |`);
const atTxt = (() => {
  const v = SAVE_META && SAVE_META.updatedAt;
  if (v == null) return '?';
  const d = new Date(typeof v === 'number' ? v : +v);
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN', { hour12: false });
})();
L.push(`| 计划基于存档 | ${SAVE_META ? atTxt + '（' + SAVE_META.mons + ' 只）' : '【待确认】'} | 存档一变，表就得重跑 |`);
L.push('');
L.push('> 主题**完成即重抽**，所以下面的「槽 1..N」不代表游戏会按这个顺序给你主题；');
L.push('> 真正可执行的是第 2、3 节：看当前主题 → 查库 → 没队就上通用队。');
L.push('');

L.push(`## 1. 今天的 ${plan.length} 支队（按得分排，不是按槽序）`);
L.push('');
L.push('| # | 主题 | 队伍 | 中位 | >150 | 定位 |');
L.push('|---|---|---|---|---|---|');
ranked.forEach((p, i) => {
  const pos = p.stats.over150 > 0 ? (p.stats.over150 >= 40 ? '得分位' : '小分位') : '填位';
  L.push(`| ${i + 1} | ${themeName(p.themeKey)} | ${p.team.map(tag).join(' / ')} | ${p.stats.median} | ${p.stats.over150} | ${pos} |`);
});
L.push('');
L.push(`合计 **∑over150 = ${totalOver}**　·　覆盖 ${usedKeys.size} 个不同个体（${plan.length} 队 × 3）`);
L.push('');

L.push('## 2. 每主题派队链（该主题第 k 次出现时用第 k 支）');
L.push('');
L.push('> 主题完成即重抽，同一主题可能连着来。每列从上到下按强度降序，**第 k 次出现就用第 k 支**。');
L.push('> 超出表里支数时上第 3 节通用队 —— 但通用队也只有 3 只个体，**一天只能顶 1 格**。');
L.push('');
const chainByTheme = new Map();
for (const p of ranked) {
  const arr = chainByTheme.get(p.themeKey) || [];
  arr.push(p);
  chainByTheme.set(p.themeKey, arr);
}
L.push('| 主题 | 第 1 次 | 第 2 次 | 第 3 次 |');
L.push('|---|---|---|---|');
for (const [tk, arr] of chainByTheme) {
  const cell = x => x ? `${x.team.map(tag).join(' / ')}<br>${x.stats.median} 层 / >150 ${x.stats.over150}` : '—（用通用队）';
  L.push(`| ${themeName(tk)} | ${cell(arr[0])} | ${cell(arr[1])} | ${cell(arr[2])} |`);
}
L.push('');
L.push(`一天只有 ${dayMax} 场，所以上面最多填满 ${dayMax} 格；${libByTheme.size} 个主题里必然有主题只轮到 1~2 次。`);
L.push('');

L.push('## 3. 通用兜底队（只够顶 1 格）');
L.push('');
L.push('> 这 3 只今天还没派出去，所以它能用**一次**；两个主题都需要兜底时，按「哪次出现更值钱」选一个，另一个只能拿剩下的满级个体凑。');
L.push('');
if (general) {
  const b = general.best;
  L.push(`**${b.team.map(tag).join(' / ')}**`);
  L.push('');
  L.push('| 主题 | 中位层 |');
  L.push('|---|---|');
  for (const [tk, med] of Object.entries(b.byTheme || {})) L.push(`| ${themeName(tk)} | ${med} |`);
  L.push('');
  L.push(`口径：按「6 主题里**最差**那个的中位」排序（最差 ${b.worstMedian} / 平均 ${b.avgMedian}），因为它只在缺口时上场，短板决定值不值。`);
} else {
  L.push('【待跑】`node tools/underplan-general.js` 还没跑 —— 生成后重跑本脚本即可补上。');
}
L.push('');

L.push('## 4. 开局三步（每次开槽照做）');
L.push('');
L.push('1. **看主题，数第几次**：这是该主题今天第 k 次出现（自己记，或看第 5 节已用清单）；');
L.push('2. **取第 k 列那支**：第 2 节表里该主题的第 k 列；如果它的个体已被更早的槽用掉，顺延到下一列/下一支；');
L.push(`3. **超出表就用通用队**：通用队只能顶 1 格；再往后没有合格队了，只能拿剩下的满级个体凑 —— 这是配置决定的硬上限，不是排程没优化好。`);
L.push('');
L.push('> 顺序不能反过来：先挑「强度最高的队」会把你最强的 3 只锁在一个主题上，后面同主题的槽直接空转。');
L.push('');

L.push('## 5. 今天这 10 支队用掉的个体（划掉别再派）');
L.push('');
L.push('| 槽 | 个体 |');
L.push('|---|---|');
plan.forEach((p, i) => L.push(`| ${i + 1} | ${p.team.map(tag).join(' / ')} |`));
L.push('');

L.push('## 6. 重算（游戏更新后照这个顺序跑，别手改本表）');
L.push('');
L.push('```bash');
L.push('node tools/config-drift.js                          # ① 配置漂移（应为「✓ 无漂移」）');
L.push('node tools/read-save.js --out _cache/save.live.json  # ①b 想按今天的实况排，就先导实时存档');
L.push('#    （Linux/Git Bash: PCG_SAVE=_cache/save.live.json node tools/underplan-multi.js ...，下面两步同理）');
L.push(`node tools/underplan-multi.js plays=${dayMax} pool=${opts.pool || 14} workers=${opts.workers || 4} keep=${opts.keep || 24}   # ② 当日 ${dayMax} 场`);
L.push('node tools/underplan-general.js                     # ③ 通用队（默认 pool 10 / 6 主题 × 8 场）');
L.push('node tools/daily-plan.js                            # ④ 合成本表');
L.push('```');

fs.writeFileSync(OUT_MD, L.join('\n') + '\n');
fs.writeFileSync(OUT_JSON, JSON.stringify({
    at: new Date().toISOString(),
    saveMeta: SAVE_META,
    config: { PER_DAY: UGC.PER_DAY, PER_BOUGHT: UGC.PER_BOUGHT, SLOTS: UGC.SLOTS, SLOT_BUY: UGC.SLOT_BUY, FLOORS: UGC.FLOORS, dayMax, slotMax },
    totalOver150: totalOver, plays: plan.length,
    plan: plan.map((p, i) => ({ slot: i + 1, themeKey: p.themeKey, team: p.team, stats: p.stats })),
    library: Object.fromEntries([...libByTheme].map(([k, v]) => [k, v.map(t => ({ ids: t.ids, stats: t.stats, blockedByPlan: clashOf(t.ids) }))])),
    general: general ? general.best : null,
}, null, 1));

console.log(`✓ ${path.basename(OUT_MD)}（${plan.length} 队 · ∑over150 ${totalOver}）· ${path.basename(OUT_JSON)}`);
if (!general) console.log('⚠ 通用队还没跑（out-underplan-general.json 缺失），第 3 节标了【待跑】');
