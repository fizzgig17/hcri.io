<?php



// index.php

/**

 * hCRI.io — single entry point.

 */

// ── Inject Authorization header into $_SERVER if Apache stripped it ───────────

// Apache on Windows frequently strips this header. We rescue it here

// before routing so all API files can find it in $_SERVER normally.

if (empty($_SERVER['HTTP_AUTHORIZATION'])) {

    $hdr = '';

    if (function_exists('apache_request_headers')) {

        foreach (apache_request_headers() as $k => $v) {

            if (strtolower($k) === 'authorization') { $hdr = $v; break; }

        }

    }

    if (!$hdr && function_exists('getallheaders')) {

        foreach (getallheaders() as $k => $v) {

            if (strtolower($k) === 'authorization') { $hdr = $v; break; }

        }

    }

    if ($hdr) $_SERVER['HTTP_AUTHORIZATION'] = $hdr;

}

// ── Compute base href for the SPA ─────────────────────────────────────────────

// If the server rewrites /spd/* → /* (e.g. via .htaccess at the web root),

// the visible URL base is / even though SCRIPT_NAME says /spd/index.php.

// Detect this by checking if REQUEST_URI starts with the script dir — if not,

// the rewrite is active and the base should be /.

$scriptDir = rtrim(dirname($_SERVER['SCRIPT_NAME']), '/\\'); // e.g. /spd

$requestUri0 = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);

if ($scriptDir && $scriptDir !== '/' && !str_starts_with($requestUri0, $scriptDir)) {

    // Rewrite active — URLs are served from root

    $base    = '/';

    $baseDir = '';

} else {

    $base    = $scriptDir ? $scriptDir . '/' : '/';

    $baseDir = $scriptDir;

}

// ── Get clean request path ────────────────────────────────────────────────────

$uri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);

// Strip base directory prefix

if ($baseDir && $baseDir !== '/' && str_starts_with($uri, $baseDir)) {

    $uri = substr($uri, strlen($baseDir));

}

$uri = '/' . ltrim($uri, '/');

// Strip index.php prefix if present (repeat to handle double /index.php/index.php)

while (str_starts_with($uri, '/index.php')) {

    $uri = substr($uri, strlen('/index.php'));

    $uri = '/' . ltrim($uri, '/');

}

if ($uri === '') $uri = '/';

// ── Security ──────────────────────────────────────────────────────────────────

if (preg_match('#^/(data|vendor|api/_core)(/|$)#', $uri)) {

    http_response_code(403);

    header('Content-Type: application/json');

    echo json_encode(['error' => 'Forbidden']);

    exit;

}

// ── Static assets ─────────────────────────────────────────────────────────────

$staticFile = __DIR__ . $uri;

if ($uri !== '/' && is_file($staticFile)) {

    $ext  = strtolower(pathinfo($staticFile, PATHINFO_EXTENSION));

    $mime = [

        'js'    => 'application/javascript',

        'css'   => 'text/css',

        'svg'   => 'image/svg+xml',

        'png'   => 'image/png',

        'ico'   => 'image/x-icon',

        'woff2' => 'font/woff2',

        'json'  => 'application/json',

        'html'  => 'text/html; charset=utf-8',

    ];

    if (isset($mime[$ext])) header('Content-Type: ' . $mime[$ext]);

    readfile($staticFile);

    exit;

}

// ── sitemap.xml: home, explore and every public report ───────────────────────
if ($uri === '/sitemap.xml') {
    $smScheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
    $smBase   = $smScheme . '://' . ($_SERVER['HTTP_HOST'] ?? 'www.hcri.io') . '/';
    header('Content-Type: application/xml; charset=utf-8');
    echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n" . '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
    foreach ([$smBase, $smBase . '?explore'] as $u) {
        echo '  <url><loc>' . htmlspecialchars($u, ENT_XML1) . '</loc></url>' . "\n";
    }
    try {
        require_once __DIR__ . '/api/_core/db.php';
        $rows = get_db()->query('SELECT id, created_at FROM reports WHERE is_public = 1 ORDER BY id DESC LIMIT 45000')->fetchAll();
        require_once __DIR__ . '/api/_core/public_id.php';
        $rows = hcri_pid_reports(get_db(), $rows);
        foreach ($rows as $r) {
            echo '  <url><loc>' . htmlspecialchars($smBase . '?report=' . rawurlencode((string)$r['id']), ENT_XML1) . '</loc><lastmod>' . date('Y-m-d', strtotime((string)$r['created_at'])) . '</lastmod></url>' . "\n";
        }
    } catch (\Throwable $e) {
        // Database unavailable: still serve the static entries above.
    }
    echo '</urlset>' . "\n";
    exit;
}
// ── Legal pages (clean URLs) ──────────────────────────────────────────────────

if ($uri === '/privacy' || $uri === '/privacy.html' || $uri === '/terms' || $uri === '/terms.html' || $uri === '/licenses' || $uri === '/licenses.html') {

    $page = (strpos($uri, 'terms') !== false) ? 'terms.html' : ((strpos($uri, 'licenses') !== false) ? 'licenses.html' : 'privacy.html');

    header('Content-Type: text/html; charset=utf-8');

    readfile(__DIR__ . '/' . $page);

    exit;

}

// ── API routing ───────────────────────────────────────────────────────────────

