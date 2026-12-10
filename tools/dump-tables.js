// 从游戏运行时的 __PCT__ 导出「数据表」→ src/tables.json（POKEDEX / MOVES / CONFIG / TYPE_CHART / UNDERGROUND）
// 游戏更新（如新增 Mega）后跑一次：node tools/dump-tables.js [--probe]
//   --probe  只打印 __PCT__ 里与 mega/form 相关的键，不改文件
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');

const ROOT = path.join(__dirname, '..');
const PROBE = process.argv.includes('--probe');

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9401 });
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1500);
  await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.POKEDEX);`, 60000);

  if (PROBE) {
    const info = await s.eval(`
      const P = __PCT__;
      const keys = Object.keys(P);
      const hit = keys.filter(k => /mega|form|dex|evol|specie/i.test(k));
      const g = Object.keys(P.Game || {}).filter(k => /mega|form|specie|evol/i.test(k));
      const dexLen = Array.isArray(P.POKEDEX) ? P.POKEDEX.length : Object.keys(P.POKEDEX).length;
      // 找一个 dex 条目的字段，看看有没有 forms/mega
      const one = Array.isArray(P.POKEDEX) ? P.POKEDEX[0] : P.POKEDEX[1];
      return { keys: keys.length, hit, gameKeys: g, dexLen, sample: Object.keys(one || {}),
               version: (P.CONFIG && P.CONFIG.VERSION) || null };
    `);
    console.log(JSON.stringify(info, null, 1));
    await s.close(); process.exit(0);
  }

  const out = await s.eval(`
    const P = __PCT__;
    const pick = k => P[k] === undefined ? null : JSON.parse(JSON.stringify(P[k]));
    return {
      POKEDEX: pick('POKEDEX'), MOVES: pick('MOVES'), CONFIG: pick('CONFIG'),
      TYPE_CHART: pick('TYPE_CHART'), UNDERGROUND: pick('UNDERGROUND'),
    };
  `);
  const file = path.join(ROOT, 'src', 'tables.json');
  const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  fs.writeFileSync(file, JSON.stringify(out));
  const dexN = Array.isArray(out.POKEDEX) ? out.POKEDEX.length : Object.keys(out.POKEDEX || {}).length;
  console.log(`written src/tables.json  dex ${dexN} 条  moves ${Object.keys(out.MOVES || {}).length} 条  ` +
    (fs.statSync(file).size / 1024).toFixed(0) + 'KB');

  if (before) {
    const bd = Array.isArray(before.POKEDEX) ? before.POKEDEX : Object.values(before.POKEDEX || {});
    const nd = Array.isArray(out.POKEDEX) ? out.POKEDEX : Object.values(out.POKEDEX || {});
    const bset = new Map(bd.map(x => [String(x.id), x]));
    const added = nd.filter(x => !bset.has(String(x.id)));
    const changed = nd.filter(x => bset.has(String(x.id)) && JSON.stringify(x) !== JSON.stringify(bset.get(String(x.id))));
    const removed = bd.filter(x => !nd.some(y => String(y.id) === String(x.id)));
    console.log(`dex 变化：新增 ${added.length} / 改动 ${changed.length} / 消失 ${removed.length}`);
    for (const a of added.slice(0, 30)) console.log('  +', a.id, a.name, JSON.stringify(a.types), a.baseId ?? '');
    for (const c of changed.slice(0, 10)) console.log('  ~', c.id, c.name);
    // 招式差异
    const bm = before.MOVES || {}, nm = out.MOVES || {};
    const mAdd = Object.keys(nm).filter(k => !(k in bm));
    const mChg = Object.keys(nm).filter(k => k in bm && JSON.stringify(nm[k]) !== JSON.stringify(bm[k]));
    console.log(`moves 变化：新增 ${mAdd.length}（${mAdd.slice(0, 12).join(', ')}）改动 ${mChg.length}`);
    const cfgDiff = Object.keys(out.CONFIG || {}).filter(k => JSON.stringify(out.CONFIG[k]) !== JSON.stringify((before.CONFIG || {})[k]));
    console.log('CONFIG 改动键：' + (cfgDiff.slice(0, 20).join(', ') || '无'));
  }
  await s.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
