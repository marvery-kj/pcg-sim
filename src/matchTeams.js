// 练度匹配：把攻略站的 top10 阵容对上「我当前存档实际拥有的宝可梦」
// 纯函数、零依赖 —— Node 工具和单文件网页共用同一份逻辑
//
// 内部统一阵容形状：{ rank, winRate, avgTurns, label, ids:[6], mb:[{s,r,p,st}] }
//   s  闪光 1/0    r  R 阶    p  口味加成点数    st  加成属性（atk/def/spa/spd/spe；无口味为 null）
'use strict';

const FLAVOR = { 辣: 'atk', 涩: 'def', 干: 'spa', 苦: 'spd', 甜: 'spe' };
const FLAVOR_IDX = { atk: 1, def: 2, spa: 3, spd: 4, spe: 5 };

function flavorOf(lbl) {
  for (const ch of (lbl || '')) if (FLAVOR[ch]) return FLAVOR[ch];
  return null;
}

// guide-teams-all.json 的一条队伍 → 内部形状
function fromGuide(t) {
  return {
    rank: t.rank, winRate: t.winRate, avgTurns: t.avgTurns, label: t.tierLabel,
    ids: t.ids, namesZh: t.namesZh,
    mb: (t.monBuilds || []).map(b => {
      const st = flavorOf(b.lbl);
      return { s: b.s ? 1 : 0, r: +(b.r || 0), p: +(b.pct || 0), st };
    }),
  };
}

// 紧凑数组 [wr, at, labelIdx, [ids], [[s,r,p,statIdx]...]] → 内部形状
function fromCompact(a, labels, names) {
  return {
    rank: 0, winRate: a[0], avgTurns: a[1], label: labels[a[2]],
    ids: a[3], namesZh: names || null,
    mb: a[4].map(x => ({ s: x[0], r: x[1], p: x[2], st: x[3] ? Object.keys(FLAVOR_IDX).find(k => FLAVOR_IDX[k] === x[3]) : null })),
  };
}

function rankOf(mon) { return Math.min(5, Math.max(0, Math.floor(+(mon && mon.rank) || 0))); }
function tastePts(mon, stat) {
  const up = mon && mon.taste && mon.taste.up;
  return (up && stat) ? (+up[stat] || 0) : 0;
}

// 存档 → id → 该物种全部个体
function buildIndex(save) {
  const idx = new Map();
  for (const m of (save && save.mons) || []) {
    if (!idx.has(m.id)) idx.set(m.id, []);
    idx.get(m.id).push(m);
  }
  for (const l of idx.values()) l.sort((a, b) => (b.level - a.level) || ((b.shiny ? 1 : 0) - (a.shiny ? 1 : 0)));
  return idx;
}

// 一个槽位能否满足 → 返回最省练度的个体
function fitSlot(list, want, minLv) {
  if (!list || !list.length) return null;
  let best = null;
  for (const m of list) {
    if ((m.level || 0) < minLv) continue;
    if (want.s && !m.shiny) continue;
    const r = rankOf(m);
    if (r < want.r) continue;
    if (want.p > 0 && tastePts(m, want.st) + 1e-6 < want.p) continue;
    const over = (want.s ? 0 : (m.shiny ? 1 : 0)) + (r - want.r)
      + (want.p > 0 ? Math.max(0, tastePts(m, want.st) - want.p) / 20 : 0);
    if (!best || over < best.over) best = { mon: m, over };
  }
  return best;
}

// 一套阵容：能不能凑（凑不出时给出每只的原因）
function checkTeam(t, idx, minLv) {
  const picks = [], miss = [];
  let overScore = 0, overCount = 0;
  for (let i = 0; i < t.ids.length; i++) {
    const s = t.mb[i] || { s: 0, r: 0, p: 0, st: null };
    const f = fitSlot(idx.get(t.ids[i]), s, minLv);
    if (!f) {
      const list = idx.get(t.ids[i]);
      let why;
      if (!list) why = '没有这只';
      else if (!list.some(m => (m.level || 0) >= minLv)) why = '等级不足 Lv' + minLv;
      else if (s.s && !list.some(m => m.shiny && (m.level || 0) >= minLv)) why = '缺闪光';
      else if (s.r && !list.some(m => rankOf(m) >= s.r)) why = 'R' + s.r + ' 不足';
      else why = '口味不足';
      miss.push({ id: t.ids[i], why });
    } else {
      picks.push(f.mon);
      overScore += f.over;
      if (f.over >= 1) overCount++;
    }
  }
  return { ok: miss.length === 0, picks, miss, overScore: +overScore.toFixed(2), overCount };
}

const fp = t => t.ids.slice().sort((a, b) => a - b).join(',');

/**
 * 给一组攻略阵容挑备选
 * @param teams 内部形状的阵容数组（已按难度筛好）
 * @param idx   buildIndex(save)
 * @param opts  { minLv=100, limit=5 }
 * @returns { ok:[...], near:[...], total, totalFull }
 */
function matchTeams(teams, idx, opts) {
  opts = opts || {};
  const minLv = opts.minLv ?? 100;
  const limit = opts.limit ?? 5;
  const full = [], near = [], seen = new Set();
  for (const t of teams) {
    const k = fp(t);
    if (seen.has(k)) continue;          // 同物种组合只留攻略排名最前的那条
    seen.add(k);
    const r = checkTeam(t, idx, minLv);
    const row = Object.assign({}, t, {
      picks: r.picks, miss: r.miss, ok: r.ok, overScore: r.overScore, overCount: r.overCount,
    });
    (r.ok ? full : near).push(row);
  }
  // 能凑：先攻略胜率，再回合，再「练度超额越少越好」
  full.sort((a, b) => (b.winRate - a.winRate) || (a.avgTurns - b.avgTurns) || (a.overScore - b.overScore));
  near.sort((a, b) => (a.miss.length - b.miss.length) || (b.winRate - a.winRate));
  return { ok: full.slice(0, limit), near: near.slice(0, limit), total: teams.length, totalFull: full.length };
}

module.exports = { FLAVOR, FLAVOR_IDX, flavorOf, fromGuide, fromCompact, buildIndex, fitSlot, checkTeam, matchTeams, rankOf, tastePts };
