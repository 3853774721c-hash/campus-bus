#!/usr/bin/env node
/**
 * 离线单文件网页验收脚本（tests/verify-offline.cjs）
 * ---------------------------------------------------------------
 * 做什么：用无头 Edge 打开 web/campus-bus-offline.html（file:// 双击即开），
 *         通过页面调试接口 __campusDemo / __offlineEngine 取数，
 *         把渲染結果与 C++ 服务版逐场景对比（tests/_offline-expected.json）。
 * 为什么重要：离线版最容易「界面像、数字不对」，本脚本专门核对
 *         步行圈、接驾/绕行/行程、评分、候选排序、路网折线是否与服务版一致。
 * 用法：node tests/verify-offline.cjs
 *       CAMPUS_EDGE=<msedge 路径> 可覆盖默认 Edge 位置
 * 前置：本机装了 Edge（Windows 自带）；需要联网加载 OSM 瓦片。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const PAGE = path.join(ROOT, 'web', 'campus-bus-offline.html');
const EXPECT_PATH = path.join(ROOT, 'tests', '_offline-expected.json');
const SHOT_DIR = path.join(ROOT, 'tests');
const EDGE = process.env.CAMPUS_EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const DEBUG_PORT = 9337;

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail === undefined ? '' : '   [' + detail + ']'));
}
const near = (a, b, tol = 0.02) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const round = (v, n = 2) => (typeof v === 'number' ? Number(v.toFixed(n)) : v);

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/* ============ 极简 CDP 客户端（与 verify-ui.cjs 同思路，去掉无关依赖） ============ */
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async connect(port, urlPredicate, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    let target = null;
    while (Date.now() < deadline) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
        target = list.find(t => t.type === 'page' && urlPredicate(t.url || ''));
        if (target && target.webSocketDebuggerUrl) break;
      } catch (_) { /* 浏览器还没起来 */ }
      await sleep(200);
    }
    if (!target) throw new Error('未找到 Edge 调试目标（' + port + '）');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('CDP WebSocket 连接失败'));
    });
    const cdp = new CDP(ws);
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined && cdp.pending.has(msg.id)) {
        const { resolve, reject } = cdp.pending.get(msg.id);
        cdp.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) cdp.events.push(msg);
    };
    return cdp;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async ev(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise, returnByValue: true, allowUnsafeEvalBlockedByCSP: false
    });
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails;
      throw new Error('页面脚本异常: ' + (ex.exception && ex.exception.description || ex.text));
    }
    return r.result ? r.result.value : undefined;
  }
  async waitFor(expression, timeoutMs = 15000, label = '') {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      try { if (await this.ev(expression)) return true; } catch (e) { last = e; }
      await sleep(120);
    }
    throw new Error('等待超时' + (label ? '：' + label : '') + (last ? '（' + last.message + '）' : ''));
  }
  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

/* ============ 场景执行：设起终点 → callBus → 等结果 ============ */
async function runMatch(cdp, pickup, dest, extra = {}) {
  const expr = `(async () => {
    const d = window.__campusDemo;
    ${extra.params ? `Object.assign(d.params, ${JSON.stringify(extra.params)});` : ''}
    d.state.pickup = { lat: ${pickup.lat}, lng: ${pickup.lng} };
    d.state.dest   = { lat: ${dest.lat}, lng: ${dest.lng} };
    d.state.destStationName = '';
    d.state.result = null;
    await d.callBus();
    return JSON.parse(JSON.stringify(d.state.result));
  })()`;
  const res = await cdp.ev(expr);
  if (!res) throw new Error('callBus 未返回结果');
  return res;
}

/**
 * 站点坐标 + 东/北偏移（米），在页面里按 __campusDemo.center 换算，
 * 与 tools/make-offline-expected.cjs 生成期望值时的算法完全一致。
 */
async function stationPoint(cdp, name, east = 0, north = 0) {
  const json = await cdp.ev(`(() => {
    const d = window.__campusDemo;
    const st = d.world.stations.find(s => s.name === ${JSON.stringify(name)});
    if (!st) throw new Error('找不到站点：' + ${JSON.stringify(name)});
    const ll = st.latlng || st;
    const k = Math.cos(d.center.lat * Math.PI / 180);
    return JSON.stringify({
      lat: ll.lat + (${north}) / 111320,
      lng: ll.lng + (${east}) / (111320 * k)
    });
  })()`);
  return JSON.parse(json);
}

