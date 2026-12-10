// 逐发对齐（t000015）：同一队 / 同一 BOSS，把双方**每一次攻击**的 move/eff/atk/def/roll/crit/dmg
// 并排拉出来，用「实测 ÷ 无暴击无浮动预测」反推浮动区间，定位系统性偏差。
//
// 用法：
//   node tools/align.js <zoneId> <tier> [pick] [runs] [--detail] [--json out.json]
//   例：node tools/align.js 482 3 0 6 --detail
//
// 判读方式（重要）：
//   游戏公式 = floor((2L/5+2)·power·atk/def/50+2) × 本系 × 克制 × 1.06^等级差 × 暴击 × 浮动[.85,1) × 天气
//   把「实测 ÷ 该式(crit=1, roll=1)」叫 ratio，再 ÷(crit?1.5:1) 得 **隐含浮动 roll**。
//   两边都对齐时，roll 必须落在 [0.85, 1.00] 且中位 ≈0.925。
//   → roll 中位 <0.85 说明我们的预测偏高（我们打得太重）；>1.0 说明偏低（我们打得太轻）。
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');
const L = require('../src/modes/legend');
const E = require('../src/engine');
const SD = require('../src/shinyDex');

const ROOT = path.join(__dirname, '..');
const SAVE = JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;
const CFG = E.C;

const args = process.argv.slice(2);
const flag = n => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const DETAIL = flag('--detail');
const JSONOUT = opt('--json', null);
const pos = args.filter(a => !a.startsWith('--') && !(args[args.indexOf(a) - 1] || '').startsWith('--'));

const zoneId = +pos[0] || 482;
const tier = pos[1] != null ? +pos[1] : 0;
const PICK = pos[2] != null ? +pos[2] : 0;
const RUNS = pos[3] != null ? +pos[3] : 4;
// 固定工况（t000038）：默认 null = 保持游戏随机掷（对齐历史口径）；给定则两侧都钉死
//   游戏侧走官方 WEATHER.force / DAYTIME.force（bundle 里这两处都有 force 与 get forced）
//   自研侧走 E.weatherMap(WFORCE)，与 makeBoss 的 zone.weather 分支同构
const WFORCE = opt('--weather', null);
const PFORCE = opt('--phase', null);

const b = ALL.bosses.find(x => x.foeId === zoneId);
if (!b) { console.error('guide-teams-all 里没有 zone ' + zoneId); process.exit(1); }
const set = tier ? (b.elites || {})[String(tier)] : b.normal;
const t = set.top10[PICK];
if (!t) { console.error('没有该档位样本'); process.exit(1); }
// 与 gamesim 完全同构的 spec（含口味），这样面板能逐项对上
const FLAV = { 辣: 'atk', 涩: 'def', 干: 'spa', 苦: 'spd', 甜: 'spe' };
const statOf = lbl => { for (const ch of (lbl || '')) if (FLAV[ch]) return FLAV[ch]; return null; };
const specs = t.ids.map((id, i) => {
  const mb = t.monBuilds[i] || {};
  const st = statOf(mb.lbl);
  return { id, s: mb.s ? 1 : 0, r: mb.r || 0, ...(st && mb.pct ? { tm: st, pct: mb.pct } : {}) };
});
const ourTeam = specs.map(sp => {
  const m = { id: sp.id, level: 100, shiny: !!sp.s, rank: sp.r || 0, uid: 'g' + sp.id };
  if (sp.tm && sp.pct) m.taste = { h: null, up: { [sp.tm]: sp.pct } };
  return m;
});
// 闪光按地区异色图鉴阶梯（不是常数 +10%）—— 不然面板对照里闪队会整整高 10%（见 diffgame 同一处注释）
SD.annotate(SAVE, ourTeam);

