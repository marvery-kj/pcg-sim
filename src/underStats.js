// 地下通道的统计口径（照正式服榜单：中位 + 「超过 150 层」得分）
// 参考作业的 stats.js 是同一套：median 排序、over150 = max(0, median − 150)。
// 为什么不是均值：层数分布右偏（偶尔 279 层），均值会被长尾拉高，榜单看的是「稳定能到多少」。
'use strict';

function computeStats(floors) {
  const arr = (Array.isArray(floors) ? floors : []).filter(Number.isFinite);
  if (!arr.length) return { count: 0, min: 0, max: 0, mean: 0, median: 0, p25: 0, p75: 0, std: 0, over150: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const n = s.length;
  const sum = s.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const mid = Math.floor(n / 2);
  const median = n % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const pct = p => {
    if (n === 1) return s[0];
    const idx = (n - 1) * p, lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (idx - lo);
  };
  const varSum = s.reduce((a, x) => a + (x - mean) ** 2, 0);
  return {
    count: n,
    min: s[0],
    max: s[n - 1],
    mean: +mean.toFixed(2),
    median: +median.toFixed(1),
    p25: +pct(0.25).toFixed(1),
    p75: +pct(0.75).toFixed(1),
    std: +Math.sqrt(varSum / n).toFixed(2),
    over150: +Math.max(0, median - 150).toFixed(1),
  };
}

// 榜单/搜索的排序值：先 over150，再 median，再 mean
function rankValue(stats) {
  return (stats.over150 || 0) * 1e6 + (stats.median || 0) * 1e3 + (stats.mean || 0);
}

function better(a, b) {
  const oa = (a.over150 || 0), ob = (b.over150 || 0);
  if (Math.abs(oa - ob) > 1e-9) return oa > ob;
  if (Math.abs((a.median || 0) - (b.median || 0)) > 1e-9) return (a.median || 0) > (b.median || 0);
  return (a.mean || 0) > (b.mean || 0);
}

// 正式服可选的起始层
const START_FLOORS = [1, 25, 50, 75, 100, 150];

module.exports = { computeStats, rankValue, better, START_FLOORS };
