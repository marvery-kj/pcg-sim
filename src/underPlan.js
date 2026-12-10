// 地下通道多队规划（阶段 4 · B2/B3/B4/B7）
//   B2 锁定栏位：锁 1~2 个位置，只为空位枚举
//   B3 跨队不重复个体 + 精确 Branch & Bound（目标 ∑ over150）
//   B4 多样性保护：防一只超强个体垄断所有候选队，否则 B&B 无解
//   B7 分组合并：同 (theme, startFloor, 锁定签名) 的槽位只跑一次筛选
'use strict';
const { speciesOf } = require('./searchLegend');
const ST = require('./underStats');
const E = require('./engine');
const { DEX } = E;

// ---------- 个体键（跨队去重用）----------
// 注意：这里按**个体**（uid）而不是物种 —— 游戏允许你把两只不同个体的同种怪分到不同队，
// 只要队内不重复（队内互斥由 searchUnder.conflict 管）。
const keyOf = m => (m && m.uid != null && String(m.uid).trim() !== '') ? String(m.uid) : `id:${m && m.id}`;

// 跨槽检查：同一只怪不能同时锁在两个槽位
function collectLocked(slots) {
    const seen = new Map();
    for (const s of slots) {
        for (let p = 0; p < 3; p++) {
            const m = s.locked && s.locked[p];
            if (!m) continue;
            const k = keyOf(m);
            if (seen.has(k)) {
                return { error: `同一只精灵被同时锁定在「${seen.get(k)}」与「${s.label || s.themeKey}」，跨队不允许重复使用同一个体。` };
            }
            seen.set(k, s.label || s.themeKey);
        }
    }
    return { error: null, keys: seen };
}

// 分组：同主题 + 同起点 + 同锁定签名 只跑一次
function groupSlots(slots) {
    const sigOf = s => `${s.themeKey}::${s.startFloor || 1}::` +
        [0, 1, 2].map(i => (s.locked && s.locked[i]) ? `${i}:${keyOf(s.locked[i])}` : `${i}:_`).join('|');
    const bySig = new Map();
    for (const s of slots) {
        const sig = sigOf(s);
        if (!bySig.has(sig)) bySig.set(sig, { sig, themeKey: s.themeKey, startFloor: s.startFloor || 1, locked: s.locked || [null, null, null], slots: [] });
        bySig.get(sig).slots.push(s);
    }
    return [...bySig.values()];
}

// ---------- B2 锁定栏位：枚举空位 ----------
// pool: 候选 mon 数组；locked: [m|null, m|null, m|null]
// 返回 [{team, stats?}]，未评估（评估交给 evalFn）
function lockedCombos(pool, locked = [null, null, null], conflictFn) {
    const pick = [];
    const open = [];
    const seenKeys = new Set();
    for (let p = 0; p < 3; p++) {
        const m = locked[p];
        if (m) {
            const k = keyOf(m);
            if (seenKeys.has(k)) return { error: '锁定栏位中存在重复的同一精灵个体。' };
            for (const prev of pick) if (conflictFn(prev, m)) return { error: '锁定栏位存在冲突（同物种 / 合体规则）。' };
            seenKeys.add(k);
            pick.push(m);
        } else open.push(p);
    }
    const elig = (pool || []).filter(m => !seenKeys.has(keyOf(m)) && !pick.some(l => conflictFn(l, m)));
    const out = [];
    const asm = arr => {
        const t = [null, null, null];
        let a = 0;
        for (let p = 0; p < 3; p++) t[p] = locked[p] || arr[a++];
        return t;
    };
    if (open.length === 0) out.push(asm([]));
    else if (open.length === 1) { for (const m of elig) out.push(asm([m])); }
    else if (open.length === 2) {
        for (let i = 0; i < elig.length - 1; i++) for (let j = i + 1; j < elig.length; j++) {
            if (!conflictFn(elig[i], elig[j])) out.push(asm([elig[i], elig[j]]));
        }
    } else {
        for (let i = 0; i < elig.length - 2; i++) {
            for (let j = i + 1; j < elig.length - 1; j++) {
                if (conflictFn(elig[i], elig[j])) continue;
                for (let k = j + 1; k < elig.length; k++) {
                    if (conflictFn(elig[i], elig[k]) || conflictFn(elig[j], elig[k])) continue;
                    out.push(asm([elig[i], elig[j], elig[k]]));
                }
            }
        }
    }
    return { combos: out, raw: (elig.length ** 3), error: null };
}

