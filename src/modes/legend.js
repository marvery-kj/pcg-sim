// 神兽挑战（Zone Légendaire）+ 精英 I–V
// 规则来源：游戏 bundle 的 LegendZones / gn() / ao() / ba() / $s() / ht()
//   - 6v1：我方 6 只轮替上场，BOSS 单只
//   - BOSS 血量 = 面板max × 4.5（满队 1+0.7×5）× hpPower
//   - 普通区：hpPower = zone.hp × aura ，power = zone.power × aura²
//   - 精英：hpPower = zone.hp × ELITE.HP[tier] ，power = zone.power × ELITE.POWER[tier] × clamp(ELITE_P[id],0.4,2.2)
//   - rage：我方对 BOSS 造成伤害 → rage+1，满 8 → 清空并对全队各打一发（×BURST），平时 BOSS 反击一次（×COUNTER）
//   - 状态：睡眠/冰冻/麻痹按 STATUS_RESIST 递减 + 精英 RESIST 衰减；FADE 决定控制回合上限
'use strict';
const E = require('../engine');
const { DEX, C, MOVES, eff, power, accuracy, rawDamage, strikeDamage, bestMove, attackMoves, learnable, speedOf, statMul } = E;

const TD = require('../tabledata.js');
const FORMS = TD.read('forms', { required: false }) || [];
const _LG = TD.read('legends', { required: false }) || {};
const ZONES = _LG.ZONES || [];
const ELITE_P = _LG.ELITE_P || {};
// 游戏运行时导出的「每区对手形态 + 血量/攻击旋钮」（tools/dump-forms.js）：
// 直接照抄 LegendZones.foe / eliteFoe / knobs() / eliteKnobs()，多形态（386→38601 等）不再靠猜
const _ZK = TD.read('zoneknobs', { required: false });
const ZONE_KN = (_ZK && _ZK.zones) || {};   // 缺了就走下面的旧旋钮算法

const LZ = C.LEGEND_ZONE;
const EL = C.ELITE;
const BS = C.BOSS_STATUS;
const SR = C.STATUS_RESIST;
const TEAM = C.TEAM_SIZE ?? 6;

// ---------- 形态注册：把 forms 的 stats/types/专属招并入 DEX ----------
// 0.6.01 起 Mega 是**独立 dex 条目 + 由原种进化而来**（不是战斗内变身），所以 mega 面板已经在 POKEDEX 里；
// 这里只补「关系字段」：baseId（回推原种）、mega 标记、**single（同物种归并）**。
// `single` 对应游戏 `FORMS.single(id)` —— `speciesOf` 就是用它做「一队同物种只能一只」的键。
//   有 single 的（64601/64602 酋雷姆、47903 洛托姆、38601 代欧奇希斯、49201 谢米天空…）算同一只；
//   没 single 的（35101 飘浮泡泡阳光形态等）各自独立，游戏允许同队。
// 面板以 POKEDEX 为准，不被 forms 覆盖。
for (const f of FORMS) {
  const cur = DEX[f.id];
  if (cur) {
    if (cur.baseId == null) cur.baseId = f.base;
    if (f.mega) cur.mega = 1;
    if (f.single) cur.single = 1;
    if (f.form && !cur.form) cur.form = f.form;
    continue;
  }
  const base = DEX[f.base];
  if (!base) continue;
  DEX[f.id] = {
    ...base,
    id: f.id,
    baseId: f.base,
    mega: f.mega ? 1 : 0,
    single: f.single ? 1 : 0,
    form: f.form || null,
    name: f.form ? `${base.name} (${f.form})` : base.name,
    types: f.types || base.types,
    stats: f.stats || base.stats,
    learn: [...(base.learn || []), ...(f.moves || []).map(k => [1, k]), ...(f.move ? [[1, f.move]] : [])],
  };
}

const ZONE_MAP = new Map(ZONES.map(z => [z.id, z]));
const zoneOf = id => ZONE_MAP.get(id) || null;

// ---------- 光环（普通区随队伍强度提升 BOSS） ----------
function auraOf(team) {
  const A = LZ.AURA ?? 0;
  if (!A || !team.length) return 1;
  const rankStat = C.UNDERGROUND?.RANK_STAT ?? 1.15;
  const maxLv = 100;
  const avg = team.reduce((s, m) => s + (m.shiny ? 1
    : Math.max(1, Math.min(m.level, maxLv) / maxLv * rankStat ** (m.rank || 0))), 0) / team.length;
  return avg ** A;
}

