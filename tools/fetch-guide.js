// 从攻略站抓「每个神兽的最低首通阵容」→ src/guide-teams.json
// 用法：node tools/fetch-guide.js
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9371;
const URL = 'https://eeeeeeeedison.github.io/pokecatch-online-guide/guide/legendary-challenges';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${PORT}`, '--window-size=1400,1200',
    `--user-data-dir=${path.join(__dirname, '..', 'site', '_guidecdp')}`,
    'https://eeeeeeeedison.github.io/pokecatch-online-guide/guide/legendary-challenges'], { stdio: 'ignore' });

  let page = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      page = l.find(t => t.type === 'page' && /legendary/.test(t.url));
      if (page) break;
    } catch (e) { /* wait */ }
  }
  if (!page) { console.log('NO PAGE'); child.kill(); process.exit(1); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const wait = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } };
  await new Promise(r => ws.onopen = r);
  const send = (method, params = {}) => new Promise(res => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.exception?.description };
    return r.result?.result?.value;
  };

  await sleep(6000);

  // 建立 boss 列表（img src 里的图鉴编号）
  const bosses = await ev(`(() => {
    const out = [];
    document.querySelectorAll('.lc-boss').forEach((b, i) => {
      const img = b.querySelector('img');
      const m = img && /\\/pokemon\\/(\\d+)\\.png/.exec(img.getAttribute('src') || '');
      out.push({ i, id: m ? +m[1] : null, name: (b.getAttribute('title') || '').trim() });
    });
    return out;
  })()`);
  if (!Array.isArray(bosses)) { console.log('boss list fail', bosses); child.kill(); process.exit(1); }
  console.log('boss 按钮', bosses.length);

  const parseMain = `(() => {
    const main = document.querySelector('.lc-main') || document.body;
    const txt = main.innerText;
    // 第一张卡：从 #1 到 #2 之前
    const i1 = txt.indexOf('#1');
    const i2 = txt.indexOf('#2');
    const seg = i1 >= 0 ? txt.slice(i1, i2 > i1 ? i2 : undefined) : txt;
    return { full: txt.slice(0, 400), first: seg.slice(0, 600) };
  })()`;

  const out = {};
  for (const b of bosses) {
    if (!b.id) continue;
    await ev(`document.querySelectorAll('.lc-boss')[${b.i}].click(), 1`);
    await sleep(900);
    const r = await ev(parseMain);
    if (!r || !r.first) { console.log('  skip', b.id, b.name, JSON.stringify(r && r.full).slice(0, 80)); continue; }
    // 解析 #1 卡片
    const seg = r.first;
    if (Object.keys(out).length === 0) console.log('SEG:', JSON.stringify(seg.slice(0, 260)));
    const win = (/胜率\s*([\d.]+)%/.exec(seg) || [])[1];
    const rounds = (/平均\s*([\d.]+)\s*回合/.exec(seg) || [])[1];
    const tag = (/最低首通/.test(seg) ? '最低首通' : /纯非传说/.test(seg) ? '纯非传说' : '');
    // 队伍：数字 + 名字 + 口味/R阶
    const team = [...seg.matchAll(/(?:^|\n)\s*([1-6])\s*\n\s*(?:↗\s*\n\s*)?([^\n]+)\n\s*([^\n]*)/g)]
      .map(m => ({ slot: +m[1], name: m[2].trim(), build: (m[3] || '').trim() }))
      .filter(x => x.name);
    out[b.id] = { name: b.name, win: win ? +win : null, rounds: rounds ? +rounds : null, tag, team };
    console.log(' ', b.id, b.name, win + '%', rounds + '回合', tag, team.length + '只');
  }

  ws.close(); child.kill();
  const target = path.join(__dirname, '..', 'src', 'guide-teams.json');
  fs.writeFileSync(target, JSON.stringify(out, null, 1));
  console.log('\nwritten', target, Object.keys(out).length, '个 boss');
  await sleep(300);
  process.exit(0);
})();
