// 配置漂移检测：我们 src/tables.json 的 CONFIG.* 与游戏 bundle 的字面配置逐键对比
//
// 为什么要有它：配置是**从内存导出的快照**，游戏一更新就会过期（2026-12-09 就踩到
// PER_BOUGHT [1,1,0] vs [1,1,2]、FLOORS 1000 vs 500）。手工核对不可持续，
// 所以把「抽 bundle 字面量 → 深度比对」做成一条命令，游戏更新后跑一次就知道差在哪。
//
// 用法：
//   node tools/config-drift.js                 # 对比全部顶层键
//   node tools/config-drift.js UNDERGROUND     # 只看某个配置块
//   node tools/config-drift.js --json          # 输出机器可读结果（喂给 configPatch）
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUR = require('../src/engine').C;

// 取最新的 bundle（文件名带 hash，按 mtime 选）
function latestBundle() {
    const dir = path.join(ROOT, '_cache', 'gamehost', 'bundle');
    const f = fs.readdirSync(dir).filter(x => /^app\..*\.js$/.test(x))
        .map(x => ({ x, t: fs.statSync(path.join(dir, x)).mtimeMs }))
        .sort((a, b) => b.t - a.t)[0];
    if (!f) throw new Error('没找到 bundle');
    return { file: path.join(dir, f.x), name: f.x };
}

// 从 bundle 里抠出 `KEY:{...}` 的字面量（括号配平，跳过字符串）
function extractLiteral(src, key) {
    const at = src.indexOf(key + ':{');
    if (at < 0) return null;
    let i = src.indexOf('{', at), depth = 0, q = null;
    for (let p = i; p < src.length; p++) {
        const ch = src[p];
        if (q) {
            if (ch === '\\') { p++; continue; }
            if (ch === q) q = null;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (!depth) return src.slice(i, p + 1); }
    }
    return null;
}

const lite = v => (Array.isArray(v) ? v : (v && typeof v === 'object' ? v : v));

// null / undefined / NaN 视为同一种「空」（JSON 里都写成 null，之前会把 NaN vs null 当漂移）
const blank = v => v === undefined || v === null || (typeof v === 'number' && Number.isNaN(v));

function diff(a, b, out, unmatched, p = '') {
    if (a === b) return;
    const ta = typeof a, tb = typeof b;
    if (blank(a) && blank(b)) return;
    // 一边没有这个键：多半是「我们表里有、bundle 里该块结构不同」，不算漂移，单列出来
    if (blank(a) || blank(b)) { unmatched.push({ path: p, ours: lite(a), game: lite(b) }); return; }
    const isObj = v => v && typeof v === 'object';
    // 数组长度变了（如 GEM_PRICE 多一档）会被逐下标比较吞掉：先单独报
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) {
        out.push({
            path: p, ours: JSON.stringify(a), game: JSON.stringify(b),
            note: '数组长度 ' + a.length + ' → ' + b.length,
        });
        return;
    }
    if (isObj(a) && isObj(b)) {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const k of keys) diff(a[k], b[k], out, unmatched, p ? p + '.' + k : k);
        return;
    }
    // 浮点宽容：容差 1e-9
    if (ta === 'number' && tb === 'number' && (Number.isNaN(a) && Number.isNaN(b) || Math.abs(a - b) < 1e-9)) return;
    if (isObj(a) || isObj(b)) { unmatched.push({ path: p, ours: lite(a), game: lite(b) }); return; }
    out.push({ path: p, ours: lite(a), game: lite(b) });
}

const argv = process.argv.slice(2);
const only = argv.find(a => !a.startsWith('--')) || null;
const asJson = argv.includes('--json');

const { file, name } = latestBundle();
const src = fs.readFileSync(file, 'utf8');
const keys = only ? [only] : Object.keys(OUR);

const all = [], unmatched = [];
for (const k of keys) {
    const lit = extractLiteral(src, k);
    if (!lit) continue;
    let game;
    try { game = new Function('return (' + lit + ')')(); } catch (e) { continue; }
    const out = [], un = [];
    diff(OUR[k], game, out, un, k);
    all.push(...out);
    unmatched.push(...un);
}

if (asJson) {
    console.log(JSON.stringify({ bundle: name, drift: all, unmatched }, null, 1));
    process.exit(0);
}

console.log(`bundle: ${name}`);
console.log(`比对 ${keys.length} 个顶层块；不可比对键 ${unmatched.length} 个（bundle 里结构不同或缺键，不算漂移）`);
if (!all.length) { console.log('✓ 无漂移'); process.exit(0); }
console.log(`\n漂移 ${all.length} 处：\n`);
console.log('| 键 | 我们的表 | 游戏 bundle |');
console.log('|---|---|---|');
for (const d of all) {
    const f = v => JSON.stringify(v);
    console.log(`| ${d.path} | ${f(d.ours)} | ${f(d.game)} |`);
}
