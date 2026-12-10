// PCG-Sim 战斗引擎
// 规则来源：游戏 bundle 的 CONFIG / MOVES / POKEDEX / TYPE_CHART（直接提取，非二手）
// 公式：伤害 floor((2L/5+2)·威力·攻/防/50)+2 × 本系1.5 × 克制 × 1.06^等级差 × 暴击 × 浮动
'use strict';
const TD = require('./tabledata.js');
// 表级降级：tables.json 缺失/损坏时用 _cache/last-good 的快照，不让整个引擎崩
const T = TD.read('tables');

const DEX = {};
for (const p of T.POKEDEX) DEX[p.id] = p;
const MOVES = T.MOVES;
const TC = T.TYPE_CHART;
const C = T.CONFIG;
// 完整学招表（等级招 + 招式机 + 蛋招 + 进化链继承），从游戏运行时 Game.learnAllOf() 导出：
// POKEDEX.learn 只有等级招（椰蛋树 7 条），拿它选招会系统性选错（少了叶暴风这类高威力招）
const _LA = TD.read('learnall', { required: false });
const LEARNALL = (_LA && _LA.learnAll) || {};   // 拿不到就退回 POKEDEX.learn（见 learnable）

// ---------- 数值常量（全部来自游戏 CONFIG，不硬编码） ----------
const K = {
  accCurve: C.ACC_CURVE || [40, 150, 80],
  critChance: C.CRIT_CHANCE ?? 1 / 24,
  critMult: C.CRIT_MULT ?? 1.5,
  levelGap: C.LEVEL_GAP ?? 1.06,
  typeEffMax: C.TYPE_EFF_MAX ?? 4,
  hpLevelScale: C.HP_LEVEL_SCALE ?? 1.5,
  hpLevelMax: C.HP_LEVEL_MAX ?? 2.5,
  hpBoost: C.HP_BOOST ?? 1.1,
  rankStat: C.RANK_STAT ?? 1.15,
  rankMax: C.RANK_MAX ?? 5,
  shinyBonus: C.SHINY_STAT_BONUS ?? 0.1,
  maxRounds: C.MAX_ROUNDS ?? 200,
  tastes: C.TASTES || { MAX: 25, CAP: .2, LIN: .4, DIS0: .2 },
  powerOverride: C.MOVE_POWER_OVERRIDES || {},
  sigPower: C.SIGNATURE_POWER || {},
  blacklist: new Set(C.MOVE_BLACKLIST || []),
  multiHit: C.MULTI_HIT || {},
  multiHitOdds: C.MULTI_HIT_ODDS || [.35, .35, .15, .15],
};

// ---------- 固定伤害招：这个游戏**没有**这个机制（2026-12-09 证伪，p000061）----------
// 曾经的写法（t000006 上半场）按 Gen5 语义给它们算「等级/半血」等固定伤害 —— **是错的**。
// 游戏的做法在 `CONFIG.MOVE_POWER_OVERRIDES` 里（bundle `qt()`：`if (MOVE_POWER_OVERRIDES[g]!=null) return 它`），
// 把 power=0 的这些招**统一拍成固定威力**：seismic-toss/night-shade 60、super-fang 60、dragon-rage 60、
// sonic-boom 40、psywave 50、endeavor/final-gambit 0（0 = AI 不会选）。伤害公式 `Lt()` 里**没有任何按招式名的分支**。
// ⇒ 它们就是普通招式，走正常威力/本系/克制/暴击/浮动。
// 事故：我们按「半血」算 super-fang，拉达一发 13,389，把 26k 血的精英5 两回合打完 ——
//   配队搜索于是专挑 super-fang 的怪，R@3 全部假达标（12/12 是假的）。