if (str_starts_with($uri, '/api/')) {
    require_once __DIR__ . '/api/_core/rate_limit.php';
    if (($rg = hcri_rate_group($uri)) !== null) hcri_rate_limit($rg, $uri);
    require_once __DIR__ . '/api/_core/api_log.php';
    hcri_api_log_start($uri);

    if (preg_match('#^/api/auth/(login|register|me|reset_request|reset_confirm|resend_verification|review_login)$#', $uri, $m)) {

        require __DIR__ . '/api/auth/' . $m[1] . '.php'; exit;

    }

    if (preg_match('#^/api/(?:v1/)?lights(/.*)?$#', $uri)) {
        require __DIR__ . '/api/lights.php'; exit;
    }

    if (preg_match('#^/api/reports/([A-Za-z0-9]+)/led_suggest/?$#', $uri)) {
        require __DIR__ . '/api/reports_led_suggest.php'; exit;
    }

    if (preg_match('#^/api/reports/([A-Za-z0-9]+)/flicker/?$#', $uri)) {
        require __DIR__ . '/api/reports_flicker.php'; exit;
    }

    if (preg_match('#^/api/(v1/)?flicker(/\d+)?/?$#', $uri)) {
        require __DIR__ . '/api/flicker.php'; exit;
    }

    if (preg_match('#^/api/reports/([A-Za-z0-9]+)/pdf$#', $uri)) {

        require __DIR__ . '/api/reports_pdf.php'; exit;

    }

    if ($uri === '/api/reports/export') {
        require __DIR__ . '/api/reports_export.php'; exit;
    }

    if (preg_match('#^/api/reports/([A-Za-z0-9]+)(/recalc)?$#', $uri)) {

        require __DIR__ . '/api/reports_item.php'; exit;

    }

    if ($uri === '/api/folders/reorder') {

        require __DIR__ . '/api/folders.php'; exit;

    }

    if (preg_match('#^/api/folders/(\d+)$#', $uri)) {

        require __DIR__ . '/api/folders_item.php'; exit;

    }

    if (preg_match('#^/api/folders/?$#', $uri)) {

        require __DIR__ . '/api/folders.php'; exit;

    }

    if (preg_match('#^/api/reports/?$#', $uri)) {

        if ($_SERVER['REQUEST_METHOD'] === 'POST') {

            require __DIR__ . '/api/reports_upload.php';

        } else {

            require __DIR__ . '/api/reports_list.php';

        }

        exit;

    }

    if ($uri === '/api/og/live.png') {

        require __DIR__ . '/api/og_live.php'; exit;

    }

    if ($uri === '/api/og/runtime.png') {

        require __DIR__ . '/api/og_runtime.php'; exit;

    }

    if ($uri === '/api/og/lights.png') {

        require __DIR__ . '/api/og_lights.php'; exit;

    }

    if ($uri === '/api/og/compare.png') {

        require __DIR__ . '/api/og_compare.php'; exit;

    }

    if (preg_match('#^/api/og/([a-zA-Z0-9_-]+)\.png$#', $uri)) {

        require __DIR__ . '/api/og_image.php'; exit;

    }

    if (preg_match('#^/api/shared/([a-zA-Z0-9_-]+)$#', $uri)) {

        require __DIR__ . '/api/shared.php'; exit;

    }

    if ($uri === '/api/admin/recalc') {

        require __DIR__ . '/api/admin_recalc.php'; exit;

    }

    if ($uri === '/api/paste_analyze') {

        require __DIR__ . '/api/paste_analyze.php'; exit;

    }

    if (str_starts_with($uri, '/api/votes')) {

        require __DIR__ . '/api/votes.php'; exit;

    }

    if (str_starts_with($uri, '/api/categories')) {

        require __DIR__ . '/api/categories.php'; exit;

    }

    if ($uri === '/api/v1/upload') {

        require __DIR__ . '/api/v1_upload.php'; exit;

    }

    if ($uri === '/api/v1/backup') {

        require __DIR__ . '/api/v1_backup.php'; exit;

    }

    if (preg_match('#^/api/live_shared/?$#', $uri)) {

        require __DIR__ . '/api/live_shared.php'; exit;

    }

    if (preg_match('#^/api/(v1/)?live/?$#', $uri)) {

        require __DIR__ . '/api/v1_live.php'; exit;

    }

    if (preg_match('#^/api/runtime_shared/?$#', $uri)) {

        require __DIR__ . '/api/runtime_shared.php'; exit;

    }

    if (preg_match('#^/api/(v1/)?runtime/?$#', $uri)) {

        require __DIR__ . '/api/v1_runtime.php'; exit;

    }

    if ($uri === '/api/v1/led_lists') {

        require __DIR__ . '/api/v1_led_lists.php'; exit;

    }

    if ($uri === '/api/v1/led_suggest') {

        require __DIR__ . '/api/v1_led_suggest.php'; exit;

    }

    if (preg_match('#^/api/v1/reports/([A-Za-z0-9]+)/led$#', $uri, $m)) {

        $_GET['id'] = $m[1];

        require __DIR__ . '/api/v1_report_led.php'; exit;

    }

    if (preg_match('#^/api/v1/reports/([A-Za-z0-9]+)/share$#', $uri, $m)) {

        $_GET['id'] = $m[1];

        require __DIR__ . '/api/v1_share.php'; exit;

    }

    if ($uri === '/api/tokens' || preg_match('#^/api/tokens/\d+$#', $uri)) {

        require __DIR__ . '/api/tokens.php'; exit;

    }

    if ($uri === '/api/share_tokens' || preg_match('#^/api/share_tokens/\d+$#', $uri)) {

        require __DIR__ . '/api/share_tokens.php'; exit;

    }

    if ($uri === '/api/notices') {

        require __DIR__ . '/api/notices.php'; exit;

    }

    if ($uri === '/api/featured') {

        require __DIR__ . '/api/featured.php'; exit;

    }

    if (str_starts_with($uri, '/api/account/') || $uri === '/api/account') {

        require __DIR__ . '/api/account.php'; exit;

    }

    if ($uri === '/api/explore/stats') {

        require __DIR__ . '/api/explore_stats.php'; exit;

    }

    if ($uri === '/api/explore') {

        require __DIR__ . '/api/explore.php'; exit;

    }

    if (preg_match('#^/api/explore/([A-Za-z0-9]+)$#', $uri)) {

        require __DIR__ . '/api/explore_item.php'; exit;

    }

    if ($uri === '/api/annexe_pdf') {

        require __DIR__ . '/api/annexe_pdf.php'; exit;

    }

    if (str_starts_with($uri, '/api/admin')) {

        require __DIR__ . '/api/admin.php'; exit;

    }

    if ($uri === '/api/guest_analyze') {

        require __DIR__ . '/api/guest_analyze.php'; exit;

    }

    if ($uri === '/api/guest_pdf') {

        require __DIR__ . '/api/guest_pdf.php'; exit;

    }

    if ($uri === '/api/contact') {

        require __DIR__ . '/api/contact.php'; exit;

    }

    if ($uri === '/api/auth/profile') {

        require __DIR__ . '/api/auth/profile.php'; exit;

    }

    http_response_code(404);

    header('Content-Type: application/json');

    echo json_encode(['error' => 'Not found']);

    exit;

}

