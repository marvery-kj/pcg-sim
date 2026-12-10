// 宝可梦联盟（四天王 + 冠军）连续战模拟
// 规则来源：bundle 的 trainer/gym 战 —— 双方逐只上场（slots=1），
//   敌方血量 × GYM_HP_MULT × gym.power × max(1, 6/队伍数)^GYM_TEAM_EXP
//   敌方伤害 × GYM_DAMAGE × gym.power
//   五场连续，中途不回血（章节里只有开场 heal）
'use strict';
const E = require('../engine');
// 形态（64602 焰白酋雷姆等）是 legend.js 注册进 DEX 的。单独 require 本模块时也要保证它跑过，
// 否则 E.unit(64602) 会抛「未知宝可梦」。浏览器内联包里 L 先于 LM 构造，这一行会被 build-site 抹掉。
try { require('./legend'); } catch (e) {}
const { DEX, C, MOVES, eff, accuracy, bestMove, strikeDamage, speedOf } = E;
const LG = require('../league.json');

const TEAM = C.TEAM_SIZE ?? 6;
const GYM_DMG = C.GYM_DAMAGE ?? 1.3;
const GYM_HP = C.GYM_HP_MULT ?? 1.3;
const GYM_EXP = C.GYM_TEAM_EXP ?? 0.7;

// ---------- 敌方一只一队 ----------
// ⚠️ 联盟（leagueElite）里**所有对手都是满级**：bundle 1021879 构造节点时写死
//    `team: Wa.team.map(([id]) => [id, s.MAX_LEVEL])` —— 剧情里的 Lv53~59 只是章节数据，战斗里被覆盖成 100。
//    早期版本直接用剧情等级 → 我方 Lv100 打 Lv55，等级差 1.06^45 ≈ 1/14 伤害、被伤害也 ×0.07，
//    于是「1 只就能通关关都联盟」（实测 99%），完全不可能。
//    血量倍率照 gn()：GYM_HP × gym.power × max(1, TEAM_SIZE/本场对手只数)^GYM_TEAM_EXP
//    （slots=1，所以不乘 ENEMY_HP_PER_ALLY 那条；实测 小刚 2 只 power1.22 → hpMult 3.422，公式吻合）
function buildFoes(member, tier = 0) {
  const n = Math.max(1, member.team.length);
  const hpMult = GYM_HP * (member.power ?? 1) * Math.max(1, TEAM / n) ** GYM_EXP;
  const lv = C.MAX_LEVEL ?? 100;
  // 精英档的对手还会被设成 rank=tier：bundle 1045113
  //   `if (Sa) for (const qa of ja) qa.rank = qa.elite = Sa, qa.hp = p.maxHp(qa);`  （Sa = node.leagueElite）
  // → 全属性（含血量）×1.15^tier。漏了这条，冠军关（power 1.72）会从「打不过」变成「98% 通关」。
  return member.team.map(x => {
    const u = E.unit({ id: x.id, level: lv, rank: tier || 0 }, { hpMult });
    if (tier) u.elite = tier;
    return u;
  });
}

// ---------- 一场 6v6（逐只轮换） ----------
function fightPair(allies, foes, dmgMul, maxRounds = 200) {
  let ai = 0, fi = 0;
  const nextA = () => { while (ai < allies.length && allies[ai].hp <= 0) ai++; return allies[ai] || null; };
  const nextF = () => { while (fi < foes.length && foes[fi].hp <= 0) fi++; return foes[fi] || null; };

  for (let r = 0; r < maxRounds; r++) {
    const a = nextA(); if (!a) return { win: false, rounds: r };
    const f = nextF(); if (!f) return { win: true, rounds: r };
    const sa = speedOf(a), sf = speedOf(f);
    const order = sa > sf ? [a, f] : sf > sa ? [f, a] : (Math.random() < .5 ? [a, f] : [f, a]);

    for (const att of order) {
      const def = att === a ? f : a;
      if (att.hp <= 0 || def.hp <= 0) continue;
      if (E.statusGate(att, false).skip) continue;
      const key = bestMove(att, def);
      if (!key) continue;
      if (Math.random() * 100 > accuracy(key)) continue;
      const e = eff(MOVES[key].type, DEX[def.id].types);
      if (e === 0) continue;
      let dmg = strikeDamage(att, def, key, e);
      if (att === f) dmg = Math.max(1, Math.round(dmg * dmgMul));   // 训练师侧伤害加成
      def.hp -= dmg;
      if (def.hp > 0) E.tryInflict(att, def, key);
    }
    if (a.hp > 0) E.dotTick(a, false);
    if (f.hp > 0) E.dotTick(f, false);
  }
  return { win: false, rounds: maxRounds, timeout: true };
}

// ---------- 一个地区的一轮联盟挑战（五场连续） ----------
// ⚠️ 不是「中途不回血」：bundle 的 as() 在每个四天王章节前都插了一个 heal 节点，
//    走到 heal 节点执行 p.healTeam() = Ao()：`for (const M of S()) M.hp = maxHp(M), STATUS.clear(M)`
//    —— 满血 + 清状态 + **复活**，每关之前都来一次。早期版本不带回血，把联盟算成了不可能通关。
function fightLeague(team, reg, opts = {}) {
  const info = LG.byReg[reg];
  if (!info) return { error: '未知地区 ' + reg };
  const allies = team.map(m => E.unit(m));
  const heal = () => {
    for (const u of allies) {
      u.hp = u.max;
      E.clearStatus(u);
      delete u.confused; delete u.bit; delete u.lost; delete u.sr;
    }
  };
  let total = 0;
  const stages = [];
  for (const m of info.members) {
    heal();                                   // 每关前的 heal 节点
    const before = allies.filter(u => u.hp > 0).length;
    const foes = buildFoes(m, opts.tier ?? info.tier ?? 0);
    const r = fightPair(allies, foes, GYM_DMG * (m.power ?? 1), opts.maxRounds || 200);
    total += r.rounds;
    const after = allies.filter(u => u.hp > 0).length;
    stages.push({
      leader: m.leader, champion: !!m.champion, type: m.type,
      win: r.win, rounds: r.rounds, aliveBefore: before, aliveAfter: after,
      timeout: !!r.timeout,
    });
    if (!r.win) return { win: false, rounds: total, stages, alive: after, stoppedAt: m.leader };
  }
  return { win: true, rounds: total, stages, alive: allies.filter(u => u.hp > 0).length };
}

function evaluate(team, reg, runs = 200, opts = {}) {
  let wins = 0, rsum = 0, aliveSum = 0;
  const stageFail = {};
  for (let i = 0; i < runs; i++) {
    const r = fightLeague(team, reg, opts);
    rsum += r.rounds;
    if (r.win) { wins++; aliveSum += r.alive; }
    else if (r.stoppedAt) stageFail[r.stoppedAt] = (stageFail[r.stoppedAt] || 0) + 1;
  }
  return {
    winRate: +(wins / runs * 100).toFixed(1),
    avgRounds: +(rsum / runs).toFixed(1),
    avgAlive: wins ? +(aliveSum / wins).toFixed(1) : 0,
    stageFail,
    runs,
  };
}

// 单场细节（给页面展示「卡在谁」）
function detail(team, reg, tier = 0) {
  return fightLeague(team, reg, { tier });
}

module.exports = { LG, buildFoes, fightPair, fightLeague, evaluate, detail };
