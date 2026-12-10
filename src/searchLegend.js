// 神兽 / 精英 建队搜索：目标函数 = 胜率（同胜率看回合数）
// 约束（来自 bundle 的 It()/kt()）：
//   - 同种只上一只（含闪/非闪）
//   - 精英战最多 1 只传说/幻兽
'use strict';
const E = require('./engine');
const L = require('./modes/legend');
const SD = require('./shinyDex');

const { DEX, C, MOVES, eff, power, learnable } = E;

function bst(id) {
  const s = DEX[id].stats;
  return s.hp + s.atk + s.def + s.spa + s.spd + s.spe;
}

// 候选池强度 = 种族值和（保留原有攻/守平衡）× 主攻口味系数。
// 口味是 +10% 主攻 / −20% 另一攻的双刃：只乘在总和上会被 −20% 抵消（化石翼龙 1337→1333），
// 所以取它**真正会用的那一攻**（spa>atk 走特攻，否则物攻）的 tasteMul。
// ⚠️ 闪光加成必须先 SD.annotate 打上（地区异色图鉴阶梯）；否则回落 0.1（p000059）。
function poolPow(m) {
  const d = DEX[m.id];
  const side = (d && d.stats.spa > d.stats.atk) ? 'spa' : 'atk';
  const sb = m.shiny ? (m.shinyBonus ?? 0) : 0;
  return bst(m.id) * (1 + sb) * 1.15 ** (m.rank || 0) * (m.level / 100) * E.tasteMul(m.taste, side);
}
function isLegend(id) {
  const d = DEX[id];
  return !!(d && (d.legendary || d.mythical));
}

// 对 BOSS 的粗评分：能打出的最优**期望伤害** × 自身耐久
// ⚠️ 不能只算「威力×克制×本系」：那会把两件事抹平 ——
//   ① 招式是物理还是特殊（打 def 还是 spd）；② 攻击手自己是 atk 高还是 spa 高。
//   实测 94 个「区×档」里，按真实期望伤害排的前 15 攻击手有 **67.5%** 不在旧（威力×克制）前 15 里。
//   例：超甲狂犀 stone-edge 打火焰鸟，旧分 600、真期望 1016（它 atk 443，而 BOSS def 185 < spd 175 不是关键，
//   关键是旧分把 atk/spa 和 def/spd 全忽略了）。
function roughScore(mon, zone, tier) {
  const bId = zone.id;
  const bTypes = DEX[bId]?.types || [];
  const z = bId != null ? L.zoneOf(bId) : null;
  let foe = null;
  if (z) { try { foe = L.makeBoss(z, tier || 0, [], null); } catch (e) { foe = null; } }

  if (foe) {
    const u = E.unit(mon, { hpBoost: 1, rankExp: tier ? E.effRank(mon.rank, tier) : undefined });
    let best = 0;
    for (const [lv, k] of learnable(mon.id)) {
      if (lv > mon.level) continue;
      const M = MOVES[k];
      if (!M || power(k) <= 0) continue;
      if (eff(M.type, DEX[foe.id].types) === 0) continue;
      const v = E.moveScore(u, foe, k);
      if (v > best) best = v;
    }
    // 挨打：BOSS 真正会用的招里，打自己最疼的那一发
    let threat = 0;
    for (const k of foe.mv) threat = Math.max(threat, E.moveScore(foe, u, k));
    return best * (1 + 1 / Math.max(1, threat));
  }

  // 退化路径（没有真实 BOSS 面板时，例如联盟的合成 zone）：只按威力×克制×本系
  const myTypes = DEX[mon.id]?.types || [];
  let best = 0;
  for (const [lv, k] of learnable(mon.id)) {
    if (lv > mon.level) continue;
    const M = MOVES[k];
    if (!M || power(k) <= 0) continue;
    const e = eff(M.type, bTypes);
    if (!e) continue;
    const stab = myTypes.includes(M.type) ? 1.5 : 1;
    best = Math.max(best, power(k) * e * stab);
  }
  let taken = 1;
  for (const t of bTypes) taken *= eff(t, myTypes);
  const bulk = (DEX[mon.id].stats.hp + DEX[mon.id].stats.def + DEX[mon.id].stats.spd) / 3;
  return best * (1 + 1 / Math.max(0.25, taken)) * (0.6 + bulk / 300)
    * (mon.shiny ? 1.1 : 1) * 1.15 ** (mon.rank || 0);
}