// ---------- 招式威力 / 命中 ----------
const powCache = new Map();
function power(key) {
  if (powCache.has(key)) return powCache.get(key);
  const m = MOVES[key];
  let v = 0;
  if (m) v = K.sigPower?.[key] ?? K.powerOverride[key] ?? m.power ?? 0;
  powCache.set(key, v);
  return v;
}
// 游戏的「有效威力」ue()：多段招按合计威力参与命中与选招评分（伤害仍是单发威力）
function powerSum(key) {
  const mh = K.multiHit[key];
  const b = power(key);
  if (mh == null) return b;
  if (Array.isArray(mh)) return mh.reduce((a, x) => a + x, 0);
  if (mh === '2-5') return b * K.multiHitOdds.reduce((a, o, i) => a + o * (i + 2), 0);
  return b * mh;
}
// 游戏的 minPower()：击杀判定用的最小威力（2-5 段按最少 2 段算，其余同 powerSum）
function powerMin(key) {
  return K.multiHit[key] === '2-5' ? 2 * power(key) : powerSum(key);
}
// 游戏命中曲线：威力越高命中越低（P<=40 恒 100，到 150 威力降到 80）
function accuracy(key) {
  const P = powerSum(key);
  if (P <= 0) return MOVES[key]?.acc ?? 100;
  const [a, b, c] = K.accCurve;
  return 100 - (100 - c) * Math.min(1, Math.max(0, P - a) / (b - a));
}

// ---------- 属性克制 ----------
const effCache = new Map();
function eff(type, types) {
  const key = type + '|' + types.join(',');
  let v = effCache.get(key);
  if (v === undefined) {
    let m = 1;
    for (const t of types) m *= (TC[type]?.[t] ?? 1);
    v = Math.min(K.typeEffMax, m);
    effCache.set(key, v);
  }
  return v;
}

// ---------- 个体数值 ----------
function rankOf(mon) { return Math.min(K.rankMax, Math.max(0, Math.floor(+mon.rank || 0))); }

// 等效 rank（bundle 的 Wt()，0.6.01 精英 rework）：
//   Wt(g) = tier && rank > tier ? tier + (rank - tier) × ELITE.OVER : rank
// 只作用于**我方**在精英战里的面板（`Fe = g.foe ? 0 : zone.elite`，BOSS 的 Fe=0 → Wt 恒等于 rank=tier）。
// 实测（_probe12.js + align.js 250 T2 庞岩怪 R5）：游戏 atk 420，我们 613（+46.0%）
//   = 1.15^5 ÷ 1.15^(2+3×0.1)；R≤tier 的成员两边逐位相同。
function effRank(rank, tier) {
  const r = Math.min(K.rankMax, Math.max(0, Math.floor(+rank || 0)));
  const t = Math.min(K.rankMax, Math.max(0, Math.floor(+tier || 0)));
  if (!t || r <= t) return r;
  return t + (r - t) * (C.ELITE?.OVER ?? 0.1);
}

// 口味：liked 属性按点数加成（前 40% 线性、后 60% 先陡后缓），hated 属性 -20%
function tasteMul(taste, stat) {
  if (!taste) return 1;
  let x = 1;
  const pts = +taste.up?.[stat] || 0;
  if (pts > 0) {
    const r = Math.min(1, pts / K.tastes.MAX);
    x += K.tastes.CAP * (K.tastes.LIN * r + (1 - K.tastes.LIN) * (1 - (1 - r) ** 2));
  }
  if (taste.h === stat) x -= K.tastes.DIS0;
  return x;
}

// 面板属性：floor((floor(2·base·L/100)+5) × 闪光 × 阶 × 口味)
// mon.rankExp：等效 rank 覆盖（精英战里游戏把 rank 压向档位，见 effRank）
// mon.shinyBonus：闪光加成覆盖（按地区异色图鉴阶梯，见 shinyDex.js；不传才退回 K.shinyBonus）
function stats(mon) {
  const base = DEX[mon.id]?.stats;
  if (!base) throw new Error('未知宝可梦 id=' + mon.id);
  const L = mon.level;
  const rk = mon.rankExp != null ? mon.rankExp : rankOf(mon);
  const sb = mon.shinyBonus != null ? mon.shinyBonus : K.shinyBonus;
  const sh = (mon.shiny ? 1 + sb : 1) * (mon.statMult || 1) * K.rankStat ** rk;
  const f = k => Math.floor((Math.floor(2 * base[k] * L / 100) + 5) * sh * tasteMul(mon.taste, k));
  return {
    hp: Math.floor((Math.floor(2 * base.hp * L / 100) + L + 10) * sh),
    atk: f('atk'), def: f('def'), spa: f('spa'), spd: f('spd'), spe: f('spe'),
  };
}

