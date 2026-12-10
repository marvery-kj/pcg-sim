// 逐发对齐 · 批量版（t000018）：60 个神兽区 × 一个档位全扫，
// 输出每个 BOSS 的「游戏侧隐含浮动 ratio」中位/P10/P90，按偏离 0.925 排序。
//
// 用法：
//   node tools/alignall.js [tier] [runs] [--boss 482,145] [--json out-alignall.json] [--detail 482]
//
// 判读：ratio = 实测 ÷ 公式(该发真实 atk/def/eff/天气, crit=1, roll=1) ÷ 暴击。
//   公式与面板都对 → 必须落在 [0.85, 1.00]、中位 0.925。
//   中位 <0.85 说明我们对这个 BOSS 的预测偏高，>1.0 说明偏低。
//   多段招不进统计（实测和 ÷ 合计期望威力不是浮动值本身，方差极大），只比均伤。
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');
const L = require('../src/modes/legend');
const E = require('../src/engine');

const ROOT = path.join(__dirname, '..');
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;
const CFG = E.C;

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const pos = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) { i++; continue; }
  pos.push(args[i]);
}
const TIER = pos[0] != null ? +pos[0] : 3;
const RUNS = pos[1] != null ? +pos[1] : 4;
const ONLY = opt('--boss', null) ? new Set(opt('--boss').split(',').map(Number)) : null;
const JSONOUT = opt('--json', null);
const DETAIL = opt('--detail', null) ? +opt('--detail') : null;