// ── Filtered-set rollup report (tokenless, shareable) ─────────────

if ($uri === '/summary') {



// /summary — Shareable rollup report for an explicit set of reports (inlined).

// The URL carries ?r=id.token,id,... (Compare-style): public reports as bare ids,

// private reports as id.shareToken so the link works for anyone. The page forwards

// the list to the Explore aggregate endpoint (?summary=1&r=...), which validates

// each report's access (public OR owned OR matching share token) and aggregates.

//

// $base is provided by index.php (the SPA base href, e.g. "/" or "/spd/").

if (!isset($base)) { $base = '/'; }

$apiUrl = htmlspecialchars($base . 'index.php/api/explore', ENT_QUOTES);

$exploreUrl = htmlspecialchars($base . '?explore', ENT_QUOTES);

header('Content-Type: text/html; charset=utf-8');

?><!doctype html>

<html lang="en">

<head>

<meta charset="utf-8">

<meta name="viewport" content="width=device-width, initial-scale=1">

<title>Filtered Set Summary — hCRI.io</title>

<meta property="og:title" content="hCRI.io — Filtered Set Summary">

<meta property="og:description" content="Aggregate metrics (CCT, CRI, R9, Duv, TM-30 Rf/Rg) for a filtered set of public spectral reports.">

<meta name="robots" content="noindex">

<script src="<?= htmlspecialchars($base) ?>assets/chart.umd.js"></script>

<style>

  :root{

    --bg:#0d1117; --surface:#161b22; --surface2:#1c2230; --border:#2d3645;

    --text:#e6edf3; --dim:#8b949e; --accent:#58a6ff; --good:#3fb978;

    --warn:#d29922; --bad:#f85149;

  }

  *{box-sizing:border-box}

  body{margin:0;background:var(--bg);color:var(--text);

    font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;line-height:1.5}

  a{color:var(--accent);text-decoration:none}

  .wrap{max-width:1180px;margin:0 auto;padding:24px 20px 64px}

  .embed header.top{display:none}

  .embed .wrap{padding-top:14px}

  header.top{display:flex;flex-wrap:wrap;align-items:center;gap:12px;justify-content:space-between;

    border-bottom:1px solid var(--border);padding-bottom:16px;margin-bottom:8px}

  .brand{font-size:20px;font-weight:900;letter-spacing:1px}

  .brand .dot{color:var(--accent)}

  h1{font-size:22px;margin:18px 0 4px}

  .sub{color:var(--dim);font-size:13px;margin-bottom:4px}

  .filters{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 4px}

  .chip{background:var(--surface2);border:1px solid var(--border);border-radius:999px;

    padding:4px 12px;font-size:12px;color:var(--dim)}

  .chip b{color:var(--text);font-weight:600}

  .btn{height:34px;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;

    background:rgba(88,166,255,.12);border:1.5px solid rgba(88,166,255,.4);color:var(--accent);

    border-radius:6px;padding:0 14px;font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}

  .btn.ghost{background:none;border-color:var(--border);color:var(--text)}

  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:22px 0}

  .card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px}

  .card .name{font-size:12px;text-transform:uppercase;letter-spacing:1px;color:var(--dim);font-weight:700}

  .card .big{font-size:30px;font-weight:800;margin:6px 0 2px}

  .card .big small{font-size:14px;color:var(--dim);font-weight:600}

  .statrow{display:flex;justify-content:space-between;font-size:12px;color:var(--dim);padding:2px 0}

  .statrow b{color:var(--text);font-weight:600}

  .charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:16px;margin-top:8px}

  .panel{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px}

  .panel h2{font-size:14px;margin:0 0 12px;font-weight:700}

  .panel .h2dim{color:var(--dim);font-weight:400;font-size:12px}

  .chartbox{position:relative;height:240px}

  .empty,.loading{text-align:center;padding:80px 20px;color:var(--dim)}

  .err{color:var(--bad)}

  .foot{margin-top:36px;color:var(--dim);font-size:12px;border-top:1px solid var(--border);padding-top:14px}

</style>

</head>

<body>

<script>if(new URLSearchParams(location.search).has(`embed`))document.body.classList.add(`embed`);</script>

<div class="wrap">

  <header class="top">

    <a class="brand" href="<?= $exploreUrl ?>">hCRI<span class="dot">.io</span></a>

    <div style="display:flex;gap:8px">

      <button class="btn" id="copyBtn" title="Copy a shareable link to this report">🔗 Copy link</button>

      <a class="btn ghost" href="<?= $exploreUrl ?>">← Explore</a>

    </div>

  </header>



  <h1>Filtered Set Summary</h1>

  <div class="sub" id="subline">Aggregate metrics for the current filter selection.</div>

  <div class="filters" id="filters"></div>



  <div id="content"><div class="loading">Loading summary…</div></div>



  <div class="foot">

    Aggregated from public reports only — no private data is included, so this link is safe to share with anyone.

    <span id="genat"></span>

  </div>