// ---------- 可出战招式 ----------
// 进化后保留前置形态的招式：合并整条进化链的学招表（宝可梦惯例）
const FROM = {};
for (const [f, list] of Object.entries(T.EVOLUTIONS || {})) {
  for (const e of list || []) if (FROM[e.to] == null) FROM[e.to] = +f;
}
const chainCache = new Map();
function chainOf(id) {
  if (chainCache.has(id)) return chainCache.get(id);
  const out = [id];
  let cur = id, guard = 0;
  while (FROM[cur] != null && DEX[FROM[cur]] && guard++ < 3) { cur = FROM[cur]; out.unshift(cur); }
  chainCache.set(id, out);
  return out;
}
const learnCache = new Map();
function learnable(id) {
  if (learnCache.has(id)) return learnCache.get(id);
  const full = LEARNALL[id];
  if (full && full.length) {
    const out2 = full.map(x => [x[0], x[1]]);
    learnCache.set(id, out2);
    return out2;
  }
  const seen = new Set(), out = [];
  for (const step of chainOf(id)) {
    for (const [lv, k] of DEX[step]?.learn || []) {
      if (seen.has(k)) continue;
      seen.add(k);
      out.push([lv, k]);
    }
  }
  learnCache.set(id, out);
  return out;
}
function attackMoves(mon) {
  const ban = new Set(Array.isArray(mon.ban) ? mon.ban : []);
  // ⚠️ 不要放固定伤害招进来：游戏的选招（tn/Js）只挑 power>0 的招，
  //    power=0 的固伤招在实际 AI 里**从不被选**（t000006 实测：放进来后我们全线 100% 胜、游戏 0%）
  const all = learnable(mon.id).filter(([lv, k]) => lv <= mon.level && MOVES[k] && power(k) > 0 && !K.blacklist.has(k));
  const kept = all.filter(([, k]) => !ban.has(k));
  // 若禁到一只攻击招都不剩，游戏会放行（它总得有一招）
  const use = kept.length ? kept : all;
  return use.map(([, k]) => k);
}

// ---------- 单位（带当前血量） ----------
// hpBoost：游戏 maxHp Z() = floor(stats.hp × 等级血量系数 × k() × hpMult)，
//   k() = g.adv?.zone ? 1 : CONFIG.HP_BOOST —— **进神兽区/任何 zone 战斗时不吃玩家 HP_BOOST(1.1)**。
//   早期版本恒乘 1.1，导致我方血量比游戏高 10%（逐发对齐 A 段实测 625 vs 687）。
function unit(mon, extra = {}) {
  // 用合并后的对象算面板：extra 里的 rankExp / statMult / shiny 必须参与（旧版只算 mon，rankExp 会被吞掉）
  const u = { ...mon, ...extra };
  u.st = stats(u);
  const hpMult = u.hpMult || 1;
  const hpBoost = u.hpBoost ?? K.hpBoost;
  u.max = Math.floor(u.st.hp * Math.min(K.hpLevelMax, 1 + K.hpLevelScale * u.level / 100) * hpBoost * hpMult);
  u.hp = u.max;
  u.mv = attackMoves(mon);
  return u;
}

// ---------- 天气 ----------
// 来源：游戏 bundle `a.WEATHER.damageMult(node, type)`：
//   倍率 = node.weatherDamage[type] ?? CONFIG.WEATHER.TYPES[weather].damage[type] ?? 1，再 × 夜间倍率
// 战斗层面（field）生效，攻守双方**同享**，没有任何「持有者加成」。
// ⚠️ CONFIG.WEATHER_BOOST(1.2) 是 **Raid 专属**（bundle 1124945：只在 raid 节点里把 BOSS 自身属性 ×1.2），
//    神兽区不吃。旧版把它套到 legend 上，导致天气区 BOSS 单发高 ~20%（2026-12-07 逐发对齐实测闪电鸟 storm）。
const wCache = new Map();
function weatherMap(weather) {
  let m = wCache.get(weather);
  if (m) return m;
  const t = C.WEATHER && C.WEATHER.TYPES && C.WEATHER.TYPES[weather];
  m = Object.assign({}, (t && t.damage) || {});
  wCache.set(weather, m);
  return m;
}
function wMul(map, type) { return (map && map[type]) || 1; }

