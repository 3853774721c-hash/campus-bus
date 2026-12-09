#!/usr/bin/env node
/* ============================================================================
 * 校园校车 · 天地图瓦片代理服务器（零第三方依赖，Node.js >= 16）
 *
 * 作用：
 *   1) 托管 public/index.html（「服务器代理版」离线单文件页，页面里没有 tk）；
 *   2) 把 /tiles/<layer>/<z>/<x>/<y>.png 转发到天地图 WMTS，tk 只存在本服务环境变量里，
 *      浏览器源码 / 网络请求里都看不到 tk；
 *   3) 瓦片落盘缓存（默认 7 天），同一片只回源一次，省配额、也快。
 *
 * 启动：
 *   cp tile-proxy.env.example tile-proxy.env   # 填入 TDT_TK
 *   node server.js
 *
 * 也支持纯环境变量：TDT_TK=xxx PORT=8787 node server.js
 * ========================================================================== */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

/* ---------------- 配置 ---------------- */
const ROOT = __dirname;

/** 读取同目录 tile-proxy.env（KEY=VALUE，# 注释；不覆盖已存在的环境变量） */
function loadEnvFile() {
  const file = path.join(ROOT, 'tile-proxy.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnvFile();

const PUBLIC_DIR = path.resolve(ROOT, process.env.PUBLIC_DIR || 'public');
const CACHE_DIR = path.resolve(ROOT, process.env.CACHE_DIR || 'cache');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const TILE_TTL_MS = Number(process.env.TILE_TTL_DAYS || 7) * 24 * 60 * 60 * 1000;
const TILE_TIMEOUT_MS = 12000;
const TDT_TK = String(process.env.TDT_TK || '').trim();
// 天地图「浏览器端」key 会校验请求头：没有浏览器 UA 会返回 403（code 301012）。
// 这里默认伪装成浏览器 UA；如果你在天地图控制台申请的是「服务端」key，可设 TDT_UA= 留空跳过伪装。
const TDT_UA = process.env.TDT_UA !== undefined
  ? String(process.env.TDT_UA)
  : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TDT_REFERER = process.env.TDT_REFERER !== undefined ? String(process.env.TDT_REFERER) : 'http://127.0.0.1:' + (process.env.PORT || 8787) + '/';

const LAYERS = new Set(['vec', 'cva', 'img', 'cia']); // 矢量底图 / 矢量注记 / 影像底图 / 影像注记
const SUBDOMAINS = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'];

/* ---------------- 统计 ---------------- */
const stats = { hits: 0, misses: 0, stale: 0, upstreamErrors: 0, startedAt: Date.now() };
let cacheStatCache = { at: 0, files: 0, bytes: 0 };

/* ---------------- 工具 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function log(...args) {
  console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...args);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** 从缓存目录找已存在的瓦片（扩展名按实际存盘内容而定） */
function findCachedTile(layer, z, x, y) {
  const dir = path.join(CACHE_DIR, layer, String(z), String(x));
  for (const ext of ['.png', '.jpg', '.jpeg', '.bin']) {
    const file = path.join(dir, String(y) + ext);
    try {
      const st = fs.statSync(file);
      if (st.isFile() && st.size > 0) return { file, mtimeMs: st.mtimeMs };
    } catch (_) { /* 不存在 */ }
  }
  return null;
}

function extFromContentType(ct) {
  if (/jpe?g/i.test(ct)) return '.jpg';
  if (/png/i.test(ct)) return '.png';
  return '.bin';
}

/** 统计缓存文件数与大小（30 秒内复用，避免频繁遍历） */
function cacheUsage() {
  if (Date.now() - cacheStatCache.at < 30000) return cacheStatCache;
  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { files++; try { bytes += fs.statSync(p).size; } catch (_) { } }
    }
  };
  walk(CACHE_DIR);
  cacheStatCache = { at: Date.now(), files, bytes };
  return cacheStatCache;
}

/* ---------------- 天地图回源（支持跟随 302） ---------------- */
function fetchUpstream(url, depth = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout: TILE_TIMEOUT_MS,
      headers: {
        ...(TDT_UA ? { 'User-Agent': TDT_UA } : {}),
        ...(TDT_REFERER ? { 'Referer': TDT_REFERER } : {}),
        'Accept': 'image/png,image/jpeg,image/*;q=0.8',
      },
    }, (up) => {
      if ([301, 302, 303, 307, 308].includes(up.statusCode) && up.headers.location && depth < 2) {
        up.resume();
        resolve(fetchUpstream(new URL(up.headers.location, url).toString(), depth + 1));
        return;
      }
      const chunks = [];
      up.on('data', (c) => chunks.push(c));
      up.on('end', () => resolve({
        status: up.statusCode,
        headers: up.headers,
        body: Buffer.concat(chunks),
      }));
      up.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('上游超时')));
    req.on('error', reject);
  });
}

function upstreamTileUrl(layer, z, x, y) {
  const s = SUBDOMAINS[(Number(x) + Number(y) + Number(z)) % SUBDOMAINS.length];
  return 'https://' + s + '.tianditu.gov.cn/' + layer + '_w/wmts' +
    '?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
    '&LAYER=' + layer + '&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles' +
    '&TILECOL=' + x + '&TILEROW=' + y + '&TILEMATRIX=' + z +
    '&tk=' + encodeURIComponent(TDT_TK);
}

