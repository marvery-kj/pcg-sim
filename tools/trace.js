// 诊断：同一场对阵，把自研引擎的出手/命中/伤害拆开看
// 用法：node tools/trace.js <zoneId> <tier> [段数]
'use strict';
const L = require('../src/modes/legend');
const E = require('../src/engine');
const ALL = require('../src/guide-teams-all.json');
const ZH = require('../src/zh.json').pokemon;

const zoneId = +process.argv[2] || 482;
const tier = process.argv[3] != null ? +process.argv[3] : 3;
const PICK = process.argv[4] != null ? +process.argv[4] : 0;

const b = ALL.bosses.find(x => x.foeId === zoneId);
const set = tier ? (b.elites || {})[String(tier)] : b.normal;
const t = set.top10[PICK];
const team = t.ids.map((id, i) => ({
  id, level: 100, shiny: !!t.monBuilds[i].s, rank: t.monBuilds[i].r || 0, uid: 'g' + id,
}));

const zone = L.zoneOf(zoneId);
const boss = L.makeBoss(zone, tier, team, null);
console.log(`${ZH[zoneId]} T${tier}  攻略 ${t.winRate}% / ${t.avgTurns ?? t.avgRounds} 回合  队: ${t.namesZh.join('/')}`);
console.log(`BOSS max=${boss.max} atk=${boss.st.atk} spa=${boss.st.spa} def=${boss.st.def} spd=${boss.st.spd} spe=${boss.st.spe} power=${boss.power} dmul=${boss.power}`);
for (const a of team) {
  const u = E.unit(a);
  const k = E.bestMove(u, boss);
  console.log(`  我方 ${ZH[a.id] || a.id} hp=${u.max} atk=${u.st.atk} spa=${u.st.spa} spe=${u.st.spe} 招=${k} acc=${k ? Math.round(E.accuracy(k)) : '-'} dmg=${k ? Math.round(E.strikeDamage(u, boss, k, E.eff(E.MOVES[k].type, E.DEX[boss.id].types))) : 0}`);
}

const traces = [];
const hps = [];
for (let i = 0; i < 5; i++) L.fightLegend(team, zoneId, tier, { trace: traces, traceHp: i === 0 ? hps : null });
const d0 = hps.slice(0, 4).map((h, i) => { const p0 = i ? hps[i-1] : { aAtk: 0, aDmg: 0, bAct: 0, bDmg: 0 };
  return 'r' + h.r + ' 我' + (h.aAtk - p0.aAtk) + '/' + (h.aHit - p0.aHit) + '中 ' + (h.aDmg - p0.aDmg) + '伤 · BOSS' + (h.bAct - p0.bAct) + '/' + (h.bHit - p0.bHit) + '中 ' + (h.bDmg - p0.bDmg) + '伤'; });
console.log('前 4 回合(自研): ' + d0.join('  '));
for (const x of traces) {
  console.log(`回合 ${x.rounds}  我方出手 ${x.allyAtk}/中 ${x.allyHit} 总伤 ${x.allyDmg}` +
    ` ｜ BOSS 出手 ${x.bossAct}/中 ${x.bossHit} 总伤 ${x.bossDmg} 爆发 ${x.burst} 空招 ${x.cnt} 剩 ${x.alive}` +
    (Object.keys(x.miss).length ? '  miss=' + JSON.stringify(x.miss) : ''));
}
