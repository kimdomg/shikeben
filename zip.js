/* ============================================================
 * zip.js —— 零依赖内存 ZIP 生成器(Store 模式, UTF-8 文件名)
 * 客户端直接把多本 PDF 合成一个 .zip 下载, 不给服务器增加任何依赖
 * 用法: const blob = await makeZip([{ name: '语文一年级上册.pdf', data: ArrayBuffer }, ...]);
 * ============================================================ */
'use strict';

async function makeZip(files) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const u16 = (n) => [n & 255, (n >> 8) & 255];
  const u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  const concat = (...arrs) => {
    let total = 0;
    for (const a of arrs) total += a.length;
    const out = new Uint8Array(total);
    let p = 0;
    for (const a of arrs) { out.set(a, p); p += a.length; }
    return out;
  };
  const dosTime = (d) => ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
  const dosDate = (d) => (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  const now = new Date();
  const tm = u16(dosTime(now)), dt = u16(dosDate(now));

  for (const f of files) {
    const name = enc.encode(f.name);
    const src = f.data instanceof Blob ? await f.data.arrayBuffer() : f.data;
    const data = src instanceof Uint8Array ? src : new Uint8Array(src);
    const crc = crc32(data);
    const size = data.length;

    // 本地文件头 (30 + name)
    const lh = concat(
      u32(0x04034b50), u16(20), u16(0x0800), // version 2.0, UTF-8 flag
      u16(0), tm, dt,
      u32(crc), u32(size), u32(size),
      u16(name.length), u16(0), name
    );
    chunks.push(lh, data);

    // 中央目录头 (46 + name)
    const ch = concat(
      u32(0x02014b50), u16(20), u16(20), u16(0x0800),
      u16(0), tm, dt,
      u32(crc), u32(size), u32(size),
      u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0),
      u32(offset), name
    );
    central.push(ch);
    offset += lh.length + size;
  }

  let csize = 0;
  for (const c of central) csize += c.length;
  const end = concat(
    u32(0x06054b50), u16(0), u16(0),
    u16(files.length), u16(files.length),
    u32(csize), u32(offset), u16(0)
  );
  return new Blob([...chunks, ...central, end], { type: 'application/zip' });
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
