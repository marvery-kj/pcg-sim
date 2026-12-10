// PCG-Sim 本地服务：直读客户端/浏览器的 LevelDB 存档，页面自动载入 + 自动跟随（零导出导入）
// 用法：node tools/serve.js [--save <目录>] [--port 8765] [--no-open]
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const R = require('./read-save.js');

const args = process.argv.slice(2);
const argVal = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const FORCED = argVal('--save', null);
const PORT0 = +argVal('--port', 8765);
const OPEN = !args.includes('--no-open');
const SITE = path.join(__dirname, '..', 'site', 'index.html');

// ---------- 指纹：leveldb 目录里所有文件的 名字+大小+mtime ----------
// 只 stat，不读内容；指纹没变就不重新解析（一次解析要扫 500KB）
function lsDirOf(dir) {
  const a = path.join(dir, 'Local Storage', 'leveldb');
  if (fs.existsSync(a)) return a;
  const b = path.join(dir, 'leveldb');
  if (fs.existsSync(b)) return b;
  return null;
}
function fingerprint(dir) {
  const ls = lsDirOf(dir);
  if (!ls) return '';
  try {
    const files = fs.readdirSync(ls).filter(f => /\.(log|ldb)$/.test(f)).sort();
    return files.map(f => {
      const st = fs.statSync(path.join(ls, f));
      return f + ':' + st.size + ':' + Math.round(st.mtimeMs);
    }).join('|');
  } catch (e) { return ''; }
}

// ---------- 读存档（带指纹缓存） ----------
let cache = { fp: '', at: 0, result: null };

function pickSave(force) {
  const dirs = FORCED ? [FORCED] : R.candidates();
  const fp = dirs.map(d => d + '#' + fingerprint(d)).join('||');

  // 指纹相同且 1.5 秒内取过 → 复用；/save 每次都会带 force 重新确认
  if (!force && cache.fp === fp && Date.now() - cache.at < 1500) return cache.result;

  if (cache.fp === fp && cache.result) { cache.at = Date.now(); return cache.result; }

  let best = null, bestAt = -1;
  for (const d of dirs) {
    try {
      const r = R.loadFromDir(d);
      if (!r || !r.text) continue;
      // 用存档自带的 updatedAt 比较，跨目录/跨格式都准
      const at = r.updatedAt || r.seq || 0;
      if (best == null || at > bestAt) { bestAt = at; best = r; }
    } catch (e) { /* 单个目录失败不影响别的 */ }
  }

  let result;
  if (!best) result = null;
  else {
    let save;
    try { save = JSON.parse(best.text); }
    catch (e) { result = { error: '存档解析失败: ' + e.message }; }
    if (!result) {
      result = {
        save, source: path.join(best.dir, best.file), bytes: best.bytes,
        updatedAt: best.updatedAt || 0, from: best.from,
        _best: best,
      };
    }
  }
  cache = { fp, at: Date.now(), result };
  return result;
}

function json(res, obj) {
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('access-control-allow-origin', '*');
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  // 轻量：只回「存档变没变」，页面每 3 秒问一次
  if (url === '/stamp') {
    const r = pickSave(false);
    if (!r) return json(res, { error: '没找到存档', at: 0 });
    if (r.error) return json(res, { error: r.error, at: 0 });
    return json(res, {
      at: r.updatedAt || 0,
      source: r.source,
      bytes: r.bytes,
      mtime: fs.statSync(r.source).mtimeMs,
    });
  }

  if (url === '/save') {
    const r = pickSave(true);
    if (!r) return json(res, { error: '没找到存档：确认客户端已运行过一次，或用 --save <目录> 指定' });
    if (r.error) return json(res, r);
    return json(res, { ...r.save, _source: r.source, _bytes: r.bytes, _updatedAt: r.updatedAt, _from: r.from });
  }

  // 游戏本体裁判：页面出队后请求这里，用游戏自己的战斗代码真打 N 场
  // /judge?zone=145&tier=1&runs=30&uids=uid1,uid2,...
  if (url === '/judge') {
    const q = new URL(req.url, 'http://127.0.0.1');
    const zone = +q.searchParams.get('zone');
    const tier = +(q.searchParams.get('tier') || 0);
    const runs = +(q.searchParams.get('runs') || 30);
    const uids = (q.searchParams.get('uids') || '').split(',').filter(Boolean);
    if (!zone || uids.length !== 6) return json(res, { error: '需要 zone + 6 个 uid' });
    let J;
    try { J = require('./judge.js'); } catch (e) { return json(res, { error: 'judge 模块缺失' }); }

    // HTTP 层兜底：裁判自己有预算（启动 45s + 任务 90s），这里只防「连进程都没回」
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      json(res, { error: '裁判超过 ' + (J.BUDGET.bootMs + J.BUDGET.runMs + 15000) / 1000 + 's 没回，已放弃本次请求' });
    }, J.BUDGET.bootMs + J.BUDGET.runMs + 15000);
    timer.unref?.();

    J.judge(uids, zone, tier, runs)
      .then(r => { if (!done) { done = true; clearTimeout(timer); json(res, r); } })
      .catch(e => { if (!done) { done = true; clearTimeout(timer); json(res, { error: e.message }); } });
    return;
  }

  if (url === '/' || url === '/index.html') {
    if (!fs.existsSync(SITE)) { res.statusCode = 500; return res.end('site/index.html 不存在，先跑 node build-site.js'); }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(fs.readFileSync(SITE));
  }

  res.statusCode = 404;
  res.end('not found');
});

function listen(port, tries = 0) {
  server.listen(port, '127.0.0.1', () => {
    const u = `http://127.0.0.1:${port}/`;
    console.log('PCG-Sim 本地服务已启动：' + u);
    console.log('存档直读 · 页面自动跟随存档变化；Ctrl+C 停止');
    const probe = pickSave(true);
    console.log(probe && !probe.error ? `当前存档：${probe.source}（${probe.bytes}B）` : '⚠ ' + ((probe && probe.error) || '暂未找到存档'));
    if (OPEN) execFile('cmd', ['/c', 'start', '', u], { windowsHide: true }, () => {});
  }).on('error', e => {
    if (e.code === 'EADDRINUSE' && tries < 20) return listen(port + 1, tries + 1);
    console.error(e.message);
  });
}
listen(PORT0);