// 候选池：默认吃下全部已拥有的宝可梦（不再卡 Lv100 / 前 40）
// 池子 = 「对 BOSS 有克制手段的前 N 名」+「综合强度前 N 名」+「闪光优先」，三路合并
function candidates(save, zone, tier, opts = {}) {
  const limit = opts.limit || 45;
  const minLv = opts.minLv ?? 0;
  // 普通档**不限传说**（游戏里普通神兽区也能带满 6 只传说）。
  // ⚠️ 这里必须用 Infinity：旧版写 99，而下面的出口判的是 `maxLegend === Infinity`，
  //    于是普通档也走进了「剔除传说」的分支 —— 候选池一只传说都没有（超梦 T0 实测 18 只、0 传说）。
  const maxLegend = tier ? (C.ELITE.LEGENDS ?? 1) : Infinity;
  const best = new Map();
  // 闪光 bonus 必须先按地区图鉴阶梯打上，panelPow 才会用对（否则回落 0.1）
  SD.annotate(save, save.mons);
  for (const m of save.mons || []) {
    if (!DEX[m.id] || m.level < minLv) continue;
    const key = m.id;
    const cur = best.get(key);
    const v = poolPow(m);
    if (!cur || v > cur.v) best.set(key, { m, v });
  }
  // 同物种归并（646/64601/64602 只能上一只）：池子里留**最强的那只形态**。
  // 不做这层会有两个后果：① 同一只怪的 3 个形态白占 3 个名额（limit 45 → -6.7%）；
  // ② grow 逐只试加时反复撞 legal 被跳过，浪费时间。
  const all = [];
  {
    const bySp = new Map();
    for (const x of best.values()) {
      const k = speciesOf(x.m.id) ?? 'sp:' + x.m.id;
      const cur = bySp.get(k);
      if (!cur || x.v > cur.v) bySp.set(k, x);
    }
    all.push(...bySp.values());
  }
  const bTypes = zone.types || (DEX[zone.id] && DEX[zone.id].types) || [];

  // 真实 BOSS 面板（有的话）：池子评分必须落到「期望伤害」，否则分不清物理/特殊
  let foe = opts.foe || null;
  if (!foe && zone.id != null) {
    const z = L.zoneOf(zone.id);
    if (z) { try { foe = L.makeBoss(z, tier || 0, [], null); } catch (e) { foe = null; } }
  }

  // 1) 对 BOSS 的克制价值：能打出的最优**期望伤害**（含 def/spd 与 phys/spec）
  //    退化路径（无真实面板）才用 威力×克制×本系
  const edge = m => {
    if (!foe) {
      const my = DEX[m.id].types || [];
      let best = 0;
      for (const [lv, k] of learnable(m.id)) {
        if (lv > m.level) continue;
        const M = MOVES[k];
        if (!M || power(k) <= 0) continue;
        const e = eff(M.type, bTypes);
        if (!e) continue;
        best = Math.max(best, power(k) * e * (my.includes(M.type) ? 1.5 : 1));
      }
      return best;
    }
    const u = E.unit(m, { hpBoost: 1, rankExp: tier ? E.effRank(m.rank, tier) : undefined });
    const ft = DEX[foe.id].types;
    let best = 0;
    for (const [lv, k] of learnable(m.id)) {
      if (lv > m.level) continue;
      const M = MOVES[k];
      if (!M || power(k) <= 0) continue;
      if (eff(M.type, ft) === 0) continue;
      const v = E.moveScore(u, foe, k);
      if (v > best) best = v;
    }
    return best;
  };
  // 2) 挨打：BOSS 真正会用的招里打自己最疼的一发（越低越好）
  const guard = m => {
    if (!foe) {
      const my = DEX[m.id].types || [];
      let worst = 0;
      for (const t of bTypes) worst = Math.max(worst, eff(t, my));
      return worst || 0.25;
    }
    const u = E.unit(m, { hpBoost: 1, rankExp: tier ? E.effRank(m.rank, tier) : undefined });
    let worst = 0;
    for (const k of foe.mv) worst = Math.max(worst, E.moveScore(foe, u, k));
    return worst || 1;
  };

  // ⚠️ 精英档的池子必须在**进通道之前**就把传说剔掉。
  //    旧版是「通道按 45 个名额挑完、最后 filter 掉传说」→ 这档存档里 45 个名额被 16 只传说占了，
  //    剔完只剩 29 个非传说位（-36%）。实测后果：精英各档「攻略 TOP1 的六只」只有 75~79% 还在池里，
  //    只有 18~27% 的场景能凑齐全套最优队 —— 搜索再准也找不到不在池里的怪（tools/coverage.js）。
  const scored = all
    .filter(x => maxLegend === Infinity || !isLegend(x.m.id))
    .map(x => ({
      m: x.m,
      off: edge(x.m),
      g: guard(x.m),
      pow: x.v,
    }));
  const byOff = [...scored].filter(x => x.off > 0).sort((a, b) => (b.off / b.g) - (a.off / a.g));
  const byPow = [...scored].sort((a, b) => b.pow - a.pow);
  // 3) 纯伤害通道：按**期望伤害**取前 N，不看类型、不看 BST、不看挨打
  //    实测：按纯期望伤害前 10 的怪有 43% 进不了池子 —— 高攻但脆的会被「off/g」和「BST」两条通道同时漏掉。
  //    用户提的「高练度逆属性/无克制也可能更好」正是这一类（12% 的区×档里，无克制的最强手期望伤害高于最强克制手）。
  const byDmg = [...scored].filter(x => x.off > 0).sort((a, b) => b.off - a.off);

  const picked = [];
  const seen = new Set();
  const take = x => { if (!seen.has(x.m.id)) { seen.add(x.m.id); picked.push(x.m); } };
  // 0) 闪光优先全部纳入：aura 固定 1，是压低 BOSS 强度的唯一杠杆
  const shinies = scored.filter(x => x.m.shiny).sort((a, b) => b.pow - a.pow);
  for (const x of shinies.slice(0, opts.shinyCap ?? 14)) take(x);
  // 1) 纯伤害通道先占位（高攻但脆的、逆属性但数值高的）—— 必须排在克制通道之前，
  //    否则「闪光 14 + 克制 60%」就已经把 limit 占满，这条通道永远轮不到
  const dmgQuota = opts.dmgQuota ?? Math.max(4, Math.round(limit * 0.2));
  for (const x of byDmg.slice(0, dmgQuota)) take(x);
  // 2) 对 BOSS 的克制价值（期望伤害 ÷ 挨打）
  const half = Math.floor(limit * 0.6);
  for (const x of byOff.slice(0, half)) take(x);
  // 3) 综合强度补足
  for (const x of byPow) { if (picked.length >= limit) break; take(x); }

  // 闪光加成按「地区异色图鉴阶梯」逐只算（不是固定 +10%，见 shinyDex.js）
  SD.annotate(save, picked);
  const non = picked.filter(m => !isLegend(m.id));
  if (maxLegend === Infinity) return picked;      // 普通模式：混着来，不设上限
  return non;                                      // 精英：传说另走路（见 legendsOf / searchElite）
}

