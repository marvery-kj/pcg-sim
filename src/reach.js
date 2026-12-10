// 「我的推荐队」的唯一实现 —— 页面给队的三条来路：plain 搜索 / 传说分支 / 攻略队，取评分最高。
// 为什么要单独一个文件：所有测量（reachability、goldteam、recommend-gap）都必须调这一份，
// 否则会重演 p000046 —— 工具少一条分支，就凭空量出一个不存在的缺口。
// ⚠️ 页面（build-site.js 的 worker）有自己的一份，逻辑必须与此同步；改动这里也要改那里。
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./modes/legend');
const S = require('./searchLegend');

const ROOT = path.join(__dirname, '..');
const _save = () => JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));
let ALL = null;
const guideAll = () => {
  if (!ALL) ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
  return ALL;
};

const ST = [[12, 30], [4, 60]];
const vOf = r => (r.winRate >= 100 ? 1e6 - r.avgRounds * 100 : r.winRate * 1e4 + r.progress);
const rankOf = m => S.bst(m.id) * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);

function guideList(zid, tier) {
  const b = guideAll().bosses.find(x => x.foeId === zid);
  if (!b) return [];
  if (!tier) return (b.normal && b.normal.top10) || [];
  return (b.elites && b.elites[tier] && b.elites[tier].top10) || [];
}

// 参照：攻略 TOP-N 里同练度评分最高的那支（minSize 默认 5 —— 少于 5 只不算「一支队」）
function bestRef(save, zid, tier, refN, gn, minSize = 5, refIds = null) {
  const list = refIds ? refIds.map(ids => ({ ids })) : guideList(zid, tier).slice(0, refN);
  let ref = null;
  for (const t of list) {
    const tm = S.fromGuideIds(save, t.ids || [], tier, { minSize });
    if (!tm) continue;
    const r = L.evaluate(tm, zid, tier, gn);
    const v = vOf(r);
    if (!ref || v > ref.v) ref = { ...r, v, team: tm };
  }
  return ref;
}

// 我的队：三条来路，各评 n 场，取最优
function mineBest(save, pool, zid, tier, n, opts = {}) {
  const ST_ = opts.stages || ST;
  const cands = [];
  const build = seed => {
    const g = S.grow(pool, zid, tier, { runs: 30, stages: ST_, maxSize: 6, seed });
    const o = S.swap(g.team, pool, zid, tier, { runs: 40, rounds: 1, stages: ST_ });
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

  if (!opts.noLegend) {
    const legs = S.legendsOf(save, L.zoneOf(zid), { cap: 8 });
    const base5 = pool.slice().sort((a, b) => rankOf(b) - rankOf(a)).slice(0, 5);
    if (legs.length) {
      const tops = legs.map(mon => {
        const r = L.evaluate([mon, ...base5], zid, tier, 30);
        return { mon, w: r.winRate + r.progress / 100 };
      }).sort((a, b) => b.w - a.w).slice(0, 2).map(x => x.mon);
      for (const mon of tops) cands.push({ from: '带传说', team: build([mon]) });
    }
  }
  if (!opts.noGuide) {
    for (const t of guideList(zid, tier).slice(0, 10)) {
      const tm = S.fromGuideIds(save, t.ids || [], tier, { minSize: 3 });
      if (tm) cands.push({ from: '攻略队', team: tm });
    }
  }

  let best = null;
  const all = [];
  for (const x of cands) {
    const r = L.evaluate(x.team, zid, tier, n);
    const v = vOf(r);
    all.push({ from: x.from, win: r.winRate, rounds: r.avgRounds, v });
    if (!best || v > best.v) best = { ...x, r, v };
  }
  return { ...best, all };
}

module.exports = { ST, vOf, rankOf, guideList, bestRef, mineBest, loadSave: _save };
