#!/usr/bin/env node
/* =====================================================================
 * 数据模式冒烟测试（第 5 层）：--data 加载真实校区 JSON
 * ---------------------------------------------------------------------
 * 用 web/data/ncuh-campus.json 启动服务，确认服务端确实切到了
 * 「南昌大学前湖校区」：校名/中心/站点数/模拟路网来自数据文件，
 * 且 /api/match、/api/nearby 在新坐标下能正常工作。
 *
 * 用法：  node tests/verify-data-mode.cjs
 * 依赖：  已 build（bin/campus_bus.exe 存在）、Node.js 22+（内置 fetch）
 * ===================================================================== */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'bin', 'campus_bus.exe');
const DATA = path.join(ROOT, 'web', 'data', 'ncuh-campus.json');
const WEB = path.join(ROOT, 'web');
const PORT = 8802;
const BASE = 'http://127.0.0.1:' + PORT;
const EXPECT_NAME = '南昌大学前湖校区';

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '   [' + detail + ']' : ''));
}
const near = (a, b, tol) => Number.isFinite(a) && Math.abs(a - b) <= tol;

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = d => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function getJson(pathname, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(BASE + pathname, { signal: ctrl.signal, cache: 'no-store' });
    return await resp.json();
  } finally {
    clearTimeout(t);
  }
}

async function waitHealthy(proc, timeoutMs = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (proc.exitCode !== null) return false;
    try {
      const h = await getJson('/api/health', 800);
      if (h && h.ok === true) return true;
    } catch (e) { /* 还没起来 */ }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  if (!fs.existsSync(EXE)) {
    console.error('[data] 找不到 ' + EXE + '，先运行 build.bat');
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(DATA)) {
    console.error('[data] 找不到 ' + DATA + '（A 版校区数据文件缺失）');
    process.exitCode = 1;
    return;
  }

  console.log('== 启动服务（--data web\\data\\ncuh-campus.json）==');
  const proc = spawn(EXE, ['--port', String(PORT), '--web-root', WEB, '--data', DATA, '--no-browser'], {
    cwd: ROOT,
    stdio: 'ignore',
    windowsHide: true
  });

  try {
    const ok = await waitHealthy(proc);
    check('服务启动成功（--data）', ok);
    if (!ok) return;

    const st = await getJson('/api/state');
    check('校名来自数据文件：' + EXPECT_NAME, st.name === EXPECT_NAME, String(st.name));
    check('站点数 25（真实校园站点）', Array.isArray(st.stations) && st.stations.length === 25,
      'stations=' + (st.stations || []).length);
    const st0 = (st.stations || [])[0] || {};
    const lat = st0.latlng ? st0.latlng.lat : st0.lat;
    const lng = st0.latlng ? st0.latlng.lng : st0.lng;
    check('首站为正门（一号门，lat≈28.6564）', st0.name === '正门（一号门）' && near(lat, 28.656397, 0.001),
      (st0.name || '') + ' ' + lat + ',' + lng);
    check('视野中心已换成真实校区中心', Boolean(st.center) && near(st.center.lat, 28.65911, 0.001) && near(st.center.lng, 115.79677, 0.001),
      'center=' + JSON.stringify(st.center));
    check('模拟路网随数据重建（nodes=25 / edges=25）',
      Boolean(st.roads && st.roads.nodes && st.roads.nodes.length === 25 &&
        st.roads.edges && st.roads.edges.length === 25),
      'nodes=' + (st.roads && st.roads.nodes ? st.roads.nodes.length : '-') + ' edges=' + (st.roads && st.roads.edges ? st.roads.edges.length : '-'));
    check('车辆 10 辆（数据含 buses → 直接用）', Array.isArray(st.buses) && st.buses.length === 10,
      'buses=' + (st.buses || []).length);

    // 站点名称真实性：应包含校园真实地标
    const names = (st.stations || []).map(s => s.name).join('|');
    const landmarks = ['正门（一号门）', '图书馆', '基础实验大楼', '天健园（九食堂）', '研究生院', '昌海楼',
      '医学院白帆广场', '一食堂', '教学主楼', '外经楼', '法学楼', '艺术楼', '正气广场', '体育馆', '体育场',
      '三号门', '游泳馆', '校医院', '商业街', '四号门', '足球场'];
    const missing = landmarks.filter(n => names.indexOf(n) < 0);
    check('站点名称均为真实校园地标（' + landmarks.length + ' 个）', missing.length === 0, 'missing=' + missing.join(','));

    // 用户要求：前湖迎宾馆不在学校里 —— 站点不得落在该处附近
    const hotel = { lat: 28.6600506, lng: 115.8034046 };
    let minD = Infinity, nearName = '';
    for (const s of (st.stations || [])) {
      const ll = s.latlng || s;
      const d = haversine(hotel.lat, hotel.lng, ll.lat, ll.lng);
      if (d < minD) { minD = d; nearName = s.name; }
    }
    check('无站点落在前湖迎宾馆附近（最近 ' + Math.round(minD) + ' m）', minD > 150,
      '最近=' + nearName + ' ' + Math.round(minD) + 'm');

    // 图书馆 → 医学院白帆广场：真实校区坐标下匹配应正常返回
    const m = await getJson('/api/match?pickupLat=28.656397&pickupLng=115.796843&destLat=28.648167&destLng=115.788471');
    check('/api/match 在真实校区坐标下可用', m && m.ok === true, m && m.error ? m.error : '');
    check('推荐结果含候选车辆', Boolean(m && m.best && typeof m.best.busId === 'string' && m.best.busId),
      m && m.best ? 'best=' + m.best.busId : '');

    // 图书馆附近 300m 应有站点（图书馆/安保楼/基础实验大楼等）
    const nb = await getJson('/api/nearby?lat=28.659382&lng=115.794858&radius=300');
    check('/api/nearby 在真实校区坐标下可用', Array.isArray(nb.stations),
      (nb.stations || []).map(s => s.name).slice(0, 3).join(','));
    check('图书馆 300m 步行圈内至少 1 个站点', Array.isArray(nb.stations) && nb.stations.length >= 1,
      (nb.stations || []).map(s => s.name).join(','));

    // 数据模式下 /api/reset 仍应回到数据初始状态（接口直接返回世界快照）
    const rs = await getJson('/api/reset');
    check('/api/reset 回到数据初始状态（站点仍 25）',
      Boolean(rs) && rs.name === EXPECT_NAME && Array.isArray(rs.stations) && rs.stations.length === 25);
  } finally {
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
}

main()
  .catch(err => { console.error('[data] 异常：' + (err && err.stack || err)); process.exitCode = 1; })
  .finally(() => {
    const passed = checks.filter(c => c.ok).length;
    console.log('\n数据模式：' + passed + ' / ' + checks.length + ' 项通过');
    if (passed !== checks.length) process.exitCode = 1;
  });