</div>



<script>

const API = "<?= $apiUrl ?>";

const css = getComputedStyle(document.documentElement);

const C = {

  accent: css.getPropertyValue('--accent').trim() || '#58a6ff',

  good:   css.getPropertyValue('--good').trim()   || '#3fb978',

  warn:   css.getPropertyValue('--warn').trim()   || '#d29922',

  bad:    css.getPropertyValue('--bad').trim()    || '#f85149',

  dim:    css.getPropertyValue('--dim').trim()    || '#8b949e',

  text:   css.getPropertyValue('--text').trim()   || '#e6edf3',

  border: css.getPropertyValue('--border').trim() || '#2d3645',

};



// Copy-link

document.getElementById('copyBtn').addEventListener('click', async () => {

  try { await navigator.clipboard.writeText(location.href);

    const b=document.getElementById('copyBtn'); const t=b.textContent; b.textContent='✓ Copied';

    setTimeout(()=>b.textContent=t,1500);

  } catch(e){}

});



// The set is defined explicitly by the ?r=id.token,... list in the URL.

function renderFilters() { var h=document.getElementById('filters'); if(h) h.innerHTML=''; }

renderFilters();



const fmt = (v, d=0) => v===null||v===undefined ? '—' : Number(v).toLocaleString(undefined,{maximumFractionDigits:d});



function statCard(key, m, decimals) {

  const s = m.stats;

  return `<div class="card">

    <div class="name">${m.label}</div>

    <div class="big">${fmt(s.mean,decimals)}<small> avg</small></div>

    <div class="statrow"><span>n</span><b>${fmt(s.n)}</b></div>

    <div class="statrow"><span>min / max</span><b>${fmt(s.min,decimals)} / ${fmt(s.max,decimals)}</b></div>

    <div class="statrow"><span>median</span><b>${fmt(s.median,decimals)}</b></div>

    <div class="statrow"><span>p25 / p75</span><b>${fmt(s.p25,decimals)} / ${fmt(s.p75,decimals)}</b></div>

    <div class="statrow"><span>std dev</span><b>${fmt(s.std,decimals)}</b></div>

  </div>`;

}



function baseAxis() {

  return {

    grid:{ color: C.border }, ticks:{ color: C.dim, font:{ size:10 } },

  };

}



function histChart(canvas, m, decimals, color) {

  const bins = m.hist.bins;

  new Chart(canvas, {

    type:'bar',

    data:{ labels: bins.map(b=>fmt(b.x0,decimals)),

      datasets:[{ data: bins.map(b=>b.count), backgroundColor: color, borderRadius:3, barPercentage:1, categoryPercentage:0.96 }] },

    options:{ responsive:true, maintainAspectRatio:false,

      plugins:{ legend:{display:false}, tooltip:{ callbacks:{

        title:(it)=>{ const b=bins[it[0].dataIndex]; return `${fmt(b.x0,decimals)} – ${fmt(b.x1,decimals)}`; },

        label:(it)=>`${it.raw} report${it.raw===1?'':'s'}` } } },

      scales:{ x:{ ...baseAxis(), title:{display:true,text:m.label,color:C.dim,font:{size:11}} },

               y:{ ...baseAxis(), beginAtZero:true, title:{display:true,text:'count',color:C.dim,font:{size:11}} } } }

  });

}



function scatterChart(canvas, pts, xl, yl, color) {

  new Chart(canvas, {

    type:'scatter',

    data:{ datasets:[{ data: pts.map(p=>({x:p[0],y:p[1]})), backgroundColor: color+'cc', pointRadius:3, pointHoverRadius:5 }] },

    options:{ responsive:true, maintainAspectRatio:false,

      plugins:{ legend:{display:false}, tooltip:{ callbacks:{ label:(it)=>`${xl} ${it.parsed.x}, ${yl} ${it.parsed.y}` } } },

      scales:{ x:{ ...baseAxis(), title:{display:true,text:xl,color:C.dim,font:{size:11}} },

               y:{ ...baseAxis(), title:{display:true,text:yl,color:C.dim,font:{size:11}} } } }

  });

}



function tintChart(canvas, tint) {

  new Chart(canvas, {

    type:'doughnut',

    data:{ labels:['Rosy (Duv < 0)','Neutral','Green (Duv > 0)'],

      datasets:[{ data:[tint.rosy,tint.neutral,tint.green],

        backgroundColor:[C.bad, C.dim, C.good], borderColor: css.getPropertyValue('--surface').trim(), borderWidth:2 }] },

    options:{ responsive:true, maintainAspectRatio:false,

      plugins:{ legend:{ position:'bottom', labels:{ color:C.dim, font:{size:11}, boxWidth:12 } } } }

  });

}



