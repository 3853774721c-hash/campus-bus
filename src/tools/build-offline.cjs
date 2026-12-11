#!/usr/bin/env node
/**
 * 把「服务版网页」打包成「离线单文件网页」（tools/build-offline.cjs）
 * ---------------------------------------------------------------
 * 产物：web/campus-bus-offline.html —— 双击即开，不需要 C++ 服务、不需要本地服务器。
 * 原理：把 Leaflet(JS+CSS+图标)、校区数据、离线引擎(offline-engine.js)、app.js
 *       全部内联进一个 HTML；offline-engine.js 接管 fetch('api/*')，在内存里跑同一套
 *       匹配/路网算法，因此界面与数字和服务版一致。
 * 用法：node tools/build-offline.cjs [--out web/campus-bus-offline.html] [--proxy]
 *   --proxy：生成「服务器代理版」——注入 window.TDT_PROXY_BASE=''（同源 /tiles/...），
 *            并抹掉页面里的天地图 tk。供 deploy/tile-proxy 服务端托管，浏览器看不到 tk。
 *            默认输出 deploy/tile-proxy/public/index.html。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const VENDOR = path.join(WEB, 'vendor');
const DATA_FILE = path.join(WEB, 'data', 'ncuh-campus.json');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const PROXY = process.argv.includes('--proxy');
const OUT = path.resolve(ROOT, arg('--out', PROXY
  ? path.join('deploy', 'tile-proxy', 'public', 'index.html')
  : path.join('web', 'campus-bus-offline.html')));

function read(file) {
  if (!fs.existsSync(file)) throw new Error('缺少文件：' + file);
  return fs.readFileSync(file, 'utf8');
}

/* ---------- 1. 内联 Leaflet CSS，并把 images/*.png 转成 data URI ---------- */
function inlineLeafletCss() {
  let css = read(path.join(VENDOR, 'leaflet.css'));
  const imgRe = /url\(\s*['"]?images\/([^'")?]+)(?:\?[^'")]*)?['"]?\s*\)/g;
  let n = 0;
  css = css.replace(imgRe, (m, file) => {
    const p = path.join(VENDOR, 'images', file);
    if (!fs.existsSync(p)) throw new Error('Leaflet CSS 引用的图片不存在：' + p);
    const b64 = fs.readFileSync(p).toString('base64');
    n++;
    return 'url(data:image/png;base64,' + b64 + ')';
  });
  console.log('  leaflet.css：内联 ' + n + ' 张图标（data URI）');
  // 允许 `url(#default#VML)` 这类文档内片段引用（IE 兼容残留），只要求不再有图片文件路径
  const left = (css.match(/url\(\s*['"]?([^'")]+)/g) || [])
    .filter(u => !/url\(\s*['"]?(data:|#)/.test(u));
  if (left.length) throw new Error('leaflet.css 仍有未内联的 url()：' + left.join(', '));
  return css;
}

/* ---------- 2. 内联 Leaflet JS ---------- */
function inlineLeafletJs() {
  const js = read(path.join(VENDOR, 'leaflet.js'));
  console.log('  leaflet.js：' + (js.length / 1024).toFixed(1) + ' KB');
  return js;
}

/* ---------- 3. app.js 打补丁（离线版没有坐标采集页） ---------- */
function patchAppJs(src) {
  const before = src;
  src = src.replace(
    "pickerBtn.addEventListener('click', () => window.open('coord-picker.html', '_blank'));",
    "pickerBtn.addEventListener('click', () => alert('离线单文件版不含坐标采集页；请用服务版（run.bat）打开 http://127.0.0.1:8765/coord-picker.html 校准站点，再重新生成本页面。'));"
  );
  if (src === before) throw new Error('app.js 补丁未生效：找不到 pickerBtn 的 window.open 语句');
  if (PROXY) {
    // 服务器代理版：页面里不能留 tk（浏览器能看到源码），由服务端注入代理地址
    const tkBefore = src;
    src = src.replace(/const TIANDITU_TK = '[^']*';/, "const TIANDITU_TK = '';");
    if (src === tkBefore) throw new Error('app.js 里找不到 TIANDITU_TK 常量，无法在代理版中抹掉 tk');
  }
  return src;
}

/* ---------- 4. 主流程 ---------- */
function main() {
  console.log('构建离线单文件网页…');
  const html = read(path.join(WEB, 'index.html'));
  const appJs = patchAppJs(read(path.join(WEB, 'app.js')));
  const engineJs = read(path.join(WEB, 'offline-engine.js'));
  const data = JSON.parse(read(DATA_FILE));

  // 数据/引擎/页面脚本里的 `</script>` 会提前截断 <script>，转义一下（正常文件里不应出现）
  const esc = s => {
    if (s.indexOf('</script') >= 0) throw new Error('脚本内容包含 </script>，需要手工处理');
    return s;
  };

  // ---- 替换 CSS 外链 ----
  const cssLink = '<link rel="stylesheet" href="vendor/leaflet.css" />';
  if (html.indexOf(cssLink) < 0) throw new Error('index.html 里找不到 Leaflet CSS 外链');
  let out = html.replace(cssLink, '<style>\n/* Leaflet 1.9.4（已内联，图片为 data URI） */\n' +
    inlineLeafletCss() + '\n</style>');

  // ---- 替换 Leaflet JS + CDN 回退脚本 ----
  const leafletScript = '<script src="vendor/leaflet.js"></script>';
  if (out.indexOf(leafletScript) < 0) throw new Error('index.html 里找不到 Leaflet JS 外链');
  out = out.replace(leafletScript, '<script>\n' + esc(inlineLeafletJs()) + '\n</script>');

  const cdnFallback = /<script>\s*\/\* 本地 Leaflet 缺失时[\s\S]*?<\/script>/;
  if (!cdnFallback.test(out)) throw new Error('index.html 里找不到 Leaflet CDN 回退脚本块');
  out = out.replace(cdnFallback, '<!-- 离线单文件版：Leaflet 已内联，无需 CDN 回退 -->');

  // ---- 替换 app.js：数据 + 离线引擎 + 页面脚本 ----
  const appScript = '<script src="app.js"></script>';
  if (out.indexOf(appScript) < 0) throw new Error('index.html 里找不到 app.js 外链');
  const dataScript = '<script>window.__CAMPUS_JSON__ = ' + JSON.stringify(data) + ';</script>';
  const proxyScript = PROXY ? '\n<script>window.TDT_PROXY_BASE = "";</script>' : '';
  out = out.replace(appScript,
    dataScript + proxyScript + '\n<script>\n/* 离线引擎：在浏览器内存里复刻 C++ 引擎 + HTTP 接口，接管 fetch("api/*") */\n' +
    esc(engineJs) + '\n</script>\n<script>\n/* app.js（页面交互，原样复用，仅坐标采集页按钮改为提示） */\n' +
    esc(appJs) + '\n</script>');

  // ---- 副标题：说明这是离线版 / 代理版 ----
  const subOld = '· C++ 引擎 + 本地服务（站点为真实校园地标，环线为示意）';
  if (out.indexOf(subOld) < 0) throw new Error('index.html 副标题文案变了：找不到「' + subOld + '」');
  out = out.replace(subOld, PROXY
    ? '· C++ 引擎（服务器代理版：天地图瓦片由服务端转发，浏览器不含 tk）'
    : '· C++ 引擎（离线单文件版：双击即用，无需服务）');

  // ---- 生成结果自检：不应再有外部本地文件依赖 ----
  const bad = [];
  if (/<script[^>]+src=/.test(out)) bad.push('仍有外链 <script src=…>');
  if (/<link[^>]+href=/.test(out)) bad.push('仍有外链 <link href=…>');
  if (out.indexOf('__CAMPUS_JSON__') < 0) bad.push('缺少内联校区数据');
  if (out.indexOf('__offlineEngine') < 0) bad.push('缺少离线引擎');
  if (PROXY) {
    if (out.indexOf('window.TDT_PROXY_BASE') < 0) bad.push('代理版缺少 TDT_PROXY_BASE 注入');
    if (out.indexOf("const TIANDITU_TK = '';") < 0) bad.push('代理版未能清空 TIANDITU_TK');
    if (out.indexOf("const TIANDITU_TK = '';") < 0) bad.push('代理版未能清空 TIANDITU_TK');
  }
  if (bad.length) throw new Error('生成结果自检失败：' + bad.join('；'));

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, out, 'utf8');
  console.log('  OK：' + path.relative(ROOT, OUT) + '（' + out.length + ' 字节 / ' +
    (out.length / 1024 / 1024).toFixed(2) + ' MB）');
  console.log(PROXY
    ? '  服务器代理版：需由 deploy/tile-proxy 托管（见该目录 README）；不要直接双击打开'
    : '  双击打开即可使用；重新构建：node tools/build-offline.cjs');
}

try {
  main();
} catch (err) {
  console.error('[build-offline] 失败：' + err.message);
  process.exitCode = 1;
}
