// 直接读 PokeCatch 的 LevelDB（localStorage）拿存档，不启动任何浏览器
// 支持：Electron 客户端数据目录、Chrome profile、Edge profile
// 用法：
//   node read-save.js                      → 自动探测常见路径，按最长一份存档输出摘要
//   node read-save.js <目录> [--out x.json]
'use strict';
const fs = require('fs');
const path = require('path');

const KEY_TAIL = 'gachamon-save-v1';
const { readLdb } = require('./ldb.js');

// ---------- LevelDB .log（WAL）解析 ----------
function parseLog(buf) {
  const out = [];
  const BLOCK = 32768;
  let pos = 0;
  let pending = null; // 跨块的逻辑记录
  while (pos + 7 <= buf.length) {
    const blockLeft = BLOCK - (pos % BLOCK);
    const headerSize = 7;
    let off = pos;
    if (blockLeft < headerSize) { pos += blockLeft; continue; } // 块尾填充
    const len = buf.readUInt16LE(off + 4);
    const type = buf[off + 6];
    if (type === 0 || len === 0) { pos += headerSize; continue; } // 预分配/零填充
    if (off + headerSize + len > buf.length) break;
    const data = buf.subarray(off + headerSize, off + headerSize + len);
    pos = off + headerSize + len;

    if (type === 1) { // FULL
      out.push(Buffer.from(data));
    } else if (type === 2) { // FIRST
      pending = Buffer.from(data);
    } else if (type === 3) { // MIDDLE
      if (pending) pending = Buffer.concat([pending, data]);
    } else if (type === 4) { // LAST
      if (pending) { out.push(Buffer.concat([pending, data])); pending = null; }
    }
  }
  return out;
}

// ---------- WriteBatch 解析 ----------
function readVarint(buf, i) {
  let result = 0, shift = 0;
  while (i < buf.length) {
    const b = buf[i++];
    result += (b & 0x7f) * Math.pow(2, shift);
    if (!(b & 0x80)) return [result, i];
    shift += 7;
  }
  return [null, i];
}

// localStorage 的 value 编码：首字节 0=UTF-16LE, 1=Latin1
function decodeLsValue(v) {
  if (!v.length) return null;
  const tag = v[0];
  const body = v.subarray(1);
  if (tag === 0) return body.toString('utf16le');
  if (tag === 1) return body.toString('latin1');
  return body.toString('utf8');
}

function scanBatches(logBuf) {
  const found = [];
  for (const rec of parseLog(logBuf)) {
    if (rec.length < 12) continue;
    const count = rec.readUInt32LE(8);
    if (count <= 0 || count > 1e5) continue;
    let i = 12;
    for (let n = 0; n < count && i < rec.length; n++) {
      const tag = rec[i++];
      let klen; [klen, i] = readVarint(rec, i);
      if (klen == null || i + klen > rec.length) break;
      const key = rec.subarray(i, i + klen); i += klen;
      if (tag === 0) continue; // 删除
      let vlen; [vlen, i] = readVarint(rec, i);
      if (vlen == null || i + vlen > rec.length) break;
      const val = rec.subarray(i, i + vlen); i += vlen;
      const ks = key.toString('latin1');
      if (ks.includes(KEY_TAIL)) found.push({ key: ks, keyBuf: Buffer.from(key), val, seq: Number(rec.readBigUInt64LE(0)) });
    }
  }
  return found;
}

