/* =====================================================================
 * 端到端 UI 验收脚本（C++ 引擎版）
 * ---------------------------------------------------------------------
 * 运行前先启动服务：双击 run.bat（或手动 campus_bus.exe --port 8799）
 * 运行：node tests/verify-ui.cjs
 *
 * 原理：本机 Edge --headless + CDP 打开 http://127.0.0.1:8799/，
 *       自动执行 TEST_SCENARIOS.md 的三个场景、参数调优、开发者新增站点、
 *       路网距离口径 / 直线口径切换，每一步截图到 tests/_ui-*.png。
 * 产出：控制台 PASS/FAIL 表、tests/_ui-verify.json、tests/_ui-*.png
 * 依赖：Windows + Edge（无第三方 npm 包，Node 22+ 自带 WebSocket/fetch）
 * 环境变量：EDGE=浏览器路径；CAMPUS_BUS_URL=服务地址（默认 http://127.0.0.1:8799）
 * ===================================================================== */
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = (process.env.CAMPUS_BUS_URL || 'http://127.0.0.1:8799').replace(/\/$/, '');
const PAGE_URL = BASE_URL + '/';
const PORT = 9444;
const ROOT = __dirname;

const checks = [];
const shots = [];
const data = {};
let cdp = null;
let proc = null;
let profileDir = '';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '   [' + detail + ']' : ''));
}
function near(a, b, tol) {
  return Number.isFinite(a) && Math.abs(a - b) <= (tol === undefined ? 2 : tol);
}
const round = v => Math.round(v);
/** 从「1 个：图书馆(85m)」里取某站点的距离（米），返回 null 表示不包含该站 */
function infoDist(text, name) {
  const m = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\((\\d+)m\\)').exec(text || '');
  return m ? Number(m[1]) : null;
}

/* ----------------------------- CDP 极简客户端 ----------------------------- */
class CDP {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.seq = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = () => rej(new Error('WebSocket connect failed')); });
    this.ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error))); else p.res(msg.result);
      }
    };
  }
  send(method, params) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('CDP timeout: ' + method)); }
      }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || JSON.stringify(d).slice(0, 400);
      throw new Error('EVAL: ' + desc);
    }
    return r.result.value;
  }
  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ROOT, file), Buffer.from(r.data, 'base64'));
    shots.push(file);
  }
}

/** 轮询页面表达式直到为真；超时返回 false（不抛错） */
async function poll(expression, timeoutMs) {
  const deadline = Date.now() + (timeoutMs === undefined ? 8000 : timeoutMs);
  while (Date.now() < deadline) {
    try { if (await cdp.eval(expression)) return true; } catch (e) { /* 页面还没就绪 */ }
    await sleep(80);
  }
  return false;
}

async function waitReady() {
  try {
    const ok = await poll('!!(window.__campusDemo && __campusDemo.ready && __campusDemo.world && __campusDemo.world.buses.length)', 30000);
    if (ok) return;
  } catch (e) { /* ignore */ }
  throw new Error('页面 30 秒内没有启动完成（__campusDemo.ready 一直为 false）——服务是否已启动？');
}

/* 每个场景都从「刷新 → 暂停 → 重置」开始，保证和 TEST_SCENARIOS.md 的初始态一致 */
async function fresh() {
  await cdp.send('Page.reload', { ignoreCache: false });
  await sleep(250);
  try {
    await waitReady();
  } catch (e) {
    // 连续刷新偶尔会撞上 Edge 的导航竞态（页面停在空白），再刷一次兜底
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(400);
    await waitReady();
  }
  await cdp.eval('(function(){ if (!__campusDemo.state.paused) document.querySelector("#pauseBtn").click(); return __campusDemo.state.paused; })()');
  await cdp.eval('document.querySelector("#resetBtn").click(); true');
  const ok = await poll('__campusDemo.state.result === null && __campusDemo.world.stations.length === 14 && ' +
    '__campusDemo.world.buses.length === 10 && Math.abs(__campusDemo.world.buses[0].s) < 1e-9', 10000);
  if (!ok) throw new Error('重置后 10 秒内未回到初始状态');
  await sleep(80);
}

