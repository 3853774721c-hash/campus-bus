#!/usr/bin/env node
/* =====================================================================
 * 路网距离 独立校验（不依赖 C++ 代码）
 * ---------------------------------------------------------------------
 * 用法：
 *   verify_cpp.exe --json tests\_cpp-engine.json
 *   node tests/verify-roadnet.cjs [cpp-engine.json]
 *
 * 原理：C++ 输出的 road 快照包含节点坐标、无向边、全源最短路矩阵和
 * 若干「任意点到任意点」的样本。本脚本在 JS 里用独立实现（Dijkstra +
 * 米制平面投影吸附）重新计算这些量，与 C++ 结果比对：
 *   1) 图结构：节点/边数量、边权 = 两端点 haversine、图连通
 *   2) 矩阵性质：对称、对角为 0、三角不等式
 *   3) 独立 Dijkstra 复算的全源最短路与 C++ 矩阵一致
 *   4) 任意点吸附 + 折线路径里程与 C++ 样本一致
 * ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const jsonPath = process.argv[2] || path.join(__dirname, '_cpp-engine.json');

let checks = 0;
let fails = 0;
const failures = [];

function check(name, cond, detail) {
  checks++;
  const suffix = detail ? `   [${detail}]` : '';
  if (cond) {
    console.log(`  PASS  ${name}${suffix}`);
  } else {
    fails++;
    failures.push(name + suffix);
    console.log(`  FAIL  ${name}${suffix}`);
  }
}

const near = (a, b, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const jsRound = v => Math.round(v);

/* ---------- 与引擎一致的几何工具（独立实现，从常量重建） ---------- */
const CENTER = { lat: 39.999, lng: 116.326 };
const EARTH_R = 6371000;
const toRad = d => (d * Math.PI) / 180;

function haversine(p, q) {
  const dLat = toRad(q.lat - p.lat);
  const dLng = toRad(q.lng - p.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(p.lat)) * Math.cos(toRad(q.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(a));
}

const M_LAT = 111320;
const M_LNG = M_LAT * Math.cos(toRad(CENTER.lat));
const toMeters = ll => ({ e: (ll.lng - CENTER.lng) * M_LNG, n: (ll.lat - CENTER.lat) * M_LAT });
const fromMeters = (e, n) => ({ lat: CENTER.lat + n / M_LAT, lng: CENTER.lng + e / M_LNG });

/* ------------------------------ 读入 ------------------------------ */

let cpp;
try {
  cpp = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
} catch (e) {
  console.error(`无法读取 C++ 输出：${jsonPath}\n${e.message}`);
  console.error('先运行：bin\\verify_cpp.exe --json tests\\_cpp-engine.json');
  process.exit(2);
}
const road = cpp.road;
if (!road || !Array.isArray(road.nodes) || !Array.isArray(road.edges) || !Array.isArray(road.matrix)) {
  console.error('C++ 输出里没有 road 快照，无法校验路网。');
  process.exit(2);
}

const n = road.nodes.length;
const edges = road.edges; // [{a,b,len}]
console.log('\n== 路网独立校验 ==');
console.log(`  节点 ${n} 个、边 ${edges.length} 条、样本 ${(road.samples || []).length} 组`);

/* --------------------------- 1. 图结构 --------------------------- */

check('图：road.ok 为 true', road.ok === true);
check('图：节点 14 个（= 站点数）', n === 14, `n=${n}`);
check('图：边 20 条（三条环线相邻站段并集）', edges.length === 20, `edges=${edges.length}`);
check('图：节点 stationId 无重复',
  new Set(road.nodes.map(nd => nd.stationId)).size === n);

let edgeLenOk = true;
let edgeLenDetail = '';
for (const ed of edges) {
  const expect = haversine(road.nodes[ed.a], road.nodes[ed.b]);
  /* 坐标 JSON 只保留 10 位小数（≈1e-5m），因此容差取 5cm */
  if (Math.abs(expect - ed.len) > 0.05) {
    edgeLenOk = false;
    edgeLenDetail = `edge(${ed.a},${ed.b}) C++=${ed.len} JS=${expect}`;
    break;
  }
}
check('图：每条边权 = 两端点 haversine 距离（容差 5cm）', edgeLenOk, edgeLenDetail);

const adj = Array.from({ length: n }, () => []);
for (const ed of edges) {
  adj[ed.a].push([ed.b, ed.len]);
  adj[ed.b].push([ed.a, ed.len]);
}
check('图：邻接对称（无向图双向各登记一次）',
  edges.every(ed => adj[ed.a].some(([v]) => v === ed.b) && adj[ed.b].some(([v]) => v === ed.a)));

function dijkstra(s) {
  const dist = new Array(n).fill(Infinity);
  const done = new Array(n).fill(false);
  dist[s] = 0;
  for (let it = 0; it < n; it++) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u === -1 || dist[i] < dist[u])) u = i;
    if (u === -1) break;
    done[u] = true;
    for (const [v, w] of adj[u]) if (dist[u] + w < dist[v]) dist[v] = dist[u] + w;
  }
  return dist;
}