// 精英战最多带 ELITE.LEGENDS 只传说 —— 把「我拥有的全部传说」单独列出来
function legendsOf(save, zone, opts = {}) {
  const cap = opts.cap ?? 8;
  const best = new Map();
  SD.annotate(save, save.mons);
  for (const m of save.mons || []) {
    if (!isLegend(m.id) || !DEX[m.id]) continue;
    const v = poolPow(m);
    const cur = best.get(m.id);
    if (!cur || v > cur.v) best.set(m.id, { m, v });
  }
  // 同物种归并：焰白/暗黑/原种酋雷姆只能上一只，cap 名额不该被同一只怪的 3 个形态吃掉
  const bySp = new Map();
  for (const x of best.values()) {
    const k = speciesOf(x.m.id) ?? 'sp:' + x.m.id;
    const cur = bySp.get(k);
    if (!cur || x.v > cur.v) bySp.set(k, x);
  }
  const bTypes = zone.types || (DEX[zone.id] && DEX[zone.id].types) || [];
  const list = [...bySp.values()].map(x => ({ m: x.m, pow: x.v, off: roughScore(x.m, zone, null) }));
  list.sort((a, b) => b.off - a.off || b.pow - a.pow);
  const out = list.slice(0, cap).map(x => x.m);
  SD.annotate(save, out);
  return out;
}


