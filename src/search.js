// 队伍搜索 + 敏感度（地下通道）
// 贪心建队 → 单槽替换 → 边际贡献
'use strict';
const E = require('./engine');
const U = require('./modes/underground');

const RUNS_BUILD = 15;   // 建队时每个候选的模拟次数
const RUNS_SWAP = 30;    // 替换优化
const RUNS_SHOW = 100;   // 展示用

function theoryScore(m) {
  const s = E.DEX[m.id].stats;
  const bst = s.hp + s.atk + s.def + s.spa + s.spd + s.spe;
  return bst * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
}

// 对主题的属性优势：攻向 3 个主题属性的平均克制
function themeEdge(id, theme) {
  const myTypes = E.DEX[id].types;
  const moves = E.learnable(id).filter(([lv, k]) => E.MOVES[k] && E.power(k) > 0);
  let best = 0;
  for (const t of myTypes) {
    // 该属性对主题三属性的平均克制
    let s = 0;
    for (const tt of theme.types) s += E.eff(t, [tt]);
    best = Math.max(best, s / theme.types.length);
  }
  return best;
}

function candidates(save, theme, limit = 40) {
  const pool = save.mons
    .filter(m => E.DEX[m.id] && m.level >= 95)
    .map(m => ({ m, s: theoryScore(m) * (0.5 + themeEdge(m.id, theme)) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(x => x.m);
  return pool;
}

function greedy(team, pool, theme, runs = RUNS_BUILD) {
  const t = [...team];
  while (t.length < U.UG.TEAM) {
    let best = null, bestAvg = -1;
    for (const cand of pool) {
      if (t.some(x => x.uid === cand.uid)) continue;
      const avg = U.evaluate([...t, cand], theme, 1, runs).avg;
      if (avg > bestAvg) { bestAvg = avg; best = cand; }
    }
    if (!best) break;
    t.push(best);
  }
  return t;
}

function swapImprove(team, pool, theme, rounds = 2) {
  let t = [...team];
  let base = U.evaluate(t, theme, 1, RUNS_SWAP).avg;
  for (let r = 0; r < rounds; r++) {
    let improved = false;
    for (let i = 0; i < t.length; i++) {
      for (const cand of pool) {
        if (t.some(x => x.uid === cand.uid)) continue;
        const trial = t.slice(); trial[i] = cand;
        const avg = U.evaluate(trial, theme, 1, RUNS_SWAP).avg;
        if (avg > base + 1) { base = avg; t = trial; improved = true; }
      }
    }
    if (!improved) break;
  }
  return { team: t, avg: base };
}

// 敏感度：逐只移除，看掉多少层
function sensitivity(team, theme, runs = 60) {
  const full = U.evaluate(team, theme, 1, runs);
  const out = [];
  for (let i = 0; i < team.length; i++) {
    const rest = team.filter((_, j) => j !== i);
    if (!rest.length) { out.push({ mon: team[i], drop: full.avg, solo: true }); continue; }
    const r = U.evaluate(rest, theme, 1, runs);
    out.push({ mon: team[i], drop: +(full.avg - r.avg).toFixed(1) });
  }
  return { full, byDrop: out.sort((a, b) => b.drop - a.drop) };
}

module.exports = { theoryScore, themeEdge, candidates, greedy, swapImprove, sensitivity, RUNS_SHOW };
