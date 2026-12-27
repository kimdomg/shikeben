<?php
/**
 * 拾课本 —— 中小学电子教材小站(网页版下载工具)
 *
 * 数据与文件来源:国家中小学智慧教育平台 basic.smartedu.cn「电子课本」栏目
 * 运行方式:  php -S 127.0.0.1:8088  (在本目录)  或放入任意 PHP 站点目录直接访问
 * 依赖:     PHP 8.0+ (需 openssl, 推荐 mbstring); 同目录 catalog.json(书目索引,可用 rebuild_catalog.js 重建)
 *
 * 接口:
 *   index.php?action=page      默认页面(HTML)
 *   index.php?action=ping      {"ok":true,...} 探测后端
 *   index.php?action=catalog   书目索引 JSON
 *   index.php?action=details&id=...   单本实时详情(含最新 PDF 地址与大小)
 *   index.php?action=download&id=...  流式下载 PDF(支持 Range 断点续传)
 *   index.php?action=refresh   联网重建 catalog.json
 *
 * 仅供个人学习与教学参考,请勿用于商业用途或二次分发;版权归原平台及出版方所有。
 */
declare(strict_types=1);
error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE);
ini_set('display_errors', '0');

define('APP_DIR', __DIR__);
define('CATALOG_FILE', APP_DIR . DIRECTORY_SEPARATOR . 'catalog.json');

