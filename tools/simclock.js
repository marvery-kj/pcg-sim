// 假时钟（照 Helper sandbox/engine.js 的 simNow）：让游戏的令牌桶以为时间在走
//
// 背景（已核实）：游戏的步进限速 uo() = `if ($o || Kn || inSandbox()) return true;`
//   其中 `$o = typeof location > "u" || /^(localhost|127.0.0.1)$/.test(location.hostname)`
//   —— **跑在 127.0.0.1 上时令牌桶本来就不生效**，所以本地裁判不靠它也能跑。
// 它是给「不在 localhost」的场景兜底：file:// 双击打开、局域网 IP、或将来换部署方式。
//
// 用法：必须在页面脚本执行前注入（CDP Page.addScriptToEvaluateOnNewDocument）
//   const { EARLY, attach } = require('./simclock.js');
//   const s = await open(url); await attach(s); await s.goto(url);   // 注入对之后的导航生效
'use strict';

// 游戏在加载时 `performance.now.bind(performance)`，bind 捕获的是原型方法，
// 所以覆写 Performance.prototype.now 仍然会被游戏读到。
const EARLY = `(() => {
  if (globalThis.__simNow) return;
  const P = Performance.prototype, orig = P.now;
  let extra = 0;
  P.now = function () { return orig.call(this) + extra; };
  globalThis.__simNow = ms => { extra += (+ms || 0); };
})();`;

async function attach(session) {
  await session.send('Page.addScriptToEvaluateOnNewDocument', { source: EARLY });
  return session;
}

module.exports = { EARLY, attach };