// ---------- 伤害 ----------
// 攻/防面板（游戏 Es() 的 ht/vt）：物理取 atk/def，特殊取 spa/spd，再乘状态面板乘子（Js()）
// 注意 foul-play（欺诈）游戏里**没有**特殊处理 —— 走 Es() 的通用分支，用**攻击者**的攻击面板。
// （早期版本按「被打者的攻击」算，是把一局里两次不同攻击者的伤害误当同一只，2026-12-07 用逐发对齐工具证伪）
function atkDef(a, d, key) {
  const M = MOVES[key];
  const phys = M.cat === 'phys';
  return {
    phys,
    atk: phys ? a.st.atk * statMul(a, 'atk') : a.st.spa * statMul(a, 'spa'),
    def: Math.max(1, (phys ? d.st.def * statMul(d, 'def') : d.st.spd * statMul(d, 'spd'))),
  };
}

function rawDamage(a, d, key, e, crit, roll, P, out) {
  const M = MOVES[key];
  const P0 = P ?? power(key);
  const { phys, atk, def } = atkDef(a, d, key);
  const base = (2 * a.level / 5 + 2) * P0 * atk / def / 50 + 2;
  // 挣扎(struggle)在游戏里是 typeless：不吃本系加成、克制恒为 1（Kn 里 W.typeless ? 1 : …）
  const stab = key === 'struggle' ? 1 : (DEX[a.id].types.includes(M.type) ? 1.5 : 1);
  const gap = K.levelGap ** (a.level - d.level);
  const wx = wMul(a.wx ?? d.wx, M.type);
  if (out) { out.atk = atk; out.def = def; out.crit = crit; out.roll = roll; out.base = base; out.stab = stab; out.wx = wx; out.gap = gap; }
  return Math.max(1, Math.floor(base * stab * e * gap * crit * roll * wx));
}

function rollCrit() { return Math.random() < K.critChance ? K.critMult : 1; }
function rollSpread() { return .85 + Math.random() * .15; }

// 多段招：每段独立暴击/浮动，命中到 KO 为止
function strikeDamage(a, d, key, e, out) {
  const mh = K.multiHit[key];
  if (mh == null) return rawDamage(a, d, key, e, rollCrit(), rollSpread(), undefined, out);
  if (out) out.segs = [];
  let hits = 1;
  if (mh === '2-5') {
    const r = Math.random(); let acc = 0;
    for (let i = 0; i < 4; i++) { acc += K.multiHitOdds[i]; if (r < acc) { hits = 2 + i; break; } }
  } else if (Array.isArray(mh)) {
    let sum = 0;
    for (const P of mh) {
      if (d.hp - sum <= 0) break;
      const o = out ? {} : undefined;
      sum += rawDamage(a, d, key, e, rollCrit(), rollSpread(), P, o);
      if (o) out.segs.push(o);
    }
    if (out && out.segs.length) { const s0 = out.segs[0]; out.atk = s0.atk; out.def = s0.def; out.crit = 1; out.roll = 1; }
    return sum;
  } else hits = mh;
  let sum = 0;
  for (let i = 0; i < hits; i++) {
    if (d.hp - sum <= 0) break;
    const o = out ? {} : undefined;
    sum += rawDamage(a, d, key, e, rollCrit(), rollSpread(), undefined, o);
    if (o) out.segs.push(o);
  }
  if (out && out.segs.length) { const s0 = out.segs[0]; out.atk = s0.atk; out.def = s0.def; out.crit = 1; out.roll = 1; }
  return sum;
}

