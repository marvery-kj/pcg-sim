// 页面端到端自测（本地服务模式）：起 serve.js → 打开 http 页面 → 出队 → 等「游戏本体实测」出现
// 用法：node tools/test-judge-page.js [区域id] [档位]
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { open, sleep } = require('./cdp.js');
const path0 = require('path');

const ROOT = path.join(__dirname, '..');
const ZONE = +(process.argv[2] || 145);
const TIER = +(process.argv[3] || 1);
const PORT = 8765;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'serve.js'), '--port', PORT, '--no-open'], { stdio: 'ignore' });
  await sleep(1500);

  const s = await open(`http://127.0.0.1:${PORT}/`, { port: 9410, profile: path0.join(ROOT, '_cache', '_chrome2') });
  await sleep(1500);
  const save = JSON.parse(fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));
  const slim = { trainer: save.trainer, mons: save.mons, team: save.team, dex: save.dex, elite: save.elite };
  console.log('注入存档:', await s.eval(`parseSave(${JSON.stringify(JSON.stringify(slim))}); return 'ok';`));
  console.log('选区:', await s.eval(`selectZone(${ZONE}); document.querySelectorAll('#tiers .chip')[${TIER}].click();
    return document.querySelector('#zname').textContent + ' | tier=' + cur.tier;`));

  await s.eval(`document.querySelector('#runSearch').click(); return 1;`);
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    const st = await s.eval(`return document.querySelector('#status').textContent;`);
    if (st && /用时|池|出错/.test(st)) { console.log('搜索:', st); break; }
  }
  console.log('引擎估算:', await s.eval(`return document.querySelector('#rWin').textContent + ' / ' + document.querySelector('#rRounds').textContent + ' 回合';`));
  console.log('队伍:', await s.eval(`return [...document.querySelectorAll('#rTeam .mon')].map(n => n.textContent.replace(/\\s+/g,' ')).join(' | ');`));

  let real = '';
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    real = await s.eval(`return document.querySelector('#rJudge').textContent;`);
    if (real && !/计算中/.test(real) && real.length > 3) break;
  }
  console.log('游戏裁判:', real || '(空 —— 裁判没起来)');
  console.log('面板主数字:', await s.eval(`return document.querySelector('#rWinLab').textContent + ' = ' + document.querySelector('#rWin').textContent + ' · ' + document.querySelector('#rRounds').textContent + ' 回合 · ' + document.querySelector('#rRuns').textContent + ' 场';`));
  await s.shot(path.join(ROOT, '_cache', 'judge-page.png')).catch(() => {});

  await s.close();
  srv.kill();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