function render(data) {

  const content = document.getElementById('content');

  document.getElementById('subline').textContent =

    `Aggregate metrics across ${data.count.toLocaleString()} report${data.count===1?'':'s'} in this set.`;

  { const h=document.getElementById('filters'); if(h&&data.count) h.innerHTML='<span class="chip"><b>'+data.count.toLocaleString()+'</b> report'+(data.count===1?'':'s')+' in this set</span>'; }

  if (data.generatedAt) {

    const d = new Date(data.generatedAt);

    document.getElementById('genat').textContent = ' · Generated ' + d.toLocaleString();

  }

  if (!data.count) {

    content.innerHTML = '<div class="empty">No reports could be loaded from this link.</div>';

    return;

  }



  const M = data.metrics;

  const dec = { cct:0, ra:1, r9:1, duv:4, Rf:1, Rg:1 };

  const cardOrder = ['cct','ra','r9','duv','Rf','Rg'];

  const colors = { cct:C.warn, ra:C.good, r9:C.accent, duv:'#a371f7', Rf:C.accent, Rg:'#2ec4b6' };



  let html = '<div class="cards">' + cardOrder.map(k=>statCard(k, M[k], dec[k])).join('') + '</div>';

  html += '<div class="charts">';

  for (const k of cardOrder) {

    html += `<div class="panel"><h2>${M[k].label} <span class="h2dim">— distribution</span></h2>

      <div class="chartbox"><canvas id="h_${k}"></canvas></div></div>`;

  }

  // tint + scatters

  html += `<div class="panel"><h2>Tint balance <span class="h2dim">— by Duv</span></h2>

      <div class="chartbox"><canvas id="tint"></canvas></div></div>`;

  html += `<div class="panel"><h2>CCT vs Duv <span class="h2dim">— chromaticity spread</span></h2>

      <div class="chartbox"><canvas id="s_cctduv"></canvas></div></div>`;

  html += `<div class="panel"><h2>Rf vs Rg <span class="h2dim">— fidelity vs gamut</span></h2>

      <div class="chartbox"><canvas id="s_rfrg"></canvas></div></div>`;

  html += '</div>';

  content.innerHTML = html;



  for (const k of cardOrder) histChart(document.getElementById('h_'+k), M[k], dec[k], colors[k]);

  tintChart(document.getElementById('tint'), data.tint);

  scatterChart(document.getElementById('s_cctduv'), data.scatter.cctDuv, 'CCT (K)', 'Duv', C.warn);

  scatterChart(document.getElementById('s_rfrg'), data.scatter.rfRg, 'Rf', 'Rg', C.accent);

}



(async () => {

  try {

    const rlist = new URLSearchParams(location.search).get('r') || '';

    let tok = ''; try { tok = localStorage.getItem('spd_token') || ''; } catch(e){}

    let url = API + '?summary=1' + (rlist ? '&r=' + encodeURIComponent(rlist) : '');

    if (tok) url += '&_token=' + encodeURIComponent(tok);

    const hdrs = { 'Accept':'application/json' };

    if (tok) hdrs['Authorization'] = 'Bearer ' + tok;

    const res = await fetch(url, { headers: hdrs });

    if (!res.ok) throw new Error('HTTP ' + res.status);

    const data = await res.json();

    if (data.error) throw new Error(data.error);

    render(data);

  } catch (e) {

    document.getElementById('content').innerHTML =

      '<div class="empty err">Could not load summary.<br>' + (e && e.message ? e.message : '') + '</div>';

  }

})();

</script>

</body>

</html>

<?php

    exit;

}

// ── SPA shell ─────────────────────────────────────────────────────────────────

// Open Graph / share preview metadata

$ogScheme = ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https' || (int)($_SERVER['SERVER_PORT'] ?? 0) === 443) ? 'https' : 'http';

$ogHost   = $_SERVER['HTTP_HOST'] ?? 'hcri.io';

$ogBase   = $ogScheme . '://' . $ogHost . $base;

$ogTitle  = 'hCRI.io — High-CRI LED & flashlight spectral analysis';

$ogDesc   = 'Upload, analyze and share LED spectral power distributions with CRI, TM-30 (Rf/Rg), CCT and Duv.';

$ogImage  = $ogBase . 'assets/og-default.png';

$ogUrl    = $ogBase;

$ogType   = 'website';

$shareTok = isset($_GET['share']) ? preg_replace('/[^a-zA-Z0-9_-]/', '', (string)$_GET['share']) : '';

if ($shareTok !== '') {

    try {

        require_once __DIR__ . '/api/_core/db.php';

        require_once __DIR__ . '/api/_core/share_lookup.php';

        $rep = load_shared_report(get_db(), $shareTok);

        if ($rep) {

            $ogTitle = $rep['label'] . ' — hCRI.io';

            $sum = share_metric_summary($rep);

            if ($sum !== '') $ogDesc = $sum;

            $ogUrl  = $ogBase . '?share=' . rawurlencode($shareTok);

            $ogType = 'article';

            if (extension_loaded('gd')) $ogImage = $ogBase . 'index.php/api/og/' . rawurlencode($shareTok) . '.png';

        }

    } catch (\Throwable $e) { /* fall back to site defaults */ }

}

// ── Email confirmation link (?verify=TOKEN) ───────────────────────────────────
if (isset($_GET['verify'])) {
    $vOk = false;
    try {
        require_once __DIR__ . '/api/_core/db.php';
        require_once __DIR__ . '/api/_core/email_verify.php';
        $vOk = hcri_verify_consume(get_db(), (string)$_GET['verify']);
    } catch (\Throwable $e) {}
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store');
    header('Referrer-Policy: no-referrer');
    $vMsg = $vOk ? 'Your email address is confirmed. You can sign in now.'
                 : 'This confirmation link is invalid or has expired. Sign in and choose "resend", and we will send a new one.';
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
       . '<meta name="robots" content="noindex"><title>Confirm email — hCRI.io</title>'
       . '<style>body{font-family:system-ui,sans-serif;background:#0b1218;color:#e6edf3;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}'
       . '.c{max-width:420px;text-align:center}h1{font-size:22px}a{display:inline-block;margin-top:18px;background:#4fd1c5;color:#06222a;padding:12px 22px;border-radius:8px;font-weight:700;text-decoration:none}</style></head>'
       . '<body><div class="c"><h1>' . ($vOk ? 'Email confirmed' : 'Link not valid') . '</h1><p>' . htmlspecialchars($vMsg, ENT_QUOTES) . '</p><a href="/">Go to hCRI.io</a></div></body></html>';
    exit;
}
$reportKey = isset($_GET['report']) ? (string)$_GET['report'] : '';
$reportId  = 0;
if ($reportKey !== '') {
    try {
        require_once __DIR__ . '/api/_core/db.php';
        require_once __DIR__ . '/api/_core/public_id.php';
        $reportId = hcri_rid(get_db(), $reportKey);
        if ($reportId > 0 && hcri_is_legacy_id($reportKey)) {
            // Old numeric link: permanent redirect to the report's new id (public reports, or ones whose share token is in the link).
            $lq = get_db()->prepare('SELECT is_public, share_token FROM reports WHERE id = ?');
            $lq->execute([$reportId]);
            $lr = $lq->fetch();
            $lt = (string)($_GET['t'] ?? '');
            if ($lr && ((int)$lr['is_public'] === 1 || ($lt !== '' && !empty($lr['share_token']) && hash_equals((string)$lr['share_token'], $lt)))) {
                $q = $_GET; $q['report'] = hcri_pid(get_db(), $reportId);
                header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?') . '?' . http_build_query($q), true, 301);
                exit;
            }
        }
    } catch (\Throwable $e) { $reportId = 0; }
}