/** 处理 /tiles/... —— 命中缓存直接回；否则回源、落盘、再回 */
async function handleTile(req, res, layer, z, x, y) {
  if (!TDT_TK) {
    sendJson(res, 503, { ok: false, error: 'TDT_TK 未配置：请在 tile-proxy.env 或环境变量里设置天地图 tk' });
    return;
  }
  if (!LAYERS.has(layer)) { sendJson(res, 404, { ok: false, error: '未知图层：' + layer }); return; }
  const zi = Number(z);
  if (!Number.isInteger(zi) || zi < 1 || zi > 19) { sendJson(res, 400, { ok: false, error: 'zoom 超出范围' }); return; }
  const xi = Number(x);
  const yi = Number(y);
  const max = 2 ** zi;
  if (!Number.isInteger(xi) || !Number.isInteger(yi) || xi < 0 || yi < 0 || xi >= max || yi >= max) {
    sendJson(res, 400, { ok: false, error: '瓦片行列号非法' });
    return;
  }
  const tilePath = '/tiles/' + layer + '/' + zi + '/' + xi + '/' + yi + '.png';
  const cached = findCachedTile(layer, zi, xi, yi);
  const fresh = cached && (Date.now() - cached.mtimeMs < TILE_TTL_MS);

  const respondFile = (file, cacheState) => {
    fs.readFile(file, (err, buf) => {
      if (err) { sendJson(res, 500, { ok: false, error: '读取缓存失败' }); return; }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=604800, immutable',
        'Access-Control-Allow-Origin': '*',
        'X-Tile-Cache': cacheState,
      });
      res.end(buf);
    });
  };

  if (fresh) { stats.hits++; respondFile(cached.file, 'HIT'); return; }
  if (cached) stats.stale++; // 过期了但先留着，回源失败时兜底

  let up;
  try {
    up = await fetchUpstream(upstreamTileUrl(layer, zi, xi, yi));
  } catch (err) {
    stats.upstreamErrors++;
    log('回源失败', tilePath, '-', err.message);
    if (cached) { respondFile(cached.file, 'STALE'); return; }
    sendJson(res, 502, { ok: false, error: '天地图回源失败：' + err.message });
    return;
  }

  if (up.status !== 200 || !up.body || up.body.length === 0) {
    stats.upstreamErrors++;
    if (cached) { respondFile(cached.file, 'STALE'); return; }
    sendJson(res, 502, { ok: false, error: '天地图返回 ' + up.status });
    return;
  }

  stats.misses++;
  const ct = String(up.headers['content-type'] || 'image/png');
  const file = path.join(CACHE_DIR, layer, String(zi), String(xi), String(yi) + extFromContentType(ct));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, up.body);
  } catch (err) {
    log('缓存写入失败', tilePath, '-', err.message);
  }
  res.writeHead(200, {
    'Content-Type': ct,
    'Content-Length': up.body.length,
    'Cache-Control': 'public, max-age=604800, immutable',
    'Access-Control-Allow-Origin': '*',
    'X-Tile-Cache': 'MISS',
  });
  res.end(up.body);
}

/* ---------------- 静态文件（public/ 里的代理版页面） ---------------- */
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  const relCheck = path.relative(PUBLIC_DIR, file);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) { sendJson(res, 403, { ok: false, error: '禁止访问' }); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      sendJson(res, 404, { ok: false, error: '未找到：' + rel });
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

/* ---------------- 路由 ---------------- */
const TILE_RE = /^\/tiles\/([a-z]+)\/(\d{1,2})\/(\d{1,8})\/(\d{1,8})\.(?:png|jpe?g)$/;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = u.pathname;

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: '只支持 GET/HEAD' });
    return;
  }

  if (pathname === '/health') {
    const usage = cacheUsage();
    sendJson(res, 200, {
      ok: true,
      service: 'campus-bus-tile-proxy',
      version: '1.0.0',
      keyConfigured: !!TDT_TK,
      layers: Array.from(LAYERS),
      port: PORT,
      uptimeSec: Math.round((Date.now() - stats.startedAt) / 1000),
      cache: {
        dir: path.relative(ROOT, CACHE_DIR) || '.',
        ttlDays: Math.round(TILE_TTL_MS / 86400000),
        files: usage.files,
        bytes: usage.bytes,
        hits: stats.hits,
        misses: stats.misses,
        stale: stats.stale,
        upstreamErrors: stats.upstreamErrors,
      },
    });
    return;
  }

  const m = TILE_RE.exec(pathname);
  if (m) {
    handleTile(req, res, m[1], m[2], m[3], m[4]).catch((err) => {
      log('处理瓦片异常', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务器内部错误' });
    });
    return;
  }

  if (pathname.startsWith('/tiles/')) { sendJson(res, 400, { ok: false, error: '瓦片路径格式应为 /tiles/<layer>/<z>/<x>/<y>.png' }); return; }

  serveStatic(req, res, pathname);
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.listen(PORT, HOST, () => {
  log('校园校车 · 天地图瓦片代理已启动');
  log('  监听：http://' + HOST + ':' + PORT);
  log('  页面：' + (fs.existsSync(path.join(PUBLIC_DIR, 'index.html')) ? '已找到 public/index.html' : '⚠ 缺少 public/index.html（先运行 node tools/build-offline.cjs --proxy）'));
  log('  tk  ：' + (TDT_TK ? '已配置（长度 ' + TDT_TK.length + '，不会出现在页面里）' : '⚠ 未配置（/tiles 会返回 503）'));
  log('  缓存：' + CACHE_DIR + '（' + Math.round(TILE_TTL_MS / 86400000) + ' 天过期）');
  log('  健康检查：http://127.0.0.1:' + PORT + '/health');
});

/* 优雅退出（systemd / docker 停止时） */
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log('收到 ' + sig + '，正在退出…');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
