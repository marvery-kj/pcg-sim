// 游戏本体逐事件回放：同一队 / 同一 BOSS，把双方每一次攻击打出来，跟自研引擎对照
// 用法：node tools/gametrace.js <zoneId> <tier> [top10 序号] [场数]
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');

const ROOT = path.join(__dirname, '..');
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;

const zoneId = +process.argv[2] || 482;
const tier = process.argv[3] != null ? +process.argv[3] : 3;
const PICK = process.argv[4] != null ? +process.argv[4] : 0;
const RUNS = process.argv[5] != null ? +process.argv[5] : 1;

const b = ALL.bosses.find(x => x.foeId === zoneId);
const set = tier ? (b.elites || {})[String(tier)] : b.normal;
const t = set.top10[PICK];
const specs = t.ids.map((id, i) => ({ id, s: t.monBuilds[i].s ? 1 : 0, r: t.monBuilds[i].r || 0, n: t.namesZh[i] }));

const HARNESS = `
  const G = __PCT__.Game, LZ = __PCT__.LegendZones, A = __PCT__.Adventure, C = __PCT__.CONFIG;
  LZ.shut = () => false; LZ.over = () => false;
  globalThis.__PRIS = (() => { const s = JSON.parse(JSON.stringify(G.S)); s.mons = []; s.road = null; s.link = null; s.seen = {}; s.seenShiny = {}; return JSON.stringify(s); })();

  globalThis.__trace = function (specs, zoneId, tier, runs) {
    const out = [];
    for (let r = 0; r < runs; r++) {
      const S = JSON.parse(globalThis.__PRIS);
      const zone = LZ.ZONES.find(z => z.id === zoneId);
      const team = specs.map(sp => {
        const m = G.makeMon(sp.id, 100, { shiny: !!sp.s });
        if (sp.r) m.rank = sp.r;
        m.reg = zone.region;
        return m;
      });
      S.mons = team; S.team = team.map(m => m.uid); S.road = S.team.slice();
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
      adv.nodes = [node]; adv.node = 0; adv.battle = null;

      const idx = new Map(team.map((m, i) => [m.uid, i]));
      const ev = []; let done = null, turn = 0, allyField = 0, allyZero = 0, bossZero = 0, calmMax = 0, lastCalm = null, bossMax = 0, bossHp = 0, bossHeal = 0, prevHp = null, bossInfo = null, heals = [];
      G.sandbox(S, () => {
        for (let i = 0; i < 2600; i++) {
          const e = A.step();
          const bt = S.adv.battle;
          if (bt) {
            if (bt.turn > turn) turn = bt.turn;
            if (bt.allies && bt.allies.length > allyField) allyField = bt.allies.length;
            if (bt.calm != null && bt.calm > calmMax) calmMax = bt.calm;
            const en = bt.enemies && bt.enemies[0];
            if (en) { if (prevHp != null && en.hp > prevHp + 1) { bossHeal += en.hp - prevHp; heals.push({ r: bt.turn, plus: Math.round(en.hp - prevHp), to: Math.round(en.hp) }); } prevHp = en.hp;
              if (!bossMax) { bossMax = G.maxHp(en); bossInfo = { id: en.id, lv: en.level, rank: en.rank, elite: en.elite, hpMult: en.hpMult, power: bt.power, hpPower: bt.hpPower, stats: G.statsOf(en) }; } bossHp = en.hp; }
          }
          for (const x of e || []) {
            if (x.type === 'attack') { if (!x.damage) { x.side === 'enemy' ? bossZero++ : allyZero++; } }
            if (x.type === 'attack') ev.push({ r: turn, side: x.side, mv: x.move && x.move.key, typ: x.move && x.move.type, dmg: x.damage,
              tgt: x.target ? idx.get(x.target) ?? 'boss' : null, src: x.uid ? idx.get(x.uid) ?? 'boss' : null });
            if (x.type === 'victory') done = 'victory';
            if (x.type === 'eliteWin') done = 'eliteWin';
            if (x.type === 'fled' || x.type === 'defeat') done = x.type;
            if (x.type === 'status' && x.side === 'enemy' && x.status) ev.push({ r: turn, status: x.status, what: x.what, on: 'boss' });
          }
          if (done) break;
        }
      });
      out.push({ done, turn, bossMax: Math.round(bossMax), bossHp: Math.round(bossHp), bossHeal: Math.round(bossHeal), heals, bossInfo, ev, allyField, allyZero, bossZero, calmMax,
        allies: team.map(m => ({ id: m.id, lv: m.level, rank: m.rank || 0, shiny: !!m.shiny, max: G.maxHp(m), stats: G.statsOf(m) })) });
    }
    return out;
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

  const res = await s.eval(`return globalThis.__trace(${JSON.stringify(specs)}, ${zoneId}, ${tier}, ${RUNS});`);
  console.log(`${ZH[zoneId]} T${tier}  攻略 ${t.winRate}% / ${t.avgTurns ?? t.avgRounds} 回合  队: ${t.namesZh.join('/')}`);
  for (const run of res) {
    console.log(`\n--- 一场：${run.done} ${run.turn} 回合  bossMax ${run.bossMax} 剩 ${run.bossHp}  回血合计 ${run.bossHeal}  ${JSON.stringify(run.bossInfo)}`);
    if (run.heals.length) console.log('  回血事件:', JSON.stringify(run.heals.slice(0, 6)));
    let bossHits = 0, bossDmg = 0, allyHits = 0, allyDmg = 0;
    for (const x of run.ev) {
      if (x.side === 'enemy') { bossHits++; bossDmg += x.dmg || 0; }
      if (x.side === 'ally') { allyHits++; allyDmg += x.dmg || 0; }
    }
    console.log(`汇总：BOSS 攻击 ${bossHits} 次(0伤 ${run.bossZero}) 总伤 ${bossDmg} ｜ 我方攻击 ${allyHits} 次(0伤 ${run.allyZero}) 总伤 ${allyDmg} ｜ 场上最多 ${run.allyField} 只 ｜ calm 峰值 ${run.calmMax}`);
    const head = run.ev.slice(0, 24).map(x => x.status ? `[${x.status}:${x.what}]` : `${x.side === 'enemy' ? 'BOSS' : '我' + x.src} ${x.mv}(${x.typ}) → ${x.side === 'enemy' ? '我' + x.tgt : 'BOSS'} ${x.dmg}`);
    const byR = {};
    for (const x of run.ev) if (x.side) { const k = x.r; (byR[k] = byR[k] || { a: 0, b: 0 }); if (x.side === 'ally') byR[k].a++; else byR[k].b++; }
    console.log('  前 4 回合出手数(游戏): ' + [0,1,2,3].map(k => 'r' + k + ' 我' + ((byR[k]||{}).a||0) + '/BOSS' + ((byR[k]||{}).b||0)).join('  '));
    if (run.allies) console.log('  我方面板(游戏): ' + run.allies.map(a => `${a.id}${a.shiny?'✦':''}R${a.rank} hp${a.max} atk${a.stats.atk} def${a.stats.def} spa${a.stats.spa} spd${a.stats.spd} spe${a.stats.spe}`).join(' | '));
    console.log('  前 24 条：'); head.forEach(h => console.log('   ', h));
  }

  await s.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