function legendCount(team) { return team.filter(m => isLegend(m.id)).length; }

// 攻略站的一支队 → 我实际能拉出来的那支：id 换成我同 id 的最强个体，凑不齐**不补人**
// （补人会把它变成另一支队，评估出来的分数就不是「攻略那套」了；4 只也能打，游戏允许）。
// 为什么要有这条通道：贪心在零胜区靠 progress 逐步加人，会锁进一个错误的属性搭配，
// 单槽 swap 跳不出去。实测闪电鸟 T3：搜索队 58.2%，而攻略那套（5 只已拥有）100% —— 差 41.8 点。
function fromGuideIds(save, ids, tier, opts = {}) {
  const best = new Map();
  SD.annotate(save, save.mons);
  for (const m of save.mons || []) {
    if (!DEX[m.id]) continue;
    const v = poolPow(m);
    const cur = best.get(m.id);
    if (!cur || v > cur.v) best.set(m.id, { m, v });
  }
  const team = [];
  const seen = new Set();
  for (const id of ids) {
    const b = best.get(id);
    if (!b || seen.has(id)) continue;
    seen.add(id);
    team.push(b.m);
  }
  SD.annotate(save, team);
  if (opts.minSize && team.length < opts.minSize) return null;
  return team.length && legal(team, tier) ? team : null;
}


// 同物种：形态（646/64601/64602）算同一个物种，一队只能上一只（闪光/非闪光同理）
// 游戏原文（bundle 1103661 / 1103809）：
//   Ra = g => FORMS.single(g) || null          // 只有「同一只的换形态」才给归并键
//   rs = g => isMega(g) ? "mega" : (Ra(g.id) || "sp:"+g.id)     // speciesOf
//   Cs = list => 一遍过滤，去掉 species 重复 + TEAM_APART 冲突  // oneSpecies（**没有 tier 参数**）
// ⚠️ 这条与档位无关：普通档也能带满 6 只传说（ELITE.LEGENDS 只管精英），但**同物种仍只能一只**。
//    旧版把去重写在 `if (tier)` 里，普通谢米（天空形态）的推荐就出现了焰白 + 暗黑酋雷姆同队。
// Mega（0.6.01 起）：所有 Mega 共用同一个键 "mega" → 一队只能 1 只，且不能与其原种同队。
function speciesOf(id) {
  const d = DEX[id];
  if (!d) return null;
  if (d.mega) return 'mega';
  return d.single ? (d.baseId ?? id) : null;      // null = 不归并（游戏给的是 "sp:"+id，各自独立）
}

