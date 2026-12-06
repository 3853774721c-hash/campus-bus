#!/usr/bin/env node
/* =====================================================================
 * C++ 引擎 ↔ JS 引擎 逐字段一致性对比
 * ---------------------------------------------------------------------
 * 用法：
 *   verify_cpp.exe --json <cpp-engine.json>
 *   node tests/compare.cjs <cpp-engine.json>
 *
 * 原理：C++ 版与 JS 版（legacy/engine.js）针对同一组场景（场景 1~5、
 * 初始快照、tick 模拟、站点增删改）各自计算，本脚本把 C++ 结果与
 * JS 复算结果逐字段比对：整数/文本必须完全一致，浮点数允许 1e-6
 * 相对误差。任何差异都会打印字段路径并以退出码 1 结束。
 *
 * 注意：路网距离是 C++ 新增能力，JS 版没有。本脚本只比较「直线距离
 * 口径」（distanceMode=0）下的行为；C++ 输出的 defaultParams.distanceMode
 * （默认 1）在对比时按同值补到 JS 侧，场景以 C++ 的 distanceMode 字段为准
 * （本文件里均为 0）。路网正确性由 tests/verify-roadnet.cjs 独立校验。
 * ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const E = require(path.join(ROOT, 'legacy', 'engine.js'));

/* ----------------------------- 对比框架 ----------------------------- */

let checks = 0;
let fails = 0;
const failures = [];
const EPS = 1e-6;

function fail(msg) {
  fails++;
  if (failures.length < 60) failures.push(msg);
}

function near(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const d = Math.abs(a - b);
  return d <= EPS * Math.max(1, Math.abs(a), Math.abs(b));
}