/* ============ 场景对比（期望值来自 C++ 服务版快照） ============ */
function compareScenario(label, actual, expected) {
  const bestExp = expected.best || null;
  const bestAct = actual.best || null;
  check(label + '：ok=' + expected.ok, actual.ok === expected.ok, 'actual=' + actual.ok);
  if (expected.ok) {
    check(label + '：最佳车辆 ' + (bestExp && bestExp.busId),
      !!bestAct && bestAct.busId === bestExp.busId, bestAct && bestAct.busId);
    for (const [field, zh] of [['pickUpDistance', '接驾'], ['detour', '绕行'], ['score', '评分'], ['rideDistance', '行程']]) {
      check(label + '：' + zh + ' ' + round(bestExp[field]) + ' m/分',
        bestAct && near(bestAct[field], bestExp[field], 0.05),
        bestAct && round(bestAct[field]));
    }
    check(label + '：顺路判定一致',
      bestAct && bestAct.isOnRoute === bestExp.isOnRoute, bestAct && bestAct.isOnRoute);
    check(label + '：方向夹角 ' + round(bestExp.dirAngle, 1) + '°',
      bestAct && near(bestAct.dirAngle, bestExp.dirAngle, 0.01),
      bestAct && round(bestAct.dirAngle, 1));
    const expOrder = expected.candidates.map(c => c.busId).join(',');
    const actOrder = actual.candidates.map(c => c.busId).join(',');
    check(label + '：候选排序与服务版一致', actOrder === expOrder, actOrder);
    check(label + '：可接车辆数 ' + expected.candidates.filter(c => c.allowed).length,
      actual.candidates.filter(c => c.allowed).length === expected.candidates.filter(c => c.allowed).length,
      actual.candidates.filter(c => c.allowed).length);
    // 路网口径下行程折线应是沿路多点（直线口径退化为 2 点）
    if (expected.best && Array.isArray(expected.best.ridePath)) {
      check(label + '：行程折线点数与服务版一致（' + expected.best.ridePath.length + '）',
        bestAct && bestAct.ridePath.length === expected.best.ridePath.length,
        bestAct && bestAct.ridePath.length);
    }
    if (bestExp && bestExp.reasons && bestExp.reasons.length) {
      check(label + '：推荐理由文案与服务版一致', bestAct.reasons[0] === bestExp.reasons[0],
        bestAct && (bestAct.reasons[0] || '').slice(0, 34));
    }
  } else {
    check(label + '：提示文案与服务版一致',
      bestAct === null && actual.message === expected.message, actual.message);
  }
}