// ---------- BOSS 参数 ----------
// 普通区 hp/power 来自 zone.hp / zone.power（缺省 LEGEND_ZONE.HP/POWER）
// 形态（Deoxys 四种 / Kyurem 黑白 / Shaymin 天空 / Genesect 模块）用 zone.formKnobs 覆写
// 精英按 ELITE 档位放大；ELITE_P 是按宝可梦的难度系数
function knobs(zone, tier, team, formId, atkMul) {
  const am = atkMul == null ? 1 : atkMul;
  // 有游戏导出值就直接用（已含 formKnobs 与 ELITE_P 系数），不再自己算
  const gz = ZONE_KN[zone.id];
  if (gz) {
    if (!tier) {
      const aura = auraOf(team);
      return { hp: (gz.normal?.hp ?? LZ.HP) * aura, power: (gz.normal?.power ?? LZ.POWER) * aura ** 2 * am, aura, elite: false };
    }
    const kn = gz.elite?.[tier] || gz.normal || {};
    return { hp: kn.hp ?? LZ.HP, power: (kn.power ?? LZ.POWER) * am, aura: 1, elite: true, coef: 1 };
  }
  const fk = (formId != null && zone.formKnobs?.[formId]) || {};
  const baseHp = fk.hp ?? zone.hp ?? LZ.HP;
  const basePower = fk.power ?? zone.power ?? LZ.POWER;
  if (!tier) {
    const aura = auraOf(team);
    return {
      hp: baseHp * aura,
      power: basePower * aura ** 2 * am,
      aura,
      elite: false,
    };
  }
  const idx = ELITE_P[formId ?? zone.id] ?? ELITE_P[zone.id] ?? 1;
  const coef = Math.min(2.2, Math.max(0.4, idx));
  return {
    hp: baseHp * (EL.HP[tier] ?? 1),
    power: basePower * (EL.POWER[tier] ?? 1) * coef * am,
    aura: 1,
    elite: true,
    coef,
  };
}

const HURT_OF = tier => (tier ? (EL.HURT[tier] ?? BS.HURT) : BS.HURT);

// ---------- BOSS 单位 ----------
function makeBoss(zone, tier, team, formId, atkMul, weather) {
  const gz = ZONE_KN[zone.id];
  // 游戏 static 战打的是 zone.foe / LegendZones.eliteFoe(zone)：多形态区（386 代欧奇希斯）按形态，不是 base
  const form = formId ?? (gz ? (tier ? gz.eliteFoe : gz.foe) : null) ?? zone.id;
  const k = knobs(zone, tier, team, form, atkMul);
  const mon = { id: form, level: zone.level ?? 100, foe: true, rank: tier || 0 };
  // 精英档 BOSS：`qe.rank = qe.elite = tier`（bundle 1214927），面板走 bs() 的 RANK_STAT^Wt；
  // 而 Wt 对 foe 恒返回自身 rank（Fe = g.foe ? 0 → 短路），所以 **BOSS 不吃 ELITE.OVER**，
  // 就是 ×1.15^tier。实测：凤王 T2 atk 350 = 265×1.15²，T2 血量 29261 vs 游戏 29247。别再套第二层。
  // 进 zone 战斗时游戏不吃 HP_BOOST（Z() 的 k()），所以这里 hpBoost:1，再乘 BOSS 自己的 hpMult
  const base = E.unit(mon, { hpBoost: 1 });
  const hpMult = (1 + (C.ENEMY_HP_PER_ALLY ?? 0) * (TEAM - 1)) * k.hp;
  base.max = Math.floor(base.max * hpMult);
  base.hp = base.max;
  // 精英档：游戏只做 rank=tier → 全属性 ×1.15^tier（实测亚克诺姆 T3 atk 387 = 255×1.15^3）。
  // 旧版还额外乘了 1.15^(-0.5·tier) 这个手调系数（p000010 的「p=0.5」），
  // 是拿自研引擎凑出来的近似；游戏裁判接入后证实它把 BOSS 攻击压低了 19%（T3）~33%（T5），已删除。
  // BOSS 不建模回复招：游戏里 BOSS 的选招是 As()/Fn()，只挑威力>0 的招，
  // recover/roost/rest 永远不会被选中。拿游戏本体回放验证过（超梦普通档 10 回合，BOSS 回血合计 0）。
  // 旧模型按「掉半血自愈 2 次」白送 BOSS 一整条血（超梦 17.6k→35k，回合数翻倍），已删。
  // 游戏 Ps()：状态招只能从「威力<=0」的招里挑，所以要把完整招式表留一份
  base.mvAll = E.learnable(form).filter(([lv]) => lv <= (zone.level ?? 100)).map(([, k]) => k);
  base.rage = 0;
  base.rageMax = LZ.RAGE ?? 8;
  base.boss = true;
  base.elite = tier || 0;
  base.power = k.power;
  base.hurt = HURT_OF(tier);
  base.knobs = k;
  // 天气：战场级字段倍率，攻守同享（Raid 专属的 WEATHER_BOOST 不适用于神兽区）
  // 天气：默认取 zone 自带（zoneknobs 静态值）；opts/参数给了就用它 ——
  // 游戏侧天气是按时间槽掷的（WEATHER.current(node)），zone 没写天气时两边就不是同一个天气（t000038）。
  const wxKey = weather ?? zone.weather ?? null;
  base.wx = wxKey ? E.weatherMap(wxKey) : null;
  base.wxKey = wxKey || null;
  return base;
}

