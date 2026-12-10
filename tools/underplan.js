// 地下通道配队（六主题）：池 → 全枚举 → 三阶段锦标赛 → 推荐
// 全程走官方引擎（tools/underjudge.js），不是自研模型。
//
// 用法：
//   node tools/underplan.js [maxPool=10] [workers=4] [stage1=3] [stage2=12] [final=40] [起始层=1]
//   例：node tools/underplan.js 12 4            # 池 12 只，4 会话
'use strict';
const fs = require('fs');
const path = require('path');
const UJ = require('./underjudge.js');
const S = require('../src/searchUnder.js');
const ST = require('../src/underStats.js');
const E = require('../src/engine');
const U = require('../src/modes/underground');

const ROOT = path.join(__dirname, '..');
const SAVE = JSON.parse(fs.readFileSync(process.env.PCG_SAVE || path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const MAXPOOL = +(process.argv[2] || 10);
const WORKERS = +(process.argv[3] || 4);
const S1 = +(process.argv[4] || 3);
const S2 = +(process.argv[5] || 12);
const SF = +(process.argv[6] || 40);
const FLOOR = +(process.argv[7] || 1);

const D = E.DEX;
const name = m => `${D[m.id].name}${m.rank ? '·R' + m.rank : ''}${m.shiny ? '·闪' : ''}`;

(async () => {
  const prog = await UJ.progression();
  console.log(`地区进度：${prog.done.join('/')} → 敌人池上限 ${prog.dexCap}\n`);

  const est = S.estimate({ poolSize: MAXPOOL, stage1Runs: S1, stage2Runs: S2, finalRuns: SF, workers: WORKERS });
  console.log(`每主题：池 ${est.poolSize} 只 → ${est.combos} 队 → ${est.sims} 场 ≈ ${est.seconds}s（${WORKERS} 会话）`);
  console.log(`六主题合计 ≈ ${(est.seconds * 6 / 60).toFixed(1)} 分钟\n`);

  const out = [];
  for (const theme of U.UG.THEMES) {
    const t0 = Date.now();
    let r;
    try {
      r = await S.search(theme.key, {
        save: SAVE, maxPool: MAXPOOL, startFloor: FLOOR,
        stage1Runs: S1, stage2Runs: S2, finalRuns: SF,
        evalFn: (items, tk, sf) => UJ.runBatch(items, tk, sf, { workers: WORKERS }),
      });
    } catch (e) {
      console.log(`${theme.name}：失败 ${e.message}`);
      continue;
    }
    const b = r.best;
    console.log(`=== ${theme.name}（${theme.types.join('/')}）===`);
    if (!b) { console.log('  没搜出队伍'); continue; }
    console.log('  推荐:', b.team.map(name).join(' / '));
    console.log(`  中位 ${b.stats.median} 层 · >150 ${b.stats.over150} · 区间 ${b.stats.min}-${b.stats.max} · n=${b.stats.count}`);
    console.log('  备选:');
    for (const t of r.top.slice(1, 4)) {
      console.log(`    ${t.stats.median} 层 />150 ${t.stats.over150}  ${t.team.map(name).join(' / ')}`);
    }
    console.log(`  用时 ${((Date.now() - t0) / 1000).toFixed(0)}s · ${r.totalSims} 场 · 过滤掉 ${r.filteredOut} 个非法组合\n`);
    out.push({
      theme: theme.key, themeName: theme.name, types: theme.types, startFloor: FLOOR,
      best: { team: b.team.map(m => ({ uid: m.uid, id: m.id, level: m.level, rank: m.rank || 0, shiny: !!m.shiny })), stats: b.stats },
      top: r.top.slice(0, 5).map(t => ({ team: t.team.map(m => m.id), stats: t.stats })),
      sims: r.totalSims, combos: r.combos,
    });
  }
  fs.writeFileSync(path.join(ROOT, 'out-underplan.json'), JSON.stringify(out, null, 1));
  console.log('→ out-underplan.json');
  await UJ.close();
  process.exit(0);
})().catch(async e => { console.error(e); await UJ.close(); process.exit(1); });