const jsMatrix = Array.from({ length: n }, (_, i) => dijkstra(i));
check('图：任意两点之间均连通（全源最短路均有限）',
  jsMatrix.every(row => row.every(v => Number.isFinite(v))));

/* --------------------------- 2. 矩阵性质 --------------------------- */

let symOk = true;
let diagOk = true;
let triOk = true;
for (let i = 0; i < n; i++) {
  for (let j = 0; j < n; j++) {
    const dij = road.matrix[i][j];
    if (!Number.isFinite(dij)) { symOk = false; continue; }
    if (!near(dij, road.matrix[j][i])) symOk = false;
    if (i === j && Math.abs(dij) > 1e-9) diagOk = false;
    for (let k = 0; k < n; k++) {
      const via = road.matrix[i][k] + road.matrix[k][j];
      if (dij > via + 1e-6) triOk = false;
    }
  }
}
check('矩阵：对称', symOk);
check('矩阵：对角为 0', diagOk);
check('矩阵：满足三角不等式', triOk);

let matOk = true;
let matDetail = '';
for (let i = 0; i < n; i++) {
  for (let j = 0; j < n; j++) {
    if (!near(jsMatrix[i][j], road.matrix[i][j])) {
      matOk = false;
      matDetail = `matrix[${i}][${j}] C++=${road.matrix[i][j]} JS=${jsMatrix[i][j]}`;
    }
  }
}
check('矩阵：独立 JS Dijkstra 复算与 C++ 全源最短路一致', matOk, matDetail);

/* ---------------------- 3. 任意点吸附 + 折线里程 ---------------------- */
/* 吸附规则与引擎一致：1m 内视为节点本身，否则投影到最近路段；
 * 路径 = 接入段 + 节点间最短路 + 接入段。这里按「最近路段」候选逐段
 * 组合端点，得到独立的最短路里程期望值。 */

const NODE_SNAP_RADIUS = 1.0;

function locate(ll) {
  const m = toMeters(ll);
  let bestNode = null;
  for (let i = 0; i < n; i++) {
    const p = toMeters(road.nodes[i]);
    const d = Math.hypot(m.e - p.e, m.n - p.n);
    if (bestNode === null || d < bestNode.access) bestNode = { node: i, access: d };
  }
  if (bestNode.access <= NODE_SNAP_RADIUS) {
    return { isNode: true, node: bestNode.node, edge: -1, t: 0, access: bestNode.access };
  }
  let best = null;
  for (let i = 0; i < edges.length; i++) {
    const ed = edges[i];
    const A = toMeters(road.nodes[ed.a]);
    const B = toMeters(road.nodes[ed.b]);
    const dx = B.e - A.e;
    const dz = B.n - A.n;
    const L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((m.e - A.e) * dx + (m.n - A.n) * dz) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const pe = A.e + t * dx;
    const pn = A.n + t * dz;
    const access = haversine(ll, fromMeters(pe, pn));
    if (best === null || access < best.access) best = { isNode: false, edge: i, t, access };
  }
  return best;
}