// ---------- BOSS 招式选择（照游戏 ms() / Nn() / tn()） ----------
// ⚠️ 排序/比较一律用**有效威力**（游戏 p.movePower = 多段合计），不是 base power。
//    拿 base power 排会把 icicle-spear(25×2-5→77.5) 排到底部，取中位时选成 air-slash —— 闪电鸟 T5 实测 293 发对 0 发。
// ms()：反击用 —— 只从**本系**且**不免疫**的招里挑，按有效威力升序取「下中位」；一个都没有 → 退回 Nn()
// Nn()：不吃本系加成、排除 tn() 已选的主招、不免疫，取有效威力最大
// tn()：期望伤害最高（engine.bestMove）
function midStab(boss, target) {
  const my = DEX[boss.id].types;
  const tt = DEX[target.id].types;
  const list = [...new Set(learnable(boss.id)
    .filter(([lv, k]) => lv <= boss.level && MOVES[k] && power(k) > 0 && !E.K.blacklist.has(k)
      && my.includes(MOVES[k].type) && eff(MOVES[k].type, tt) !== 0)
    .map(([, k]) => k))]
    .sort((a, b) => E.powerSum(a) - E.powerSum(b));
  if (!list.length) return bigOff(boss, target);
  return list[(list.length - 1) >> 1];
}
// Nn()：排除「主招」、不免疫、不吃本系 → 有效威力最大（有非本系可用就优先非本系）
function bigOff(boss, target) {
  const tt = DEX[target.id].types;
  const my = DEX[boss.id].types;
  const main = bestMove(boss, target);
  const keys = [...new Set(learnable(boss.id)
    .filter(([lv, k]) => lv <= boss.level && MOVES[k] && power(k) > 0 && !E.K.blacklist.has(k)
      && k !== main && eff(MOVES[k].type, tt) !== 0)
    .map(([, k]) => k))];
  const off = keys.filter(k => !my.includes(MOVES[k].type));
  const pool = off.length ? off : keys;
  if (!pool.length) return bestMove(boss, target);
  return pool.sort((a, b) => E.powerSum(b) - E.powerSum(a))[0];
}
// tn() 的多目标版：爆发（AoE）时游戏对所有存活目标求和评分后再挑招
function bestMoveVs(boss, targets) { return E.bestMoveVs(boss, targets); }

// Fn()：优先挑「最小伤害就能打死当前目标」的招里命中率最高的；打不死则兜底最强期望招
function killMove(att, target, dmgMul) {
  const boss = att;
  const hp = target.hp;
  let best = null;
  for (const [lv, k] of learnable(boss.id)) {
    if (lv > boss.level) continue;
    const M = MOVES[k];
    if (!M || power(k) <= 0 || E.K.blacklist.has(k)) continue;
    const e = eff(M.type, DEX[target.id].types);
    if (e === 0) continue;
    // 游戏 Vn() 用 p.minPower()（2-5 段按 2 段算）判断「能不能一击必杀」
    const d0 = rawDamage(boss, target, k, e, 1, 0.85, E.powerMin(k));
    if (Math.max(1, Math.round(d0 * dmgMul)) < hp) continue;
    const acc = accuracy(k);
    // 命中率打平时游戏比的是 p.movePower（有效威力，多段合计）
    if (!best || acc > best.acc || (acc === best.acc && E.powerSum(k) > best.pow)) best = { key: k, acc, pow: E.powerSum(k) };
  }
  return best ? best.key : null;
}

