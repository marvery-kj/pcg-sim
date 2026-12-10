// 无头 Chrome 会话（CDP 直连，零依赖）：供 gamesim / 探针脚本复用
// 用法：const { open } = require('./cdp.js'); const s = await open(URL); await s.eval('1+1'); await s.close();
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = path.join(__dirname, '..', '_cache', '_chrome');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function open(url, opts = {}) {
  const PORT = opts.port || 9400;
  const PROFILE_DIR = opts.profile || PROFILE;
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--mute-audio',
    '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`, '--window-size=1400,1000',
    `--user-data-dir=${PROFILE_DIR}`, url || 'about:blank',
  ], { stdio: 'ignore' });

  let page = null;
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      page = l.find(t => t.type === 'page' && !/devtools/.test(t.url));
      if (page && page.webSocketDebuggerUrl) break;
    } catch (e) { /* 还没起来 */ }
  }
  if (!page) { child.kill(); throw new Error('Chrome 没起来'); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const wait = new Map(); const dead = { err: null };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); w.res(m); }
  };
  // 浏览器被杀/崩溃时立刻失败，不要傻等看门狗：把所有在飞的请求 reject 掉
  ws.onclose = () => {
    dead.err = new Error('CDP 连接断开（浏览器已退出）');
    for (const w of wait.values()) w.rej(dead.err);
    wait.clear();
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const send = (method, params = {}) => new Promise((res, rej) => {
    if (dead.err) return rej(dead.err);
    const i = ++id; wait.set(i, { res, rej });
    try { ws.send(JSON.stringify({ id: i, method, params })); } catch (e) { wait.delete(i); rej(e); }
  });

  await send('Runtime.enable');
  await send('Page.enable');

  const api = {
    send,
    async eval(expr, { awaitPromise = true } = {}) {
      const r = await send('Runtime.evaluate', { expression: `(()=>{${expr}})()`, awaitPromise, returnByValue: true, userGesture: true });
      const ex = r.result?.exceptionDetails;
      if (ex) return { __err: ex.exception?.description || ex.text };
      return r.result?.result?.value;
    },
    async goto(u) {
      await send('Page.navigate', { url: u });
    },
    async waitFor(expr, ms = 30000, step = 250) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const v = await api.eval(expr);
        if (v && !(v && v.__err)) return v;
        await sleep(step);
      }
      return null;
    },
    async shot(file) {
      const s = await send('Page.captureScreenshot', { format: 'png' });
      if (s.result?.data) fs.writeFileSync(file, Buffer.from(s.result.data, 'base64'));
    },
    async close() { try { ws.close(); } catch (e) {} child.kill(); await sleep(300); },
    pid: child.pid,          // 便于外部诊断/测试（正常流程用不到）
  };
  return api;
}

module.exports = { open, sleep };
