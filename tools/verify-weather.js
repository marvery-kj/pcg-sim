// 校验 src/weather-slots.json 的 slot=当前 是否与游戏实时 WEATHER.current(node) 一致
'use strict';
const fs = require('fs'); const path = require('path');
const { start } = require('./host.js');
const { open, sleep } = require('./cdp.js');
const ROOT = path.join(__dirname, '..');

const HARNESS = `
  globalThis.__wxNow = function () {
    const G = __PCT__.Game, LZ = __PCT__.LegendZones, W = __PCT__.WEATHER, C = __PCT__.CONFIG;
    const slot = Math.floor((G.now ? G.now() : Date.now()) / C.WEATHER.SLOT_MS);
    const out = {};
    for (const zone of LZ.ZONES) {
      const base = { name: zone.zone, bg: zone.bg, fallback: zone.fallback, scene: zone.scene,
                     sky: zone.sky, habitat: zone.habitat, ch: G.S.adv.chapter };
      if ('weather' in zone) base.weather = zone.weather;
      const node = { ...base, type: 'static', zone: zone.id, text: '' };
      out[zone.id] = W.current(node) || null;
    }
    return { slot, zones: out };
  };
  'ok';
`;

(async () => {
  await start(8796).catch(e => { if (e.code !== 'EADDRINUSE') throw e; });
  const s = await open('http://127.0.0.1:8796/min.html', { port: 9412, profile: path.join(ROOT, '_cache', '_chrome_wx') });
  const saveText = fs.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8');
  await s.goto('http://127.0.0.1:8796/min.html'); await sleep(1200);
  await s.eval(`localStorage.setItem('gachamon-save-v1', ${JSON.stringify(saveText)}); return 1;`);
  await s.goto('http://127.0.0.1:8796/min.html');
  const ready = await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.Adventure && __PCT__.Game.S);`, 40000);
  if (!ready) { console.error('游戏没起来'); process.exit(1); }
  await s.eval(HARNESS);
  const live = await s.eval(`return globalThis.__wxNow();`);
  await s.close();
  const dump = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'weather-slots.json'), 'utf8'));
  const off = live.slot - dump.fromSlot;
  let same = 0, diff = [];
  for (const [zid, key] of Object.entries(live.zones)) {
    const mine = (dump.zones[zid] || [])[off];
    if ((mine ?? null) === (key ?? null)) same++;
    else diff.push(`${zid}: 实测 ${key} / 表 ${mine}`);
  }
  console.log(`实时 slot=${live.slot}，表起始 slot=${dump.fromSlot}，偏移 ${off}`);
  console.log(`一致 ${same}/${Object.keys(live.zones).length}`);
  if (diff.length) console.log('不一致：\n  ' + diff.slice(0, 10).join('\n  ') + (diff.length > 10 ? `\n  …共 ${diff.length} 处` : ''));
})().catch(e => { console.error(e); process.exit(1); });
