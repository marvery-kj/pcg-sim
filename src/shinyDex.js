// 闪光（异色）面板加成：按**地区异色图鉴完成度**分档，不是固定 +10%
//
// 规则（游戏 UI 原文 + bundle `le()` / `Ea()`）：
//   「关都异色图鉴：30% → 你的关都异色宝可梦能力 +6%。异色图鉴每完成 10%，能力 +2%，最多 +20%。
//     异色宝可梦得到过一次就永远算数。传说、幻之宝可梦和任务宝可梦不计入。」
//
// 实现对照（bundle app.bd2af65dff）：
//   SHINY_DEX = { ON:true, MAX:0.2, STEPS:10 }
//   all   = 该地区 dex 里 **非 legendary / 非 mythical / 非 ONLINE_TRADE.QUEST** 的图鉴数（分母）
//   n     = 其中「曾经拥有过闪光」的物种数（`S.dex[id].shiny`，任一形态算原种）
//   step  = min(STEPS, floor(n × STEPS / all))
//   bonus = step × (MAX / STEPS)        ← 每 10% 给 2%，最多 20%
//   Ea(g) = g.shiny ? (ON && 已拥有 ? le(region).bonus : SHINY_STAT_BONUS) : 0
//
// ⚠️ 实测差异（本档存档）：关都 23% → **+4%**；城都/丰缘/神奥/合众 6~10% → **0%**。
//    旧模型一律 +10% ⇒ 关都高估 1.5 倍，其余地区白送 10%。
'use strict';
const TD = require('./tabledata.js');
const T = TD.read('tables');
const C = T.CONFIG;

const SH = C.SHINY_DEX || { ON: true, MAX: 0.2, STEPS: 10 };
const STEPS = SH.STEPS || 10;
const MAX = SH.MAX ?? 0.2;
const QUEST = new Set(((C.ONLINE_TRADE && C.ONLINE_TRADE.QUEST) || []).map(Number));

// 游戏 STORY.REGIONS 的 dex 区间（固定常量，出新地区才会变）
const REGION_DEX = {
    kanto: [1, 151], johto: [152, 251], hoenn: [252, 386],
    sinnoh: [387, 493], unova: [494, 649], kalos: [650, 721],
};

const BY_ID = new Map(T.POKEDEX.map(p => [p.id, p]));

// 形态 → 原种（用于「任一形态闪了算这个物种」）
let FORM_BASE = null;
try {
    const FORMS = TD.read('forms', { required: false }) || [];
    FORM_BASE = new Map(FORMS.filter(f => f.base != null).map(f => [f.id, f.base]));
} catch (e) { FORM_BASE = new Map(); }

const denomCache = new Map();
function denomOf(region) {
    if (denomCache.has(region)) return denomCache.get(region);
    const r = REGION_DEX[region];
    if (!r) return 0;
    let n = 0;
    for (let id = r[0]; id <= r[1]; id++) {
        const p = BY_ID.get(id);
        if (!p || p.legendary || p.mythical || QUEST.has(id)) continue;
        n++;
    }
    denomCache.set(region, n);
    return n;
}

const speciesOfId = id => (FORM_BASE && FORM_BASE.get(id)) || id;
const regionOfId = id => {
    const sp = speciesOfId(id);
    for (const [k, [lo, hi]] of Object.entries(REGION_DEX)) if (sp >= lo && sp <= hi) return k;
    return null;
};

// 该物种是否「曾经拿到过闪光」（任一形态算数）
function isShinyOwned(dex, id) {
    const sp = speciesOfId(id);
    if (dex[sp] && dex[sp].shiny) return true;
    if (id !== sp && dex[id] && dex[id].shiny) return true;
    if (FORM_BASE) for (const [fid, base] of FORM_BASE) if (base === sp && dex[fid] && dex[fid].shiny) return true;
    return false;
}

// 某地区的加成（0 ~ MAX）
function bonusOf(region, save) {
    if (!SH.ON) return 0;
    const all = denomOf(region);
    if (!all) return 0;
    const dex = (save && save.dex) || {};
    const r = REGION_DEX[region];
    let n = 0;
    for (let id = r[0]; id <= r[1]; id++) {
        const p = BY_ID.get(id);
        if (!p || p.legendary || p.mythical || QUEST.has(id)) continue;
        if (isShinyOwned(dex, id)) n++;
    }
    const step = Math.min(STEPS, Math.floor((n * STEPS) / all));
    return +(step * (MAX / STEPS)).toFixed(4);
}

// 某只 mon 的加成：按它所在的地区算
function bonusFor(save, id) {
    const rk = regionOfId(id);
    return rk ? bonusOf(rk, save) : 0;
}

// 全地区表（诊断/UI 用）
function table(save) {
    const out = {};
    for (const k of Object.keys(REGION_DEX)) {
        const all = denomOf(k);
        const dex = (save && save.dex) || {};
        const r = REGION_DEX[k];
        let n = 0;
        for (let id = r[0]; id <= r[1]; id++) {
            const p = BY_ID.get(id);
            if (!p || p.legendary || p.mythical || QUEST.has(id)) continue;
            if (isShinyOwned(dex, id)) n++;
        }
        out[k] = { all, shiny: n, pct: all ? +(n / all * 100).toFixed(1) : 0, bonus: bonusOf(k, save) };
    }
    return out;
}

// 给一队 mon 打上 shinyBonus（只改闪光的那几只；不闪的不动）
function annotate(save, mons) {
    for (const m of mons || []) {
        if (!m || !m.shiny) continue;
        if (m.shinyBonus == null) m.shinyBonus = bonusFor(save, m.id);
    }
    return mons;
}

module.exports = { bonusOf, bonusFor, table, annotate, regionOfId, isShinyOwned, REGION_DEX, SH };