// ---------- 状态施加（含抗性递减） ----------
// 游戏 `et(target, attacker, status)` = (target.elite ? ELITE.RESIST[tier] : 1)
//                                   × (ON.has(status) ? max(FLOOR, STEP^`attacker.sr[target.uid]`) : 1)
// ⚠️ 衰减计数是 **per-attacker**（`_a()` 写 `attacker.sr[target.uid]++`，只对 ON 类计数）。
//    旧版记成 `boss.sr[name]`（6 只我方共享一个计数）→ 计数涨得太快、抗性掉得太狠，
//    等于我们越打越容易睡住 BOSS。2026-12-09 改成按施加者 uid 分开记（p000062）。
function resistMul(boss, name, tier, attUid) {
  const base = tier ? (EL.RESIST[tier] ?? 1) : 1;
  if (!SR.ON.includes(name)) return base;
  const n = boss.sr?.[attUid ?? '_'] || 0;
  const step = SR.STEP ?? 0.6, floor = SR.FLOOR ?? 0.25;
  return base * Math.max(floor, step ** n);
}
function inflict(boss, name, tier, attUid) {
  boss.sr ||= {};
  const akey = attUid ?? '_';
  if (SR.ON.includes(name)) boss.sr[akey] = (boss.sr[akey] || 0) + 1;
  if (name === 'confusion') { boss.confused = 2 + Math.floor(Math.random() * 4); return; }
  boss.status = name;
  const fade = BS.FADE?.[name];
  const n = boss.sr[akey] || 0;
  const cap = fade ? fade[Math.min(Math.max(1, n), fade.length) - 1] : null;
  if (cap) boss.stCap = cap;
  if (name === 'sleep') boss.sleep = 1 + Math.floor(Math.random() * (cap || 3));
  boss.bit = 0; boss.lost = 0;
}

// 我方施加状态的概率（覆盖 engine 版本，加入 BOSS 抗性）
function tryInflictBoss(att, boss, key, tier) {
  const st = E.STATUS_TABLE[key];
  if (!st) return;
  const name = st[0] === 'tri' ? ['burn', 'paralysis', 'freeze'][Math.floor(Math.random() * 3)] : st[0];
  if (!E.canGet(boss, name)) return;
  let p = E.statusChance ? E.statusChance(key) : 0;
  if (!p) return;
  p *= resistMul(boss, name, tier, att.uid);
  if (Math.random() >= p) return;
  inflict(boss, name, tier, att.uid);
}

// BOSS → 我方的状态抗性（游戏 `et(Ce,c,status)` 的另一半）：
//   et(target, att, status) = (target.elite ? ELITE.RESIST[target.elite] : 1) × (ON.has(status) ? 衰减 : 1)
// 我方不是 elite ⇒ 没有 ELITE.RESIST 这一项；控制类（sleep/freeze/paralysis）按「施加者→该目标」的
// 次数衰减（battle 的 `_a()` 写的是 `attacker.sr[target.uid]`）。本档 BOSS 是唯一施加者 → 每只我方各记一份。
// ⚠️ 旧版这里错用了 resistMul(boss, …)：那算的是 **BOSS 自己**的抗性（ELITE.RESIST[tier] × boss.sr），
//    把我的睡眠/冰冻成功率压到 0.6~0.25，等于白送 BOSS 一条控制链。2026-12-09 修。
function resistOnAlly(t, name) {
  if (!SR.ON.includes(name)) return 1;
  return Math.max(SR.FLOOR ?? 0.25, (SR.STEP ?? 0.6) ** (t.srN || 0));
}
function tryInflictAlly(att, t, key, tier) {
  const st = E.STATUS_TABLE[key];
  if (!st) return false;
  const name = st[0] === 'tri' ? ['burn', 'paralysis', 'freeze'][Math.floor(Math.random() * 3)] : st[0];
  if (!E.canGet(t, name)) return false;
  let p = E.statusChance ? E.statusChance(key) : 0;
  if (!p) return false;
  p *= resistOnAlly(t, name);
  if (Math.random() >= p) return false;
  if (SR.ON.includes(name)) t.srN = (t.srN || 0) + 1;   // 游戏 _a()：只在 ON 类上计数
  E.applyStatus(t, name);
  return true;
}

