// 地下通道配队搜索：3 只一队 → **全枚举**（不像 6 只只能启发式）+ 三阶段锦标赛
// 评估一律走官方引擎（tools/underjudge.js → Underground.simulate），自研模型只做离线兜底。
//
// 为什么能枚举：地下通道是 3 只，候选池 18 只 → C(18,3) = 816 队；6 只的 C(45,6) 是 814 万，没法枚举。
// 成本：816 队 × 3 场（海选）≈ 2448 场 ≈ 15 分钟（0.38s/场，单会话）。想快就把 maxPool 压到 12~15。
'use strict';
const E = require('./engine');
const { DEX, C } = E;
const { speciesOf } = require('./searchLegend');
const ST = require('./underStats');
const SD = require('./shinyDex');
const U = require('./modes/underground');
const LK = require('./underPlan');   // keyOf / lockedCombos / diverseTopK（纯 src 依赖，无环）

const DEX_CAP_DONE = 649;   // 本档 unova 已通关；未通关时按实际 progression 传

// ---------- 候选池 ----------
// 从「我的存档」里挑：按主题属性克制 × 面板强度打分，每 species 只留最强个体
function candidates(save, theme, opts = {}) {
    const maxPool = opts.maxPool || 18;
    const minLv = opts.minLv ?? 50;
    const minRank = opts.minRank ?? 0;
    const cap = opts.dexCap ?? DEX_CAP_DONE;     // 只影响敌人池（自研模型），不影响我方候选
    const onlyFinal = !!opts.onlyFinal;
    const onlyTaste = !!opts.onlyTaste;
    const noLegend = !!opts.noLegend;
    const types = (theme && theme.types) || [];

    const panel = m => {
        const s = DEX[m.id]?.stats;
        if (!s) return 0;
        const b = s.hp + s.atk + s.def + s.spa + s.spd + s.spe;
        // 闪光加成按地区异色图鉴阶梯（不是常数 0.1），见 src/shinyDex.js
        const sb = m.shiny ? SD.bonusFor(save, m.id) : 0;
        return b * (1 + sb) * 1.15 ** (m.rank || 0) * (m.level / 100);
    };
    const edge = m => {
        let best = 0;
        for (const [lv, key] of E.learnable(m.id)) {
            if (lv > m.level) continue;
            const M = E.MOVES[key];
            if (!M || E.power(key) <= 0) continue;
            let e = 1;
            for (const t of types) e *= E.eff(M.type, [t]);
            const stab = DEX[m.id].types.includes(M.type) ? 1.5 : 1;
            best = Math.max(best, E.powerSum(key) * e * stab);
        }
        return best;
    };
    // 每 species 留最强（同物种只能上一只，池里多留就是白占名额）
    // ⚠️ 这里**不能按 dexCap 过滤**：cap 是「敌人池」的图鉴上限，我方可以带任何形态
    //    （64602 焰白酋雷姆 id 就大于 649，被过滤掉会让池子里永远没有它）
    const bySp = new Map();
    for (const m of save.mons || []) {
        if (!DEX[m.id] || m.level < minLv) continue;
        if ((m.rank || 0) < minRank) continue;
        if (onlyTaste && !(m.taste && m.taste.h)) continue;
        if (onlyFinal && !U.isLineEnd(m.id)) continue;
        if (noLegend && (DEX[m.id].legendary || DEX[m.id].mythical)) continue;
        const k = speciesOf(m.id) ?? ('sp:' + m.id);
        const cur = bySp.get(k);
        if (!cur || panel(m) > panel(cur)) bySp.set(k, m);
    }
    const scored = [...bySp.values()].map(m => ({
        m,
        // 面板为主，主题克制只做微调（最多 +20%）。
        // ⚠️ 别用「克制 × 面板」：地下通道的敌人是**主题 3 种类型的混合池**，克制单一类型没有意义，
        //    而连打 200+ 层靠的是面板与耐久。实测「克制×√面板」会把焰白酋雷姆挤出前 12，
        //    搜出来的最好队只有 186 层（正确的全局最强 3 只是 259 层）。
        v: panel(m) * (1 + 0.2 * Math.min(1, (edge(m) || 0) / 500)),
    }));
    scored.sort((a, b) => b.v - a.v);
    const out = scored.slice(0, maxPool).map(x => x.m);
    return SD.annotate(save, out);   // 给闪的那几只打上真实 shinyBonus（评估时引擎直接读）
}