/* ============ 主流程 ============ */
(async () => {
  if (!fs.existsSync(PAGE)) throw new Error('找不到离线网页：' + PAGE + '（先运行 node tools/build-offline.cjs）');
  if (!fs.existsSync(EXPECT_PATH)) throw new Error('找不到期望值快照：' + EXPECT_PATH);
  const expected = JSON.parse(fs.readFileSync(EXPECT_PATH, 'utf8'));

  const userDir = path.join(os.tmpdir(), 'cbus-offline-edge-' + Date.now());
  const url = pathToFileURL(PAGE).href;
  const shots = [];

  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--allow-file-access-from-files', '--window-size=1600,1000',
    '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + userDir, url
  ], { stdio: 'ignore' });

  let cdp = null;
  try {
    cdp = await CDP.connect(DEBUG_PORT, u => u.startsWith('file:'));
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

    console.log('== 0. 双击打开单文件网页 ==');
    await cdp.waitFor('!!(window.__campusDemo && window.__campusDemo.ready)', 20000, '离线引擎就绪');
    // 立刻暂停车辆模拟，保证与 C++ 快照（初始位置）一致；再重置一次世界，确定起点。
    await cdp.ev('(async () => { const d = window.__campusDemo; d.state.paused = true; await fetch("api/reset"); return true; })()');
    await sleep(300);
    check('单文件版加载成功（无致命错误层）', await cdp.ev('(() => { const f = document.getElementById("fatal"); return !!f && f.classList.contains("hidden") && getComputedStyle(f).display === "none"; })()'));
    check('页面没有外链 app.js / vendor 脚本', await cdp.ev('!document.querySelector(\'script[src*="app.js"]\') && !document.querySelector(\'script[src*="vendor/leaflet.js"]\')'));

    console.log('\n== 1. 校区数据与地图渲染 ==');
    const meta = await cdp.ev('JSON.stringify({ name: __campusDemo.campusName, title: document.title, stations: __campusDemo.world.stations.length, buses: __campusDemo.world.buses.length, roads: __campusDemo.roads, dm: __campusDemo.distanceMode, base: __campusDemo.basemap, zoom: !!document.querySelector(".leaflet-control-zoom") })');
    const info = JSON.parse(meta);
    check('校区数据：南昌大学前湖校区', String(info.name).indexOf('南昌大学') >= 0, info.name);
    check('网页标题含校区名', String(info.title).indexOf('南昌大学') >= 0, info.title);
    check('站点 25 个（真实校园站点，来自 web/data/ncuh-campus.json）', info.stations === 25, info.stations);
    check('车辆 10 辆（数据文件自带车表）', info.buses === 10, info.buses);
    check('模拟路网 25 节点 / 25 边', info.roads && info.roads.nodes.length === 25 && info.roads.edges.length === 25,
      info.roads && (info.roads.nodes.length + '/' + info.roads.edges.length));
    // 「接入实际站点」验收：站点名称是真实校园地标，且不落在校外的前湖迎宾馆
    const names = await cdp.ev('__campusDemo.world.stations.map(s => s.name).join("|")');
    const landmarks = ['正门（一号门）', '图书馆', '基础实验大楼', '天健园（九食堂）', '研究生院', '昌海楼',
      '医学院白帆广场', '一食堂', '教学主楼', '外经楼', '法学楼', '艺术楼', '正气广场', '体育馆', '体育场',
      '三号门', '游泳馆', '校医院', '商业街', '四号门', '足球场'];
    const missing = landmarks.filter(n => names.indexOf(n) < 0);
    check('站点均为真实校园地标（' + landmarks.length + ' 个）', missing.length === 0, 'missing=' + missing.join(','));
    const hotelDist = await cdp.ev(`(() => {
      const hotel = { lat: 28.6600506, lng: 115.8034046 };
      const R = 6371000, rad = d => d * Math.PI / 180;
      let min = Infinity, who = '';
      for (const s of __campusDemo.world.stations) {
        const ll = s.latlng;
        const a = Math.sin(rad(ll.lat - hotel.lat) / 2) ** 2 +
          Math.cos(rad(hotel.lat)) * Math.cos(rad(ll.lat)) * Math.sin(rad(ll.lng - hotel.lng) / 2) ** 2;
        const d = 2 * R * Math.asin(Math.sqrt(a));
        if (d < min) { min = d; who = s.name; }
      }
      return JSON.stringify({ min: Math.round(min), who });
    })()`);
    const hd = JSON.parse(hotelDist);
    check('无站点落在前湖迎宾馆附近（最近 ' + hd.min + ' m：' + hd.who + '）', hd.min > 150, hd.min + 'm');
    check('默认距离口径 = 路网（1）', info.dm === 1, info.dm);
    check('默认底图 = 天地图', info.base === 'tdt', info.base);
    check('地图缩放控件 +/− 存在', info.zoom);
    check('天地图 = 矢量 + 注记两层', (await cdp.ev('document.querySelectorAll("#map .leaflet-tile-pane > .leaflet-layer").length')) === 2,
      await cdp.ev('document.querySelectorAll("#map .leaflet-tile-pane > .leaflet-layer").length'));
    await cdp.waitFor('document.querySelectorAll(".leaflet-tile-loaded").length > 0', 12000, '天地图瓦片加载');
    check('天地图底图瓦片已加载（联网可用）', await cdp.ev('document.querySelectorAll(".leaflet-tile-loaded").length > 0'),
      await cdp.ev('document.querySelectorAll(".leaflet-tile-loaded").length'));
    check('路网图层已绘制（25 边 × 双层线）', (await cdp.ev('__campusDemo.roadLines')) === 50, await cdp.ev('__campusDemo.roadLines'));
    // 等大部分瓦片就位再截图，交付给用户看的图才完整
    try { await cdp.waitFor('document.querySelectorAll(".leaflet-tile-loaded").length >= 9', 15000, '瓦片铺满'); } catch (_) { }
    await sleep(600);
    shots.push(await cdp.shot(path.join(SHOT_DIR, '_offline-0-initial.png')));

    console.log('\n== 2. 场景一：图书馆西南 40m → 医学院白帆广场（路网口径，顺路优先） ==');
    const pkLib = await stationPoint(cdp, '图书馆', -20, -35);
    const dsMed = await stationPoint(cdp, '医学院白帆广场');
    const s1 = await runMatch(cdp, pkLib, dsMed);
    compareScenario('场景一', s1, expected.s1);
    shots.push(await cdp.shot(path.join(SHOT_DIR, '_offline-1-scenario1.png')));

    console.log('\n== 3. 场景二：体育场西南 → 一食堂（满员车辆近但不可接） ==');
    const s2 = await runMatch(cdp, await stationPoint(cdp, '体育场', -25, -25), await stationPoint(cdp, '一食堂'));
    compareScenario('场景二', s2, expected.s2);

    console.log('\n== 4. 场景三：外经楼西南 → 正门（一号门）（不顺路但近） ==');
    const pkJw = await stationPoint(cdp, '外经楼', -25, -25);
    const dsGate = await stationPoint(cdp, '正门（一号门）');
    const s3 = await runMatch(cdp, pkJw, dsGate);
    compareScenario('场景三', s3, expected.s3);

    console.log('\n== 5. 场景三调参：顺路夹角阈值 60 → 70（B-01 变顺路并翻到第一） ==');
    const s3t = await runMatch(cdp, pkJw, dsGate, { params: { angleThreshold: 70 } });
    compareScenario('阈值 70', s3t, expected.s3t);
    check('阈值 70 后最佳车辆翻转为最终答案', !!s3t.best && s3t.best.busId === (expected.s3t.best && expected.s3t.best.busId));
    check('阈值 70 后最佳车辆确为「近距不顺路」那辆', !!s3t.best && s3t.best.isOnRoute === true && s3t.best.busId === 'B-01',
      s3t.best && s3t.best.busId);

    console.log('\n== 6. 距离口径切换：路网 → 直线（旧版对照） ==');
    const s1line = await runMatch(cdp, pkLib, dsMed, { params: { distanceMode: 0, angleThreshold: 60 } });
    compareScenario('直线口径', s1line, expected.s1line);
    check('直线口径下页面口径显示为「直线」', (await cdp.ev('__campusDemo.distanceMode')) === 0, await cdp.ev('__campusDemo.distanceMode'));
    shots.push(await cdp.shot(path.join(SHOT_DIR, '_offline-2-line-mode.png')));
    // 切回默认口径，避免影响后续底图截图
    await cdp.ev('(async () => { const d = window.__campusDemo; d.params.distanceMode = 1; await d.refreshResult(); return true; })()');

    console.log('\n== 7. 底图切换：天地图 → 天地图影像 → OSM → Esri影像 → 天地图 ==');
    for (const base of ['tdtsat', 'osm', 'esri', 'tdt']) {
      await cdp.ev(`document.querySelector('#basemapSwitch .bm-btn[data-base="${base}"]').click()`);
      await sleep(600);
      check('底图切换到 ' + base, (await cdp.ev('__campusDemo.basemap')) === base, await cdp.ev('__campusDemo.basemap'));
    }
    await cdp.waitFor('document.querySelectorAll(".leaflet-tile-loaded").length > 0', 10000, '切换后瓦片加载');
    check('切换底图后瓦片仍然加载', await cdp.ev('document.querySelectorAll(".leaflet-tile-loaded").length > 0'),
      await cdp.ev('document.querySelectorAll(".leaflet-tile-loaded").length'));

    console.log('\n== 8. 修改参数/重新呼叫仍走同一引擎 ==');
    const again = await runMatch(cdp, pkLib, dsMed, { params: { angleThreshold: 60 } });
    check('参数改动后重新呼叫结果一致', !!again.best && again.best.busId === s1.best.busId && near(again.best.score, s1.best.score, 0.01),
      again.best && (again.best.busId + ' / ' + round(again.best.score)));

    /* ============ 汇总 ============ */
    const passed = checks.filter(c => c.ok).length;
    const total = checks.length;
    const failed = checks.filter(c => !c.ok);
    const report = {
      when: new Date().toISOString(),
      page: PAGE,
      passed, total,
      results: checks,
      screenshots: shots
    };
    fs.writeFileSync(path.join(ROOT, 'tests', '_offline-verify.json'), JSON.stringify(report, null, 2));
    console.log('\n================================================');
    console.log('离线网页验收：' + passed + ' / ' + total + ' 项通过');
    if (failed.length) {
      console.log('失败项：');
      failed.forEach(f => console.log('  - ' + f.name + '   [' + f.detail + ']'));
    }
    console.log('截图：' + shots.map(s => path.basename(s)).join('、'));
    console.log('明细：tests/_offline-verify.json');
    console.log('================================================');
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    if (cdp) cdp.close();
    edge.kill();
    await sleep(400);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (_) { }
  }
})().catch(err => {
  console.error('[verify-offline] 失败：' + (err && err.stack || err));
  process.exitCode = 1;
});
