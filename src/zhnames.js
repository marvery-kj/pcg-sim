// 简中名解析（node 侧）：宝可梦 / 形态 / 主题 / 任意法文词条
// 三层来源：官方图鉴 zh.json（721 只）→ 形态表 forms.json + 官方平铺词条 zh-ui.json（3153 条）
'use strict';
const ZH = require('./zh.json');
const UI = require('./zh-ui.json');
const FORMS = require('./forms.json');
const TABLES = require('./tables.json');

const byId = new Map((FORMS || []).map(f => [f.id, f]));
// 官方词条里没单列的形态词：按官方术语统一（Méga=Méga-Évolution=超级）
const OVERRIDE = { 'Méga X': '超级X', 'Méga Y': '超级Y', 'Primo': '原始', 'Troizépi': '锯齿耳' };
const zhUI = s => (s == null ? s : (UI[s] || OVERRIDE[s] || s));

// 形态 id → 完整简中名（焰白酋雷姆 / 起源形态 这种）
function formName(id) {
  const f = byId.get(+id);
  if (!f) return null;
  const fz = zhUI(f.form);
  if (f.full) return fz;                        // 本身是完整名（焰白酋雷姆 / 暗黑酋雷姆）
  const base = ZH.pokemon[f.base] || (TABLES.POKEDEX || []).find(p => p.id === f.base)?.name || f.base;
  return `${base}（${fz}）`;
}

// id → 简中名（能翻就翻，翻不到给法文原名，绝不返回 undefined）
function mon(id) {
  if (ZH.pokemon && ZH.pokemon[id]) return ZH.pokemon[id];
  const fn = formName(id);
  if (fn) return fn;
  const dex = (TABLES.POKEDEX || []).find(p => p.id === +id);
  const raw = dex ? dex.name : String(id);
  return zhUI(raw);
}

// 主题 key → 简体中文（官方语言包的叫法：淹没洞窟那段叫「水淹」）
const THEME_FR = {};
for (const t of (TABLES.CONFIG?.UNDERGROUND?.THEMES || [])) THEME_FR[t.key] = t.name;
const THEME_ZH = {};
for (const [k, fr] of Object.entries(THEME_FR)) THEME_ZH[k] = zhUI(fr);

function theme(key) { return THEME_ZH[key] || key; }

// 带 R/闪 后缀的短标签
function tag(m) {
  return mon(m.id) + (m.rank ? '·R' + m.rank : '') + (m.shiny ? '·闪' : '');
}

module.exports = { mon, formName, theme, tag, zhUI, THEME_ZH, THEME_FR };