// ---------- B4 多样性 ----------
// 从已评估的候选队里挑 K 个，限制同一只怪出现次数（否则 B&B 会被一只超强个体卡死）
// minDistinct：要求选出的候选至少覆盖这么多个不同个体。**这是 B3 能求解的硬前提** ——
//   实测 pool 14 / keep 24 / maxPerMon 6 时，顶部候选仍全是「焰白 + 请假王 + 凤王」那一套，
//   覆盖不到 12 个个体，B&B 25 个节点就判不可行。所以先按覆盖度贪心补齐，再按值补量。
function diverseTopK(list, k, maxPerMon = 6, rawTopKeep = 6, minDistinct = 0) {
    const ranked = [...list].sort((a, b) => (ST.better(b.stats, a.stats) ? 1 : -1));
    const keysOf = r => r.team.filter(Boolean).map(keyOf);
    const distinctOf = arr => new Set(arr.flatMap(keysOf)).size;
    if (ranked.length <= k && distinctOf(ranked) >= minDistinct) return ranked;

    const chosen = [], seen = new Set(), use = new Map(), covered = new Set();
    const take = r => {
        chosen.push(r); seen.add(r);
        for (const key of keysOf(r)) { use.set(key, (use.get(key) || 0) + 1); covered.add(key); }
    };
    // ① 质量：前 rawTopKeep 直取
    for (let i = 0; i < Math.min(rawTopKeep, ranked.length, k); i++) take(ranked[i]);
    // ② 覆盖：每次挑「新增个体最多、其次值最高」的，直到覆盖够数
    while (covered.size < minDistinct && chosen.length < k) {
        let bestR = null, bestNew = 0;
        for (const r of ranked) {
            if (seen.has(r)) continue;
            if (!r.team.every(m => (use.get(keyOf(m)) || 0) < maxPerMon)) continue;
            const nw = keysOf(r).filter(key => !covered.has(key)).length;
            if (nw > bestNew) { bestNew = nw; bestR = r; }
        }
        if (!bestR) break;     // 候选里根本没有新个体可补
        take(bestR);
    }
    // ③ 补量：按值序，受 maxPerMon 约束
    for (const r of ranked) {
        if (chosen.length >= k) break;
        if (seen.has(r)) continue;
        if (r.team.every(m => (use.get(keyOf(m)) || 0) < maxPerMon)) take(r);
    }
    // ④ 兜底：还不够就无视限频
    for (const r of ranked) { if (chosen.length >= k) break; if (!seen.has(r)) take(r); }
    return chosen.sort((a, b) => (ST.better(b.stats, a.stats) ? 1 : -1));
}

// ---------- B3 精确分支定界 ----------
// slotLists: [{ label, candidates: [{team, stats}] }]
// 目标：max ∑ over150，平手看 ∑ median、∑ mean；硬约束：跨槽个体键不重复
function solveDisjoint(slotLists, maxNodes = 400000) {
    const m = slotLists.length;
    if (!m) return { feasible: true, totalOver150: 0, assignments: [], nodes: 0 };

    const prep = slotLists.map((s, i) => ({
        ...s, i,
        cands: [...(s.candidates || [])]
            .filter(c => c && c.team)
            .map(c => ({
                ...c,
                over150: c.stats.over150 || 0,
                median: c.stats.median || 0,
                mean: c.stats.mean || 0,
                keys: c.team.filter(Boolean).map(keyOf),
            }))
            .sort((a, b) => b.over150 - a.over150 || b.median - a.median || b.mean - a.mean),
    }));
    for (const s of prep) {
        if (!s.cands.length) return { feasible: false, reason: `「${s.label || s.themeKey}」没有可用候选队`, assignments: [], nodes: 0 };
    }

    // most-constrained-first
    const ord = [...prep].sort((a, b) => a.cands.length - b.cands.length);
    const suffixOver = new Array(m + 1).fill(0), suffixMed = new Array(m + 1).fill(0);
    for (let i = m - 1; i >= 0; i--) {
        suffixOver[i] = suffixOver[i + 1] + ord[i].cands[0].over150;
        suffixMed[i] = suffixMed[i + 1] + ord[i].cands[0].median;
    }

    const used = new Set();
    const pick = new Array(m).fill(null);
    let best = null, bestOver = -1, bestMed = -1, bestMean = -1, nodes = 0, truncated = false;

    function dfs(idx, accOver, accMed, accMean) {
        if (truncated) return;
        if (++nodes > maxNodes) { truncated = true; return; }
        if (idx === m) {
            const better = accOver > bestOver + 1e-9
                || (Math.abs(accOver - bestOver) <= 1e-9 && accMed > bestMed + 1e-9)
                || (Math.abs(accOver - bestOver) <= 1e-9 && Math.abs(accMed - bestMed) <= 1e-9 && accMean > bestMean + 1e-9);
            if (better) { bestOver = accOver; bestMed = accMed; bestMean = accMean; best = [...pick]; }
            return;
        }
        if (best) {
            const maxOver = accOver + suffixOver[idx];
            if (maxOver < bestOver - 1e-9) return;
            if (Math.abs(maxOver - bestOver) <= 1e-9 && accMed + suffixMed[idx] < bestMed - 1e-9) return;
        }
        for (const c of ord[idx].cands) {
            if (c.keys.some(k => used.has(k))) continue;
            for (const k of c.keys) used.add(k);
            pick[idx] = c;
            dfs(idx + 1, accOver + c.over150, accMed + c.median, accMean + c.mean);
            pick[idx] = null;
            for (const k of c.keys) used.delete(k);
        }
    }
    dfs(0, 0, 0, 0);

    if (!best) {
        return {
            feasible: false, nodes, truncated,
            reason: `候选不足以凑齐 ${m} 支互不重复的队伍（需 ${m * 3} 个不同个体）`,
            assignments: [],
        };
    }
    const assignments = new Array(m);
    for (let i = 0; i < m; i++) {
        const meta = ord[i], c = best[i];
        assignments[meta.i] = {
            label: meta.label, themeKey: meta.themeKey, startFloor: meta.startFloor,
            team: c.team, stats: c.stats, over150: c.over150,
        };
    }
    return {
        feasible: true, nodes, truncated,
        totalOver150: +bestOver.toFixed(1),
        totalMedian: +bestMed.toFixed(1),
        totalMean: +bestMean.toFixed(2),
        assignments,
    };
}

module.exports = { keyOf, collectLocked, groupSlots, lockedCombos, diverseTopK, solveDisjoint };
