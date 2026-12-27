/* 拾课本 · Pages 展示页 —— 纯静态在线书目浏览(无后端) · rev3 */
'use strict';
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const ENTRY = 'https://basic.smartedu.cn/tchMaterial/detail?contentType=assets_document&contentId=';
  const CDN = ['https://r1-ndr.ykt.cbern.com.cn', 'https://r2-ndr.ykt.cbern.com.cn', 'https://r3-ndr.ykt.cbern.com.cn'];
  let CAT = null, rows = [], shown = 0;
  const CHUNK = 24;

  function clean(n) {
    let s = String(n || '').replace(/\s+/g, ' ').trim();
    s = s.replace(/^（[^）]*修订[^）]*）\s*/, '').replace(/^\([^)]*修订[^)]*\)\s*/, '');
    return s.replace(/^(义务教育教科书|普通高中教科书|普通高中课程标准实验教科书|义务教育课程标准实验教科书|教科书)\s*[·•]?\s*/, '').trim() || String(n || '').trim();
  }
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(t._tm); t._tm = setTimeout(() => { t.hidden = true; }, 3400);
  }
  function coverSrc(u, id) {
    if (u) return u;
    return CDN[Math.abs(hash(id)) % 3] + '/edu_product/esp/assets/' + id + '.pkg/ebook_mapping.txt'; // 兜底不会展示, 仅占位
  }
  function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  function rotate(im) {
    if (im.dataset.rot) { im.style.visibility = 'hidden'; return; }
    im.dataset.rot = '1';
    const m = im.src.match(/https:\/\/(r\d)-ndr\.ykt\.cbern\.com\.cn/);
    if (!m) { im.style.visibility = 'hidden'; return; }
    const nxt = ({ '1': '2', '2': '3', '3': '1' })[m[1]] || '1';
    im.src = im.src.replace('//r' + m[1] + '-ndr.', '//r' + nxt + '-ndr.');
  }

  function filter(q) {
    const toks = q.toLowerCase().split(/[\s·•,，、]+/).map(s => s.trim()).filter(Boolean);
    if (!toks.length) return CAT.rows.slice(0, 400);
    const sc = (r) => {
      const hay = [r.n, r.s, r.v, r.p, r.g, r.id].join(' ').toLowerCase();
      let s = 0;
      for (const t of toks) {
        if (!hay.includes(t)) return -1;
        if (r.n.toLowerCase().includes(t)) s += 4;
        if (r.s.toLowerCase().includes(t)) s += 3;
      }
      return s;
    };
    return CAT.rows.map(r => ({ r, s: sc(r) })).filter(x => x.s >= 0)
      .sort((a, b) => {
        if (b.s !== a.s) return b.s - a.s;
        const pr = (x) => (x.r.p === '小学' ? 0 : x.r.p === '初中' ? 1 : x.r.p === '高中' ? 2 : 9);
        if (pr(a.r) !== pr(b.r)) return pr(a.r) - pr(b.r);
        const cn = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
        const gk = (x) => { const m = String(x.r.g || '').match(/[一二三四五六七八九]/); return m ? cn[m[0]] : 99; };
        if (gk(a.r) !== gk(b.r)) return gk(a.r) - gk(b.r);
        const tk = (x) => String(x.r.n || '').includes('上册') ? 0 : String(x.r.n || '').includes('下册') ? 1 : 2;
        return tk(a.r) - tk(b.r) || a.r.n.localeCompare(b.r.n, 'zh');
      })
      .map(x => x.r);
  }

  function card(r) {
    const a = document.createElement('a');
    a.className = 'bk';
    a.href = ENTRY + encodeURIComponent(r.id) + '&catalogType=tchMaterial&subCatalog=tchMaterial';
    a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.title = '在智慧中小学官网打开「' + clean(r.n) + '」';
    const cv = document.createElement('span'); cv.className = 'cv';
    if (r.c) {
      const im = document.createElement('img');
      im.loading = 'lazy'; im.decoding = 'async'; im.referrerPolicy = 'no-referrer';
      im.alt = ''; im.src = r.c;
      im.addEventListener('error', () => rotate(im));
      cv.appendChild(im);
    }
    const ov = document.createElement('span'); ov.className = 'ov';
    ov.textContent = '在官网打开预览';
    cv.appendChild(ov);
    const cap = document.createElement('span'); cap.className = 'cap';
    const b = document.createElement('b'); b.textContent = clean(r.n);
    const sm = document.createElement('small');
    sm.textContent = [r.p, r.v && r.v !== '全部' ? r.v : '', r.s, r.g].filter(Boolean).join(' · ');
    cap.append(b, sm);
    a.append(cv, cap);
    return a;
  }

  function render() {
    const grid = $('#grid');
    grid.innerHTML = '';
    shown = 0;
    $('#demoCount').innerHTML = '共 <b>' + rows.length + '</b> 本' + (rows.length > 400 ? '（展示前 400 本，可缩小关键词）' : '');
    $('#demoEmpty').hidden = rows.length > 0;
    append();
    $('#btnMore').hidden = shown >= rows.length;
  }
  function append() {
    const frag = document.createDocumentFragment();
    for (const r of rows.slice(shown, shown + CHUNK)) frag.appendChild(card(r));
    shown = Math.min(rows.length, shown + CHUNK);
    $('#grid').appendChild(frag);
    $('#btnMore').hidden = shown >= rows.length;
    $('#btnMore').textContent = '再看一些 · 还剩 ' + (rows.length - shown) + ' 本';
  }

  function search(q) {
    if (!CAT) return;
    rows = filter(q || '');
    render();
  }

  async function init() {
    // 顶栏滚动线
    window.addEventListener('scroll', () => {
      $('.top').classList.toggle('scrolled', window.scrollY > 6);
    }, { passive: true });

    $('#demoForm').addEventListener('submit', (e) => { e.preventDefault(); search($('#demoQ').value); });
    $$('.dchip').forEach(b => b.addEventListener('click', () => {
      $('#demoQ').value = b.dataset.q; search(b.dataset.q);
    }));
    $('#btnMore').addEventListener('click', append);
    $$('#btnDemo, #btnNavDemo').forEach(b => b.addEventListener('click', () => {
      $('#demo').scrollIntoView({ behavior: 'smooth' });
      setTimeout(() => $('#demoQ').focus(), 420);
    }));

    try {
      const r = await fetch('catalog.json');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      CAT = await r.json();
      $('#libMeta').textContent = '已收录 ' + CAT.c + ' 本 · 书单版本 ' + CAT.v;
      search('');
    } catch (e) {
      $('#demoEmpty').hidden = false;
      $('#demoEmpty').textContent = '书目加载失败：' + e.message;
    }
  }
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
})();
