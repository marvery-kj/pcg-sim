// t000019 评估强度：先量「30 次 vs 200 次」的胜率标准差，再定两段式阈值
//
// 两个子命令：
//   node tools/evalnoise.js spread [TRUTH_N] [REPEAT] [K]
//       ① 抽样一批真实攻略队（覆盖 0~100% 胜率），用 TRUTH_N 场当「真值」
//       ② 同一队重复 evaluate(K) 若干次，量经验 SD，与二项理论 sqrt(p(1-p)/K) 对比
//       ③ 输出 SE(p, n) 对照表（n = 20/30/60/120/200）
//
//   node tools/evalnoise.js step <zoneId> <tier> <seedSize> [TRUTH_N] [MC]
//       ① 用真存档建池，固定前 seedSize 只，对每个候选跑 TRUTH_N 场（一次买断）
//       ② 之后所有策略都在「原始逐场向量」上重抽样 → 蒙特卡洛，不重复模拟
//       ③ 比 单段30 / 单段60 / 两段 20→12→200 / 30→12→200 / 30→8→200 / 自适应早停
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('../src/modes/legend');
const S = require('../src/searchLegend');

const ROOT = path.join(__dirname, '..');
const ALL = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8')).pokemon;
const SAVE = JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));

const FLAV = { 辣: 'atk', 涩: 'def', 干: 'spa', 苦: 'spd', 甜: 'spe' };
const statOf = lbl => { for (const ch of (lbl || '')) if (FLAV[ch]) return FLAV[ch]; return null; };
function toMon(id, b) {
  const m = { id, level: 100, shiny: !!b.s, rank: b.r || 0, uid: 'g' + id };
  const st = statOf(b.lbl);
  if (st && b.pct) m.taste = { h: null, up: { [st]: b.pct } };
  return m;
}

// ---------- 逐场向量：一次模拟，记下每一场的 win / rounds / 剩余 BOSS 血量比例 ----------
function runVec(team, zoneId, tier, n, opts = {}) {
  const win = new Uint8Array(n), rnd = new Float64Array(n), prog = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = L.fightLegend(team, zoneId, tier, opts);
    win[i] = r.win ? 1 : 0;
    rnd[i] = r.rounds;
    prog[i] = r.win ? 1 : 1 - Math.max(0, Math.min(1, r.hpLeft / (r.bossMax || 1)));
  }
  return { win, rnd, prog, n };
}
// 从向量里重抽样 k 场（有放回）→ 与 evaluate() 同口径的胜率/回合/进度
function sample(vec, k, rng = Math.random) {
  let w = 0, rs = 0, pg = 0;
  for (let i = 0; i < k; i++) {
    const j = (rng() * vec.n) | 0;
    w += vec.win[j]; rs += vec.rnd[j]; pg += vec.prog[j];
  }
  return { winRate: w / k * 100, avgRounds: rs / k, progress: pg / k * 100 };
}
// 与 searchLegend.score 完全一致的排序键（未胜时靠 progress 爬坡）
function scoreOf(res) {
  return res.winRate >= 100 ? 1e6 - res.avgRounds * 100
    : res.winRate * 1e4 + (res.progress || 0);
}

function pct(x, d = 1) { return (x * 100).toFixed(d) + '%'; }
function mean(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function sd(a) { const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); }

