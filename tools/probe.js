// 页面探针：起无头 Chrome → 依次执行表达式文件里的每一行 → 打印结果 → 截图
// 用法：node tools/probe.js <表达式文件> [url] [截图路径]
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const exprFile = process.argv[2];
const URL = process.argv[3] || 'http://127.0.0.1:8765/';
const SHOT = process.argv[4] || null;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9360;

if (!exprFile || !fs.existsSync(exprFile)) { console.error('需要表达式文件'); process.exit(1); }
const exprs = fs.readFileSync(exprFile, 'utf8').split('\n').map(l => l.trim()).filter(Boolean);

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${PORT}`, '--window-size=1400,1250',
    `--user-data-dir=${path.join(__dirname, '..', 'site', '_probe')}`, URL], { stdio: 'ignore' });

  let page = null;
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      page = l.find(t => t.type === 'page' && !/devtools/.test(t.url));
      if (page) break;
    } catch (e) { /* 还没起来 */ }
  }
  if (!page) { console.log('NO PAGE'); child.kill(); process.exit(1); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const wait = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } };
  await new Promise(r => (ws.onopen = r));
  const send = (method, params = {}) => new Promise(res => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return 'ERR: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };

  await sleep(2800);
  for (const x of exprs) {
    if (x === '__wait3') { await sleep(3000); continue; }
    if (x === '__wait5') { await sleep(5000); continue; }
    console.log('> ' + x.slice(0, 90));
    console.log('  = ' + JSON.stringify(await ev(x)));
  }
  if (SHOT) {
    const s = await send('Page.captureScreenshot', { format: 'png' });
    if (s.result?.data) fs.writeFileSync(SHOT, Buffer.from(s.result.data, 'base64'));
  }
  ws.close(); child.kill();
  await sleep(300);
  process.exit(0);
})();