/* 真实鼠标点击地图上的 (east, north)（米制偏移）；没点中时退回 map.fire('click') */
async function clickLatLng(east, north) {
  const pt = await cdp.eval(
    '(function(){var D=__campusDemo, m=D.map, ll=D.ll(' + east + ',' + north + ');' +
    'var p=m.latLngToContainerPoint([ll.lat,ll.lng]); var r=document.getElementById("map").getBoundingClientRect();' +
    'return {x:Math.round(r.left+p.x), y:Math.round(r.top+p.y), lat:ll.lat, lng:ll.lng,' +
    ' mode:D.state.mode, n:D.world.stations.length};})()'
  );
  const okExpr = pt.mode === 'addStation'
    ? '__campusDemo.world.stations.length > ' + pt.n
    : pt.mode === 'dest'
      ? '!!__campusDemo.state.dest && Math.abs(__campusDemo.state.dest.lat - ' + pt.lat + ') < 1e-9'
      : '!!__campusDemo.state.pickup && Math.abs(__campusDemo.state.pickup.lat - ' + pt.lat + ') < 1e-9';
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 });
  if (await poll(okExpr, 900)) return 'mouse';
  await cdp.eval('__campusDemo.map.fire("click", {latlng: L.latLng(' + pt.lat + ',' + pt.lng + ')}); true');
  if (await poll(okExpr, 8000)) return 'fired';
  return 'miss';
}

async function pickDest(name) {
  const ok = await cdp.eval(
    '(function(){var st=__campusDemo.world.stations.find(function(s){return s.name===' + JSON.stringify(name) + ';});' +
    'if(!st) return false; var sel=document.querySelector("#destSelect"); sel.value=st.id;' +
    'sel.dispatchEvent(new Event("change",{bubbles:true})); return sel.value===st.id;})()'
  );
  if (!ok) throw new Error('目的地下拉框里找不到站点：' + name);
  await poll('__campusDemo.state.destStationName === ' + JSON.stringify(name), 4000);
}
async function callBus() {
  await cdp.eval('(function(){__campusDemo.state.result=null; document.querySelector("#callBtn").click(); return true;})()');
  const ok = await poll('!!__campusDemo.state.result', 12000);
  if (!ok) throw new Error('点击「呼叫校车」后 12 秒内没有返回结果');
  await sleep(60);
}
async function setParam(id, value) {
  await cdp.eval(
    '(function(){var el=document.getElementById(' + JSON.stringify(id) + '); el.value=' + JSON.stringify(String(value)) + ';' +
    'el.dispatchEvent(new Event("input",{bubbles:true})); return el.value;})()'
  );
  const ok = await poll('!!__campusDemo.state.result && !!__campusDemo.state.result.params && ' +
    '__campusDemo.state.result.params.angleThreshold === ' + Number(value), 10000);
  if (!ok) throw new Error('调参后 10 秒内没有重新算出结果');
  await sleep(60);
}
async function readResult() {
  return cdp.eval(
    '(function(){var r=__campusDemo.state.result; if(!r) return {none:true};' +
    'function m(c){return {name:c.busName, id:c.busId, pickup:Math.round(c.pickUpDistance), detour:Math.round(c.detour),' +
    ' walk:Math.round(c.walkDistance), angle:Math.round(c.dirAngle), score:Math.round(c.score), onRoute:!!c.isOnRoute, allowed:!!c.allowed, status:c.status,' +
    ' ridePts:(c.ridePath||[]).length, rideDist:Math.round(c.rideDistance||0)};}' +
    'return {ok:!!r.ok, msg:(document.querySelector("#callMsg")||{}).textContent||"",' +
    ' info:(document.querySelector("#infoStations")||{}).textContent||"",' +
    ' best:r.best?m(r.best):null, allowed:r.candidates.filter(function(c){return c.allowed;}).map(m),' +
    ' rejected:r.candidates.filter(function(c){return !c.allowed;}).map(m),' +
    ' selected:__campusDemo.state.selectedBusId, angleThreshold:__campusDemo.params.angleThreshold,' +
    ' resultText:(document.querySelector("#result")||{}).innerText||""};})()'
  );
}
async function scrollPanelTo(selector) {
  try { await cdp.eval('(function(){var el=document.querySelector(' + JSON.stringify(selector) + '); if(el) el.scrollIntoView({block:"start"}); return !!el;})()'); } catch (e) { /* ignore */ }
  await sleep(120);
}