// ---------- 选招：对单体的期望伤害评分（游戏 tn()） ----------
function moveScore(a, d, key) {
  const M = MOVES[key];
  const { atk, def } = atkDef(a, d, key);
  // 游戏 tn() 的 Rs：命中 × 本系 × 天气（天气进评分，不只进伤害）
  const score0 = accuracy(key) / 100 * (DEX[a.id].types.includes(M.type) ? 1.5 : 1) * wMul(a.wx ?? d.wx, M.type);
  const base = (2 * a.level / 5 + 2) * powerSum(key) * atk / def / 50 + 2;
  return base * score0 * eff(M.type, DEX[d.id].types);
}
function bestMove(a, d) {
  let best = null, bv = 0;
  for (const key of a.mv) {
    const v = moveScore(a, d, key);
    if (v > bv) { bv = v; best = key; }
  }
  return best;
}
// tn() 的多目标版：爆发（AoE）时游戏对所有存活目标求和评分后再挑一招
function bestMoveVs(a, targets) {
  let best = null, bv = 0;
  for (const key of a.mv) {
    let v = 0;
    for (const d of targets) v += moveScore(a, d, key);
    if (v > bv) { bv = v; best = key; }
  }
  return best;
}

// ---------- 状态效果 ----------
// 招式→状态映射：游戏里是硬编码表（MOVES 里没有此字段），数值取自 bundle 的 ST 表
const STATUS_TABLE = {
  ember: ['burn', 10], 'fire-punch': ['burn', 10], flamethrower: ['burn', 10], 'fire-blast': ['burn', 10], 'flame-wheel': ['burn', 10],
  'sacred-fire': ['burn', 50], 'fire-fang': ['burn', 10], 'lava-plume': ['burn', 30], 'heat-wave': ['burn', 10], 'flare-blitz': ['burn', 10],
  'blaze-kick': ['burn', 10], inferno: ['burn', 100], 'will-o-wisp': ['burn', 85], scald: ['burn', 30], 'searing-shot': ['burn', 30],
  'scorching-sands': ['burn', 30], 'ice-burn': ['burn', 30], 'blue-flare': ['burn', 20], 'sandsear-storm': ['burn', 20],
  'thunder-fang': ['paralysis', 10], discharge: ['paralysis', 30], nuzzle: ['paralysis', 100], bounce: ['paralysis', 30],
  'dragon-breath': ['paralysis', 30], 'thunder-shock': ['paralysis', 10], 'thunder-punch': ['paralysis', 10], thunderbolt: ['paralysis', 10],
  thunder: ['paralysis', 30], spark: ['paralysis', 30], 'zap-cannon': ['paralysis', 100], 'body-slam': ['paralysis', 30], lick: ['paralysis', 30],
  'stun-spore': ['paralysis', 75], 'thunder-wave': ['paralysis', 100], glare: ['paralysis', 75], 'freeze-shock': ['paralysis', 30],
  'bolt-strike': ['paralysis', 20], 'force-palm': ['paralysis', 30], 'wildbolt-storm': ['paralysis', 20],
  'poison-jab': ['poison', 30], 'poison-fang': ['poison', 50], 'cross-poison': ['poison', 10], 'gunk-shot': ['poison', 30],
  'sludge-wave': ['poison', 10], 'poison-tail': ['poison', 10], toxic: ['poison', 90], 'poison-sting': ['poison', 30], sludge: ['poison', 30],
  'sludge-bomb': ['poison', 30], smog: ['poison', 40], twineedle: ['poison', 20], 'poison-powder': ['poison', 75], 'poison-gas': ['poison', 55],
  'ice-fang': ['freeze', 10], 'freeze-dry': ['freeze', 10], 'ice-beam': ['freeze', 10], 'ice-punch': ['freeze', 10],
  blizzard: ['freeze', 10], 'powder-snow': ['freeze', 10],
  'dynamic-punch': ['confusion', 100], hurricane: ['confusion', 30], 'water-pulse': ['confusion', 20], confusion: ['confusion', 10],
  psybeam: ['confusion', 10], 'dizzy-punch': ['confusion', 20], 'confuse-ray': ['confusion', 100], supersonic: ['confusion', 55],
  'sweet-kiss': ['confusion', 75], chatter: ['confusion', 100], 'rock-climb': ['confusion', 20], 'signal-beam': ['confusion', 10],
  'axe-kick': ['confusion', 30],
  'sleep-powder': ['sleep', 75], spore: ['sleep', 100], hypnosis: ['sleep', 60], sing: ['sleep', 55], 'lovely-kiss': ['sleep', 75],
  'relic-song': ['sleep', 10], 'tri-attack': ['tri', 20],
};
// 免疫：这些属性的宝可梦不会中该状态
const IMMUNITY = { burn: ['fire'], poison: ['poison', 'steel'], freeze: ['ice'], paralysis: [], sleep: [], confusion: [] };
// 必中状态的招（不受 30%/50% 上限约束）
const ALWAYS = new Set(['spore', 'sacred-fire', 'nuzzle', 'zap-cannon', 'inferno', 'dynamic-punch']);

