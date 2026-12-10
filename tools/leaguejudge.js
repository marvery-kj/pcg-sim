// 联盟（四天王+冠军）游戏本体裁判：用游戏自己的战斗代码跑一整轮，统计通关率
// 用法：node tools/leaguejudge.js [region] [tier] [runs] [uids...]
//   uids 省略时取存档里「对联盟属性克制最好」的前 6 只（与 searchLeague.pool 同序）
// 关键事实（都是这次从 bundle 读出来的，写在这里免得再踩）：
//   · 联盟节点 = 每个 league 章节前插一个 heal 节点 + 一个 gym 节点（as()，1021300）
//   · 敌方等级一律 MAX_LEVEL：`team: Wa.team.map(([id]) => [id, s.MAX_LEVEL])`
//   · heal 节点执行 healTeam()=Ao()：全员 hp=maxHp + 清状态 + 复活（每关之前都来一次）
//   · 敌方 hpMult = GYM_HP × gym.power × max(1, 6/本场对手只数)^GYM_TEAM_EXP（slots=1，不吃 ENEMY_HP_PER_ALLY）
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');

const ROOT = path.join(__dirname, '..');
const REG = process.argv[2] || 'kanto';
const TIER = +(process.argv[3] || 3);
const RUNS = +(process.argv[4] || 10);
const UIDS = process.argv.slice(5);

const HARNESS = `
  const G = __PCT__.Game, A = __PCT__.Adventure, C = __PCT__.CONFIG, S = __PCT__.STORY;
  globalThis.__PRIS = (() => { const s = JSON.parse(JSON.stringify(G.S)); s.mons = []; s.road = null; s.link = null; return JSON.stringify(s); })();
  globalThis.__nodes = function (reg, tier) {
    const out = [];
    for (const ch of S.chaptersOf(reg).filter(c => S.CHAPTERS[c] && S.CHAPTERS[c].league)) {
      const steps = S.CHAPTERS[ch].steps;
      const heal = steps.find(v => v.kind === 'heal'), gym = steps.find(v => v.kind === 'gym');
      if (!gym) continue;
      const base = { name: gym.name, bg: gym.bg, fallback: gym.fallback, scene: gym.scene, ch };
      if (heal) out.push({ ...base, name: heal.name, type: 'heal', bg: 'pokecenter', fallback: heal.bg });
      out.push({ ...base, type: 'gym',
        gym: { ...gym, badge: null, keep: false, power: (gym.power || 1) * (C.ELITE.LEAGUE.POWER[tier] ?? 1) },
        leagueElite: tier, team: gym.team.map(([id]) => [id, C.MAX_LEVEL]) });
    }
    return out;
  };
  globalThis.__league = function (reg, tier, runs, uids) {
    const nodes = globalThis.__nodes(reg, tier);
    const src = JSON.parse(localStorage.getItem('gachamon-save-v1') || '{}');
    const all = src.mons || [];
    const mons0 = uids.length ? uids.map(u => all.find(m => m.uid === u)).filter(Boolean) : all.slice(0, 6);
    const res = { team: mons0.map(m => m.id), runs: [] };
    for (let r = 0; r < runs; r++) {
      const S2 = JSON.parse(globalThis.__PRIS);
      const mons = JSON.parse(JSON.stringify(mons0));
      S2.mons = mons; S2.team = mons.map(m => m.uid); S2.road = S2.team.slice();
      let done = null, turnSum = 0, prevTurn = 0, curBt = null, heals = 0, stages = [];
      const hpAt = () => mons.map(m => Math.round(G.curHp(m)));
      try {
        G.sandbox(S2, () => {
          try { G.enterRegion(reg); } catch (e) {}
          const z = S2.adv;
          z.event = null; z.tower = null; z.pending = null; z.zone = null;
          z.league = { reg, tier, back: z.chapter, tries: 1 };
          z.nodes = JSON.parse(JSON.stringify(nodes)); z.node = 0; z.battle = null;
          let lastNode = -1;
          for (let i = 0; i < 12000; i++) {
            const evs = A.step();
            const bt = S2.adv.battle;
            // bt.turn 每场从 0 重来 → 逐场累加，才是「五关总回合」
            if (bt && bt !== curBt) { curBt = bt; prevTurn = 0; }
            if (bt && bt.turn > prevTurn) { turnSum += bt.turn - prevTurn; prevTurn = bt.turn; }
            if (S2.adv.node !== lastNode) {
              lastNode = S2.adv.node;
              const n = S2.adv.nodes[lastNode] || {};
              if (n.type === 'gym') stages.push({ leader: n.gym && n.gym.leader, hp: hpAt() });
            }
            for (const e of evs || []) {
              if (e.type === 'heal') { heals++; }
              if (e.type === 'defeat' || e.type === 'fled') done = e.type;
              // 通关的权威信号是游戏自己的 leagueEliteDone（Da() 在节点走完时发），不是「节点下标到末尾」
              if (e.type === 'leagueEliteDone') done = 'clear';
            }
            if (done) break;
          }
        });
      } catch (e) { done = 'ERR ' + e; }
      res.runs.push({ done, turn: turnSum, heals, clearedStages: stages.length, lastHp: hpAt() });
    }
    return res;
  };
  'ok';
`;

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9408, profile: path.join(ROOT, '_cache', '_chrome_lj') });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  const ok = await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000);
  if (!ok) { console.error('游戏没起来'); process.exit(1); }
  await s.eval(HARNESS);

  const res = await s.eval(`return globalThis.__league(${JSON.stringify(REG)}, ${TIER}, ${RUNS}, ${JSON.stringify(UIDS)});`);
  if (!res || res.__err) { console.error('失败', JSON.stringify(res).slice(0, 500)); process.exit(1); }

  const clear = res.runs.filter(r => r.done === 'clear').length;
  const errs = res.runs.filter(r => /^ERR/.test(r.done || '')).length;
  console.log(`\n【游戏本体裁判 · 联盟】${REG} 精英${TIER}  ${RUNS} 场`);
  console.log(`队伍 ${res.team.join('/')} ｜ 通关 ${clear}/${RUNS} = ${(clear / RUNS * 100).toFixed(0)}%` +
    (errs ? ` ｜ 异常 ${errs}` : ''));
  for (const r of res.runs) console.log('    ' + r.done + ' ｜ 进过 ' + r.clearedStages + ' 关 ｜ 回合 ' + r.turn + ' ｜ 末血量 ' + JSON.stringify(r.lastHp));
  const byStage = {};
  for (const r of res.runs) (byStage[r.clearedStages] = (byStage[r.clearedStages] || 0) + 1);
  console.log('打到第几关：' + Object.entries(byStage).sort((a, b) => a[0] - b[0])
    .map(([k, v]) => `${k} 关 ×${v}`).join('  '));
  console.log('平均回合 ' + (res.runs.reduce((a, r) => a + r.turn, 0) / RUNS).toFixed(1) +
    ' ｜ 每场 heal 次数 ' + (res.runs.reduce((a, r) => a + r.heals, 0) / RUNS).toFixed(1) +
    '（应为「关数−1」量级，说明关卡之间确实在回血）');
  await s.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
