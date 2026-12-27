// 重建网页版书目索引 catalog.json
// 数据源:
//   1) smartedu-booklist 社区书单(教材名称/学段/学科/版本/年级/contentId)—— 本地 _catalog 缓存或 jsdelivr
//   2) 平台书目分片 part_100..103.json —— 用于给每本书附加封面图字段 "c"(预览第 1 页)
// 用法: node rebuild_catalog.js [--fetch]   (--fetch 强制重新联网拉全部数据)
'use strict';
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const LOCAL = path.join(HERE, '..', '_catalog');
const PARTS_DIR = path.join(LOCAL, 'parts');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';

const PERIOD_LABELS = {
  'primary.json': '小学', 'junior.json': '初中', 'senior.json': '高中',
  'primary54.json': '小学(五四学制)', 'junior54.json': '初中(五四学制)',
  'special.json': '特殊教育',
};

function walk(node, ctx, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.books)) {
    for (const b of node.books) {
      if (!b || !b.content_id) continue;
      const e = {
        p: ctx.p, s: ctx.s, v: ctx.v,
        g: ctx.g || (node.name && node.name !== '全部' ? String(node.name) : ''),
        n: b.name || b.content_id, id: b.content_id,
      };
      if (b.path && !/Failed to fetch/.test(b.path)) e.u = b.path;
      out.push(e);
    }
  }
  for (const k of ['subjects', 'versions', 'grades', 'volumes', 'categories', 'periods']) {
    if (!Array.isArray(node[k])) continue;
    for (const child of node[k]) {
      if (!child || typeof child !== 'object') continue;
      if (child.name === undefined && child.tag_name !== undefined) child.name = child.tag_name;
      const c = { p: ctx.p, s: ctx.s, v: ctx.v, g: ctx.g };
      if (k === 'subjects' || k === 'categories') { if (!c.s) c.s = child.name; }
      else if (k === 'versions') { if (!c.v) c.v = child.name; }
      else if (k === 'grades' || k === 'periods' || k === 'volumes') { if (!c.g) c.g = child.name; }
      walk(child, c, out);
    }
  }
}

async function fetchJson(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://basic.smartedu.cn/' } });
      if (r.ok) return await r.json();
      last = new Error('HTTP ' + r.status);
    } catch (e) { last = e; }
    await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
  }
  throw last || new Error('fetch fail ' + url);
}

// 封面地图 id -> 预览第1页 URL
async function loadCoverMap(force) {
  const map = {};
  fs.mkdirSync(PARTS_DIR, { recursive: true });
  let hadError = false;
  for (const n of ['100', '101', '102', '103']) {
    const cache = path.join(PARTS_DIR, 'part_' + n + '.json');
    let data = null;
    if (!force && fs.existsSync(cache)) {
      try { data = JSON.parse(fs.readFileSync(cache, 'utf8')); } catch (e) { data = null; }
    }
    if (!data) {
      try {
        data = await fetchJson('https://s-file-1.ykt.cbern.com.cn/zxx/ndrs/resources/tch_material/part_' + n + '.json');
        fs.writeFileSync(cache, JSON.stringify(data));
        console.log('下载平台分片 part_' + n + '.json 完成');
      } catch (e) {
        hadError = true;
        console.log('跳过 part_' + n + ': ' + e.message);
        continue;
      }
    }
    if (!Array.isArray(data)) { hadError = true; continue; }
    for (const it of data) {
      if (!it || typeof it !== 'object') continue;
      const cp = it.custom_properties;
      if (!cp || typeof cp !== 'object') continue;
      let c = '';
      const prev = cp.preview;
      if (prev && typeof prev === 'object') {
        if (typeof prev.Slide1 === 'string') c = prev.Slide1;
        else { const f = Object.values(prev).find((v) => typeof v === 'string' && /\.jpe?g$/i.test(v)); if (f) c = f; }
      }
      if (!c && Array.isArray(cp.thumbnails) && typeof cp.thumbnails[0] === 'string') c = cp.thumbnails[0];
      if (c) map[String(it.id)] = c;
    }
    console.log('part_' + n + ' 封面命中累计:', Object.keys(map).length);
  }
  return { map, hadError };
}

(async () => {
  const useFetch = process.argv.includes('--fetch');
  const rows = [];
  let lastVer = null;
  for (const [file, pl] of Object.entries(PERIOD_LABELS)) {
    let j;
    const local = path.join(LOCAL, file);
    if (!useFetch && fs.existsSync(local)) {
      j = JSON.parse(fs.readFileSync(local, 'utf8'));
    } else {
      j = await fetchJson('https://cdn.jsdelivr.net/gh/xuanxuan1231/smartedu-booklist@main/' + file);
      fs.writeFileSync(local, JSON.stringify(j));
    }
    if (!lastVer && j.version) lastVer = j.version;
    walk({ subjects: j.subjects || j.categories || [] }, { p: pl }, rows);
  }
  const { map, hadError } = await loadCoverMap(useFetch);
  let withC = 0;
  for (const r of rows) {
    const c = map[r.id];
    if (c) { r.c = c; withC++; }
  }
  const out = { v: lastVer || 'unknown', c: rows.length, rows };
  const fp = path.join(HERE, 'catalog.json');
  fs.writeFileSync(fp, JSON.stringify(out));
  console.log('catalog.json:', fs.statSync(fp).size, 'bytes |', rows.length, 'rows | 封面', withC,
    '本(' + (rows.length ? Math.round((withC / rows.length) * 100) : 0) + '%)',
    hadError ? '| 警告: 部分分片缺失, 封面不全' : '');
})();