// ---------- 一次挑战 ----------
// 6v1：我方 6 只同时在场（static 战 slots=TEAM_SIZE），按速度排队逐只行动
// 每次我方对 BOSS 造成伤害 → rage+1 并立刻触发一次 BOSS 反击（满 8 → 全队 AoE）
// team: [{id,level,shiny,rank,taste,ban}]
function fightLegend(team, zoneId, tier = 0, opts = {}) {
  const zone = zoneOf(zoneId);
  if (!zone) throw new Error('未知神兽区域 id=' + zoneId);
  const formId = opts.form ?? null;
  // 精英 rework（0.6.01）：我方面板用**等效 rank** Wt()，不是原始 rank。
  //   Wt = tier + (rank − tier) × ELITE.OVER（仅当 rank > tier）；rank ≤ tier 时原样。
  //   依据：bundle `Wt(g)` 的 `Fe = g.foe ? 0 : (adv.zone?.elite || adv.league?.tier)`，
  //   所以这条只压我方；BOSS 自己是 foe → Fe=0 → Wt 恒等于它自己的 rank（=tier）。
  //   实测 align.js 250 T2：庞岩怪 R5 游戏 atk 420 / 我们 613（+46.0% = 1.15^5 ÷ 1.15^2.3）。
  const allies = team.map(m => {
    // 神兽区战斗：游戏 maxHp 的 k()=1，不吃 HP_BOOST(1.1)
    const u = E.unit(m, { hpBoost: 1, rankExp: tier ? E.effRank(m.rank, tier) : undefined });
    u.mvAll = E.learnable(m.id).filter(([lv]) => lv <= m.level).map(([, k]) => k);   // 状态招从完整表里挑
    return u;
  });
  const boss = makeBoss(zone, tier, team, formId, opts.atkMul, opts.weather);
  // 天气是战场级倍率：我方也用同一张表
  if (boss.wx) for (const a of allies) a.wx = boss.wx;
  const burstKey = zone.burst || null;
  const counterKey = zone.counter || null;
  const maxRounds = opts.maxRounds ?? (C.MAX_ROUNDS ?? 200);
  const dmul = (C.ENEMY_DAMAGE.static ?? 1) * boss.power;

  const alive = () => allies.filter(u => u.hp > 0);
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];

  // 挑目标：BOSS 是**随机**打我方的（Helper sandbox/engine.js:365「a foe at a random ally」，
  // 第 508 行 `act(b, pickOne(foes), ...)`、第 515 行反击也是 pickOne）。
  // 「威力×克制÷血量」那套（va/aim）是**我方**挑敌人才用的 —— 单人 BOSS 战里用不到。
  function bossTarget(targets) { return pick(targets); }

  // 游戏 Ps()：挑一个「非伤害的状态招」对目标用（0 伤害）。只挑威力<=0、能中、不免疫的，
  // 取表里最后一个（游戏就是这么遍历覆写的）。我方和 BOSS 都走这条（Helper: act0）。
  function statusMoveFor(att, t) {
    let out = null;
    for (const key of att.mvAll || []) {
      if (power(key) > 0) continue;
      const st = E.STATUS_TABLE[key];
      if (!st || st[0] === 'tri') continue;
      const name = st[0];
      if (!E.canGet(t, name)) continue;
      const M = MOVES[key];
      if (!M || eff(M.type, DEX[t.id].types) === 0) continue;
      out = { key, status: name, chance: E.statusChance(key) };
    }
    return out;
  }

  // 选招：killMove 优先（能一击必杀且命中更高），否则最强期望伤害招；
  // 两者都打不了（招池空 / 全被属性免疫）→ 用「挣扎」（游戏 Js()：typeless，威力 50，必中）。
  // 不补这条，纯超能 BOSS 碰到恶系队会整回合发呆：实测单场 136 回合里有 104 回合空过。
  function bossMove(t) {
    const key = killMove(boss, t, dmul) || bestMove(boss, t);
    if (key) {
      const ef = eff(MOVES[key].type, DEX[t.id].types);
      if (ef !== 0) return { key, ef, acc: accuracy(key) };
    }
    return { key: 'struggle', ef: 1, acc: accuracy('struggle') };
  }

  // 诊断用（opts.trace 传入数组才启用，默认不影响任何行为）
  const TR = opts.trace || null;
  const TRH = opts.traceHp || null;
  const TRD = opts.traceDmg || null;
  const idOf = t => allies.indexOf(t);
  const st = { rounds: 0, allyAtk: 0, allyHit: 0, allyDmg: 0, bossAct: 0, bossHit: 0, bossDmg: 0, cnt: 0, counter: 0, counterSuppress: 0, burst: 0, inflict: 0, bossSkip: 0, accSum: 0, try: 0, miss: {} };
  const miss = k => { st.miss[k] = (st.miss[k] || 0) + 1; };

  // BOSS 反击（对应 bundle 的 ao()）：每次被有效命中触发
  function counter(full) {
    if (boss.status === 'sleep' || boss.status === 'freeze') { st.counterSuppress++; return; }
    if (boss.status === 'paralysis' && Math.random() < (BS.PARA_BLOCK ?? 0.2)) { st.counterSuppress++; return; }
    if (full) {
      const targets = alive();
      st.burst++;
      for (const t of targets) {
        st.bossAct++;
        // 游戏 Er()：burst 指定招对当前目标**免疫**时，退回 Kn() 对该目标选最优（逐目标独立判断）
        //   const Ie = Ha.burst && rn(MOVES[Ha.burst].type, DEX[t].types) === 0;
        //   at = Bn(Ce, Vt, Oa ? (Ha.burst && !Ie ? zo(Ce,Vt,Ha.burst) : Kn(Ce, Ie?Vt:ct)) : …)
        // 由克希 zone.burst=mystical-power(超能)：对恶系 eff=0 → 游戏改选 swift(48)，我们原来直接 continue 不打。
        let key;
        if (burstKey && eff(MOVES[burstKey].type, DEX[t.id].types) !== 0) {
          key = burstKey;
        } else if (burstKey) {
          key = bestMove(boss, t) || 'struggle';   // 指定招免疫 → Kn(Ce,Vt) 对该目标选最优
        } else {
          key = bestMoveVs(boss, targets);          // 无指定招 → Kn(Ce,ct) 对所有目标求和
        }
        const m = MOVES[key];
        if (!m || Math.random() * 100 > accuracy(key)) { miss(key); continue; }
        const e2 = key === 'struggle' ? 1 : eff(m.type, DEX[t.id].types);
        if (e2 === 0) continue;
        const o = TRD ? {} : null;
        const d2 = strikeDamage(boss, t, key, e2, o);
        const dd = Math.max(1, Math.round(d2 * dmul * (LZ.BURST ?? 1)));
        t.hp -= dd; st.bossHit++; st.bossDmg += dd;
        if (TRD) TRD.push({ src: 'burst', k: key, e: e2, d: dd, i: idOf(t), r: rounds, mul: dmul * (LZ.BURST ?? 1), ...o });
      }
    } else {
      const targets = alive();
      if (!targets.length) return;
      const t = bossTarget(targets);
      // 游戏 zo()：zone.counter 指定招对当前目标**免疫**时也退回 Nn() 选其他招（不是硬用指定招）
      // ms() → 没有本系且不免疫的招时退回 Nn()；Nn() 也空 → 游戏 Kn() 落到 tn() 的「挣扎」
      let key = counterKey;
      if (key && eff(MOVES[key].type, DEX[t.id].types) === 0) key = null;
      if (!key) key = midStab(boss, t) || 'struggle';
      const m = MOVES[key];
      st.counter++;
      st.bossAct++;
      if (!m || Math.random() * 100 > accuracy(key)) { miss(key); return; }
      // 挣扎是 typeless：克制恒 1（游戏 Kn 里 W.typeless ? 1 : xs(...)），不能按 normal 查表
      const e2 = key === 'struggle' ? 1 : eff(m.type, DEX[t.id].types);
      if (e2 === 0) return;
      const o = TRD ? {} : null;
      const d2 = strikeDamage(boss, t, key, e2, o);
      const dd = Math.max(1, Math.round(d2 * dmul * (LZ.COUNTER ?? 0.3)));
      t.hp -= dd; st.bossHit++; st.bossDmg += dd;
      if (TRD) TRD.push({ src: 'counter', k: key, e: e2, d: dd, i: idOf(t), r: rounds, mul: dmul * (LZ.COUNTER ?? 0.3), ...o });
    }
  }

  let rounds = 0, calm = 0;
  // 游戏 stall 判据（Ot）：每回合算一次「全队剩余血量 + BOSS 血量×7 + 状态」，没变化就 calm++，
  // calm > STALL_ROUNDS(8) 或回合超上限 → 精英档直接判负，非精英按血量比例判胜负
  const sigOf = () => allies.reduce((x, u) => x + Math.max(0, u.hp) + (u.status ? .5 : 0) + (u.confused ? .25 : 0), 0)
    + boss.hp * 7 + (boss.status ? .5 : 0);
  for (; rounds < maxRounds; rounds++) {
    st.rounds = rounds;
    if (boss.lockCd > 0) boss.lockCd--;
    if (boss.sleepCd > 0) boss.sleepCd--;
    const s0 = sigOf();
    if (++calm > (C.STALL_ROUNDS ?? 8) || rounds >= maxRounds - 1) {
      const ratio = arr => arr.reduce((a, u) => a + Math.max(0, u.hp), 0) / Math.max(1, arr.reduce((a, u) => a + u.max, 0));
      const win = !tier && ratio(alive()) > ratio([boss]);
      if (TR) TR.push({ ...st, alive: alive().length, win, stall: true });
      return { win, rounds, hpLeft: Math.max(0, boss.hp), alive: alive().length, bossMax: boss.max, stall: true };
    }
    if (boss.hp <= 0) { if (TR) TR.push({ ...st, alive: alive().length, win: true }); return { win: true, rounds, hpLeft: 0, alive: alive().length, bossMax: boss.max }; }

    // 行动队列：我方存活 + BOSS，按速度降序（ua()）
    const queue = [
      ...alive().map(u => ({ side: 'ally', u, spe: speedOf(u) })),
      { side: 'boss', u: boss, spe: speedOf(boss) },
    ].sort((a, b) => b.spe - a.spe || Math.random() - .5);

    for (const slot of queue) {
      if (boss.hp <= 0) break;
      if (slot.side === 'ally') {
        const a = slot.u;
        if (a.hp <= 0) continue;
        if (E.statusGate(a, false).skip) { E.dotTick(a, false); continue; }
        // 我方也走游戏的选招链（Ss/act0）：击杀招优先；没有击杀招时，有状态招有 30% 概率改成纯状态招（0 伤害）
        const fin = killMove(a, boss, 1);
        if (!fin) {
          const sm = statusMoveFor(a, boss);
          const fallback = E.bestMove(a, boss);
          if (sm && (Math.random() < (C.STATUS_MOVE_CHANCE ?? 0.3) || !fallback || fallback === 'struggle')) {
            st.allyAtk++;
            const odds = Math.min(1, sm.chance) * resistMul(boss, sm.status, tier, a.uid);
            if (Math.random() < odds) inflict(boss, sm.status, tier, a.uid);
            E.dotTick(a, false);
            continue;
          }
        }
        const key = fin || bestMove(a, boss) || 'struggle';   // 游戏 Co()：killMove 存在就用它（ft=Oa?Bn(Oa.att,...):Bn(y,Ce)），不能忽略 fin
        st.allyAtk++;
        if (Math.random() * 100 <= accuracy(key)) {
          const ef = key === 'struggle' ? 1 : eff(MOVES[key].type, DEX[boss.id].types);
          if (ef !== 0) {
            const o = TRD ? {} : null;
            const dmg = strikeDamage(a, boss, key, ef, o);
            boss.hp -= dmg; st.allyHit++; st.allyDmg += dmg;
            if (TRD) TRD.push({ src: 'ally', k: key, e: ef, d: dmg, i: idOf(a), r: rounds, mul: 1, ...o });
            if (boss.hp > 0) tryInflictBoss(a, boss, key, tier);
            if (dmg > 0) {
              boss.rage = Math.min(boss.rageMax, boss.rage + 1);
              const full = boss.rage >= boss.rageMax;
              if (full) boss.rage = 0;
              counter(full);
            }
          }
        }
        E.dotTick(a, false);
      } else {
        if (boss.hp <= 0) break;
        if (E.statusGate(boss, true).skip) { st.bossSkip++; dotTickBoss(boss, tier); continue; }
        const targets = alive();
        if (!targets.length) break;
        const t = bossTarget(targets);
        st.bossAct++;
        // 游戏 Ss()：能一击必杀 → 击杀招；否则有状态招时 30% 改成「纯状态招」（0 伤害）；再否则最强攻击招
        const kill = killMove(boss, t, dmul);
        const sm = kill ? null : statusMoveFor(boss, t);
        if (sm && Math.random() < (C.STATUS_MOVE_CHANCE ?? 0.3)) {
          st.statusMove = (st.statusMove || 0) + 1;
          // 状态招不造成伤害；命中率 = 招式命中 ∩ 状态概率 × 抗性（目标是我方 → 不吃 ELITE.RESIST）
          const odds = Math.min(1, sm.chance) * resistOnAlly(t, sm.status);
          if (Math.random() < odds) {
            if (SR.ON.includes(sm.status)) t.srN = (t.srN || 0) + 1;
            E.applyStatus(t, sm.status);
            st.inflictAlly = (st.inflictAlly || 0) + 1;
          }
        } else {
          const mv = bossMove(t);
          st.accSum += mv.acc; st.try++;
          if (Math.random() * 100 <= mv.acc) {
            const o = TRD ? {} : null;
            const d0 = strikeDamage(boss, t, mv.key, mv.ef, o);
            const dd = Math.max(1, Math.round(d0 * dmul));
            t.hp -= dd; st.bossHit++; st.bossDmg += dd;
            if (TRD) TRD.push({ src: 'boss', k: mv.key, e: mv.ef, d: dd, i: idOf(t), r: rounds, mul: dmul, ...o });
            // 游戏 Co()：**普通回合的伤害招**命中后结算附加状态
            //   `const Es = effectOf(ft.move.key); Es && rnd()*100 < Es.chance * et(target,…) → inflict`
            // 反击/爆发走的是 Bn()（见下面 counter()），游戏那边**没有**这一步 —— 别在这里也补。
            if (t.hp > 0 && tryInflictAlly(boss, t, mv.key, tier)) st.inflictAlly = (st.inflictAlly || 0) + 1;
          }
        }
        dotTickBoss(boss, tier);
      }
    }
    if (sigOf() !== s0) calm = 0;
    if (TRH) TRH.push({ r: rounds, hp: allies.map(u => Math.round(u.hp)), boss: Math.round(boss.hp), rage: boss.rage, aAtk: st.allyAtk, aHit: st.allyHit, aDmg: st.allyDmg, bAct: st.bossAct, bHit: st.bossHit, bDmg: st.bossDmg });
    if (!alive().length) { if (TR) TR.push({ ...st, alive: 0, win: false }); return { win: false, rounds, hpLeft: Math.max(0, boss.hp), alive: 0, bossMax: boss.max }; }
  }
  if (TR) TR.push({ ...st, alive: alive().length, win: boss.hp <= 0, timeout: true });
  return { win: boss.hp <= 0, rounds, hpLeft: Math.max(0, boss.hp), alive: alive().length, bossMax: boss.max, timeout: true };
}

