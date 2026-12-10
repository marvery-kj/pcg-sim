// LevelDB .ldb(SSTable) 读取：snappy 解压 + data block 扫描
// 只为一个目的：游戏关闭后 .log 被 compact 掉时，仍能从 .ldb 里挖出 localStorage 的存档值
'use strict';

// ---------- snappy 解码 ----------
// 格式：varint(未压缩长度) + 一串 tag
function snappyDecode(src) {
  let i = 0;
  let ulen = 0, shift = 0;
  while (i < src.length) {
    const b = src[i++];
    ulen |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
  }
  const out = Buffer.alloc(ulen);
  let o = 0;
  while (i < src.length && o < ulen) {
    const tag = src[i++];
    const type = tag & 3;
    if (type === 0) { // literal
      let len = (tag >> 2) + 1;
      if (len > 60) {
        const extra = len - 60; // 1..4 字节长度
        len = 0;
        for (let k = 0; k < extra; k++) len |= src[i++] << (8 * k);
        len = len >>> 0;
        len += 1;
      }
      for (let k = 0; k < len && o < ulen; k++) out[o++] = src[i++];
    } else { // copy
      let len, offset;
      if (type === 1) {
        len = ((tag >> 2) & 7) + 4;
        offset = ((tag >> 5) << 8) | src[i++];
      } else if (type === 2) {
        len = (tag >> 2) + 1;
        offset = src[i++] | (src[i++] << 8);
      } else {
        len = (tag >> 2) + 1;
        offset = (src[i++] | (src[i++] << 8) | (src[i++] << 16) | (src[i++] << 24)) >>> 0;
      }
      if (offset <= 0 || offset > o) break;
      for (let k = 0; k < len && o < ulen; k++) { out[o] = out[o - offset]; o++; }
    }
  }
  return out.subarray(0, o);
}

// ---------- varint ----------
function varint(buf, i) {
  let r = 0, shift = 0;
  while (i < buf.length) {
    const b = buf[i++];
    r += (b & 0x7f) * Math.pow(2, shift);
    if (!(b & 0x80)) return [r, i];
    shift += 7;
    if (shift > 63) break;
  }
  return [null, i];
}

// ---------- block 解压 ----------
// LevelDB 的 BlockHandle.size 只是数据长度；磁盘上还要 5 字节 trailer（1 字节压缩类型 + 4 字节 crc）
function blockData(buf, offset, size) {
  const raw = buf.subarray(offset, offset + size + 5);
  if (raw.length < size + 1) return null;
  const type = raw[size];
  if (type === 0) return raw.subarray(0, size);                 // 未压缩
  if (type === 1) return snappyDecode(raw.subarray(0, size));   // snappy
  return null; // 其它压缩（本游戏不会用）
}

// ---------- 遍历 block 内的 entry ----------
function* entries(block) {
  const numRestarts = block.readUInt32LE(block.length - 4);
  const end = block.length - 4 - numRestarts * 4;
  let i = 0;
  let key = Buffer.alloc(0);
  while (i < end) {
    let shared, nonShared, vlen;
    [shared, i] = varint(block, i);
    [nonShared, i] = varint(block, i);
    [vlen, i] = varint(block, i);
    if (shared == null || nonShared == null || vlen == null) return;
    const keyDelta = block.subarray(i, i + nonShared); i += nonShared;
    const value = block.subarray(i, i + vlen); i += vlen;
    key = Buffer.concat([key.subarray(0, shared), keyDelta]);
    yield { key, value };
  }
}

// ---------- 读一个 .ldb ----------
function readLdb(file, needle) {
  const buf = require('fs').readFileSync(file);
  if (buf.length < 48) return [];
  const magic = buf.subarray(buf.length - 8);
  // LevelDB table magic: 0xdb4775248b80fb57 (LE)
  if (magic.readUInt32LE(0) !== 0x8b80fb57 || magic.readUInt32LE(4) !== 0xdb477524) return [];

  // footer: metaindex handle + index handle + padding
  let i = buf.length - 48;
  const [metaOff, i1] = varint(buf, i);
  const [metaSize, i2] = varint(buf, i1);
  const [idxOff, i3] = varint(buf, i2);
  const [idxSize, i4] = varint(buf, i3);
  if (idxOff == null || idxSize == null) return [];

  const index = blockData(buf, idxOff, idxSize);
  if (!index) return [];

  const out = [];
  for (const { value } of entries(index)) {
    let p = 0;
    const [off, p1] = varint(value, p);
    const [size, p2] = varint(value, p1);
    if (off == null || size == null) continue;
    const block = blockData(buf, off, size);
    if (!block) continue;
    for (const e of entries(block)) {
      if (e.key.includes(needle)) out.push({ key: e.key, value: e.value });
    }
  }
  return out;
}

module.exports = { readLdb, snappyDecode, blockData, entries, varint };