const HARNESS = `
  const G = __PCT__.Game, LZ = __PCT__.LegendZones, A = __PCT__.Adventure, C = __PCT__.CONFIG;
  LZ.shut = () => false; LZ.over = () => false;
  globalThis.__PRIS = (() => { const s = JSON.parse(JSON.stringify(G.S)); s.mons = []; s.road = null; s.link = null; s.seen = {}; s.seenShiny = {}; return JSON.stringify(s); })();

  globalThis.__align = function (specs, zoneId, tier, runs) {
    const out = { runs: [], weather: null, phase: null };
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
      const node = { ...base, type: 'static', id: adv.zone.foe ?? zone.id,
                     level: tier ? 100 : (zone.level || 100), zone: zone.id, text: '' };
      if (tier) node.elite = tier;
      adv.nodes = [node]; adv.node = 0; adv.battle = null;

      const run = { done: null, turn: 0, hits: [] };
      const panelOf = m => ({ id: m.id, lvl: G.lvl(m), rank: m.rank || 0, status: m.status || null,
        max: G.maxHp(m), stats: G.statsOf(m), types: G.DEX[m.id].types });
      const dmCache = {};
      const DM = typ => (dmCache[typ] ??= __PCT__.WEATHER.damageMult(node, typ));

      G.sandbox(S, () => {
        for (let i = 0; i < 2600; i++) {
          const evs = A.step();
          const bt = S.adv.battle;
          if (bt && bt.turn > run.turn) run.turn = bt.turn;
          if (bt && !out.phase) { out.phase = __PCT__.DAYTIME.phase().key; out.weather = __PCT__.WEATHER.current(node); }
          const en = bt && bt.enemies && bt.enemies[0];
          for (const x of evs || []) {
            if (x.type === 'attack') {
              const att = S.mons.find(m => m.uid === x.uid) || (en && en.uid === x.uid ? en : null);
              const tgt = (en && x.target === en.uid) ? en : S.mons.find(m => m.uid === x.target);
              const isReact = x.counter === true || x.rage === true;
              const scale = x.side === 'enemy'
                ? (C.ENEMY_DAMAGE.static ?? 1) * ((bt && bt.power) || 1) *
                  (isReact ? (x.rage ? (C.LEGEND_ZONE.BURST ?? 1) : (C.LEGEND_ZONE.COUNTER ?? 1)) : 1)
                : 1;
              run.hits.push({ side: x.side, mv: x.move && x.move.key, typ: x.move && x.move.type,
                power: x.move && x.move.power, cat: x.move && x.move.cat,
                eff: x.eff, crit: !!x.crit, miss: !!x.miss, dmg: x.damage || 0,
                multi: !!(x.hits && x.hits.length > 1), scale,
                dm: x.move ? DM(x.move.type) : 1,
                a: att ? panelOf(att) : null, t: tgt ? panelOf(tgt) : null });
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

const STAT_FX = (CFG.STATUS_FX && CFG.STATUS_FX.STAT) || {};
const sm = (status, stat) => { const f = STAT_FX[status]; return f && f[0] === stat ? f[1] : 1; };
const GAP = CFG.LEVEL_GAP ?? 1.06;
const CRIT = CFG.CRIT_MULT ?? 1.5;

function predGame(h) {
  const { a, t } = h;
  if (!a || !t) return null;
  const phys = h.cat === 'phys';
  const atk = (phys ? a.stats.atk : a.stats.spa) * sm(a.status, phys ? 'atk' : 'spa');
  const def = Math.max(1, (phys ? t.stats.def : t.stats.spd) * sm(t.status, phys ? 'def' : 'spd'));
  const stab = (a.types || []).includes(h.typ) ? 1.5 : 1;
  const base = (2 * a.lvl / 5 + 2) * h.power * atk / def / 50 + 2;
  return base * stab * h.eff * GAP ** (a.lvl - t.lvl) * (h.dm ?? 1);
}

const med = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; };
const f = (x, n = 3) => (Number.isFinite(x) ? x.toFixed(n) : '-');

// 用攻略 top10[0] 当对阵队（同一套队打所有档位，跨 BOSS 可比）
function teamOf(b, tier) {
  const set = tier ? (b.elites || {})[String(tier)] : b.normal;
  const t = set && set.top10 && set.top10[0];
  if (!t) return null;
  return t.ids.map((id, i) => ({ id, s: t.monBuilds[i].s ? 1 : 0, r: t.monBuilds[i].r || 0 }));
}

(async () => {
  const bosses = ALL.bosses.filter(b => L.zoneOf(b.foeId) && (!ONLY || ONLY.has(b.foeId)));
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9411, profile: path.join(ROOT, '_cache', '_chrome_aa') });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  if (!await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000)) {
    console.error('游戏没起来'); process.exit(1);
  }
  await s.eval(HARNESS);

  const rows = [];
  const t0 = Date.now();
  for (const b of bosses) {
    const specs = teamOf(b, TIER);
    if (!specs) continue;
    const g = await s.eval(`return globalThis.__align(${JSON.stringify(specs)}, ${b.foeId}, ${TIER}, ${RUNS});`);
    if (!g || g.__err) { console.error('[FAIL] zone=' + b.foeId + ' ' + JSON.stringify(g).slice(0, 200)); continue; }

    const recs = [];
    for (const run of g.runs) for (const h of run.hits) {
      if (h.miss || !(h.dmg > 0)) continue;
      const p = predGame(h);
      if (!p) continue;
      const denom = p * (h.scale || 1);
      recs.push({ ...h, pred: p, ratio: h.multi ? NaN : h.dmg / denom / (h.crit ? CRIT : 1) });
    }
    // 自研同队同档，取每发伤害与掷出的浮动
    const tr = [];
    const team = specs.map(sp => {
      const m = { id: sp.id, level: 100, shiny: !!sp.s, rank: sp.r || 0, uid: 'g' + sp.id };
      return m;
    });
    for (let i = 0; i < RUNS; i++) L.fightLegend(team, b.foeId, TIER, { traceDmg: tr });
    const ourHits = tr.filter(x => x.d > 0);

    const row = { id: b.foeId, name: String(ZH[b.foeId] || b.nameZh || b.foeId), tier: TIER };
    for (const side of ['enemy', 'ally']) {
      const l = recs.filter(x => x.side === side);
      const rs = l.map(x => x.ratio).filter(Number.isFinite);
      const ours = ourHits.filter(x => (x.src === 'ally') === (side === 'ally'));
      row[side] = {
        n: l.length,
        med: med(rs), lo: pct(rs, .1), hi: pct(rs, .9),
        dmg: med(l.map(x => x.dmg)),
        oDmg: med(ours.map(x => x.d)),
        oRoll: med(ours.map(x => x.roll).filter(Number.isFinite)),
      };
    }
    // 招式构成差异：ratio 干净但单发中位差得远 = 我们选/算的招不一样（不是公式错）
    row.mix = Math.max(
      row.enemy.dmg && row.enemy.oDmg ? Math.abs(Math.log(row.enemy.oDmg / row.enemy.dmg)) : 0,
      row.ally.dmg && row.ally.oDmg ? Math.abs(Math.log(row.ally.oDmg / row.ally.dmg)) : 0);
    // 低伤偏置：游戏伤害是 Math.floor，中位伤害 <30 时取整会系统性压低 ratio 约 0.5/伤害（≈2~3%），
    // 这不是公式错。标出来，避免误判。
    row.low = Math.min(row.enemy.dmg || 1e9, row.ally.dmg || 1e9) < 30;
    row.dev = Math.max(
      Number.isFinite(row.enemy.med) ? Math.abs(row.enemy.med - 0.925) : 0,
      Number.isFinite(row.ally.med) ? Math.abs(row.ally.med - 0.925) : 0);
    row.raw = recs;
    rows.push(row);
    process.stdout.write(`\r${rows.length}/${bosses.length}  ${((Date.now() - t0) / 1000).toFixed(0)}s   `);
  }
  await s.close();
  console.log('\n');

  rows.sort((a, b) => b.dev - a.dev);
  const bad = rows.filter(r => r.dev > 0.06);
  console.log(`【逐发对齐 · 批量】${rows.length} 个区 × 精英${TIER || '普通'}  ${RUNS} 场/区  ` +
    `${((Date.now() - t0) / 1000).toFixed(0)}s`);
  console.log(`偏离 0.925 超过 0.06 的：${bad.length} / ${rows.length}`);
  console.log('注：标「低伤」= 中位伤害 <30，游戏伤害是 Math.floor，取整会把 ratio 压低约 0.5/伤害（≈2%），不算公式偏离。\n');
  console.log('  BOSS'.padEnd(18) + ' BOSS侧 n/ratio/P10/P90    我方 n/ratio   ｜ 单发 敌 游/自   我 游/自  ｜ 偏离  构成');
  for (const r of rows) {
    console.log('  ' + r.name.padEnd(12, '　') +
      String(r.enemy.n).padStart(5) + (' ' + f(r.enemy.med)).padStart(8) +
      f(r.enemy.lo).padStart(7) + f(r.enemy.hi).padStart(7) + '  ｜' +
      String(r.ally.n).padStart(5) + (' ' + f(r.ally.med)).padStart(8) + '  ｜' +
      (Math.round(r.enemy.dmg) + '/' + Math.round(r.enemy.oDmg)).padStart(11) +
      (Math.round(r.ally.dmg) + '/' + Math.round(r.ally.oDmg)).padStart(10) +
      ('  ' + f(r.dev)).padStart(8) + f(r.mix).padStart(7) +
      (r.dev > 0.06 ? '  ←公式' : r.mix > 0.30 ? '  ←构成' : r.low ? '  低伤' : ''));
  }

  if (DETAIL) {
    const r = rows.find(x => x.id === DETAIL);
    if (!r) console.log('\n找不到 zone ' + DETAIL);
    else {
      console.log(`\n【明细】${r.name} 精英${TIER}`);
      for (const side of ['enemy', 'ally']) {
        const g = {};
        for (const x of r.raw.filter(v => v.side === side)) (g[x.mv] = g[x.mv] || []).push(x);
        console.log(`  ── ${side === 'enemy' ? 'BOSS 出手' : '我方出手'} ──`);
        for (const [k, v] of Object.entries(g).sort((a, b) => b[1].length - a[1].length).slice(0, 12)) {
          const rs = v.map(x => x.ratio).filter(Number.isFinite);
          console.log('     ' + String(k).padEnd(16, '　') + String(v.length).padStart(4) + ' 发' +
            '  atk/def ' + Math.round(med(v.map(x => x.a ? (x.cat === 'phys' ? x.a.stats.atk : x.a.stats.spa) : 0))) +
            '/' + Math.round(med(v.map(x => x.t ? (x.cat === 'phys' ? x.t.stats.def : x.t.stats.spd) : 0))) +
            '  eff ' + f(med(v.map(x => x.eff)), 1) +
            '  均伤 ' + Math.round(med(v.map(x => x.dmg))) +
            '  ratio ' + f(med(rs)) + (v.some(x => x.multi) ? '  [含多段]' : ''));
        }
      }
    }
  }

  if (JSONOUT) {
    fs.writeFileSync(JSONOUT, JSON.stringify({
      meta: { tier: TIER, runs: RUNS, n: rows.length, at: new Date().toISOString() },
      rows: rows.map(r => ({ id: r.id, name: r.name, tier: r.tier, dev: r.dev, mix: r.mix, enemy: r.enemy, ally: r.ally,
        hits: r.dev > 0.06 ? r.raw.map(x => ({ side: x.side, mv: x.mv, typ: x.typ, cat: x.cat, power: x.power,
          eff: x.eff, crit: x.crit, dmg: x.dmg, pred: x.pred, ratio: x.ratio, scale: x.scale, dm: x.dm,
          a: x.a && { id: x.a.id, lvl: x.a.lvl, rank: x.a.rank, status: x.a.status, stats: x.a.stats },
          t: x.t && { id: x.t.id, lvl: x.t.lvl, rank: x.t.rank, status: x.t.status, stats: x.t.stats } })) : undefined })),
    }, null, 1));
    console.log('\nwritten ' + JSONOUT + '（异常项带逐发明细）');
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