// ================= 子命令 1：噪声标定 =================
function spreadCmd(TRUTH_N, REPEAT, K) {
  TRUTH_N = TRUTH_N || 800; REPEAT = REPEAT || 60; K = K || 30;

  // 从攻略队里按「攻略站给的胜率」分桶抽样，保证覆盖各区间
  const cases = [];
  const buckets = [[0, 10], [10, 30], [30, 60], [60, 90], [90, 100.01]];
  const bucketOf = w => buckets.findIndex(([a, b]) => w >= a && w < b);
  const byBucket = buckets.map(() => []);
  for (const b of ALL.bosses) {
    if (!L.zoneOf(b.foeId)) continue;   // 少数字段不是神兽区（如 642），跳过
    const sets = [];
    if (b.normal) sets.push([0, b.normal.top10]);
    for (const [d, e] of Object.entries(b.elites || {})) sets.push([+d, e.top10]);
    for (const [tier, list] of sets) {
      for (const t of (list || [])) {
        if (t.winRate == null || !t.ids || !t.monBuilds) continue;
        const bi = bucketOf(t.winRate);
        if (bi < 0) continue;
        byBucket[bi].push({ zoneId: b.foeId, tier, name: ZH[b.foeId] || b.nameZh, g: t.winRate, team: t.ids.map((id, i) => toMon(id, t.monBuilds[i] || {})) });
      }
    }
  }
  // 每桶均匀取 3 条（不加权，只要覆盖）
  for (let i = 0; i < buckets.length; i++) {
    const list = byBucket[i];
    if (!list.length) continue;
    const pick = [list[0], list[(list.length / 2) | 0], list[list.length - 1]];
    for (const x of pick) cases.push(x);
  }

  console.log(`# 噪声标定：${cases.length} 条真实攻略队，真值 ${TRUTH_N} 场，同队重复 ${REPEAT} 次 × ${K} 场\n`);
  console.log('| BOSS | 档 | 攻略 | 真值 p | 30 次 SD(实测) | 30 次 SD(理论) | ±2SD | 回合 SD |');
  console.log('|---|---|---|---|---|---|---|---|');

  const rows = [];
  for (const c of cases) {
    const v = runVec(c.team, c.zoneId, c.tier, TRUTH_N);
    const p = v.win.reduce((s, x) => s + x, 0) / v.n;

    // ① 真·重复评估（真的重跑 REPEAT 次 30 场）
    const ws = [], rs = [];
    for (let i = 0; i < REPEAT; i++) {
      const r = L.evaluate(c.team, c.zoneId, c.tier, K);
      ws.push(r.winRate); rs.push(r.avgRounds);
    }
    const empSD = sd(ws) / 100;             // 以 0~1 记
    const thSD = Math.sqrt(p * (1 - p) / K); // 二项理论
    const rsSD = sd(rs);
    rows.push({ ...c, p, empSD, thSD, rsSD, wmin: Math.min(...ws), wmax: Math.max(...ws), n: c.team.length });
    console.log(`| ${c.name} | ${c.tier ? '精英' + c.tier : '普通'} | ${c.g}% | ${pct(p)} | ${(empSD * 100).toFixed(1)} 点 | ${(thSD * 100).toFixed(1)} 点 | ±${(2 * thSD * 100).toFixed(1)} | ${rsSD.toFixed(1)} |`);
  }

  console.log('\n## SE(p, n) 对照（二项理论，单位：胜率点 = 百分数）\n');
  const ps = [0.02, 0.05, 0.10, 0.16, 0.30, 0.50, 0.70, 0.90];
  const ns = [20, 30, 60, 120, 200, 400];
  console.log('| 真值 p | ' + ns.map(n => n + ' 次').join(' | ') + ' |');
  console.log('|---|' + ns.map(() => '---').join('|') + '|');
  for (const p of ps) {
    console.log(`| ${pct(p, 0)} | ` + ns.map(n => (Math.sqrt(p * (1 - p) / n) * 100).toFixed(1)).join(' | ') + ' |');
  }
  console.log('\n> ±2SE 才是 95% 区间；两段式要压住的量是「两个候选的**差值**」，独立估计时 SE(Δ)=√2·SE。');

  // 经验 vs 理论的总体一致度
  const ratio = rows.filter(r => r.p > 0.01 && r.p < 0.99).map(r => r.empSD / r.thSD);
  if (ratio.length) console.log(`\n经验 SD / 理论 SD：中位 ${mean(ratio).toFixed(3)}（n=${ratio.length} 条非极值样本）→ ${Math.abs(mean(ratio) - 1) < 0.15 ? '**独立同分布成立，可以直接用二项公式定预算**' : '**有额外方差，需按经验值放大**'}`);
  return rows;
}

