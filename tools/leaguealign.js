// 联盟逐发对齐：拿游戏本体跑「单个四天王/冠军」这一场，把双方每一次攻击并排，
// 再和我们 buildFoes / fightPair 的口径逐项比（面板、血量、每发伤害）。
// 用法：node tools/leaguealign.js [region] [tier] [memberIndex] [runs] [uids...]
//   memberIndex: 0=四天王1 … 4=冠军
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');
const E = require('../src/engine');
const LM = require('../src/modes/league.js');

const ROOT = path.join(__dirname, '..');
const REG = process.argv[2] || 'kanto';
const TIER = +(process.argv[3] || 3);
const MI = +(process.argv[4] || 4);
const RUNS = +(process.argv[5] || 4);
const UIDS = process.argv.slice(6);
const CFG = E.C;

const HARNESS = `
  const G = __PCT__.Game, A = __PCT__.Adventure, C = __PCT__.CONFIG, S = __PCT__.STORY;
  globalThis.__PRIS = (() => { const s = JSON.parse(JSON.stringify(G.S)); s.mons = []; s.road = null; s.link = null; return JSON.stringify(s); })();
  globalThis.__stage = function (reg, tier, mi, runs, uids) {
    const chs = S.chaptersOf(reg).filter(c => S.CHAPTERS[c] && S.CHAPTERS[c].league);
    const ch = chs[mi];
    const steps = S.CHAPTERS[ch].steps;
    const gym = steps.find(v => v.kind === 'gym');
    const base = { name: gym.name, bg: gym.bg, fallback: gym.fallback, scene: gym.scene, ch };
    const node = { ...base, type: 'gym',
      gym: { ...gym, badge: null, keep: false, power: (gym.power || 1) * (C.ELITE.LEAGUE.POWER[tier] ?? 1) },
      leagueElite: tier, team: gym.team.map(([id]) => [id, C.MAX_LEVEL]) };

    const src = JSON.parse(localStorage.getItem('gachamon-save-v1') || '{}');
    const all = src.mons || [];
    const mons0 = uids.length ? uids.map(u => all.find(m => m.uid === u)).filter(Boolean) : all.slice(0, 6);
    const out = { leader: gym.leader, power: node.gym.power, team: mons0.map(m => m.id), runs: [] };

    const panelOf = m => ({ id: m.id, level: m.level, lvl: G.lvl(m), rank: m.rank || 0, elite: m.elite || 0,
      foe: !!m.foe, hpMult: m.hpMult, max: G.maxHp(m), hp: G.curHp(m), status: m.status || null,
      stats: G.statsOf(m), types: G.DEX[m.id].types });

    for (let r = 0; r < runs; r++) {
      const S2 = JSON.parse(globalThis.__PRIS);
      const mons = JSON.parse(JSON.stringify(mons0));
      S2.mons = mons; S2.team = mons.map(m => m.uid); S2.road = S2.team.slice();
      const run = { done: null, turn: 0, panels: null, foes: null, hits: [] };
      try {
        G.sandbox(S2, () => {
          try { G.enterRegion(reg); } catch (e) {}
          const z = S2.adv;
          z.event = null; z.tower = null; z.pending = null; z.zone = null;
          z.league = { reg, tier, back: z.chapter, tries: 1 };
          z.nodes = [{ ...base, name: 'heal', type: 'heal', bg: 'pokecenter' }, JSON.parse(JSON.stringify(node))];
          z.node = 0; z.battle = null;
          const idx = new Map(mons.map((m, i) => [m.uid, i]));
          for (let i = 0; i < 4000; i++) {
            const evs = A.step();
            const bt = S2.adv.battle;
            if (bt && bt.kind === 'gym') {
              if (bt.turn > run.turn) run.turn = bt.turn;
              if (!run.panels) {
                run.panels = mons.map(panelOf);
                run.foes = (bt.enemies || []).map(panelOf);
              }
              const byUid = new Map();
              for (const m of mons) byUid.set(m.uid, m);
              for (const e of bt.enemies || []) byUid.set(e.uid, e);
              for (const x of evs || []) {
                if (x.type !== 'attack') continue;
                const att = byUid.get(x.uid), tgt = byUid.get(x.target);
                run.hits.push({ r: run.turn, side: x.side, mv: x.move && x.move.key, typ: x.move && x.move.type,
                  power: x.move && x.move.power, cat: x.move && x.move.cat, eff: x.eff, crit: !!x.crit,
                  miss: !!x.miss, dmg: x.damage || 0, multi: !!(x.hits && x.hits.length > 1),
                  a: att ? { id: att.id, lvl: G.lvl(att), rank: att.rank || 0, status: att.status || null, stats: G.statsOf(att), types: G.DEX[att.id].types } : null,
                  t: tgt ? { id: tgt.id, lvl: G.lvl(tgt), rank: tgt.rank || 0, status: tgt.status || null, stats: G.statsOf(tgt), types: G.DEX[tgt.id].types } : null });
              }
            }
            for (const e of evs || []) {
              if (e.type === 'defeat' || e.type === 'fled') run.done = e.type;
              if (e.type === 'victory') run.done = 'win';
            }
            if (run.done) break;
          }
        });
      } catch (e) { run.done = 'ERR ' + e; }
      out.runs.push(run);
    }
    return out;
  };
  'ok';
`;

const STAT_FX = (CFG.STATUS_FX && CFG.STATUS_FX.STAT) || {};
const sm = (status, stat) => { const f = STAT_FX[status]; return f && f[0] === stat ? f[1] : 1; };
const GAP = CFG.LEVEL_GAP ?? 1.06;
const CRIT = CFG.CRIT_MULT ?? 1.5;

