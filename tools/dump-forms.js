// 导出每个神兽区游戏自己用的「对手形态 + 血量/攻击旋钮」
// 游戏在 static 战里用 zone.foe / LegendZones.eliteFoe(zone) 决定打哪只（多形态：386→38601…），
// 旋钮再走 knobs()/eliteKnobs()（含 formKnobs 与 ELITE_P 系数）。我们以前按 zone.id 打基础形态，差 20+。
// 用法：node tools/dump-forms.js  → 写 src/zoneknobs.json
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
  await s.waitFor(`return !!(globalThis.__PCT__ && __PCT__.LegendZones);`, 40000);

  const out = await s.eval(`
    const LZ = __PCT__.LegendZones, C = __PCT__.CONFIG;
    const res = {};
    for (const z of LZ.ZONES) {
      const foe = LZ.foe(z), ef = LZ.eliteFoe(z);
      let normal = null, elite = {};
      try { normal = LZ.knobs(z.id, foe); } catch (e) { normal = { err: e.message }; }
      for (let t = 1; t <= 5; t++) {
        try { elite[t] = LZ.eliteKnobs(z.id, ef, t); } catch (e) { elite[t] = { err: e.message }; }
      }
      res[z.id] = { foe, eliteFoe: ef, level: z.level || 100, normal, elite,
        forms: z.forms || null, formKnobs: z.formKnobs || null, weather: 'weather' in z ? z.weather : null,
        zone: z.zone, region: z.region, bg: z.bg, sky: z.sky, habitat: z.habitat,
        fallback: z.fallback, scene: z.scene, burst: z.burst || null, counter: z.counter || null };
    }
    return { zones: res, count: Object.keys(res).length, eliteP: C.ELITE, legend: C.LEGEND_ZONE };
  `);
  console.log('导出', out.count, '个神兽区');
  const diffs = [];
  const L = require(path.join(ROOT, 'src', 'legends.json'));
  for (const z of L.ZONES) {
    const g = out.zones[z.id];
    if (!g) { diffs.push([z.id, '游戏里查不到']); continue; }
    if (g.eliteFoe !== z.id) diffs.push([z.id, '形态 ' + z.id + ' → ' + g.eliteFoe]);
    if (g.normal && Math.abs((g.normal.hp ?? 0) - (z.hp ?? 0)) > 0.01) diffs.push([z.id, 'hp ' + z.hp + ' → ' + g.normal.hp]);
    if (g.normal && Math.abs((g.normal.power ?? 0) - (z.power ?? 0)) > 0.001) diffs.push([z.id, 'power ' + z.power + ' → ' + g.normal.power]);
  }
  console.log('与 legends.json 的差异（' + diffs.length + ' 处）:');
  for (const d of diffs.slice(0, 40)) console.log('  ', d[0], d[1]);

  fs.writeFileSync(path.join(ROOT, 'src', 'zoneknobs.json'), JSON.stringify(out));

  // 形态表（含 Mega）：游戏自己维护的 FORMS.LIST，带 base / mega / form / types / stats。
  // Mega 在游戏里是**独立 dex 条目 + 由原种进化而来**，不是战斗内变身；
  // 合法性由 FORMS 决定：一队只能 1 只 Mega（speciesOf 把所有 mega 归成同一个键），且 Mega 与原种不能同队。
  const forms = await s.eval(`return __PCT__.FORMS.LIST;`);
  fs.writeFileSync(path.join(ROOT, 'src', 'forms.json'), JSON.stringify(forms));
  const megaN = forms.filter(f => f.mega).length;
  console.log('written src/forms.json  ' + forms.length + ' 条（其中 Mega ' + megaN + ' 条）' +
    (forms.filter(f => /^(Méga|Primo)/.test(f.form || '')).length ? '' : ''));
  console.log('written src/zoneknobs.json  ' + (fs.statSync(path.join(ROOT, 'src', 'zoneknobs.json')).size / 1024).toFixed(0) + 'KB');

  await s.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
