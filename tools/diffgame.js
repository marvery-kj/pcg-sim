// 自研 vs 游戏本体 的逐条差（546 行同批同序）
// 为什么要这个：out-regress-game.json 是游戏真值；攻略站的胜率已被 0.6.01 抛在后面，
//   所以「精度」只能拿游戏实测当尺子（攻略站那条线只反映它自己的过时）。
//
// 用法：
//   node tools/diffgame.js                # 当前模型
//   node tools/diffgame.js --nofix        # 关掉 ELITE.OVER（等价于修复前的行为）做 A/B
//   node tools/diffgame.js 2 30           # 改采样密度（必须与 gamesim 那次一致，默认 2/30）
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');
const E = require('../src/engine');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const NOFIX = args.includes('--nofix');
// --noshiny：把攻略队的「闪」抹掉。裁判侧注入的闪亮**拿不到闪光图鉴加成**
//   （bundle Ea() = SHINY_DEX.ON && 已拥有 ? le(region).bonus : SHINY_STAT_BONUS，而 le().bonus = step×0.02，
//    新存档 step=0 → 0），我们这边却按 K.shinyBonus=0.1 算 → 闪队我们系统性高 10%。见 t000028。
const NOSHINY = args.includes('--noshiny');
const WX = (() => { const i = args.indexOf('--weather'); return i >= 0 ? args[i + 1] : 'auto'; })();
// pos 要把 --weather 的取值摘掉，否则被当成 PER
const pos = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--weather');
const PER = +pos[0] || 2;
const RUNS = +pos[1] || 30;

if (NOFIX) E.C.ELITE.OVER = 0;

const TRUTH = path.join(ROOT, 'out-regress-game.json');
// 真值不随仓库走（它由游戏本体跑出来）：没有就给一句人话，别甩 ENOENT
if (!fs.existsSync(TRUTH)) {
  console.error('缺少 out-regress-game.json（游戏真值）。\n' +
    '  生成：node tools/gamesim.js 2 30            # 需要 _cache/gamehost 里有游戏包\n' +
    '  抓包：node tools/prep-gamehost.js');
  process.exit(2);
}
const G = JSON.parse(fs.readFileSync(TRUTH, 'utf8')).detail;
// 闪光加成必须按**地区异色图鉴阶梯**逐只算（src/shinyDex.js），不能用 engine 的常数兜底 0.1：
// 游戏 `ss(g) = g.shiny ? (SHINY_DEX.ON && 自己拥有 ? fa(region).bonus : SHINY_STAT_BONUS) : 0`，
// 本档存档 关都 23.3%→+4%、其余地区 0% ⇒ 多数闪队游戏那边是 **+0%**。
// 旧版这里不 annotate，engine 退回 K.shinyBonus=0.1 → 闪队系统性高 10%（t000028）。
// 实测（2026-12-09）：annotate 前 MAE 12.7 / 偏差 +8.4，`--noshiny`（等价于全给 0）MAE 8.4 / 偏差 +2.8。
const SD = require('../src/shinyDex');
const SAVE = JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));

const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const FLAV = { 辣: 'atk', 涩: 'def', 干: 'spa', 苦: 'spd', 甜: 'spe' };
const statOf = l => { for (const ch of (l || '')) if (FLAV[ch]) return FLAV[ch]; return null; };
const toMon = (id, b) => {
  const m = { id, level: 100, shiny: !NOSHINY && !!b.s, rank: b.r || 0, uid: 'g' + id };
  const st = statOf(b.lbl);
  if (st && b.pct) m.taste = { h: null, up: { [st]: b.pct } };
  return m;
};
const pick = (list, n) => {
  if (list.length <= n) return list.slice();
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round(i * (list.length - 1) / (n - 1))]);
  return out;
};

// 重建 546 行（与 regress.js / gamesim.js 同序）
const rows = [];
for (const b of ALL.bosses) {
  if (!L.zoneOf(b.foeId)) continue;
  const sets = [];
  if (b.normal) sets.push([0, b.normal.top10]);
  for (const [d, e] of Object.entries(b.elites || {})) sets.push([+d, e.top10]);
  for (const [tier, list] of sets) {
    if (!list || !list.length) continue;
    for (const t of pick(list, PER)) {
      rows.push({ id: b.foeId, tier, team: t.ids.map((id, i) => toMon(id, t.monBuilds[i] || {})) });
    }
  }
}

const byTier = {};
let sum = 0, bias = 0, n = 0, over = 0, under = 0;
const bad = [];
for (let i = 0; i < Math.min(rows.length, G.length); i++) {
  const r = rows[i], g = G[i];
  if (r.id !== g.id || r.tier !== g.tier) { console.error(`行 ${i} 对不上：${r.id}/${r.tier} vs ${g.id}/${g.tier}`); process.exit(1); }
  SD.annotate(SAVE, r.team);          // 闪光 bonus 逐只按图鉴阶梯（不闪不动）
  const res = L.evaluate(r.team, r.id, r.tier, RUNS, WX && WX !== 'auto' ? { weather: WX === 'none' ? null : WX } : {});
  const d = +(res.winRate - g.win).toFixed(1);
  sum += Math.abs(d); bias += d; n++;
  if (d > 10) over++; else if (d < -10) under++;
  const k = r.tier ? 'T' + r.tier : '普通';
  (byTier[k] = byTier[k] || []).push(d);
  if (Math.abs(d) >= 30) bad.push({ name: g.name, id: r.id, tier: r.tier, label: g.label, game: g.win, ours: res.winRate, d });
}
console.log(`${NOFIX ? '[修复前 OVER=0]' : '[修复后]'}${NOSHINY ? '[闪抹掉]' : ''} ${n} 条（PER=${PER}/RUNS=${RUNS}）`);
console.log(`整体 MAE ${(sum / n).toFixed(1)}｜偏差 ${(bias / n).toFixed(1)}｜高估>10 ${over}｜低估>10 ${under}`);
for (const k of ['普通', 'T1', 'T2', 'T3', 'T4', 'T5']) {
  const v = byTier[k];
  if (!v) continue;
  console.log(`  ${k.padEnd(3, '　')} MAE ${(v.reduce((a, b) => a + Math.abs(b), 0) / v.length).toFixed(1)}` +
    `  偏差 ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)}  （${v.length} 条）`);
}
bad.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
if (bad.length) {
  console.log(`\n|Δ| ≥ 30 的 ${bad.length} 条：`);
  for (const b of bad.slice(0, 15)) console.log(`  ${String(b.name).padEnd(10, '　')} ${b.label}  游戏 ${String(b.game).padStart(3)} / 我们 ${String(b.ours).padStart(5)}  Δ${b.d}`);
}