if ($reportId > 0 && $shareTok === '') {

    try {

        require_once __DIR__ . '/api/_core/db.php';

        require_once __DIR__ . '/api/_core/share_lookup.php';

        $rep = load_public_report(get_db(), $reportId);

        if ($rep) {

            $ogTitle = $rep['label'] . ' — hCRI.io';

            $sum = share_metric_summary($rep);

            if ($sum !== '') $ogDesc = $sum;

            $ogUrl  = $ogBase . '?report=' . rawurlencode($reportKey);

            $ogType = 'article';

            if (extension_loaded('gd')) $ogImage = $ogBase . 'index.php/api/og/r' . rawurlencode($reportKey) . '.png';

        }

    } catch (\Throwable $e) { /* fall back to site defaults */ }

}

$cmpRaw = isset($_GET['compare']) ? (string)$_GET['compare'] : '';

if ($cmpRaw !== '' && $shareTok === '' && $reportId === 0) {

    $cmpValid = [];

    foreach (array_filter(array_map('trim', explode(',', $cmpRaw))) as $cmpEn) {

        if (preg_match('/^[A-Za-z0-9]+(?:\.[a-zA-Z0-9_-]+)?$/', $cmpEn)) $cmpValid[] = $cmpEn;

    }

    $cmpValid = array_slice($cmpValid, 0, 10);

    if (count($cmpValid) >= 2) {

        $cmpList = implode(',', $cmpValid);

        $cmpN    = count($cmpValid);

        $ogTitle = 'Spectral comparison of ' . $cmpN . ' lights — hCRI.io';

        $ogDesc  = 'Overlaid spectral power distributions (SPD) for ' . $cmpN . ' lights, with CCT, CRI, R9 and TM-30 Rf/Rg, on hCRI.io.';

        $ogUrl   = $ogBase . '?compare=' . rawurlencode($cmpList);

        $ogType  = 'article';

        if (extension_loaded('gd')) $ogImage = $ogBase . 'index.php/api/og/compare.png?c=' . rawurlencode($cmpList);

    }

}

// Shared lights (?lights=ID or ?lights=ID,ID,...): one light, or a comparison, previewed with the same card.
$ltRaw = isset($_GET['lights']) ? (string)$_GET['lights'] : '';
// A light opened from Explore (?explore=lights&light=ID[&t=..]) previews like the shared-lights address.
$ltViaExplore = false;
if ($ltRaw === '' && (string)($_GET['explore'] ?? '') === 'lights' && (int)($_GET['light'] ?? 0) > 0) { $ltRaw = (string)(int)$_GET['light']; $ltViaExplore = true; }
if ($ltRaw !== '' && $shareTok === '' && $reportId === 0 && $cmpRaw === '') {
    $ltIds = array_slice(array_values(array_unique(array_filter(array_map('intval', explode(',', $ltRaw))))), 0, 8);
    if ($ltIds) {
        try {
            require_once __DIR__ . '/api/_core/db.php';
            $ltDb = get_db();
            require_once __DIR__ . '/api/_core/lights.php';
            lights_ensure($ltDb);
            $ltTok = lights_parse_tokens($ltDb, (string)($_GET['t'] ?? ''));
            $ltq = $ltDb->prepare('SELECT l.name FROM lights l WHERE l.id = ?');
            $ltRows = [];
            foreach ($ltIds as $ltId) { $ltq->execute([$ltId]); $lr = $ltq->fetch(); if (!$lr) continue; $lr['n'] = count(lights_readings($ltDb, $ltId, false, true, $ltTok)); if ($lr['n'] > 0) $ltRows[] = $lr; }
            if ($ltRows) {
                $ltN = array_sum(array_map(fn($x) => (int)$x['n'], $ltRows));
                if (count($ltRows) === 1) {
                    $ogTitle = $ltRows[0]['name'] . ' — ' . $ltN . ' reading' . ($ltN === 1 ? '' : 's') . ' — hCRI.io';
                    $ogDesc  = $ltN . ' reading' . ($ltN === 1 ? '' : 's') . ' of ' . $ltRows[0]['name'] . ', with CCT, Duv, CRI, R9 and TM-30 trends, on hCRI.io.';
                } else {
                    $ogTitle = 'Comparison of ' . count($ltRows) . ' lights — hCRI.io';
                    $ogDesc  = implode(', ', array_slice(array_map(fn($x) => $x['name'], $ltRows), 0, 4)) . (count($ltRows) > 4 ? ' and more' : '') . ' — ' . $ltN . ' readings compared, on hCRI.io.';
                }
                $ltT = isset($_GET['t']) ? '&t=' . rawurlencode((string)$_GET['t']) : '';
                $ogUrl  = $ogBase . '?lights=' . rawurlencode(implode(',', $ltIds)) . $ltT;
                if ($ltViaExplore) $ogUrl = $ogBase . '?explore=lights&light=' . (int)$ltIds[0] . (isset($_GET['scope']) && $_GET['scope'] === 'public' ? '&scope=public' : '') . $ltT;
                $ogType = 'article';
                if (extension_loaded('gd')) $ogImage = $ogBase . 'index.php/api/og/lights.png?l=' . rawurlencode(implode(',', $ltIds)) . $ltT;
            }
        } catch (\Throwable $e) { /* fall back to site defaults */ }
    }
}