const CDN_HOSTS = [
    'https://r1-ndr.ykt.cbern.com.cn',
    'https://r2-ndr.ykt.cbern.com.cn',
    'https://r3-ndr.ykt.cbern.com.cn',
    'https://r1-ndr-private.ykt.cbern.com.cn', // 部分 2026 新资源仅存于私有桶 CDN
    'https://r2-ndr-private.ykt.cbern.com.cn',
    'https://r3-ndr-private.ykt.cbern.com.cn',
];
const DETAIL_BASE = 'https://s-file-1.ykt.cbern.com.cn';
const BOOKLIST = [
    'primary.json', 'junior.json', 'senior.json',
    'primary54.json', 'junior54.json', 'special.json',
];
const PERIOD_LABELS = [
    'primary.json' => '小学', 'junior.json' => '初中', 'senior.json' => '高中',
    'primary54.json' => '小学(五四学制)', 'junior54.json' => '初中(五四学制)',
    'special.json' => '特殊教育',
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const REFERER = 'https://basic.smartedu.cn/';

/** ---------- 基础工具 ---------- */

function jsonOut(array $data, int $code = 200)
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function httpFetch(string $url, int $timeout = 30, bool $head = false): array
{
    $hdr = 'User-Agent: ' . UA . "\r\nReferer: " . REFERER . "\r\nAccept: */*\r\n";
    if ($head) $hdr .= "Range: bytes=0-0\r\n";
    $ctx = stream_context_create(['http' => [
        'method' => $head ? 'GET' : 'GET',
        'header' => $hdr,
        'timeout' => $timeout,
        'ignore_errors' => true,
        'follow_location' => 1,
    ], 'ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]);
    $fp = @fopen($url, 'rb', false, $ctx);
    if ($fp === false) return ['ok' => false, 'error' => '连接失败: ' . $url];
    $meta = stream_get_meta_data($fp);
    $status = 0;
    foreach ($meta['wrapper_data'] ?? [] as $line) {
        if (preg_match('#^HTTP/\S+\s+(\d{3})#', (string)$line, $m)) { $status = (int)$m[1]; break; }
    }
    $body = $head ? '' : stream_get_contents($fp);
    fclose($fp);
    return ['ok' => true, 'status' => $status, 'body' => $body, 'headers' => $meta['wrapper_data'] ?? []];
}

/** 按段编码 URL 路径(保留斜杠,编码中文与空格) */
function encPath(string $p): string
{
    $segs = [];
    foreach (explode('/', $p) as $i => $seg) {
        $segs[] = $i === 0 ? $seg : rawurlencode($seg);
    }
    return implode('/', $segs);
}

function cleanPdfName(string $name): string
{
    $s = trim(preg_replace('/\s+/u', ' ', $name));
    $s = preg_replace('/^（[^）]*修订[^）]*）\s*/u', '', $s);
    $s = preg_replace('/^\([^)]*修订[^)]*\)\s*/u', '', $s);
    $s = preg_replace('/^(义务教育教科书|普通高中教科书|普通高中课程标准实验教科书|义务教育课程标准实验教科书|教科书)\s*[·•]?\s*/u', '', $s);
    $s = preg_replace('~[/:*?"<>|\r\n\t]~u', '_', $s);
    return mb_substr(trim($s), 0, 90);
}

function loadCatalog(): ?array
{
    static $cat = null;
    if ($cat !== null) return $cat;
    if (!is_file(CATALOG_FILE)) return null;
    $raw = @file_get_contents(CATALOG_FILE);
    if ($raw === false) return null;
    $cat = json_decode($raw, true);
    return is_array($cat) ? $cat : null;
}

/** ---------- 实时详情(拿到该资源最新 PDF 相对路径与大小) ---------- */

function resolveDetails(string $id): ?array
{
    $r = httpFetch(DETAIL_BASE . '/zxx/ndrv2/resources/tch_material/details/' . $id . '.json', 20);
    if (!$r['ok'] || $r['status'] !== 200) return null;
    $j = json_decode((string)$r['body'], true);
    if (!is_array($j) || empty($j['ti_items'])) return null;
    $pdf = null;
    foreach ($j['ti_items'] as $ti) {
        $isPdf = isset($ti['ti_format']) && strtolower((string)$ti['ti_format']) === 'pdf';
        if ($isPdf && !empty($ti['ti_is_source_file']) && $ti['ti_is_source_file'] === true) { $pdf = $ti; break; }
        if ($isPdf && $pdf === null) $pdf = $ti;
    }
    if ($pdf === null || empty($pdf['ti_storage'])) return null;
    $rel = str_replace('cs_path:${ref-path}', '', (string)$pdf['ti_storage']);
    $title = $j['global_title']['zh-CN'] ?? $j['title'] ?? $id;
    return [
        'path' => $rel,
        'size' => (int)($pdf['ti_size'] ?? 0),
        'title' => (string)$title,
        'md5' => (string)($pdf['ti_md5'] ?? ''),
    ];
}

/** 从本地索引找 fallback 相对路径 */
function catalogPath(string $id): ?string
{
    $cat = loadCatalog();
    if (!$cat || empty($cat['rows'])) return null;
    foreach ($cat['rows'] as $row) {
        if (($row['id'] ?? '') === $id) return isset($row['u']) && is_string($row['u']) ? $row['u'] : null;
    }
    return null;
}

/** ---------- 各接口 ---------- */

function apiPing()
{
    jsonOut(['ok' => true, 'php' => PHP_VERSION, 'time' => date('c')]);
}

function apiCatalog()
{
    if (!is_file(CATALOG_FILE)) jsonOut(['ok' => false, 'error' => 'catalog.json 不存在'], 404);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: max-age=300');
    readfile(CATALOG_FILE);
    exit;
}

function apiDetails()
{
    $id = (string)($_GET['id'] ?? '');
    if (!preg_match('/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/', $id)) {
        jsonOut(['ok' => false, 'error' => 'id 格式不正确'], 400);
    }
    $d = resolveDetails($id);
    if (!$d) jsonOut(['ok' => false, 'error' => '详情解析失败(网络或资源问题)'], 502);
    jsonOut(['ok' => true] + $d);
}

function apiDownload()
{
    $id = (string)($_GET['id'] ?? '');
    if (!preg_match('/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/', $id)) {
        jsonOut(['ok' => false, 'error' => 'id 格式不正确'], 400);
    }
    set_time_limit(0);

    // 1. 解析:实时详情优先, 失败则回退本地索引里的路径
    $det = resolveDetails($id);
    $relPath = $det['path'] ?? catalogPath($id);
    $expectSize = (int)($det['size'] ?? 0);
    $title = (string)($det['title'] ?? $id);
    if (!$relPath || strpos($relPath, '/edu_product/esp/assets/') !== 0) {
        jsonOut(['ok' => false, 'error' => '未找到该资源的 PDF 路径'], 404);
    }

    // 2. Range 支持(单段)
    $range = null;
    $rh = $_SERVER['HTTP_RANGE'] ?? '';
    if (preg_match('/^bytes=(\d*)-(\d*)$/', trim($rh), $m) && ($m[1] !== '' || $m[2] !== '')) {
        $range = ['s' => $m[1] === '' ? null : (int)$m[1], 'e' => $m[2] === '' ? null : (int)$m[2]];
    }
    if ($range && $range['s'] !== null && $range['s'] < 0) $range = null;

    // 3. 逐个 CDN 主机尝试(每轮 3 主机, 最多 3 轮, 中间短暂退避)
    $fp = null;
    $remoteHdr = [];
    $statusGot = 0;
    for ($round = 0; $round < 3 && $fp === null; $round++) {
        foreach (CDN_HOSTS as $host) {
            $url = $host . encPath($relPath);
        $hdr = "User-Agent: " . UA . "\r\nReferer: " . REFERER . "\r\nOrigin: https://basic.smartedu.cn\r\n";
        // 私有桶 CDN 要求 Authorization 头, 否则 401(公开桶忽略此头)
        if (strpos($host, '-private.') !== false) {
            $hdr .= 'Authorization: Bearer ' . str_repeat('0', 64) . "\r\n";
        }
        if ($range) {
            $s = $range['s'] ?? 0;
            $e = $range['e'] !== null ? $s + ($range['e'] - $s) : ($expectSize > 0 ? $expectSize - 1 : '');
            $hdr .= 'Range: bytes=' . $s . '-' . $e . "\r\n";
        }
        $ctx = stream_context_create(['http' => [
            'method' => 'GET', 'header' => $hdr, 'timeout' => 600,
            'ignore_errors' => true, 'follow_location' => 1,
        ], 'ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]);
        $candidate = @fopen($url, 'rb', false, $ctx);
        if ($candidate === false) continue;
        $meta = stream_get_meta_data($candidate);
        $hdrs = $meta['wrapper_data'] ?? [];
        foreach ($hdrs as $line) {
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', (string)$line, $mm)) { $statusGot = (int)$mm[1]; break; }
        }
        if ($statusGot === 200 || $statusGot === 206) { $fp = $candidate; $remoteHdr = $hdrs; break; }
        fclose($candidate);
        }
        if ($fp === null && $round < 2) usleep(400000 + $round * 600000); // 0.4s / 1.0s 退避
    }
    if ($fp === null) {
        jsonOut(['ok' => false, 'error' => '所有文件服务器均不可用,请稍后再试'], 502);
    }

    $len = 0;
    foreach ($remoteHdr as $line) {
        if (stripos((string)$line, 'content-length:') === 0) { $len = (int)trim(substr((string)$line, 15)); }
    }
    if ($range) {
        http_response_code(206);
        $start = $range['s'] ?? 0;
        $end = $range['e'] !== null ? $range['e'] : ($len > 0 ? $len - 1 : $start);
        $total = $expectSize > 0 ? $expectSize : $len;
        header('Content-Range: bytes ' . $start . '-' . $end . '/' . $total);
        $outLen = ($end - $start + 1) > 0 ? ($end - $start + 1) : $len;
        header('Content-Length: ' . $outLen);
    } else {
        header('Content-Length: ' . ($expectSize > 0 ? $expectSize : $len));
    }
    header('Content-Type: application/pdf');
    header('Content-Disposition: attachment; filename="download.pdf"; filename*=UTF-8\'\'' . rawurlencode(cleanPdfName($title) ?: 'textbook') . '.pdf');
    header('Accept-Ranges: bytes');
    header('Cache-Control: no-store');
    header('X-Accel-Buffering: no'); // Nginx 下禁用缓冲, 保证流式下载与进度
    header('X-Smartedu-Id: ' . $id);

    if (function_exists('ob_implicit_flush')) ob_implicit_flush(true);
    while (ob_get_level() > 0) @ob_end_flush();

    while (!feof($fp)) {
        if (connection_aborted()) break;
        $chunk = fread($fp, 65536);
        if ($chunk === false || $chunk === '') break;
        echo $chunk;
        flush();
    }
    fclose($fp);
    exit;
}

/** 拉取平台书目分片并建立 id → 封面图URL 映射(封面 = 电子课本预览第1页) */
function fetchCoverMap(): array
{
    $out = [];
    for ($n = 100; $n <= 103; $n++) {
        $r = httpFetch(DETAIL_BASE . '/zxx/ndrs/resources/tch_material/part_' . $n . '.json', 150);
        if (!$r['ok'] || $r['status'] !== 200) { continue; }
        $j = json_decode((string)$r['body'], true);
        unset($r);
        if (!is_array($j)) continue;
        foreach ($j as $it) {
            if (!is_array($it) || empty($it['id'])) continue;
            $cp = $it['custom_properties'] ?? null;
            if (!is_array($cp)) continue;
            $c = '';
            if (is_array($cp['preview'] ?? null)) {
                if (isset($cp['preview']['Slide1']) && is_string($cp['preview']['Slide1'])) {
                    $c = $cp['preview']['Slide1'];
                } else {
                    foreach ($cp['preview'] as $v) {
                        if (is_string($v) && preg_match('/\.jpe?g($|\?)/i', $v)) { $c = $v; break; }
                    }
                }
            }
            if ($c === '' && !empty($cp['thumbnails'][0]) && is_string($cp['thumbnails'][0])) {
                $c = $cp['thumbnails'][0];
            }
            if ($c !== '') $out[(string)$it['id']] = $c;
        }
        unset($j);
        gc_collect_cycles();
    }
    return $out;
}

function apiRefresh()
{
    ini_set('memory_limit', '-1');
    set_time_limit(0);
    $rows = [];
    $lastVer = null;
    $useLocal = !empty($_GET['local']);
    foreach (BOOKLIST as $file) {
        $body = null;
        if ($useLocal) {
            $p = APP_DIR . DIRECTORY_SEPARATOR . '_src' . DIRECTORY_SEPARATOR . $file;
            if (is_file($p)) $body = @file_get_contents($p);
        }
        if ($body === null) {
            $r = httpFetch('https://cdn.jsdelivr.net/gh/xuanxuan1231/smartedu-booklist@main/' . $file, 60);
            if (!$r['ok'] || $r['status'] !== 200) jsonOut(['ok' => false, 'error' => $file . ' 下载失败'], 502);
            $body = (string)$r['body'];
        }
        $j = json_decode($body, true);
        if (!is_array($j)) jsonOut(['ok' => false, 'error' => $file . ' 解析失败'], 502);
        if ($lastVer === null && !empty($j['version'])) $lastVer = (string)$j['version'];
        $root = ['subjects' => (is_array($j['subjects'] ?? null) ? $j['subjects'] : (is_array($j['categories'] ?? null) ? $j['categories'] : []))];
        collectRows($root, ['p' => PERIOD_LABELS[$file] ?? $file, 's' => '', 'v' => '', 'g' => ''], $rows);
        unset($j);
        gc_collect_cycles();
    }
    // 附加封面(平台分片预览第 1 页);分片拉取失败不阻断整体更新
    $cover = fetchCoverMap();
    $withC = 0;
    foreach ($rows as &$row) {
        if (isset($cover[$row['id']]) && $cover[$row['id']] !== '') { $row['c'] = $cover[$row['id']]; $withC++; }
    }
    unset($row, $cover);
    $out = json_encode(['v' => $lastVer ?? 'unknown', 'c' => count($rows), 'rows' => $rows], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $tmp = CATALOG_FILE . '.tmp';
    if (@file_put_contents($tmp, $out) === false) jsonOut(['ok' => false, 'error' => '目录不可写,无法更新书目'], 500);
    if (!@rename($tmp, CATALOG_FILE)) { @unlink($tmp); jsonOut(['ok' => false, 'error' => '替换书目文件失败'], 500); }
    jsonOut(['ok' => true, 'count' => count($rows), 'version' => $lastVer, 'covers' => $withC]);
}

function collectRows(array $node, array $ctx, array &$rows): void
{
    if (!empty($node['books']) && is_array($node['books'])) {
        foreach ($node['books'] as $b) {
            if (empty($b['content_id'])) continue;
            $row = [
                'p' => $ctx['p'], 's' => $ctx['s'], 'v' => $ctx['v'],
                'g' => $ctx['g'] !== '' ? $ctx['g'] : ((!empty($node['name']) && $node['name'] !== '全部') ? (string)$node['name'] : ''),
                'n' => (string)($b['name'] ?? $b['content_id']),
                'id' => (string)$b['content_id'],
            ];
            if (!empty($b['path']) && !str_contains((string)$b['path'], 'Failed to fetch')) $row['u'] = (string)$b['path'];
            $rows[] = $row;
        }
        return;
    }
    $order = ['subjects', 'versions', 'grades', 'volumes', 'categories', 'periods'];
    foreach ($order as $k) {
        if (empty($node[$k]) || !is_array($node[$k])) continue;
        foreach ($node[$k] as $child) {
            if (!is_array($child)) continue;
            if (!isset($child['name']) && isset($child['tag_name'])) $child['name'] = $child['tag_name'];
            $c = $ctx;
            if ($k === 'subjects' || $k === 'categories') { if ($c['s'] === '') $c['s'] = (string)($child['name'] ?? ''); }
            elseif ($k === 'versions') { if ($c['v'] === '') $c['v'] = (string)($child['name'] ?? ''); }
            elseif ($k === 'grades' || $k === 'periods' || $k === 'volumes') { if ($c['g'] === '') $c['g'] = (string)($child['name'] ?? ''); }
            collectRows($child, $c, $rows);
        }
    }
}

/* ============================ 分发 ============================ */
$action = (string)($_GET['action'] ?? 'page');
switch ($action) {
    case 'ping':   apiPing();    break;
    case 'catalog': apiCatalog(); break;
    case 'details': apiDetails(); break;
    case 'download': apiDownload(); break;
    case 'refresh': apiRefresh(); break;
    case 'page':
    default:
        break; // 渲染页面
}
?>
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><!-- 平台封面 CDN 防盗链: 不允许携带本地页面 Referer -->
<title>拾课本 · 中小学电子教材小站</title>
<meta name="description" content="从国家中小学智慧教育平台取回课本 PDF,支持按学段、科目、版本、年级搜索下载。仅供个人学习参考。">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cpath d='M6 8.5C6 7 7.5 6 9.5 6c2.6 0 5.4 1.2 6.5 3 1.1-1.8 3.9-3 6.5-3 2 0 3.5 1 3.5 2.5v14.6c0 .5-.5.9-1 .7-2-.8-4.6-.8-6.2.6l-.4.3c-.9.7-2.4.7-3.3 0l-.4-.3c-1.6-1.4-4.2-1.4-6.2-.6-.5.2-1-.2-1-.7V8.5z' fill='none' stroke='%2333302b' stroke-width='1.6' stroke-linejoin='round'/%3E%3Cpath d='M16 9.5c1.1-1.8 3.9-3 6.5-3 2 0 3.5 1 3.5 2.5v14.6c0 .5-.5.9-1 .7-2-.8-4.6-.8-6.2.6' fill='none' stroke='%2333302b' stroke-width='1.6' stroke-linejoin='round'/%3E%3Ccircle cx='26' cy='7' r='1.4' fill='%23dd8263'/%3E%3Cpath d='M8.5 13c.9-.7 2.1-.7 3 0M11.6 16.2c.9-.7 2.1-.7 3 0' fill='none' stroke='%2333302b' stroke-width='1.3' stroke-linecap='round'/%3E%3C/svg%3E">
<link rel="stylesheet" href="style.css">
</head>
<body>
<a class="skip" href="#q">跳到搜索</a>

<header class="top">
  <div class="wrap top-in">
    <a class="brand" href="./" aria-label="拾课本首页">
      <svg class="brand-mark" viewBox="0 0 34 34" aria-hidden="true">
        <path d="M6.5 8.2C6.5 6.9 8 6.1 10 6.1c2.5 0 5.3 1.1 6.6 2.7 1.3-1.6 4.1-2.7 6.6-2.7 2 0 3.5.8 3.5 2.1v13.6c0 .5-.5.9-1 .7-2-.8-4.5-.8-6.2.6-1.7 1.4-4.5 1.4-6.2 0-1.7-1.4-4.2-1.4-6.2-.6-.5.2-1-.2-1-.7V8.2z" fill="none" stroke="var(--ink)" stroke-width="1.4" stroke-linejoin="round"/>
        <path d="M16.6 8.8c.5-.6 1.1-1 1.8-1.2" fill="none" stroke="var(--ink)" stroke-width="1.4" stroke-linecap="round"/>
        <circle cx="26.8" cy="6.6" r="1.3" fill="var(--coral)"/>
        <circle cx="5.6" cy="24.4" r="1.1" fill="var(--sage)"/>
        <circle cx="28.2" cy="24.8" r="1.1" fill="var(--sky)"/>
      </svg>
      <span class="brand-name">拾课本</span>
      <span class="brand-sub">中小学电子教材小站</span>
    </a>
    <nav class="top-actions">
      <button id="btnTasks" class="linkbtn task-entry" type="button" aria-label="打开下载任务">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m0 0-3.2-3.2M10 12l3.2-3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 14.5v1.2c0 .7.6 1.3 1.3 1.3h9.4c.7 0 1.3-.6 1.3-1.3v-1.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
        <span>任务</span><i id="taskBadge" class="badge" hidden>0</i>
      </button>
      <button id="btnRefresh" class="linkbtn" type="button" title="从书单源重新同步一次书目索引">⟳ 更新书目</button>
      <a class="linkbtn" href="https://basic.smartedu.cn/tchMaterial/" target="_blank" rel="noreferrer">原平台 ↗</a>
    </nav>
  </div>
</header>

<main class="wrap">
  <section class="hero" aria-label="搜索课本">
    <div class="hero-decor" aria-hidden="true"><i class="d1"></i><i class="d2"></i><i class="d3"></i><i class="d4"></i></div>
    <p class="hero-eyebrow">国家中小学智慧教育平台 · 电子课本</p>
    <h1 class="hero-title">想读的课本，<em>轻轻取回</em>。</h1>
    <p class="hero-sub">告诉我书名、科目、年级或版本，我把 PDF 原版课本轻轻递到你手里。</p>

    <form class="searchbox" id="searchForm" role="search">
      <svg class="search-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.4" cy="10.4" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/>
        <path d="M15.2 15.2 20 20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
        <path d="M10.4 5.4a5 5 0 0 1 3.9 2" stroke="var(--sage)" stroke-width="1.4" stroke-linecap="round" fill="none"/>
      </svg>
      <input id="q" name="q" type="text" autocomplete="off" spellcheck="false"
             placeholder="试试「语文 一年级 上册」「人教版 数学」「道德与法治」…" aria-label="搜索课本">
      <button class="search-go" type="submit" aria-label="搜索">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12h14M13 6.5 18.5 12 13 17.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </form>

    <div class="hints" id="hints"></div>
  </section>

  <section class="lib" id="lib" aria-label="推荐书库：九年义务教育课本" hidden>
    <div class="lib-head">
      <h2 class="lib-kicker"><i class="dot" aria-hidden="true"></i>推荐书库</h2>
      <p class="lib-note">九年义务教育 · 六三学制 · 点封面单本下载，点「打包」一次取回整册</p>
    </div>
    <div class="lib-subjects" id="libSubjects" aria-label="科目菜单"></div>
    <div class="lib-shelves" id="libShelves" aria-live="polite"></div>
  </section>

  <section class="result" aria-label="搜索结果">
    <div class="result-head">
      <p class="note" id="note">在动手前，不妨点一个示例，或选一个学段慢慢逛。</p>
      <p class="note note-count" id="noteCount" hidden></p>
    </div>
    <div class="periodbar" id="periodbar" hidden>
      <span class="pb-label">学段</span>
      <div class="pb-chips" id="periodChips"></div>
    </div>
    <div class="batchbar" id="batchbar" hidden>
      <label class="selall"><input type="checkbox" id="chkAll"><span>全选本页</span></label>
      <span class="batch-sep"></span>
      <span class="batch-count" id="batchCount">已选 0 本</span>
      <div class="batch-actions">
        <button id="btnBatchZip" class="btn btn-accent" type="button" disabled>打包下载 ZIP</button>
        <button id="btnBatchQueue" class="btn" type="button" disabled>逐个下载 PDF</button>
      </div>
    </div>
    <ol class="list" id="list" aria-live="polite"></ol>
    <div class="morewrap">
      <button id="btnMore" class="btn morebtn" type="button" hidden>再翻出一些 · <span id="moreLeft"></span></button>
    </div>
    <div class="endstate" id="endstate" hidden>
      <svg viewBox="0 0 200 120" aria-hidden="true">
        <path d="M60 96h80" stroke="var(--line2)" stroke-width="1.4" stroke-dasharray="3 6" fill="none"/>
        <path d="M70 96c-2-26 14-44 30-50 16 6 32 24 30 50" fill="none" stroke="var(--ink)" stroke-width="1.6" stroke-linejoin="round"/>
        <path d="M130 46c4-8 14-12 20-9" stroke="var(--sage)" stroke-width="1.6" fill="none" stroke-linecap="round"/>
        <path d="M84 84c-2-12 6-24 16-30" stroke="var(--coral)" stroke-width="1.6" fill="none" stroke-linecap="round"/>
        <circle cx="150" cy="88" r="2.4" fill="var(--gold)"/>
        <circle cx="48" cy="52" r="2" fill="var(--sky)"/>
        <circle cx="158" cy="60" r="1.8" fill="var(--lilac)"/>
        <text x="100" y="108" text-anchor="middle" font-size="11" fill="var(--ink3)" font-family="inherit">什么也没找到，换个说法试试？</text>
      </svg>
    </div>
  </section>
</main>

<footer>
  <div class="wrap footer-in">
    <svg viewBox="0 0 220 46" aria-hidden="true">
      <path d="M30 40c0-6 8-6 8-13 0-5-4-8-8-8s-8 3-8 8c0 4 3 7 3 9" fill="none" stroke="var(--ink2)" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M30 19c-1-4 2-9 8-13" fill="none" stroke="var(--sage)" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M30 21c3-1 6-1 9 0" fill="none" stroke="var(--sage)" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="196" cy="14" r="2.2" fill="var(--coral)"/>
      <circle cx="206" cy="26" r="1.8" fill="var(--gold)"/>
      <circle cx="192" cy="30" r="1.5" fill="var(--sky)"/>
    </svg>
    <p>课本 PDF 均来自国家中小学智慧教育平台，仅用于个人学习与教学参考，请勿商用或二次分发。</p>
    <p class="tiny">拾课本 · 轻量本地小站 · 资源版权归平台与出版社所有</p>
  </div>
</footer>

<div class="toast" id="toast" role="status" hidden></div>

<!-- 下载任务抽屉 -->
<div class="drawer-mask" id="drawerMask" hidden></div>
<aside class="drawer" id="drawer" role="dialog" aria-label="下载任务" aria-modal="true" hidden>
  <div class="drawer-head">
    <div>
      <h3>下载任务</h3>
      <p id="drawerSummary">暂无任务 · 已下载记录会保存在本机浏览器</p>
    </div>
    <button class="iconbtn" id="btnCloseDrawer" type="button" aria-label="关闭">×</button>
  </div>
  <div class="drawer-tabs" role="tablist">
    <button class="dtab on" data-tab="queue" type="button" role="tab">进行中 <span id="qCount">0</span></button>
    <button class="dtab" data-tab="history" type="button" role="tab">已下载 <span id="hCount">0</span></button>
  </div>
  <div class="drawer-body">
    <div id="tabQueue" class="tabpane"></div>
    <div id="tabHistory" class="tabpane" hidden></div>
  </div>
  <div class="drawer-foot" id="drawerFoot" hidden>
    <button class="linkbtn" id="btnClearDone" type="button">清除已完成</button>
    <button class="linkbtn" id="btnClearHist" type="button">清空已下载记录</button>
  </div>
</aside>

<script src="zip.js?v=2" defer></script>
<script src="app.js?v=2" defer></script>
</body>
</html>