function legal(team, tier) {
  const ids = team.map(m => m.id);
  if (new Set(ids).size !== ids.length) return false;
  // Mega：一队最多 1 只，且不能与其原种同队 —— 这条与档位无关，游戏在普通区也一样
  const megas = team.filter(m => DEX[m.id] && DEX[m.id].mega);
  if (megas.length > 1) return false;
  if (megas.length === 1) {
    const b = DEX[megas[0].id].baseId;
    if (b != null && team.some(m => m.id === b)) return false;
  }
  // 同物种只能一只 —— 与档位无关（见上面 speciesOf 的注释）
  const sp = new Set();
  for (const m of team) {
    const k = speciesOf(m.id);
    if (!k) continue;                              // 无 single 标记的形态各自独立
    if (sp.has(k)) return false;
    sp.add(k);
  }
  if (tier && legendCount(team) > (C.ELITE.LEGENDS ?? 1)) return false;
  // TEAM_APART：Reshiram/Kyurem 等不能同队
  for (const [a, list] of (C.TEAM_APART || [])) {
    if (ids.includes(a) && ids.some(id => list.includes(id))) return false;
  }
  return true;
}

// 评分：胜率 >> 回合数（仅在已胜时才有意义） >> 对 BOSS 的伤害进度（未胜时的爬坡信号）
function score(team, zoneId, tier, runs, opts = {}) {
  if (!team.length) return { v: -1e9, win: 0, rounds: 0, progress: 0 };
  const r = opts.evaluate
    ? opts.evaluate(team, runs)
    : L.evaluate(team, zoneId, tier, runs, { form: opts.form ?? null, atkMul: opts.atkMul, weather: opts.weather ?? null, acc: opts.acc });
  const v = r.winRate >= 100
    ? 1e6 - r.avgRounds * 100
    : r.winRate * 1e4 + (r.progress ?? (r.avgAlive || 0));
  return { v, win: r.winRate, rounds: r.avgRounds, progress: r.progress, alive: r.avgAlive };
}

// 分段评估（successive halving）：stages = [[保留数, 本段新增场次], ...]
//   第一段对全体；之后每段只留下前 N 只、各补若干场（靠 evaluate 的 acc 累加，不重头跑）。
// 为什么不是「跑完 30 再对前 12 重跑 200」：那是 3.9× 的花费换同样的结论，而三段式只要 1.8~1.9×。
// 依据见 tools/evalnoise.js（零胜区/混合区/满胜区三档实测）。
function bestTrial(trials, zoneId, tier, opts) {
  const stages = opts.stages;
  let live = trials.map(t => ({ t, acc: {} }));
  for (const [keep, add] of stages) {
    for (const x of live) x.s = score(x.t.team, zoneId, tier, add, Object.assign({}, opts, { acc: x.acc }));
    live.sort((a, b) => b.s.v - a.s.v);
    if (live.length > keep) live = live.slice(0, keep);
  }
  return live[0];
}

// 贪心加人：每一步加「提升最大」的一只，记录 1..6 只的曲线
function grow(pool, zoneId, tier, opts = {}) {
  const runs = opts.runs || 60;
  const maxSize = opts.maxSize || (C.TEAM_SIZE || 6);
  const staged = opts.stages && !opts.evaluate;   // 联盟的评估器签名不同，分段只走神兽区
  const team = (opts.seed || []).slice(0, maxSize);
  const curve = team.length ? [{ size: team.length, mon: team[team.length - 1], team: [...team], win: null, rounds: null }] : [];
  for (let k = team.length + 1; k <= maxSize; k++) {
    let best = null, bestS = { v: -1e9 };
    if (staged) {
      const trials = [];
      for (const cand of pool) {
        if (team.some(x => x.id === cand.id)) continue;
        const trial = [...team, cand];
        if (!legal(trial, tier)) continue;
        trials.push({ team: trial, mon: cand });
      }
      if (trials.length) {
        const w = bestTrial(trials, zoneId, tier, Object.assign({}, opts, { runs }));
        best = w.t.mon; bestS = w.s;
      }
    } else {
      for (const cand of pool) {
        if (team.some(x => x.id === cand.id)) continue;
        const trial = [...team, cand];
        if (!legal(trial, tier)) continue;
        const s = score(trial, zoneId, tier, runs, opts);
        if (s.v > bestS.v) { bestS = s; best = cand; }
      }
    }
    if (!best) break;
    team.push(best);
    curve.push({ size: team.length, mon: best, team: [...team], ...bestS });
    if (typeof opts.onStep === 'function') opts.onStep(team.length, curve[curve.length - 1]);
  }
  return { team, curve };
}

