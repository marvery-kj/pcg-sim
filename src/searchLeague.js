// 联盟五连战的建队搜索：输出「稳定队」（最强组合）与「低配队」（用最弱的一批也能过）
// 复用 searchLegend 的候选池/贪心/替换，只把评估器换成 LM.evaluate
'use strict';
const LM = require('./modes/league.js');
const S = require('./searchLegend.js');

const LG = LM.LG;

function zoneTypes(reg) {
  const info = LG.byReg[reg];
  if (!info) return [];
  const out = [];
  for (const m of info.members) if (m.type && !out.includes(m.type)) out.push(m.type);
  return out;
}

// 联盟没有「最多 1 只传说」的限制（游戏里对手也不限），候选池必须包含传说。
// ⚠️ 不能直接复用 S.candidates 的结果：它在 tier 为假值时走的是「精英口径」——
//    `maxLegend = tier ? ELITE.LEGENDS : 99`，只要不是 Infinity 就 `return picked.filter(m => !isLegend(m.id))`，
//    于是池子里一只传说都没有。2026-12-07 实测：关都池 23 只、0 只传说，
//    而用户当年通关关都精英Ⅱ用的正是 6 只传说（盖欧卡/固拉多/凤王/帝牙卢卡/焰白酋雷姆/捷克罗姆）。
function pool(save, reg, opts = {}) {
  const types = zoneTypes(reg);
  const base = S.candidates(save, { types }, 0, { limit: opts.limit || 26, minLv: opts.minLv || 100 });
  const legs = S.legendsOf(save, { id: 0, types }, { cap: opts.legCap || 10 });
  const seen = new Set(base.map(m => m.id));
  const out = base.slice();
  for (const m of legs) if (!seen.has(m.id)) { seen.add(m.id); out.push(m); }
  return out;
}

function strengthOf(m) {
  const bst = S.bst(m.id);
  return bst * (m.shiny ? 1.1 : 1) * Math.pow(1.15, m.rank || 0) * (m.level / 100);
}

// tier：联盟档位。**档位会改难度** —— 游戏把对手设成 rank=tier（全属性 ×1.15^tier），
// 页面早先写的「档位不改变战斗难度」是错的（bundle 1045113）。
function evaluator(reg, tier = 0) {
  return (team, runs) => LM.evaluate(team, reg, runs, { tier });
}

// 在一个池子里贪心加人 + 单槽替换
function build(p, ev, reg, opts = {}) {
  const g = S.grow(p, 0, 0, { runs: opts.runs || 30, evaluate: ev, maxSize: 6, onStep: opts.onStep });
  const o = S.swap(g.team, p, 0, 0, { runs: opts.swapRuns || 50, rounds: 1, evaluate: ev });
  const final = LM.evaluate(o.team, reg, 400, { tier: opts.tier || 0 });
  return { team: o.team, curve: g.curve, final, poolSize: p.length };
}

function search(save, reg, opts = {}) {
  const p = pool(save, reg, opts);
  const ev = evaluator(reg, opts.tier || 0);
  const total = 10;
  let step = 0;
  const onStep = () => { step++; if (opts.onStep) opts.onStep(Math.min(1, step / total), '建队 ' + step + ' / ' + total); };

  // 稳定队：原池（克制优先 + 强度降序）
  const strong = build(p, ev, reg, Object.assign({}, opts, { onStep }));

  // 低配队：池子按「理论强度」升序，只留最弱的 20 只，从弱往强加
  const weakPool = [...p].sort((a, b) => strengthOf(a) - strengthOf(b)).slice(0, opts.weakPool || 20);
  const weak = build(weakPool, ev, reg, Object.assign({}, opts, { onStep }));

  return {
    strong, weak,
    poolSize: p.length,
    weakPoolSize: weakPool.length,
    types: zoneTypes(reg),
  };
}

module.exports = { zoneTypes, pool, evaluator, strengthOf, build, search };
