/* =====================================================================
 * 校园校车 —— 离线单文件版引擎（JS 移植自 C++ engine.cpp / roadnet.cpp）
 * ---------------------------------------------------------------------
 * 用途：让「网页版」可以双击直接打开（file://），不依赖本地服务/编译器。
 * 实现方式：把 C++ 的 HTTP 接口在浏览器里用内存实现，并接管 fetch('api/*')，
 *           因此 web/app.js 可以原样复用，界面与交互和服务版完全一致。
 * 一致性：公式逐条对照 cpp/engine.cpp 与 cpp/roadnet.cpp（路网 Floyd-Warshall、
 *        任意点吸附、三口径接驾/绕行/行程、评分与硬约束判定）；
 *        数字以 tests/compare.cjs / verify-offline 脚本与服务版逐场景核对。
 * 注意：这是「网页演示版」，正式交付仍以 C++ 服务为准（性能、可维护性、真实路网扩展）。
 * ===================================================================== */
(function () {
  'use strict';

  /* ======================= 1. 地理工具（与 C++ 同公式） ======================= */
  const EARTH_R = 6371000;
  const M_LAT = 111320.0;
  const CENTER = { lat: 39.999, lng: 116.326 };
  let MLNG = M_LAT * Math.cos(CENTER.lat * Math.PI / 180);

  const toRad = d => d * Math.PI / 180;
  const toDeg = r => r * 180 / Math.PI;

  function setCenter(c) {
    CENTER.lat = c.lat;
    CENTER.lng = c.lng;
    MLNG = M_LAT * Math.cos(CENTER.lat * Math.PI / 180);
  }

  function haversine(a, b) {
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function bearing(a, b) {
    const p1 = toRad(a.lat), p2 = toRad(b.lat);
    const dl = toRad(b.lng - a.lng);
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function angleDiff(a, b) {
    let d = ((a - b + 540) % 360) - 180;
    return Math.abs(d);
  }

  function lerpLL(a, b, t) {
    return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
  }

  function posMod(x, m) {
    let r = x % m;
    return r < 0 ? r + m : r;
  }

  /* ======================= 2. 参数与数据 ======================= */
  const DEFAULT_PARAMS = {
    walkRadius: 100, maxPickupDistance: 800, angleThreshold: 60, nearDestRadius: 150,
    nearPickupDistance: 300, maxDetour: 500, pickUpWeight: 1.0, detourWeight: 0.8,
    walkWeight: 0.3, onRouteBonus: 300, offRoutePenalty: 250, loadPenalty: 80,
    busSpeed: 4.5, walkSpeed: 1.3, offRouteExtra: 150, distanceMode: 1
  };

  const DATA = window.__CAMPUS_JSON__;
  if (!DATA || !Array.isArray(DATA.stations) || !Array.isArray(DATA.routes)) {
    throw new Error('离线版缺少校区数据 window.__CAMPUS_JSON__');
  }
  setCenter(DATA.center || { lat: 39.999, lng: 116.326 });

  const routesByKey = {};
  DATA.routes.forEach(r => { routesByKey[r.key] = r; });

  function stopsOf(key) {
    const r = routesByKey[key];
    return r && Array.isArray(r.stops) ? r.stops.slice() : [];
  }

  /** 数据文件未给 buses 时，按线路自动生成演示车辆（与 C++ autoGenCampusBuses 一致） */
  function autoGenBuses() {
    const colors = ['#2563eb', '#7c3aed', '#0d9488', '#ea580c', '#0891b2', '#db2777'];
    const caps = [10, 8, 12, 10];
    const pass = [3, 2, 5, 10];
    const speeds = [4.0, 4.6, 3.8, 4.2];
    const out = [];
    DATA.routes.forEach((r, ri) => {
      let letter = String.fromCharCode(65 + (ri % 26));
      const last = (r.key || '').slice(-1);
      if (last && /[a-zA-Z]/.test(last)) letter = last.toUpperCase();
      const count = ri === 0 ? 4 : 3;
      for (let k = 0; k < count; k++) {
        out.push({
          id: letter + '-' + String(k + 1).padStart(2, '0'), route: r.key,
          color: colors[ri % 6], capacity: caps[k % 4], passengers: pass[k % 4],
          speed: speeds[k % 4], start: 150 + k * 700
        });
      }
    });
    return out;
  }

  function makeStations() {
    return DATA.stations.map(st => ({
      id: st.id, name: st.name,
      latlng: { lat: st.lat, lng: st.lng }, custom: false
    }));
  }

  /* ======================= 3. 世界与模拟 ======================= */
  function buildGeom(routeIds, world) {
    const g = { pts: [], cum: [], total: 0, ok: false };
    for (const id of routeIds) {
      const idx = world.stationIndex[id];
      if (idx === undefined) return g;   // 站点被删除后线路失效
      g.pts.push(world.stations[idx].latlng);
    }
    if (g.pts.length < 2) return g;
    g.pts.push(g.pts[0]);                // 闭环
    g.cum.push(0);
    for (let i = 1; i < g.pts.length; i++) {
      g.cum.push(g.cum[i - 1] + haversine(g.pts[i - 1], g.pts[i]));
    }
    g.total = g.cum[g.cum.length - 1];
    g.ok = true;
    return g;
  }

  function posAt(g, s) {
    const n = g.pts.length;
    const x = posMod(s, g.total);
    let i = 0;
    while (i < n - 2 && g.cum[i + 1] <= x) i++;
    let segLen = g.cum[i + 1] - g.cum[i];
    if (segLen === 0) segLen = 1;
    let t = (x - g.cum[i]) / segLen;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    return { pos: lerpLL(g.pts[i], g.pts[i + 1], t), heading: bearing(g.pts[i], g.pts[i + 1]) };
  }

  function createWorld() {
    const world = { stations: makeStations(), buses: [], customSeq: 1, stationIndex: {}, road: null };
    const busDefs = (DATA.buses && DATA.buses.length) ? DATA.buses : autoGenBuses();
    for (const def of busDefs) {
      world.buses.push({
        id: def.id, name: def.id, color: def.color, routeKey: def.route,
        routeIds: stopsOf(def.route), capacity: def.capacity, passengers: def.passengers,
        speed: def.speed, startS: def.start, s: def.start,
        pos: { lat: CENTER.lat, lng: CENTER.lng }, heading: 0, geom: null
      });
    }
    rebuildWorld(world);
    return world;
  }

  function rebuildWorld(world) {
    world.stationIndex = {};
    world.stations.forEach((st, i) => { world.stationIndex[st.id] = i; });
    world.buses.forEach(bus => {
      bus.geom = buildGeom(bus.routeIds, world);
      if (bus.geom.ok) {
        bus.s = posMod(bus.s, bus.geom.total);
        const at = posAt(bus.geom, bus.s);
        bus.pos = at.pos;
        bus.heading = at.heading;
      }
    });
    world.road = buildRoadNet(world);
  }

  function tick(world, dt) {
    world.buses.forEach(bus => {
      if (!bus.geom.ok) return;
      bus.s = posMod(bus.s + bus.speed * dt, bus.geom.total);
      const at = posAt(bus.geom, bus.s);
      bus.pos = at.pos;
      bus.heading = at.heading;
    });
  }

  function addStation(world, name, latlng) {
    const id = 'u' + (world.customSeq++);
    world.stations.push({
      id, name: (name && name.trim()) ? name.trim() : ('自定义站点' + (world.customSeq - 1)),
      latlng: { lat: latlng.lat, lng: latlng.lng }, custom: true
    });
    rebuildWorld(world);
    return world;
  }

  function updateStation(world, id, name, latlng, hasName, hasLatLng) {
    const idx = world.stationIndex[id];
    if (idx === undefined) return false;
    const st = world.stations[idx];
    if (hasName) st.name = name;
    if (hasLatLng) st.latlng = { lat: latlng.lat, lng: latlng.lng };
    rebuildWorld(world);
    return true;
  }

  function removeStation(world, id) {
    const idx = world.stationIndex[id];
    if (idx === undefined) return false;
    world.stations.splice(idx, 1);
    world.buses.forEach(bus => {
      bus.routeIds = bus.routeIds.filter(x => x !== id);
    });
    rebuildWorld(world);
    return true;
  }

  function pathToStation(bus, stationId) {
    const pts = [];
    if (!bus.geom.ok) return pts;
    const idx = bus.routeIds.indexOf(stationId);
    if (idx < 0) return pts;
    const n = bus.routeIds.length;
    const rel = posMod(bus.geom.cum[idx] - bus.s, bus.geom.total);
    if (rel < 2) { pts.push(bus.pos); return pts; }
    pts.push(bus.pos);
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

  /* ======================= 4. 模拟路网（roadnet.cpp 移植） ======================= */
  const K_INF = 1e18;
  const K_NODE_SNAP = 1.0;
  const K_SAME_POINT = 0.3;

  function toEastNorth(p) {
    return { e: (p.lng - CENTER.lng) * MLNG, n: (p.lat - CENTER.lat) * M_LAT };
  }
  function samePoint(a, b) { return haversine(a, b) <= K_SAME_POINT; }
  function pushPoint(out, p) {
    if (!out.length || !samePoint(out[out.length - 1], p)) out.push(p);
  }

  function snapToEdge(net, e, p) {
    const A = net.nodes[e.a].latlng, B = net.nodes[e.b].latlng;
    const ae = toEastNorth(A), be = toEastNorth(B), pe = toEastNorth(p);
    const abe = be.e - ae.e, abn = be.n - ae.n;
    const ab2 = abe * abe + abn * abn;
    let t = 0;
    if (ab2 > 1e-9) t = ((pe.e - ae.e) * abe + (pe.n - ae.n) * abn) / ab2;
    t = Math.min(1, Math.max(0, t));
    const proj = lerpLL(A, B, t);
    return { proj, t, access: haversine(p, proj) };
  }

  function collectAttachments(net, rp) {
    const out = [];
    if (!rp || !rp.ok) return out;
    if (rp.isNode) { out.push({ node: rp.node, cost: 0 }); return out; }
    const e = net.edges[rp.edge];
    out.push({ node: e.a, cost: rp.t * e.len });
    out.push({ node: e.b, cost: (1 - rp.t) * e.len });
    return out;
  }

  function compose(net, a, b) {
    const ca = collectAttachments(net, a);
    const cb = collectAttachments(net, b);
    let best = K_INF, nodeA = -1, nodeB = -1, bestDirect = K_INF;
    if (!a.isNode && !b.isNode && a.edge === b.edge) {
      bestDirect = a.access + Math.abs(a.t - b.t) * net.edges[a.edge].len + b.access;
      best = bestDirect;
    }
    for (const x of ca) {
      const row = x.node * net.n;
      for (const y of cb) {
        const d = net.dist[row + y.node];
        if (d >= K_INF) continue;
        const total = a.access + x.cost + d + y.cost + b.access;
        if (total < best) { best = total; nodeA = x.node; nodeB = y.node; }
      }
    }
    return { best, nodeA, nodeB };
  }

  function locateRoadPoint(net, p) {
    const rp = { ok: false, isNode: false, node: -1, edge: -1, t: 0, proj: null, access: 0 };
    if (!net.ok || !net.edges.length) return rp;
    let bestNode = K_INF, nodeIdx = -1;
    for (let i = 0; i < net.n; i++) {
      const d = haversine(p, net.nodes[i].latlng);
      if (d < bestNode) { bestNode = d; nodeIdx = i; }
    }
    if (nodeIdx >= 0 && bestNode <= K_NODE_SNAP) {
      rp.ok = true; rp.isNode = true; rp.node = nodeIdx;
      rp.proj = net.nodes[nodeIdx].latlng; rp.access = bestNode;
      return rp;
    }
    let bestAccess = K_INF, edgeIdx = -1, bestT = 0, bestProj = null;
    for (let ei = 0; ei < net.edges.length; ei++) {
      const s = snapToEdge(net, net.edges[ei], p);
      if (s.access < bestAccess - 1e-9) {
        bestAccess = s.access; edgeIdx = ei; bestT = s.t; bestProj = s.proj;
      }
    }
    if (edgeIdx < 0) return rp;
    rp.ok = true; rp.edge = edgeIdx; rp.t = bestT; rp.proj = bestProj; rp.access = bestAccess;
    return rp;
  }

  function buildRoadNet(world) {
    const net = { nodes: [], edges: [], nodeOf: {}, n: 0, dist: null, next: null, ok: false };
    // 节点：任一车辆线路上的站点（稳定顺序）
    world.buses.forEach(bus => {
      bus.routeIds.forEach(id => {
        if (net.nodeOf[id] !== undefined) return;
        const idx = world.stationIndex[id];
        if (idx === undefined) return;
        net.nodeOf[id] = net.nodes.length;
        net.nodes.push({ id, latlng: world.stations[idx].latlng });
      });
    });
    net.n = net.nodes.length;
    if (net.n < 2) return net;

    // 边：三条环线的相邻站段取并集（无向、去重，保留更短长度）
    const indexOf = id => (net.nodeOf[id] === undefined ? -1 : net.nodeOf[id]);
    const addEdge = (a, b) => {
      if (a === b) return;
      const len = haversine(net.nodes[a].latlng, net.nodes[b].latlng);
      for (const e of net.edges) {
        if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) {
          e.len = Math.min(e.len, len);
          return;
        }
      }
      net.edges.push({ a, b, len });
    };
    world.buses.forEach(bus => {
      const ids = bus.routeIds;
      if (ids.length < 2) return;
      for (let k = 0; k < ids.length; k++) {
        const a = indexOf(ids[k]);
        const b = indexOf(ids[(k + 1) % ids.length]);
        if (a >= 0 && b >= 0) addEdge(a, b);
      }
    });
    if (!net.edges.length) return net;

    const n = net.n;
    net.dist = new Float64Array(n * n).fill(K_INF);
    net.next = new Int32Array(n * n).fill(-1);
    for (let i = 0; i < n; i++) { net.dist[i * n + i] = 0; net.next[i * n + i] = i; }
    net.edges.forEach(e => {
      const ab = e.a * n + e.b, ba = e.b * n + e.a;
      if (e.len < net.dist[ab]) {
        net.dist[ab] = e.len; net.dist[ba] = e.len;
        net.next[ab] = e.b; net.next[ba] = e.a;
      }
    });
    // Floyd-Warshall（n ≈ 14，一行不优化也很快）
    for (let k = 0; k < n; k++) {
      const kk = k * n;
      for (let i = 0; i < n; i++) {
        const ik = i * n + k;
        const dik = net.dist[ik];
        if (dik >= K_INF) continue;
        const ii = i * n;
        for (let j = 0; j < n; j++) {
          const dkj = net.dist[kk + j];
          if (dkj >= K_INF) continue;
          const via = dik + dkj;
          const ij = ii + j;
          if (via < net.dist[ij] - 1e-9) {
            net.dist[ij] = via;
            net.next[ij] = net.next[ik];
          }
        }
      }
    }
    net.ok = true;
    return net;
  }

  function roadDistance(net, a, b) {
    if (!net.ok) return -1;
    const pa = locateRoadPoint(net, a);
    const pb = locateRoadPoint(net, b);
    if (!pa.ok || !pb.ok) return -1;
    const c = compose(net, pa, pb);
    return c.best >= K_INF ? -1 : c.best;
  }

  function roadPath(net, a, b) {
    const out = [];
    if (!net.ok) return out;
    const pa = locateRoadPoint(net, a);
    const pb = locateRoadPoint(net, b);
    if (!pa.ok || !pb.ok) return out;
    const ca = collectAttachments(net, pa);
    const cb = collectAttachments(net, pb);
    let best = K_INF, direct = false, nodeA = -1, nodeB = -1;
    if (!pa.isNode && !pb.isNode && pa.edge === pb.edge) {
      best = pa.access + Math.abs(pa.t - pb.t) * net.edges[pa.edge].len + pb.access;
      direct = true;
    }
    for (const x of ca) {
      const row = x.node * net.n;
      for (const y of cb) {
        const d = net.dist[row + y.node];
        if (d >= K_INF) continue;
        const total = pa.access + x.cost + d + y.cost + pb.access;
        if (total + 1e-9 < best) { best = total; direct = false; nodeA = x.node; nodeB = y.node; }
      }
    }
    if (best >= K_INF) return out;
    pushPoint(out, a);
    if (direct) {
      pushPoint(out, pa.proj); pushPoint(out, pb.proj); pushPoint(out, b);
      return out;
    }
    pushPoint(out, pa.proj);
    pushPoint(out, net.nodes[nodeA].latlng);
    let cur = nodeA, guard = 0;
    while (cur !== nodeB && guard++ <= net.n) {
      const nx = net.next[cur * net.n + nodeB];
      if (nx < 0 || nx === cur) break;
      pushPoint(out, net.nodes[nx].latlng);
      cur = nx;
    }
    pushPoint(out, net.nodes[nodeB].latlng);
    pushPoint(out, pb.proj);
    pushPoint(out, b);
    return out;
  }

  /* ======================= 5. 单辆车 × 单个上车点评估（evaluateBus 移植） ======================= */
  function distOrStraight(net, a, b) {
    if (!net || !net.ok) return haversine(a, b);
    const d = roadDistance(net, a, b);
    return d < 0 ? haversine(a, b) : d;
  }

  const jsRound = v => Math.round(v);
  const jsNum = v => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6))));
  const numStr = v => String(Math.round(v));

  function evaluateBus(world, bus, pickupStation, dest, P) {
    const c = {};
    const S = pickupStation.station.latlng;
    const pos = bus.pos;
    const geom = bus.geom;
    const road = P.distanceMode === 1 && world.road && world.road.ok;

    let idx = -1;
    if (geom.ok) {
      idx = bus.routeIds.indexOf(pickupStation.station.id);
    }

    /* 1) 接驾距离 */
    let stationOnPath = false;
    let alongDist = Infinity;
    if (idx >= 0 && geom.ok) {
      stationOnPath = true;
      alongDist = posMod(geom.cum[idx] - bus.s, geom.total);
      if (alongDist < 2) alongDist = 0;
    }
    const straight = haversine(pos, S);
    const offPathDist = stationOnPath ? straight : (road ? distOrStraight(world.road, pos, S) : straight);
    const pickUpDistance = stationOnPath ? alongDist : offPathDist + P.offRouteExtra;
    const passedStop = stationOnPath && geom.ok && alongDist > geom.total * 0.5;

    /* 2) 剩余路线 & 目的地附近站点 */
    const remaining = [];
    if (geom.ok) {
      for (let k = 0; k < bus.routeIds.length; k++) {
        const d = posMod(geom.cum[k] - bus.s, geom.total);
        const si = world.stationIndex[bus.routeIds[k]];
        if (d > 2 && si !== undefined) {
          const st = world.stations[si];
          remaining.push({ name: st.name, latlng: st.latlng, d });
        }
      }
    }
    const dToPickup = stationOnPath ? alongDist : Infinity;
    let nearDest = null, nearDestDist = 0;
    for (const r of remaining) {
      if (r.d < dToPickup) continue;
      const dDest = haversine(r.latlng, dest);
      if (dDest <= P.nearDestRadius) { nearDest = r; nearDestDist = dDest; break; }
    }

    /* 3) 顺路判定 */
    const toDest = bearing(S, dest);
    const angHeading = angleDiff(bus.heading, toDest);
    const angToPickup = angleDiff(bearing(pos, S), toDest);
    const dirAngle = Math.min(angHeading, angToPickup);
    const isOnRoute = (nearDest !== null) || dirAngle <= P.angleThreshold;

    /* 4) 绕行距离 */
    const base = road ? distOrStraight(world.road, pos, dest) : haversine(pos, dest);
    const rideDistance = road ? distOrStraight(world.road, S, dest) : haversine(S, dest);
    const detour = Math.max(0, pickUpDistance + rideDistance - base);

    /* 5) 硬约束 */
    const full = bus.passengers >= bus.capacity;
    const walk = pickupStation.walk;
    let allowed = true;
    const reasons = [];

    if (full) {
      allowed = false;
      reasons.push('已满员（' + numStr(bus.passengers) + '/' + numStr(bus.capacity) + '），不可接');
    } else if (pickUpDistance > P.maxPickupDistance) {
      allowed = false;
      reasons.push('接驾距离 ' + numStr(jsRound(pickUpDistance)) + ' 米，超过上限 ' + jsNum(P.maxPickupDistance) + ' 米');
    } else if (!isOnRoute) {
      if (pickUpDistance <= P.nearPickupDistance && detour <= P.maxDetour) {
        reasons.push('不顺路但距离较近，可接（接驾 ' + numStr(jsRound(pickUpDistance)) + ' 米 ≤ ' +
          jsNum(P.nearPickupDistance) + ' 米，绕行 ' + numStr(jsRound(detour)) + ' 米 ≤ ' +
          jsNum(P.maxDetour) + ' 米），优先级降低');
      } else {
        allowed = false;
        if (pickUpDistance > P.nearPickupDistance) {
          reasons.push('不顺路，且接驾距离 ' + numStr(jsRound(pickUpDistance)) + ' 米超过近距阈值 ' +
            jsNum(P.nearPickupDistance) + ' 米');
        } else {
          reasons.push('不顺路，且预计绕行 ' + numStr(jsRound(detour)) + ' 米超过上限 ' +
            jsNum(P.maxDetour) + ' 米');
        }
      }
    } else {
      if (nearDest) {
        reasons.push('顺路：剩余路线将经过目的地附近的「' + nearDest.name + '」站（距目的地 ' +
          numStr(jsRound(nearDestDist)) + ' 米）');
      } else {
        reasons.push('顺路：校车行驶方向与「上车点→目的地」方向夹角仅 ' + numStr(jsRound(dirAngle)) +
          '°（≤ ' + jsNum(P.angleThreshold) + '°）');
      }
    }

    /* 6) 评分 */
    const score = pickUpDistance * P.pickUpWeight + detour * P.detourWeight + walk * P.walkWeight +
      (bus.passengers / bus.capacity) * P.loadPenalty +
      (isOnRoute ? -P.onRouteBonus : P.offRoutePenalty);

    /* 7) 时间 */
    const etaToPickup = pickUpDistance / P.busSpeed;
    const ride = rideDistance / P.busSpeed;
    const walkSec = walk / P.walkSpeed;

    let reasonShort;
    if (!allowed) reasonShort = reasons.length ? reasons[0] : '';
    else if (isOnRoute) reasonShort = '顺路，接驾距离 ' + numStr(jsRound(pickUpDistance)) +
      ' 米，预计绕行 ' + numStr(jsRound(detour)) + ' 米';
    else reasonShort = '不顺路但距离较近，可接，预计绕行 ' + numStr(jsRound(detour)) + ' 米';

    c.busId = bus.id; c.busName = bus.name; c.color = bus.color;
    c.passengers = bus.passengers; c.capacity = bus.capacity;
    c.status = full ? '满员' : (bus.passengers === 0 ? '空闲' : '载客');
    c.station = pickupStation.station; c.stationName = pickupStation.station.name;
    c.walkDistance = walk; c.pickUpDistance = pickUpDistance; c.detour = detour;
    c.isOnRoute = isOnRoute;
    if (nearDest) c.nearDestStation = nearDest.name;
    c.dirAngle = dirAngle; c.stationOnPath = stationOnPath; c.passedStop = passedStop;
    c.etaToPickupSec = etaToPickup; c.rideSec = ride; c.walkSec = walkSec;
    c.totalSec = walkSec + etaToPickup + ride;
    c.allowed = allowed; c.score = score; c.reasons = reasons; c.reasonShort = reasonShort;
    c.path = pathToStation(bus, pickupStation.station.id);
    c.rideDistance = rideDistance;
    c.ridePath = road ? roadPath(world.road, S, dest) : [];
    if (!c.ridePath.length) c.ridePath = [{ lat: S.lat, lng: S.lng }, { lat: dest.lat, lng: dest.lng }];
    return c;
  }

  /* ======================= 6. 匹配入口（match 移植） ======================= */
  function match(world, pickup, dest, params) {
    const res = { ok: true, candidates: [], bestIndex: -1, message: '' };

    const pickupStations = [];
    world.stations.forEach(st => {
      const walk = haversine(pickup, st.latlng);
      if (walk <= params.walkRadius) pickupStations.push({ station: st, walk, from: pickup });
    });
    pickupStations.sort((a, b) => a.walk - b.walk);   // 稳定排序（JS 规范保证）

    if (!pickupStations.length) {
      res.ok = false;
      res.message = '附近 ' + jsNum(params.walkRadius) + ' 米内无可用站点，请调整位置或由开发者添加站点';
      return res;
    }

    // 每辆车只保留「最合适的那个上车点」
    const perBus = [];
    world.buses.forEach(bus => {
      let best = null;
      pickupStations.forEach(ps => {
        const ev = evaluateBus(world, bus, ps, dest, params);
        if (!best) { best = ev; return; }
        if (ev.allowed && !best.allowed) { best = ev; return; }
        if (ev.allowed === best.allowed && ev.score < best.score) best = ev;
      });
      if (best) perBus.push(best);
    });

    // 排序：可接优先 → 顺路优先 → 评分低者优先
    const rank = c => (c.allowed ? (c.isOnRoute ? 0 : 1) : 2);
    perBus.sort((a, b) => {
      const ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.score - b.score;
    });

    res.candidates = perBus;
    for (let i = 0; i < perBus.length; i++) {
      if (perBus[i].allowed) { res.bestIndex = i; break; }
    }
    if (res.bestIndex < 0) {
      res.ok = false;
      res.message = '当前没有满足硬约束的校车，可稍后再试或放宽参数';
    }
    return res;
  }

  /* ======================= 7. JSON 序列化（对齐 server.cpp） ======================= */
  const llJson = p => '{"lat":' + p.lat + ',"lng":' + p.lng + '}';

  function stationJson(st) {
    return '{"id":' + JSON.stringify(st.id) + ',"name":' + JSON.stringify(st.name) +
      ',"latlng":' + llJson(st.latlng) + ',"custom":' + (st.custom ? 'true' : 'false') + '}';
  }

  function busJson(bus) {
    return '{"id":' + JSON.stringify(bus.id) + ',"name":' + JSON.stringify(bus.name) +
      ',"color":' + JSON.stringify(bus.color) + ',"routeKey":' + JSON.stringify(bus.routeKey) +
      ',"capacity":' + bus.capacity + ',"passengers":' + bus.passengers +
      ',"pos":' + llJson(bus.pos) + ',"heading":' + bus.heading +
      ',"s":' + bus.s + ',"speed":' + bus.speed + '}';
  }

  function candidateJson(c) {
    const path = c.path.map(llJson).join(',');
    const ridePath = c.ridePath.map(llJson).join(',');
    let s = '{"busId":' + JSON.stringify(c.busId) + ',"busName":' + JSON.stringify(c.busName) +
      ',"color":' + JSON.stringify(c.color) + ',"passengers":' + c.passengers +
      ',"capacity":' + c.capacity + ',"status":' + JSON.stringify(c.status) +
      ',"station":' + stationJson(c.station) + ',"stationName":' + JSON.stringify(c.stationName) +
      ',"walkDistance":' + c.walkDistance + ',"pickUpDistance":' + c.pickUpDistance +
      ',"detour":' + c.detour + ',"isOnRoute":' + (c.isOnRoute ? 'true' : 'false');
    if (c.nearDestStation !== undefined) s += ',"nearDestStation":' + JSON.stringify(c.nearDestStation);
    s += ',"dirAngle":' + c.dirAngle + ',"stationOnPath":' + (c.stationOnPath ? 'true' : 'false') +
      ',"passedStop":' + (c.passedStop ? 'true' : 'false') +
      ',"etaToPickupSec":' + c.etaToPickupSec + ',"rideSec":' + c.rideSec +
      ',"walkSec":' + c.walkSec + ',"totalSec":' + c.totalSec +
      ',"allowed":' + (c.allowed ? 'true' : 'false') + ',"score":' + c.score +
      ',"reasons":' + JSON.stringify(c.reasons) + ',"reasonShort":' + JSON.stringify(c.reasonShort) +
      ',"path":[' + path + '],"ridePath":[' + ridePath + '],"rideDistance":' + c.rideDistance + '}';
    return s;
  }

  function paramsJson(P) {
    return '{"walkRadius":' + P.walkRadius + ',"maxPickupDistance":' + P.maxPickupDistance +
      ',"angleThreshold":' + P.angleThreshold + ',"nearDestRadius":' + P.nearDestRadius +
      ',"nearPickupDistance":' + P.nearPickupDistance + ',"maxDetour":' + P.maxDetour +
      ',"pickUpWeight":' + P.pickUpWeight + ',"detourWeight":' + P.detourWeight +
      ',"walkWeight":' + P.walkWeight + ',"onRouteBonus":' + P.onRouteBonus +
      ',"offRoutePenalty":' + P.offRoutePenalty + ',"loadPenalty":' + P.loadPenalty +
      ',"busSpeed":' + P.busSpeed + ',"walkSpeed":' + P.walkSpeed +
      ',"offRouteExtra":' + P.offRouteExtra + ',"distanceMode":' + P.distanceMode + '}';
  }

  function roadsJson(net) {
    const nodes = net.nodes.map(n => '{"id":' + JSON.stringify(n.id) + ',"lat":' + n.latlng.lat +
      ',"lng":' + n.latlng.lng + '}').join(',');
    const edges = net.edges.map(e => '{"a":' + e.a + ',"b":' + e.b + ',"len":' + e.len + '}').join(',');
    return '{"nodes":[' + nodes + '],"edges":[' + edges + '],"ok":' + (net.ok ? 'true' : 'false') + '}';
  }

  function worldJson(world) {
    return '{"name":' + JSON.stringify(DATA.name || '演示校区') +
      ',"center":' + llJson(CENTER) +
      ',"defaultParams":' + paramsJson(DEFAULT_PARAMS) +
      ',"stations":[' + world.stations.map(stationJson).join(',') + ']' +
      ',"buses":[' + world.buses.map(busJson).join(',') + ']' +
      ',"customSeq":' + world.customSeq +
      ',"roads":' + roadsJson(world.road) + '}';
  }

  function matchJson(res) {
    let s = '{"ok":' + (res.ok ? 'true' : 'false') +
      ',"message":' + JSON.stringify(res.message || '') +
      ',"bestIndex":' + res.bestIndex +
      ',"candidates":[' + res.candidates.map(candidateJson).join(',') + ']';
    s += ',"best":' + (res.bestIndex >= 0 ? candidateJson(res.candidates[res.bestIndex]) : 'null') + '}';
    return s;
  }

  /* ======================= 8. 内存版 HTTP 接口（fetch 接管） ======================= */
  let world = createWorld();

  const PARAM_KEYS = ['walkRadius', 'maxPickupDistance', 'angleThreshold', 'nearDestRadius',
    'nearPickupDistance', 'maxDetour', 'pickUpWeight', 'detourWeight', 'walkWeight',
    'onRouteBonus', 'offRoutePenalty', 'loadPenalty', 'busSpeed', 'walkSpeed', 'offRouteExtra'];

  function numOf(q, k, def) {
    if (q[k] === undefined || q[k] === '') return def;
    const v = Number(q[k]);
    return Number.isFinite(v) ? v : def;
  }

  function paramsFromQuery(q) {
    const P = Object.assign({}, DEFAULT_PARAMS);
    PARAM_KEYS.forEach(k => {
      if (q[k] !== undefined) P[k] = numOf(q, k, P[k]);
    });
    if (q.distanceMode !== undefined) P.distanceMode = numOf(q, 'distanceMode', 1) > 0.5 ? 1 : 0;
    return P;
  }

  function parseApiUrl(url) {
    const rest = url.slice(4);   // 去掉 'api/'
    const qi = rest.indexOf('?');
    const path = qi < 0 ? rest : rest.slice(0, qi);
    const q = {};
    if (qi >= 0) new URLSearchParams(rest.slice(qi + 1)).forEach((v, k) => { q[k] = v; });
    return { path, q };
  }

  function handleApi(url) {
    const { path, q } = parseApiUrl(url);

    if (path === 'state') return worldJson(world);

    if (path === 'tick') {
      tick(world, numOf(q, 'dt', 2));
      return '{"buses":[' + world.buses.map(busJson).join(',') + ']}';
    }

    if (path === 'match') {
      const pickup = { lat: numOf(q, 'pickupLat', 0), lng: numOf(q, 'pickupLng', 0) };
      const dest = { lat: numOf(q, 'destLat', 0), lng: numOf(q, 'destLng', 0) };
      return matchJson(match(world, pickup, dest, paramsFromQuery(q)));
    }

    if (path === 'nearby') {
      const p = { lat: numOf(q, 'lat', 0), lng: numOf(q, 'lng', 0) };
      const radius = numOf(q, 'radius', DEFAULT_PARAMS.walkRadius);
      const road = paramsFromQuery(q).distanceMode === 1 && world.road && world.road.ok;
      const out = [];
      world.stations.forEach(st => {
        let d = haversine(p, st.latlng);
        if (road) {
          const rd = roadDistance(world.road, p, st.latlng);
          if (rd >= 0) d = rd;
        }
        if (d <= radius) out.push({ id: st.id, name: st.name, latlng: st.latlng, dist: d });
      });
      out.sort((a, b) => a.dist - b.dist);
      return '{"ok":true,"stations":[' + out.map(o => '{"id":' + JSON.stringify(o.id) +
        ',"name":' + JSON.stringify(o.name) + ',"latlng":' + llJson(o.latlng) + ',"dist":' + o.dist + '}').join(',') + ']}';
    }

    if (path === 'reset') {
      world = createWorld();
      return worldJson(world);
    }

    if (path === 'station/add') {
      addStation(world, q.name || '', { lat: numOf(q, 'lat', CENTER.lat), lng: numOf(q, 'lng', CENTER.lng) });
      return worldJson(world);
    }

    if (path === 'station/update') {
      const hasLat = q.lat !== undefined && q.lat !== '';
      const hasLng = q.lng !== undefined && q.lng !== '';
      updateStation(world, q.id || '', q.name || '', {
        lat: numOf(q, 'lat', CENTER.lat), lng: numOf(q, 'lng', CENTER.lng)
      }, q.name !== undefined && q.name !== '', hasLat && hasLng);
      return worldJson(world);
    }

    if (path === 'station/remove') {
      removeStation(world, q.id || '');
      return worldJson(world);
    }

    throw new Error('离线版未实现的接口：' + path);
  }

  // 接管 fetch：只拦截同页面内的 `api/...`，其余（瓦片等）交还原生 fetch / 浏览器
  const nativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  window.fetch = function (url, opts) {
    const u = String(url);
    if (u.indexOf('api/') === 0) {
      return Promise.resolve().then(() => {
        const text = handleApi(u);
        return {
          ok: true, status: 200, statusText: 'OK',
          json: () => Promise.resolve(JSON.parse(text)),
          text: () => Promise.resolve(text),
          headers: { get: () => 'application/json; charset=utf-8' }
        };
      });
    }
    if (nativeFetch) return nativeFetch(url, opts);
    return Promise.reject(new Error('原生 fetch 不可用'));
  };

  // 调试/自检入口 + 供自动化脚本核对
  window.__offlineEngine = {
    get world() { return world; },
    DEFAULT_PARAMS, paramsJson, worldJson, matchJson, match,
    roadDistance: (a, b) => roadDistance(world.road, a, b),
    locate: p => locateRoadPoint(world.road, p),
    rebuild: () => rebuildWorld(world),
    reset: () => { world = createWorld(); }
  };
})();