function endpointCosts(loc) {
  if (loc.isNode) return { a: loc.node, ca: loc.access, b: -1, cb: Infinity };
  const ed = edges[loc.edge];
  const len = ed.len;
  return { a: ed.a, ca: loc.access + loc.t * len, b: ed.b, cb: loc.access + (1 - loc.t) * len };
}

function expectedRoadDistance(p, q) {
  const lp = locate(p);
  const lq = locate(q);
  const cp = endpointCosts(lp);
  const cq = endpointCosts(lq);
  let best = Infinity;
  const combos = [];
  if (cp.b >= 0) combos.push([cp.a, cp.ca], [cp.b, cp.cb]);
  else combos.push([cp.a, cp.ca]);
  for (const [u, cu] of combos) {
    if (cq.b >= 0) {
      best = Math.min(best, cu + jsMatrix[u][cq.a] + cq.ca, cu + jsMatrix[u][cq.b] + cq.cb);
    } else {
      best = Math.min(best, cu + jsMatrix[u][cq.a] + cq.ca);
    }
  }
  return best;
}

const samples = road.samples || [];
check('样本：至少 3 组', samples.length >= 3, `n=${samples.length}`);

let sampleDistOk = true;
let samplePathOk = true;
let sampleGtStraight = true;
let sampleDetail = '';
const ROAD_TOL_ABS = 0.05;
for (let i = 0; i < samples.length; i++) {
  const s = samples[i];
  const expect = expectedRoadDistance(s.a, s.b);
  const diff = Math.abs(expect - s.dist);
  if (diff > ROAD_TOL_ABS) {
    sampleDistOk = false;
    sampleDetail = `样本${i + 1} C++=${s.dist} JS=${expect} diff=${diff}`;
  }
  if (!(Math.abs(s.pathLen - s.dist) <= 2.0)) {
    samplePathOk = false;
    sampleDetail = `样本${i + 1} pathLen=${s.pathLen} dist=${s.dist}`;
  }
  const straight = haversine(s.a, s.b);
  if (s.dist < straight - ROAD_TOL_ABS) {
    sampleGtStraight = false;
    sampleDetail = `样本${i + 1} 路网距离 ${s.dist} 小于直线 ${straight}`;
  }
  if (s.pathPts < 2) {
    samplePathOk = false;
    sampleDetail = `样本${i + 1} pathPts=${s.pathPts}`;
  }
  if (i === 0) {
    console.log(`  样本1：C++ 路网 ${jsRound(s.dist)}m / 直线 ${jsRound(straight)}m / 折线 ` +
      `${s.pathPts} 点 ${jsRound(s.pathLen)}m`);
  }
}
check('样本：独立 JS 吸附+最短路复算的里程与 C++ 一致（≤0.05m）', sampleDistOk, sampleDetail);
check('样本：折线里程 = 最短路里程 且折线点数 ≥2', samplePathOk, sampleDistOk ? '' : sampleDetail);
check('样本：路网距离不短于直线距离（含吸附接入段）', sampleGtStraight, sampleGtStraight ? '' : sampleDetail);

/* ------------------------------ 收尾 ------------------------------ */

console.log(`\n路网独立校验：${checks - fails} / ${checks} 项通过` +
  (fails ? `，${fails} 项失败` : ''));
if (fails) {
  for (const f of failures.slice(0, 20)) console.log('  FAIL  ' + f);
  process.exit(1);
}
console.log('路网图结构、最短路矩阵与任意点里程全部通过独立复算。');
process.exit(0);
