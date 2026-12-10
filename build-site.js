// 把 PCG-Sim 打包成单文件网页：node build-site.js
// 产出 site/index.html —— 自包含（数据内联 + Web Worker），双击即可用
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

// 表级降级（同 src/tabledata.js 的思路）：读不到就用 _cache/last-good 的快照，
// 再不行就置 null 并把名字记进 DEGRADED —— 页面按「该表缺失」关闭对应功能，而不是整页打不开。
const SNAP = path.join(ROOT, '_cache', 'last-good');
const DEGRADED = [];
// 错误信息会内联进页面：别把本机绝对路径也带上（换台机器看就是「E://ai-work//...」很怪）
const cleanErr = m => String(m).replace(ROOT + path.sep, '').replace(/^ENOENT: no such file or directory, open /, 'ENOENT ');
const readJSON = (p, opts = {}) => {
  const name = path.basename(p, '.json');
  let raw;
  try {
    raw = read(p);
    const v = JSON.parse(raw);
    try {
      fs.mkdirSync(SNAP, { recursive: true });
      const sp = path.join(SNAP, name + '.json');
      if (!fs.existsSync(sp) || fs.readFileSync(sp, 'utf8') !== raw) fs.writeFileSync(sp, raw);
    } catch (e) { /* 快照写不了不影响打包 */ }
    return v;
  } catch (e) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(SNAP, name + '.json'), 'utf8'));
      DEGRADED.push({ name, from: 'last-good', why: cleanErr(e.message) });
      console.log('⚠ 表 ' + name + ' 读失败，用上次成功的快照：' + e.message);
      return v;
    } catch (e2) {
      DEGRADED.push({ name, from: 'none', why: cleanErr(e.message) });
      if (opts.required === false) { console.log('⚠ 表 ' + name + ' 缺失（已降级）：' + e.message); return null; }
      throw new Error('表 ' + name + ' 读不了且无快照：' + e.message);
    }
  }
};

// ---------- 1. 精简数据 ----------
const T = readJSON('src/tables.json');
const dex = T.POKEDEX.map(p => ({
  id: p.id, name: p.name, types: p.types, stats: p.stats,
  ...(p.legendary ? { legendary: true } : {}),
  ...(p.mythical ? { mythical: true } : {}),
  ...(p.baby ? { baby: true } : {}),
  learn: p.learn || [],
}));
const moves = {};
for (const [k, m] of Object.entries(T.MOVES)) {
  moves[k] = { name: m.name, type: m.type, power: m.power, acc: m.acc, cat: m.cat };
}

// CONFIG 里只保留模拟用得到的键（去掉纯文案/商店/活动表）
const KEEP = [
  'TEAM_SIZE', 'MAX_LEVEL', 'LEVEL_GAP', 'TYPE_EFF_MAX', 'TYPE_EFF_MIN',
  'ACC_CURVE', 'MOVE_POWER_OVERRIDES', 'MULTI_HIT', 'MULTI_HIT_ODDS', 'MOVE_BLACKLIST', 'SIGNATURE_POWER',
  'CRIT_CHANCE', 'CRIT_MULT', 'MAX_ROUNDS', 'STATUS_FX', 'BOSS_STATUS', 'STATUS_RESIST',
  'STATUS_SURE', 'STATUS_TEAM', 'STATUS_PARA_COST', 'STATUS_MOVE_CHANCE',
  'FULL_PARA_CHANCE', 'THAW_CHANCE', 'CONFUSION_SELF_HIT',
  'ENEMY_DAMAGE', 'ENEMY_HP_PER_ALLY', 'LEGEND_ZONE', 'ELITE',
  'HP_LEVEL_SCALE', 'HP_LEVEL_MAX', 'HP_BOOST', 'RANK_STAT', 'RANK_MAX',
  'SHINY_STAT_BONUS', 'TASTES', 'TEAM_APART', 'TEAM_SIZE',
  'UNDERGROUND', 'VERSION',
];
const cfg = {};
for (const k of KEEP) if (T.CONFIG[k] !== undefined) cfg[k] = T.CONFIG[k];
// 地下通道：aura 要 RANK_STAT；面板要「每天几场/槽位几个」这几个数（t000033）
if (cfg.UNDERGROUND) {
  const U0 = cfg.UNDERGROUND;
  cfg.UNDERGROUND = {};
  for (const k of ['RANK_STAT', 'PER_DAY', 'PER_BOUGHT', 'SLOTS', 'SLOT_BUY', 'FLOORS', 'START_FLOORS', 'START_BONUS'])
    if (U0[k] !== undefined) cfg.UNDERGROUND[k] = U0[k];
}

const tables = { POKEDEX: dex, MOVES: moves, CONFIG: cfg, TYPE_CHART: T.TYPE_CHART, EVOLUTIONS: T.EVOLUTIONS || {} };
const legends = readJSON('src/legends.json', { required: false }) || { ZONES: [], ELITE_P: {} };
const forms = readJSON('src/forms.json', { required: false }) || [];

const LEAGUE = readJSON('src/league.json', { required: false }) || { byReg: {} };
// 当日派队表（tools/daily-plan.js 产出；缺了就面板提示「先跑 daily-plan」）
const DAILY_JSON = readJSON('out-daily-plan.json', { required: false });
let GUIDE = {};
try { GUIDE = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams.json'), 'utf8')); } catch (e) { GUIDE = {}; }

// 攻略站全量 top10（练度匹配用）：压成紧凑数组，只保留匹配与展示需要的字段
let MALL = null;
try {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'guide-teams-all.json'), 'utf8'));
  const labels = [], li = {};
  const lab = l => { if (!(l in li)) { li[l] = labels.length; labels.push(l); } return li[l]; };
  const FL = { 辣: 1, 涩: 2, 干: 3, 苦: 4, 甜: 5 };
  const stOf = lb => { for (const ch of (lb || '')) if (FL[ch]) return FL[ch]; return 0; };
  const pack = t => [t.winRate, t.avgTurns, lab(t.tierLabel), t.ids,
    t.monBuilds.map(b => [b.s ? 1 : 0, +(b.r || 0), +(b.pct || 0), stOf(b.lbl)])];
  const byFoe = {};
  for (const b of raw.bosses) {
    const n = (b.normal ? b.normal.top10 : []).map(pack);
    const e = {};
    for (const [d, x] of Object.entries(b.elites || {})) e[d] = (x.top10 || []).map(pack);
    byFoe[b.foeId] = { n, e };
  }
  MALL = { labels, byFoe };
  console.log('练度匹配数据：', raw.bosses.length, '个 BOSS →', Math.round(JSON.stringify(MALL).length / 1024), 'KB');
} catch (e) { MALL = null; console.log('⚠ 缺 src/guide-teams-all.json，练度匹配关闭：' + e.message); }
// 回归结果里 |偏差| >30pp 的 BOSS：页面上标警告
let BIAS = {};
try {
  const rg = JSON.parse(fs.readFileSync(path.join(ROOT, 'out-regress.json'), 'utf8'));
  for (const b of rg.bossBias || []) if (Math.abs(b.d) > 30) BIAS[b.id] = Math.round(b.d);
  if (!rg.bossBias) for (const d of rg.detail || []) if (Math.abs(d.d) > 30) BIAS[d.id] = Math.round(d.d);
} catch (e) { BIAS = {}; }
const learnall = readJSON('src/learnall.json', { required: false });
const zoneknobs = readJSON('src/zoneknobs.json', { required: false });
// 浏览器侧的 TD 桩：让打包进来的 engine/legend 里 `TD.read('x')` 等价于取同一份内联数据
const TD_STUB = `{ read: (n) => __DATA[n] || null, degraded: __DATA.degraded, list: () => __DATA.degraded, report: () => (__DATA.degraded || []).map(d => d.name).join(',') }`;
const DATA = JSON.stringify({ tables, legends, forms, league: null, learnall, zoneknobs,
                              degraded: DEGRADED, td: '__TD__' }).replace('"__TD__"', 'null');
if (DEGRADED.length) console.log('⚠ 降级的表：' + DEGRADED.map(d => d.name + '(' + d.from + ')').join(', '));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh.json'), 'utf8'));
// 官方平铺词条（法文→简中，3153 条）：形态名/主题名/道具名的兜底翻译（t000034）
const ZUI = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'zh-ui.json'), 'utf8')); } catch (e) { return {}; } })();
const ZN = require('./src/zhnames.js');
const THEME_ZH = ZN.THEME_ZH;
// 每个形态 id → 完整简中名（比解析 DEX 法文名靠谱：纪念形态的法文名里套着英文/法文括号）
const FORMFULL = {};
for (const f of (require('./src/forms.json') || [])) { const n = ZN.formName(f.id); if (n) FORMFULL[f.id] = n; }
const ZONE_ZH = require('./src/zone-zh.js');

// ---------- 2. 打包引擎源码 ----------
function wrap(file, map) {
  let src = read(file);
  for (const [from, to] of Object.entries(map)) {
    src = src.split(from).join(to);
  }
  src = src.replace(/module\.exports\s*=\s*/, 'return ');
  return src;
}

const engineSrc = wrap('src/engine.js', {
  "const TD = require('./tabledata.js');": 'const TD = __TD;',
  "const T = TD.read('tables');": 'const T = __T;',
  "const _LA = TD.read('learnall', { required: false });": 'const _LA = __DATA.learnall;',
});
const legendSrc = wrap('src/modes/legend.js', {
  "const E = require('../engine');": '',
  "const TD = require('../tabledata.js');": 'const TD = __TD;',
  "const FORMS = TD.read('forms', { required: false }) || [];": 'const FORMS = __FORMS;',
  "const _LG = TD.read('legends', { required: false }) || {};": 'const _LG = __LEGENDS;',
  "const _ZK = TD.read('zoneknobs', { required: false });": 'const _ZK = __DATA.zoneknobs;',
});
const leagueSrc = '';  // t0000xx 砍掉联盟模拟
const leagueSearchSrc = '';  // t0000xx 砍掉联盟模拟
const shinyDexSrc = wrap('src/shinyDex.js', {
  "const TD = require('./tabledata.js');": 'const TD = __TD;',
  "FORMS = require('./forms.json') || [];": 'FORMS = __FORMS || [];',
});
const searchSrc = wrap('src/searchLegend.js', {
  "const E = require('./engine');": '',
  "const L = require('./modes/legend');": '',
  "const SD = require('./shinyDex');": '',
});
const matchSrc = wrap('src/matchTeams.js', {});

// 运行时（主线程与 worker 共用同一段）
const RUNTIME = `
const __DATA = ${DATA};
const __T = __DATA.tables, __FORMS = __DATA.forms, __LEGENDS = __DATA.legends, __LEAGUE = __DATA.league;
// 表级降级的浏览器桩：内联包里每张表就是一个键，读不到就是 null（引擎里已有 null 分支）
const __TD = { read: (n) => __DATA[n] || null, degraded: __DATA.degraded || [],
               list: () => __DATA.degraded || [], report: () => (__DATA.degraded || []).map(d => d.name).join(',') };
const E = (function(){ ${engineSrc} })();
const L = (function(){ ${legendSrc} })();
const LM = (function(){ ${leagueSrc} })();
const SD = (function(){ ${shinyDexSrc} })();
globalThis.__SD = SD;   // parseSave 在另一个 <script> 里，看不到本 IIFE 的 const SD（t000031）
const S = (function(){ ${searchSrc} })();
const SLM = (function(){ ${leagueSearchSrc} })();
`;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PCG-Sim · 神兽挑战 / 精英</title>
<style>
:root{
  --bg:#f7f7f8; --panel:#fff; --ink:#1a1a1c; --muted:#6b6b73; --line:#e4e4e8;
  --accent:#2f6fed; --accent-soft:#eaf0ff; --warn:#c2410c; --ok:#15803d; --bad:#b91c1c;
  --chip:#f1f1f4;
}
@media (prefers-color-scheme: dark){
  :root{ --bg:#131316; --panel:#1b1b1f; --ink:#e8e8ec; --muted:#9a9aa6; --line:#2b2b33;
    --accent:#6a9bff; --accent-soft:#1d2740; --warn:#f59e0b; --ok:#4ade80; --bad:#f87171; --chip:#24242a; }
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);
  font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}
header{padding:14px 18px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:14px;flex-wrap:wrap;
  background:var(--panel);position:sticky;top:0;z-index:10}
