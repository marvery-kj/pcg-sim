// 回归门禁：改完东西跑一遍，防止「数字还能出但底子是坏的」
//
//   node tools/gate.js            # 快检（无浏览器，~5 秒）
//   node tools/gate.js --full     # 加一条真打（无头 Chrome，~30 秒）
//
// 查什么（每条都能独立看懂为什么值钱）：
//   1 语法   —— 核心文件 node --check 过不去，页面和 CLI 全废
//   2 配置   —— 表与游戏 bundle 不漂移（游戏更新后最容易被忘的一步）
//   3 页面   —— 重新打包后不能残留 require（p000056：漏替换 require = 整页白屏）
//   4 计划   —— 派队表的队数=当日上限、每队 3 只、跨队不重复、名字能翻成简中
//   5 引擎   —— 面板函数能给出一只有理有据的面板（防表被导坏）
//   6 天气   —— src/weather-slots.json 覆盖当前 slot（过期后页面会静默退回无天气）
//   7 真打   —— --full：一队打 2 场，层数 > 0（防 judge/引擎/存档链路断）
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const FULL = process.argv.includes('--full');
const rows = [];
const ok = (name, detail, ms) => rows.push({ name, pass: true, detail, ms });
const bad = (name, detail, ms) => rows.push({ name, pass: false, detail, ms });

function timed(fn) {
  const t = Date.now();
  try { const d = fn(); return { d, ms: Date.now() - t }; }
  catch (e) { return { err: e, ms: Date.now() - t }; }
}
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// 1 语法
{
  const files = ['src/engine.js', 'src/searchUnder.js', 'src/searchLegend.js', 'src/underPlan.js',
                 'src/zhnames.js', 'build-site.js', 'tools/daily-plan.js', 'tools/underplan-multi.js',
                 'tools/underplan-general.js', 'tools/underjudge.js', 'tools/config-drift.js'];
  const { err, ms } = timed(() => { for (const f of files) run(process.execPath, ['--check', f]); });
  err ? bad('语法检查', err.message.split('\n')[0], ms) : ok('语法检查', files.length + ' 个文件', ms);
}

// 2 配置漂移（公共仓库没有游戏包时跳过——config-drift 要靠它比对）
{
  const bdir = path.join(ROOT, '_cache', 'gamehost', 'bundle');
  const hasBundle = fs.existsSync(bdir) && fs.readdirSync(bdir).some(f => /^app\..*\.js$/.test(f));
  if (!hasBundle) ok('配置漂移', '跳过（无游戏包）', 0);
  else {
    const { d, err, ms } = timed(() => run(process.execPath, ['tools/config-drift.js']));
    if (err) bad('配置漂移', '跑不起来：' + err.message.split('\n')[0], ms);
    else if (String(d).includes('✓ 无漂移')) ok('配置漂移', '无漂移', ms);
    else bad('配置漂移', String(d).split('\n').filter(x => x.includes('| ') && !x.startsWith('|--')).slice(1, 3).join(' ; ') || '有漂移', ms);
  }
}

