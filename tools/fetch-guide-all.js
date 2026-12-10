// 从攻略站 theme 包提取「全部 top10 阵容」→ src/guide-teams-all.json
// 数据源：https://eeeeeeeedison.github.io/pokecatch-online-guide/assets/chunks/theme.BWu6rV-Q.js
// oa.bosses = Ji（数组字面量），每项 normal.top10 / normal.topN + elites[难度].top10
// 用法：node tools/fetch-guide-all.js [--offline]
'use strict';
const fs = require('fs');
const path = require('path');

const CACHE_DIR = path.join(__dirname, '..', '_cache');
const CACHE = path.join(CACHE_DIR, 'theme.BWu6rV-Q.js');
const SRC = 'https://eeeeeeeedison.github.io/pokecatch-online-guide/assets/chunks/theme.BWu6rV-Q.js';
const OUT = path.join(__dirname, '..', 'src', 'guide-teams-all.json');
const OUT_SQUADS = path.join(__dirname, '..', 'src', 'guide-squads.json');

// 从 startIdx 处（指向 '['）扫描到配对的 ']'，跳过字符串与模板串
function matchBracket(s, startIdx) {
  let depth = 0, i = startIdx;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < s.length) {
        if (s[i] === '\\') { i += 2; continue; }
        if (s[i] === q) break;
        i++;
      }
      i++; continue;
    }
    if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