// ---------- 游戏侧：逐发抓取 ----------
const HARNESS = `
  const G = __PCT__.Game, LZ = __PCT__.LegendZones, A = __PCT__.Adventure, C = __PCT__.CONFIG;
  const W = __PCT__.WEATHER, DT = __PCT__.DAYTIME;
  LZ.shut = () => false; LZ.over = () => false;
  globalThis.__PRIS = (() => { const s = JSON.parse(JSON.stringify(G.S)); s.mons = []; s.road = null; s.link = null; s.seen = {}; s.seenShiny = {}; return JSON.stringify(s); })();

  globalThis.__align = function (specs, zoneId, tier, runs, wf, pf) {
    // 统一工况：天气/时段两边都钉死，否则同一支队两次跑会落在不同天气上（t000038 的 494/T1 就是这么分叉的）
    if (wf && W && W.force) W.force(wf === 'none' ? null : wf);
    if (pf && DT && DT.force) DT.force(pf);
    const out = { runs: [], weather: null, night: null, phase: null, forced: { weather: W?.forced ?? null, phase: DT?.forced ?? null } };
    const zone = LZ.ZONES.find(z => z.id === zoneId);
    for (let r = 0; r < runs; r++) {
      const S = JSON.parse(globalThis.__PRIS);
      const team = specs.map(sp => {
        const m = G.makeMon(sp.id, 100, { shiny: !!sp.s });
        if (sp.r) m.rank = sp.r;
        if (sp.tm && sp.pct) m.taste = { h: null, n: 0, sw: {}, up: { [sp.tm]: sp.pct } };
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
      // 钉天气：node.weather 优先级高于 WEATHER.force（current(node) 先看 node），
      // 所以真正钉住要改 base.weather 本身。'none' = 抹掉 zone 自带天气；'auto' = 不动。
      if (wf && wf !== 'auto') { if (wf === 'none') delete base.weather; else base.weather = wf; }
      const node = { ...base, type: 'static', id: adv.zone.foe ?? zone.id,
                     level: tier ? 100 : (zone.level || 100), zone: zone.id, text: '' };
      if (tier) node.elite = tier;
      adv.nodes = [node]; adv.node = 0; adv.battle = null;

      const run = { done: null, turn: 0, panels: [], boss: null, hits: [], weather: null, dm: {}, node: { ch: base.ch, bg: base.bg, weather: base.weather ?? null } };
      const panelOf = m => {
        const o = { id: m.id, uid: m.uid, level: m.level, lvl: G.lvl(m), foe: !!m.foe, rank: m.rank || 0,
                    shiny: !!m.shiny, status: m.status || null, max: G.maxHp(m), stats: G.statsOf(m), types: G.DEX[m.id].types };
        return o;
      };
      const dmCache = {};
      const DM = typ => (dmCache[typ] ??= __PCT__.WEATHER.damageMult(node, typ));

      G.sandbox(S, () => {
        for (let i = 0; i < 2600; i++) {
          const evs = A.step();
          const bt = S.adv.battle;
          if (bt) {
            if (bt.turn > run.turn) run.turn = bt.turn;
            // BOSS 状态占用：每步看一眼 BOSS 身上有没有状态（t000037：怀疑我们把它睡太久）
            if (bt.enemies && bt.enemies[0]) {
              const en0 = bt.enemies[0];
              run.st = run.st || {};
              const k = en0.status || (en0.confused ? 'confusion' : null);
              if (k) run.st[k] = (run.st[k] || 0) + 1;
              run.steps = (run.steps || 0) + 1;
            }
            if (!run.panels.length) {
              run.panels = team.map(panelOf);
              const en = bt.enemies && bt.enemies[0];
              if (en) run.boss = { ...panelOf(en), elite: en.elite || 0, hpMult: en.hpMult, btPower: bt.power, btHpPower: bt.hpPower };
              run.weather = __PCT__.WEATHER.current(node);
              run.phase = __PCT__.DAYTIME.phase().key;
            }
          }
          const en = bt && bt.enemies && bt.enemies[0];
          for (const x of evs || []) {
            if (x.type === 'attack') {
              const att = S.mons.find(m => m.uid === x.uid) || (en && en.uid === x.uid ? en : null);
              const tgt = (en && x.target === en.uid) ? en : S.mons.find(m => m.uid === x.target);
              // 敌方伤害倍率：**普通回合出手**只乘 ENEMY_DAMAGE.static×bt.power；
              // 只有「被击中后的反击/爆发」才额外乘 COUNTER / BURST（事件里带 counter/rage 字段）
              const isReact = x.counter === true || x.rage === true;
              const scale = x.side === 'enemy'
                ? (C.ENEMY_DAMAGE.static ?? 1) * ((bt && bt.power) || 1) *
                  (isReact ? (x.rage ? (C.LEGEND_ZONE.BURST ?? 1) : (C.LEGEND_ZONE.COUNTER ?? 1)) : 1)
                : 1;
              run.hits.push({
                r: run.turn, side: x.side, mv: x.move && x.move.key, typ: x.move && x.move.type,
                power: x.move && x.move.power, cat: x.move && x.move.cat, acc: x.move && x.move.acc,
                eff: x.eff, crit: !!x.crit, miss: !!x.miss, nothing: !!x.nothing, multi: !!(x.hits && x.hits.length > 1),
                dmg: x.damage || 0, counter: !!x.counter, rage: !!x.rage, scale,
                dm: x.move ? DM(x.move.type) : 1,
                a: att ? panelOf(att) : null, t: tgt ? panelOf(tgt) : null,
                tHp: x.hp, tMax: x.maxHp,
              });
            }
            if (['victory', 'defeat', 'fled', 'eliteWin', 'stall'].includes(x.type)) run.done = x.type;
          }
          if (run.done) break;
        }
      });
      out.runs.push(run);
    }
    return out;
  };
  'ok';
`;

