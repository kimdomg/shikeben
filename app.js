/* ============================================================
 * 拾课本 · app.js
 * 模式: ① PHP 后端(index.php) —— 流式下载 + 进度 + 断点
 *       ② 静态降级(任何静态托管 / file://) —— 直链打开 CDN PDF
 * 下载体验: 单本 / 多选 / 整册 ZIP / 任务抽屉 / 本地已下载记录
 * ============================================================ */
'use strict';

(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const CDN = [
    'https://r1-ndr.ykt.cbern.com.cn',
    'https://r2-ndr.ykt.cbern.com.cn',
    'https://r3-ndr.ykt.cbern.com.cn',
    'https://r1-ndr-private.ykt.cbern.com.cn',
    'https://r2-ndr-private.ykt.cbern.com.cn',
    'https://r3-ndr-private.ykt.cbern.com.cn',
  ];
  const PERIOD_DOT = {
    '小学': 'var(--sage)', '初中': 'var(--sky)', '高中': 'var(--coral)',
    '小学(五四学制)': 'var(--lilac)', '初中(五四学制)': 'var(--gold)', '特殊教育': '#c49aa6',
  };
  const HINTS = [
    '语文 一年级 上册', '数学 人教版', '道德与法治 六年级 上册',
    '英语 PEP 三年级', '初中 物理 人教版', '高中 生物 必修',
  ];
  const SUBJ_ORDER = ['道德与法治', '语文', '数学', '英语', '历史', '地理', '科学', '物理', '化学',
    '生物学', '体育与健康', '音乐', '美术', '艺术', '信息科技', '信息技术', '劳动', '综合实践活动'];
  const LIB_PERIODS = ['小学', '初中'];
  const LIB_VER_RANK = ['统编版', '人教版', '北师大版', '苏教版', '冀教版', '青岛版', '西南大学版',
    '北京版', '沪教版', '湘教版', '教科版', '外研版', '译林版', '粤教版', '浙教版', '仁爱版', '鲁科版', '沪科版', '科粤版'];
  const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const CN_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  const HIST_KEY = 'shikeben.history.v1';
  const HIST_MAX = 120;

  const dir = location.pathname.replace(/\/[^/]*$/, '/');
  const pageFile = location.pathname.split('/').pop() || '';
  const phpFile = pageFile && /\.php$/i.test(pageFile) ? pageFile : (pageFile === '' ? 'index.php' : '');
  const apiUrl = (action, qs) => dir + (phpFile || 'index.php') + '?action=' + action + (qs || '');

  let CAT = null;
  let state = { q: '', period: '', shown: 0, viewRows: [], selected: new Set() };
  let serverMode = false;
  let libSubject = '';
  let drawerTab = 'queue';
  let history = loadHistory();

  /* ---------------- 工具 ---------------- */
  const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
  const pct = (p) => p + '%';
  function cleanName(n) {
    let s = String(n || '').replace(/\s+/g, ' ').trim();
    s = s.replace(/^（[^）]*修订[^）]*）\s*/, '').replace(/^\([^)]*修订[^)]*\)\s*/, '');
    s = s.replace(/^(义务教育教科书|普通高中教科书|普通高中课程标准实验教科书|义务教育课程标准实验教科书|教科书)\s*[·•]?\s*/, '');
    return s.trim() || String(n || '').trim();
  }
  function gradeKey(g) {
    const m = String(g || '').match(/[一二三四五六七八九十]|\d+/);
    if (!m) return 99;
    return /^\d+$/.test(m[0]) ? +m[0] : (CN_NUM[m[0]] || 99);
  }
  function termKey(n) {
    const s = String(n || '');
    if (s.includes('上册')) return 0;
    if (s.includes('下册')) return 1;
    if (s.includes('全一册') || s.includes('全册')) return 2;
    if (s.includes('选修')) return 3;
    if (s.includes('必修')) return 4;
    return 5;
  }
  function gradeShort(g) {
    const m = String(g || '').match(/[一二三四五六七八九]|\d+/);
    if (!m) return '';
    return /^\d+$/.test(m[0]) ? (CN_DIGITS[+m[0]] || m[0]) : m[0];
  }
  function termChar(n) {
    const s = String(n || '');
    if (s.includes('上册')) return '上';
    if (s.includes('下册')) return '下';
    if (s.includes('全一册') || s.includes('全册')) return '全';
    return '册';
  }
  function verRank(v) {
    const i = LIB_VER_RANK.indexOf(v);
    return i >= 0 ? i : 20 + (v === '全部' || !v ? 0 : 1);
  }
  function encSeg(p) {
    return String(p).split('/').map((seg, i) => (i === 0 ? seg : encodeURIComponent(seg))).join('/');
  }
  function hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }
  function rotateCoverSrc(img) {
    if (img.dataset.rot) {
      const cv = img.closest('.cv');
      if (cv) cv.style.display = 'none';
      else img.remove();
      return;
    }
    img.dataset.rot = '1';
    const m = img.src.match(/https:\/\/(r\d)-ndr\.ykt\.cbern\.com\.cn/);
    if (!m) { img.remove(); return; }
    const nxt = ({ '1': '2', '2': '3', '3': '1' })[m[1]] || '1';
    img.src = img.src.replace('//r' + m[1] + '-ndr.', '//r' + nxt + '-ndr.');
  }
  function toast(msg, kind) {
    const t = $('#toast');
    t.innerHTML = '<i></i><span></span>';
    t.querySelector('span').textContent = msg;
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.hidden = false;
    clearTimeout(t._tm);
    t._tm = setTimeout(() => { t.hidden = true; }, 3800);
  }
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function loadHistory() {
    try {
      const v = JSON.parse(localStorage.getItem(HIST_KEY) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function addHistory(r, size) {
    const rec = { id: r.id, n: cleanName(r.n), p: r.p, s: r.s, v: r.v, g: r.g, size: size || 0, t: Date.now() };
    history = [rec, ...history.filter((x) => x.id !== r.id)].slice(0, HIST_MAX);
    try { localStorage.setItem(HIST_KEY, JSON.stringify(history)); } catch (e) {}
    syncBadge();
    if (drawerTab === 'history' && !$('#drawer').hidden) renderDrawer();
  }
  function syncBadge() {
    const active = tasks.filter((t) => t.status === 'queued' || t.status === 'running').length;
    const b = $('#taskBadge');
    b.textContent = active;
    b.hidden = active === 0;
  }

  /* ---------------- 后端探测与书目加载 ---------------- */
  async function detectServer() {
    try {
      const r = await fetch(apiUrl('ping'), { cache: 'no-store' });
      if (!r.ok) return false;
      return !!(await r.json()).ok;
    } catch (e) { return false; }
  }
  async function loadCatalog() {
    const url = serverMode ? apiUrl('catalog', '&t=' + Date.now()) : dir + 'catalog.json';
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('书目读取失败');
    return await r.json();
  }

  /* ============================================================
   * 统一下载引擎: 任务队列 / 进度 / 取消 / 重试 / 本地记录
   * ============================================================ */
  const tasks = [];
  let running = 0;
  const MAX_CONCURRENT = 2;
  let toastTimer = null;

  function enqueue(r, opts) {
    const t = {
      key: r.id + '#' + Date.now() + '#' + Math.random().toString(36).slice(2, 6),
      r, name: cleanName(r.n) || r.id,
      status: 'queued', got: 0, total: 0, err: '', ctl: null, tries: 0,
      bundle: (opts && opts.bundle) || null, // 打包任务共享的收集器
      onUpdate: (opts && opts.onUpdate) || null,
    };
    tasks.unshift(t);
    syncBadge();
    renderDrawer();
    pump();
    return t;
  }
  function pump() {
    while (running < MAX_CONCURRENT) {
      const t = tasks.find((x) => x.status === 'queued');
      if (!t) break;
      running++;
      t.status = 'running';
      t.ctl = new AbortController();
      syncBadge();
      renderDrawer();
      runTask(t).finally(() => {
        running--;
        pump();
      });
    }
  }
  function noteTask(t) {
    if (t.onUpdate) t.onUpdate(t);
    syncBadge();
    renderDrawer();
  }
  async function runTask(t) {
    const r = t.r;
    const fileName = t.name + '.pdf';
    try {
      if (!serverMode) {
        if (!r.u) throw new Error('这份书单没有缓存直链，需要 PHP 后端模式');
        const host = CDN[Math.abs(hashStr(r.id)) % CDN.length];
        window.open(host + encSeg(r.u), '_blank', 'noopener');
        t.status = 'done';
        t.got = t.total = 0;
        noteTask(t);
        return;
      }
      const resp = await fetch(apiUrl('download', '&id=' + encodeURIComponent(r.id)), { signal: t.ctl.signal });
      if (!resp.ok) {
        let msg = '下载服务返回 ' + resp.status;
        try { const j = await resp.json(); if (j && j.error) msg = j.error; } catch (e) {}
        throw new Error(msg);
      }
      const total = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
      t.total = total;
      noteTask(t);
      const reader = resp.body.getReader();
      const chunks = [];
      let last = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        t.got += value.length;
        const now = Date.now();
        if (now - last > 140) { last = now; noteTask(t); }
      }
      if (!t.got) throw new Error('返回内容为空');
      const blob = new Blob(chunks, { type: 'application/pdf' });
      t.status = 'done';
      noteTask(t);
      addHistory(r, t.got);
      if (t.bundle) {
        t.bundle.files.push({ name: fileName, data: blob });
        t.bundle.done++;
        updateBundleUI(t.bundle);
      } else if (!t.bundle) {
        saveBlob(blob, fileName);
        toast('「' + t.name + '」已保存（' + mb(t.got) + '）');
      }
    } catch (e) {
      if (e.name === 'AbortError') {
        t.status = 'cancelled';
        if (t.bundle) t.bundle.failed++;
      } else {
        t.status = 'error';
        t.err = e.message || '下载失败';
        if (t.tries < 2) {
          t.tries++;
          t.status = 'queued';
          t.got = 0;
          setTimeout(() => { noteTask(t); pump(); }, 500 * t.tries);
          return;
        }
        if (t.bundle) t.bundle.failed++;
        toast('「' + t.name + '」下载失败：' + t.err, 'err');
      }
      noteTask(t);
    }
  }
  function cancelTask(key) {
    const t = tasks.find((x) => x.key === key);
    if (!t) return;
    if (t.status === 'queued' || t.status === 'running') {
      t.status = 'cancelled';
      if (t.ctl) t.ctl.abort();
      if (t.bundle) t.bundle.failed++;
      noteTask(t);
    }
  }
  function retryTask(key) {
    const t = tasks.find((x) => x.key === key);
    if (!t || (t.status !== 'error' && t.status !== 'cancelled')) return;
    t.status = 'queued'; t.got = 0; t.err = ''; t.tries = 0; t.ctl = null;
    noteTask(t);
    pump();
  }
  function clearDoneTasks() {
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (['done', 'error', 'cancelled'].includes(tasks[i].status)) tasks.splice(i, 1);
    }
    renderDrawer();
  }

  /* ---------------- 打包下载(ZIP) ---------------- */
  function updateBundleUI(b) {
    const p = b.total ? Math.round((b.done + b.failed) / b.total * 100) : 0;
    b.el.textContent = p >= 100 ? '打包中…' : pct(p);
    if (b.el.dataset.busy) b.el.classList.add('busy');
  }
  async function downloadBundle(rows, label, el) {
    if (!rows.length) return;
    if (!serverMode) { toast('打包下载需要 PHP 后端模式', 'warn'); return; }
    const dup = [...new Map(rows.map((r) => [r.id, r])).values()];
    if (dup.length > 60) { toast('一次最多打包 60 本，请缩小范围', 'warn'); return; }
    const b = { total: dup.length, done: 0, failed: 0, files: [], el, label };
    if (el) { el.dataset.busy = '1'; el.classList.add('busy'); el.textContent = '0%'; }
    toast('开始打包「' + label + '」共 ' + dup.length + ' 本，可在右上角任务抽屉看进度');
    for (const r of dup) enqueue(r, { bundle: b });
    // 等待所有任务收尾
    const wait = () => new Promise((res) => {
      const check = () => {
        if (b.done + b.failed >= b.total) res();
        else setTimeout(check, 250);
      };
      check();
    });
    await wait();
    if (el) { delete el.dataset.busy; el.classList.remove('busy'); el.textContent = '打包'; }
    if (!b.files.length) { toast('打包失败：没有取回任何 PDF', 'err'); return; }
    const zip = await makeZip(b.files);
    const safeLabel = (label || '课本').replace(/[\\/:*?"<>|]/g, '_');
    saveBlob(zip, safeLabel + '(' + b.files.length + '册).zip');
    toast('已打包 ' + b.files.length + ' 本 PDF（' + mb(zip.size) + '）→ ' + safeLabel + '.zip');
  }

  /* ---------------- 任务抽屉 ---------------- */
  function openDrawer(tab) {
    if (tab) drawerTab = tab;
    $('#drawer').hidden = false;
    $('#drawerMask').hidden = false;
    $$('.dtab').forEach((b) => b.classList.toggle('on', b.dataset.tab === drawerTab));
    $('#tabQueue').hidden = drawerTab !== 'queue';
    $('#tabHistory').hidden = drawerTab !== 'history';
    $('#drawerFoot').hidden = drawerTab !== 'queue';
    renderDrawer();
    $('#btnCloseDrawer').focus();
  }
  function closeDrawer() {
    $('#drawer').hidden = true;
    $('#drawerMask').hidden = true;
    $('#btnTasks').focus();
  }
  function renderDrawer() {
    const q = $('#tabQueue'), h = $('#tabHistory');
    const active = tasks.filter((t) => ['queued', 'running'].includes(t.status)).length;
    $('#drawerSummary').textContent = active
      ? '正在取回 ' + active + ' 本 · 已下载记录保存在本机浏览器'
      : '暂无进行中任务 · 已下载记录保存在本机浏览器';
    $('#qCount').textContent = tasks.length;
    $('#hCount').textContent = history.length;

    if (!tasks.length) q.innerHTML = '<div class="empty-task">还没有下载任务。<br>点任一封面或「打包」即可开始。</div>';
    else {
      q.innerHTML = '';
      for (const t of tasks) {
        const el = document.createElement('div');
        el.className = 'task' + (t.status === 'done' ? ' is-done' : '') + (t.status === 'error' ? ' is-err' : '');
        const p = t.total ? Math.min(100, Math.round(t.got / t.total * 100)) : (t.status === 'done' ? 100 : 0);
        const label = t.status === 'queued' ? '排队中' : t.status === 'done' ? '✓ 完成' :
          t.status === 'error' ? '失败' : t.status === 'cancelled' ? '已取消' : pct(p);
        el.innerHTML = '<div class="task-top"><span class="task-name"></span><span class="task-pct"></span></div>' +
          '<div class="task-bar"><i></i></div><div class="task-foot"><span class="task-sub"></span><span class="task-act"></span></div>';
        $('.task-name', el).textContent = t.name;
        $('.task-pct', el).textContent = label;
        $('.task-bar i', el).style.width = p + '%';
        $('.task-sub', el).textContent = t.status === 'error' ? t.err :
          (t.total ? mb(t.got) + ' / ' + mb(t.total) : (t.status === 'done' ? '已保存' : serverMode ? '连接中…' : '新标签打开'));
        const act = $('.task-act', el);
        if (['queued', 'running'].includes(t.status)) {
          const c = document.createElement('button'); c.type = 'button'; c.textContent = '取消';
          c.addEventListener('click', () => cancelTask(t.key)); act.appendChild(c);
        }
        if (['error', 'cancelled'].includes(t.status)) {
          const r = document.createElement('button'); r.type = 'button'; r.textContent = '重试';
          r.addEventListener('click', () => retryTask(t.key)); act.appendChild(r);
        }
        q.appendChild(el);
      }
    }

    if (!history.length) h.innerHTML = '<div class="empty-task">还没有已下载记录。<br>取回的课本会自动记在这里，方便重新下载。</div>';
    else {
      h.innerHTML = '';
      for (const rec of history) {
        const el = document.createElement('div');
        el.className = 'task is-done';
        el.innerHTML = '<div class="task-top"><span class="task-name"></span><span class="task-pct">✓</span></div>' +
          '<div class="task-foot"><span class="task-sub"></span><span class="task-act"></span></div>';
        $('.task-name', el).textContent = rec.n;
        $('.task-sub', el).textContent = [rec.p, rec.v && rec.v !== '全部' ? rec.v : '', rec.s, rec.g].filter(Boolean).join(' · ') +
          (rec.size ? ' · ' + mb(rec.size) : '');
        const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = '再存一次';
        btn.addEventListener('click', () => {
          const row = CAT.rows.find((x) => x.id === rec.id);
          if (row) enqueue(row);
          else toast('这本书已不在当前书单中', 'warn');
        });
        $('.task-act', el).appendChild(btn);
        h.appendChild(el);
      }
    }
  }

  /* ---------------- 搜索与筛选 ---------------- */
  function tokenize(q) {
    return q.toLowerCase().split(/[\s·•,，、]+/).map((s) => s.trim()).filter(Boolean);
  }
  function scoreRow(row, toks) {
    const name = (row.n || '').toLowerCase(), sub = (row.s || '').toLowerCase();
    const ver = (row.v || '').toLowerCase(), per = (row.p || '').toLowerCase(), gra = (row.g || '').toLowerCase();
    let sc = 0;
    for (const t of toks) {
      if (name.includes(t)) sc += 4;
      if (sub.includes(t)) sc += 3;
      if (ver.includes(t)) sc += 2;
      if (per.includes(t)) sc += 1.5;
      if (gra.includes(t)) sc += 1.5;
      else if (![name, sub, ver, per, gra].some((f) => f.includes(t))) return -1;
    }
    return sc;
  }
  function runFilter() {
    const toks = tokenize(state.q);
    const list = CAT.rows.filter((r) => {
      if (state.period && r.p !== state.period) return false;
      return !toks.length || scoreRow(r, toks) >= 0;
    });
    list.sort((a, b) => {
      const sa = toks.length ? scoreRow(a, toks) : 0, sb = toks.length ? scoreRow(b, toks) : 0;
      if (sb !== sa) return sb - sa;
      const soi = (x) => { const i = SUBJ_ORDER.indexOf(x.s); return i < 0 ? 99 : i; };
      if (soi(a) !== soi(b)) return soi(a) - soi(b);
      const gd = gradeKey(a.g) - gradeKey(b.g);
      if (gd) return gd;
      const td = termKey(a.n) - termKey(b.n);
      if (td) return td;
      return cleanName(a.n).localeCompare(cleanName(b.n), 'zh');
    });
    return list;
  }
  function setNote(html) { const n = $('#note'); n.innerHTML = html; n.hidden = false; $('#noteCount').hidden = true; }
  function setNoteCount(html) { const n = $('#noteCount'); n.innerHTML = html; n.hidden = false; $('#note').hidden = true; }
  function dotFor(p) { return PERIOD_DOT[p] || 'var(--ink-3)'; }
  function metaText(r) {
    const parts = [r.p];
    if (r.v && r.v !== '全部') parts.push(r.v);
    if (r.s) parts.push(r.s);
    if (r.g) parts.push(r.g);
    return parts.join(' · ');
  }

  function renderPeriodChips() {
    const wrap = $('#periodChips');
    const counts = {};
    for (const r of CAT.rows) counts[r.p] = (counts[r.p] || 0) + 1;
    const mk = (label, text) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pchip' + (state.period === label ? ' on' : '');
      const txt = document.createElement('span'); txt.textContent = text;
      const num = document.createElement('span'); num.className = 'cnum';
      num.textContent = label === '' ? CAT.c : (counts[label] || 0);
      b.append(txt, num);
      b.addEventListener('click', () => {
        state.period = state.period === label ? '' : label;
        renderPeriodChips(); applyView();
      });
      return b;
    };
    wrap.innerHTML = '';
    wrap.append(
      mk('', '全部'), mk('小学', '小学'), mk('初中', '初中'), mk('高中', '高中'),
      mk('小学(五四学制)', '小学(五四学制)'), mk('初中(五四学制)', '初中(五四学制)'), mk('特殊教育', '特殊教育')
    );
    $('#periodbar').hidden = false;
  }

  function buildItem(r) {
    const li = document.createElement('li');
    li.className = 'item';
    li.dataset.id = r.id;

    const dot = document.createElement('i');
    dot.className = 'dot';
    dot.style.background = dotFor(r.p);

    const row = document.createElement('div');
    row.className = 'item-row';

    const pick = document.createElement('input');
    pick.type = 'checkbox';
    pick.className = 'pick';
    pick.checked = state.selected.has(r.id);
    pick.setAttribute('aria-label', '选择 ' + cleanName(r.n));
    pick.addEventListener('change', () => {
      if (pick.checked) state.selected.add(r.id); else state.selected.delete(r.id);
      syncBatchBar();
    });

    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    if (r.c) {
      const im = document.createElement('img');
      im.loading = 'lazy'; im.decoding = 'async'; im.referrerPolicy = 'no-referrer';
      im.width = 58; im.height = 82; im.alt = ''; im.src = r.c;
      im.addEventListener('error', () => rotateCoverSrc(im));
      thumb.appendChild(im);
    }
    const info = document.createElement('div');
    const nm = document.createElement('div'); nm.className = 'name'; nm.textContent = cleanName(r.n);
    const mt = document.createElement('div'); mt.className = 'meta'; mt.textContent = metaText(r);
    info.append(nm, mt);

    const side = document.createElement('div');
    side.style.cssText = 'display:flex;align-items:center;gap:8px;';
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn dlbtn'; btn.textContent = '下载 PDF';
    btn.addEventListener('click', () => {
      if (btn.classList.contains('busy') || btn.classList.contains('done')) return;
      btn.classList.add('busy');
      btn.innerHTML = '<span class="spin"></span><span class="pct">0%</span>';
      const task = enqueue(r, { onUpdate: (t) => {
        if (t.status === 'done') {
          btn.classList.remove('busy'); btn.classList.add('done'); btn.textContent = '✓ 已就位';
          setTimeout(() => { if (btn.classList.contains('done')) { btn.classList.remove('done'); btn.textContent = '再存一次'; } }, 5000);
        } else if (t.status === 'error' || t.status === 'cancelled') {
          btn.classList.remove('busy'); btn.textContent = '重试';
        } else if (t.total) {
          $('.pct', btn).textContent = Math.round(t.got / t.total * 100) + '%';
        }
      }});
      if (task.status === 'done' && !btn.classList.contains('done')) {
        btn.classList.remove('busy'); btn.classList.add('done'); btn.textContent = '✓ 已就位';
      }
    });
    side.append(btn);
    row.append(pick, thumb, info, side);

    const status = document.createElement('p');
    status.className = 'note-line';
    status.hidden = true;
    li.append(dot, row, status);
    return li;
  }

  function syncBatchBar() {
    const bar = $('#batchbar');
    const rows = state.viewRows;
    const has = rows.length > 0;
    bar.hidden = !has;
    const n = state.selected.size;
    $('#batchCount').textContent = '已选 ' + n + ' 本';
    $('#btnBatchZip').disabled = n === 0;
    $('#btnBatchQueue').disabled = n === 0;
    $('#chkAll').checked = has && rows.every((r) => state.selected.has(r.id));
    $('#chkAll').indeterminate = n > 0 && !$('#chkAll').checked;
  }

  function renderList(rows) {
    const list = $('#list');
    list.innerHTML = '';
    state.viewRows = rows;
    const CHUNK = 40;
    let shown = 0;
    const appendChunk = () => {
      const frag = document.createDocumentFragment();
      for (const r of rows.slice(shown, shown + CHUNK)) frag.appendChild(buildItem(r));
      shown = Math.min(rows.length, shown + CHUNK);
      list.appendChild(frag);
      state.shown = shown;
      const more = $('#btnMore');
      if (shown < rows.length) { more.hidden = false; $('#moreLeft').textContent = (rows.length - shown) + ' 本'; }
      else more.hidden = true;
    };
    $('#btnMore').onclick = () => {
      const n = shown;
      appendChunk();
      if (shown === n) $('#btnMore').hidden = true;
    };
    appendChunk();
    syncBatchBar();
  }

  function applyView() {
    if (!CAT) return;
    const rows = runFilter();
    const hasQuery = !!state.q.trim(), inPeriod = !!state.period;
    if (!hasQuery && !inPeriod) {
      setNote('在动手前，不妨点一个示例，或选一个学段慢慢逛。');
      $('#endstate').hidden = true;
      state.selected.clear();
      renderList([]);
      return;
    }
    if (rows.length === 0) {
      renderList([]);
      $('#endstate').hidden = false;
      setNoteCount('这里空空的…');
      return;
    }
    $('#endstate').hidden = true;
    setNoteCount('为你找到 <b>' + rows.length + '</b> 本' + (inPeriod ? '（' + state.period + '）' : '') +
      ' — 勾选可批量打包，或直接点「下载 PDF」。');
    renderList(rows);
  }

  function doSearch(q) {
    state.q = (q || '').trim();
    state.shown = 0;
    try { history.replaceState(null, '', state.q ? location.pathname + '?q=' + encodeURIComponent(state.q) : location.pathname); } catch (e) {}
    applyView();
  }

  /* ---------------- 推荐书库(九年义务教育) ---------------- */
  function renderLibSubjects() {
    const wrap = $('#libSubjects');
    wrap.innerHTML = '';
    const counts = {};
    for (const r of CAT.rows) if (LIB_PERIODS.includes(r.p)) counts[r.s] = (counts[r.s] || 0) + 1;
    const present = Object.keys(counts).sort((a, b) => {
      const ia = SUBJ_ORDER.indexOf(a), ib = SUBJ_ORDER.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return (counts[b] || 0) - (counts[a] || 0);
    });
    for (const s of present) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'subject-btn' + (s === libSubject ? ' on' : '');
      b.setAttribute('role', 'tab');
      const span = document.createElement('span'); span.textContent = s;
      const cnt = document.createElement('span'); cnt.className = 'cnt'; cnt.textContent = counts[s];
      b.append(span, cnt);
      b.addEventListener('click', () => { libSubject = s; renderLibSubjects(); renderShelves(); });
      wrap.appendChild(b);
    }
  }

  function renderShelves() {
    const box = $('#libShelves');
    box.innerHTML = '';
    const rows = CAT.rows.filter((r) => LIB_PERIODS.includes(r.p) && r.s === libSubject);
    if (!rows.length) { box.hidden = true; return; }
    box.hidden = false;
    const groups = new Map();
    for (const r of rows) {
      const key = r.p + '\u0000' + (r.v || '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const keys = [...groups.keys()].sort((a, b) => {
      const [pa, va] = a.split('\u0000'), [pb, vb] = b.split('\u0000');
      return (LIB_PERIODS.indexOf(pa) - LIB_PERIODS.indexOf(pb)) || (verRank(va) - verRank(vb));
    });
    for (const key of keys) {
      const [period, ver] = key.split('\u0000');
      const books = groups.get(key).sort((a, b) =>
        (gradeKey(a.g) - gradeKey(b.g)) || (termKey(a.n) - termKey(b.n)));
      const shelf = document.createElement('div');
      shelf.className = 'shelf';
      const lab = document.createElement('div');
      lab.className = 'shelf-label';
      const top = document.createElement('div');
      const vb = document.createElement('b'); vb.textContent = (ver === '全部' || !ver) ? '通用' : ver;
      const sp = document.createElement('small'); sp.textContent = period;
      top.append(vb, sp);
      const pack = document.createElement('button');
      pack.type = 'button'; pack.className = 'shelf-pack'; pack.textContent = '打包整册 (' + books.length + ')';
      pack.addEventListener('click', () => downloadBundle(books, libSubject + (ver && ver !== '全部' ? ver : '') + period, pack));
      lab.append(top, pack);

      const cells = document.createElement('div');
      cells.className = 'shelf-cells';
      for (const r of books) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'cell' + (r.c ? '' : ' nocv');
        const fullName = cleanName(r.n);
        const ov = document.createElement('b'); ov.className = 'ov';
        if (r.c) {
          cell.setAttribute('aria-label', '下载 ' + fullName);
          const cv = document.createElement('span'); cv.className = 'cv';
          const im = document.createElement('img');
          im.className = 'cover'; im.loading = 'lazy'; im.decoding = 'async';
          im.referrerPolicy = 'no-referrer';
          im.width = 78; im.height = 110; im.alt = ''; im.src = r.c;
          im.addEventListener('error', () => rotateCoverSrc(im));
          const bar = document.createElement('span'); bar.className = 'ttbar'; bar.textContent = fullName;
          cv.append(im, bar);
          cell.appendChild(cv);
        } else cell.title = '下载 ' + fullName;
        const cap = document.createElement('span'); cap.className = 'cap';
        cap.textContent = gradeShort(r.g) + termChar(r.n);
        cell.append(ov, cap);
        cell.addEventListener('click', () => {
          if (cell.classList.contains('busy') || cell.classList.contains('done')) return;
          cell.classList.add('busy'); ov.textContent = '···';
          enqueue(r, { onUpdate: (t) => {
            if (t.status === 'done') {
              cell.classList.remove('busy'); cell.classList.add('done'); ov.textContent = '✓ 已就位';
              setTimeout(() => { cell.classList.remove('done'); ov.textContent = ''; }, 5000);
            } else if (t.status === 'error' || t.status === 'cancelled') {
              cell.classList.remove('busy'); ov.textContent = '失败，可重试';
              setTimeout(() => { ov.textContent = ''; }, 2500);
            } else if (t.total) ov.textContent = Math.round(t.got / t.total * 100) + '%';
          }});
        });
        cells.appendChild(cell);
      }
      shelf.append(lab, cells);
      box.appendChild(shelf);
    }
  }

  function initLib() {
    const sec = $('#lib');
    const rows9 = CAT.rows.filter((r) => LIB_PERIODS.includes(r.p));
    if (!rows9.length) { sec.hidden = true; return; }
    const candidates = [...new Set(rows9.map((r) => r.s))];
    if (!candidates.includes(libSubject)) libSubject = candidates.indexOf('语文') >= 0 ? '语文' : candidates[0];
    renderLibSubjects();
    renderShelves();
    sec.hidden = false;
  }

  /* ---------------- 初始化与事件 ---------------- */
  function renderHints() {
    const wrap = $('#hints');
    wrap.innerHTML = '';
    for (const h of HINTS) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = h;
      b.addEventListener('click', () => { $('#q').value = h; doSearch(h); });
      wrap.appendChild(b);
    }
  }
  function bind() {
    $('#searchForm').addEventListener('submit', (ev) => { ev.preventDefault(); doSearch($('#q').value); });
    $('#btnRefresh').addEventListener('click', refreshCatalog);
    $('#btnTasks').addEventListener('click', () => openDrawer());
    $('#btnCloseDrawer').addEventListener('click', closeDrawer);
    $('#drawerMask').addEventListener('click', closeDrawer);
    $$('.dtab').forEach((b) => b.addEventListener('click', () => openDrawer(b.dataset.tab)));
    $('#btnClearDone').addEventListener('click', clearDoneTasks);
    $('#btnClearHist').addEventListener('click', () => {
      history = [];
      try { localStorage.removeItem(HIST_KEY); } catch (e) {}
      renderDrawer();
      toast('已清空已下载记录');
    });
    $('#chkAll').addEventListener('change', (ev) => {
      if (ev.target.checked) state.viewRows.forEach((r) => state.selected.add(r.id));
      else state.selected.clear();
      $$('#list .pick').forEach((c) => { c.checked = ev.target.checked; });
      syncBatchBar();
    });
    $('#btnBatchZip').addEventListener('click', () => {
      const rows = state.viewRows.filter((r) => state.selected.has(r.id));
      downloadBundle(rows, state.q.trim() || '批量课本', $('#btnBatchZip'));
    });
    $('#btnBatchQueue').addEventListener('click', () => {
      const rows = state.viewRows.filter((r) => state.selected.has(r.id));
      for (const r of rows) enqueue(r);
      toast('已加入 ' + rows.length + ' 个下载任务，可在任务抽屉查看进度');
      openDrawer('queue');
    });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$('#drawer').hidden) closeDrawer(); });
    window.addEventListener('scroll', () => { $('.top').classList.toggle('scrolled', window.scrollY > 6); }, { passive: true });
  }

  async function refreshCatalog() {
    if (!serverMode) { toast('静态模式无法联网更新书目', 'warn'); return; }
    const b = $('#btnRefresh');
    b.disabled = true; b.textContent = '同步中…';
    try {
      const r = await fetch(apiUrl('refresh'));
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
      CAT = await loadCatalog();
      renderPeriodChips(); initLib(); applyView();
      toast('书目已更新：' + j.count + ' 本（含封面 ' + (j.covers || 0) + ' 个）');
    } catch (e) { toast('更新失败：' + e.message, 'err'); }
    finally { b.disabled = false; b.textContent = '⟳ 更新书目'; }
  }

  async function init() {
    bind();
    renderHints();
    renderDrawer();
    try {
      serverMode = await detectServer();
      const t0 = Date.now();
      CAT = await loadCatalog();
      setNote('书库已就绪，共 <b>' + CAT.c + '</b> 本' +
        (serverMode ? '，支持单本、勾选打包与整册 ZIP 下载。' : '，当前为静态直连模式。') +
        '（用时 ' + Math.max(0, Math.round((Date.now() - t0) / 100) / 10) + ' 秒）');
      renderPeriodChips(); initLib();
      if (!serverMode) { const b = $('#btnRefresh'); b.disabled = true; b.title = '需要 PHP 后端'; }
      const qp = new URLSearchParams(location.search).get('q');
      if (qp) { $('#q').value = qp; doSearch(qp); }
    } catch (e) {
      console.error(e);
      setNote('书目加载失败：' + e.message + ' — 请确认与 index.php / catalog.json 同目录访问。');
    }
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
})();