// 单槽替换：把表现最弱的一槽换掉，直到不再提升
// margin：旧版写死 +5 分，而 40 场时「两个候选差值」的 SE 在 0~50000 分之间 —— 等于任何噪声都收，
//   于是 swap 会在近似并列的候选间随机漂移。stages 模式下改成 2SE(Δ)，并列就不再乱换。
function swap(team, pool, zoneId, tier, opts = {}) {
  const runs = opts.runs || 80;
  let cur = [...team];
  let base = score(cur, zoneId, tier, runs, opts);
  const margin = () => {
    if (!opts.stages) return 5;
    const p = Math.min(0.999, Math.max(0.005, base.win / 100));
    return 2 * Math.SQRT2 * Math.sqrt(p * (1 - p) / runs) * 1e4;
  };
  for (let round = 0; round < (opts.rounds || 2); round++) {
    let improved = false;
    for (let i = 0; i < cur.length; i++) {
      for (const cand of pool) {
        if (cur.some(x => x.id === cand.id)) continue;
        const trial = cur.slice(); trial[i] = cand;
        if (!legal(trial, tier)) continue;
        const s = score(trial, zoneId, tier, runs, opts);
        if (s.v > base.v + margin()) { base = s; cur = trial; improved = true; }
      }
    }
    if (!improved) break;
  }
  return { team: cur, score: base };
}

// 换掉拖后腿的一只：单体强度不到「池里第 8 强」的 80% 就试换，分了不降就换
// （对照 Helper services.js › upgradeTeam；不在地下的神兽区不看 aura，所以更强就是更好）
function upgradeTeam(team, pool, zoneId, tier, opts = {}) {
  const runs = opts.runs || 40;
  const pow = m => poolPow(m);
  const ranked = pool.slice().sort((a, b) => pow(b) - pow(a));
  const th = ranked.length >= 8 ? pow(ranked[7]) : pow(ranked[ranked.length - 1] || { id: 0 });
  let cur = [...team];
  let base = score(cur, zoneId, tier, runs, opts);
  const strong = ranked.slice(0, 8);
  for (let i = 0; i < cur.length; i++) {
    if (!cur[i] || pow(cur[i]) >= th * 0.8) continue;
    for (const c of strong) {
      if (cur.some(x => x.id === c.id)) continue;
      const t2 = cur.slice(); t2[i] = c;
      if (!legal(t2, tier)) continue;
      const s2 = score(t2, zoneId, tier, runs, opts);
      if (s2.v >= base.v) { base = s2; cur = t2; break; }
    }
  }
  return { team: cur, score: base };
}

// 敏感度：逐只移除的胜率损失
function sensitivity(team, zoneId, tier, runs = 120, opts = {}) {
  const ev = opts.evaluate
    ? (t, n) => opts.evaluate(t, n)
    : (t, n) => L.evaluate(t, zoneId, tier, n, { form: opts.form ?? null, atkMul: opts.atkMul, weather: opts.weather ?? null });
  const full = ev(team, runs);
  const out = [];
  for (let i = 0; i < team.length; i++) {
    const rest = team.filter((_, j) => j !== i);
    if (!rest.length) { out.push({ mon: team[i], drop: full.winRate, solo: true }); continue; }
    const r = ev(rest, runs);
    out.push({ mon: team[i], drop: +(full.winRate - r.winRate).toFixed(1), win: r.winRate, rounds: r.avgRounds });
  }
  return { full, byDrop: out.sort((a, b) => b.drop - a.drop) };
}

module.exports = { bst, isLegend, roughScore, candidates, legendsOf, fromGuideIds, legal, score, grow, swap, upgradeTeam, sensitivity, legendCount, speciesOf, shinyDex: SD };