// ---------- 冲突（队内互斥）----------
// 与游戏一致：同物种（speciesOf 非 null 且相同）、TEAM_APART 合体规则；uid 相同当然也不行
function conflict(a, b) {
    if (a.uid && b.uid && a.uid === b.uid) return true;
    if (a.id === b.id) return true;
    const sa = speciesOf(a.id), sb = speciesOf(b.id);
    if (sa && sb && sa === sb) return true;
    for (const [x, list] of (C.TEAM_APART || [])) {
        if ((a.id === x && list.includes(b.id)) || (b.id === x && list.includes(a.id))) return true;
    }
    return false;
}

// ---------- 三只全枚举（冲突矩阵剪枝）----------
function triples(list) {
    const n = list.length;
    const bad = Array.from({ length: n }, () => new Uint8Array(n));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        if (conflict(list[i], list[j])) { bad[i][j] = 1; bad[j][i] = 1; }
    }
    const out = [];
    for (let i = 0; i < n - 2; i++) {
        const bi = bad[i];
        for (let j = i + 1; j < n - 1; j++) {
            if (bi[j]) continue;
            const bj = bad[j];
            for (let k = j + 1; k < n; k++) {
                if (bi[k] || bj[k]) continue;
                out.push([i, j, k]);
            }
        }
    }
    return { triples: out, raw: (n * (n - 1) * (n - 2)) / 6, filtered: (n * (n - 1) * (n - 2)) / 6 - out.length };
}

const specOf = (m, i) => ({
    uid: m.uid || ('u' + i), id: m.id, level: m.level, rank: m.rank || 0, shiny: !!m.shiny,
    ...(m.taste ? { taste: m.taste } : {}),
    ...(Array.isArray(m.ban) && m.ban.length ? { ban: m.ban } : {}),
});