const SFX = C.STATUS_FX || { STAT: {}, DOT_TURNS: 5, PARA_TURNS: 3 };
const BS = C.BOSS_STATUS || { HURT: 60, DOT_TURNS: 4, LOCK_MAX: 2, LOCK_CD: 2 };
const FULL_PARA = C.FULL_PARA_CHANCE ?? .25;
const THAW = C.THAW_CHANCE ?? .2;
const CONF_SELF = C.CONFUSION_SELF_HIT ?? .33;

// 状态对属性的修正（灼伤攻×.75 / 中毒特攻×.75 / 睡眠防×.75 / 冰冻特防×.75）
function statMul(u, stat) {
  const fx = SFX.STAT?.[u.status];
  return fx && fx[0] === stat ? fx[1] : 1;
}
// 速度：麻痹 ÷4
function speedOf(u) { return u.status === 'paralysis' ? Math.floor(u.st.spe / 4) : u.st.spe; }

// 状态施加概率上限（游戏里硬编码 oa={status:75,damaging:30,signature:75}，CONFIG 里没有）
// 游戏 STATUS_CHANCE：伤害招附状态上限 30，纯状态招 50（signature 类 75）
const STATUS_CAP = { status: 50, damaging: 30, signature: 75 };
function statusChance(key) {
  const st = STATUS_TABLE[key];
  if (!st) return 0;
  const cap = ALWAYS.has(key) ? STATUS_CAP.signature : (power(key) > 0 ? STATUS_CAP.damaging : STATUS_CAP.status);
  return Math.min(st[1], cap) / 100;
}
function canGet(u, name) {
  if (name === 'confusion') return !u.confused;
  if (u.status) return false;
  if (name === 'sleep' && (u.sleepCd || 0) > 0) return false;          // 刚睡醒的休憩期
  if ((name === 'sleep' || name === 'freeze') && (u.lockCd || 0) > 0) return false;  // 刚挣脱的冷却
  return !(IMMUNITY[name] || []).some(t => DEX[u.id].types.includes(t));
}
function applyStatus(u, name) {
  if (name === 'confusion') { u.confused = 2 + Math.floor(Math.random() * 4); return; }
  u.status = name;
  if (name === 'sleep') u.sleep = 1 + Math.floor(Math.random() * 3);
  u.bit = 0; u.lost = 0;
}
function tryInflict(att, def, key) {
  const st = STATUS_TABLE[key];
  if (!st) return;
  const name = st[0] === 'tri' ? ['burn', 'paralysis', 'freeze'][Math.floor(Math.random() * 3)] : st[0];
  if (!canGet(def, name)) return;
  if (Math.random() >= statusChance(key)) return;
  applyStatus(def, name);
}

