// 游戏副本预处理：抓线上 bundle → 注入命名空间 → 生成 min.html
// 目的：不把压缩后的变量名写死（今天 `a`，明天可能变），也不手改 bundle。
// 用法：
//   node tools/prep-gamehost.js               # 从线上抓最新（boot.js 解析清单）
//   node tools/prep-gamehost.js --local       # 只用本地已有的 boot.js 清单
//   node tools/prep-gamehost.js --dry         # 只对比版本，不下载
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GH = path.join(ROOT, '_cache', 'gamehost');
const BASE = 'https://pokecatch-online.app/';
const CDN_LOCAL = 'http://127.0.0.1:8796/';   // 无头 Chrome 里 window.CDN 指向本地 host.js

const args = process.argv.slice(2);
const LOCAL = args.includes('--local');
const DRY = args.includes('--dry');

// 需要哪几个文件：app.js 必备；css / 中文语言包 / supabase 有就带
const WANT = [/^bundle\/app\.[0-9a-f]+\.js$/, /^bundle\/app\.[0-9a-f]+\.css$/,
  /^bundle\/lang-zh-Hans\.[0-9a-f]+\.js$/, /^bundle\/vendor-[a-z]+\.?[0-9a-f]*\.js$/];

async function listBundles() {
  const src = LOCAL
    ? fs.readFileSync(path.join(GH, 'boot.js'), 'utf8')
    : await (await fetch(BASE + 'boot.js', { headers: { 'user-agent': 'Mozilla/5.0' } })).text();
  if (!LOCAL) {
    fs.mkdirSync(GH, { recursive: true });
    fs.writeFileSync(path.join(GH, 'boot.js'), src);      // 顺手把 boot.js 也更新到本地
  }
  return [...new Set([...src.matchAll(/bundle\/[A-Za-z0-9._-]+\.(?:js|css)/g)].map(m => m[0]))];
}

// 命名空间注入：把 `<var>=new Proxy(Object.create(null)` 改成 `<var>=globalThis.__PCT__=new Proxy(...)`
// 幂等：已经注入过就跳过。变量名用正则抓，不写死。
const NS_RE = /([A-Za-z_$][\w$]*)=new Proxy\(Object\.create\(null\)/;

function exposeNamespace(code) {
  if (code.includes('globalThis.__PCT__=new Proxy(Object.create(null)')) return { code, ns: '__PCT__', injected: false };
  const m = NS_RE.exec(code);
  if (!m) throw new Error('没找到命名空间定义（new Proxy(Object.create(null)）—— 游戏结构变了，需要人工确认');
  const out = code.slice(0, m.index) + m[1] + '=globalThis.__PCT__=' + code.slice(m.index + m[1].length + 1);
  return { code: out, ns: m[1], injected: true };
}

const MIN_HTML = f => `<!doctype html><html><head><meta charset="utf-8"></head><body>` +
  `<script>window.CDN="${CDN_LOCAL}";window.BUILD="prep";window.LANG_PICK="zh-Hans";</script>` +
  `<script src="/bundle/${f}"></script></body></html>`;

function curAppFile() {
  const p = path.join(GH, 'min.html');
  if (!fs.existsSync(p)) return null;
  const m = /\/bundle\/(app\.[0-9a-f]+\.js)/.exec(fs.readFileSync(p, 'utf8'));
  return m ? m[1] : null;
}

(async () => {
  const all = await listBundles();
  const pick = all.filter(p => WANT.some(re => re.test(p)));
  const appName = (pick.find(p => /\/app\.[0-9a-f]+\.js$/.test(p)) || '').split('/').pop();
  if (!appName) throw new Error('清单里没有 app.js');

  const old = curAppFile();
  const same = old === appName;
  console.log(`线上 app.js：${appName}`);
  console.log(`本地 app.js：${old || '(无)'}   ${same ? '→ 已是最新' : '→ 有更新'}`);
  console.log('将同步：' + pick.map(p => p.split('/').pop()).join('  '));

  if (DRY) return;

  fs.mkdirSync(path.join(GH, 'bundle'), { recursive: true });
  for (const rel of pick) {
    const dst = path.join(GH, rel);
    if (fs.existsSync(dst) && fs.statSync(dst).size > 0) { console.log('  已有 ' + rel); continue; }
    const r = await fetch(BASE + rel, { headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!r.ok) { console.log('  跳过 ' + rel + '（' + r.status + '）'); continue; }
    fs.writeFileSync(dst, Buffer.from(await r.arrayBuffer()));
    console.log('  下载 ' + rel + '（' + fs.statSync(dst).size + 'B）');
  }

  // 注入命名空间（每次跑都检查一遍，防止下载后被覆盖成未注入版本）
  const appPath = path.join(GH, 'bundle', appName);
  const src = fs.readFileSync(appPath, 'utf8');
  const { code, ns, injected } = exposeNamespace(src);
  if (injected) { fs.writeFileSync(appPath, code); console.log(`  注入命名空间：压缩变量 "${ns}" → globalThis.__PCT__`); }
  else console.log('  命名空间已就绪（跳过注入）');

  fs.writeFileSync(path.join(GH, 'min.html'), MIN_HTML(appName));
  console.log('  min.html → /bundle/' + appName);
  if (!same && old) console.log('\n⚠ 换了版本。旧文件保留在 bundle/ 里，可回滚：改 min.html 指回 ' + old);
  console.log('下一步验证：node tools/gamesim.js 1 5 --limit 6');
})().catch(e => { console.error('失败：' + e.message); process.exit(1); });