// ---------- 从目录里取最新存档 ----------
function loadFromDir(dir) {
  const lsDirs = [];
  const direct = path.join(dir, 'Local Storage', 'leveldb');
  if (fs.existsSync(direct)) lsDirs.push(direct);
  const maybe = path.join(dir, 'leveldb');
  if (fs.existsSync(maybe)) lsDirs.push(maybe);
  if (!lsDirs.length) return null;

  for (const ls of lsDirs) {
    const files = fs.readdirSync(ls).filter(f => /\.(log|ldb)$/.test(f));
    const hits = [];
    const ldbHits = [];
    const needle = Buffer.from(KEY_TAIL, 'latin1');
    for (const f of files) {
      const full = path.join(ls, f);
      if (f.endsWith('.log')) {
        const buf = fs.readFileSync(full);
        for (const h of scanBatches(buf)) hits.push({ file: f, ...h, size: h.val.length });
      } else if (/\.ldb$/.test(f)) {
        try {
          const mtime = fs.statSync(full).mtimeMs;
          for (const h of readLdb(full, needle)) {
            ldbHits.push({ file: f, val: h.value, seq: mtime, size: h.value.length });
          }
        } catch (e) { /* 单个 ldb 损坏不影响其它 */ }
      }
    }
    // .log 里有写入就用 .log（最新）；否则退回 .ldb（按文件修改时间取最新）
    const logUsable = hits.filter(h => h.val && h.val.length).sort((a, b) => (b.seq - a.seq) || (b.val.length - a.val.length));
    const usable = logUsable.length ? logUsable
      : ldbHits.filter(h => h.val && h.val.length).sort((a, b) => b.seq - a.seq);
    if (!usable.length) continue;
    const best = usable[0];
    const text = decodeLsValue(best.val);
    let updatedAt = 0;
    try { updatedAt = JSON.parse(text).updatedAt || 0; } catch (e) { /* 内容坏了也照样返回，交由上层判断 */ }
    return { text, file: best.file, bytes: best.val.length, dir: ls, total: usable.length, seq: best.seq, updatedAt,
      keyBuf: best.keyBuf || null, from: usable === logUsable ? 'log' : 'ldb' };
  }
  return null;
}

// ---------- 常见路径探测（只扫浏览器 profile） ----------
function candidates() {
  const out = [];
  const base = process.env.LOCALAPPDATA || '';
  if (!base) return out;
  const roots = [
    path.join(base, 'Google', 'Chrome', 'User Data'),
    path.join(base, 'Microsoft', 'Edge', 'User Data'),
    path.join(base, 'BraveSoftware', 'Brave-Browser', 'User Data'),
  ];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try { entries = fs.readdirSync(root); } catch (e) { continue; }
    for (const d of entries) {
      if (d !== 'Default' && !/^Profile \d+$/.test(d)) continue;
      const p = path.join(root, d);
      if (fs.existsSync(path.join(p, 'Local Storage'))) out.push(p);
    }
  }
  return out;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 ? args[outIdx + 1] : null;
  const dirs = args.filter((a, i) => !a.startsWith('--') && i !== outIdx + 1);

  const list = dirs.length ? dirs : candidates();
  let best = null, bestAt = -1, where = null;
  for (const d of list) {
    const r = loadFromDir(d);
    if (!r) continue;
    const at = r.updatedAt || r.seq || 0;
    const ts = at ? new Date(at).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }) : '?';
    console.log(`[scan] ${d} → ${r.file} ${r.bytes}B (${r.total} 条命中, 存档时间 ${ts})`);
    if (at > bestAt) { bestAt = at; best = r.text; where = r; }
  }
  if (!best) { console.log('未找到存档（检查路径）'); process.exit(1); }
  let save;
  try { save = JSON.parse(best); } catch (e) { console.log('解析失败：' + e.message); process.exit(1); }
  console.log(`\n存档来源：${where.dir}\\${where.file}`);
  console.log(`训练师：${save.trainer?.name} | 宝可梦 ${save.mons?.length} | 图鉴 ${Object.keys(save.dex || {}).length} | 更新 ${save.updatedAt}`);
  if (outPath) {
    fs.writeFileSync(outPath, JSON.stringify(save, null, 1));
    console.log('已写出 → ' + outPath);
  }
}

module.exports = { loadFromDir, candidates, parseLog, scanBatches, decodeLsValue };