// 回合开始：能不能动。返回 { skip, end, hurt }
function statusGate(u, isBoss) {
  if ((u.status === 'sleep' || u.status === 'freeze') && isBoss && u.stCap != null) {
    const lost = u.lost || 0;
    if (lost < Math.min(BS.LOCK_MAX, u.stCap) && (u.status === 'sleep' ? lost < u.sleep : Math.random() >= THAW)) {
      u.lost = lost + 1; return { skip: true };
    }
    const was = u.status; clearStatus(u);
    u.lockCd = (BS.LOCK_CD || 0) + 1;   // 醒来/解冻后的冷却：这期间塞不回去
    return { end: was };
  }
  if (u.status === 'sleep') {
    if (u.sleep > 0) { u.sleep--; return { skip: true }; }
    delete u.status; delete u.sleep; return { end: 'sleep' };
  }
  if (u.status === 'freeze') {
    if (Math.random() >= THAW) return { skip: true };
    delete u.status; return { end: 'freeze' };
  }
  if (u.status === 'paralysis') {
    u.bit = (u.bit || 0) + 1;
    if (Math.random() < FULL_PARA) return { skip: true };
  }
  if (u.confused) {
    if (--u.confused <= 0) { delete u.confused; return { end: 'confusion' }; }
    if (Math.random() < CONF_SELF) {
      const dmg = Math.max(1, Math.floor((2 * u.level / 5 + 2) * 40 * u.st.atk / u.st.def / 50 + 2));
      u.hp -= dmg;
      return { skip: true, hurt: dmg };
    }
  }
  return {};
}
function clearStatus(u) { delete u.status; delete u.sleep; delete u.lost; delete u.stCap; }

// 回合结束：灼伤/中毒扣血、麻痹到期解除
function dotTick(u, isBoss) {
  if (u.status === 'paralysis') {
    const lim = u.stCap ?? SFX.PARA_TURNS;
    if (!lim || (u.bit || 0) < lim) return 0;
    delete u.status; delete u.bit; return 0;
  }
  if (u.status !== 'burn' && u.status !== 'poison') return 0;
  const div = isBoss ? (BS.HURT ?? 60) : 8;
  const dmg = Math.max(1, Math.floor(u.max / div));
  u.hp -= dmg;
  const lim = isBoss ? BS.DOT_TURNS : SFX.DOT_TURNS;
  u.bit = (u.bit || 0) + 1;
  if (lim && u.bit >= lim && u.hp > 0) { delete u.status; delete u.bit; }
  return dmg;
}

// ---------- 一场 Nv1（地下通道/糖果工厂的形态） ----------
// allies 原地扣血；foe 是单个敌人；返回 true 表示赢
function fightTeam(allies, foe, opts = {}) {
  const maxRounds = opts.maxRounds ?? K.maxRounds;
  const foeBoss = opts.foeBoss ?? false;
  const alive = () => allies.filter(u => u.hp > 0);
  for (let round = 0; round < maxRounds; round++) {
    if (foe.hp <= 0) return true;
    const a = alive()[0];
    if (!a) return false;
    const sa = speedOf(a), sf = speedOf(foe);
    const first = sa === sf ? (Math.random() < .5 ? a : foe) : (sa > sf ? a : foe);
    const second = first === a ? foe : a;
    for (const [att, def] of [[first, second], [second, first]]) {
      if (att.hp <= 0 || def.hp <= 0) continue;
      // 状态判定：不能动就跳过
      const gate = statusGate(att, att === foe ? foeBoss : false);
      if (gate.skip) continue;
      const key = bestMove(att, def);
      if (!key) continue;
      if (Math.random() * 100 > accuracy(key)) continue;
      const e = eff(MOVES[key].type, DEX[def.id].types);
      if (e === 0) continue;
      def.hp -= strikeDamage(att, def, key, e);
      if (def.hp > 0) tryInflict(att, def, key);
    }
    // 回合结束：双方 DOT
    dotTick(a, false);
    dotTick(foe, foeBoss);
  }
  return foe.hp <= 0;
}

module.exports = { DEX, MOVES, TC, C, K, power, powerSum, powerMin, accuracy, eff, stats, unit, rawDamage, strikeDamage, bestMove, bestMoveVs, moveScore, fightTeam, rankOf, effRank, attackMoves, learnable,
  weatherMap, wMul,
  statusGate, dotTick, tryInflict, statMul, tasteMul, speedOf, STATUS_TABLE, IMMUNITY,
  statusChance, canGet, applyStatus, clearStatus };