/** 递归比较 JS 复算值 a 与 C++ 输出值 b */
function cmp(label, a, b) {
  checks++;
  if (a === null || b === null || a === undefined || b === undefined) {
    if (a !== b) fail(`${label}: 不一致（JS ${String(a)} / C++ ${String(b)}）`);
    return;
  }
  const ta = typeof a;
  const tb = typeof b;
  if (ta === 'number' || tb === 'number') {
    if (ta !== 'number' || tb !== 'number') return fail(`${label}: 类型不同（JS ${ta} / C++ ${tb}）`);
    if (!near(a, b)) fail(`${label}: 数值差异（JS ${a} / C++ ${b}）`);
    return;
  }
  if (ta !== tb) return fail(`${label}: 类型不同（JS ${ta} / C++ ${tb}）`);
  if (ta === 'string' || ta === 'boolean') {
    if (a !== b) fail(`${label}: 不一致（JS ${JSON.stringify(a)} / C++ ${JSON.stringify(b)}）`);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return fail(`${label}: 数组/对象不匹配`);
    if (a.length !== b.length) return fail(`${label}: 数组长度不同（JS ${a.length} / C++ ${b.length}）`);
    for (let i = 0; i < a.length; i++) cmp(`${label}[${i}]`, a[i], b[i]);
    return;
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  const onlyA = ka.filter(k => !kb.includes(k));
  const onlyB = kb.filter(k => !ka.includes(k));
  if (onlyA.length || onlyB.length) {
    return fail(`${label}: 字段集不同（仅 JS: ${onlyA.join(',') || '无'}；仅 C++: ${onlyB.join(',') || '无'}）`);
  }
  for (const k of ka) cmp(`${label}.${k}`, a[k], b[k]);
}

/* ------------------------- JS 侧复算与投影 ------------------------- */

/* 默认参数：C++ 的默认值 = JS 默认值 + distanceMode 1（路网口径）。
 * JS 引擎不认识 distanceMode，它只用于让 defaultParams 字段集对齐。
 * 场景对比统一走直线口径（distanceMode=0），见 paramsFromText。 */
const defaults = () => ({ ...E.DEFAULT_PARAMS, distanceMode: 1 });

function snapshotStations(world) {
  return world.stations.map(s => ({
    id: s.id,
    name: s.name,
    latlng: { lat: s.latlng.lat, lng: s.latlng.lng },
    custom: !!s.custom
  }));
}

function snapshotBuses(world) {
  return world.buses.map(b => ({
    id: b.id,
    s: b.s,
    heading: b.heading,
    pos: { lat: b.pos.lat, lng: b.pos.lng },
    routeIds: b.routeIds.length,
    geomOk: !!b.geom
  }));
}

function candidateProjection(c) {
  return {
    busId: c.busId,
    busName: c.busName,
    passengers: c.passengers,
    capacity: c.capacity,
    status: c.status,
    stationId: c.station.id,
    stationName: c.stationName,
    walkDistance: c.walkDistance,
    pickUpDistance: c.pickUpDistance,
    detour: c.detour,
    isOnRoute: c.isOnRoute,
    nearDestStation: c.nearDestStation,
    dirAngle: c.dirAngle,
    stationOnPath: c.stationOnPath,
    passedStop: c.passedStop,
    etaToPickupSec: c.etaToPickupSec,
    rideSec: c.rideSec,
    walkSec: c.walkSec,
    totalSec: c.totalSec,
    allowed: c.allowed,
    score: c.score,
    reasons: c.reasons.slice(),
    reasonShort: c.reasonShort
  };
}

const jsRound = v => Math.round(v);

function compactMatch(res) {
  return {
    ok: res.ok,
    message: res.message,
    busIds: res.candidates.map(c => c.busId),
    rounded: res.candidates.map(c => ({
      busId: c.busId,
      pickup: jsRound(c.pickUpDistance),
      detour: jsRound(c.detour),
      angle: jsRound(c.dirAngle),
      score: jsRound(c.score),
      allowed: c.allowed,
      onRoute: c.isOnRoute
    })),
    bestBusId: res.best ? res.best.busId : null
  };
}

/** C++ paramsText() 的等价实现：static_cast<long> 向零截断 */
const trunc = v => Math.trunc(v);
function paramsText(p) {
  return '夹角阈值=' + trunc(p.angleThreshold) + '° 步行=' + trunc(p.walkRadius) +
    'm 近距接驾=' + trunc(p.nearPickupDistance) + 'm 最大绕行=' + trunc(p.maxDetour) +
    'm 最大接驾=' + trunc(p.maxPickupDistance) + 'm';
}

/** 从 C++ 场景的 params 展示文本中还原两个被调过的参数，其余取默认值。
 *  C++ 的 --json 场景用直线口径（distanceMode=0）生成，这里同步置 0。 */
function paramsFromText(text) {
  const p = defaults();
  p.distanceMode = 0;
  const angle = /夹角阈值=(-?\d+(?:\.\d+)?)/.exec(text);
  const walk = /步行=(-?\d+(?:\.\d+)?)m/.exec(text);
  if (!angle || !walk) throw new Error('无法从 params 文本解析参数：' + text);
  p.angleThreshold = Number(angle[1]);
  p.walkRadius = Number(walk[1]);
  return p;
}

function mirrorScenario(sc) {
  const world = E.createWorld();
  const params = paramsFromText(sc.params);
  const res = E.match(world, { pickup: sc.pickup, dest: sc.dest }, params);
  return {
    /* title / pickup / dest / params 原样回显，核对 C++ 输出结构完整性 */
    title: sc.title,
    pickup: sc.pickup,
    dest: sc.dest,
    params: paramsText(params),
    distanceMode: params.distanceMode,
    ok: res.ok,
    message: res.message,
    pickupStations: res.pickupStations.map(p => ({ id: p.station.id, walk: p.walk })),
    candidates: res.candidates.map(candidateProjection),
    bestBusId: res.best ? res.best.busId : null
  };
}

/* ------------------------------- 主流程 ------------------------------- */

const jsonPath = process.argv[2] || path.join(__dirname, '_cpp-engine.json');
let cpp;
try {
  cpp = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
} catch (e) {
  console.error(`无法读取 C++ 引擎输出：${jsonPath}\n${e.message}`);
  console.error('先运行：bin\\verify_cpp.exe --json tests\\_cpp-engine.json');
  process.exit(2);
}

/* 1. 中心坐标 */
cmp('center', { lat: E.CENTER.lat, lng: E.CENTER.lng }, cpp.center);

/* 2. 默认参数 */
cmp('defaultParams', defaults(), cpp.defaultParams);

/* 3. 初始世界快照 */
const world0 = E.createWorld();
cmp('initial.stations', snapshotStations(world0), cpp.initial.stations);
cmp('initial.buses', snapshotBuses(world0), cpp.initial.buses);

/* 4. 场景 1~5 + 调参后 */
if (!Array.isArray(cpp.scenarios) || cpp.scenarios.length === 0) {
  fail('scenarios: C++ 输出中没有场景结果');
} else {
  cpp.scenarios.forEach((sc, i) => {
    cmp(`scenarios[${i}]`, mirrorScenario(sc), sc);
  });
}

/* 5. tick 模拟：tick(2) 后、再 4×tick(2)（累计 10s）后 */
{
  const wt = E.createWorld();
  wt.tick(2);
  cmp('tick.afterTick2', snapshotBuses(wt), cpp.tick.afterTick2);
  for (let i = 0; i < 4; i++) wt.tick(2);
  cmp('tick.afterTick10', snapshotBuses(wt), cpp.tick.afterTick10);
}

/* 6. 站点增删改 */
{
  const w = E.createWorld();

  const added = w.addStation('测试站', E.ll(200, 180));
  const addMatch = E.match(w, { pickup: E.ll(190, 170), dest: E.ll(10, -560) }, defaults());
  cmp('stationOps.add', {
    id: added.id,
    name: added.name,
    custom: !!added.custom,
    stationCount: w.stations.length,
    customSeq: w.customSeq,
    match: compactMatch(addMatch)
  }, cpp.stationOps.add);

  const updated = w.updateStation('s14', { name: '北门新' });
  cmp('stationOps.update', {
    ok: !!updated,
    stationCount: w.stations.length,
    stations: snapshotStations(w)
  }, cpp.stationOps.update);

  const had = w.stations.some(s => s.id === 's3');
  w.removeStation('s3');
  const removeMatch = E.match(w, { pickup: E.ll(100, 260), dest: E.ll(10, -560) }, defaults());
  cmp('stationOps.remove', {
    ok: had,
    stationCount: w.stations.length,
    buses: snapshotBuses(w),
    match: compactMatch(removeMatch)
  }, cpp.stationOps.remove);
}

/* ------------------------------- 收尾 ------------------------------- */

console.log(`\nC++ ↔ JS 引擎一致性对比：${checks - fails} / ${checks} 项一致` +
  (fails ? `，${fails} 项不一致` : ''));
if (fails) {
  console.log('----------------------------------------------');
  for (const f of failures) console.log('  DIFF  ' + f);
  if (fails > failures.length) console.log(`  …… 还有 ${fails - failures.length} 项未列出`);
  console.log(`C++ 引擎与 JS 版行为不一致（共 ${fails} 处），请修复移植代码。`);
  process.exit(1);
}
console.log('C++ 引擎与 JS 版逐字段行为一致。');
process.exit(0);