$rtRaw = isset($_GET['runtime']) ? (string)$_GET['runtime'] : '';
// An owner's own comparison address (?explore=runtime&cmp=<curve id>,...) previews like the public link.
if ($rtRaw === '' && (string)($_GET['explore'] ?? '') === 'runtime' && isset($_GET['cmp'])) $rtRaw = (string)$_GET['cmp'];
if ($rtRaw !== '' && $shareTok === '' && $reportId === 0 && $cmpRaw === '') {
    $rtToks = array_slice(array_values(array_filter(array_map('trim', explode(',', $rtRaw)), fn($t) => preg_match('/^[a-f0-9]{16}$/', $t) === 1 || preg_match('/^[a-z0-9-]{1,64}$/', $t) === 1)), 0, 12);
    if ($rtToks) {
        try {
            require_once __DIR__ . '/api/_core/db.php';
            require_once __DIR__ . '/api/_core/runtime_curves.php';
            $rtDb = get_db();
            runtime_curves_ensure($rtDb);
            $rtq = $rtDb->prepare('SELECT label FROM runtime_curves WHERE share_token = ? OR curve_id = ? LIMIT 1');
            $rtLabels = [];
            foreach ($rtToks as $rtT) { $rtq->execute([$rtT, $rtT]); $rl = $rtq->fetchColumn(); if ($rl !== false) $rtLabels[] = (string)$rl; }
            if ($rtLabels) {
                $ogTitle = count($rtLabels) === 1 ? 'Runtime: ' . $rtLabels[0] . ' — hCRI.io' : 'Runtime comparison of ' . count($rtLabels) . ' lights — hCRI.io';
                $ogDesc  = 'Light output over time' . (count($rtLabels) === 1 ? '' : ': ' . implode(', ', array_slice($rtLabels, 0, 4)) . (count($rtLabels) > 4 ? ' and more' : '')) . ', on hCRI.io.';
                $ogUrl   = $ogBase . '?runtime=' . rawurlencode(implode(',', $rtToks));
                $ogType  = 'article';
                if (extension_loaded('gd')) $ogImage = $ogBase . 'index.php/api/og/runtime.png?t=' . rawurlencode(implode(',', $rtToks));
            }
        } catch (\Throwable $e) { /* fall back to site defaults */ }
    }
}

$liveRaw = isset($_GET['live']) ? (string)$_GET['live'] : '';
if (preg_match('/^[a-f0-9]{24}$/', $liveRaw) === 1 && $shareTok === '' && $reportId === 0 && $cmpRaw === '' && $rtRaw === '') {
    try {
        require_once __DIR__ . '/api/_core/db.php';
        require_once __DIR__ . '/api/_core/live_station.php';
        $lvDb = get_db();
        live_ensure($lvDb);
        $lvq = $lvDb->prepare('SELECT * FROM live_stations WHERE token = ? AND enabled = 1');
        $lvq->execute([$liveRaw]);
        $lvr = $lvq->fetch();
        if ($lvr && $lvr['run_id'] !== '') {
            $lvs = live_run_summary($lvr);
            $lvIsRun = $lvs['kind'] === 'run';
            $lvNum = $lvs['last'] === null ? null : (abs($lvs['last']) >= 100 ? (string)round($lvs['last']) : number_format($lvs['last'], 1)) . ' ' . ($lvs['unit'] ?: 'lm');
            $lvState = $lvs['status'] === 'finished' ? ($lvIsRun ? 'finished' : 'stopped') : ($lvs['status'] === 'error' ? 'problem' : ($lvs['stale'] ? 'no data' : ($lvIsRun ? 'live run' : 'live')));
            // latest temperatures (Temp 1..3) sent with the readings, for the preview text
            $lvTemps = [];
            $lvTj = json_decode((string)($lvr['temps'] ?? ''), true);
            if (is_array($lvTj)) foreach ([0, 1, 2, 3] as $lvCh) {
                $lvTv = $lvTj[$lvCh]['values'] ?? null;
                if (!is_array($lvTv)) continue;
                for ($lvI = count($lvTv) - 1; $lvI >= 0; $lvI--) if ($lvTv[$lvI] !== null) {
                    $lvNm = trim((string)($lvTj[$lvCh]['name'] ?? ''));
                    $lvTemps[] = ($lvNm !== '' ? $lvNm : 'Temp ' . ($lvCh + 1)) . ' ' . number_format((float)$lvTv[$lvI], 1) . ' °C';
                    break;
                }
            }
            $lvInfo = live_info($lvr);
            $lvWhat = $lvInfo['title'] !== '' ? $lvInfo['title'] : ($lvIsRun ? ($lvs['label'] !== '' ? $lvs['label'] : 'TKLamp run') : 'Live reading');
            $ogTitle = ($lvs['status'] === 'running' && !$lvs['stale'] ? ($lvIsRun ? 'Live run: ' : 'Live: ') : '') . $lvWhat . ($lvNum ? ' — ' . $lvNum : '') . ($lvTemps ? ($lvNum ? ', ' : ' — ') . $lvTemps[0] : '') . ' — hCRI.io';
            $ogDesc  = 'A TKLamp tester' . ($lvIsRun ? ' recording a run' : ' reading') . ' on hCRI.io: ' . ($lvNum ? 'last reading ' . $lvNum . ', ' : '') . ($lvTemps ? implode(', ', $lvTemps) . ', ' : '') . $lvState . ' when this preview was made.' . ($lvInfo['details'] !== '' ? ' ' . mb_substr(preg_replace('/\s+/', ' ', $lvInfo['details']), 0, 160) : '') . ' Open the link to watch it live.';
            $ogUrl   = $ogBase . '?live=' . $liveRaw;
            $ogType  = 'article';
            if (extension_loaded('gd')) $ogImage = $ogBase . 'index.php/api/og/live.png?t=' . $liveRaw . '&v=' . substr(md5((string)$lvs['lastAt'] . (string)$lvs['status'] . $lvInfo['title']), 0, 8);
        } else {
            $ogTitle = 'Live station — hCRI.io';
            $ogDesc  = 'Watch a TKLamp tester live on hCRI.io.';
        }
    } catch (\Throwable $e) { /* fall back to site defaults */ }
}