// 3 页面打包
{
  const { d, err, ms } = timed(() => { run(process.execPath, ['build-site.js']); return fs.readFileSync(path.join(ROOT, 'site', 'index.html'), 'utf8'); });
  if (err) bad('页面打包', err.message.split('\n')[0], ms);
  else {
    const req = (d.match(/require\(/g) || []).length;
    const size = Math.round(d.length / 1024);
    // worker 里不能引用主线程变量：2026-12-10 曾因 WORKER_SRC 里写 WXNOW 导致页面搜索全挂（ReferenceError）
    let workerBad = '';
    const wm = d.match(/const WORKER_SRC = ("(?:[^"\\]|\\.)*")/);
    if (!wm) workerBad = '找不到 WORKER_SRC';
    else {
      try {
        const src = JSON.parse(wm[1]);
        // 只看「真调用」：注释里提到名字不算（页面里到处都是解释性注释）
        const pats = [[/WXNOW\s*\(/, 'WXNOW('], [/WEATHER_SLOTS\s*[.\[]/, 'WEATHER_SLOTS[]'], [/WX_DMG\s*[.\[]/, 'WX_DMG[]']];
        const hit = pats.find(([re]) => re.test(src));
        if (hit) workerBad = 'worker 引用了主线程变量 ' + hit[1];
      } catch (e) { workerBad = 'WORKER_SRC 解析失败'; }
    }
    (req === 0 && d.length > 500e3 && !workerBad)
      ? ok('页面打包', size + 'KB / require 0 / worker 隔离 OK', ms)
      : bad('页面打包', workerBad || `require ${req} 处 / ${size}KB`, ms);
  }
}

// 4 派队表一致性（没有 out-daily-plan.json 时跳过：那是我自己存档的派队表，不随仓库走）
if (!fs.existsSync(path.join(ROOT, 'out-daily-plan.json'))) {
  ok('派队表', '跳过（无派队表）', 0);
} else {
  const { d, err, ms } = timed(() => {
    const E = require('../src/engine');
    const ZN = require('../src/zhnames');
    const plan = JSON.parse(fs.readFileSync(path.join(ROOT, 'out-daily-plan.json'), 'utf8'));
    const U = E.C.UNDERGROUND;
    const dayMax = (U.PER_DAY || 8) + (U.PER_BOUGHT || []).reduce((a, b) => a + b, 0);
    const teams = plan.plan || [];
    const problems = [];
    if (teams.length !== dayMax) problems.push(`队数 ${teams.length} ≠ 当日上限 ${dayMax}`);
    const seen = new Set();
    for (const t of teams) {
      if (!t.team || t.team.length !== 3) problems.push(`某队不是 3 只`);
      for (const m of (t.team || [])) {
        const k = String(m.uid ?? m.id);
        if (seen.has(k)) problems.push('跨队重复：' + k);
        seen.add(k);
        const nm = ZN.mon(m.id);
        if (/[A-Za-zÀ-ÿ]{3,}/.test(nm)) problems.push('未翻译：' + m.id + '→' + nm);
      }
    }
    return problems;
  });
  if (err) bad('派队表', err.message.split('\n')[0], ms);
  else d.length ? bad('派队表', d.slice(0, 3).join(' ; '), ms) : ok('派队表', '队数/3 只/不重复/简中 全过', ms);
}

// 5 引擎面板抽样
{
  const { d, err, ms } = timed(() => {
    const E = require('../src/engine');
    const C = E.C.UNDERGROUND;
    const need = ['PER_DAY', 'PER_BOUGHT', 'SLOTS', 'SLOT_BUY', 'FLOORS'];
    const miss = need.filter(k => C[k] === undefined);
    if (miss.length) throw new Error('UNDERGROUND 缺 ' + miss.join(','));
    const u = E.unit({ id: 150, level: 100 });      // 超梦（unit() 把面板放在 st 里）
    if (!(u.hp > 0 && u.st && u.st.atk > 0 && u.st.spa > 0)) throw new Error('unit() 面板异常：' + JSON.stringify(u.st));
    if (!(E.DEX[64602] && E.DEX[64602].stats)) throw new Error('DEX 缺形态 64602');
    return `超梦 HP${u.hp} 攻${u.st.atk} 特攻${u.st.spa}`;
  });
  err ? bad('引擎面板', err.message, ms) : ok('引擎面板', d, ms);
}

// 6 天气表时效（t000038 B）：页面按 slot 预算的真实天气；窗口过期后 WXNOW 会静默退回 null，
//   也就是「悄悄地不再按天气算」—— 这种失效必须在门禁里喊出来。
{
  const { d, err, ms } = timed(() => {
    const P = path.join(ROOT, 'src', 'weather-slots.json');
    if (!fs.existsSync(P)) throw new Error('缺 src/weather-slots.json（跑 tools/dump-weather.js 168）');
    const j = JSON.parse(fs.readFileSync(P, 'utf8'));
    const arr = j.zones[Object.keys(j.zones)[0]] || [];
    const i = Math.floor(Date.now() / j.slotMs) - j.fromSlot;
    if (i < 0 || i >= arr.length) throw new Error(`窗口已过期（偏移 ${i} / 长 ${arr.length}）→ 跑 dump-weather.js 168 再 build-site`);
    return { n: Object.keys(j.zones).length, remain: ((arr.length - 1 - i) * j.slotMs) / 3600000 };
  });
  if (err) bad('天气表', err.message.split('\n')[0], ms);
  else ok('天气表', d.n + ' 区 · 剩 ' + Math.round(d.remain) + ' 小时' + (d.remain < 24 ? '（<24h，该刷新）' : ''), ms);
}

// 7 真打（可选）
if (FULL) {
  (async () => {
    const t = Date.now();
    try {
      const fs2 = fs;
      const UJ = require('./underjudge.js');
      const SAVE = JSON.parse(fs2.readFileSync(path.join(ROOT, '_cache', 'save.json'), 'utf8'));
      const plan = JSON.parse(fs2.readFileSync(path.join(ROOT, 'out-daily-plan.json'), 'utf8')).plan || [];
      const byUid = new Map(SAVE.mons.map(m => [String(m.uid), m]));
      const p = plan[0];
      const specs = p.team.map(m => {
        const f = byUid.get(String(m.uid)) || m;
        return { uid: m.uid, id: m.id, level: f.level, rank: f.rank || 0, shiny: !!f.shiny };
      });
      const r = await UJ.runBatch([{ specs, runs: 2 }], p.themeKey, 1, { workers: 1 });
      const fl = (r[0] && r[0].floors) || [];
      await UJ.close();
      (fl.length && fl.every(x => x > 0)) ? ok('真打抽样', `${p.themeKey} 2 场：${fl.join(',')} 层`, Date.now() - t)
        : bad('真打抽样', '层数异常：' + JSON.stringify(fl), Date.now() - t);
    } catch (e) {
      bad('真打抽样', e.message.split('\n')[0], Date.now() - t);
    }
    report();
  })();
} else report();

function report() {
  const w = Math.max(...rows.map(r => [...r.name].length)) + 2;
  const cjk = s => [...String(s)].reduce((a, ch) => a + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0);
  const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - cjk(s)));
  console.log('\n门禁结果' + (FULL ? '（含真打）' : '（快检）'));
  console.log('─'.repeat(64));
  for (const r of rows) console.log(`${r.pass ? '✓' : '✗'} ${pad(r.name, w)} ${pad(r.detail, 34)} ${r.ms}ms`);
  const fail = rows.filter(r => !r.pass);
  console.log('─'.repeat(64));
  console.log(fail.length ? `FAIL ${fail.length} / ${rows.length}` : `PASS ${rows.length} / ${rows.length}`);
  process.exit(fail.length ? 1 : 0);
}