function extractBossArray(s) {
  // oa={universal:ji,bosses:Ji}  → 定位 Ji=[
  const re = /\bJi\s*=\s*\[/g;
  let m, hits = [];
  while ((m = re.exec(s))) hits.push(m.index + m[0].length - 1);
  if (!hits.length) throw new Error('未找到 Ji=[ 定义');
  const tail = s.slice(hits[hits.length - 1]);
  if (!tail.includes('foeId')) throw new Error('Ji 定义处无 foeId 字段，可能定位错误');
  const start = hits[hits.length - 1];
  const end = matchBracket(s, start);
  if (end < 0) throw new Error('括号未闭合');
  return { text: s.slice(start, end + 1), start, end };
}

const pickTeam = (t) => ({
  rank: t.rank,
  tierIdx: t.tierIdx ?? null,     // 档位序号（0 = 最低档）
  tierKey: t.tierKey ?? null,     // raw_R0 / shiny_R1 / taste20_R0 …
  tierLabel: t.tierLabel ?? null, // 「裸面板 R0」「R1」…
  winRate: t.winRate ?? null,
  avgTurns: t.avgTurns ?? null,
  avgKo: t.avgKo ?? null,
  bossHp: t.bossHp ?? null,
  perfectCount: t.perfectCount ?? null,
  bossCount: t.bossCount ?? null,
  minWinRate: t.minWinRate ?? null,
  avgWinRate: t.avgWinRate ?? null,
  ids: t.ids || [],
  namesZh: t.namesZh || [],
  monBuilds: (t.monBuilds || []).map(b => ({
    s: b.s ?? 0,        // 闪光 1/0
    t: b.t ?? 0,        // 口味
    r: b.r ?? 0,        // R 阶 0-5
    k: b.k ?? -1,
    pct: b.pct ?? 0,
    lbl: b.lbl ?? ''
  })),
  tag: t.tag ?? null,
  isZeroLegend: t.isZeroLegend ?? null,
  costScore: t.costScore ?? null,
  costSummary: t.costSummary ?? null
});

(async () => {
  if (!fs.existsSync(CACHE)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    console.log('下载', SRC);
    const r = await fetch(SRC);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    fs.writeFileSync(CACHE, Buffer.from(await r.arrayBuffer()));
  }
  const raw = fs.readFileSync(CACHE);
  console.log('bundle 大小', (raw.length / 1048576).toFixed(1), 'MB');
  const s = raw.toString('utf8');

  const { text, start, end } = extractBossArray(s);
  console.log('Ji 数组区间', start, '->', end, '字节', text.length);

  let bosses;
  try {
    bosses = new Function('return (' + text + ')')();
  } catch (e) {
    throw new Error('eval 失败：' + e.message);
  }
  if (!Array.isArray(bosses)) throw new Error('解析结果不是数组');
  console.log('boss 条目', bosses.length);

  const out = bosses.map(b => {
    const normal = b.normal || null;
    const elites = b.elites || {};
    const eliteOut = {};
    for (const [diff, e] of Object.entries(elites)) {
      if (!e || typeof e !== 'object') continue;
      eliteOut[diff] = {
        elite: e.elite ?? null,
        minTierKey: e.minTierKey ?? null,
        minTierLabel: e.minTierLabel ?? null,
        minCostScore: e.minCostScore ?? null,
        minCostSummary: e.minCostSummary ?? null,
        bossHp: e.bossHp ?? null,
        hpMul: e.hpMul ?? null,
        aura: e.aura ?? null,
        top10: (e.top10 || []).map(pickTeam)
      };
    }
    return {
      key: b.key,
      foeId: b.foeId,
      nameZh: b.nameZh,
      kind: b.kind ?? null,
      region: b.region ?? null,
      regionZh: b.regionZh ?? null,
      weather: b.weather ?? null,
      when: b.when ?? null,
      hasElite: !!b.hasElite,
      noEliteReason: b.noEliteReason ?? null,
      normal: normal ? {
        minTierKey: normal.minTierKey ?? null,
        minTierLabel: normal.minTierLabel ?? null,
        minCostScore: normal.minCostScore ?? null,
        minCostSummary: normal.minCostSummary ?? null,
        bossHp: normal.bossHp ?? null,
        hpMul: normal.hpMul ?? null,
        aura: normal.aura ?? null,
        normalOnly: normal.normalOnly ?? null,
        top10: (normal.top10 || []).map(pickTeam)
      } : null,
      elites: eliteOut
    };
  });

  // 统计
  let nNormal = 0, nElite = 0;
  const diffs = new Set(), tiers = {};
  for (const b of out) {
    nNormal += b.normal ? b.normal.top10.length : 0;
    for (const [d, e] of Object.entries(b.elites)) {
      diffs.add(d); nElite += e.top10.length;
    }
    const all = [...(b.normal ? b.normal.top10 : []),
      ...Object.values(b.elites).flatMap(e => e.top10)];
    for (const t of all) tiers[t.tierKey] = (tiers[t.tierKey] || 0) + 1;
  }
  const payload = {
    meta: {
      source: SRC,
      built: new Date().toISOString(),
      bundleBytes: raw.length,
      bossCount: out.length,
      normalTeamCount: nNormal,
      eliteTeamCount: nElite,
      eliteDiffs: [...diffs].sort(),
      tierDistribution: tiers,
      note: 'top10 是跨档位按胜率取前 10；同阵容不同练度档位的完整分布见 guide-squads.json'
    },
    bosses: out
  };
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 1), 'utf8');
  console.log('boss', out.length, '| normal 队', nNormal, '| elite 队', nElite, '| 难度', [...diffs].join(','));
  console.log('档位分布', tiers);
  console.log('written', OUT, (fs.statSync(OUT).size / 1024).toFixed(0) + 'KB');

  // ---- 第二份：elite squads 全量变体（练度匹配原料） ----
  let nSquad = 0, nVar = 0;
  const squadsOut = [];
  for (const b of bosses) {
    const byDiff = {};
    for (const [diff, e] of Object.entries(b.elites || {})) {
      if (!e || !Array.isArray(e.squads) || !e.squads.length) continue;
      byDiff[diff] = e.squads.map(q => {
        nSquad++;
        return {
          rank: q.rank,
          ids: q.ids || [],
          namesZh: q.namesZh || [],
          isZeroLegend: q.isZeroLegend ?? null,
          hasZeroShiny: q.hasZeroShiny ?? null,
          hasZeroTaste: q.hasZeroTaste ?? null,
          hasZeroRank: q.hasZeroRank ?? null,
          maxWinRate: q.maxWinRate ?? null,
          minCostScore: q.minCostScore ?? null,
          minCostSummary: q.minCostSummary ?? null,
          variants: (q.variants || []).map(v => {
            nVar++;
            return {
              tierIdx: v.tierIdx ?? null,
              tierKey: v.tierKey ?? null,
              tierLabel: v.tierLabel ?? null,
              winRate: v.winRate ?? null,
              avgTurns: v.avgTurns ?? null,
              avgKo: v.avgKo ?? null,
              bossHp: v.bossHp ?? null,
              costScore: v.costScore ?? null,
              costSummary: v.costSummary ?? null,
              isZeroShiny: v.isZeroShiny ?? null,
              isZeroTaste: v.isZeroTaste ?? null,
              isZeroRank: v.isZeroRank ?? null,
              monBuilds: (v.monBuilds || []).map(x => ({ s: x.s ?? 0, t: x.t ?? 0, r: x.r ?? 0, k: x.k ?? -1, pct: x.pct ?? 0, lbl: x.lbl ?? '' }))
            };
          })
        };
      });
    }
    if (Object.keys(byDiff).length) squadsOut.push({ foeId: b.foeId, nameZh: b.nameZh, elites: byDiff });
  }
  const squadsPayload = {
    meta: {
      source: SRC,
      built: new Date().toISOString(),
      bossCount: squadsOut.length,
      squadCount: nSquad,
      variantCount: nVar,
      note: '每个 elite 难度下的同阵容分组及其全部练度变体；normal 无 squads 数据'
    },
    bosses: squadsOut
  };
  fs.writeFileSync(OUT_SQUADS, JSON.stringify(squadsPayload, null, 0), 'utf8');
  console.log('squads', nSquad, '变体', nVar, '→', OUT_SQUADS, (fs.statSync(OUT_SQUADS).size / 1048576).toFixed(1) + 'MB');
})();