// ---------- 本地：游戏公式（crit=1 / roll=1） ----------
const STAT_FX = (CFG.STATUS_FX && CFG.STATUS_FX.STAT) || {};
const sm = (status, stat) => { const f = STAT_FX[status]; return f && f[0] === stat ? f[1] : 1; };
const CRIT_MULT = CFG.CRIT_MULT ?? 1.5;
const GAP = CFG.LEVEL_GAP ?? 1.06;

function predGame(h) {
  const { a, t: tg } = h;
  if (!a || !tg) return null;
  const phys = h.cat === 'phys';
  const atk = (phys ? a.stats.atk : a.stats.spa) * sm(a.status, phys ? 'atk' : 'spa');
  const def = Math.max(1, (phys ? tg.stats.def : tg.stats.spd) * sm(tg.status, phys ? 'def' : 'spd'));
  const stab = (a.types || []).includes(h.typ) ? 1.5 : 1;
  const base = (2 * a.lvl / 5 + 2) * h.power * atk / def / 50 + 2;
  const gap = GAP ** (a.lvl - tg.lvl);
  const v = base * stab * h.eff * gap * (h.dm ?? 1);
  return { v, atk, def, stab, base };
}

function predOurs(h, team, boss) {
  if (!h.ai) return null;
  const att = h.side === 'ally' ? team[h.ai] : boss;
  const tgt = h.side === 'ally' ? boss : team[h.ai];
  if (!att || !tgt) return null;
  const out = {};
  const v = E.rawDamage(att, tgt, h.mv, h.eff, 1, 1, undefined, out);
  return { v, ...out };
}

