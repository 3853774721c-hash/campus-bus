/* =====================================================================
 * 校园校车 Demo —— 界面与地图交互层（C++ 引擎版）
 * ---------------------------------------------------------------------
 * 与初版（纯前端 engine.js）的区别：
 *   - 调度计算（匹配/评分/路径）全部由本地 C++ 服务完成，本文件只负责 界面 + 地图 + 轮询；
 *   - 世界状态（站点/车辆/参数/路网）从 /api/state 同步，车辆推进走 /api/tick；
 *   - 地图上的灰色道路图层来自 /api/state 的 roads（三条环线并集），
 *     「距离口径」可在 路网 / 直线 间切换：路网口径下接驾/绕行/行程按
 *     C++ 引擎的沿路里程计算，步行段仍按直线（可跨草坪小路）；
 *   - 只保留坐标标签显示用的 haversine，不参与任何调度决策。
 * 依赖：Leaflet 1.9.x + 同源 C++ 服务（默认 http://127.0.0.1:8765）
 * ===================================================================== */
(function () {
  'use strict';

  /* ---------- 启动前自检：给出看得懂的错误，而不是白屏 ---------- */
  function fatal(detailHtml) {
    const box = document.getElementById('fatal');
    const det = document.getElementById('fatalDetail');
    if (!box || !det) {
      document.body.insertAdjacentHTML('afterbegin',
        '<pre style="padding:16px;background:#fef2f2;color:#b91c1c;font-size:13px">' + detailHtml + '</pre>');
      return;
    }
    det.innerHTML = detailHtml;
    box.classList.remove('hidden');
  }

  const COMMON_TIPS =
    '<ul>' +
    '<li>本页面由 <code>campus_bus.exe</code>（C++ 服务）托管，请先双击 <code>run.bat</code> 启动服务，再从 <code>http://127.0.0.1:8765</code> 打开页面；直接双击 <code>index.html</code> 会因浏览器跨域限制连不上服务。</li>' +
    '<li>确认 <code>campus_bus.exe</code> 与 <code>web/</code> 目录在同一层（或 web 在 exe 上一级）。</li>' +
    '<li>端口被占用时可用 <code>campus_bus.exe --port 8790</code> 换端口，然后打开对应地址。</li>' +
    '</ul>';

  if (!window.L) {
    fatal('<b>Leaflet（地图库）没有加载成功，地图无法初始化。</b><br/>页面自带的 <code>vendor/leaflet.js</code> 没找到，也不能从 CDN 下载。' + COMMON_TIPS);
    return;
  }

  /* ---------- 通用工具（纯显示用，不参与调度决策） ---------- */
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const m0 = v => Math.round(v) + ' 米';
  const min1 = s => (s / 60).toFixed(1) + ' 分';
  const toRad = d => d * Math.PI / 180;
  /** 仅用于界面上的「行程距离」标签，调度引擎里的同名公式在 C++ 侧 */
  function haversine(a, b) {
    const R = 6371000;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /* ==================== 与服务端通信 ==================== */
  let apiReady = false;

  function buildQuery(q) {
    if (!q) return '';
    const parts = [];
    Object.keys(q).forEach(k => {
      const v = q[k];
      if (v === undefined || v === null || v === '') return;
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  async function api(path, q) {
    let resp;
    try {
      resp = await fetch('api/' + path + buildQuery(q), { cache: 'no-store' });
    } catch (err) {
      throw new Error('无法连接 C++ 服务（' + (err.message || '网络错误') + '）');
    }
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error((data && data.error) || ('服务返回 HTTP ' + resp.status));
    }
    if (!data) throw new Error('服务返回的不是 JSON');
    return data;
  }

  /* ==================== 全局状态 ==================== */
  const state = {
    pickup: null,          // {lat, lng}
    dest: null,            // {lat, lng}
    destStationName: '',   // 若目的地来自站点列表
    mode: 'pickup',        // pickup | dest | addStation
    devMode: false,
    paused: false,
    result: null,
    selectedBusId: null
  };

  /** 世界状态镜像（由 /api/state / /api/tick 等接口同步） */
  const world = { stations: [], buses: [], stationMap: {}, customSeq: 1, roads: null };
  let campusName = '校园校区';
  let params = null;
  let center = { lat: 39.999, lng: 116.326 };   // 由 /api/state 的 center 同步
  let map = null;
  let layerRoads = null;
  let layerStations = null;
  let layerBuses = null;
  let layerOverlay = null;
  let layerMarkers = null;
  const busMarkers = new Map();
  let stationMarkers = [];

  const PARAM_INPUTS = {
    p_walkRadius: 'walkRadius',
    p_maxPickupDistance: 'maxPickupDistance',
    p_nearPickupDistance: 'nearPickupDistance',
    p_maxDetour: 'maxDetour',
    p_angleThreshold: 'angleThreshold',
    p_nearDestRadius: 'nearDestRadius',
    p_onRouteBonus: 'onRouteBonus',
    p_offRoutePenalty: 'offRoutePenalty'
  };

  function applyWorld(snap) {
    if (typeof snap.name === 'string' && snap.name) campusName = snap.name;
    if (Array.isArray(snap.stations)) world.stations = snap.stations;
    if (Array.isArray(snap.buses)) world.buses = snap.buses;
    if (snap.roads && Array.isArray(snap.roads.nodes)) world.roads = snap.roads;
    world.stationMap = {};
    world.stations.forEach(st => { world.stationMap[st.id] = st; });
    if (typeof snap.customSeq === 'number') world.customSeq = snap.customSeq;
    if (snap.center && typeof snap.center.lat === 'number') center = snap.center;
    if (snap.defaultParams && !params) applyParams(snap.defaultParams);
  }

  function applyParams(p) {
    params = Object.assign({}, p);
    if (typeof params.distanceMode !== 'number') params.distanceMode = 1;
    Object.keys(PARAM_INPUTS).forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = params[PARAM_INPUTS[id]];
    });
    syncDistModeUI();
  }

  /** 距离口径切换按钮的高亮与提示文字 */
  function syncDistModeUI() {
    const road = !params || params.distanceMode !== 0;
    document.querySelectorAll('#distModeSeg .seg-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-distmode') === (road ? '1' : '0'));
    });
    const hint = document.getElementById('distModeHint');
    if (hint) {
      hint.textContent = road
        ? '接驾 / 绕行 / 行程按模拟路网里程计算；步行段仍按直线距离'
        : '对照口径：接驾 / 绕行 / 行程按两点直线距离计算（旧版行为）';
    }
  }

  /* ==================== 地图与底图 ==================== */
  // 天地图（国家地理信息公共服务平台）浏览器端 tk。
  // 申请入口：https://cloudcenter.tianditu.gov.cn/  → 应用认证 → 创建应用（浏览器端）。
  // 说明①：白名单留空 = 无域名限制，本地服务页（127.0.0.1:8765）和双击打开的离线单文件页都能取瓦片；
  // 说明②：天地图坐标系为 CGCS2000，与 WGS84 是厘米级差异，本项目站点/引擎坐标无需任何转换；
  // 说明③：换 tk 只改这一行；若把白名单设成具体域名，离线页（file:// 无 Referer）会取不到图。
  const TIANDITU_TK = 'YOUR_TIANDITU_TK';

  // 服务器代理模式（可选）：页面由 deploy/tile-proxy 服务端提供时，服务端会在页面里注入
  // window.TDT_PROXY_BASE（空字符串 = 同源代理）。此时天地图瓦片改走
  // <base>/tiles/<layer>/<z>/<x>/<y>.png，浏览器完全拿不到 tk；
  // 直接双击 / 静态托管（页面里没有注入该变量）时，仍用上面的 tk 直连天地图。
  const TDT_PROXY_BASE = (typeof window !== 'undefined' &&
    Object.prototype.hasOwnProperty.call(window, 'TDT_PROXY_BASE'))
    ? String(window.TDT_PROXY_BASE || '') : null;
  const tdtUrl = (layer) => {
    if (TDT_PROXY_BASE !== null) {
      return TDT_PROXY_BASE.replace(/\/+$/, '') + '/tiles/' + layer + '/{z}/{x}/{y}.png';
    }
    return 'https://t{s}.tianditu.gov.cn/' + layer + '_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
      '&LAYER=' + layer + '&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles' +
      '&TILECOL={x}&TILEROW={y}&TILEMATRIX={z}&tk=' + TIANDITU_TK;
  };

  // 每个底图可由多层组成：天地图矢量 = 矢量底图 + 中文注记层；天地图影像 = 影像 + 影像注记。
  // maxNativeZoom：天地图瓦片原生到 18 级，19 级由 Leaflet 放大显示（不发 19 级请求）。
  const BASEMAPS = {
    tdt: {
      label: '天地图',
      maxNativeZoom: 18,
      layers: [
        { url: tdtUrl('vec'), subdomains: '01234567', attribution: '&copy; 天地图 ｜ 站点为真实校园地标，环线为示意' },
        { url: tdtUrl('cva'), subdomains: '01234567', attribution: '' }
      ]
    },
    tdtsat: {
      label: '天地图影像',
      maxNativeZoom: 18,
      layers: [
        { url: tdtUrl('img'), subdomains: '01234567', attribution: '&copy; 天地图影像 ｜ 站点坐标可在坐标采集页校准' },
        { url: tdtUrl('cia'), subdomains: '01234567', attribution: '' }
      ]
    },
    osm: {
      label: 'OSM',
      maxNativeZoom: 19,
      layers: [{ url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png', attribution: '&copy; OpenStreetMap contributors' }]
    },
    esri: {
      label: 'Esri影像',
      maxNativeZoom: 19,
      layers: [{ url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attribution: 'Tiles &copy; Esri World Imagery' }]
    }
  };
  const baseLayers = {};   // 底图 key -> [L.TileLayer, ...]（天地图为两层）
  let activeBase = 'tdt';

  function eachBase(key, fn) { (baseLayers[key] || []).forEach(fn); }

  function initMap(center) {
    map = L.map('map', { zoomControl: true, maxZoom: 19 }).setView([center.lat, center.lng], 16);
    Object.keys(BASEMAPS).forEach(key => {
      const def = BASEMAPS[key];
      baseLayers[key] = def.layers.map(ly => L.tileLayer(ly.url, {
        maxZoom: 19,
        maxNativeZoom: ly.maxNativeZoom || def.maxNativeZoom || 19,
        attribution: ly.attribution || '',
        subdomains: ly.subdomains || 'abc'
      }));
    });
    eachBase(activeBase, l => l.addTo(map));
    layerRoads = L.layerGroup().addTo(map);      // 校园道路（模拟路网）
    layerStations = L.layerGroup().addTo(map);
    layerBuses = L.layerGroup().addTo(map);
    layerOverlay = L.layerGroup().addTo(map);   // 推荐路线
    layerMarkers = L.layerGroup().addTo(map);   // 我的位置 / 目的地 / 步行圈
  }

  /** 切换底图（天地图 / 天地图影像 / OSM / Esri 影像），按钮高亮同步 */
  function switchBasemap(key) {
    if (!baseLayers[key] || key === activeBase) return;
    eachBase(activeBase, l => { if (map.hasLayer(l)) map.removeLayer(l); });
    activeBase = key;
    eachBase(key, l => l.addTo(map));
    document.querySelectorAll('#basemapSwitch .bm-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-base') === key);
    });
  }

  /** 画校园路网：节点坐标 + 无向边（三条环线并集，来自 /api/state） */
  function renderRoads() {
    if (!layerRoads) return;
    layerRoads.clearLayers();
    const roads = world.roads;
    if (!roads || !Array.isArray(roads.nodes) || !Array.isArray(roads.edges)) return;
    roads.edges.forEach(ed => {
      const a = roads.nodes[ed.a];
      const b = roads.nodes[ed.b];
      if (!a || !b) return;
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], {
        color: '#94a3b8', weight: 6, opacity: .45, interactive: false
      }).addTo(layerRoads);
      // 白色内芯，让道路在 OSM 底图/网格底图上都清晰可辨
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], {
        color: '#e2e8f0', weight: 2, opacity: .9, interactive: false
      }).addTo(layerRoads);
    });
  }

  /* ==================== 图标 ==================== */
  function busIcon(bus) {
    const num = (bus.name.match(/\d+/) || [''])[0];
    const full = bus.passengers >= bus.capacity;
    return L.divIcon({
      className: 'bus-div',
      iconSize: [36, 36],
      iconAnchor: [18, 18],
      html:
        '<div class="bus-ico' + (full ? ' full' : '') + '">' +
        '<div class="bus-dir"></div>' +
        '<div class="bus-core" style="background:' + bus.color + '">' + num + '</div>' +
        '<div class="bus-tag">' + esc(bus.name) + '</div>' +
        '</div>'
    });
  }

  function pinIcon(text, color) {
    return L.divIcon({
      className: 'pin-div',
      iconSize: [26, 26],
      iconAnchor: [13, 13],
      html: '<div class="pin" style="background:' + color + '"><span>' + text + '</span></div>'
    });
  }

  function busTooltip(bus) {
    const st = bus.passengers >= bus.capacity ? '满员' : (bus.passengers === 0 ? '空闲' : '载客');
    return '<b>' + esc(bus.name) + '</b><br/>状态：' + st + '（' + bus.passengers + '/' + bus.capacity + '）' +
      '<br/>行驶方向：' + Math.round(bus.heading) + '°';
  }

  /* ==================== 渲染：站点 / 车辆 / 标记 ==================== */
  function renderStations() {
    layerStations.clearLayers();
    stationMarkers = [];
    if (!world.stations.length) return;

    // 校园范围示意（虚线框）
    const lats = world.stations.map(s => s.latlng.lat);
    const lngs = world.stations.map(s => s.latlng.lng);
    const padLat = 0.0012, padLng = 0.0015;
    L.rectangle(
      [[Math.min.apply(null, lats) - padLat, Math.min.apply(null, lngs) - padLng],
       [Math.max.apply(null, lats) + padLat, Math.max.apply(null, lngs) + padLng]],
      { color: '#7f9dbd', weight: 1.5, dashArray: '10 8', fillColor: '#ffffff', fillOpacity: .35, interactive: false }
    ).addTo(layerStations).bindTooltip('模拟校园范围', { sticky: true });

    world.stations.forEach(st => {
      const marker = L.circleMarker([st.latlng.lat, st.latlng.lng], {
        radius: 6, color: '#fff', weight: 2,
        fillColor: st.custom ? '#a855f7' : '#0ea5e9', fillOpacity: 1
      }).addTo(layerStations);
      marker.bindTooltip(st.name, { permanent: true, direction: 'right', offset: [7, 0], className: 'st-tip' });
      stationMarkers.push(marker);
    });
    applyLabelDensity();
  }

  /** 缩放较小时只保留站点圆点，避免标签互相遮挡 */
  function applyLabelDensity() {
    if (!map) return;
    const dense = map.getZoom() >= 14;
    map.getContainer().classList.toggle('hide-labels', !dense);
    stationMarkers.forEach(mk => { if (dense) mk.openTooltip(); else mk.closeTooltip(); });
  }

  function renderBuses() {
    layerBuses.clearLayers();
    busMarkers.clear();
    world.buses.forEach(bus => {
      const marker = L.marker([bus.pos.lat, bus.pos.lng], {
        icon: busIcon(bus), zIndexOffset: 600
      }).addTo(layerBuses);
      marker.bindTooltip(busTooltip(bus), { direction: 'top', offset: [0, -16] });
      busMarkers.set(bus.id, marker);
      syncBusRotation(bus);
    });
  }

  function updateBuses() {
    world.buses.forEach(bus => {
      const marker = busMarkers.get(bus.id);
      if (!marker) return;
      marker.setLatLng([bus.pos.lat, bus.pos.lng]);
      marker.setTooltipContent(busTooltip(bus));
      syncBusRotation(bus);
      const el = marker.getElement();
      if (el) {
        const wrap = el.querySelector('.bus-ico');
        if (wrap) wrap.classList.toggle('full', bus.passengers >= bus.capacity);
      }
    });
  }

  function syncBusRotation(bus) {
    const marker = busMarkers.get(bus.id);
    if (!marker) return;
    const el = marker.getElement();
    if (!el) return;
    const dir = el.querySelector('.bus-dir');
    if (dir) dir.style.transform = 'rotate(' + Math.round(bus.heading) + 'deg)';
  }

  function renderMarkers() {
    if (!layerMarkers) return;
    layerMarkers.clearLayers();
    if (state.pickup) {
      L.circle([state.pickup.lat, state.pickup.lng], {
        radius: params ? params.walkRadius : 100, color: '#10b981', weight: 1.5, dashArray: '5 7',
        fillColor: '#10b981', fillOpacity: 0.07, interactive: false
      }).addTo(layerMarkers);
      L.marker([state.pickup.lat, state.pickup.lng], { icon: pinIcon('我', '#16a34a'), zIndexOffset: 800 })
        .addTo(layerMarkers).bindTooltip('我的位置', { direction: 'top', offset: [0, -14] });
    }
    if (state.dest) {
      L.marker([state.dest.lat, state.dest.lng], { icon: pinIcon('终', '#ef4444'), zIndexOffset: 800 })
        .addTo(layerMarkers).bindTooltip('目的地', { direction: 'top', offset: [0, -14] });
    }
  }

  /* ==================== 渲染：推荐路线 ==================== */
  function currentCandidate() {
    if (!state.result || !state.result.candidates.length) return null;
    return state.result.candidates.find(c => c.busId === state.selectedBusId) || state.result.candidates[0];
  }

  function drawSelection() {
    layerOverlay.clearLayers();
    const cand = currentCandidate();
    if (!cand || !state.pickup) return;

    const bus = world.buses.find(b => b.id === cand.busId);
    if (!bus) return;

    // 步行段（绿）
    L.polyline([[state.pickup.lat, state.pickup.lng], [cand.station.latlng.lat, cand.station.latlng.lng]], {
      color: '#16a34a', weight: 3, dashArray: '6 6', opacity: .95
    }).addTo(layerOverlay).bindTooltip('步行 ' + m0(cand.walkDistance));

    // 接驾段（蓝，沿车辆剩余线路）—— 路径点由 C++ 引擎算好随候选返回
    let path = cand.path;
    if (!path || path.length < 2) path = [bus.pos, cand.station.latlng];
    L.polyline(path.map(p => [p.lat, p.lng]), {
      color: '#2563eb', weight: 5, opacity: .85
    }).addTo(layerOverlay).bindTooltip('接驾 ' + m0(cand.pickUpDistance));

    // 行程段（橙）—— 路网口径下用 C++ 返回的沿路折线，直线口径退化到两点
    if (state.dest) {
      const ridePts = (Array.isArray(cand.ridePath) && cand.ridePath.length >= 2)
        ? cand.ridePath
        : [cand.station.latlng, state.dest];
      const rideDist = typeof cand.rideDistance === 'number' ? cand.rideDistance : haversine(cand.station.latlng, state.dest);
      L.polyline(ridePts.map(p => [p.lat, p.lng]), {
        color: '#f59e0b', weight: 4, dashArray: '9 7', opacity: .95
      }).addTo(layerOverlay).bindTooltip('行程 ' + m0(rideDist));
    }

    // 推荐上车点
    L.circleMarker([cand.station.latlng.lat, cand.station.latlng.lng], {
      radius: 10, color: '#2563eb', weight: 3, fillColor: '#fff', fillOpacity: 1, dashArray: '3 3'
    }).addTo(layerOverlay).bindTooltip('推荐上车点：' + esc(cand.stationName), { permanent: true, direction: 'left', className: 'pickup-tip' });

    // 高亮该车
    const marker = busMarkers.get(bus.id);
    if (marker && marker.getElement()) marker.getElement().style.zIndex = 900;
  }

  /* ==================== 渲染：结果列表 ==================== */
  function renderResult() {
    const box = $('#result');
    const res = state.result;
    if (!res) {
      box.innerHTML = '<div class="empty">设置起点与目的地后点击「呼叫校车」</div>';
      return;
    }
    if (!res.ok && !res.candidates.length) {
      box.innerHTML = '<div class="msg err">' + esc(res.message) + '</div>';
      return;
    }

    const allowed = res.candidates.filter(c => c.allowed);
    const rejected = res.candidates.filter(c => !c.allowed);
    const minPickup = Math.min.apply(null, res.candidates.map(c => c.pickUpDistance));

    let html = '';
    if (res.best) {
      html += '<div class="banner">🚌 推荐 <b>' + esc(res.best.busName) + '</b> · ' +
        esc(res.best.reasonShort) + '<br/>上车点：<b>' + esc(res.best.stationName) + '</b>（步行 ' +
        m0(res.best.walkDistance) + '），车辆约 ' + min1(res.best.etaToPickupSec) + '后到站</div>';
    } else {
      html += '<div class="msg err">' + esc(res.message) +
        '<br/>可尝试：调大「最大接驾距离」、放宽「顺路夹角阈值」，或换一个更靠近线路的起点。</div>';
    }

    // 只展示 Top 3 可接送车辆
    allowed.slice(0, 3).forEach((c, i) => { html += candCard(c, i + 1, minPickup, false); });
    if (allowed.length > 3) {
      html += '<div class="empty" style="padding:2px">另有 ' + (allowed.length - 3) + ' 辆车可接但评分更高，未展示</div>';
    }

    if (rejected.length) {
      html += '<div class="sub-h">其余车辆（不满足硬约束，不可接）</div>';
      rejected.slice(0, 3).forEach(c => { html += candCard(c, 0, minPickup, true); });
      if (rejected.length > 3) {
        html += '<div class="empty" style="padding:2px">还有 ' + (rejected.length - 3) + ' 辆车评分更低，已省略</div>';
      }
    }
    box.innerHTML = html;

    box.querySelectorAll('.cand').forEach(el => {
      el.addEventListener('click', () => {
        state.selectedBusId = el.getAttribute('data-bus');
        renderResult();
        drawSelection();
      });
    });
  }

  function candCard(c, rank, minPickup, rejected) {
    const active = c.busId === state.selectedBusId ? ' active' : '';
    const cls = 'cand' + active + (rejected ? ' dim' : '');
    let tag;
    if (rejected) {
      tag = '<span class="tag bad">不可接</span>';
    } else if (c.isOnRoute) {
      tag = '<span class="tag good">顺路推荐</span>';
    } else {
      tag = '<span class="tag warn">不顺路·近距可接</span>';
    }
    const rankBadge = rank ? '<span class="rank">' + rank + '</span>' : '';
    const nearestNote = (rejected && state.result && state.result.best && Math.abs(c.pickUpDistance - minPickup) < 1)
      ? '<span class="tag bad" style="background:#fff0f0">距离最近</span>' : '';

    const reasons = c.reasons.map(r => '<span class="li">· ' + esc(r) + '</span>').join('');
    const passed = c.passedStop ? '<span class="li" style="color:#b45309">· 车辆已驶过该站，需绕行整圈才能返回</span>' : '';

    return '<div class="' + cls + '" data-bus="' + c.busId + '">' +
      '<div class="cand-head">' + rankBadge +
      '<span class="dot" style="background:' + c.color + '"></span>' +
      '<span class="cand-name">' + esc(c.busName) + '</span>' +
      tag + nearestNote +
      '<span class="score">评分 ' + Math.round(c.score) + '</span></div>' +
      '<div class="metrics">' +
      '<span>接驾 <b>' + m0(c.pickUpDistance) + '</b></span>' +
      '<span>绕行 <b>' + m0(c.detour) + '</b></span>' +
      '<span>步行 <b>' + m0(c.walkDistance) + '</b></span>' +
      '<span>到站 <b>' + min1(c.etaToPickupSec) + '</b></span>' +
      '<span>全程 <b>' + min1(c.totalSec) + '</b></span>' +
      '<span>方向夹角 <b>' + Math.round(c.dirAngle) + '°</b></span>' +
      '<span>' + esc(c.stationName) + ' · ' + c.status + ' ' + c.passengers + '/' + c.capacity + '</span>' +
      '</div>' +
      '<div class="reason">' + reasons + passed + '</div>' +
      '</div>';
  }

  /* ==================== 信息栏 ==================== */
  function updateInfo() {
    $('#infoPickup').textContent = state.pickup
      ? state.pickup.lat.toFixed(5) + ', ' + state.pickup.lng.toFixed(5)
      : '未设置';

    $('#infoDest').textContent = state.dest
      ? (state.destStationName
        ? state.destStationName + '（站点）'
        : state.dest.lat.toFixed(5) + ', ' + state.dest.lng.toFixed(5))
      : '未设置';

    const el = $('#infoStations');
    if (!state.pickup || !params) { el.textContent = '—'; return; }
    const near = world.stations
      .map(st => ({ st: st, d: haversine(state.pickup, st.latlng) }))
      .filter(x => x.d <= params.walkRadius)
      .sort((a, b) => a.d - b.d);
    el.innerHTML = near.length
      ? near.length + ' 个：' + near.map(x => esc(x.st.name) + '(' + Math.round(x.d) + 'm)').join('、')
      : '<span class="warn">' + params.walkRadius + ' 米内无可用站点</span>';
  }

  function setHint() {
    const hint = $('#mapHint');
    if (state.mode === 'addStation') hint.textContent = '开发者模式：点击地图添加站点';
    else if (state.mode === 'dest') hint.textContent = '点击地图设置「目的地」';
    else hint.textContent = '点击地图设置「我的位置」';
    document.querySelectorAll('.seg-btn[data-mode]').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-mode') === state.mode);
    });
  }

  function setMsg(text, type) {
    const el = $('#callMsg');
    el.className = 'msg' + (type ? ' ' + type : '');
    el.textContent = text || '';
  }

  /* ==================== 站点下拉与开发者列表 ==================== */
  function refreshStationUI() {
    const sel = $('#destSelect');
    const keep = sel.value;
    sel.innerHTML = '<option value="">从站点列表选择目的地…</option>' +
      world.stations.map(st => '<option value="' + st.id + '">' + esc(st.name) + '</option>').join('');
    if (keep && world.stationMap[keep]) sel.value = keep;

    const list = $('#stationList');
    list.innerHTML = world.stations.map(st =>
      '<div class="st-row" data-st="' + st.id + '">' +
      '<span class="nm">' + esc(st.name) + '</span>' +
      (st.custom ? '<span class="badge">新增</span>' : '') +
      '<button class="mini" data-act="edit">改名</button>' +
      '<button class="mini" data-act="move">移此</button>' +
      '<button class="mini del" data-act="del">删除</button>' +
      '</div>'
    ).join('');

    list.querySelectorAll('.mini').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.stopPropagation();
        const id = btn.closest('.st-row').getAttribute('data-st');
        const st = world.stationMap[id];
        if (!st) return;
        const act = btn.getAttribute('data-act');
        try {
          if (act === 'edit') {
            const name = window.prompt('修改站点名称', st.name);
            if (name && name.trim()) {
              applyWorld(await api('station/update', { id: id, name: name.trim() }));
              afterStationChange();
            }
          } else if (act === 'del') {
            if (window.confirm('删除站点「' + st.name + '」？该站点会同时从所有校车线路中移除。')) {
              applyWorld(await api('station/remove', { id: id }));
              afterStationChange();
            }
          } else if (act === 'move') {
            if (!state.pickup) { alert('请先在非开发者模式下点选「我的位置」，再使用此功能'); return; }
            const name = window.prompt('把站点「' + st.name + '」移动到当前「我的位置」？可顺便改名：', st.name);
            if (name === null) return;
            applyWorld(await api('station/update', {
              id: id,
              name: name.trim() || st.name,
              lat: state.pickup.lat,
              lng: state.pickup.lng
            }));
            afterStationChange();
          }
        } catch (err) {
          setMsg('站点操作失败：' + err.message, 'err');
        }
      });
    });
  }

  function afterStationChange() {
    renderStations();
    renderBuses();
    refreshStationUI();
    updateInfo();
    if (state.result) refreshResult();
  }

  /* ==================== 匹配流程（服务端计算） ==================== */
  function matchQuery() {
    const q = {
      pickupLat: state.pickup.lat,
      pickupLng: state.pickup.lng,
      destLat: state.dest.lat,
      destLng: state.dest.lng
    };
    Object.keys(params).forEach(k => { q[k] = params[k]; });
    return q;
  }

  let matchSeq = 0;

  /**
   * 重算匹配结果（调用 C++ /api/match）。
   * preserveSelection=true 时保留用户当前选中的车辆（车辆每 2 秒移动导致的自动重算走这个分支，
   * 避免高亮在用户查看某辆车时被自动抢走）；其余情况（改参数、改起点/目的地、增删站点）
   * 让高亮跟随新的最优推荐，保证「横幅推荐」和「地图高亮」始终一致。
   */
  async function refreshResult(preserveSelection) {
    if (!state.pickup || !state.dest || !params) return;
    const seq = ++matchSeq;
    let res;
    try {
      res = await api('match', matchQuery());
    } catch (err) {
      setMsg('调用 C++ 匹配接口失败：' + err.message, 'err');
      return;
    }
    if (seq !== matchSeq) return;   // 已有更新的请求，丢弃过期结果
    state.result = res;
    if (res.candidates.length) {
      const still = res.candidates.find(c => c.busId === state.selectedBusId);
      state.selectedBusId = (preserveSelection && still)
        ? still.busId
        : (res.best ? res.best.busId : res.candidates[0].busId);
    } else {
      state.selectedBusId = null;
    }
    renderResult();
    drawSelection();
    if (window.__campusDemo) window.__campusDemo.onResult && window.__campusDemo.onResult(res);
  }

  async function callBus() {
    if (!state.pickup) { setMsg('请先在地图上点击「我的位置」', 'err'); return; }
    if (!state.dest) { setMsg('请先设置目的地（地图选点或从站点列表选择）', 'err'); return; }

    let res;
    try {
      res = await api('match', matchQuery());
    } catch (err) {
      setMsg('调用 C++ 匹配接口失败：' + err.message, 'err');
      return;
    }
    state.result = res;
    state.selectedBusId = res.best ? res.best.busId : (res.candidates[0] ? res.candidates[0].busId : null);

    if (!res.ok) {
      setMsg(res.message, 'err');
    } else {
      setMsg('已为你在步行范围内的站点匹配到 ' + res.candidates.filter(c => c.allowed).length +
        ' 辆可接送的校车，最佳为 ' + res.best.busName, 'ok');
    }
    renderResult();
    drawSelection();
    if (window.__campusDemo) window.__campusDemo.onResult && window.__campusDemo.onResult(res);
  }

  /* ==================== 交互绑定 ==================== */
  function bindEvents() {
    // 地图点击
    map.on('click', async e => {
      const ll = { lat: e.latlng.lat, lng: e.latlng.lng };
      if (state.mode === 'addStation') {
        if (!state.devMode) return;
        const name = window.prompt('新站点名称', '新站点' + world.customSeq);
        if (name === null) return;
        try {
          applyWorld(await api('station/add', {
            name: name.trim() || ('新站点' + world.customSeq),
            lat: ll.lat,
            lng: ll.lng
          }));
          afterStationChange();
          setMsg('已添加站点，可立即用于上车点搜索与目的地选择', 'ok');
        } catch (err) {
          setMsg('新增站点失败：' + err.message, 'err');
        }
        return;
      }
      if (state.mode === 'dest') {
        state.dest = ll;
        state.destStationName = '';
        $('#destSelect').value = '';
      } else {
        state.pickup = ll;
        // 若目的地没设，默认不动，由用户自行选择
      }
      renderMarkers();
      updateInfo();
      if (state.result) refreshResult();
    });

    document.querySelectorAll('.seg-btn[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.mode = btn.getAttribute('data-mode');
        setHint();
      });
    });

    // 距离口径切换：路网（1，默认）/ 直线（0，旧版对照）
    document.querySelectorAll('#distModeSeg .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = Number(btn.getAttribute('data-distmode'));
        if (!params || params.distanceMode === mode) return;
        params.distanceMode = mode;
        syncDistModeUI();
        if (state.result) refreshResult();
      });
    });

    $('#destSelect').addEventListener('change', e => {
      const id = e.target.value;
      if (!id || !world.stationMap[id]) return;
      const st = world.stationMap[id];
      state.dest = { lat: st.latlng.lat, lng: st.latlng.lng };
      state.destStationName = st.name;
      renderMarkers();
      updateInfo();
      if (state.result) refreshResult();
    });

    $('#callBtn').addEventListener('click', callBus);

    $('#resetBtn').addEventListener('click', async () => {
      try {
        applyWorld(await api('reset'));
      } catch (err) {
        setMsg('重置失败：' + err.message, 'err');
        return;
      }
      state.result = null;
      state.selectedBusId = null;
      layerOverlay.clearLayers();
      renderStations();
      renderBuses();
      refreshStationUI();
      renderMarkers();
      updateInfo();
      renderResult();
      setMsg('已重置车辆位置与站点数据', '');
    });

    $('#pauseBtn').addEventListener('click', () => {
      state.paused = !state.paused;
      $('#pauseBtn').textContent = state.paused ? '继续车辆' : '暂停车辆';
    });

    $('#devToggle').addEventListener('change', e => {
      state.devMode = e.target.checked;
      state.mode = state.devMode ? 'addStation' : 'pickup';
      setHint();
      setMsg(state.devMode ? '开发者模式已开启：点击地图添加站点' : '开发者模式已关闭', '');
    });

    document.querySelectorAll('#basemapSwitch .bm-btn').forEach(btn => {
      btn.addEventListener('click', () => switchBasemap(btn.getAttribute('data-base')));
    });

    const pickerBtn = document.getElementById('pickerBtn');
    if (pickerBtn) pickerBtn.addEventListener('click', () => window.open('coord-picker.html', '_blank'));

    // 参数输入：本地只保存数值，换参数后让 C++ 重新匹配
    Object.keys(PARAM_INPUTS).forEach(id => {
      const el = document.getElementById(id);
      el.value = params[PARAM_INPUTS[id]];
      el.addEventListener('input', () => {
        const v = Number(el.value);
        params[PARAM_INPUTS[id]] = Number.isFinite(v) && v > 0 ? v : params[PARAM_INPUTS[id]];
        renderMarkers();     // 步行半径圈随参数变化
        updateInfo();
        if (state.result) refreshResult();
      });
    });

    window.addEventListener('resize', () => map.invalidateSize());
    map.on('zoomend', applyLabelDensity);
  }

  /* ==================== 车辆模拟（每 2 秒让 C++ 推进一次） ==================== */
  let ticking = false;
  setInterval(async () => {
    if (state.paused || ticking || !apiReady) return;
    ticking = true;
    try {
      const snap = await api('tick', { dt: 2 });
      if (snap && Array.isArray(snap.buses)) {
        world.buses = snap.buses;
        updateBuses();
        if (state.result) refreshResult(true);   // 车辆移动只刷新数值，不抢用户选中的高亮
      }
    } catch (err) {
      setMsg('与服务端连接中断：' + err.message, 'err');
      apiReady = false;
    }
    ticking = false;
  }, 2000);

  /* ==================== 启动 ==================== */
  const FALLBACK_CENTER = { lat: 39.999, lng: 116.326 };

  async function boot() {
    initMap(FALLBACK_CENTER);
    setMsg('正在连接 C++ 引擎服务…', '');

    let snap;
    try {
      snap = await api('state');
    } catch (err) {
      fatal('<b>没有连上 C++ 引擎服务，页面无法工作。</b><br/>错误：<code>' + esc(err.message) + '</code>' + COMMON_TIPS);
      return;
    }
    apiReady = true;
    applyWorld(snap);

    // 校名 / 网页标题 / 视野中心来自服务端数据（演示数据或 --data 指定的真实校区）
    document.title = campusName + ' · 校园校车呼叫';
    const ct = document.getElementById('campusTitle');
    if (ct) ct.textContent = campusName;

    map.setView([snap.center.lat, snap.center.lng], 16);
    const bounds = L.latLngBounds(world.stations.map(st => [st.latlng.lat, st.latlng.lng]));
    map.fitBounds(bounds.pad(0.12));
    setTimeout(() => {
      map.invalidateSize();
      map.fitBounds(bounds.pad(0.12));
      applyLabelDensity();
    }, 200);

    renderRoads();

    // 支持 ?basemap=sat / ?basemap=osm 直接以指定底图打开（截图/演示用）
    const urlBase = new URLSearchParams(location.search).get('basemap');
    if (urlBase && BASEMAPS[urlBase]) switchBasemap(urlBase);

    renderStations();
    renderBuses();
    refreshStationUI();
    bindEvents();
    setHint();
    updateInfo();
    renderResult();
    setMsg('提示：先点地图设「我的位置」，再设「目的地」，然后呼叫校车', '');
  }

  /* 调试接口（浏览器控制台 / 自动化验收脚本使用） */
  window.__campusDemo = {
    get ready() { return apiReady; },
    get map() { return map; },
    get center() { return center; },
    /** 与引擎一致的「米制偏移 → 经纬度」换算（自动化验收脚本用） */
    ll(east, north) {
      const mLat = 111320;
      const mLng = mLat * Math.cos(center.lat * Math.PI / 180);
      return { lat: center.lat + north / mLat, lng: center.lng + east / mLng };
    },
    haversine,
    world,
    state,
    get roads() { return world.roads; },
    get roadLines() { return layerRoads ? layerRoads.getLayers().length : 0; },
    get distanceMode() { return params ? params.distanceMode : 1; },
    get campusName() { return campusName; },
    get basemap() { return activeBase; },
    get params() { return params; },
    callBus,
    refreshResult,
    renderRoads,
    renderMarkers,
    drawSelection,
    updateInfo,
    onResult: null
  };

  boot();
})();
