// 对账：官方 Underground.simulate vs 自研 models/underground.js
// 六个主题各取两支队伍，同一把尺子（层数分布）比中位与 over150。
//
// 用法：
//   node tools/undercheck.js [每队场次=8] [每主题队数=2]
'use strict';
const fs = require('fs');
const path = require('path');
const UJ = require('./underjudge.js');
const E = require('../src/engine');
const U = require('../src/modes/underground');
const ST = require('../src/underStats.js');

const ROOT = path.join(__dirname, '..');
const SAVE = JSON.parse(fs.readFileSync(process.env.PCG_SAVE || path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const RUNS = +(process.argv[2] || 8);
const PER = +(process.argv[3] || 2);

const D = E.DEX;
const power = m => {
  const s = D[m.id]?.stats; if (!s) return 0;
  const b = s.hp + s.atk + s.def + s.spa + s.spd + s.spe;
  return b * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
};
const owned = SAVE.mons.filter(m => D[m.id] && m.level >= 50);

// 队伍选择：① 全局最强 ② 主题克制（对主题属性打点最高的三只）
function pickTeams(theme, k) {
  const byPower = [...owned].sort((a, b) => power(b) - power(a)).slice(0, 3);
  const teams = [{ why: '全局最强', team: byPower }];
  if (k > 1) {
    const types = theme.types || [];
    const score = m => {
      let best = 0;
      for (const [lv, key] of E.learnable(m.id)) {
        if (lv > m.level) continue;
        const M = E.MOVES[key];
        if (!M || E.power(key) <= 0) continue;
        let e = 1;
        for (const t of types) e *= E.eff(M.type, [t]);
        best = Math.max(best, E.powerSum(key) * e);
      }
      return best * power(m);
    };
    teams.push({ why: '主题克制', team: [...owned].sort((a, b) => score(b) - score(a)).slice(0, 3) });
  }
  return teams.slice(0, k);
}

const specOf = (m, i) => ({
  uid: 'u' + i, id: m.id, level: m.level, rank: m.rank || 0, shiny: !!m.shiny,
  ...(m.taste ? { taste: m.taste } : {}),
});

(async () => {
  const themes = U.UG.THEMES;
  const rows = [];
  console.log(`对账：${themes.length} 主题 × ${PER} 队 × ${RUNS} 场\n`);
  for (const theme of themes) {
    const teams = pickTeams(theme, PER);
    const jobs = teams.map(t => ({ specs: t.team.map(specOf), runs: RUNS }));
    const t0 = Date.now();
    const g = await UJ.runBatch(jobs, theme.key, 1);
    const gs = g.map(x => ST.computeStats(x.floors));
    // 自研侧：同队同场次
    const os = teams.map((t, i) => {
      const floors = [];
      for (let r = 0; r < RUNS; r++) floors.push(U.runExpedition(t.team, theme, 1).floors);
      return ST.computeStats(floors);
    });
    for (let i = 0; i < teams.length; i++) {
      const nm = teams[i].team.map(m => D[m.id].name).join('/');
      rows.push({
        theme: theme.key, themeName: theme.name, why: teams[i].why, team: nm,
        game: gs[i], ours: os[i],
        dMedian: +(os[i].median - gs[i].median).toFixed(1),
        dOver: +(os[i].over150 - gs[i].over150).toFixed(1),
      });
      console.log(
        `${theme.name.padEnd(10, '　')} ${teams[i].why.padEnd(5, '　')} ` +
        `游戏 中位 ${String(gs[i].median).padStart(5)} / >150 ${String(gs[i].over150).padStart(4)} ‖ ` +
        `自研 中位 ${String(os[i].median).padStart(5)} / >150 ${String(os[i].over150).padStart(4)} ‖ ` +
        `Δ中位 ${String(rows[rows.length - 1].dMedian).padStart(6)}  ${nm}`);
    }
    console.log(`   （本主题 ${(Date.now() - t0) / 1000}s）`);
  }

  const mae = rows.reduce((a, r) => a + Math.abs(r.dMedian), 0) / rows.length;
  const bias = rows.reduce((a, r) => a + r.dMedian, 0) / rows.length;
  const over = rows.reduce((a, r) => a + Math.abs(r.dOver), 0) / rows.length;
  console.log(`\n汇总：中位 MAE ${mae.toFixed(1)} 层｜偏差 ${bias.toFixed(1)}｜over150 MAE ${over.toFixed(1)}（${rows.length} 组）`);
  fs.writeFileSync(path.join(ROOT, 'out-undercheck.json'), JSON.stringify({ runs: RUNS, rows, mae: +mae.toFixed(1), bias: +bias.toFixed(1) }, null, 1));
  console.log('→ out-undercheck.json');
  await UJ.close();
  process.exit(0);
})().catch(async e => { console.error(e); await UJ.close(); process.exit(1); });
