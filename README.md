# PCG-Sim · PokeCatch Online 神兽区配队模拟器

> 一个**离线**的配队工具：导入你的存档，算出打某只神兽 / 精英难度时"该上哪 6 只"，并给出胜率与回合数。
> 不联网、不改游戏、不导出导入存档 —— 只是读你浏览器里已有的那份 localStorage。

English TL;DR: an offline team-builder for PokeCatch Online legendary raids. It injects the **game's own battle code** as the referee, so the accepted answer is measured against the real thing instead of a re-implementation (546 scenarios, MAE ≈ 4 percentage points on win rate).

![screenshot](docs/shot-145-T1.png)

## 它做什么

- **神兽区**：49 → 56 个区（含卡洛斯 6 神兽），一键出 6 只，给胜率 / 回合
- **精英 I–V**：难度分级，传说单独处理（每队最多 1 只）
- **评估**：任意队伍跑 N 场，看胜率、逐只贡献、换人建议
- **地下通道**：按"每天 10 场、30 个不同个体"的规则出派队表
- **练度匹配**：拿你实际拥有的个体，去对攻略站的阵容，告诉你缺哪只
- **天气**：按当前小时 slot 显示并参与计算（游戏里天气是每小时变的）
- 界面全简中；名字/招式/地名都取游戏自带的 zh-Hans 语言包

## 为什么它的结果可以信

大多数配队工具是"把伤害公式抄一遍"，误差会一路累积。这里的做法不一样：

1. **裁判 = 游戏本体**。把官方 bundle 挂到本地，`Game.sandbox()` 克隆存档、造出 BOSS、直接调它的 `Adventure.step()` 真打 N 场。公式不用抄，因为跑的就是它自己的代码。
2. **自研引擎只负责"排序/筛选"**，负责快；最终数字由裁判给，负责准。
3. **有一条固定的精度尺子**：546 条「BOSS × 难度 × 攻略队」样本，比对"我们预测的胜率"和"游戏实测胜率"，当前 **MAE ≈ 4.0 个百分点、偏差 ≈ 0**（普通 0.0；精英各档 3.6–7.0）。

这条尺子每天都在跑（`npm run diffgame`）。改任何评分口径之前，先看它有没有变差。

## 快速开始

### 只想用（不写代码）

1. 双击 `启动.bat`（需要 Node.js）
   - 它会自己找 Chrome / Edge / Brave 里那份存档，起一个本地服务并打开页面
   - 找不到就 `启动.bat --save "<你的 leveldb 目录>"`
2. 或者直接双击 `site/index.html`，把 `save.json` 拖进页面（纯离线，不需要服务）

### 想改

```bash
node build-site.js   # 把 src/ + tools/ 打成单文件 site/index.html
node tools/gate.js   # 6 项门禁：语法 / 配置漂移 / 页面 / 派队表 / 引擎 / 天气
```

零第三方依赖，不需要 `npm install`——所有东西都是原生 Node。

精度尺子（`tools/diffgame.js`）要一份"游戏真值" `out-regress-game.json`，那是用游戏本体跑出来的，
不随仓库分发。自己跑：

```bash
node tools/prep-gamehost.js              # 抓游戏包到 _cache/gamehost（约 18MB）
node tools/gamesim.js 2 30               # 546 场真打，约 4.5 分钟 → out-regress-game.json
node tools/diffgame.js 2 30 --weather clear   # 对账，约 45 秒
```

### 想开"实测"（用游戏本体当裁判）

仓库**不附带**游戏代码（版权原因）。要自己抓一份：

```bash
node tools/prep-gamehost.js        # 从官网抓 bundle 到 _cache/gamehost（只下载，不改游戏）
node tools/judge.js 145 1 uid1,uid2,...   # 用游戏代码真打
```

抓下来只存在本地 `_cache/`，`.gitignore` 已经挡掉，不会被提交。

## 目录结构

```
build-site.js      构建：src/ + 数据 → site/index.html（单文件，约 2.3MB）
启动.bat           Windows 一键启动（找 node → 起本地服务 → 开浏览器）
src/
  engine.js        战斗引擎：伤害/命中/天气/状态/面板，全部对齐游戏 bundle
  searchLegend.js  神兽区搜索：候选池 → 贪心 → 交换 → 升级
  searchUnder.js   地下通道搜索
  matchTeams.js    练度匹配：攻略队 → 我实际能拉出来的那队
  modes/           神兽区 / 地下 / 联盟 的模式与规则
  *.json           数据表（图鉴、招式、区表、地名、天气 slot…）
tools/
  serve.js         本地服务：读存档 + 出页面
  judge.js         游戏本体裁判（需要 _cache/gamehost）
  reachability.js  R@3 达标率：我的队 vs 攻略站最好的队
  gate.js          6 项门禁
  dump-*.js        从游戏包导出数据表（图鉴/形态/学招/天气）
docs/              截图
```

## 数据从哪来

| 数据 | 来源 |
|---|---|
| 图鉴 / 招式 / 配置 / 区表 | 从游戏 bundle 导出（`tools/dump-*.json`） |
| 学招表 | 游戏运行时 `Game.learnAllOf()` |
| 简中名 / 地名 | 游戏自带 `lang-zh-Hans` 语言包 |
| 攻略阵容 | 攻略站（快照冻结，仅作参照与搜索种子） |

游戏版本：裁判链跑 **0.6.1**；线上已 **0.6.22**，两者图鉴/招式逐字一致，战斗常量只差掉落率与练级经验（详见 issue / 注释）。

## 已知限制

- 只在 Windows 上测过（`启动.bat` 是批处理）；mac/Linux 用 `node tools/serve.js`
- "实测"要先抓游戏包；不抓也能用全部模拟功能
- 天气表是预生成的 slot 表，过期后页面会标红（需要重跑 `tools/dump-weather.js`）
- 攻略快照停在 2026-12-06：不追更，是为了让精度基线永远可比

## 免责

非官方、非商业的粉丝项目，与游戏作者、任天堂/Game Freak/The Pokémon Company 均无关。
仓库不含游戏代码或美术资源；`src/*.json` 里的数值仅用于模拟计算。如有侵权请开 issue，会立刻处理。

## License

MIT
