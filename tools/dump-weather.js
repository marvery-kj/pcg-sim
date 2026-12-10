// t000038 B：把「各区当前/未来天气」按 slot 预算出来，给离线页面用（不必内联 bundle 公式）。
// 原理：游戏 WEATHER.current(node) 的结果只取决于 (zone 名/climate/章节, slot 序号, 是否夜间)；
//   在无头页面里把 Game.now 换成假时钟，逐 slot 问一次官方实现 → 结果与线上逐字一致。
// 用法：
//   node tools/dump-weather.js [小时数=168]      # 默认 7 天
// 产出：src/weather-slots.json  { slotMs, fromSlot, hours, gen, zones:{zid:[key|null,...]} }
'use strict';
const fs = require('fs');
const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');

const ROOT = path.join(__dirname, '..');
const HOURS = +process.argv[2] || 168;
const PORT = 9411;

const HARNESS = `
  const G = __PCT__.Game, LZ = __PCT__.LegendZones, A = __PCT__.Adventure, W = __PCT__.WEATHER;
  globalThis.__wxDump = function (hours) {
    const slotMs = __PCT__.CONFIG.WEATHER.SLOT_MS;
    const nowMs = G.now ? G.now() : Date.now();
    const from = Math.floor(nowMs / slotMs);
    const realNow = G.now;
    const zones = {};
    for (const zone of LZ.ZONES) {
      const adv = G.S.adv;
      const back = adv.chapter;
      const base = { name: zone.zone, bg: zone.bg, fallback: zone.fallback, scene: zone.scene,
                     sky: zone.sky, habitat: zone.habitat, ch: back };
      if ('weather' in zone) base.weather = zone.weather;
      const node = { ...base, type: 'static', zone: zone.id, text: '' };
      const arr = [];
      for (let k = 0; k <= hours; k++) {
        const t = (from + k) * slotMs;
        G.now = () => t;
        let key = null;
        try { key = W.current(node) || null; } catch (e) { key = '__err__'; }
        arr.push(key);
      }
      G.now = realNow;
      zones[zone.id] = arr;
    }
    return { slotMs, fromSlot: from, hours, zones };
  };
  'ok';
`;

(async () => {
  console.log('① 起 CDN'); await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: PORT, profile: path.join(ROOT, '_cache', '_chrome_wx') });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html');
  await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  console.log('② 等 __PCT__');
  const ready = await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000);
  if (!ready) { console.error('游戏没起来'); process.exit(1); }
  console.log('③ 注入 harness');
  await s.eval(HARNESS);
  console.log('④ 逐 slot 抓天气');
  const out = await s.eval(`return globalThis.__wxDump(${HOURS});`);
  await s.close();
  if (!out || !out.zones) { console.error('抓取失败'); process.exit(1); }
  out.gen = new Date().toISOString();
  const dst = path.join(ROOT, 'src', 'weather-slots.json');
  fs.writeFileSync(dst, JSON.stringify(out));
  const nz = Object.keys(out.zones).length;
  const sample = Object.entries(out.zones).slice(0, 3).map(([k, v]) => `${k}:${v.slice(0, 6).join('/')}`);
  console.log(`weather-slots.json  ${nz} 个区 × ${HOURS + 1} 个 slot（slotMs=${out.slotMs}，from=${out.fromSlot}）`);
  console.log('样例：' + sample.join('  |  '));
  console.log('文件大小 ' + (fs.statSync(dst).size / 1024).toFixed(0) + 'KB');
})().catch(e => { console.error(e); process.exit(1); });
