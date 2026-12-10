// t000038 B：离线页面用的「当前天气」查询（数据来自 tools/dump-weather.js 生成的 src/weather-slots.json）
// 页面内由 build-site 内联（表 + 查询函数），不能 require 本文件（浏览器端没有 module）。
'use strict';
let TB;
function table() {
  if (TB !== undefined) return TB;
  try { TB = require('./weather-slots.json'); } catch (e) { TB = null; }
  return TB;
}
function slotAt(nowMs) { const t = table(); return t ? Math.floor((nowMs ?? Date.now()) / t.slotMs) : 0; }
function wxOf(zid, nowMs) {
  const t = table(); if (!t) return null;
  const arr = t.zones[String(zid)]; if (!arr) return null;
  const i = slotAt(nowMs) - t.fromSlot;
  if (i < 0 || i >= arr.length) return null;   // 超出预算窗口 → 不猜，返回 null
  return arr[i] || null;
}
module.exports = { wxOf, slotAt, table };
