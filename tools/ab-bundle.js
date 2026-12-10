// A/B：同一个队伍、同一个存档，在两版 bundle 上各打 N 场，比较层数
// 用法：node tools/ab-bundle.js app.bd2af65dff.js [runs=8] [themes=galleries,flooded,dark]
// 每跑完一版恢复 min.html 指向最新版（last-wins 由调用方保证顺序）
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const MIN = path.join(ROOT, '_cache', 'gamehost', 'min.html');
const BUNDLE = process.argv[2];
const RUNS = +(process.argv[3] || 8);
const THEMES = (process.argv[4] || 'galleries,flooded,dark').split(',');

if (!BUNDLE) { console.error('用法: node tools/ab-bundle.js <bundle.js> [runs] [themes]'); process.exit(1); }
const html = fs.readFileSync(MIN, 'utf8');
fs.writeFileSync(MIN, html.replace(/\/bundle\/app\.[0-9a-f]+\.js/, '/bundle/' + BUNDLE));
console.log('bundle →', BUNDLE);

const UJ = require('./underjudge.js');
const SAVE = JSON.parse(fs.readFileSync(process.env.PCG_SAVE || path.join(ROOT, '_cache', 'save.json'), 'utf8'));
const plan = JSON.parse(fs.readFileSync(path.join(ROOT, 'out-underplan-multi.json'), 'utf8')).plan || [];
const byUid = new Map(SAVE.mons.map(m => [String(m.uid), m]));

function spec(m) {
  const full = byUid.get(String(m.uid)) || m;
  return { uid: m.uid, id: m.id, level: full.level, rank: full.rank || 0, shiny: !!full.shiny,
           ...(full.taste ? { taste: full.taste } : {}), ...(Array.isArray(full.ban) && full.ban.length ? { ban: full.ban } : {}) };
}
const pick = [];
for (const tk of THEMES) {
  const p = plan.find(x => x.themeKey === tk);
  if (p) pick.push({ themeKey: tk, specs: p.team.map(spec), label: p.team.map(m => m.id).join('/') });
}

(async () => {
  const out = [];
  for (const t of pick) {
    const r = await UJ.runBatch([{ specs: t.specs, runs: RUNS }], t.themeKey, 1, { workers: 2 });
    const f = (r[0] && r[0].floors || []).slice().sort((a, b) => a - b);
    const med = f.length ? (f.length % 2 ? f[(f.length - 1) / 2] : (f[f.length / 2 - 1] + f[f.length / 2]) / 2) : 0;
    out.push({ theme: t.themeKey, team: t.label, floors: f, median: med, mean: +(f.reduce((a, b) => a + b, 0) / Math.max(1, f.length)).toFixed(1) });
    console.log(t.themeKey, '中位', med, '均', out[out.length - 1].mean, '|', f.join(','));
  }
  fs.writeFileSync(path.join(ROOT, 'out-ab-' + BUNDLE.replace(/\D+/g, '').slice(-6) + '.json'), JSON.stringify(out, null, 1));
  await UJ.close();
  // 恢复指向最新 bundle
  const latest = fs.readdirSync(path.join(ROOT, '_cache', 'gamehost', 'bundle'))
    .filter(x => /^app\..*\.js$/.test(x)).map(x => ({ x, t: fs.statSync(path.join(ROOT, '_cache', 'gamehost', 'bundle', x)).mtimeMs }))
    .sort((a, b) => b.t - a.t)[0].x;
  fs.writeFileSync(MIN, fs.readFileSync(MIN, 'utf8').replace(/\/bundle\/app\.[0-9a-f]+\.js/, '/bundle/' + latest));
  console.log('min.html 恢复 →', latest);
})().catch(async e => { console.error(e); try { await UJ.close(); } catch (_) { } process.exit(1); });
