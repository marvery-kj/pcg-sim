// 表级降级（照 Helper 的思路：一张表读失败就沿用上次成功的值，其余照读）
// 为什么要：整包 require 时，任何一张 JSON 缺失/损坏/被截断都会让引擎整体抛错，
// 页面打不开、回归跑不了。这里逐表读、逐表降级，并把「降级了哪些表」暴露出来。
//
// 粒度说明（别夸大）：只做「文件级」——文件缺失/JSON 解析失败 → 用 _cache/last-good 的快照。
// 字段级（某张表少个字段）不处理，那是游戏版本变更，应重导而不是兜底。
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const SNAP = path.join(ROOT, '_cache', 'last-good');

const degraded = [];

function snapshotPath(name) { return path.join(SNAP, name + '.json'); }

function read(name, opts = {}) {
  const required = opts.required !== false;
  const main = path.join(SRC, name + '.json');
  let raw;
  try {
    raw = fs.readFileSync(main, 'utf8');
    const val = JSON.parse(raw);
    try {                                  // 读成功 → 更新快照（下次坏掉时用这份）
      fs.mkdirSync(SNAP, { recursive: true });
      const sp = snapshotPath(name);
      if (!fs.existsSync(sp) || fs.readFileSync(sp, 'utf8') !== raw) fs.writeFileSync(sp, raw);
    } catch (e) { /* 快照写不了不影响主流程 */ }
    return val;
  } catch (e) {
    try {
      const val = JSON.parse(fs.readFileSync(snapshotPath(name), 'utf8'));
      degraded.push({ name, why: e.message, from: 'last-good' });
      return val;
    } catch (e2) {
      degraded.push({ name, why: e.message, from: 'none' });
      if (required) throw new Error(`表 ${name} 读不了，且没有可用快照：${e.message}`);
      return null;
    }
  }
}

const list = () => degraded.slice();
const report = () => degraded.length ? degraded.map(d => `${d.name}(${d.from})`).join(', ') : '';

module.exports = { read, degraded, list, report, SRC, SNAP };