header h1{font-size:15px;margin:0;font-weight:650;letter-spacing:.2px}
header .sub{color:var(--muted);font-size:12px}
.wrap{display:grid;grid-template-columns:320px 1fr;gap:0;min-height:calc(100vh - 53px)}
@media (max-width:880px){.wrap{grid-template-columns:1fr}}
aside{border-right:1px solid var(--line);overflow:auto;max-height:calc(100vh - 53px);background:var(--panel)}
@media (max-width:880px){aside{max-height:none;border-right:none;border-bottom:1px solid var(--line)}}
.reg{position:sticky;top:0;background:var(--panel);padding:8px 14px;font-size:11px;text-transform:uppercase;
  letter-spacing:.8px;color:var(--muted);border-bottom:1px solid var(--line);z-index:2}
.zone{display:flex;align-items:center;gap:8px;padding:7px 14px;cursor:pointer;border-bottom:1px solid var(--line)}
.zone:hover{background:var(--accent-soft)}
.zone.sel{background:var(--accent-soft);box-shadow:inset 3px 0 0 var(--accent)}
.zone .nm{flex:1;min-width:0;overflow:hidden}
.zone .nm .zn{flex-basis:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.zone .zn{font-size:11px;color:var(--muted)}
.badge{font-size:10px;padding:1px 6px;border-radius:999px;background:var(--chip);color:var(--muted);white-space:nowrap}
.badge.got{background:#e8f5ec;color:var(--ok)}
@media (prefers-color-scheme: dark){.badge.got{background:#14301f;color:var(--ok)}}
.badge.el{background:#fff3e0;color:var(--warn)}
@media (prefers-color-scheme: dark){.badge.el{background:#3a2506;color:var(--warn)}}
main{padding:18px 20px 40px;overflow:auto;max-height:calc(100vh - 53px)}
@media (max-width:880px){main{max-height:none}}
h2{font-size:18px;margin:0 0 2px;font-weight:650}
.meta{color:var(--muted);font-size:12px;margin-bottom:14px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px;margin-bottom:14px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.chip{padding:5px 11px;border-radius:999px;border:1px solid var(--line);background:var(--chip);cursor:pointer;font-size:12px;color:var(--ink)}
.chip.on{background:var(--accent);border-color:var(--accent);color:#fff}
.chip.dis{opacity:.4;cursor:not-allowed}
button{padding:8px 14px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;
  cursor:pointer;font-size:13px;font-weight:550}
button.ghost{background:transparent;color:var(--accent)}
button:disabled{opacity:.45;cursor:not-allowed}
label.lbl{font-size:11px;color:var(--muted);display:block;margin-bottom:5px;text-transform:uppercase;letter-spacing:.6px}
.drop{border:2px dashed var(--line);border-radius:10px;padding:18px;text-align:center;color:var(--muted);cursor:pointer}
.drop.hot{border-color:var(--accent);color:var(--accent)}
.big{font-size:34px;font-weight:700;line-height:1}
.stat{display:flex;gap:22px;flex-wrap:wrap;align-items:baseline;margin:6px 0 12px}
.stat .k{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.6px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
th{font-size:11px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.5px}
td.num{text-align:right;font-variant-numeric:tabular-nums}
.mon{display:inline-flex;gap:6px;align-items:center;padding:4px 9px;border-radius:8px;background:var(--chip);margin:3px 3px 3px 0;font-size:12.5px}
.mon i{font-style:normal;font-size:10px;color:var(--muted)}
.bar{height:6px;background:var(--chip);border-radius:99px;overflow:hidden;margin:8px 0}
.bar>i{display:block;height:100%;background:var(--accent);width:0;transition:width .2s}
.hint{font-size:11.5px;color:var(--muted);margin-top:8px}
.tp{display:inline-block;font-size:10px;line-height:1;padding:2.5px 5px;border-radius:4px;color:#fff;
  margin-left:4px;vertical-align:1px;font-weight:600;letter-spacing:.3px}
.tp.lt{color:#2a2a2e}
.tp.sm{font-size:9px;padding:2px 4px;margin-left:3px}
.filters{display:flex;gap:6px;flex-wrap:wrap;padding:9px 14px;border-bottom:1px solid var(--line)}
.filters .chip{padding:3px 9px;font-size:11.5px}
.tpchip{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;
  border:1px solid var(--line);background:var(--chip);cursor:pointer;font-size:11px;color:var(--ink)}
.tpchip i{width:8px;height:8px;border-radius:50%;display:block}
.tpchip.on{background:var(--accent);border-color:var(--accent);color:#fff}
.tpchip.on i{box-shadow:0 0 0 2px rgba(255,255,255,.55)}
.zone .nm{display:flex;align-items:center;gap:0;flex-wrap:wrap}
.warnbox{border-left:3px solid var(--warn);background:var(--chip);padding:8px 11px;border-radius:0 8px 8px 0;font-size:12px;color:var(--muted)}
.pill{display:inline-block;font-size:11px;padding:2px 7px;border-radius:6px;background:var(--chip);color:var(--muted);margin-left:6px}
.und{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:6px 0 10px}
.und .k{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.6px}
.und .v{font-size:17px;font-weight:650}
.undtable td{padding:5px 6px;vertical-align:top}
.undtable .k{font-size:11px;color:var(--muted)}
.mon.done{opacity:.45;text-decoration:line-through}
.chip.warn{background:var(--warn);border-color:var(--warn);color:#fff}

</style>
</head>
<body>
<div id="err" style="display:none;color:#b91c1c;padding:8px 14px;font-size:12px;white-space:pre-wrap"></div>
<script>window.onerror=function(m,src,l){var e=document.getElementById("err");e.style.display="block";e.textContent="脚本错误: "+m+" @行"+l;};</script>
<header>
  <h1>PCG-Sim · 神兽挑战 / 精英 I–V <span class="pill" id="gver"></span></h1>
  <span class="sub" id="hdrsub">未载入存档</span>
</header>
<div class="wrap">
  <aside>
    <div style="padding:12px 14px;border-bottom:1px solid var(--line)">
      <div class="drop" id="drop">拖入 <b>save.json</b>　或点击选择文件<div class="hint">来自 export_now.js 的存档导出</div>
      </div>
      <input type="file" id="file" accept=".json,application/json" hidden>
      <div class="hint" id="saveinfo"></div>
      <div class="row" style="margin-top:8px">
        <button class="ghost" id="reload" style="padding:5px 10px;font-size:12px">↻ 重新读取</button>
        <span class="chip on" id="auto" style="padding:4px 9px;font-size:12px">自动刷新</span>
      </div>
      <div class="hint" id="conn" style="margin-top:4px"></div>
    </div>
    <div id="leagues"></div>
    <div id="modes" style="padding:0 14px 9px"><span class="chip" id="underBtn" style="padding:4px 10px;font-size:12px">▦ 地下通道</span></div>
    <div style="padding:0 14px 9px"><span class="chip" id="gemGap" style="padding:3px 9px;font-size:11.5px">宝石缺口</span></div>
    <div class="filters" id="filters"></div>
    <div class="filters" id="rewfilters" style="padding-top:0"></div>
    <div class="filters" id="gemtypes" hidden style="padding-top:0;gap:5px"></div>
    <div id="zones"></div>
  </aside>
  <main>
    <div id="empty" class="hint" style="margin-top:40px;text-align:center">← 先载入存档，再从左边选一个区域</div>
    <div id="altpane" hidden></div>
    <div id="pane" hidden>
      <h2 id="zname">—</h2>
      <div class="meta" id="zmeta"></div>

      <div class="panel">
        <div id="formwrap" hidden><label class="lbl">形态</label><div class="row" id="forms"></div><div style="height:10px"></div></div>
        <label class="lbl">难度</label>
        <div class="row" id="tiers"></div>
        <div style="height:12px"></div>
        <div class="row">
          <button id="runNow">测当前队伍</button>
          <button id="runSearch" class="ghost">搜最优队（6 只）</button>
          <span class="pill" id="cost"></span>
        </div>
        <div class="bar" id="bar" hidden><i></i></div>
        <div class="hint" id="status"></div>
      </div>

      <div class="panel" id="resPanel" hidden>
        <div class="stat">
          <div><div class="k" id="rWinLab">胜率（本引擎估算）</div><div class="big" id="rWin">—</div></div>
          <div><div class="k">平均回合</div><div id="rRounds" style="font-size:20px;font-weight:600">—</div></div>
          <div><div class="k">胜利时存活</div><div id="rAlive" style="font-size:20px;font-weight:600">—</div></div>
          <div><div class="k">模拟场次</div><div id="rRuns" style="font-size:20px;font-weight:600">—</div></div>
        </div>
        <div id="rJudge" class="hint" style="margin:4px 0 2px"></div>
        <div id="rTeam"></div>
        <div id="rExtra"></div>
      </div>

      <div class="warnbox" id="biasWarn" hidden></div>
      <div class="panel" id="guidePanel" hidden></div>

      <div class="panel">
        <div class="warnbox">
          模型来自游戏 bundle（LegendZones / ao() / gn() / Fs），非官方说明：<br>
          ① 我方 6 只同时在场，按速度排队逐个出手　② BOSS 血量 = 面板 ×4.5 × 区域 hp × 队伍光环　
          ③ 每次我方命中 → BOSS 立刻反击一次（×0.3）；怒气满 8 → 清空并打全队一发（×1.0）×1.0
          ④ 精英战最多带 1 只传说/幻兽　⑤ <b>闪光的光环固定为 1.0</b>，非闪光按 1.15^阶 抬升 BOSS 强度
        </div>
      </div>
    </div>
  </main>
</div>

<script>
(function(){
${RUNTIME}
const MT = (function(){ ${matchSrc} })();
window.PCG = { E, L, S, LM, SLM, MT, DEX: E.DEX, C: E.C };
})();
</script>
<script>
const { E, L, S, LM, SLM, MT } = window.PCG;
const DEX = E.DEX;

// ---------- 简中：宝可梦 / 招式用游戏官方 zh-Hans 语言包，地名用官方译名 ----------
const ZH = ${JSON.stringify(ZH)};
const ZONE_ZH = ${JSON.stringify(ZONE_ZH)};
const LG = ${JSON.stringify(LEAGUE)};
const DAILY = ${JSON.stringify(DAILY_JSON)};
const WEATHER_SLOTS = ${JSON.stringify(readJSON('src/weather-slots.json', { required: false }))};
// 页面里的 E.C 不含 WEATHER（tabledata 裁过），天气倍率在构建时从 tables.json 抄一份
const WX_DMG = ${JSON.stringify((require('./src/tables.json').CONFIG.WEATHER || {}).TYPES || {})};
// t000038：游戏天气是 slot 函数（SLOT_MS 一小时），表由 tools/dump-weather.js 用官方实现预算，
// 窗口外返回 null（不猜）。两侧同口径：搜索/评估都把它喂给 legend 的 opts.weather。
function WXNOW(zid, nowMs) {
  if (!WEATHER_SLOTS) return null;
  const arr = WEATHER_SLOTS.zones[String(zid)];
  if (!arr) return null;
  const i = Math.floor((nowMs ?? Date.now()) / WEATHER_SLOTS.slotMs) - WEATHER_SLOTS.fromSlot;
  return (i >= 0 && i < arr.length) ? (arr[i] || null) : null;
}
// ---------- 当前天气 chip（t000038 B）：可隐藏，表过期自己喊 ----------
const WX_ZH = { clear: '无', rain: '下雨', storm: '雷雨', sun: '大晴天', sand: '沙暴', snow: '下雪',
                ash: '火山灰', fog: '雾', blizzard: '暴雪', breeze: '微风', gale: '大风' };
const WX_TY = { water: '水', electric: '电', fire: '火', grass: '草', ice: '冰', rock: '岩', ground: '地', steel: '钢', flying: '飞' };
function wxInfo(zid) {
  if (typeof WEATHER_SLOTS === 'undefined' || !WEATHER_SLOTS) return null;
  const arr = WEATHER_SLOTS.zones[String(zid)];
  if (!arr) return null;
  const slotMs = WEATHER_SLOTS.slotMs;
  const i = Math.floor(Date.now() / slotMs) - WEATHER_SLOTS.fromSlot;
  return { out: i < 0 || i >= arr.length, key: (i >= 0 && i < arr.length) ? arr[i] : null,
           remainDays: ((arr.length - 1 - i) * slotMs) / 86400000, len: arr.length };
}
function wxChipHtml(zid) {
  let w; try { w = wxInfo(zid); } catch (e) { return ''; }
  if (!w) return '';
  const hidden = (function () { try { return localStorage.getItem('wxchip') === '0'; } catch (e) { return false; } })();
  if (hidden) return '<span data-wx="show" title="显示本区当前天气" style="margin-left:10px;cursor:pointer;color:var(--muted);font-size:11px">☁ 天气</span>';
  let body;
  if (w.out) {
    body = '<span style="color:var(--warn)">天气表已过期（窗口 ' + Math.round(w.len * WEATHER_SLOTS.slotMs / 3600000) +
           ' 小时）· 跑 dump-weather.js 168 后重打包</span>';
  } else if (!w.key) {
    body = '当前天气：<b style="color:var(--ink)">无</b>';
  } else {
    const t = WX_DMG[w.key] || null;
    const dmg = t && t.damage ? Object.keys(t.damage).map(k => (WX_TY[k] || k) + '×' + t.damage[k]).join(' / ') : '';
    body = '当前天气：<b style="color:var(--ink)">' + (WX_ZH[w.key] || w.key) + '</b>' + (dmg ? '（' + dmg + '）' : '');
  }
  const warn = (!w.out && w.remainDays < 2) ? ' <span style="color:var(--warn)">表剩 ' + w.remainDays.toFixed(1) + ' 天</span>' : '';
  return '<span style="margin-left:10px;font-size:11px;color:var(--muted)">' + body + warn +
    ' <a href="#" data-wx="hide" title="隐藏（记住选择）" style="color:var(--muted);text-decoration:none;padding:0 2px">×</a></span>';
}
document.addEventListener('click', function (e) {
  const a = e.target.closest && e.target.closest('[data-wx]');
  if (!a) return;
  e.preventDefault();
  try { localStorage.setItem('wxchip', a.getAttribute('data-wx') === 'hide' ? '0' : '1'); } catch (er) { }
  if (cur) refreshZone();
});

const ZUI = ${JSON.stringify(ZUI)};
const THEME_ZH = ${JSON.stringify(THEME_ZH)};
const FORMFULL = ${JSON.stringify(FORMFULL)};
const GUIDE = ${JSON.stringify(GUIDE)};
const MATCH = ${JSON.stringify(MALL)};
const BIAS = ${JSON.stringify(BIAS)};
const TYPE_ZH = { normal:'一般', fire:'火', water:'水', grass:'草', electric:'电', ice:'冰',
  fighting:'格斗', poison:'毒', ground:'地面', flying:'飞行', psychic:'超能力', bug:'虫',
  rock:'岩石', ghost:'幽灵', dragon:'龙', dark:'恶', steel:'钢', fairy:'妖精' };
const ROMAN = ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ'];
const LEADER_ZH = {
  'Olga':'科拿', 'Aldo':'希巴', 'Agatha':'菊子', 'Peter':'阿渡', 'Blue':'小茂',
  'Clément':'一树', 'Koga':'阿桔', 'Marion':'梨花',
  'Damien':'花月', 'Spectra':'芙蓉', 'Glacia':'波妮', 'Aragon':'源治', 'Pierre Rochard':'大吾',
  'Aaron':'阿柳', 'Terry':'菊野', 'Adrien':'大叶', 'Lucio':'悟松', 'Cynthia':'竹兰',
  'Anis':'婉龙', 'Pieris':'越橘', 'Percila':'嘉德丽雅', 'Kunz':'连武', 'Ghetis':'魁奇思',
};
const zhLeader = n => LEADER_ZH[n] || n || '?';
const FORM_ZH = { 38601:'攻击形态', 38602:'防御形态', 38603:'速度形态',
  64601:'暗黑酋雷姆', 64602:'焰白酋雷姆', 48701:'起源形态', 49201:'天空形态',
  64101:'灵兽形态', 64201:'灵兽形态', 64501:'灵兽形态',
  64901:'水流卡带', 64902:'闪电卡带', 64903:'火焰卡带', 64904:'冰冻卡带' };

const TYPE_COLOR = { normal:'#A8A77A', fire:'#EE8130', water:'#6390F0', electric:'#F7D02C', grass:'#7AC74C',
  ice:'#96D9D6', fighting:'#C22E28', poison:'#A33EA1', ground:'#E2BF65', flying:'#A98FF3',
  psychic:'#F95587', bug:'#A6B91A', rock:'#B6A136', ghost:'#735797', dragon:'#6F35FC',
  dark:'#705746', steel:'#B7B7CE', fairy:'#D685AD' };
const TYPE_LIGHT = new Set(['normal','electric','ice','ground','steel','fairy']);
const ITEM_ZH = { 'griseous-orb':'白金玉', 'burn-drive':'火焰卡带', 'douse-drive':'水流卡带',
  'shock-drive':'闪电卡带', 'chill-drive':'冰冻卡带' };
const REW_FILTERS = [['all', '奖励全部'], ['item', '专属道具'], ['gem', '宝石']];
const zhItem = k => (ZH.items && ZH.items[k]) || ITEM_ZH[k] || ZUI[k] || k;

function typeChips(types, sm) {
  return (types || []).map(t =>
    '<span class="tp' + (TYPE_LIGHT.has(t) ? ' lt' : '') + (sm ? ' sm' : '') +
    '" style="background:' + (TYPE_COLOR[t] || '#888') + '">' + zhType(t) + '</span>').join('');
}
// 精英档位奖励（bundle: ELITE.REWARDS + ELITE.ITEMS + eliteGem = 主属性 + ":3"）
function primaryType(z) {
  const d = DEX[z.id];
  return d && d.types ? d.types[0] : null;
}
function rewardInfo(z, tier) {
  if (!tier) return { kind: 'catch', label: '捕获 ' + zhMon(z.id) };
  const EL = E.C.ELITE || {};
  const items = EL.ITEMS || {};
  const hit = Object.keys(items).find(k => { const v = items[k]; return v[0] === z.id && v[1] === tier; });
  if (hit) return { kind: 'item', label: zhItem(hit) };
  const r = (EL.REWARDS || {})[tier];
  if (r === 'gem') {
    const attr = primaryType(z);
    return { kind: 'gem', attr, label: (attr ? zhType(attr) : '') + '宝石' };
  }
  if (r === 'frame') return { kind: 'frame', label: '头像框' };
  return { kind: 'other', label: r || '—' };
}
const rewardText = (z, tier) => rewardInfo(z, tier).label;

const NAME2ID = {};
for (const [id, n] of Object.entries(ZH.pokemon || {})) NAME2ID[n] = +id;
function nameToType(name) {
  let id = NAME2ID[name];
  if (!id) id = NAME2ID[(name || '').replace(/（.*?）/g, '').trim()];
  const d = DEX[id];
  return d && d.types ? d.types[0] : null;
}

const zhMon = id => {
  if (ZH.pokemon && ZH.pokemon[id]) return ZH.pokemon[id];
  if (FORMFULL[id]) return FORMFULL[id];      // 形态：构建时按 forms.json 逐只翻好
  const whole = FORM_ZH[id];
  if (whole && !/形态|卡带/.test(whole)) return whole;   // 焰白酋雷姆 / 暗黑酋雷姆：本身就是完整名字，别再套括号
  const d = DEX[id];
  if (!d) return '#' + id;
  const m = /^(.+?)\s*\((.*)\)$/.exec(d.name || '');
  if (m) {
    const baseZh = (d.baseId != null && ZH.pokemon && ZH.pokemon[d.baseId]) || ZUI[m[1]] || m[1];
    const formZh = FORM_ZH[id] || ZUI[m[2]] || m[2];
    return baseZh + '（' + formZh + '）';
  }
  return ZUI[d.name] || d.name;          // 「Kyurem Blanc」这类无括号的，直接查官方词条
};
const zhMove = k => (ZH.moves && ZH.moves[k]) || (E.MOVES[k] && E.MOVES[k].name) || k;
const zhZone = n => ZONE_ZH[n] || n || '';
const zhType = t => TYPE_ZH[t] || t;
const $ = s => document.querySelector(s);
const el = (t, c, h) => { const n = document.createElement(t); if (c) n.className = c; if (h != null) n.innerHTML = h; return n; };

// ---------- Worker（用同一份运行时 + 任务分发） ----------
const WORKER_SRC = ${JSON.stringify(`
${RUNTIME}
self.onmessage = e => {
  const { id, cmd, payload } = e.data;
  const post = (m) => self.postMessage({ id, ...m });
  try {
    if (cmd === 'eval') {
      const { save, zone, tier, form, uids, runs, atkMul, weather } = payload;
      const by = new Map(save.mons.map(m => [m.uid, m]));
      const team = uids.map(u => by.get(u)).filter(Boolean);
      const r = L.evaluate(team, zone, tier, runs, { form, atkMul, weather: weather ?? null });
      post({ type: 'done', result: { ...r, aura: L.auraOf(team) } });
    } else if (cmd === 'search') {
      const { save, zone, tier, form, maxSize, limit, atkMul, guideIds, weather } = payload;
      const z = L.zoneOf(zone);
      const size = maxSize || 6;
      const pool = S.candidates(save, z, tier, { limit: limit || 45 });
      const t0 = Date.now();
      const opt = { form, atkMul, weather: weather ?? null };   // t000038：天气由主线程按 slot 算好传进来（worker 里没有 WEATHER_SLOTS）

      // ---- 精英战：传说单独处理（照 Helper 的做法：传说与另外 5 只分开搜，最后一起评）----
      // 精英最多带 ELITE.LEGENDS 只传说，旧代码把传说塞在候选池尾部随手切 1 只，等于「有没有传说看运气」
      const capLeg = tier ? (E.C.ELITE.LEGENDS ?? 1) : Infinity;
      let finalists = [];
      const rankOf = m => S.bst(m.id) * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
      const five = () => pool.slice().sort((a, b) => rankOf(b) - rankOf(a)).slice(0, size - 1);

      // 评估预算（t000019）：30 场粗筛 → 前 12 补到 60 → 前 4 补到 120。
      // 实测 30 场时 top1 命中率只有 87~93%（零胜区 87%、混合区 93%），补场后到 99~100%，
      // 而「跑完 30 再对前 12 重跑 200」要 3.9× 花费换同样结论，这里只要 1.8~1.9×。
      // 见 tools/evalnoise.js 与 out-evalnoise-step.json。
      const STAGES = [[12, 30], [4, 60]];
      const build = (seed, label) => {
        const g0 = S.grow(pool, zone, tier, Object.assign({ runs: 30, stages: STAGES, maxSize: size, seed }, opt,
          { onStep: (k) => post({ type: 'progress', p: 0.15 + 0.5 * k / size, msg: label + '·建队 ' + k + ' 只' }) }));
        // swap 的接受门槛跟着变成 2SE(Δ)：40 场时旧门槛 +5 分等于「任何噪声都收」
        const o0 = S.swap(g0.team, pool, zone, tier, Object.assign({ runs: 40, rounds: 1, stages: STAGES }, opt));
        // 补人 + 换掉拖后腿的（Helper：upgradeTeam；队里不够 6 只时按强度补满）
        let team = o0.team.slice();
        const powOf = m => S.bst(m.id) * (m.shiny ? 1.1 : 1) * 1.15 ** (m.rank || 0) * (m.level / 100);
        if (team.length < size) {
          for (const c of pool.slice().sort((a, b) => powOf(b) - powOf(a))) {
            if (team.length >= size) break;
            if (team.some(x => x.id === c.id)) continue;
            if (!S.legal([...team, c], tier)) continue;
            team.push(c);
          }
        }
        const up = S.upgradeTeam(team, pool, zone, tier, Object.assign({ runs: 30 }, opt));
        return { team: up.team, curve: g0.curve, label, seed: seed ? seed[0].id : null };
      };

      // A) 不带传说
      post({ type: 'progress', p: 0.05, msg: '建队（不带传说）' });
      const plain = build(null, '不带传说');
      finalists.push(plain);

      // B) 带传说：先把「传说 + 5 只最强非传说」粗评一遍，取得分最高的几只，各自再补满 5 只
      if (capLeg !== Infinity && capLeg >= 1) {
        const legs = S.legendsOf(save, z, { cap: 8 });
        if (legs.length) {
          const base5 = five();
          const ranked = legs.map(mon => {
            // 「哪只传说值得试」这一步也吃噪声：20 场时胜率 SE 在 p=0.5 是 11 点，等于瞎挑。抬到 30 场。
            const r = L.evaluate([mon, ...base5.slice(0, size - 1)], zone, tier, 30, opt);
            return { mon, w: r.winRate + r.progress / 100 };
          }).sort((a, b) => b.w - a.w);
          const tops = ranked.slice(0, 2).map(x => x.mon);
          for (const [i, mon] of tops.entries()) {
            post({ type: 'progress', p: 0.6 + 0.2 * i, msg: '带 ' + (E.DEX[mon.id].name) + ' 试队' });
            finalists.push(build([mon], '带传说'));
          }
        }
      }

      // C) 攻略站 TOP-N 队也当候选（t000024）。
      //    贪心在零胜区靠 progress 逐步加人，会锁进错误的属性搭配，单槽 swap 跳不出来；
      //    实测闪电鸟 T3：搜索队 58.2%，攻略那套（6 只全拥有）100% —— 差 41.8 点，而它 5/6 只本来就在池里。
      //    这里只做「拉出来 + 参评」，判定/排序仍走同一把尺（引擎 200 场，最后 400 场复算）。
      {
        const list = guideIds || null;
        if (list && list.length) {
          post({ type: 'progress', p: 0.72, msg: '攻略队参评（' + list.length + ' 套）' });
          for (const t of list) {
            const ids = t;
            if (!ids || !ids.length) continue;
            const team = S.fromGuideIds(save, ids, tier, { minSize: 3 });
            if (!team) continue;
            finalists.push({ team, label: '攻略队 #' + (list.indexOf(t) + 1), seed: null, curve: [] });
          }
        }
      }

      // D) 决赛：每套用更多次数重跑，胜率优先、其次回合
      const scored = finalists.map(f => {
        const r = L.evaluate(f.team, zone, tier, 200, opt);
        return Object.assign({}, f, { win: r.winRate, rounds: r.avgRounds, progress: r.progress });
      }).sort((a, b) => (b.win - a.win) || (a.rounds - b.rounds));
      const best = scored[0];

      const g = { curve: best.curve };
      const o = { team: best.team };
      post({ type: 'progress', p: 0.85, msg: '敏感度' });
      const sens = S.sensitivity(o.team, zone, tier, 120, { form, atkMul });
      post({ type: 'progress', p: 0.92, msg: '队伍规模曲线' });
      const final = L.evaluate(o.team, zone, tier, 400, { form, atkMul });
      // 前缀曲线：按「单只贡献」排序后取前 k 只，直接回答「少带几只会不会更好」
      const by = new Map(o.team.map(m => [m.uid, m]));
      const order = sens.byDrop.map(x => x.mon.uid).filter(u => by.has(u));
      const prefix = [];
      for (let k = 1; k <= o.team.length; k++) {
        const t = order.slice(0, k).map(u => by.get(u)).filter(Boolean);
        if (!t.length) continue;
        const r = L.evaluate(t, zone, tier, 200, { form, atkMul });
        prefix.push({ size: k, win: r.winRate, rounds: r.avgRounds, progress: r.progress, team: t });
      }
      post({
        type: 'done',
        result: {
          team: o.team, final, aura: L.auraOf(o.team), prefix,
          curve: g.curve.map(c => ({ size: c.size, win: c.win, rounds: c.rounds, team: c.team, mon: c.mon })),
          sens: sens.byDrop.map(x => ({ id: x.mon.id, uid: x.mon.uid, drop: x.drop, win: x.win, rounds: x.rounds, solo: !!x.solo })),
          poolSize: pool.length, ms: Date.now() - t0,
          alts: scored.map(f => ({ team: f.team, label: f.label, win: f.win, rounds: f.rounds, legendId: f.seed })),
        },
      });
    }
  } catch (err) {
    post({ type: 'error', msg: String(err && err.message || err) });
  }
};
`).replace(/<\/script>/g, '<\\/script>')};
const worker = new Worker(URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' })));
let seq = 0;
const pending = new Map();
worker.onmessage = e => {
  const { id, type, p, msg, result } = e.data;
  const cb = pending.get(id);
  if (!cb) return;
  if (type === 'progress') cb.onProg(p, msg);
  else if (type === 'done') { pending.delete(id); cb.onDone(result); }
  else if (type === 'error') { pending.delete(id); cb.onErr(msg); }
};
function ask(cmd, payload, cb) {
  const id = ++seq;
  // ⚠ worker 里没有 WEATHER_SLOTS/WXNOW（那是主线程的变量），天气必须在主线程算好随消息送过去，
  //   否则 worker 里直接引用 WXNOW 会 ReferenceError（2026-12-10 实测）。
  if ((cmd === 'search' || cmd === 'eval') && payload && payload.zone != null) payload.weather = WXNOW(payload.zone);
  pending.set(id, cb); worker.postMessage({ id, cmd, payload });
}

// ---------- 状态 ----------
let save = null;
let cur = null;      // {zone, form, tier, maxSize}
// ---------- 宝可梦联盟（四天王 + 冠军） ----------
function ownGems() {
  const g = (save && save.under && save.under.gems) || {};
  const cnt = {};
  for (const [k, v] of Object.entries(g)) {
    const attr = k.split(':')[0];
    cnt[attr] = (cnt[attr] || 0) + (v || 0);
  }
  return cnt;
}
function gemDot(t, extra) {
  return '<span class="tpchip" style="cursor:default;margin:0 6px 3px 0">' +
    '<i style="background:' + (TYPE_COLOR[t] || '#888') + '"></i>' + zhType(t) + (extra || '') + '</span>';
}
function renderLeagues() {
  return;  // 联盟模拟已砍
  const box = $('#leagues'); if (!box) return;
  box.innerHTML = '';
  if (!save) return;
  box.appendChild(el('div', 'reg', '宝可梦联盟'));
  const lg = save.eliteLeague || {};
  for (const [reg, info] of Object.entries(LG.byReg)) {
    const st = lg[reg] || { t: 0, gems: {} };
    const claimed = Object.values(st.gems || {}).filter(v => v).map(v => zhType(v));
    const pending = Object.values(st.gems || {}).filter(v => v === null).length;
    const row = el('div', 'zone');
    row.innerHTML = '<div class="nm"><span>' + (REG_NAME[reg] || reg) + '</span>' +
      typeChips(info.types, true) +
      '<div class="zn">已过 T' + (st.t || 0) +
      (claimed.length ? '　已领 ' + claimed.join('/') : '') +
      (pending ? '　<span style="color:var(--warn)">待领 ' + pending + ' 档</span>' : '') +
      '</div></div><span class="lg-caret" style="color:var(--muted);font-size:10px;flex:0 0 auto">▸</span>';
    row.onclick = () => selectLeague(reg, row);
    box.appendChild(row);
  }
}
function toggleLeague(reg, row) {
  const nx = row.nextElementSibling;
  const caret = row.querySelector('.lg-caret');
  if (nx && nx.classList && nx.classList.contains('lg-detail')) {
    nx.remove(); if (caret) caret.textContent = '▸'; return;
  }
  document.querySelectorAll('.lg-detail').forEach(n => n.remove());
  const info = LG.byReg[reg] || { members: [], types: [] };
  const st = (save.eliteLeague || {})[reg] || { t: 0, gems: {} };
  const mine = ownGems();
  const d = el('div', 'lg-detail');
  d.style.cssText = 'padding:9px 14px 11px;background:var(--chip);border-bottom:1px solid var(--line);font-size:12px;line-height:1.8';
  d.innerHTML =
    info.members.map(m => '<div style="display:flex;justify-content:space-between;align-items:center">' +
      '<span>' + zhLeader(m.leader) + (m.champion ? ' <b style="color:var(--warn)">★ 冠军</b>' : '') + '</span>' +
      typeChips([m.type], true) + '</div>').join('') +
    '<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--line);color:var(--muted)">' +
    '打完一档可从下列属性里任选一颗（右边是你现有的）<br>' +
    info.types.map(t => gemDot(t, ' · ' + (mine[t] || 0))).join('') + '</div>';
  if (caret) caret.textContent = '▾';
  if (caret) caret.textContent = '▾';
  row.after(d);
}

let zoneFilter = 'all';
const atkMul = 1;        // BOSS 伤害倍率：页面不再提供滑档（t000021），恒为 1；worker 接口保留给对齐脚本
const lgSelTier = {};    // 联盟：每个地区当前查看的档位
let rewFilter = 'all';   // all | item | gem
let gemType = null;      // 宝石属性筛选（null = 不限）
let lastTeam = [];

const REG_NAME = { kanto: '关都', johto: '城都', hoenn: '丰缘', sinnoh: '神奥', unova: '合众', kalos: '卡洛斯' };

const STAT_ZH = { atk: '攻', def: '防', spa: '特攻', spd: '特防', spe: '速' };
// 口味：显示落到面板上的真实百分比（游戏里存的是 0..25 点数，套 tasteMul 换算）
function tasteText(m) {
  const t = m.taste;
  if (!t || !t.up) return '';
  const k = Object.keys(t.up).find(x => +t.up[x] > 0);
  if (!k) return '';
  const up = Math.round((E.tasteMul(t, k) - 1) * 100);
  const dn = t.h && STAT_ZH[t.h] ? Math.round((E.tasteMul(t, t.h) - 1) * 100) : 0;
  return (up > 0 ? '+' + up + '%' + (STAT_ZH[k] || k) : '') + (dn < 0 ? '/' + dn + '%' + STAT_ZH[t.h] : '');
}
// 等级只在没到满级时展示（神兽战固定 Lv100，写出来只是噪音）
function monLv(m) { return m.level && m.level < 100 ? ' <i>L' + m.level + '</i>' : ''; }
function monName(m) {
  const base = zhMon(m.id).replace(/\\s*\\(.*\\)$/, '');
  const taste = tasteText(m);
  return base + (m.shiny ? '·闪' : '') + (m.rank ? '·R' + m.rank : '') + (taste ? '·' + taste : '');
}

renderFilters();
renderRewardFilters();
renderLeagues();
renderZones();
const gg = document.getElementById('gemGap');
if (gg) gg.onclick = () => selectGem();
const ub = document.getElementById('underBtn');
if (ub) ub.onclick = selectUnder;
const gv = document.getElementById('gver');
if (gv) gv.textContent = '游戏 v' + ((E.C && E.C.VERSION) || '?');

// ---------- 本地服务：自动直读 ----------
function setConn(text, ok) {
  const n = $('#conn'); if (!n) return;
  n.textContent = text;
  n.style.color = ok ? 'var(--ok)' : 'var(--warn)';
}
function autoLoad() {
  setConn('读取中…', false);
  fetch('/save', { cache: 'no-store' })
    .then(r => r.json())
    .then(j => {
      if (j && j.mons) { watchAt = j._updatedAt || 0; parseSave(JSON.stringify(j), true); pickDefault(); }
      else { setConn(j && j.error ? j.error.slice(0, 40) : '未连接', false); }
    })
    .catch(() => setConn('未连接（拖文件或双击 启动.bat）', false));
}
const reloadBtn = document.getElementById('reload');
if (reloadBtn) reloadBtn.onclick = autoLoad;
const autoBtn = document.getElementById('auto');
if (autoBtn) autoBtn.onclick = () => {
  autoOn = !autoOn;
  autoBtn.classList.toggle('on', autoOn);
  setConn(autoOn ? '自动刷新已开（每 3 秒）' : '自动刷新已关', autoOn);
};
setInterval(() => { poll(); }, 3000);

// ---------- 存档 ----------
const drop = $('#drop'), file = $('#file');
drop.onclick = () => file.click();
file.onchange = () => file.files[0] && loadFile(file.files[0]);
['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('hot'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('hot'); }));
drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
function loadFile(f) { const r = new FileReader(); r.onload = () => parseSave(String(r.result)); r.readAsText(f); }

function parseSave(txt, quiet) {
  let s; try { s = JSON.parse(txt); } catch (e) { if (!quiet) alert('不是合法的 JSON'); return; }
  if (!s || !Array.isArray(s.mons)) { if (!quiet) alert('这不是 PokeCatch 存档（缺少 mons）'); return; }
  save = s;
  const lv100 = s.mons.filter(m => DEX[m.id] && m.level >= 100).length;
  const shiny = s.mons.filter(m => m.shiny).length;
  $('#hdrsub').textContent = (s.trainer?.name || '训练师') + ' · ' + s.mons.length + ' 只 · ' + lv100 + ' 只 Lv100 · ' + shiny + ' 只闪光';
  // 异色图鉴：加成按地区进度阶梯（每 10% → +2%，最多 +20%），不是常数 +10%
  let sdHtml = '';
  try {
    const SDK = window.__SD || (typeof SD !== 'undefined' ? SD : null);
    const t = SDK && SDK.table(s);
    if (t) {
      const NM = { kanto: '关都', johto: '城都', hoenn: '丰缘', sinnoh: '神奥', unova: '合众', kalos: '卡洛斯' };
      const parts = Object.keys(t).map(function (k) {
        return NM[k] + ' ' + t[k].shiny + '/' + t[k].all + ' ' + t[k].pct + '%→+' + Math.round(t[k].bonus * 100) + '%';
      });
      sdHtml = '<br><span style="font-size:10.5px">异色图鉴：' + parts.join('　') + '</span>';
    }
  } catch (e) { /* 表读不到就不显示 */ }
  $('#saveinfo').innerHTML = '已载入：<b>' + (s.trainer?.name || '?') + '</b>　图鉴 ' + Object.keys(s.dex || {}).length +
    '<br>钱 ' + (s.money ?? '?') + '　当前队伍 ' + (s.team || []).length + ' 只' + sdHtml +
    (s._source ? '<br><span style="font-size:10.5px;word-break:break-all">' + s._source.replace(/^.*leveldb/, '…leveldb') + '</span>' : '');
  if (s._source) setConn('直读存档', true);
  renderZones();
  if (typeof viewKind !== 'undefined' && viewKind === 'under') renderUnder();
  renderLeagues();
  if (cur) refreshZone();
}

// ---------- 区域列表 ----------
function zoneStatus(id) {
  if (!save) return null;
  const owned = !!save.dex?.[id];
  const t = save.elite?.[id]?.t || 0;
  return { owned, t };
}function hasRewardKind(z, kind) {
  for (let t = 1; t <= 5; t++) if (rewardInfo(z, t).kind === kind) return true;
  return false;
}
function passStatus(z) {
  const st = zoneStatus(z.id) || { owned: false, t: 0 };
  if (zoneFilter === 'all') return true;
  if (zoneFilter === 'todo') return !st.owned || (st.t > 0 && st.t < 5);
  if (zoneFilter === 'uncaught') return !st.owned;
  if (zoneFilter === 'elite') return st.t > 0 && st.t < 5;
  if (zoneFilter === 'done') return st.t >= 5;
  return true;
}
function passFilter(z) {
  if (!passStatus(z)) return false;
  if (rewFilter === 'item' && !hasRewardKind(z, 'item')) return false;
  if (rewFilter === 'gem') {
    if (!hasRewardKind(z, 'gem')) return false;
    if (gemType && primaryType(z) !== gemType) return false;
  }
  return true;
}
function gemTypeCounts() {
  const cnt = {};
  for (const z of L.ZONES) {
    if (!passStatus(z)) continue;
    if (!hasRewardKind(z, 'gem')) continue;
    const t = primaryType(z);
    if (t) cnt[t] = (cnt[t] || 0) + 1;
  }
  return cnt;
}
function renderRewardFilters() {
  const box = $('#rewfilters'); if (!box) return;
  box.innerHTML = '';
  for (const [k, label] of REW_FILTERS) {
    const b = el('span', 'chip' + (rewFilter === k ? ' on' : ''), label);
    b.onclick = () => {
      rewFilter = k;
      if (k !== 'gem') gemType = null;
      renderRewardFilters(); renderZones();
    };
    box.appendChild(b);
  }
  // 选「宝石」时展开属性筛选
  const gt = $('#gemtypes');
  if (!gt) return;
  if (rewFilter !== 'gem') { gt.innerHTML = ''; gt.hidden = true; return; }
  gt.hidden = false;
  gt.innerHTML = '';
  const cnt = gemTypeCounts();
  const order = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]);
  const all = el('span', 'tpchip' + (gemType == null ? ' on' : ''), '不限属性');
  all.onclick = () => { gemType = null; renderRewardFilters(); renderZones(); };
  gt.appendChild(all);
  for (const t of order) {
    const b = el('span', 'tpchip' + (gemType === t ? ' on' : ''),
      '<i style="background:' + (TYPE_COLOR[t] || '#888') + '"></i>' + zhType(t) + ' ' + cnt[t]);
    b.title = zhType(t) + '系宝石 · ' + cnt[t] + ' 个区域';
    b.onclick = () => { gemType = (gemType === t ? null : t); renderRewardFilters(); renderZones(); };
    gt.appendChild(b);
  }
}
function renderFilters() {
  const box = $('#filters'); if (!box) return;
  const defs = [['all', '全部'], ['todo', '还能打'], ['uncaught', '未捕获'], ['elite', '精英未满'], ['done', '精英已满']];
  box.innerHTML = '';
  for (const [k, label] of defs) {
    const b = el('span', 'chip' + (zoneFilter === k ? ' on' : ''), label);
    b.onclick = () => { zoneFilter = k; renderFilters(); renderZones(); };
    box.appendChild(b);
  }
}
function renderZones() {
  const box = $('#zones'); box.innerHTML = '';
  const groups = {};
  for (const z of L.ZONES) {
    if (!passFilter(z)) continue;
    (groups[z.region] = groups[z.region] || []).push(z);
  }
  if (!Object.keys(groups).length) {
    box.appendChild(el('div', 'hint', '这个筛选下没有区域'));
    return;
  }
  for (const [reg, list] of Object.entries(groups)) {
    const h = el('div', 'reg', REG_NAME[reg] || reg);
    box.appendChild(h);
    for (const z of list) {
      const st = zoneStatus(z.id);
      const row = el('div', 'zone' + (cur && cur.zone === z.id ? ' sel' : ''));
      row.dataset.zone = z.id;
      const d = DEX[z.id];
      row.innerHTML = '<div class="nm"><span>' + zhMon(z.id) + '</span>' +
        typeChips(DEX[z.id] && DEX[z.id].types, true) +
        '<div class="zn">' + zhZone(z.zone) + '</div></div>' +
        (st ? (st.owned ? '<span class="badge got">已捕获</span>' : '<span class="badge">未捕获</span>') : '') +
        (st && st.t ? '<span class="badge el">T' + st.t + '</span>' : '');
      row.onclick = () => selectZone(z.id);
      box.appendChild(row);
    }
  }
}

// ---------- 选中区域 ----------
function markSel(row) {
  document.querySelectorAll('.zone.sel').forEach(n => n.classList.remove('sel'));
  if (row) row.classList.add('sel');
}

// ---------- 宝可梦联盟面板 ----------
function selectLeague(reg, row) {
  if (!save) return alert('先载入存档');
  markSel(row);
  showPane('league');
  const info = LG.byReg[reg] || { members: [], types: [] };
  const st = (save.eliteLeague || {})[reg] || { t: 0, gems: {} };
  const claimed = Object.values(st.gems || {}).filter(v => v).map(v => zhType(v));
  const pending = Object.values(st.gems || {}).filter(v => v === null).length;

  const box = $('#altpane');
  box.innerHTML = '';
  box.appendChild(el('h2', '', (REG_NAME[reg] || reg) + ' · 宝可梦联盟'));
  box.appendChild(el('div', 'meta',
    '已过 T' + (st.t || 0) + ' / 5' +
    (claimed.length ? '　已领 ' + claimed.join(' / ') : '') +
    (pending ? '　<span style="color:var(--warn)">待领 ' + pending + ' 档</span>' : '') +
    '　·　五场连续，<b>每关之前自动全队回满</b>（游戏在每个四天王前插了一个 Pokécenter 节点）'));

  // 档位：与神兽精英同一套 Ⅰ–Ⅴ
  const lvRow = el('label', 'lbl', '档位（选一档查看/模拟）');
  box.appendChild(lvRow);
  const lvBtns = el('div', 'row');
  lvBtns.style.cssText = 'margin-bottom:8px;align-items:center';
  const FRAMES = ((E.C.ELITE && E.C.ELITE.LEAGUE && E.C.ELITE.LEAGUE.FRAMES) || [3, 5]);
  if (lgSelTier[reg] == null) lgSelTier[reg] = Math.min(5, (st.t || 0) + 1);
  for (let t = 1; t <= 5; t++) {
    const passed = (st.t || 0) >= t;
    const b2 = el('span', 'chip' + (lgSelTier[reg] === t ? ' on' : ''), '精英 ' + ROMAN[t]);
    b2.style.opacity = passed ? '.75' : '1';
    b2.title = '奖励：自选一颗宝石' + (FRAMES.includes(t) ? ' + 头像框' : '') + (passed ? '（已通过）' : '');
    b2.onclick = () => { lgSelTier[reg] = t; selectLeague(reg, row); };
    lvBtns.appendChild(b2);
  }
  box.appendChild(lvBtns);
  const picked = lgSelTier[reg];
  box.appendChild(el('div', 'hint',
    '当前查看：<b>精英 ' + ROMAN[picked] + '</b>　奖励：自选一颗宝石' + (FRAMES.includes(picked) ? ' + 头像框' : '') +
    (picked <= (st.t || 0) ? '（已通过）' : '') +
    '<br>⚠ 联盟的档位<b>会改难度</b>：对手等级恒为满级，且<b>全属性 ×1.15^档位</b>' +
    '（游戏里是 qa.rank = qa.elite = 档位）。Ⅰ–Ⅴ 是同一套四天王 + 冠军，但 Ⅴ 的对手比 Ⅰ 强 1.15⁴ ≈ 1.75 倍。' +
    '下面只算当前档位。'));

  const p1 = el('div', 'panel');
  p1.appendChild(el('label', 'lbl', '对手（按出场顺序）'));
  const tb = el('table');
  tb.innerHTML = '<thead><tr><th>训练师</th><th>属性</th><th class="num">队伍</th><th class="num">等级</th><th class="num">强度</th></tr></thead>';
  const tbody = el('tbody');
  for (const m of info.members) {
    const lv = String((E.C.MAX_LEVEL ?? 100));   // 联盟对手一律满级（bundle: team:[id, s.MAX_LEVEL]）
    const tr = el('tr');
    tr.innerHTML = '<td>' + zhLeader(m.leader) + (m.champion ? ' <b style="color:var(--warn)">★冠军</b>' : '') +
      '</td><td>' + typeChips([m.type], true) + '</td><td class="num">' + m.team.length +
      '</td><td class="num">' + lv + '</td><td class="num">×' + (m.power ?? 1).toFixed(2) + '</td>';
    tbody.appendChild(tr);
  }
  tb.appendChild(tbody);
  p1.appendChild(tb);
  p1.appendChild(el('div', 'hint', '强度 = 敌方伤害 × ' + ((E.C.GYM_DAMAGE ?? 1.3)) + ' × 系数；血量同理（另乘队伍规模修正）'));
  box.appendChild(p1);

  const p2 = el('div', 'panel');
  const bar = el('div', 'row');
  const btn = el('button', '', '模拟当前队伍');
  btn.onclick = () => runLeague(reg, btn);
  const sb = el('button', 'ghost', '搜最优队');
  sb.onclick = () => runLeagueSearch(reg, sb, btn);
  bar.appendChild(btn);
  bar.appendChild(sb);
  p2.appendChild(bar);
  const out = el('div');
  out.id = 'lgOut';
  out.style.marginTop = '12px';
  p2.appendChild(out);
  box.appendChild(p2);
}

function leagueCardData(x) {
  const finish = (win, rounds, alive, color) =>
    '<div class="stat" style="margin:6px 0 8px">' +
    '<div><div class="k">通关率</div><div style="font-size:22px;font-weight:700;color:' + color + '">' + win + '%</div></div>' +
    '<div><div class="k">总回合</div><div style="font-size:18px;font-weight:600">' + rounds + '</div></div>' +
    '<div><div class="k">通关时存活</div><div style="font-size:18px;font-weight:600">' + alive + '</div></div>' +
    '<div><div class="k">候选池</div><div style="font-size:18px;font-weight:600">' + x.poolSize + '</div></div>' +
    '</div>';
  return finish(x.final.winRate, x.final.avgRounds, x.final.avgAlive,
    x.final.winRate >= 90 ? 'var(--ok)' : x.final.winRate >= 50 ? 'var(--warn)' : 'var(--bad)');
}

function runLeagueSearch(reg, sb, btn) {
  if (!save) return;
  sb.disabled = true; btn.disabled = true;
  const out = $('#lgOut');
  out.innerHTML = '<div class="hint">搜索中…</div>';
  const bar = $('#bar'), fill = bar.querySelector('i');
  bar.hidden = false;
  ask('searchLeague', { save, reg, tier: lgSelTier[reg] || 1 }, {
    onProg: (p, m) => { fill.style.width = (p * 100).toFixed(0) + '%'; out.innerHTML = '<div class="hint">' + (m || '搜索中…') + '</div>'; },
    onDone: r => {
      bar.hidden = true; sb.disabled = false; btn.disabled = false;
      out.innerHTML = '';
      const mk = (title, sub, x) => {
        const card = el('div');
        card.style.cssText = 'border:1px solid var(--line);border-radius:10px;padding:12px;margin-bottom:12px';
        card.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:baseline">' +
          '<b style="font-size:14px">' + title + '</b><span class="hint" style="margin:0">' + sub + '</span></div>' +
          leagueCardData(x);
        const box = el('div');
        box.innerHTML = x.team.map(m => '<span class="mon">' + monName(m) +
          monLv(m) + typeChips((DEX[m.id] || {}).types, true) + '</span>').join('');
        card.appendChild(box);
        const tb = el('table');
        tb.innerHTML = '<thead><tr><th>只带</th><th class="num">通关率</th><th class="num">回合</th><th>阵容</th></tr></thead>';
        const tb2 = el('tbody');
        for (const c of x.curve) {
          const tr = el('tr');
          tr.innerHTML = '<td>' + c.size + ' 只</td><td class="num">' + c.win + '%</td><td class="num">' + c.rounds + '</td><td></td>';
          tr.lastChild.innerHTML = c.team.map(m => monName(m)).join(' · ');
          tb2.appendChild(tr);
        }
        tb.appendChild(tb2);
        const lb = el('label', 'lbl', '上场只数曲线');
        lb.style.marginTop = '8px';
        card.appendChild(lb);
        card.appendChild(tb);
        return card;
      };
      out.appendChild(mk('稳定队', '最强组合 · 容错优先', r.strong));
      out.appendChild(mk('低配队', '只用最弱的一批（按理论强度升序），能过就行', r.weak));
    },
    onErr: m => { bar.hidden = true; sb.disabled = false; btn.disabled = false; out.innerHTML = '<div class="hint" style="color:var(--bad)">出错：' + m + '</div>'; },
  });
}

function runLeague(reg, btn) {
  const team = teamFromSave(6);
  if (!team.length) return alert('存档里没有编队');
  btn.disabled = true;
  const out = $('#lgOut');
  out.innerHTML = '<div class="hint">模拟中…</div>';
  ask('league', { save, reg, tier: lgSelTier[reg] || 1, uids: team.map(m => m.uid), runs: 200 }, {
    onProg: () => {},
    onDone: r => {
      btn.disabled = false;
      const fail = Object.entries(r.stageFail || {}).sort((a, b) => b[1] - a[1])[0];
      out.innerHTML =
        '<div class="stat">' +
        '<div><div class="k">通关率</div><div class="big" style="color:' +
        (r.winRate >= 90 ? 'var(--ok)' : r.winRate >= 50 ? 'var(--warn)' : 'var(--bad)') + '">' + r.winRate + '%</div></div>' +
        '<div><div class="k">总回合</div><div style="font-size:20px;font-weight:600">' + r.avgRounds + '</div></div>' +
        '<div><div class="k">通关时存活</div><div style="font-size:20px;font-weight:600">' + r.avgAlive + '</div></div>' +
        '<div><div class="k">样本</div><div style="font-size:20px;font-weight:600">' + r.runs + '</div></div>' +
        '</div>' +
        (fail ? '<div class="hint" style="color:var(--warn)">最常卡在：' + fail[0] + '（' + fail[1] + '/' + r.runs + ' 次）</div>' : '');
      const t2 = el('table');
      t2.innerHTML = '<thead><tr><th>#</th><th>训练师</th><th class="num">回合</th><th class="num">剩余</th><th class="num">结果</th></tr></thead>';
      const b2 = el('tbody');
      r.stages.forEach((sg, i) => {
        const tr = el('tr');
        tr.innerHTML = '<td>' + (i + 1) + '</td><td>' + zhLeader(sg.leader) + (sg.champion ? ' ★' : '') +
          '</td><td class="num">' + sg.rounds + '</td><td class="num">' + sg.aliveAfter + ' 只' +
          '</td><td class="num" style="color:' + (sg.win ? 'var(--ok)' : 'var(--bad)') + '">' +
          (sg.win ? '通过' : (sg.timeout ? '超时' : '失败')) + '</td>';
        b2.appendChild(tr);
      });
      t2.appendChild(b2);
      const cap = el('div');
      cap.innerHTML = '<label class="lbl" style="margin-top:12px">最近一次的五场明细</label>';
      out.appendChild(cap);
      out.appendChild(t2);
    },
    onErr: m => { btn.disabled = false; out.innerHTML = '<div class="hint" style="color:var(--bad)">出错：' + m + '</div>'; },
  });
}

// ---------- 宝石缺口 ----------
function selectGem() {
  if (!save) return alert('先载入存档');
  markSel(null);
  showPane('gem');
  const mine = ownGems();
  const rows = Object.keys(TYPE_ZH).map(t => {
    const zs = L.ZONES.filter(z => primaryType(z) === t && hasRewardKind(z, 'gem'));
    return {
      t,
      mine: mine[t] || 0,
      zones: zs.length,
      zoneNames: zs.map(z => zhMon(z.id)),
      regions: Object.entries(LG.byReg).filter(([, v]) => v.types.includes(t)).map(([k]) => REG_NAME[k] || k),
    };
  }).filter(r => r.zones || r.regions.length);
  rows.sort((a, b) => (a.mine - b.mine) || (b.zones - a.zones));

  const box = $('#altpane');
  box.innerHTML = '';
  box.appendChild(el('h2', '', '宝石缺口'));
  box.appendChild(el('div', 'meta', '按属性列出：你现有的 / 神兽精英能刷的 / 联盟能选的（升序，缺的在前）'));
  const p = el('div', 'panel');
  const tb = el('table');
  tb.innerHTML = '<thead><tr><th>属性</th><th class="num">现有</th><th class="num">神兽区域</th><th>联盟可给</th></tr></thead>';
  const body = el('tbody');
  for (const r of rows) {
    const tr = el('tr');
    const lack = r.mine === 0;
    tr.innerHTML = '<td>' + typeChips([r.t]) + '</td>' +
      '<td class="num" style="color:' + (lack ? 'var(--bad)' : 'var(--ink)') + '">' + r.mine + '</td>' +
      '<td class="num">' + (r.zones ? '<a href="#" style="color:var(--accent)" title="' +
        r.zoneNames.join('、').replace(/"/g, '') + '">' + r.zones + '</a>' : '—') + '</td>' +
      '<td>' + (r.regions.length ? r.regions.join(' / ') : '—') + '</td>';
    const a = tr.querySelector('a');
    if (a) a.onclick = e => {
      e.preventDefault();
      showPane('zone');
      rewFilter = 'gem'; gemType = r.t; zoneFilter = 'all';
      renderRewardFilters(); renderZones();
      const first = document.querySelector('#zones .zone');
      if (first) selectZone(+first.dataset.zone);
    };
    body.appendChild(tr);
  }
  tb.appendChild(body);
  p.appendChild(tb);
  p.appendChild(el('div', 'hint',
    '宝石属性 = 该区域宝可梦的<strong>主属性</strong>（游戏里 eliteGem = DEX[id].types[0] + ":3"）。' +
    '<br>注意：盖诺赛克特本体（P2 实验室）的精英 T1–T4 给的是<b>四种卡带</b>、T5 给头像框，' +
    '不给宝石；<b>虫宝石来自它四个模块形态区域</b>（需先打出对应卡带解锁），或者打神奥联盟自选。'));
  box.appendChild(p);
}

function selectZone(id) {
  const z = L.zoneOf(id);
  if (!z) return;
  showPane('zone');                       // 关键：把联盟/缺口面板收起来，否则会与区域面板叠在一起
  cur = { zone: id, form: null, tier: 0, maxSize: 6 };
  $('#empty').hidden = true;
  $('#resPanel').hidden = true;
  $('#zname').textContent = zhMon(id);
  const st = zoneStatus(id) || { owned: false, t: 0 };
  $('#zmeta').innerHTML = zoneMetaHtml(z, st) + wxChipHtml(z.id);

  const bw = $('#biasWarn');
  if (bw) {
    if (BIAS[id] != null) {
      bw.hidden = false;
      const bv = BIAS[id];
      bw.innerHTML = '⚠ <b>本工具在这只 BOSS 上' + (bv > 0 ? '偏高' : '偏低') + '约 ' + Math.abs(bv) + ' 个百分点</b>（对比攻略站全部 top10 阵容）。' +
        (bv > 0 ? '它可能还有没建模的干扰机制' : '它的天气/机制可能让我方吃亏得更少') + ' —— 请以攻略站原文和实测为准。';
    } else { bw.hidden = true; bw.innerHTML = ''; }
  }
  renderGuide(id);

  // 形态
  const fw = $('#formwrap'), fb = $('#forms'); fb.innerHTML = '';
  const fs2 = (z.forms || []).filter(f => DEX[f]);
  if (fs2.length) {
    fw.hidden = false;
    for (const f of fs2) {
      const b = el('div', 'chip' + (f === (cur.form ?? id) ? ' on' : ''), FORM_ZH[f] || zhMon(f).split('(')[0].trim());
      b.onclick = () => { cur.form = f === id ? null : f; [...fb.children].forEach(c => c.classList.remove('on')); b.classList.add('on'); renderGuide(id); };
      fb.appendChild(b);
    }
  } else fw.hidden = true;

  // 档位：默认落在「下一档该打的」（存档已通过 T 就预选 T+1）
  const nextTier = st.t >= 5 ? 5 : Math.min(5, (st.t || 0) + 1);
  cur.tier = nextTier;
  const tb = $('#tiers'); tb.innerHTML = '';
  for (let t = 0; t <= 5; t++) {
    const b = el('div', 'chip' + (t === nextTier ? ' on' : ''), t ? ('精英 ' + ROMAN[t]) : '普通');
    b.onclick = () => { cur.tier = t; [...tb.children].forEach(c => c.classList.remove('on')); b.classList.add('on'); renderGuide(id); };
    tb.appendChild(b);
  }
  if (!save) { /* 无存档也能选，只是不能跑 */ }

  // BOSS 伤害倍率滑档已删（t000021）：它会让人以为「调一下就能赢」，而引擎本来就按游戏口径算。

  $('#status').textContent = save ? '' : '先载入存档';
  $('#cost').textContent = '';
}

// 自动选中「最该打」的区域：精英有进度且未满 T5 的优先，其次第一个未捕获
function pickDefault() {
  if (!save) return;
  const t = z => save.elite?.[z.id]?.t || 0;
  let cand = L.ZONES.filter(z => t(z) > 0 && t(z) < 5).sort((a, b) => t(b) - t(a))[0];
  if (!cand) cand = L.ZONES.find(z => !save.dex?.[z.id]);
  if (!cand) cand = L.ZONES[0];
  if (cand) selectZone(cand.id);
}

// ---------- 视图切换 ----------
let viewKind = 'zone';

// ---------- 地下通道面板（t000033）----------
const UG_ZH = THEME_ZH;   // 官方简中：水淹/火山/水晶/幽暗/远古/坑道
function ugState() {
  const ug = (E.C.UNDERGROUND || {});
  const st = (save && save.under) || {};
  const PB = ug.PER_BOUGHT || [], SB = ug.SLOT_BUY || [];
  const se = Math.min(st.extra || 0, SB.length || 3);
  const cap = (ug.PER_DAY || 8) + PB.slice(0, se).reduce(function (a, b) { return a + b; }, 0);
  const byUid = new Map((save && save.mons || []).map(function (m) { return [m.uid, m]; }));
  const usedUid = new Set(Object.keys(st.used || {}));
  const usedIds = new Set([...usedUid].map(function (u) { return (byUid.get(u) || {}).id; }).filter(function (x) { return x != null; }));
  return { ug: ug, st: st, cap: cap, sent: st.sent || 0, usedUid: usedUid, usedIds: usedIds, slotMax: (ug.SLOTS || 1) + SB.length };
}
function fmtAt(v) {
  if (v == null || v === '') return '?';
  if (typeof v === 'number' || /^[0-9]{10,}$/.test(String(v))) {
    const d = new Date(+v);
    if (!isNaN(d.getTime())) return d.toLocaleString('zh-CN', { hour12: false });
  }
  return String(v);
}
function monChip(m, st) {
  const used = (m.uid != null) ? st.usedUid.has(m.uid) : (m.id != null && st.usedIds.has(m.id));
  const tg = (m.shiny ? '闪' : '') + (m.rank ? 'R' + m.rank : '');
  return '<span class="mon' + (used ? ' done' : '') + '">' + zhMon(m.id) + (tg ? ' <i>' + tg + '</i>' : '') + '</span>';
}
function teamChips(team, st) {
  return (team || []).map(function (m) { return monChip(m, st); }).join('');
}
function teamUsable(team, st) {
  return (team || []).every(function (m) {
    return (m.uid != null) ? !st.usedUid.has(m.uid) : !(m.id != null && st.usedIds.has(m.id));
  });
}
function renderUnder() {
  const box = $('#altpane'); box.innerHTML = '';
  const st = ugState();
  box.appendChild(el('h2', '', '地下通道 · 当日派队表'));
  box.appendChild(el('div', 'meta',
    '今天已派 <b>' + st.sent + ' / ' + st.cap + '</b> 场（买 ' + (st.st.extra || 0) + ' 档额外次数）' +
    '　·　还剩 <b>' + Math.max(0, st.cap - st.sent) + '</b> 场' +
    '　·　最高纪录 ' + (st.st.best || '—') + ' 层' +
    '　·　槽位 ' + st.slotMax + '　·　层数上限 ' + (st.ug.FLOORS || '?') +
    '　·　本日已用 <b>' + st.usedUid.size + '</b> 只' +
    (DAILY.saveMeta ? '<br><span class="k" style="font-size:11px;color:var(--muted)">计划基于存档 ' +
      fmtAt(DAILY.saveMeta.updatedAt) + '（' + DAILY.saveMeta.mons + ' 只）—— 若今天又打了，以本页划掉的状态为准</span>' : '')));

  if (!DAILY || !DAILY.plan || !DAILY.plan.length) {
    box.appendChild(el('div', 'warnbox', '还没有当日派队表：先跑 <b>node tools/daily-plan.js</b>，再执行 <b>node build-site.js</b> 重打包。'));
    return;
  }

  // 下一场主题（游戏已经抽好的）
  const nx = st.st.next || {};
  const bays = Object.keys(nx).sort();
  if (bays.length) {
    const row = el('div', 'row'); row.style.cssText = 'gap:6px;align-items:center;margin:2px 0 10px';
    row.appendChild(el('span', 'lbl', '下一场主题'));
    for (const b of bays) row.appendChild(el('span', 'chip', '槽 ' + (+b + 1) + ' · ' + (UG_ZH[nx[b]] || nx[b])));
    box.appendChild(row);
  }

  // 剩余场次一旦为 0，就别装了
  if (st.sent >= st.cap) {
    box.appendChild(el('div', 'warnbox', '今天的 ' + st.cap + ' 场已经打完了（每只怪每天只能出发一次）。等明天 —— 或者重跑上面那条命令出明天的表。'));
  }

  // 每主题派队链
  const lb1 = el('div', 'lbl'); lb1.style.textTransform = 'none'; lb1.style.letterSpacing = '0';
  lb1.innerHTML = '<b>每主题派队链</b> —— 该主题第 n 次出现就用第 n 支（个体已被用掉的会划掉）';
  box.appendChild(lb1);
  const byTheme = {};
  for (const p of DAILY.plan) (byTheme[p.themeKey] = byTheme[p.themeKey] || []).push(p);
  for (const k of Object.keys(byTheme)) byTheme[k].sort(function (a, b) { return b.stats.over150 - a.stats.over150 || b.stats.median - a.stats.median; });

  const t = el('table', 'undtable');
  const head = '<tr><th style="width:110px">主题</th><th>第 1 次</th><th>第 2 次</th><th>第 3 次</th></tr>';
  t.innerHTML = head;
  const order = (DAILY.config && DAILY.config.PER_DAY ? Object.keys(byTheme) : Object.keys(byTheme));
  for (const tk of order) {
    const arr = byTheme[tk];
    const tr = el('tr');
    tr.innerHTML = '<td><b>' + (UG_ZH[tk] || tk) + '</b></td>';
    for (let i = 0; i < 3; i++) {
      const c = arr[i];
      const td = el('td');
      if (!c) { td.innerHTML = '<span class="hint">用通用队</span>'; }
      else {
        const ok = teamUsable(c.team, st);
        td.innerHTML = teamChips(c.team, st) +
          '<div class="k" style="margin-top:3px">' + c.stats.median + ' 层 · &gt;150 ' + c.stats.over150 +
          (ok ? '　<span style="color:var(--ok)">可派</span>' : '　<span style="color:var(--bad)">已用</span>') + '</div>';
      }
      tr.appendChild(td);
    }
    t.appendChild(tr);
  }
  box.appendChild(t);

  // 通用兜底队
  const g = DAILY.general;
  const lb2 = el('div', 'lbl'); lb2.style.textTransform = 'none'; lb2.style.letterSpacing = '0';
  lb2.innerHTML = '<b>通用兜底队</b> —— 缺口时上，3 只一天只能用一次';
  box.appendChild(lb2);
  if (g && g.team) {
    const gok = teamUsable(g.team, st);
    const p2 = el('div', 'panel');
    p2.innerHTML = teamChips(g.team, st) +
      '<div class="meta">最差主题 ' + g.worstMedian + ' 层 · 平均 ' + g.avgMedian + ' 层 · ' +
      (gok ? '<span style="color:var(--ok)">今天还没用过</span>' : '<span style="color:var(--bad)">今天已经用过</span>') + '</div>' +
      '<div class="meta">' + Object.keys(g.byTheme || {}).map(function (k) { return (UG_ZH[k] || k) + ' ' + g.byTheme[k]; }).join('　') + '</div>';
    box.appendChild(p2);
  } else {
    box.appendChild(el('div', 'hint', '还没有通用队：跑 node tools/underplan-general.js 后重打包。'));
  }

  // 三步规则
  const lb3 = el('div', 'lbl'); lb3.style.textTransform = 'none'; lb3.style.letterSpacing = '0';
  lb3.innerHTML = '<b>开局三步</b>';
  box.appendChild(lb3);
  const rules = el('div', 'panel');
  rules.innerHTML =
    '<div>1. 看主题，数这是今天第几次出现（k）；</div>' +
    '<div>2. 取上面表里该主题第 k 列那支 —— 划掉的个体不能再用，顺延下一支；</div>' +
    '<div>3. 超出表就用通用队（只能顶 1 格）；再往后没有合格队了，只能拿剩下的满级个体凑。</div>';
  box.appendChild(rules);

  box.appendChild(el('div', 'hint',
    '计划生成于 ' + (DAILY.at || '?') + '　∑over150 = ' + DAILY.totalOver150 + '　·　主题完成即重抽，表里「第 k 次」比「槽 1..N」可靠'));
}
function selectUnder() {
  if (!save) return alert('先载入存档');
  markSel(null);
  showPane('under');
  renderUnder();
}

function showPane(kind) {
  viewKind = kind;
  const zonePane = $('#pane'), alt = $('#altpane');
  zonePane.hidden = kind !== 'zone';
  alt.hidden = kind === 'zone';
  if (kind === 'zone') alt.innerHTML = '';
}
function teamFromSave(n) {
  if (!save) return [];
  const by = new Map(save.mons.map(m => [m.uid, m]));
  return (save.team || []).map(u => by.get(u)).filter(Boolean).slice(0, n || 6);
}

// ---------- 攻略站：只给对应页面链接，不搬运阵容（2026-12-10 拍板） ----------
// 攻略数据的 key 是 foeId（形态 boss 有自己的编号）
function guideEntry(id) {
  if (!MATCH || !MATCH.byFoe) return null;
  const k = (cur && cur.form && MATCH.byFoe[cur.form]) ? cur.form : id;
  return MATCH.byFoe[k] || MATCH.byFoe[id] || null;
}
const tierName = t => t ? ('精英 ' + ROMAN[t]) : '普通';
// 站点深链：/guide/legendary-challenges?boss=<foeId>&diff=<tier>（query 形式，不随资源哈希变）
const GUIDE_BASE = 'https://eeeeeeeedison.github.io/pokecatch-online-guide';
function guideUrl(id, tier) {
  const e = guideEntry(id);
  const foe = (e && e.foeId) || id;
  return GUIDE_BASE + '/guide/legendary-challenges?boss=' + foe + (tier ? '&diff=' + tier : '');
}

function renderGuide(id) {
  const box = $('#guidePanel'); if (!box) return;
  const tier = (cur && cur.tier) || 0;
  // 攻略站没收录也照样给链接（链接用 id 兜底）；只有连 id 都拿不到才隐藏
  if (id == null) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">' +
    '<label class="lbl" style="margin:0">攻略站 · ' + tierName(tier) + '</label>' +
    '<a class="btn small ghost" style="text-decoration:none" target="_blank" rel="noopener" href="' + guideUrl(id, tier) + '">打开攻略站对应页 ↗</a>' +
    '</div><div class="hint" style="margin-top:6px">阵容与胜率只看攻略站原文，本页不复制数据（攻略数据快照停在 2026-12-06，仅用于搜索种子与尺子）。</div>';
}

// ---------- 区域信息（可重复调用，不重置档位） ----------
function zoneMetaHtml(z, st) {
  const d = DEX[z.id];
  return zhZone(z.zone) + '　·　血量 ×' + (z.hp ?? E.C.LEGEND_ZONE.HP) +
    '　·　攻击 ×' + (z.power ?? E.C.LEGEND_ZONE.POWER) +
    (z.burst ? '　·　爆发招 ' + zhMove(z.burst) : '') +
    (d && d.types ? '　' + typeChips(d.types) : '') +
    (st.owned ? '　<span class="badge got">已捕获</span>' : '') +
    (st.t ? '　<span class="badge el">精英已过 T' + st.t + '</span>' : '') +
    (st.t && st.t < 5 ? '<span class="hint" style="margin-left:8px">下一档 T' + (st.t + 1) + ' 已预选</span>' : '') +
    '<div class="hint" style="margin-top:5px">当前档位奖励：<b style="color:var(--ink)">' + rewardText(z, cur ? cur.tier : 0) + '</b>' +
    '<span style="margin-left:14px">精英 Ⅰ–Ⅴ 奖励：' + [1,2,3,4,5].map(t => 'T' + t + ' ' + rewardText(z, t)).join('　') + '</span></div>';
}

function refreshZone() {
  if (!cur || !save) return;
  const z = L.zoneOf(cur.zone); if (!z) return;
  const st = zoneStatus(cur.zone) || { owned: false, t: 0 };
  $('#zname').textContent = zhMon(cur.zone);
  $('#zmeta').innerHTML = zoneMetaHtml(z, st) + wxChipHtml(z.id);
  const aside = document.querySelector('aside');
  const keep = aside ? aside.scrollTop : 0;   // 重绘列表时别把滚动位置弹回顶部
  renderZones();
  if (aside) aside.scrollTop = keep;
}

// ---------- 自动跟随存档 ----------
let autoOn = true, watchAt = 0, busy = false, lastMode = null;

function markStale() {
  const p = $('#resPanel'); if (p.hidden) return;
  let n = document.getElementById('stale');
  if (!n) {
    n = el('div', 'hint', '');
    n.id = 'stale';
    n.style.cssText = 'color:var(--warn);margin:0 0 8px';
    p.insertBefore(n, p.firstChild);
  }
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  n.innerHTML = '存档已更新（' + t + '），下面是旧档的结果 · <a href="#" id="staleReload" style="color:var(--accent)">按新档重搜</a>';
  const a = document.getElementById('staleReload');
  if (a) a.onclick = e => { e.preventDefault(); n.remove(); $('#runSearch').click(); };
}

async function onSaveChanged() {
  setConn('存档已更新 · 同步中…', false);
  let j;
  try { j = await (await fetch('/save', { cache: 'no-store' })).json(); } catch (e) { return; }
  if (!j || !j.mons) return;
  parseSave(JSON.stringify(j), true);
  refreshZone();
  setConn('已同步 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }), true);
  if (lastMode === 'team') runTeam(true);
  else if (lastMode === 'search') markStale();
}

async function poll() {
  if (!autoOn || busy) return;
  let j;
  try { j = await (await fetch('/stamp', { cache: 'no-store' })).json(); } catch (e) { return; }
  if (!j || j.error || !j.at) return;
  if (!watchAt) { watchAt = j.at; return; }
  if (j.at === watchAt) return;
  watchAt = j.at;
  onSaveChanged();
}

// ---------- 跑 ----------
const bar = $('#bar'), fill = bar.querySelector('i');
function setBar(v) { bar.hidden = v == null; if (v != null) fill.style.width = (v * 100).toFixed(0) + '%'; }

function currentTeam() {
  const by = new Map(save.mons.map(m => [m.uid, m]));
  return (save.team || []).map(u => by.get(u)).filter(Boolean).slice(0, cur.maxSize);
}

function runTeam(quiet) {
  if (!save) return;
  const team = currentTeam();
  if (!team.length) return alert('存档里没有编队');
  busy = true; lastMode = 'team';
  if (!quiet) { $('#status').textContent = '模拟中…'; $('#runNow').disabled = true; }
  ask('eval', { save, zone: cur.zone, tier: cur.tier, form: cur.form, uids: team.map(m => m.uid), runs: 400, atkMul }, {
    onProg: () => {},
    onDone: r => {
      busy = false; $('#runNow').disabled = false;
      if (!quiet) $('#status').textContent = '';
      showResult(r, team, null);
    },
    onErr: m => { busy = false; $('#runNow').disabled = false; $('#status').textContent = '出错：' + m; },
  });
}
$('#runNow').onclick = () => { if (!save) return alert('先载入存档'); runTeam(false); };

$('#runSearch').onclick = () => {
  if (!save) return alert('先载入存档');
  const st0 = document.getElementById('stale'); if (st0) st0.remove();
  busy = true; lastMode = 'search';
  $('#status').textContent = '搜索中…';
  $('#runSearch').disabled = true; $('#runNow').disabled = true;
  const gEnt = guideEntry(cur.form || cur.zone);
  const gList = gEnt ? (cur.tier ? (gEnt.e || {})[cur.tier] : gEnt.n) : null;
  const guideIds = (gList || []).map(x => x && x[3]).filter(x => x && x.length);
  ask('search', { save, zone: cur.zone, tier: cur.tier, form: cur.form, maxSize: cur.maxSize, atkMul, guideIds }, {
    onProg: (p, m) => { setBar(p); $('#status').textContent = m; },
    onDone: r => {
      busy = false; setBar(null); $('#runSearch').disabled = false; $('#runNow').disabled = false;
      $('#status').textContent = '池 ' + r.poolSize + ' 只 · 组法 ' + (r.alts ? r.alts.length : 0) + ' · 用时 ' + (r.ms / 1000).toFixed(1) + 's';
      lastTeam = r.team;
      showResult({ ...r.final, aura: r.aura }, r.team, r);
    },
    onErr: m => { busy = false; setBar(null); $('#runSearch').disabled = false; $('#runNow').disabled = false; $('#status').textContent = '出错：' + m; },
  });
};

// ---------- 结果渲染 ----------
// 默认路径：出队即送游戏本体真打（本引擎只当快速预筛）。
// 面板主数字先占位「…」，实测回来后换成游戏口径；离线/服务没开时回退引擎估算并说明。
let judgeSeq = 0;
async function judgeReal(zone, tier, team) {
  const box = $('#rJudge'), lab = $('#rWinLab'), win = $('#rWin'), rnd = $('#rRounds'), runs = $('#rRuns');
  if (!box || !win) return;
  const mySeq = ++judgeSeq;
  const engWin = win.textContent, engRnd = rnd ? rnd.textContent : '', engRuns = runs ? runs.textContent : '';
  const uids = (team || []).map(m => m && m.uid).filter(Boolean);
  if (!zone || uids.length !== 6) { box.textContent = ''; return; }

  lab.textContent = '胜率（游戏本体实测）';
  win.style.opacity = '1';
  win.textContent = '…';
  box.style.cssText = 'margin:6px 0 2px;font-size:13px;opacity:.75';
  box.textContent = '游戏本体裁判计算中…（首场要起浏览器，约 10 秒；之后约 0.4 秒）';
  try {
    const j = await (await fetch('/judge?zone=' + zone + '&tier=' + (tier || 0) + '&runs=30&uids=' + uids.join(','))).json();
    if (mySeq !== judgeSeq) return;                    // 已经被下一次出队顶掉
    if (j.error) throw new Error(j.error);
    win.textContent = j.winRate + '%';
    win.style.color = j.winRate >= 90 ? 'var(--ok)' : j.winRate >= 50 ? 'var(--warn)' : 'var(--bad)';
    if (rnd) rnd.textContent = j.avgTurns;
    if (runs) runs.textContent = j.runs;
    box.style.cssText = 'margin:6px 0 2px;font-size:13px;opacity:.8';
    // 单源出数：面板上只保留一个胜率数字（游戏实测）。引擎估算只用于出队前的排序与这里的兜底，
    // 不再以第二个数字的形式并列显示 —— 两个数字只会让人犹豫该信哪个。
    box.innerHTML = '🧪 游戏自己的战斗代码跑 ' + j.runs + ' 场' +
      (j.partial ? '（预算内没跑满 ' + j.wanted + ' 场）' : '') +
      (j.progress != null && j.winRate < 100 ? ' · 平均打掉 ' + j.progress + '% 血' : '');
  } catch (e) {
    if (mySeq !== judgeSeq) return;
    lab.textContent = '胜率（本引擎估算 · 未实测）';
    win.textContent = engWin;
    if (rnd) rnd.textContent = engRnd;
    if (runs) runs.textContent = engRuns;
    box.style.cssText = 'margin:6px 0 2px;font-size:12px;opacity:.7';
    box.textContent = '游戏裁判没连上（离线打开，或 tools/serve.js 没在跑）—— 上面是本引擎估算，仅供参考。' +
      '想看真实胜率：在本目录跑 node tools/serve.js 再打开页面。';
  }
}

function showResult(r, team, extra) {
  $('#resPanel').hidden = false;
  $('#rWin').textContent = r.winRate + '%';
  $('#rWin').style.color = r.winRate >= 90 ? 'var(--ok)' : r.winRate >= 50 ? 'var(--warn)' : 'var(--bad)';
  $('#rRounds').textContent = r.avgRounds;
  $('#rAlive').textContent = r.avgAlive;
  $('#rRuns').textContent = r.runs;
  if ($('#rWinLab')) $('#rWinLab').textContent = '胜率（本引擎估算 · 未实测）';

  const box = $('#rTeam'); box.innerHTML = '';
  const cap = el('div', 'hint', '队伍（光环 ' + (r.aura ?? L.auraOf(team)).toFixed(2) + '，越高 BOSS 越强）：');
  box.appendChild(cap);
  const row = el('div');
  for (const m of team) {
    const s = el('span', 'mon', monName(m) + monLv(m) + typeChips(DEX[m.id] && DEX[m.id].types, true));
    row.appendChild(s);
  }
  box.appendChild(row);
  judgeReal(cur && cur.zone, cur && cur.tier, team);

  const ext = $('#rExtra'); ext.innerHTML = '';
  if (!extra) return;

  // 决赛名单：不带传说 / 带某只传说，各跑一遍，谁高用谁
  if (extra.alts && extra.alts.length > 1) {
    const t = el('table');
    t.innerHTML = '<thead><tr><th>组法</th><th class="num">胜率</th><th class="num">回合</th><th>阵容</th></tr></thead>';
    const tb2 = el('tbody');
    for (const a of extra.alts) {
      const tr = el('tr');
      const isBest = a.team[0] && extra.team && a.team.map(m => m.uid).sort().join() === extra.team.map(m => m.uid).sort().join();
      const legMon = a.legendId ? a.team.find(m => m.id === a.legendId) : null;
      const lbl2 = legMon ? '带 ' + monName(legMon) : '不带传说';
      tr.innerHTML = '<td>' + (isBest ? '★ ' : '') + lbl2 + '</td>' +
        '<td class="num" style="color:' + (a.win >= 90 ? 'var(--ok)' : a.win >= 50 ? 'var(--warn)' : 'var(--bad)') + '">' + a.win + '%</td>' +
        '<td class="num">' + a.rounds + '</td><td></td>';
      tr.lastChild.textContent = a.team.map(m => monName(m)).join(' · ');
      tb2.appendChild(tr);
    }
    t.appendChild(tb2);
    ext.appendChild(el('label', 'lbl', '组法对比（精英战最多带 1 只传说，所以传说与另外 5 只分开搜，最后一起评）'));
    ext.appendChild(t);
  }

  // 上场只数曲线（同一支推荐队，按贡献排序取前 k 只）
  if (extra.prefix && extra.prefix.length) {
    const t = el('table');
    t.innerHTML = '<thead><tr><th>只带</th><th class="num">胜率</th><th class="num">回合</th><th class="num">打到 BOSS 血量</th><th>阵容</th></tr></thead>';
    const tb2 = el('tbody');
    for (const c of extra.prefix) {
      const tr = el('tr');
      tr.innerHTML = '<td>' + c.size + ' 只</td><td class="num" style="color:' +
        (c.win >= 90 ? 'var(--ok)' : c.win >= 50 ? 'var(--warn)' : 'var(--bad)') + '">' + c.win +
        '%</td><td class="num">' + c.rounds + '</td><td class="num">' + (c.progress ?? '—') + '%</td><td></td>';
      tr.lastChild.innerHTML = c.team.map(m => monName(m)).join(' · ');
      tb2.appendChild(tr);
    }
    t.appendChild(tb2);
    ext.appendChild(el('label', 'lbl', '上场只数曲线（同一支推荐队，按单只贡献排序，取前 k 只）'));
    ext.appendChild(t);
    const full = extra.prefix[extra.prefix.length - 1];
    const shorter = extra.prefix.filter(c => c.win >= full.win - 0.001 && c.size < full.size)
      .sort((a, b) => a.size - b.size)[0];
    if (full.win >= 99 && shorter) {
      const saved = Math.round((shorter.rounds - full.rounds) * 10) / 10;
      ext.appendChild(el('div', 'hint', '「' + shorter.size + ' 只」已经能到 ' + shorter.win + '%，但「' + full.size +
        ' 只」平均快 ' + (saved > 0 ? saved : 0) + ' 回合。少带只数不省时间，只降低容错。'));
    } else if (full.win < 50) {
      ext.appendChild(el('div', 'hint', '这支队伍整体胜率不足 50%，曲线主要看「打到 BOSS 血量」的爬坡信号。'));
    }
  }
  // 敏感度
  if (extra.sens) {
    const t = el('table');
    t.innerHTML = '<thead><tr><th>移除这一只</th><th class="num">胜率</th><th class="num">回合</th><th class="num">损失</th></tr></thead>';
    const tb3 = el('tbody');
    for (const s of extra.sens) {
      const m = save.mons.find(x => x.uid === s.uid) || { id: s.id };
      const tr = el('tr');
      tr.innerHTML = '<td>' + monName(m) + typeChips(DEX[m.id] && DEX[m.id].types, true) + '</td><td class="num">' + (s.win ?? '—') + '%</td><td class="num">' + (s.rounds ?? '—') +
        '</td><td class="num" style="color:' + (s.drop > 20 ? 'var(--bad)' : 'var(--muted)') + '">-' + s.drop + 'pp</td>';
      tb3.appendChild(tr);
    }
    t.appendChild(tb3);
    ext.appendChild(el('label', 'lbl', '关键度（移除后胜率损失）'));
    ext.appendChild(t);
  }
}

autoLoad();
</script>
</body>
</html>`;

fs.mkdirSync(path.join(ROOT, 'site'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'site', 'index.html'), html);
console.log('written site/index.html', (Buffer.byteLength(html) / 1024).toFixed(0) + 'KB');