// ---------- 三阶段锦标赛 ----------
// stage1 海选（全部队 × 少量场）→ stage2 复赛（前 K2 × 更多场）→ stage3 决赛（前 K3 × 完整场次）
// 与 t000019 的结论一致：分段累加，不重跑（每队 floors 数组持续累加）
async function search(themeKey, opts = {}) {
    const save = opts.save;
    if (!save) throw new Error('search(themeKey, {save}) 需要存档');
    const theme = opts.theme || U.UG.THEMES.find(t => t.key === themeKey);
    if (!theme) throw new Error('未知主题 ' + themeKey);

    const startFloor = opts.startFloor || 1;
    const metric = opts.metric || 'over150';
    const maxPool = opts.maxPool || 18;
    const evalFn = opts.evalFn;
    if (typeof evalFn !== 'function') throw new Error('需要 opts.evalFn（批量 evaluate(teams) → [{floors}]）');
    const optish = { ...opts, maxPool };

    let pool = opts.pool || candidates(save, theme, optish);
    // B3 排他：跨队不重复时，后面的槽位要剔除前面已用的个体，并从更深的候选里补位
    const excl = new Set((opts.exclude || []).map(String));
    if (excl.size) {
        if (!opts.pool) pool = candidates(save, theme, { ...optish, maxPool: Math.max((optish.maxPool || 18) * 3, 40) });
        pool = pool.filter(m => !excl.has(LK.keyOf(m)));
        if (opts.maxPool) pool = pool.slice(0, opts.maxPool);
    }
    if (pool.length < 3) throw new Error('候选不足 3 只');

    // B2 锁定栏位：锁 1~2 位时只为空位枚举（否则 C(pool,3) 会把锁定队重复枚举一遍）
    const locked = opts.locked || null;
    const lockedOn = !!(locked && locked.some(Boolean));

    let teams, raw, filtered;
    if (lockedOn) {
        const P = pool.slice();
        for (const m of locked) {
            if (!m) continue;
            if (!P.some(x => LK.keyOf(x) === LK.keyOf(m))) P.push(m);
        }
        const lc = LK.lockedCombos(P, locked, conflict);
        if (lc.error) throw new Error(lc.error);
        teams = lc.combos;
        raw = lc.raw; filtered = 0;
    } else {
        const t3 = triples(pool);
        teams = t3.triples.map(t => t.map(i => pool[i]));
        raw = t3.raw; filtered = t3.filtered;
    }

    const s1 = Math.max(2, opts.stage1Runs || 3);
    const s2 = Math.max(s1, opts.stage2Runs || 12);
    const sf = Math.max(s2, opts.finalRuns || 40);
    const k2 = Math.min(opts.stage2Pool || 30, teams.length);
    const k3 = Math.min(opts.stage3Pool || 10, k2);

    const recs = teams.map(t => ({
        team: t,
        specs: t.map((m, n) => specOf(m, n)),
        floors: [],
    }));
    const statsOf = r => ST.computeStats(r.floors);
    const better = (a, b) => {
        const A = statsOf(a), B = statsOf(b);
        if (metric === 'median') return (A.median - B.median) || (A.mean - B.mean);
        return ST.better(A, B) ? 1 : -1;
    };
    const topK = (list, k) => {
        const arr = list.filter(r => r.floors.length);
        arr.sort((a, b) => -better(a, b));
        return arr.slice(0, k);
    };

    const t0 = Date.now();
    let sims = 0;
    // 每批提交多少队（按场次控制，交给 evalFn 自己切片）
    const asBatch = async (list, addRuns) => {
        if (!list.length || addRuns <= 0) return;
        const res = await evalFn(list.map(r => ({ specs: r.specs, runs: addRuns })), themeKey, startFloor);
        for (let i = 0; i < list.length; i++) {
            const got = (res[i] && res[i].floors) || [];
            list[i].floors.push(...got);
            sims += got.length;
        }
    };

    const stages = [];
    await asBatch(recs, s1);
    stages.push({ name: '海选', teams: recs.length, runs: s1, at: Date.now() - t0 });

    const r2 = topK(recs, k2);
    await asBatch(r2, s2 - s1);
    stages.push({ name: '复赛', teams: r2.length, runs: s2, at: Date.now() - t0 });

    const r3 = topK(r2, k3);
    await asBatch(r3, sf - s2);
    stages.push({ name: '决赛', teams: r3.length, runs: sf, at: Date.now() - t0 });

    const ranked = topK(r3, r3.length).map(r => ({
        team: r.team,
        floors: r.floors,
        stats: statsOf(r),
    }));
    // 多队规划要留够候选（B4 多样性保护），否则 B&B 一定无解（六主题 top5 全带焰白酋雷姆，实测不可行）
    const keep = Math.max(1, opts.keep || 10);
    const top = (lockedOn || opts.diverse)
        ? require('./underPlan').diverseTopK(ranked, keep, opts.maxPerMon ?? 6, 6, opts.minDistinct || 0)
        : ranked.slice(0, keep);
    return {
        theme: theme.key, themeName: theme.name, startFloor, metric, locked: lockedOn ? locked : null,
        poolSize: pool.length, rawCombos: raw, filteredOut: filtered, combos: recs.length,
        totalSims: sims, ms: Date.now() - t0, stages,
        best: ranked[0] || null, top,
    };
}

// ---------- 工作量预估（C1）----------
// 单场 0.38s（实测，跑满 ~250 层）；会话数并发近似线性（4 会话实测 12.4 场/秒）。
function estimate(opts = {}) {
    const n = Math.max(3, opts.poolSize || 18);
    const combos = (n * (n - 1) * (n - 2)) / 6;
    const s1 = Math.max(2, opts.stage1Runs || 3);
    const s2 = Math.max(s1, opts.stage2Runs || 12);
    const sf = Math.max(s2, opts.finalRuns || 40);
    const k2 = Math.min(opts.stage2Pool || 30, combos);
    const k3 = Math.min(opts.stage3Pool || 10, k2);
    const sims = combos * s1 + k2 * (s2 - s1) + k3 * (sf - s2);
    const perSim = opts.perSim || 0.38;
    const workers = Math.max(1, opts.workers || 4);
    return {
        poolSize: n, combos, sims,
        seconds: Math.round((sims * perSim) / workers),
        workers,
    };
}

module.exports = { candidates, conflict, triples, search, specOf, estimate, DEX_CAP_DONE };
