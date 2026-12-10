// 提取各地区宝可梦联盟（四天王 + 冠军）的成员、属性与队伍 → src/league.json
// 做法：从 STORY.CHAPTERS 文本里按章节切分，不做 JS 求值（该对象里引用了外部变量）
'use strict';
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', '_pokecatch', 'bundle', 'app.js'), 'utf8');

// ---------- 取出 CHAPTERS 数组原文 ----------
const at = src.indexOf('CHAPTERS:[');
if (at < 0) { console.error('CHAPTERS 未找到'); process.exit(1); }
let i = at + 'CHAPTERS:'.length, depth = 0, start = i;
while (i < src.length) {
  const c = src[i];
  if (c === '"' || c === "'" || c === '`') {
    const q = c; i++;
    while (i < src.length) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === q) break; i++; }
    i++; continue;
  }
  if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
  if (c === '[') depth++;
  else if (c === ']') { depth--; if (depth === 0) break; }
  i++;
}
const text = src.slice(start, i);
const body = text.slice(1, -1);

// 章节对象都以 {name:" 开头（step 都以 {kind: 开头），所以按 },{name:" 安全切分
const parts = body.split('},{name:"');
const chapters = [];

for (let k = 0; k < parts.length; k++) {
  let p = parts[k];
  if (k > 0) p = '{name:"' + p;
  if (k < parts.length - 1) p = p.replace(/\}$/, '');

  const name = (/name:"([^"]+)"/.exec(p) || [])[1] || '';
  const reg = (/\breg:"(\w+)"/.exec(p) || [])[1] || null;
  const isLeague = /league:!0/.test(p);
  const ace = (/[,{]ace:(\d+)/.exec(p) || [])[1];

  const gyms = [...p.matchAll(/\{kind:"gym"[^{}]*\}/g)].map(m => m[0]);
  const members = gyms.map(g => {
    // team:[[id,lv],...] —— 用切片而不是正则，避免转义
    let team = [];
    const ts = g.indexOf('team:[[');
    if (ts >= 0) {
      const te = g.indexOf(']]', ts);
      if (te > ts) {
        team = g.slice(ts + 7, te).split('],[').map(x => {
          const nums = x.split(',').map(n => +n.trim());
          return nums.length ? { id: nums[0], level: nums[1] } : null;
        }).filter(Boolean);
      }
    }
    return {
      leader: (/leader:"([^"]+)"/.exec(g) || [])[1] || null,
      sprite: (/sprite:"([^"]+)"/.exec(g) || [])[1] || null,
      type: (/type:"([^"]+)"/.exec(g) || [])[1] || null,
      champion: /champion:!0/.test(g),
      power: +((/power:([\d.]+)/.exec(g) || [])[1] || 1),
      team,
    };
  }).filter(m => m.type);

  chapters.push({ name, reg, isLeague, ace: ace ? +ace : null, members });
}

// 关都章节没有 reg 字段：按顺序继承前一个非空 reg
let prevReg = 'kanto';
for (const c of chapters) {
  if (c.reg) prevReg = c.reg;
  else c.reg = prevReg;
}

const leagues = chapters.filter(c => c.isLeague && c.members.length);
console.log('章节', chapters.length, '｜联盟章节', leagues.length);
for (const c of leagues) {
  console.log(' ', String(c.reg).padEnd(7), c.name.padEnd(22),
    c.members.map(m => (m.leader || '?') + '(' + m.type + ')' +
      (m.champion ? '★' : '') + '[' + m.team.length + '只 L' + (m.team[0] ? m.team[0].level : '?') + ' p' + m.power + ']').join(', '));
}

// 按地区汇总（保持顺序，取最强的那次——同一地区可能有占位章节）
const byReg = {};
for (const c of leagues) {
  if (!c.reg) continue;
  const v = byReg[c.reg] = byReg[c.reg] || { members: [], types: [], chapters: [] };
  for (const m of c.members) {
    v.members.push(m);
    if (!v.types.includes(m.type)) v.types.push(m.type);
  }
  v.chapters.push({ name: c.name, ace: c.ace });
}

console.log('\n按地区：');
for (const [reg, v] of Object.entries(byReg)) {
  console.log(' ', reg.padEnd(8), v.members.length + ' 人', '| 属性:', v.types.join(','),
    '| 首个对手队伍', v.members[0] && v.members[0].team.length, '只');
}

fs.writeFileSync(path.join(__dirname, '..', 'src', 'league.json'), JSON.stringify({ byReg }, null, 1));
console.log('\nwritten src/league.json', fs.statSync(path.join(__dirname, '..', 'src', 'league.json')).size, 'B');