// 训练师/馆主侧还有一层伤害倍率：pn() = GYM_DAMAGE × gym.power（bundle 1025634）
function predGame(h, gymMul = 1) {
  const { a, t } = h;
  if (!a || !t) return null;
  const phys = h.cat === 'phys';
  const atk = (phys ? a.stats.atk : a.stats.spa) * sm(a.status, phys ? 'atk' : 'spa');
  const def = Math.max(1, (phys ? t.stats.def : t.stats.spd) * sm(t.status, phys ? 'def' : 'spd'));
  const stab = (a.types || []).includes(h.typ) ? 1.5 : 1;
  const base = (2 * a.lvl / 5 + 2) * h.power * atk / def / 50 + 2;
  const mul = h.side === 'enemy' ? gymMul : 1;
  return { v: base * stab * h.eff * GAP ** (a.lvl - t.lvl) * mul, atk, def };
}

const med = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; };
const f = (x, n = 2) => (Number.isFinite(x) ? x.toFixed(n) : '-');

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9409, profile: path.join(ROOT, '_cache', '_chrome_la') });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  if (!await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000)) { console.error('游戏没起来'); process.exit(1); }
  await s.eval(HARNESS);
  const res = await s.eval(`return globalThis.__stage(${JSON.stringify(REG)}, ${TIER}, ${MI}, ${RUNS}, ${JSON.stringify(UIDS)});`);
  await s.close();
  if (!res || res.__err) { console.error('失败', JSON.stringify(res).slice(0, 500)); process.exit(1); }

  const r0 = res.runs.find(r => r.panels) || res.runs[0];
  console.log(`\n=== ${REG} 精英${TIER} · ${res.leader}（power ${res.power}）· ${RUNS} 场 ===`);
  console.log(`结果：${res.runs.map(r => r.done + '@' + r.turn).join('  ')}`);

  // ---------- 面板对照 ----------
  const mem = LM.LG.byReg[REG].members[MI];
  const ourFoes = LM.buildFoes(mem);
  const save = JSON.parse(saveText);
  const ourAllies = (UIDS.length ? UIDS.map(u => save.mons.find(m => m.uid === u)) : save.mons.slice(0, 6))
    .filter(Boolean).map(m => E.unit(m));

  console.log('\n【A】敌方（游戏 vs 自研 buildFoes）');
  console.log('    #   id  Lv/Rk/El  hpMult   游戏max   自研max   比    atk 游戏/自研   def 游戏/自研');
  for (let i = 0; i < (r0.foes || []).length; i++) {
    const g = r0.foes[i], o = ourFoes[i];
    if (!g) continue;
    console.log('    ' + String(i).padStart(2) + String(g.id).padStart(5) + '  ' +
      `${g.lvl}/${g.rank}/${g.elite}`.padEnd(9) + f(g.hpMult, 3).padStart(7) +
      String(g.max).padStart(9) + (o ? String(o.max).padStart(9) + f(g.max / o.max, 2).padStart(6) : '        -') +
      (o ? '   ' + g.stats.atk + '/' + o.st.atk + '   ' + g.stats.def + '/' + o.st.def : ''));
  }
  console.log('\n【B】我方（游戏 vs 自研 E.unit）');
  for (let i = 0; i < (r0.panels || []).length; i++) {
    const g = r0.panels[i], o = ourAllies[i];
    if (!g) continue;
    console.log('    ' + String(i).padStart(2) + String(g.id).padStart(5) + '  ' +
      `${g.lvl}/R${g.rank}`.padEnd(9) + '        ' + String(g.max).padStart(9) +
      (o ? String(o.max).padStart(9) + f(g.max / o.max, 2).padStart(6) : '        -') +
      (o ? '   ' + g.stats.atk + '/' + o.st.atk + '   ' + g.stats.def + '/' + o.st.def : ''));
  }

  // ---------- 逐发 ----------
  const hits = [];
  for (const r of res.runs) for (const h of r.hits) if (!h.miss && h.dmg > 0 && !h.multi) hits.push(h);
  console.log('\n【C】逐发（ratio = 实测 ÷ 游戏公式(crit=1,roll=1) ÷暴击 → 应在 [0.85,1.00]，中位 0.925）');
  for (const side of ['enemy', 'ally']) {
    const list = hits.filter(h => h.side === side);
    const rec = list.map(h => {
      const p = predGame(h, CFG.GYM_DAMAGE * res.power);
      return p ? { ...h, pred: p.v, atk: p.atk, def: p.def, ratio: h.dmg / p.v / (h.crit ? CRIT : 1) } : null;
    }).filter(Boolean);
    const rs = rec.map(x => x.ratio).filter(Number.isFinite);
    console.log(`\n  ── ${side === 'enemy' ? 'BOSS/对手出手' : '我方出手'} ──  ${rec.length} 发`);
    console.log(`     ratio 中位 ${f(med(rs), 3)}  P10 ${f(pct(rs, .1), 3)}  P90 ${f(pct(rs, .9), 3)}  ｜ 单发中位 ${f(med(rec.map(x => x.dmg)), 0)}`);
    const g = {};
    for (const x of rec) (g[x.mv] = g[x.mv] || []).push(x);
    for (const [k, v] of Object.entries(g).sort((a, b) => b[1].length - a[1].length).slice(0, 8)) {
      console.log('     ' + String(k).padEnd(16, '　') + String(v.length).padStart(4) + ' 发' +
        '  atk/def ' + Math.round(med(v.map(x => x.atk))) + '/' + Math.round(med(v.map(x => x.def))) +
        '  eff ' + f(med(v.map(x => x.eff)), 1) +
        '  均伤 ' + f(med(v.map(x => x.dmg)), 0) +
        '  ratio ' + f(med(v.map(x => x.ratio)), 3));
    }
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
