// 导出游戏运行时的「完整学招表」learnAll（等级招式 + 招式机 + 蛋招 + 进化链继承，游戏自己算好的）
// 我们原来只存了 POKEDEX.learn（等级招式，椰蛋树只有 7 条），拿它选招必然选错。
// 用法：node tools/dump-learnall.js  → 写 src/learnall.json
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');

const ROOT = path.join(__dirname, '..');

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9400 });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Game && __PCT__.Game.learnAllOf);`, 40000);

  const out = await s.eval(`
    const G = __PCT__.Game;
    const dex = __PCT__.POKEDEX;
    const res = {};
    let n = 0, tot = 0, empty = 0;
    for (const p of dex) {
      let list;
      try { list = G.learnAllOf({ id: p.id, level: 100 }); } catch (e) { list = null; }
      if (!Array.isArray(list) || !list.length) { empty++; continue; }
      res[p.id] = list.map(x => [x[0], x[1]]);
      tot += list.length; n++;
    }
    return { ids: n, empty, tot, res };
  `);
  console.log('导出', out.ids, '只 / 共', out.tot, '条学招记录；空表', out.empty);
  fs.writeFileSync(path.join(ROOT, 'src', 'learnall.json'), JSON.stringify({ counts: { ids: out.ids, entries: out.tot }, learnAll: out.res }));
  const kb = fs.statSync(path.join(ROOT, 'src', 'learnall.json')).size / 1024;
  console.log('written src/learnall.json  ' + kb.toFixed(0) + 'KB');
  const ex = out.res[103];
  console.log('椰蛋树(103) 条数', ex ? ex.length : 0, '含 leaf-storm:', ex ? ex.some(x => x[1] === 'leaf-storm') : false);

  await s.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