// ================= 子命令 2：一个真实贪心步的策略对照 =================
// 只做一件事：把「这一步该选哪只」当成一次带噪声的采购决策，比较不同预算方案的命中率/后悔/花费。
function stepCmd(zoneId, tier, seedSize, TRUTH_N, MC, seedMode) {
  TRUTH_N = TRUTH_N || 400; MC = MC || 400;
  const zone = L.zoneOf(zoneId);
  if (!zone) { console.error('未知区域', zoneId); process.exit(1); }
  const pool = S.candidates(SAVE, zone, tier, { limit: 45 });

  // seed：默认用攻略站 top1 的真实队（「已有 5 只，第 6 只选谁」），不足的用池头补
  let seed = [];
  if (seedMode === 'guide') {
    const b = ALL.bosses.find(x => x.foeId === zoneId);
    const sets = [];
    if (b && b.normal) sets.push([0, b.normal.top10]);
    for (const [d, e] of Object.entries((b && b.elites) || {})) sets.push([+d, e.top10]);
    const found = sets.find(([t]) => t === tier);
    const t = found && found[1] && found[1][0];
    if (t && t.ids) {
      for (const id of t.ids) {
        if (seed.length >= seedSize) break;
        const m = pool.find(x => x.id === id);
        if (m) seed.push(m);
      }
    }
  }
  for (const m of pool) { if (seed.length >= seedSize) break; if (!seed.some(s => s.id === m.id)) seed.push(m); }
  seed = seed.slice(0, seedSize);

  console.log(`# ${ZH[zoneId] || zone.zone} 精英${tier} · 池 ${pool.length} 只 · seed ${seed.length} 只(${seedMode}) · 真值 ${TRUTH_N} 场/候选 · MC ${MC}`);
  console.log('seed: ' + seed.map(m => (ZH[m.id] || m.id) + (m.rank ? '/R' + m.rank : '')).join(' + ') + '\n');

  const cands = pool.filter(m => !seed.some(s => s.id === m.id));
  // 逐场向量很贵（每只 TRUTH_N 场），缓存到 _cache/evalnoise-*.json，便于反复调策略不动真值
  const ckey = `evalnoise-${zoneId}-${tier}-${seedMode}-${seedSize}-${TRUTH_N}-${cands.map(m => m.id).join(',')}`.replace(/[^a-z0-9,\-]/gi, '');
  const cfile = path.join(ROOT, '_cache', ckey.slice(0, 120) + '.json');
  let trials = [];
  if (fs.existsSync(cfile)) {
    const raw = JSON.parse(fs.readFileSync(cfile, 'utf8'));
    trials = raw.map(x => ({
      mon: pool.find(m => m.id === x.id),
      team: [...seed, pool.find(m => m.id === x.id)],
      vec: { win: Uint8Array.from(x.win), rnd: Float64Array.from(x.rnd), prog: Float64Array.from(x.prog), n: x.n },
    }));
    console.log(`可比较候选 ${trials.length} 只（真值向量走缓存 ${path.basename(cfile)}）`);
  } else {
    for (const c of cands) {
      const team = [...seed, c];
      if (!S.legal(team, tier)) continue;
      trials.push({ mon: c, team, vec: runVec(team, zoneId, tier, TRUTH_N) });
    }
    fs.writeFileSync(cfile, JSON.stringify(trials.map(t => ({ id: t.mon.id, n: t.vec.n, win: [...t.vec.win], rnd: [...t.vec.rnd], prog: [...t.vec.prog] }))));
    console.log(`可比较候选 ${trials.length} 只，买断 ${(trials.length * TRUTH_N).toLocaleString()} 场 → 已缓存`);
  }
  console.log('');

  // ---- 真值（全部候选都用同一个大样本，作为「正确答案」）----
  const truth = trials.map(t => {
    const v = t.vec;
    const res = {
      winRate: ([...v.win].reduce((s, x) => s + x, 0) / v.n) * 100,
      avgRounds: mean([...v.rnd]),
      progress: mean([...v.prog]) * 100,
    };
    return { ...t, tr: res, ts: scoreOf(res) };
  }).sort((a, b) => b.ts - a.ts);

  const n100 = truth.filter(t => t.tr.winRate >= 100).length;
  const n0 = truth.filter(t => t.tr.winRate <= 0).length;
  const regime = (n100 >= truth.length * 0.6 && n100 > 0) ? '满胜区（排序靠回合数）'
    : (n0 >= truth.length * 0.6 ? '零胜区（排序靠 progress）' : '胜负混合区（排序靠胜率）');
  console.log(`真值分布：100% ${n100} 只 / 0% ${n0} 只 / 中间 ${truth.length - n100 - n0} 只 → **${regime}**`);
  console.log('真值前 6：' + truth.slice(0, 6).map((t, i) =>
    `${i + 1}.${ZH[t.mon.id] || t.mon.id} ${t.tr.winRate.toFixed(1)}%/${t.tr.avgRounds.toFixed(1)}r/${t.tr.progress.toFixed(1)}%`).join('  '));
  const gaps = truth.slice(1, 9).map(t => truth[0].ts - t.ts);
  console.log('TOP1 ↔ 第2..9 真值分差：' + gaps.map(g => g.toFixed(0)).join(' / '));
  console.log(`折算：${gaps.map(g => (g / 1e4).toFixed(2) + ' 胜率点').join(' / ')}\n`);

  // ---- 这个量本身有多吵：从真值向量算 n=30 的标准误 ----
  const seOf = (arr, k) => sd(arr) / Math.sqrt(k);
  const seProg = mean(trials.map(t => seOf([...t.vec.prog], 30))) * 100;
  const seRnd = mean(trials.map(t => seOf([...t.vec.rnd], 30)));
  const pAvg = mean(trials.map(t => [...t.vec.win].reduce((s, x) => s + x, 0) / t.vec.n));
  console.log(`量本身的噪声（n=30，候选间的平均）：胜率 SE=${(Math.sqrt(pAvg * (1 - pAvg) / 30) * 100).toFixed(1)} 点 · progress SE=${seProg.toFixed(1)} 点 · 回合 SE=${seRnd.toFixed(2)} 回合`);
  console.log(`→ 排序键里 progress 权重 = 1 分/点、回合 = 100 分/回合 → 30 场时三者换算成同一把尺：胜率 1 点 = 1e4 分\n`);

  // ---- 策略：都在真值向量上重抽样（等价于「再跑一遍」）----
  // trials / truth 是两套对象，用 Map 把 trial → 真值记录对上，否则命中率恒为 0、后悔恒为 NaN
  const TR = new Map(truth.map(x => [x.vec, x]));   // 以逐场向量为键，避开 spread 产生的副本

  // 累加器：允许「同一候选再补 n 场」，这才是 successive halving 的真实形态
  const newAcc = () => ({ n: 0, w: 0, r: 0, p: 0 });
  const addRuns = (t, k, acc) => {
    const v = t.vec;
    for (let i = 0; i < k; i++) {
      const j = (Math.random() * v.n) | 0;
      acc.n++; acc.w += v.win[j]; acc.r += v.rnd[j]; acc.p += v.prog[j];
    }
    return acc;
  };
  const accScore = a => scoreOf({ winRate: a.w / a.n * 100, avgRounds: a.r / a.n, progress: a.p / a.n * 100 });
  const draw = (t, k) => accScore(addRuns(t, k, newAcc()));

  // stages: [保留数, 本轮新增场次]；第一轮对全体。返回最终选中的一只
  const halving = (tiers) => {
    const acc = new Map(trials.map(t => [t, newAcc()]));
    let live = trials;
    for (const [keep, add] of tiers) {
      for (const t of live) addRuns(t, add, acc.get(t));
      live = [...live].sort((a, b) => accScore(acc.get(b)) - accScore(acc.get(a))).slice(0, keep);
    }
    return live[0];
  };
  const costOf = tiers => {
    let c = 0;
    let n = trials.length;
    for (const [keep, add] of tiers) { c += Math.min(n, keep) * add; n = Math.min(n, keep); }
    return c;
  };
  const N = trials.length;

  const strategies = [
    { name: '单段 20', tiers: [[N, 20]], run: () => halving([[N, 20]]) },
    { name: '单段 30', tiers: [[N, 30]], run: () => halving([[N, 30]]) },
    { name: '单段 60', tiers: [[N, 60]], run: () => halving([[N, 60]]) },
    { name: '单段 120', tiers: [[N, 120]], run: () => halving([[N, 120]]) },
    { name: '单段 200', tiers: [[N, 200]], run: () => halving([[N, 200]]) },
    { name: '两段 20→12→200', tiers: [[N, 20], [12, 180]], run: () => halving([[N, 20], [12, 180]]) },
    { name: '两段 30→12→200', tiers: [[N, 30], [12, 170]], run: () => halving([[N, 30], [12, 170]]) },
    { name: '两段 30→8→200', tiers: [[N, 30], [8, 170]], run: () => halving([[N, 30], [8, 170]]) },
    { name: '两段 30→6→200', tiers: [[N, 30], [6, 170]], run: () => halving([[N, 30], [6, 170]]) },
    { name: '两段 30→12→60', tiers: [[N, 30], [12, 30]], run: () => halving([[N, 30], [12, 30]]) },
    // 真正的 successive halving：每轮砍到 1/2~1/3，场次翻倍（注意是「补足」，不是重头再来）
    { name: '三段 30→12→60→4→120', tiers: [[N, 30], [12, 30], [4, 60]], run: () => halving([[N, 30], [12, 30], [4, 60]]) },
    { name: '三段 30→12→60→4→200', tiers: [[N, 30], [12, 30], [4, 140]], run: () => halving([[N, 30], [12, 30], [4, 140]]) },
    { name: '四段 30→12→60→4→120→2→200', tiers: [[N, 30], [12, 30], [4, 60], [2, 80]], run: () => halving([[N, 30], [12, 30], [4, 60], [2, 80]]) },
  ];

  const unit = regime.startsWith('零胜') ? ['progress 点', 1] : ['胜率点', 1e4];
  console.log(`| 策略 | 命中真值 TOP1 | 落在真值前 3 | 平均后悔(分) | ≈${unit[0]} | 平均场次 | 相对单段30 |`);
  console.log('|---|---|---|---|---|---|---|');
  const baseCost = 30 * N;
  const results = [];
  for (const st of strategies) {
    let hit = 0, top3 = 0, reg = 0;
    for (let i = 0; i < MC; i++) {
      const b = st.run();
      const rec = TR.get(b.vec);
      if (rec === truth[0]) hit++;
      if (truth.indexOf(rec) < 3) top3++;
      reg += truth[0].ts - rec.ts;
    }
    const c = costOf(st.tiers);
    results.push({ name: st.name, hit: hit / MC, top3: top3 / MC, reg: reg / MC, cost: c });
    console.log(`| ${st.name} | ${(hit / MC * 100).toFixed(0)}% | ${(top3 / MC * 100).toFixed(0)}% | ${(reg / MC).toFixed(1)} | ${(reg / MC / unit[1]).toFixed(2)} | ${c.toLocaleString()} | ${(c / baseCost).toFixed(2)}× |`);
  }

  // ---- 分辨力曲线：真值差 d 的一对候选，n 场能不能分出先后（这是「阈值」的真正定义）----
  const pairs = [];
  for (let i = 0; i < truth.length; i++) for (let j = i + 1; j < truth.length; j++) {
    const d = Math.abs(truth[i].ts - truth[j].ts);
    if (d === 0) continue;
    pairs.push({ a: truth[i], b: truth[j], d, sign: Math.sign(truth[i].ts - truth[j].ts) });
  }
  const rateAt = (list, n, REP = 30) => {
    let ok = 0, tot = 0;
    for (const p of list) for (let r = 0; r < REP; r++) {
      const sa = draw(p.a, n), sb = draw(p.b, n);
      if (sa === sb) continue;               // 判不了（并列）不计入对错，单列
      tot++; if (Math.sign(sa - sb) === p.sign) ok++;
    }
    return tot ? ok / tot : NaN;
  };
  console.log('\n## 分辨力：真值差 d 的两只，用 n 场能否判对先后（同场次独立抽样，并列算判不出）\n');
  console.log(`| 真值差（${unit[0]}） | 对数 | 30 场 | 60 场 | 120 场 | 200 场 |`);
  console.log('|---|---|---|---|---|---|');
  for (const [lo, hi] of [[0, 0.5], [0.5, 1], [1, 2], [2, 4], [4, 10], [10, 25], [25, 1e9]]) {
    const list = pairs.filter(p => { const d = p.d / unit[1]; return d >= lo && d < hi; });
    if (list.length < 5) continue;
    console.log(`| ${lo}–${hi === 1e9 ? '∞' : hi} | ${list.length} | ${(rateAt(list, 30) * 100).toFixed(0)}% | ${(rateAt(list, 60) * 100).toFixed(0)}% | ${(rateAt(list, 120) * 100).toFixed(0)}% | ${(rateAt(list, 200) * 100).toFixed(0)}% |`);
  }

  // 自适应：先 30 场，领先第 2 名超过 2SE(Δ) 就收工，否则前 12 补到 200 场
  {
    let hit = 0, reg = 0, cost = 0, esc = 0;
    for (let i = 0; i < MC; i++) {
      const acc = new Map(trials.map(t => [t, newAcc()]));
      for (const t of trials) addRuns(t, 30, acc.get(t));
      const sc = [...trials].sort((a, b) => accScore(acc.get(b)) - accScore(acc.get(a)));
      const p1s = accScore(acc.get(sc[0])), p2s = sc[1] ? accScore(acc.get(sc[1])) : -1e18;
      const pBar = p1s >= 1e6 ? 0.999 : Math.min(1, Math.max(0.005, p1s / 1e4 / 100));
      const seDiff = Math.SQRT2 * Math.sqrt(pBar * (1 - pBar) / 30) * 1e4;
      let b;
      if (p1s - p2s > 2 * seDiff) { b = sc[0]; cost += 30 * N; }
      else {
        const top = sc.slice(0, 12);
        for (const t of top) addRuns(t, 170, acc.get(t));
        b = [...top].sort((a, c) => accScore(acc.get(c)) - accScore(acc.get(a)))[0];
        cost += 30 * N + 170 * top.length; esc++;
      }
      const rec0 = TR.get(b.vec);
      if (rec0 === truth[0]) hit++;
      reg += truth[0].ts - rec0.ts;
    }
    console.log(`| 自适应 30→(2SE 早停)→200 | ${(hit / MC * 100).toFixed(0)}% | – | ${(reg / MC).toFixed(1)} | ${(reg / MC / unit[1]).toFixed(2)} | ${Math.round(cost / MC).toLocaleString()}（精评率 ${(esc / MC * 100).toFixed(0)}%） | ${(cost / MC / baseCost).toFixed(2)}× |`);
  }

  fs.writeFileSync(path.join(ROOT, 'out-evalnoise-step.json'), JSON.stringify({
    zoneId, tier, tierName: ZH[zoneId], seedSize, seedMode, truthN: TRUTH_N, mc: MC,
    regime, noise: { seWin30: +(Math.sqrt(pAvg * (1 - pAvg) / 30) * 100).toFixed(2), seProg30: +seProg.toFixed(2), seRound30: +seRnd.toFixed(3) },
    truth: truth.map(t => ({ id: t.mon.id, name: ZH[t.mon.id], winRate: +t.tr.winRate.toFixed(2), rounds: +t.tr.avgRounds.toFixed(2), progress: +t.tr.progress.toFixed(2), score: t.ts })),
  }, null, 1));
  console.log('\n→ out-evalnoise-step.json');
}

// ---------- 入口 ----------
const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'spread') spreadCmd(+args[0] || 800, +args[1] || 60, +args[2] || 30);
else if (cmd === 'step') stepCmd(+args[0], +args[1] || 0, +args[2] || 5, +args[3] || 400, +args[4] || 400, args[5] || 'guide');
else console.log('用法：node tools/evalnoise.js spread [TRUTH_N] [REPEAT] [K]\n      node tools/evalnoise.js step <zoneId> <tier> <seedSize> [TRUTH_N] [MC] [guide|pool]');