$ogH = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');

header('Content-Type: text/html; charset=utf-8');

?><!DOCTYPE html>

<html lang="en">

<head>

<!-- Umami Analytics (privacy-friendly, cookieless -- no consent gating needed) -->

<script defer src="https://cloud.umami.is/script.js" data-website-id="c2604a3e-d016-4010-a5b6-1fc2e009d9cb"></script>

<script>

(function(){

  window.track=function(n,p){try{window.umami&&window.umami.track(n,p||{});}catch(e){}};

  window.trackPage=function(pth,ttl){try{window.umami&&window.umami.track(function(props){return Object.assign({},props,{url:pth,title:ttl||document.title});});}catch(e){}};

})();

</script>

<meta charset="UTF-8">

<!-- viewport-fit=cover lets the page draw under the iOS/notch safe areas
     and is what makes env(safe-area-inset-*) resolve to a real value
     instead of 0 -- without it, content (and anything using those env()
     insets, like the mobile selection bar's bottom padding) can render
     flush against the true edge of the screen, visible/legible through
     Safari's and Firefox's translucent bottom toolbar as the page is
     scrolled or the toolbar collapses. -->

<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">

<meta name="theme-color" content="#060a0f">

<!-- color-scheme tells the browser what its own default canvas should be while the stylesheet is still
     downloading (rendering is blocked until then); without it Safari shows plain white on a cold first load.
     The script below flips it to "light" for light-theme visitors. -->
<meta name="color-scheme" content="dark">

<style id="boot-bg">html,body,#root{background:#060a0f}</style>

<script>
  // Paint the right background immediately (before the stylesheet and the React app load) so a
  // dark-mode visitor never sees a white flash, and a light-mode visitor never sees a dark one.
  // Same key and palette the app itself uses (hcri_theme; see frontend/src/lib/theme.js).
  (function(){
    var bg = '#060a0f', scheme = 'dark';
    try { if (localStorage.getItem('hcri_theme') === 'light') { bg = '#eef2f7'; scheme = 'light'; } } catch (e) {}
    var d = document.documentElement;
    d.style.background = bg;
    var bs = document.getElementById('boot-bg');
    if (bs) bs.textContent = 'html,body,#root{background:' + bg + '}';
    d.style.colorScheme = scheme;
    var cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.setAttribute('content', scheme);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', bg);
  })();
</script>

<style>

@media (max-width: 768px) {

  html, body, #root { height: auto !important; overflow: visible !important; overflow-x: hidden !important; }

}

</style>

<title><?= $ogH($ogTitle) ?></title>

<meta name="description" content="<?= $ogH($ogDesc) ?>">

<link rel="canonical" href="<?= $ogH($ogUrl) ?>">

<link rel="manifest" href="<?= htmlspecialchars($base) ?>assets/manifest.webmanifest">

<meta property="og:type" content="<?= $ogH($ogType) ?>">

<meta property="og:site_name" content="hCRI.io">

<meta property="og:title" content="<?= $ogH($ogTitle) ?>">

<meta property="og:description" content="<?= $ogH($ogDesc) ?>">

<meta property="og:url" content="<?= $ogH($ogUrl) ?>">

<meta property="og:image" content="<?= $ogH($ogImage) ?>">

<meta property="og:image:width" content="1200">

<meta property="og:image:height" content="630">

<meta name="twitter:card" content="summary_large_image">

<meta name="twitter:title" content="<?= $ogH($ogTitle) ?>">

<meta name="twitter:description" content="<?= $ogH($ogDesc) ?>">

<meta name="twitter:image" content="<?= $ogH($ogImage) ?>">

<base href="<?= htmlspecialchars($base) ?>">

<link rel="icon" type="image/x-icon"  href="<?= htmlspecialchars($base) ?>assets/favicon.ico">

<link rel="icon" type="image/png" sizes="32x32"   href="<?= htmlspecialchars($base) ?>assets/favicon-32.png">

<link rel="apple-touch-icon" sizes="192x192"       href="<?= htmlspecialchars($base) ?>assets/favicon-192.png">

<link rel="stylesheet" href="assets/app.css?v=<?php echo filemtime(__DIR__.'/assets/app.css'); ?>">

</head>

<body>

<div id="root"></div>

<script src="assets/hcri-analysis.js?v=<?php echo @filemtime(__DIR__.'/assets/hcri-analysis.js'); ?>"></script>

<script src="assets/hcri-playground.js?v=<?php echo @filemtime(__DIR__.'/assets/hcri-playground.js'); ?>"></script>

<script src="assets/hcri-photo.js?v=<?php echo @filemtime(__DIR__.'/assets/hcri-photo.js'); ?>"></script>

<script src="assets/app.js?v=<?php echo filemtime(__DIR__.'/assets/app.js'); ?>"></script>

</body>

</html>