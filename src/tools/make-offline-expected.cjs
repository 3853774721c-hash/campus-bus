#!/usr/bin/env node
/* =====================================================================
 * 生成离线单文件网页的期望值快照（tests/_offline-expected.json）
 * ---------------------------------------------------------------------
 * 为什么需要：离线版（file:// 双击即开）必须与 C++ 服务版逐场景数字一致。
 *            期望值不能手写，直接从「正在运行的 C++ 服务」的 /api/match 取，
 *            这样引擎一改动，重跑一次本脚本就能刷新期望。
 *
 * 用法：
 *   1) 用同一份校区数据启动服务（端口任意）：
 *        bin\campus_bus.exe --port 8765 --web-root web --data web\data\ncuh-campus.json --no-browser
 *   2) 生成期望值：
 *        node tools/make-offline-expected.cjs
 *        CAMPUS_SERVICE=http://127.0.0.1:8803 node tools/make-offline-expected.cjs
 *
 * 场景定义必须与 tests/verify-offline.cjs 保持一致：
 *   起点 = 站点坐标 + 东向/北向偏移（米），终点 = 站点坐标。
 * ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA_FILE = path.join(ROOT, 'web', 'data', 'ncuh-campus.json');
const OUT_FILE = path.join(ROOT, 'tests', '_offline-expected.json');
const BASE = process.env.CAMPUS_SERVICE || 'http://127.0.0.1:8765';
const M_LAT = 111320;

const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
const center = data.center || { lat: 39.999, lng: 116.326 };
const stations = new Map((data.stations || []).map(s => [s.name, s]));
const kLng = Math.cos(center.lat * Math.PI / 180);

/** 页面里的 ll(east,north) 等价物：相对中心按米取坐标（这里按站点+偏移算） */
function stationOffset(name, east, north) {
  const st = stations.get(name);
  if (!st) throw new Error('数据文件里找不到站点：' + name);
  return {
    lat: st.lat + north / M_LAT,
    lng: st.lng + east / (M_LAT * kLng)
  };
}

function query(obj) {
  return Object.entries(obj).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
}

async function api(pathname) {
  const resp = await fetch(BASE + pathname, { cache: 'no-store' });
  if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + pathname);
  return await resp.json();
}

async function match(pickup, dest, params) {
  const q = Object.assign({
    pickupLat: pickup.lat, pickupLng: pickup.lng,
    destLat: dest.lat, destLng: dest.lng
  }, params || {});
  return await api('/api/match?' + query(q));
}

function compactCandidate(c) {
  return {
    busId: c.busId,
    allowed: c.allowed,
    isOnRoute: c.isOnRoute,
    pickUpDistance: c.pickUpDistance,
    detour: c.detour,
    score: c.score,
    rideDistance: c.rideDistance,
    dirAngle: c.dirAngle,
    ridePath: c.ridePath,
    reasons: c.reasons
  };
}

async function scenario(spec) {
  const [pkName, e, n] = spec.pickup;
  const pickup = stationOffset(pkName, e, n);
  const st = stations.get(spec.dest);
  const dest = { lat: st.lat, lng: st.lng };
  const res = await match(pickup, dest, spec.params);
  const candidates = (res.candidates || []);
  const best = res.best || null;
  return {
    label: spec.label,
    pickup: { name: pkName, offset: [e, n], lat: pickup.lat, lng: pickup.lng },
    dest: { name: spec.dest, lat: dest.lat, lng: dest.lng },
    params: spec.params || {},
    ok: !!res.ok,
    message: res.message || '',
    candidates: candidates.map(c => ({ busId: c.busId, allowed: !!c.allowed, score: c.score })),
    best: best ? compactCandidate(best) : null,
    order: candidates.map(c => c.busId).join(',')
  };
}

const SCENARIOS = {
  s1: {
    label: '场景一：图书馆西南 40m → 医学院白帆广场（路网口径，顺路优先）',
    pickup: ['图书馆', -20, -35],
    dest: '医学院白帆广场',
    params: {}
  },
  s2: {
    label: '场景二：体育场西南 → 一食堂（满员车辆 B-03 近但不可接）',
    pickup: ['体育场', -25, -25],
    dest: '一食堂',
    params: {}
  },
  s3: {
    label: '场景三：外经楼西南 → 正门（一号门）（不顺路但接驾很近）',
    pickup: ['外经楼', -25, -25],
    dest: '正门（一号门）',
    params: {}
  },
  s3t: {
    label: '场景三调参：顺路夹角阈值 60° → 70°（B-01 变顺路）',
    pickup: ['外经楼', -25, -25],
    dest: '正门（一号门）',
    params: { angleThreshold: 70 }
  },
  s1line: {
    label: '场景一对照：直线口径（distanceMode=0，旧版算法）',
    pickup: ['图书馆', -20, -35],
    dest: '医学院白帆广场',
    params: { distanceMode: 0 }
  }
};

(async () => {
  // 先确认服务活着，且加载的是同一份校区数据（站点数一致）
  const health = await api('/api/health');
  const state = await api('/api/state');
  const nSt = (state.stations || []).length;
  if (nSt !== stations.size) {
    throw new Error('服务站点数 ' + nSt + ' 与数据文件 ' + stations.size + ' 不一致，请用同一份 --data 启动服务');
  }
  console.log('服务：' + BASE + '  引擎=' + health.engine + ' v' + health.version + '  站点=' + nSt);

  const out = {
    when: new Date().toISOString(),
    service: BASE,
    engine: health.engine,
    campus: state.name,
    center: state.center,
    stationCount: nSt,
    note: '由 tools/make-offline-expected.cjs 自动生成；场景坐标 = 站点坐标 + 东/北偏移（米），与 tests/verify-offline.cjs 一致。'
  };
  for (const [key, spec] of Object.entries(SCENARIOS)) {
    out[key] = await scenario(spec);
    const b = out[key].best;
    console.log('  ' + key + '：ok=' + out[key].ok + ' best=' + (b ? b.busId : '-') +
      (b ? ' 接驾=' + b.pickUpDistance.toFixed(1) + ' 绕行=' + b.detour.toFixed(1) +
        ' 评分=' + b.score.toFixed(1) + ' 行程=' + b.rideDistance.toFixed(1) + ' 折线=' + (b.ridePath || []).length : ''));
  }
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log('\n已写入：' + OUT_FILE);
})().catch(err => {
  console.error('[expected] 失败：' + (err && err.stack || err));
  process.exitCode = 1;
});
