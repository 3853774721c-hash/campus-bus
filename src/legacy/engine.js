/* =====================================================================
 * 校园校车「就近 + 顺路」调度引擎
 * 纯 JS，无 DOM / 无 Leaflet 依赖，可同时在浏览器和 Node 中运行
 * ---------------------------------------------------------------------
 * 对外暴露：window.CampusEngine（浏览器） / module.exports（Node）
 * ===================================================================== */
(function (global) {
  'use strict';

  /* ======================= 1. 地理工具 ======================= */
  const EARTH_R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const toDeg = r => (r * 180) / Math.PI;

  /** 两点球面距离（米） */
  function haversine(a, b) {
    const f1 = toRad(a.lat);
    const f2 = toRad(b.lat);
    const df = toRad(b.lat - a.lat);
    const dl = toRad(b.lng - a.lng);
    const h = Math.sin(df / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin(dl / 2) ** 2;
    return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** a -> b 的方位角（0° 北，顺时针 0~360） */
  function bearing(a, b) {
    const f1 = toRad(a.lat);
    const f2 = toRad(b.lat);
    const dl = toRad(b.lng - a.lng);
    const y = Math.sin(dl) * Math.cos(f2);
    const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  /** 两个方位角的夹角（0~180） */
  function angleDiff(a, b) {
    const d = (((a - b) % 360) + 360) % 360;
    return d > 180 ? 360 - d : d;
  }

  function lerpLL(a, b, t) {
    return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
  }

  /* ======================= 2. 模拟校园数据 ======================= */
  // 模拟校园中心（真实坐标不重要，整块区域按米制偏移生成）
  const CENTER = { lat: 39.999, lng: 116.326 };
  const M_LAT = 111320;                                  // 1 纬度 ≈ 111320 米
  const M_LNG = M_LAT * Math.cos(toRad(CENTER.lat));     // 该纬度下 1 经度对应米数

  /** 以校园中心为原点，用「东向米 / 北向米」生成经纬度 */
  function ll(east, north) {
    return { lat: CENTER.lat + north / M_LAT, lng: CENTER.lng + east / M_LNG };
  }

  /* ---- 可配置参数默认值 ---- */
  const DEFAULT_PARAMS = {
    // 硬约束
    walkRadius: 100,          // 乘客可接受步行距离（米）
    maxPickupDistance: 800,   // 最大接驾距离（米）
    // 顺路判定
    angleThreshold: 60,       // 顺路方向夹角阈值（度）
    nearDestRadius: 150,      // 「剩余路线经过目的地附近站点」的判定半径（米）
    // 不顺路但距离近
    nearPickupDistance: 300,  // 近距接驾阈值（米）
    maxDetour: 500,           // 最大允许绕行（米）
    // 评分
    pickUpWeight: 1.0,        // 接驾距离权重
    detourWeight: 0.8,        // 绕行距离权重
    walkWeight: 0.3,          // 步行距离权重（次要项，用于打破平局）
    onRouteBonus: 300,        // 顺路奖励
    offRoutePenalty: 250,     // 不顺路惩罚
    loadPenalty: 80,          // 满载度惩罚系数（载客率 × 该值）
    // 模拟参数
    busSpeed: 4.5,            // 校车平均速度 m/s（≈16 km/h）
    walkSpeed: 1.3,           // 步行速度 m/s
    offRouteExtra: 150        // 站点不在剩余线路上时，车辆需要「脱线」的附加代价（米）
  };

  /* ---- 站点种子数据（单位：米，相对校园中心） ---- */
  const STATION_SEED = [
    { id: 's1',  name: '东门',        east: 520,  north: 0 },
    { id: 's2',  name: '主楼广场',    east: 300,  north: 140 },
    { id: 's3',  name: '图书馆',      east: 120,  north: 240 },
    { id: 's4',  name: '第一教学楼',  east: -110, north: 300 },
    { id: 's5',  name: '第二教学楼',  east: -300, north: 80 },
    { id: 's6',  name: '学生公寓A区', east: -520, north: -180 },
    { id: 's7',  name: '学生公寓B区', east: -260, north: -400 },
    { id: 's8',  name: '食堂广场',    east: 60,   north: -280 },
    { id: 's9',  name: '体育馆',      east: 360,  north: -240 },
    { id: 's10', name: '实验楼',      east: 260,  north: 440 },
    { id: 's11', name: '西校门',      east: -580, north: 280 },
    { id: 's12', name: '南门',        east: 10,   north: -560 },
    { id: 's13', name: '校医院',      east: -400, north: 420 },
    { id: 's14', name: '北门',        east: -20,  north: 560 }
  ];

  /* ---- 三条环形线路（站 id 顺序即为行驶顺序，首尾相接成环） ---- */
  const ROUTES = {
    loopA: ['s14', 's10', 's3', 's4', 's11', 's13', 's5', 's6', 's7', 's12', 's8', 's9', 's1', 's2'],
    loopB: ['s2', 's3', 's10', 's4', 's5', 's8', 's12', 's9', 's1'],
    loopC: ['s6', 's7', 's12', 's8', 's2', 's3', 's4', 's5']
  };

  /* ---- 10 辆校车种子数据 ---- */
  const BUS_SEED = [
    { id: 'A-01', route: 'loopA', capacity: 10, passengers: 3,  start: 0,    speed: 4.0, color: '#2563eb' },
    { id: 'A-02', route: 'loopA', capacity: 8,  passengers: 2,  start: 700,  speed: 4.6, color: '#2563eb' },
    { id: 'A-03', route: 'loopA', capacity: 12, passengers: 5,  start: 1500, speed: 3.8, color: '#2563eb' },
    { id: 'A-04', route: 'loopA', capacity: 10, passengers: 10, start: 2400, speed: 4.2, color: '#2563eb' },
    { id: 'B-01', route: 'loopB', capacity: 14, passengers: 4,  start: 150,  speed: 5.0, color: '#7c3aed' },
    { id: 'B-02', route: 'loopB', capacity: 10, passengers: 1,  start: 900,  speed: 4.4, color: '#7c3aed' },
    { id: 'B-03', route: 'loopB', capacity: 14, passengers: 14, start: 1600, speed: 4.8, color: '#7c3aed' },
    { id: 'C-01', route: 'loopC', capacity: 8,  passengers: 2,  start: 250,  speed: 4.1, color: '#0d9488' },
    { id: 'C-02', route: 'loopC', capacity: 12, passengers: 6,  start: 1000, speed: 4.5, color: '#0d9488' },
    { id: 'C-03', route: 'loopC', capacity: 10, passengers: 0,  start: 1750, speed: 3.9, color: '#0d9488' }
  ];

  /* ======================= 3. 路线几何 ======================= */
  /** 把站点 id 序列编译成可计算里程的折线几何 */
  function buildGeom(routeIds, stationMap) {
    const pts = [];
    for (let i = 0; i < routeIds.length; i++) {
      const st = stationMap[routeIds[i]];
      if (!st) return null;              // 站点被删除后线路失效
      pts.push(st.latlng);
    }
    if (pts.length < 2) return null;
    pts.push(pts[0]);                    // 闭环
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
    }
    return { pts, cum, total: cum[cum.length - 1] };
  }

  /** 沿线路里程 s 处的位置与行驶方向 */
  function posAt(geom, s) {
    const n = geom.pts.length;
    const x = ((s % geom.total) + geom.total) % geom.total;
    let i = 0;
    while (i < n - 2 && geom.cum[i + 1] <= x) i++;
    const segLen = geom.cum[i + 1] - geom.cum[i] || 1;
    const t = Math.max(0, Math.min(1, (x - geom.cum[i]) / segLen));
    return {
      pos: lerpLL(geom.pts[i], geom.pts[i + 1], t),
      bearing: bearing(geom.pts[i], geom.pts[i + 1])
    };
  }

  /** 车辆当前位置沿剩余线路到达指定站点的折线点序列（用于地图画线） */
  function pathToStation(bus, stationId) {
    if (!bus.geom) return null;
    const n = bus.routeIds.length;
    const idx = bus.routeIds.indexOf(stationId);
    if (idx < 0) return null;
    const rel = (((bus.geom.cum[idx] - bus.s) % bus.geom.total) + bus.geom.total) % bus.geom.total;
    if (rel < 2) return [bus.pos];
    const pts = [bus.pos];
    let cur = 0;
    while (cur < n && bus.geom.cum[cur] <= bus.s) cur++;
    let k = cur % n;
    for (let guard = 0; guard <= n; guard++) {
      pts.push(bus.geom.pts[k]);
      if (k === idx) return pts;
      k = (k + 1) % n;
    }
    return pts;
  }

  /* ======================= 4. 世界（数据 + 模拟） ======================= */
  function rebuildWorld(world) {
    world.stationMap = {};
    world.stations.forEach(st => { world.stationMap[st.id] = st; });
    world.buses.forEach(bus => {
      bus.geom = buildGeom(bus.routeIds, world.stationMap);
      if (bus.geom) {
        bus.s = ((bus.s % bus.geom.total) + bus.geom.total) % bus.geom.total;
        const p = posAt(bus.geom, bus.s);
        bus.pos = p.pos;
        bus.heading = p.bearing;
      }
    });
  }

  function createWorld() {
    const world = {
      stations: STATION_SEED.map(s => ({ id: s.id, name: s.name, latlng: ll(s.east, s.north) })),
      buses: [],
      stationMap: {},
      customSeq: 1
    };

    BUS_SEED.forEach(seed => {
      world.buses.push({
        id: seed.id,
        name: seed.id,
        color: seed.color,
        routeKey: seed.route,
        routeIds: ROUTES[seed.route].slice(),
        capacity: seed.capacity,
        passengers: seed.passengers,
        speed: seed.speed,
        startS: seed.start,
        s: seed.start,
        geom: null,
        pos: { lat: CENTER.lat, lng: CENTER.lng },
        heading: 0
      });
    });

    /** 每 dt 秒推进一次模拟（车辆沿线路匀速前进） */
    world.tick = function (dt) {
      world.buses.forEach(bus => {
        if (!bus.geom) return;
        bus.s = (bus.s + bus.speed * dt) % bus.geom.total;
        if (bus.s < 0) bus.s += bus.geom.total;
        const p = posAt(bus.geom, bus.s);
        bus.pos = p.pos;
        bus.heading = p.bearing;
      });
    };

    /** 回到初始状态（车辆位置、载客、站点全部复位） */
    world.reset = function () {
      world.stations = STATION_SEED.map(s => ({ id: s.id, name: s.name, latlng: ll(s.east, s.north) }));
      world.customSeq = 1;
      world.buses.forEach(bus => {
        const seed = BUS_SEED.find(b => b.id === bus.id);
        bus.routeIds = ROUTES[seed.route].slice();
        bus.capacity = seed.capacity;
        bus.passengers = seed.passengers;
        bus.speed = seed.speed;
        bus.s = seed.start;
      });
      rebuildWorld(world);
    };

    /** 开发者手动添加站点 */
    world.addStation = function (name, latlng) {
      const id = 'u' + world.customSeq++;
      const st = { id, name: name || ('自定义站点' + (world.customSeq - 1)), latlng, custom: true };
      world.stations.push(st);
      rebuildWorld(world);
      return st;
    };

    world.updateStation = function (id, patch) {
      const st = world.stationMap[id];
      if (!st) return null;
      Object.assign(st, patch);
      rebuildWorld(world);
      return st;
    };

    world.removeStation = function (id) {
      world.stations = world.stations.filter(st => st.id !== id);
      world.buses.forEach(bus => {
        bus.routeIds = bus.routeIds.filter(sid => sid !== id);
      });
      rebuildWorld(world);
    };

    world.match = function (req, params) {
      return match(world, req, params);
    };

    rebuildWorld(world);
    return world;
  }

  /* ======================= 5. 单辆车 × 单个上车点的评估 ======================= */
  function evaluateBus(world, bus, pickupStation, dest, P) {
    const S = pickupStation.station.latlng;
    const pos = bus.pos;
    const geom = bus.geom;
    const idx = geom ? bus.routeIds.indexOf(pickupStation.station.id) : -1;

    /* --- 1) 接驾距离：站点在剩余线路上沿线路计距，否则按直线 + 脱线代价 --- */
    let stationOnPath = false;
    let alongDist = Infinity;
    if (idx >= 0 && geom) {
      stationOnPath = true;
      alongDist = (((geom.cum[idx] - bus.s) % geom.total) + geom.total) % geom.total;
      if (alongDist < 2) alongDist = 0;
    }
    const straight = haversine(pos, S);
    const pickUpDistance = stationOnPath ? alongDist : straight + P.offRouteExtra;
    // 车辆是否已经驶过该站（环形线路上需要再跑一整圈才回来）
    const passedStop = stationOnPath && geom && alongDist > geom.total * 0.5;

    /* --- 2) 剩余路线 & 是否经过目的地附近站点 --- */
    const remaining = [];
    if (geom) {
      bus.routeIds.forEach((sid, k) => {
        const d = (((geom.cum[k] - bus.s) % geom.total) + geom.total) % geom.total;
        const st = world.stationMap[sid];
        if (d > 2 && st) remaining.push({ id: sid, name: st.name, latlng: st.latlng, d });
      });
    }
    // 只有「接到乘客之后」才会经过的站点才算顺路依据（环形线路必须看先后顺序）
    const dToPickup = stationOnPath ? alongDist : Infinity;
    let nearDest = null;
    for (let i = 0; i < remaining.length; i++) {
      const r = remaining[i];
      if (r.d < dToPickup) continue;                                   // 上车点之前的站不算
      if (haversine(r.latlng, dest) <= P.nearDestRadius) { nearDest = r; break; }
    }

    /* --- 3) 顺路判定：方向夹角 或 剩余路线覆盖目的地 --- */
    const toDest = bearing(S, dest);
    const angHeading = angleDiff(bus.heading, toDest);        // 当前行驶方向
    const angToPickup = angleDiff(bearing(pos, S), toDest);   // 剩余路线方向
    const dirAngle = Math.min(angHeading, angToPickup);
    const isOnRoute = !!nearDest || dirAngle <= P.angleThreshold;

    /* --- 4) 绕行距离 --- */
    const base = haversine(pos, dest);
    const detour = Math.max(0, pickUpDistance + haversine(S, dest) - base);

    /* --- 5) 硬约束 --- */
    const full = bus.passengers >= bus.capacity;
    const walk = pickupStation.walk;
    let allowed = true;
    const reasons = [];

    if (full) {
      allowed = false;
      reasons.push(`已满员（${bus.passengers}/${bus.capacity}），不可接`);
    } else if (pickUpDistance > P.maxPickupDistance) {
      allowed = false;
      reasons.push(`接驾距离 ${Math.round(pickUpDistance)} 米，超过上限 ${P.maxPickupDistance} 米`);
    } else if (!isOnRoute) {
      if (pickUpDistance <= P.nearPickupDistance && detour <= P.maxDetour) {
        reasons.push(`不顺路但距离较近，可接（接驾 ${Math.round(pickUpDistance)} 米 ≤ ${P.nearPickupDistance} 米，绕行 ${Math.round(detour)} 米 ≤ ${P.maxDetour} 米），优先级降低`);
      } else {
        allowed = false;
        if (pickUpDistance > P.nearPickupDistance) {
          reasons.push(`不顺路，且接驾距离 ${Math.round(pickUpDistance)} 米超过近距阈值 ${P.nearPickupDistance} 米`);
        } else {
          reasons.push(`不顺路，且预计绕行 ${Math.round(detour)} 米超过上限 ${P.maxDetour} 米`);
        }
      }
    } else {
      reasons.push(nearDest
        ? `顺路：剩余路线将经过目的地附近的「${nearDest.name}」站（距目的地 ${Math.round(haversine(nearDest.latlng, dest))} 米）`
        : `顺路：校车行驶方向与「上车点→目的地」方向夹角仅 ${Math.round(dirAngle)}°（≤ ${P.angleThreshold}°）`);
    }

    /* --- 6) 评分： 接驾×1.0 + 绕行×0.8 + 不顺路惩罚 − 顺路奖励 --- */
    const score =
      pickUpDistance * P.pickUpWeight +
      detour * P.detourWeight +
      walk * P.walkWeight +
      (bus.passengers / bus.capacity) * P.loadPenalty +
      (isOnRoute ? -P.onRouteBonus : P.offRoutePenalty);

    /* --- 7) 时间估算 --- */
    const etaToPickup = pickUpDistance / P.busSpeed;
    const ride = haversine(S, dest) / P.busSpeed;
    const walkSec = walk / P.walkSpeed;

    const reasonShort = !allowed
      ? reasons[0]
      : isOnRoute
        ? `顺路，接驾距离 ${Math.round(pickUpDistance)} 米，预计绕行 ${Math.round(detour)} 米`
        : `不顺路但距离较近，可接，预计绕行 ${Math.round(detour)} 米`;

    return {
      busId: bus.id,
      busName: bus.name,
      color: bus.color,
      passengers: bus.passengers,
      capacity: bus.capacity,
      status: full ? '满员' : (bus.passengers === 0 ? '空闲' : '载客'),
      station: pickupStation.station,
      stationName: pickupStation.station.name,
      walkDistance: walk,
      pickUpDistance,
      detour,
      isOnRoute,
      nearDestStation: nearDest ? nearDest.name : null,
      dirAngle,
      stationOnPath,
      passedStop: !!passedStop,
      etaToPickupSec: etaToPickup,
      rideSec: ride,
      walkSec,
      totalSec: walkSec + etaToPickup + ride,
      allowed,
      score,
      reasons,
      reasonShort
    };
  }

  /* ======================= 6. 对外匹配入口 ======================= */
  function match(world, req, params) {
    const P = Object.assign({}, DEFAULT_PARAMS, params || {});
    const dest = req.dest;
    const pickupStations = world.stations
      .map(st => ({ station: st, walk: haversine(req.pickup, st.latlng) }))
      .filter(x => x.walk <= P.walkRadius)
      .sort((a, b) => a.walk - b.walk);

    const result = {
      ok: true,
      message: '',
      params: P,
      pickupStations,
      candidates: [],
      best: null
    };

    if (!pickupStations.length) {
      result.ok = false;
      result.message = `附近 ${P.walkRadius} 米内无可用站点，请调整位置或由开发者添加站点`;
      return result;
    }

    // 每辆车只保留「最合适的那个上车点」
    const perBus = [];
    world.buses.forEach(bus => {
      let best = null;
      pickupStations.forEach(ps => {
        const ev = evaluateBus(world, bus, ps, dest, P);
        if (!best) { best = ev; return; }
        if (ev.allowed && !best.allowed) { best = ev; return; }
        if (ev.allowed === best.allowed && ev.score < best.score) best = ev;
      });
      if (best) perBus.push(best);
    });

    // 排序：可接优先 → 顺路优先 → 评分低者优先
    const rank = c => (c.allowed ? (c.isOnRoute ? 0 : 1) : 2);
    perBus.sort((a, b) => (rank(a) !== rank(b) ? rank(a) - rank(b) : a.score - b.score));

    result.candidates = perBus;
    result.best = perBus.find(c => c.allowed) || null;
    if (!result.best) {
      result.ok = false;
      result.message = '当前没有满足硬约束的校车，可稍后再试或放宽参数';
    }
    return result;
  }

  /* ======================= 7. 导出 ======================= */
  const Engine = {
    CENTER,
    DEFAULT_PARAMS,
    STATION_SEED,
    ROUTES,
    BUS_SEED,
    haversine,
    bearing,
    angleDiff,
    lerpLL,
    ll,
    buildGeom,
    posAt,
    pathToStation,
    createWorld,
    evaluateBus,
    match
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  global.CampusEngine = Engine;
})(typeof globalThis !== 'undefined' ? globalThis : this);
