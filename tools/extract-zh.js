// 从官方客户端的简中语言包提取宝可梦/招式中文名 → src/zh.json
// 用法：node tools/extract-zh.js [cdn-cache 目录]
// 默认路径取自本机官方客户端（换版本时改这里或用参数）
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// 优先用本地 gamehost 副本里的语言包（游戏一更新就跟着新，不用去翻旧客户端目录）
const DIRS = [
  path.join(__dirname, '..', '_cache', 'gamehost', 'bundle'),
  'F:/原E盘/bf22.11.21/ls/PokeCatch-官方版-1.7.1/PokeCatchOfficialData/cdn-cache',
];
const dir = process.argv[2] || DIRS.find(d => fs.existsSync(d));

if (!dir || !fs.existsSync(dir)) {
  console.error('找不到 cdn-cache 目录：' + dir);
  process.exit(1);
}
// 取最新的 lang-zh-Hans.*.js
const files = fs.readdirSync(dir)
  .filter(f => /^lang-zh-Hans\.[0-9a-f]+\.js$/.test(f))
  .map(f => ({ f, at: fs.statSync(path.join(dir, f)).mtimeMs }))
  .sort((a, b) => b.at - a.at);
if (!files.length) { console.error('目录里没有 lang-zh-Hans 语言包'); process.exit(1); }

const src = fs.readFileSync(path.join(dir, files[0].f), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const d = ctx.window.I18N_DATA?.['zh-Hans'];
if (!d) { console.error('语言包结构不对（没有 I18N_DATA["zh-Hans"]）'); process.exit(1); }

const out = { pokemon: {}, moves: {}, items: {} };
for (const [id, arr] of Object.entries(d.pokemon || {})) out.pokemon[id] = Array.isArray(arr) ? arr[0] : arr;
for (const [k, arr] of Object.entries(d.moves || {})) out.moves[k] = Array.isArray(arr) ? arr[0] : arr;
for (const [k, arr] of Object.entries(d.items || {})) out.items[k] = Array.isArray(arr) ? arr[0] : arr;

// 扁平 UI 表（法文 → 简中，4500+ 条）：形态名、主题名、道具名、系统文案都在这
const flat = ctx.window.I18N?.['zh-Hans'] || {};
const ui = {};
for (const [k, v] of Object.entries(flat)) {
  if (typeof v !== 'string' || !v) continue;
  if (v.includes('{') || v.length > 60 || k.length > 60) continue;   // 带占位符/长句的不要，页面只用词条
  ui[k] = v;
}

const target = path.join(__dirname, '..', 'src', 'zh.json');
fs.writeFileSync(target, JSON.stringify(out));
const target2 = path.join(__dirname, '..', 'src', 'zh-ui.json');
fs.writeFileSync(target2, JSON.stringify(ui));
console.log(`来源：${files[0].f}`);
console.log(`宝可梦 ${Object.keys(out.pokemon).length} / 招式 ${Object.keys(out.moves).length} / 道具 ${Object.keys(out.items).length} / 词条 ${Object.keys(ui).length}`);
console.log('已写出 → ' + target + ' + src/zh-ui.json');