// BOSS 的 DOT：灼伤/中毒按 max/hurt 扣，最多 DOT_TURNS 回合
function dotTickBoss(boss, tier) {
  if (boss.status === 'paralysis') {
    const lim = boss.stCap ?? 3;
    if ((boss.bit || 0) < lim) return 0;
    delete boss.status; delete boss.bit; return 0;
  }
  if (boss.status !== 'burn' && boss.status !== 'poison') return 0;
  const dmg = Math.max(1, Math.floor(boss.max / HURT_OF(tier)));
  boss.hp -= dmg;
  boss.bit = (boss.bit || 0) + 1;
  if ((BS.DOT_TURNS ?? 4) && boss.bit >= BS.DOT_TURNS && boss.hp > 0) { delete boss.status; delete boss.bit; }
  return dmg;
}

// ---------- 胜率 ----------
// opts.acc：把这一批的结果累加进一个可复用的计数器，供搜索做「分段补场」（successive halving）用。
//   同一支队先跑 30 场、再补 30 场，等于跑 60 场，但不必从零重来。
function evaluate(team, zoneId, tier = 0, runs = 200, opts = {}) {
  let wins = 0, rsum = 0, aliveSum = 0, progSum = 0;
  for (let i = 0; i < runs; i++) {
    const r = fightLegend(team, zoneId, tier, opts);
    if (r.win) { wins++; aliveSum += r.alive; }
    rsum += r.rounds;
    progSum += r.win ? 1 : (1 - Math.max(0, Math.min(1, r.hpLeft / (r.bossMax || 1))));
  }
  const acc = opts.acc;
  let A = { n: runs, wins, rsum, aliveSum, progSum };
  if (acc) {
    acc.n = (acc.n || 0) + runs;
    acc.wins = (acc.wins || 0) + wins;
    acc.rsum = (acc.rsum || 0) + rsum;
    acc.aliveSum = (acc.aliveSum || 0) + aliveSum;
    acc.progSum = (acc.progSum || 0) + progSum;
    A = acc;
  }
  return {
    winRate: +(A.wins / A.n * 100).toFixed(1),
    avgRounds: +(A.rsum / A.n).toFixed(1),
    avgAlive: A.wins ? +(A.aliveSum / A.wins).toFixed(1) : 0,
    progress: +(A.progSum / A.n * 100).toFixed(1),
    runs: A.n,
  };
}

module.exports = {
  ZONES, ELITE_P, zoneOf, auraOf, knobs, makeBoss, fightLegend, evaluate,
  resistMul, HURT_OF, ZONE_MAP, C, LZ, EL,
};
