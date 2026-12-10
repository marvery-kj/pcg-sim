// 漏斗第一层：候选池**覆盖率** —— 已知最好的队（攻略站 top3），有多少只真的进了我的池子
// 纯计算、不跑战斗：pool = S.candidates(save, zone, tier)，比对攻略队的 id
// 用法：node tools/coverage.js [tiers 如 0,1,3,5] [topN=3]
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');
const S = require('../src/searchLegend');
const ROOT = path.join(__dirname, '..');
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;
const SAVE = JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));

const TIERS = (process.argv[2] || '0,1,3,5').split(',').map(Number);
const TOPN = +(process.argv[3] || 3);

// 自己拥有的 id（含数量），以及 rank/等级，用来区分「没这只」和「有但练度不够」
const OWN = new Map();
for (const m of SAVE.mons || []) {
  const cur = OWN.get(m.id);
  const v = (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
  if (!cur || v > cur.v) OWN.set(m.id, { v, rank: m.rank || 0, lv: m.level, shiny: !!m.shiny });
}

const rows = [];
for (const b of ALL.bosses) {
  const zone = L.zoneOf(b.foeId);
  if (!zone) continue;
  for (const tier of TIERS) {
    const list = tier === 0 ? (b.normal && b.normal.top10) : (b.elites && b.elites[tier] && b.elites[tier].top10);
    if (!list || !list.length) continue;
    let pool;
    try { pool = S.candidates(SAVE, zone, tier, { limit: 45 }); } catch (e) { continue; }
    // 精英档的池子**按设计不含传说**（candidates 末尾 filter 掉），传说另走 legendsOf —— 覆盖率必须把这条算上，
    // 否则会把「传说不在 pool 里」误算成漏人。
    const inPool = new Set(pool.map(m => m.id));
    try { for (const m of S.legendsOf(SAVE, zone, { cap: 10 })) inPool.add(m.id); } catch (e) {}
    const poolAll = inPool.size;
    const teams = list.slice(0, TOPN);
    const cov = teams.map(t => {
      const ids = t.ids || [];
      const owned = ids.filter(id => OWN.has(id));
      const both = ids.filter(id => OWN.has(id) && inPool.has(id));
      return { ids, owned: owned.length, both: both.length, missOwn: ids.filter(id => !OWN.has(id)), missPool: ids.filter(id => OWN.has(id) && !inPool.has(id)), g: t.winRate };
    });
    rows.push({
      zone: ZH[b.foeId] || b.nameZh, zoneId: b.foeId, tier,
      poolSize: pool.length,
      best: cov[0],
      // 六只全在池里的方案数
      full: cov.filter(c => c.both === 6).length, n: cov.length,
    });
    process.stderr.write('.');
  }
}
process.stderr.write('\n');

// ---------- 汇总 ----------
const pct = x => (x * 100 / 6).toFixed(0) + '%';
const byTier = {};
for (const r of rows) {
  const k = r.tier;
  byTier[k] = byTier[k] || { n: 0, both: 0, owned: 0, full: 0, pool: 0 };
  byTier[k].n++; byTier[k].both += r.best.both; byTier[k].owned += r.best.owned; byTier[k].full += r.best.both === 6 ? 1 : 0; byTier[k].pool += r.poolSize;
}
console.log(`# 候选池覆盖率（攻略站 TOP${TOPN} 的六只，有多少只在我池里）\n`);
console.log('| 档位 | 场景数 | 池均大小 | TOP1 六只平均在池 | 拥有 | 六只全在池的场景 |');
console.log('|---|---|---|---|---|---|');
for (const k of Object.keys(byTier).sort((a, b) => a - b)) {
  const t = byTier[k];
  console.log(`| ${+k === 0 ? '普通' : '精英' + k} | ${t.n} | ${(t.pool / t.n).toFixed(0)} | ${pct(t.both / t.n)} | ${pct(t.owned / t.n)} | ${t.full} / ${t.n}（${(t.full / t.n * 100).toFixed(0)}%） |`);
}

// 漏得最狠的
const worst = rows.filter(r => r.best.both <= 4).sort((a, b) => a.best.both - b.best.both);
console.log(`\n## 漏得最狠的 ${worst.length} 个场景（TOP1 队有 ≥2 只不在池里）\n`);
console.log('| 场景 | 池 | 攻略分 | 在池/拥有 | 缺在池里 | 压根没有 |');
console.log('|---|---|---|---|---|---|');
for (const r of worst.slice(0, 20)) {
  console.log(`| ${r.zone} ${r.tier ? "精英" + r.tier : "普通"} | ${r.poolSize} | ${r.best.g}% | ${r.best.both}/6 · ${r.best.owned}/6 | ${r.best.missPool.map(i => ZH[i] || i).join('/') || '—'} | ${r.best.missOwn.map(i => ZH[i] || i).join('/') || '—'} |`);
}

fs.writeFileSync(path.join(ROOT, 'out-coverage.json'), JSON.stringify(rows, null, 1));
console.log('\n→ out-coverage.json');