const med = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; };
const fmt = (x, n = 2) => (Number.isFinite(x) ? x.toFixed(n) : '-');

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9403, profile: path.join(ROOT, '_cache', '_chrome_a') });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  const ready = await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000);
  if (!ready) { console.error('游戏没起来'); process.exit(1); }
  await s.eval(HARNESS);
  const GAME = await s.eval(`return globalThis.__align(${JSON.stringify(specs)}, ${zoneId}, ${tier}, ${RUNS}, ${JSON.stringify(WFORCE)}, ${JSON.stringify(PFORCE)});`);
  await s.close();
  if (!GAME || GAME.__err) { console.error('抓取失败', JSON.stringify(GAME).slice(0, 600)); process.exit(1); }

  // ---------- 自研侧 ----------
  const zone = L.zoneOf(zoneId);
  const boss = L.makeBoss(zone, tier, ourTeam, null);
  // 自研侧同口径：makeBoss 只认 zone.weather；给了 --weather 就两侧一起钉
  if (WFORCE) boss.wx = WFORCE === 'none' ? null : E.weatherMap(WFORCE);
  // 与 fightLegend 内部同构（神兽区不吃 HP_BOOST）
  const ourUnits = ourTeam.map(m => E.unit(m, { hpBoost: 1 }));
  const ourBoss = boss;
  const ourHits = [];
  const ourRuns = [];
  for (let i = 0; i < RUNS; i++) {
    const tr = [];
    const trStat = [];
    const res = L.fightLegend(ourTeam, zoneId, tier, { traceDmg: tr, trace: trStat });
    ourRuns.push({ res, tr, trStat });
    for (const x of tr) ourHits.push({ ...x, side: x.src === 'ally' ? 'ally' : 'enemy' });
  }

  // ---------- 报告 ----------
  const g0 = GAME.runs[0];
  console.log(`\n=== ${ZH[zoneId] || zoneId} T${tier} · 攻略 ${t.winRate}% / ${t.gR ?? t.avgRounds} 回合 · ${t.namesZh.join('/')} ===`);
  console.log(`游戏侧：天气 ${g0.weather || '无'} · 时段 ${GAME.runs[0].phase} · 场次 ${RUNS}` +
    (g0.boss ? ` · BOSS ${g0.boss.id} Lv${g0.boss.lvl} rank${g0.boss.rank} elite${g0.boss.elite} power${g0.boss.btPower}` : '') +
    (WFORCE || PFORCE ? `\n工况：天气=${WFORCE === 'none' ? '未钉（已抹掉 zone 自带天气，仍按 slot 掷）' : (WFORCE ?? '随机')} 时段=${PFORCE ?? '随机'}（自研侧 wx=${boss.wx ? '有' : '无'}）` : '\n工况：未钉死（天气/时段每次随机，跨次比较需同口径）'));

  // A. 面板
  console.log('\n【A】面板对照（游戏 statsOf vs 自研 stats）');
  const rows = [];
  const gp = g0.panels, op = ourUnits;
  for (let i = 0; i < Math.max(gp.length, op.length); i++) {
    const g = gp[i], o = op[i];
    if (!g || !o) continue;
    const d = k => (o.st[k] - g.stats[k]);
    const dp = k => (g.stats[k] ? (o.st[k] / g.stats[k] - 1) * 100 : 0);
    rows.push(`  ${String(ZH[g.id] || g.id).padEnd(10, '　')} Lv${g.lvl}/R${g.rank}  血量 ${g.max}/${o.max}` +
      `  atk ${g.stats.atk}/${o.st.atk}(${dp('atk') >= 0 ? '+' : ''}${fmt(dp('atk'), 1)}%)` +
      `  def ${g.stats.def}/${o.st.def}(${fmt(dp('def'), 1)}%)` +
      `  spa ${g.stats.spa}/${o.st.spa}(${fmt(dp('spa'), 1)}%)` +
      `  spd ${g.stats.spd}/${o.st.spd}(${fmt(dp('spd'), 1)}%)` +
      `  spe ${g.stats.spe}/${o.st.spe}(${fmt(dp('spe'), 1)}%)`);
  }
  if (g0.boss) {
    const gb = g0.boss, ob = ourBoss;
    const dp = k => (gb.stats[k] ? (ob.st[k] / gb.stats[k] - 1) * 100 : 0);
    rows.push(`  ${('★BOSS ' + (ZH[gb.id] || gb.id)).padEnd(10, '　')} Lv${gb.lvl}/R${gb.rank}/T${gb.elite}  血量 ${gb.max}/${ob.max}` +
      `  atk ${gb.stats.atk}/${ob.st.atk}(${fmt(dp('atk'), 1)}%)` +
      `  def ${gb.stats.def}/${ob.st.def}(${fmt(dp('def'), 1)}%)` +
      `  spa ${gb.stats.spa}/${ob.st.spa}(${fmt(dp('spa'), 1)}%)` +
      `  spd ${gb.stats.spd}/${ob.st.spd}(${fmt(dp('spd'), 1)}%)` +
      `  spe ${gb.stats.spe}/${ob.st.spe}(${fmt(dp('spe'), 1)}%)`);
    rows.push(`  BOSS 旋钮：游戏 power ${gb.btPower} hpPower ${gb.btHpPower} hpMult ${gb.hpMult} ｜ 自研 power ${ob.power} knobs ${JSON.stringify(ob.knobs)}`);
  }
  console.log(rows.join('\n'));

  // D. 结局与出手结构（t000037：强队被高估 —— 先看「游戏怎么结束的」和「每回合几个人出手」）
  const gDone = {}; for (const r of GAME.runs) gDone[r.done || '?'] = (gDone[r.done || '?'] || 0) + 1;
  const sDone = {};
  for (const r of ourRuns) {
    const k = r.res.win ? '胜利' : (r.res.alive === 0 ? '全灭' : (r.res.stall ? 'stall' : '回合上限'));
    sDone[k] = (sDone[k] || 0) + 1;
  }
  const cnt = o => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(' / ') || '-';
  const gRuns = GAME.runs.map(r => ({ turns: r.turn || 0, a: r.hits.filter(h => h.side === 'ally').length, b: r.hits.filter(h => h.side === 'enemy').length }));
  // 口径修正（t000038）：游戏侧 `x.type==='attack'` 含未命中与纯状态招；自研侧 traceDmg 只记**造成伤害**的事件。
  // 拿两者直接比会把「未命中/状态招」当成「没出手」。这里拆成两列：命中数（可比伤害）与出手次数（st.allyAtk，含未命中/状态招）。
  const sRuns = ourRuns.map(r => ({
    turns: r.res.rounds,
    a: r.tr.filter(x => x.src === 'ally').length,
    b: r.tr.filter(x => x.src !== 'ally').length,
    atk: (r.trStat && r.trStat[0] && r.trStat[0].allyAtk) || 0,
    batk: (r.trStat && r.trStat[0] && r.trStat[0].bossAct) || 0,
  }));
  const per = (arr, key) => arr.map(x => x[key] / Math.max(1, x.turns));
  console.log('\n【D】结局与出手结构（游戏 vs 自研）');
  console.log(`  结局：游戏 ${cnt(gDone)} ｜ 自研 ${cnt(sDone)}`);
  console.log(`  回合：游戏 ${fmt(med(gRuns.map(x => x.turns)), 1)} ｜ 自研 ${fmt(med(sRuns.map(x => x.turns)), 1)}`);
  console.log(`  我方命中/回合：游戏 ${fmt(med(per(gRuns, 'a')), 2)} ｜ 自研 ${fmt(med(per(sRuns, 'a')), 2)}`);
  console.log(`  我方出手/回合：游戏 ${fmt(med(per(gRuns, 'a')), 2)} ｜ 自研 ${fmt(med(per(sRuns, 'atk')), 2)}（含未命中/纯状态招）`);
  console.log(`  敌方命中/回合：游戏 ${fmt(med(per(gRuns, 'b')), 2)} ｜ 自研 ${fmt(med(per(sRuns, 'b')), 2)}`);
  const byTurn = (hits, pred) => { const m = {}; for (const h of hits) if (pred(h)) m[h.r] = (m[h.r] || 0) + 1; return m; };
  const line = (m, n) => Array.from({ length: n }, (_, i) => m[i] || 0).join(' ');
  const ga = byTurn(GAME.runs[0].hits, h => h.side === 'ally'), gb = byTurn(GAME.runs[0].hits, h => h.side === 'enemy');
  const sa = byTurn(ourRuns[0].tr, x => x.src === 'ally'), sb = byTurn(ourRuns[0].tr, x => x.src !== 'ally');
  console.log(`  第1场 我方每回合：游戏 [${line(ga, GAME.runs[0].turn + 1)}]`);
  console.log(`  ${' '.repeat(17)}自研 [${line(sa, ourRuns[0].res.rounds + 1)}]`);
  console.log(`  第1场 敌方每回合：游戏 [${line(gb, GAME.runs[0].turn + 1)}]`);
  console.log(`  ${' '.repeat(17)}自研 [${line(sb, ourRuns[0].res.rounds + 1)}]`);
  const stAll = {}; let stSteps = 0;
  for (const r of GAME.runs) { stSteps += r.steps || 0; for (const [k, v] of Object.entries(r.st || {})) stAll[k] = (stAll[k] || 0) + v; }
  const stTot = Object.values(stAll).reduce((a, b) => a + b, 0);
  console.log(`  游戏 BOSS 带状态的步数占比：${fmt(stTot / Math.max(1, stSteps) * 100, 1)}%  （${cnt(stAll)}）`);
  const zeroR = sRuns.filter(x => x.b === 0).length, zeroG = gRuns.filter(x => x.b === 0).length;
  console.log(`  整回合 BOSS 一次没出手的场次：游戏 ${zeroG}/${gRuns.length} ｜ 自研 ${zeroR}/${sRuns.length}`);
  // 总量标量：一场里双方各打出多少伤害（比中位更不容易被目标分布带偏）
  const gDmgE = GAME.runs.map(r => r.hits.filter(h => h.side === 'enemy').reduce((a, h) => a + (h.dmg || 0), 0));
  const gDmgA = GAME.runs.map(r => r.hits.filter(h => h.side === 'ally').reduce((a, h) => a + (h.dmg || 0), 0));
  const sDmgE = ourRuns.map(r => r.tr.filter(x => x.src !== 'ally').reduce((a, x) => a + (x.d || 0), 0));
  const sDmgA = ourRuns.map(r => r.tr.filter(x => x.src === 'ally').reduce((a, x) => a + (x.d || 0), 0));
  console.log(`  每场敌方总伤害：游戏 ${fmt(med(gDmgE), 0)} ｜ 自研 ${fmt(med(sDmgE), 0)} ｜ 自研/游戏 ${fmt(med(gDmgE) ? med(sDmgE) / med(gDmgE) : NaN, 3)}`);
  console.log(`  每场我方总伤害：游戏 ${fmt(med(gDmgA), 0)} ｜ 自研 ${fmt(med(sDmgA), 0)} ｜ 自研/游戏 ${fmt(med(gDmgA) ? med(sDmgA) / med(gDmgA) : NaN, 3)}`);

  // t000037：counter 抑制 / burst 触发 —— 定位「敌方出手/回合 差 0.9」的来源
  // 游戏侧：我方命中 → rage+1 → BOSS 立刻反击（counter）或爆发（rage）
  //   反击抑制 = 我方有效命中数 − counter 次数 − burst 次数
  //   burst 一次打全队多个目标 → 按「连续 rage 段」计 1 次
  const gCB = GAME.runs.map(r => {
    let ah = 0, cc = 0, bc = 0, lastRage = false;
    for (const h of r.hits) {
      if (h.side === 'ally') { if (!h.miss && !h.nothing && h.dmg > 0) ah++; lastRage = false; }
      else if (h.rage) { if (!lastRage) bc++; lastRage = true; }
      else { lastRage = false; if (h.counter) cc++; }
    }
    return { ah, cc, bc, sup: ah - cc - bc };
  });
  const sCB = ourRuns.map(r => {
    const s = (r.trStat && r.trStat[0]) || {};
    return { ah: s.allyHit || 0, cc: s.counter || 0, bc: s.burst || 0, sup: s.counterSuppress || 0 };
  });
  console.log(`  ── counter/burst 拆解（每场均值）──`);
  console.log(`  我方有效命中：游戏 ${fmt(med(gCB.map(x => x.ah)), 1)} ｜ 自研 ${fmt(med(sCB.map(x => x.ah)), 1)}`);
  console.log(`  counter 触发：游戏 ${fmt(med(gCB.map(x => x.cc)), 1)} ｜ 自研 ${fmt(med(sCB.map(x => x.cc)), 1)}`);
  console.log(`  burst 触发：  游戏 ${fmt(med(gCB.map(x => x.bc)), 1)} ｜ 自研 ${fmt(med(sCB.map(x => x.bc)), 1)}`);
  console.log(`  counter 抑制：游戏 ${fmt(med(gCB.map(x => x.sup)), 1)} ｜ 自研 ${fmt(med(sCB.map(x => x.sup)), 1)}  （= 我方命中 − counter − burst）`);

  // t000037：BOSS 招式 × 来源分解 —— 定位「同一招两边伤害一致，但总伤不同」的分布原因
  const gSrcMv = {};
  for (const r of GAME.runs) for (const h of r.hits) {
    if (h.side !== 'enemy' || !h.mv) continue;
    const src = h.rage ? 'burst' : h.counter ? 'counter' : 'normal';
    const k = src + ':' + h.mv;
    gSrcMv[k] = (gSrcMv[k] || 0) + 1;
  }
  const sSrcMv = {};
  for (const r of ourRuns) for (const x of r.tr) {
    if (x.src === 'ally') continue;
    const src = x.src === 'burst' ? 'burst' : x.src === 'counter' ? 'counter' : 'normal';
    const k = src + ':' + x.k;
    sSrcMv[k] = (sSrcMv[k] || 0) + 1;
  }
  const allSM = [...new Set([...Object.keys(gSrcMv), ...Object.keys(sSrcMv)])].sort();
  console.log(`  ── BOSS 招式×来源（${RUNS} 场总计）──`);
  for (const k of allSM) {
    const g = gSrcMv[k] || 0, s = sSrcMv[k] || 0;
    if (g + s < 3) continue;
    console.log(`    ${k.padEnd(28)} 游戏 ${String(g).padStart(4)} ｜ 自研 ${String(s).padStart(4)} ｜ Δ ${String(s - g).padStart(5)}`);
  }

  // B. 逐发：把游戏的每一发配上自研的预测
  const gHits = [];
  for (const run of GAME.runs) for (const h of run.hits) if (!h.miss && !h.nothing && h.dmg > 0) gHits.push(h);

  // 自研的每一发：atk/def/roll/crit 全部取**战斗内实况**（legend.js 的 TRD 里带出来的 out）
  const oRecs = [];
  for (const h of ourHits) {
    if (!h.d || h.d <= 0) continue;
    oRecs.push({
      side: h.side, mv: h.k, eff: h.e, d: h.d, atk: h.atk, def: h.def,
      crit: h.crit > 1 ? CRIT_MULT : 1, roll: h.roll, ratio: h.roll, mul: h.mul ?? 1, wx: h.wx,
      // 同式预测（用**本次战斗**的 atk/def/暴击/浮动），用来验证我们自己的取整链没有偏差
      pred: h.base != null ? Math.max(1, Math.floor(h.base * h.stab * h.e * h.gap * (h.crit || 1) * (h.roll || 1) * (h.wx ?? 1))) : NaN,
    });
  }

  console.log('\n【B】逐发对齐');
  console.log('  游戏侧 roll = 实测 ÷ 游戏公式(该发 atk/def/eff/天气, crit=1, roll=1) ÷ 暴击 → 应落在 [0.85,1.00]，中位 0.925');
  console.log('  自研侧 roll = 战斗内实际掷出的浮动值（rawDamage 的 out.roll），同时核对 atk/def/eff 与游戏是否一致');

  const gRecs = gHits.map(h => {
    const p = predGame(h);
    const denom = p ? p.v * (h.scale || 1) : 0;
    return {
      side: h.side, mv: h.mv, dmg: h.dmg, pred: p ? p.v : 0, atk: p ? p.atk : 0, def: p ? p.def : 0,
      eff: h.eff, crit: h.crit ? CRIT_MULT : 1, dm: h.dm, scale: h.scale, multi: !!h.multi,
      // 多段招：事件里的 power 是**合计**期望，而伤害是「每段各自浮动+暴击」的实测和，
      // 两者的比值不是浮动值本身（方差极大），不进 roll 统计，只比均伤。
      ratio: h.multi ? NaN : (denom > 0 ? h.dmg / denom / (h.crit ? CRIT_MULT : 1) : NaN), raw: h,
    };
  });

  const grp = list => {
    const g = {};
    for (const x of list) (g[x.mv] = g[x.mv] || []).push(x);
    return Object.entries(g).map(([k, v]) => ({
      k, n: v.length,
      roll: med(v.map(x => x.ratio).filter(Number.isFinite)),
      dmg: med(v.map(x => x.dmg ?? x.d)),
      atk: med(v.map(x => x.atk)), def: med(v.map(x => x.def)), eff: med(v.map(x => x.eff)),
    })).sort((a, b) => b.n - a.n);
  };

  for (const side of ['enemy', 'ally']) {
    const label = side === 'enemy' ? 'BOSS 出手' : '我方出手';
    const gl = gRecs.filter(x => x.side === side);
    const ol = oRecs.filter(x => x.side === side);
    const gr = gl.map(x => x.ratio).filter(Number.isFinite);
    const orr = ol.map(x => x.roll).filter(Number.isFinite);
    const dmgG = med(gl.map(x => x.dmg)), dmgO = med(ol.map(x => x.d));
    console.log(`\n  ── ${label} ──  游戏 ${gl.length} 发 / 自研 ${ol.length} 发`);
    console.log(`     roll：游戏 中位 ${fmt(med(gr), 3)} (P10 ${fmt(pct(gr, .1), 3)} / P90 ${fmt(pct(gr, .9), 3)})` +
      ` ｜ 自研 中位 ${fmt(med(orr), 3)} (P10 ${fmt(pct(orr, .1), 3)} / P90 ${fmt(pct(orr, .9), 3)})`);
    console.log(`     单发中位伤害：游戏 ${fmt(dmgG, 0)} ｜ 自研 ${fmt(dmgO, 0)} ｜ 自研/游戏 ${fmt(dmgG ? dmgO / dmgG : NaN, 3)}`);
    const tg = grp(gl), to = grp(ol);
    const keys = [...new Set([...tg.map(x => x.k), ...to.map(x => x.k)])];
    const cell = (v, f) => String(v == null ? '-' : f).padStart(9);
    console.log('     ' + '招式'.padEnd(16, '　') + '  游戏n    atk/def   eff     均伤     roll  ‖  自研n    atk/def   eff     均伤     roll  ‖ 伤比');
    for (const k of keys) {
      const a = tg.find(x => x.k === k), c = to.find(x => x.k === k);
      const ad = a ? `${Math.round(a.atk)}/${Math.round(a.def)}` : '-';
      const cd = c ? `${Math.round(c.atk)}/${Math.round(c.def)}` : '-';
      const rr = a && c ? (a.dmg ? c.dmg / a.dmg : NaN) : NaN;
      console.log('     ' + String(k).padEnd(16, '　') +
        String(a ? a.n : 0).padStart(6) + cell(a ? ad : null, ad) + cell(a ? a.eff : null, fmt(a ? a.eff : NaN, 1)) +
        cell(a ? a.dmg : null, fmt(a ? a.dmg : NaN, 0)) + cell(a ? a.roll : null, fmt(a ? a.roll : NaN, 3)) + '  ‖' +
        String(c ? c.n : 0).padStart(6) + cell(c ? cd : null, cd) + cell(c ? c.eff : null, fmt(c ? c.eff : NaN, 1)) +
        cell(c ? c.dmg : null, fmt(c ? c.dmg : NaN, 0)) + cell(c ? c.roll : null, fmt(c ? c.roll : NaN, 3)) + '  ‖' +
        cell(null, fmt(rr, 3)));
    }
  }

  if (DETAIL) {
    console.log('\n【C】逐发明细（前 40 发，游戏）');
    console.log('     r  侧  招式                 eff  crit  atk/def        dm   scale  实测  预测(ours式)  roll');
    for (const x of gRecs.slice(0, 40)) {
      const h = x.raw;
      console.log('     ' + String(h.r).padStart(2) + '  ' + (h.side === 'enemy' ? 'B' : 'A') + '  ' +
        String(h.mv).padEnd(18, '　') + String(h.eff).padStart(3) + String(h.crit ? '  ✳' : '   ').padStart(5) +
        `  ${String(x.atk).padStart(4)}/${String(x.def).padEnd(4)}` + String(fmt(x.dm, 2)).padStart(6) +
        String(fmt(h.scale, 2)).padStart(7) + String(h.dmg).padStart(6) + String(fmt(x.pred, 0)).padStart(12) +
        String(fmt(x.ratio, 3)).padStart(7));
    }
  }

  if (JSONOUT) {
    fs.writeFileSync(JSONOUT, JSON.stringify({ zoneId, tier, pick: PICK, runs: RUNS, game: GAME, ours: oRecs.map(x => ({ ...x })), gRecs }, null, 1));
    console.log('\nwritten ' + JSONOUT);
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