/** 前置检查：C++ 服务是否已启动 */
async function waitService() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(BASE_URL + '/api/health');
      const j = await r.json();
      if (j && j.ok) return j;
    } catch (e) { /* 服务还没起来 */ }
    await sleep(250);
  }
  throw new Error('连不上 C++ 引擎服务 ' + BASE_URL + '，请先运行 run.bat（或 campus_bus.exe）启动服务');
}

/* ---------------------------------------------------------------- 主流程 ---- */
(async () => {
  console.log('== 0. 检查 C++ 服务并启动无头 Edge ==');
  const health = await waitService();
  check('C++ 引擎服务健康检查 /api/health', health.ok === true && health.engine === 'c++', JSON.stringify(health));
  if (!fs.existsSync(EDGE)) throw new Error('找不到 Edge：' + EDGE + '（可用环境变量 EDGE 指定路径）');
  profileDir = path.join(process.env.TEMP, 'campus-ui-verify-' + Date.now());
  proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking',
    '--remote-debugging-port=' + PORT, '--remote-allow-origins=*',
    '--user-data-dir=' + profileDir, '--window-size=1680,1200', PAGE_URL
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      target = list.find(t => t.type === 'page' && (t.url || '').startsWith(BASE_URL));
      if (target) break;
    } catch (e) { /* 端点还没起来 */ }
    await sleep(250);
  }
  if (!target) throw new Error('连不上 Edge 调试端口 ' + PORT);
  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await waitReady();
  check('页面由 C++ 服务托管并启动完成（#fatal 未触发）', await cdp.eval('__campusDemo.ready === true && document.querySelector("#fatal").classList.contains("hidden")'));

  /* ---- 1. 结构自检 ---- */
  console.log('\n== 1. 界面结构自检 ==');
  await fresh();
  const struct = await cdp.eval(
    '(function(){var w=__campusDemo.world;' +
    'var zc=document.querySelectorAll(".leaflet-control-zoom a");' +
    'return {buses:w.buses.length, stations:w.stations.length,' +
    ' busMarkers:document.querySelectorAll(".bus-div").length,' +
    ' zoomButtons:Array.prototype.map.call(zc,function(a){return a.textContent.trim();}),' +
    ' callBtn:!!document.querySelector("#callBtn"), resetBtn:!!document.querySelector("#resetBtn"),' +
    ' pauseBtn:!!document.querySelector("#pauseBtn"), devToggle:!!document.querySelector("#devToggle"),' +
    ' destOptions:document.querySelectorAll("#destSelect option").length-1,' +
    ' stationRows:document.querySelectorAll("#stationList .st-row").length,' +
    ' roadNodes:(w.roads&&w.roads.nodes)?w.roads.nodes.length:-1,' +
    ' roadEdges:(w.roads&&w.roads.edges)?w.roads.edges.length:-1,' +
    ' roadLines:__campusDemo.roadLines, distMode:__campusDemo.distanceMode,' +
    ' dmActive:(document.querySelector("#distModeSeg .seg-btn.active")||{}).getAttribute' +
    '  ?document.querySelector("#distModeSeg .seg-btn.active").getAttribute("data-distmode"):"-"};})()'
  );
  data.structure = struct;
  check('地图左上角有 + / − 缩放控件', struct.zoomButtons.length === 2 && struct.zoomButtons[0] === '+' && struct.zoomButtons[1] === '−', struct.zoomButtons.join(' '));
  check('车辆 10 辆', struct.buses === 10, 'world.buses=' + struct.buses);
  check('站点 14 个', struct.stations === 14, 'world.stations=' + struct.stations);
  check('地图上渲染出 10 个车辆图钉', struct.busMarkers === 10, 'DOM=' + struct.busMarkers);
  check('目的地下拉框 14 个站点选项', struct.destOptions === 14, 'options=' + struct.destOptions);
  check('开发者站点列表 14 行（每行含改名/移此/删除）', struct.stationRows === 14, 'rows=' + struct.stationRows);
  check('路网图层：14 个节点 / 20 条边（40 条线段含内芯）', struct.roadNodes === 14 && struct.roadEdges === 20 && struct.roadLines === 40,
    struct.roadNodes + '/' + struct.roadEdges + ' lines=' + struct.roadLines);
  check('距离口径默认 = 路网（distanceMode=1，按钮高亮）', struct.distMode === 1 && struct.dmActive === '1',
    'mode=' + struct.distMode + ' active=' + struct.dmActive);
  await cdp.shot('_ui-0-initial.png');

  /* ---- 2. 场景一：顺路优先 ---- */
  console.log('\n== 2. 场景一：顺路优先（图书馆西南 → 南门）==');
  await fresh();
  const clickMode1 = await clickLatLng(60, 180);
  await pickDest('南门');
  await callBus();
  const r1 = await readResult();
  data.scenario1 = r1;
  const names1 = r1.allowed.map(c => c.name).join(',');
  check('真实点击地图设置了「我的位置」', clickMode1 === 'mouse' || clickMode1 === 'fired', clickMode1);
  const d1 = infoDist(r1.info, '图书馆');
  check('步行圈吸附到图书馆(≈85m)', /1 个/.test(r1.info) && d1 !== null && Math.abs(d1 - 85) <= 3, r1.info);
  check('推荐车辆 B-01', r1.best && r1.best.name === 'B-01', r1.best && r1.best.name);
  check('可接前三名顺序 B-01 → A-01 → C-02', names1 === 'B-01,A-01,C-02', names1);
  check('接驾距离 56 / 548 / 627 m', near(r1.allowed[0] && r1.allowed[0].pickup, 56) && near(r1.allowed[1] && r1.allowed[1].pickup, 548) && near(r1.allowed[2] && r1.allowed[2].pickup, 627),
    r1.allowed.map(c => c.pickup).join('/'));
  check('绕行距离 111 / 226 / 1253 m（按路网）', near(r1.allowed[0] && r1.allowed[0].detour, 111) && near(r1.allowed[1] && r1.allowed[1].detour, 226) && near(r1.allowed[2] && r1.allowed[2].detour, 1253),
    r1.allowed.map(c => c.detour).join('/'));
  check('评分 -107 / 479 / 1395', near(r1.allowed[0] && r1.allowed[0].score, -107) && near(r1.allowed[1] && r1.allowed[1].score, 479) && near(r1.allowed[2] && r1.allowed[2].score, 1395),
    r1.allowed.map(c => c.score).join('/'));
  check('三辆均标「顺路推荐」', r1.allowed.every(c => c.onRoute), r1.allowed.map(c => c.onRoute).join(','));
  check('行程段走真实路网：沿路折线 > 2 点、里程按路网（973m）', r1.allowed[0].ridePts > 2 && near(r1.allowed[0].rideDist, 973),
    'pts=' + r1.allowed[0].ridePts + ' dist=' + r1.allowed[0].rideDist);
  await scrollPanelTo('#result');
  await cdp.shot('_ui-1-scenario1-onroute.png');

  /* ---- 3. 场景二：最近但满员 ---- */
  console.log('\n== 3. 场景二：距离最近但满员（食堂广场下方 → 实验楼）==');
  await fresh();
  await clickLatLng(60, -220);
  await pickDest('实验楼');
  await callBus();
  const r2 = await readResult();
  data.scenario2 = r2;
  const b3rej = r2.rejected.find(c => c.name === 'B-03');
  const a4rej = r2.rejected.find(c => c.name === 'A-04');
  const d2 = infoDist(r2.info, '食堂广场');
  check('步行圈吸附到食堂广场(≈60m)', d2 !== null && Math.abs(d2 - 60) <= 3, r2.info);
  check('可接车辆只有 1 辆且为 B-02', r2.allowed.length === 1 && r2.allowed[0].name === 'B-02', r2.allowed.map(c => c.name).join(','));
  check('B-02 接驾 744 / 绕行 1226 / 评分 1450（按路网）', near(r2.allowed[0] && r2.allowed[0].pickup, 744) && near(r2.allowed[0] && r2.allowed[0].detour, 1226) && near(r2.allowed[0] && r2.allowed[0].score, 1450),
    r2.allowed[0] && [r2.allowed[0].pickup, r2.allowed[0].detour, r2.allowed[0].score].join('/'));
  check('B-03 接驾仅 44m 但满员不可接', b3rej && near(b3rej.pickup, 44) && b3rej.allowed === false, b3rej && ('pickup=' + b3rej.pickup + ' ' + b3rej.status));
  check('B-03 卡片同时带「不可接」「距离最近」「已满员（14/14）」', r2.resultText.includes('不可接') && r2.resultText.includes('距离最近') && r2.resultText.includes('已满员（14/14）'));
  check('A-04 同样满员被拒（接驾 715m，10/10）', a4rej && near(a4rej.pickup, 715) && r2.resultText.includes('已满员（10/10）'), a4rej && ('pickup=' + a4rej.pickup));
  await scrollPanelTo('#result');
  await cdp.shot('_ui-2-scenario2-full.png');

  /* ---- 4. 场景三：不顺路但近可接 + 调参 ---- */
  console.log('\n== 4. 场景三：不顺路但近可接 + 阈值 60→70 ==');
  await fresh();
  await clickLatLng(100, 260);
  await pickDest('学生公寓A区');
  await callBus();
  const r3 = await readResult();
  data.scenario3 = r3;
  const names3 = r3.allowed.map(c => c.name).join(',');
  const b1 = r3.allowed.find(c => c.name === 'B-01');
  const d3 = infoDist(r3.info, '图书馆');
  check('步行圈吸附到图书馆(≈28m)', d3 !== null && Math.abs(d3 - 28) <= 3, r3.info);
  check('可接前三名顺序 A-01 → C-02 → B-01', names3 === 'A-01,C-02,B-01', names3);
  check('B-01 接驾 56 / 绕行 0 / 夹角 62° / 评分 337（按路网）', b1 && near(b1.pickup, 56) && near(b1.detour, 0) && near(b1.angle, 62) && near(b1.score, 337),
    b1 && [b1.pickup, b1.detour, b1.angle, b1.score].join('/'));
  check('B-01 判为「不顺路·近距可接」，评分最低却排第 3', b1 && !b1.onRoute && r3.resultText.includes('不顺路·近距可接'));
  await scrollPanelTo('#result');
  await cdp.shot('_ui-3-scenario3-offroute.png');

  await setParam('p_angleThreshold', 70);
  const r3b = await readResult();
  data.scenario3Threshold70 = r3b;
  const names3b = r3b.allowed.map(c => c.name).join(',');
  const b1b = r3b.allowed.find(c => c.name === 'B-01');
  check('夹角阈值输入框 60→70 已生效（服务端 params=70）', r3b.angleThreshold === 70, 'angleThreshold=' + r3b.angleThreshold);
  check('B-01 翻成「顺路推荐」，评分 337→-213（路网口径）', b1b && b1b.onRoute && near(b1b.score, -213), b1b && ('onRoute=' + b1b.onRoute + ' score=' + b1b.score));
  check('B-01 排名从第 3 跳到第 1，地图高亮同步', names3b === 'B-01,A-01,C-02' && r3b.selected === b1b.id, names3b);
  check('调参后无需重新呼叫（原结果自动重算）', r3b.resultText.includes('B-01'));
  await scrollPanelTo('#result');
  await cdp.shot('_ui-4-scenario3-threshold70.png');

  /* ---- 4b. 距离口径切换：路网 ⇄ 直线 ---- */
  console.log('\n== 4b. 距离口径切换：路网 ⇄ 直线 ==');
  async function clickMode(v) {
    await cdp.eval('(function(){var b=document.querySelector("#distModeSeg .seg-btn[data-distmode=\\"' + v + '\\"]"); if(!b) return false; b.click(); return true;})()');
  }
  await clickMode(0);
  const toLine = await poll('__campusDemo.distanceMode === 0 && __campusDemo.state.result && ' +
    '__campusDemo.state.result.params && __campusDemo.state.result.params.distanceMode === 0', 10000);
  check('切到直线口径：distanceMode=0，原结果自动重算', toLine === true);
  const r3L = await readResult();
  data.scenario3LineMode = r3L;
  const b1L = r3L.allowed.find(c => c.name === 'B-01');
  check('直线口径：场景三 B-01 绕行回到 28m、评分 -190', b1L && near(b1L.detour, 28) && near(b1L.score, -190),
    b1L && ('detour=' + b1L.detour + ' score=' + b1L.score));
  check('直线口径：行程折线退化为 2 点（站点→目的地直线）', r3L.allowed.every(c => c.ridePts === 2), r3L.allowed.map(c => c.ridePts).join(','));
  const lineActive = await cdp.eval('(function(){var b=document.querySelector("#distModeSeg .seg-btn.active");' +
    'return b?b.getAttribute("data-distmode"):"-";})()');
  const lineHint = await cdp.eval('document.querySelector("#distModeHint").textContent');
  check('直线口径：按钮高亮切到「直线距离」且提示文案更新', lineActive === '0' && lineHint.indexOf('直线') >= 0, lineActive + ' / ' + lineHint);
  await cdp.shot('_ui-7-line-mode.png');

  // 直线口径下完整跑一遍场景一，核对旧版数值
  await fresh();
  await clickLatLng(60, 180);
  await pickDest('南门');
  await clickMode(0);
  const toLine2 = await poll('__campusDemo.distanceMode === 0', 10000);
  await callBus();
  const r1L = await readResult();
  data.scenario1LineMode = r1L;
  check('直线口径：场景一绕行 74 / 236 / 1090、评分 -137 / 486 / 1264（复现旧版行为）',
    toLine2 === true && near(r1L.allowed[0] && r1L.allowed[0].detour, 74) && near(r1L.allowed[1] && r1L.allowed[1].detour, 236) &&
    near(r1L.allowed[2] && r1L.allowed[2].detour, 1090) && near(r1L.allowed[0] && r1L.allowed[0].score, -137) &&
    near(r1L.allowed[1] && r1L.allowed[1].score, 486) && near(r1L.allowed[2] && r1L.allowed[2].score, 1264),
    r1L.allowed.map(c => c.detour + '/' + c.score).join(' '));
  await cdp.shot('_ui-8-line-scenario1.png');

  // 切回路网口径，后续场景按路网验证
  await clickMode(1);
  const back = await poll('__campusDemo.distanceMode === 1', 10000);
  check('切回路网口径：distanceMode=1', back === true);

  /* ---- 5. 边界：附近没有站点 ---- */
  console.log('\n== 5. 边界：校外空地（步行圈无站点）==');
  await fresh();
  await clickLatLng(1200, 1200);
  await pickDest('南门');
  await callBus();
  const r4 = await readResult();
  data.scenario4 = r4;
  check('步行圈提示「100 米内无可用站点」', r4.info.includes('无可用站点'), r4.info);
  check('呼叫提示「附近 100 米内无可用站点…」', r4.msg.includes('附近 100 米内无可用站点'), r4.msg);
  check('无候选车辆（不崩溃）', r4.none !== true && r4.allowed.length === 0);
  await cdp.shot('_ui-5-no-station.png');

  /* ---- 6. 开发者模式加站 ---- */
  console.log('\n== 6. 开发者模式：地图加站 → 步行圈 + 目的地下拉框 ==');
  await fresh();
  const spot = await cdp.eval(
    '(function(){var ws=__campusDemo.world.stations, best=null;' +
    'for(var e=-600;e<=600;e+=40){for(var n=-500;n<=500;n+=40){var p=__campusDemo.ll(e,n), dmin=1e9;' +
    'ws.forEach(function(s){var d=__campusDemo.haversine(p,s.latlng); if(d<dmin) dmin=d;});' +
    'if(!best||dmin>best.d) best={e:e,n:n,d:Math.round(dmin)};}} return best;})()'
  );
  await cdp.eval('document.querySelector("#devToggle").click(); __campusDemo.state.devMode');
  await cdp.eval('window.prompt=function(){return "验收新站";}; true');
  const addMode = await clickLatLng(spot.e, spot.n);
  const got15 = await poll('__campusDemo.world.stations.length === 15', 8000);
  if (!got15) throw new Error('新增站点后 8 秒内站点数没有变成 15');
  await sleep(120);
  const dev = await cdp.eval(
    '(function(){var w=__campusDemo.world, st=w.stations[w.stations.length-1];' +
    'return {count:w.stations.length, newName:st&&st.name, isCustom:!!(st&&st.custom),' +
    ' inSelect:!!document.querySelector("#destSelect option[value=\\""+(st?st.id:"")+"\\"]"),' +
    ' inList:document.querySelector("#stationList").innerText.indexOf("验收新站")>=0,' +
    ' badge:document.querySelector("#stationList").innerText.indexOf("新增")>=0,' +
    ' hint:document.querySelector("#mapHint").textContent, msg:(document.querySelector("#callMsg")||{}).textContent};})()'
  );
  data.devStation = dev;
  check('开发者模式提示切换为「点击地图添加站点」', /开发者模式/.test(dev.hint), dev.hint);
  check('点击地图新增站点成功（14→15 个，名称=验收新站）', dev.count === 15 && dev.newName === '验收新站' && dev.isCustom, dev.count + ' / ' + dev.newName + ' / ' + addMode);
  check('新站点立刻出现在目的地下拉框', dev.inSelect === true);
  check('新站点出现在开发者列表并带「新增」徽章', dev.inList && dev.badge);

  // 把模式切回「设我的位置」（开发者开关仍开，但不再加站），站在新站旁呼一次
  await cdp.eval('document.querySelector("#modePickup").click(); __campusDemo.state.mode');
  await clickLatLng(spot.e + 8, spot.n + 8);
  const nearOK = await poll('document.querySelector("#infoStations").textContent.indexOf("验收新站") >= 0', 4000);
  const nearInfo = await cdp.eval('document.querySelector("#infoStations").textContent');
  data.devStationWalk = nearInfo;
  check('站在新站 10m 内：新站点进入步行圈候选', nearOK && nearInfo.includes('验收新站'), nearInfo);
  await scrollPanelTo('#stationList');
  await cdp.shot('_ui-6-dev-station.png');

  /* ---- 7. 服务端直算回归（与 verify_cpp / compare.cjs 一致）---- */
  console.log('\n== 7. 页面经 C++ 服务直算引擎回归 ==');
  await cdp.eval('document.querySelector("#resetBtn").click(); true');
  await poll('__campusDemo.world.stations.length === 14', 8000);
  const apiOK = await cdp.eval(
    '(async function(){var D=__campusDemo; var p=D.ll(60,180), d=D.ll(10,-560);' +
    'var r=await fetch("api/match?pickupLat="+p.lat+"&pickupLng="+p.lng+"&destLat="+d.lat+"&destLng="+d.lng);' +
    'var j=await r.json(); var b1=(j.candidates||[]).filter(function(c){return c.busId==="B-01";})[0]||{};' +
    'return {best:j.best&&j.best.busId, busId:b1.busId, detour:Math.round(b1.detour), ridePts:(b1.ridePath||[]).length,' +
    ' mode:j.params&&j.params.distanceMode, roads:(j.roads||null)};})()'
  );
  data.apiMatchRoad = apiOK;
  check('页面调用 /api/match 直算 = B-01（路网口径）', apiOK.best === 'B-01' && apiOK.mode === 1, apiOK.best + ' mode=' + apiOK.mode);
  check('服务端直算路网：B-01 绕行 111m、行程折线 > 2 点', near(apiOK.detour, 111) && apiOK.ridePts > 2,
    'detour=' + apiOK.detour + ' pts=' + apiOK.ridePts);

  /* ---- 汇总 ---- */
  const passed = checks.filter(c => c.ok).length;
  const failed = checks.length - passed;
  data.summary = { total: checks.length, passed, failed, checks, shots };
  fs.writeFileSync(path.join(ROOT, '_ui-verify.json'), JSON.stringify(data, null, 2), 'utf8');

  console.log('\n================================================');
  console.log('验收结果：' + passed + ' / ' + checks.length + ' 项通过' + (failed ? '，' + failed + ' 项失败' : ''));
  console.log('截图：' + shots.join('、'));
  console.log('明细：tests/_ui-verify.json');
  console.log('================================================');
  process.exitCode = failed ? 1 : 0;
})().catch(err => {
  console.error('\n[验收脚本异常] ' + (err && err.stack || err));
  try { fs.writeFileSync(path.join(ROOT, '_ui-verify.json'), JSON.stringify({ error: String(err), checks, shots }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exitCode = 2;
}).finally(() => {
  try { if (cdp && cdp.ws) cdp.ws.close(); } catch (e) { /* ignore */ }
  if (proc && proc.pid) {
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  }
  try { if (profileDir) fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
});
