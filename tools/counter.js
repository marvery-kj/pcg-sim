// counterTeam 试验台：摸清游戏自带「✨ Optimiser」的入参/返回，并用游戏本体打配出来的队
// 用法：node tools/counter.js [bossId] [tier] [runs]
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');
const L = require('../src/modes/legend');

const ROOT = path.join(__dirname, '..');
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;

const args = process.argv.slice(2);
const BOSS = +args[0] || 145;
const TIER = args[1] != null ? +args[1] : 1;
const RUNS = +args[2] || 20;

const HARNESS = `
  const G = __PCT__.Game, LZ = __PCT__.LegendZones, A = __PCT__.Adventure, C = __PCT__.CONFIG;
  LZ.shut = () => false; LZ.over = () => false;
  globalThis.__PRIS_FULL = JSON.stringify(G.S);            // 保留真实 689 只
  globalThis.__PRIS_EMPTY = (() => { const s = JSON.parse(globalThis.__PRIS_FULL); s.mons = []; s.road = null; s.link = null; s.seen = {}; s.seenShiny = {}; return JSON.stringify(s); })();

  // 照 Ns() 的 static 分支造 BOSS 对象（供 counterParts 用）
  globalThis.__foe = function (zoneId, tier) {
    const zone = LZ.ZONES.find(z => z.id === zoneId);
    const id = tier ? LZ.eliteFoe(zone) : (LZ.foe(zone) ?? zone.id);
    const m = G.makeMon(id, tier ? 100 : (zone.level || 100), { shiny: false });
    m.foe = true; m.hp = G.maxHp(m);
    m.rage = 0; m.rageMax = C.LEGEND_ZONE.RAGE;
    if (tier) Object.assign(m, { rank: tier, elite: tier });
    return m;
  };

  // 一次对战：直接指定 uid（用真实个体：等级/rank/闪光/口味都对）
  globalThis.__run = function (S, zoneId, tier, maxSteps) {
    const zone = LZ.ZONES.find(z => z.id === zoneId);
    const adv = S.adv;
    adv.league = null; adv.event = null; adv.tower = null; adv.pending = null;
    const back = adv.chapter;
    adv.zone = tier ? { id: zoneId, foe: LZ.eliteFoe(zone), level: 100, back, elite: tier }
                    : { id: zoneId, foe: LZ.foe(zone), level: zone.level || 100, back };
    const base = { name: zone.zone, bg: zone.bg, fallback: zone.fallback, scene: zone.scene,
                   sky: zone.sky, habitat: zone.habitat, ch: back };
    if ('weather' in zone) base.weather = zone.weather;
    const node = { ...base, type: 'static', id: adv.zone.foe ?? zone.id,
                   level: tier ? 100 : (zone.level || 100), zone: zone.id, text: '' };
    if (tier) node.elite = tier;
    adv.nodes = [node];
    adv.node = 0; adv.battle = null;
    return G.sandbox(S, () => {
      let done = null, turn = 0, bossMax = 0, hpLeft = 0;
      for (let i = 0; i < (maxSteps || 2500); i++) {
        const ev = A.step();
        const b = S.adv.battle;
        if (b) {
          if (b.turn > turn) turn = b.turn;
          if (b.enemies && b.enemies[0]) { const e = b.enemies[0]; if (!bossMax) bossMax = G.maxHp(e); hpLeft = e.hp; }
        }
        for (const e of ev || []) if (['victory','defeat','eliteWin','fled','stall'].includes(e.type)) done = e.type;
        if (done) break;
      }
      return { done, turn, bossMax: Math.round(bossMax), hpLeft: Math.max(0, Math.round(hpLeft)) };
    });
  };

  globalThis.__oneUids = function (uids, zoneId, tier, maxSteps) {
    const S = JSON.parse(globalThis.__PRIS_FULL);
    S.link = null; S.road = uids.slice(); S.team = uids.slice();
    return globalThis.__run(S, zoneId, tier, maxSteps);
  };

  globalThis.__oneSpecs = function (specs, zoneId, tier, maxSteps) {
    const S = JSON.parse(globalThis.__PRIS_EMPTY);
    const zone = LZ.ZONES.find(z => z.id === zoneId);
    const team = specs.map(sp => {
      const m = G.makeMon(sp.id, 100, { shiny: !!sp.s });
      if (sp.r) m.rank = sp.r;
      if (sp.t && sp.pct) m.taste = { h: null, n: 0, sw: {}, up: { [sp.t]: sp.pct } };
      m.reg = zone.region;
      return m;
    });
    S.mons = team; S.team = team.map(m => m.uid); S.road = S.team.slice();
    return globalThis.__run(S, zoneId, tier, maxSteps);
  };

  globalThis.__batch = function (kind, arg, zoneId, tier, runs) {
    let wins = 0, rsum = 0, prog = 0;
    for (let i = 0; i < runs; i++) {
      const o = kind === 'uids' ? globalThis.__oneUids(arg, zoneId, tier, 2500)
                                : globalThis.__oneSpecs(arg, zoneId, tier, 2500);
      const win = o.done === 'victory' || o.done === 'eliteWin';
      if (win) wins++;
      rsum += o.turn;
      prog += win ? 1 : (o.bossMax > 0 ? 1 - Math.max(0, Math.min(1, o.hpLeft / o.bossMax)) : 0);
    }
    return { winRate: +(wins / runs * 100).toFixed(1), avgTurns: +(rsum / runs).toFixed(1), progress: +(prog / runs * 100).toFixed(1) };
  };

  // 游戏自带配队：counterParts 打分 → counterTeam 贪心取 6
  // 注意 counterTeam 本身不去重物种、也不限传说数（UI 是先按 speciesOf 去重再调它），这里照 UI 补上
  globalThis.__optimise = function (zoneId, tier, size, maxLegends) {
    const foe = globalThis.__foe(zoneId, tier);
    const mons = G.allMons().filter(m => G.curHp(m) > 0);
    let parts = mons.map(m => ({ m, uid: m.uid, ...A.counterParts(m, foe), legend: G.isLegend(m.id) }));
    parts.sort((a, b) => b.value - a.value);
    // 1) 同物种只留最强的一只（UI 的 Le() 过滤器；speciesOf 吃的是怪对象，不是 uid）
    const seen = new Set(); parts = parts.filter(p => {
      const sp = G.speciesOf(p.m);
      return !sp || !seen.has(sp) && seen.add(sp);
    });
    // 2) 精英档只留 1 只传说（UI 的 kt()/oneLegend）
    let lg = 0; parts = parts.filter(p => !p.legend || lg++ < maxLegends);
    const uids = A.counterTeam(parts, size, maxLegends);
    const byUid = new Map(parts.map(p => [p.uid, p]));
    return {
      partsSample: parts.slice(0, 3).map(p => ({ uid: p.uid, value: Math.round(p.value), dot: Math.round(p.dot), para: Math.round(p.para), legend: p.legend })),
      team: uids.map(u => { const m = G.getMon(u), p = byUid.get(u); return { uid: u, id: m.id, lv: m.level, rank: G.rankOf(m), shiny: !!m.shiny,
        value: Math.round(p.value), dot: Math.round(p.dot), para: Math.round(p.para), legend: p.legend }; }),
    };
  };
  'ok';
`;

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9400 });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000);
  await s.eval(HARNESS);

  const name = ZH[BOSS] || String(BOSS);
  console.log(`\n=== ${name}（zone ${BOSS}）${TIER ? '精英 T' + TIER : '普通'} ===`);

  // A. 游戏自带配队（无传说限制 / 精英 1 传说限制）
  const free = await s.eval(`return globalThis.__optimise(${BOSS}, ${TIER}, 6, 1/0);`);
  const maxLg = await s.eval(`return __PCT__.CONFIG.ELITE.LEGENDS;`);
  const limit = TIER ? await s.eval(`return globalThis.__optimise(${BOSS}, ${TIER}, 6, ${maxLg});`) : null;

  const fmt = (t) => t.team.map(x => `${ZH[x.id] || x.id}${x.shiny ? '✦' : ''}R${x.rank}(v${x.value})`).join('  ');
  console.log('\n[入参示例] counterParts(mon, foe) 返回 {value,dot,para}，前 3 条：' + JSON.stringify(free.partsSample));
  console.log('\n[A] counterTeam 返回（uid 数组，按贪心顺序）:\n    ' + free.team.map(x => x.uid).join(', '));
  console.log('    队形:', fmt(free));
  console.log('    游戏本体打 ' + RUNS + ' 次:', JSON.stringify(await s.eval(`return globalThis.__batch('uids', ${JSON.stringify(free.team.map(x => x.uid))}, ${BOSS}, ${TIER}, ${RUNS});`)));

  if (limit) {
    console.log('\n[B] 精英规则（maxLegends=' + maxLg + '，同物种只 1 只）');
    console.log('    队形:', fmt(limit));
    console.log('    游戏本体打 ' + RUNS + ' 次:', JSON.stringify(await s.eval(`return globalThis.__batch('uids', ${JSON.stringify(limit.team.map(x => x.uid))}, ${BOSS}, ${TIER}, ${RUNS});`)));
    const apart = await s.eval(`const u=${JSON.stringify(limit.team.map(x => x.uid))},G=__PCT__.Game; return u.filter((a,i)=>u.slice(0,i).some(v=>G.teamApart(G.getMon(a),G.getMon(v))));`);
    console.log('    TEAM_APART 冲突:', apart.length ? apart.join(',') : '无');
  }

  // C. 攻略 top1（同一套游戏本体打法）
  const b = ALL.bosses.find(x => x.foeId === BOSS);
  const set = b && (TIER ? (b.elites || {})[String(TIER)] : b.normal);
  const t = set && set.top10 && set.top10[0];
  if (t) {
    const specs = t.ids.map((id, i) => {
      const mb = t.monBuilds[i] || {};
      const sp = { id, s: mb.s ? 1 : 0, r: mb.r || 0 };
      const FLAV = { 辣: 'atk', 涩: 'def', 干: 'spa', 苦: 'spd', 甜: 'spe' };
      let st = null; for (const ch of (mb.lbl || '')) if (FLAV[ch]) st = FLAV[ch];
      if (st && mb.pct) { sp.t = st; sp.pct = mb.pct; }
      return sp;
    });
    console.log('\n[C] 攻略 top1：' + t.tierLabel + '（攻略标称 ' + t.winRate + '% / ' + (t.avgTurns ?? t.avgRounds) + ' 回合）');
    console.log('    队形:', t.ids.map(id => ZH[id] || id).join('  '));
    console.log('    游戏本体打 ' + RUNS + ' 次:', JSON.stringify(await s.eval(`return globalThis.__batch('specs', ${JSON.stringify(specs)}, ${BOSS}, ${TIER}, ${RUNS});`)));
  }

  await s.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
