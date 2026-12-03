/* =====================================================================
 * 校园校车「就近 + 顺路」调度引擎 —— C++ 移植实现
 * 与 campus-bus-demo/engine.js 逐函数对齐。
 * ===================================================================== */
#include "engine.h"
#include "json.h"
#include "jsonparse.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <string>
#include <utility>
#include <vector>

namespace cbus {

/* ======================= 1. 地理工具 ======================= */

LL CENTER = {39.999, 116.326};
const double M_LAT = 111320.0;                                            // 1 纬度 ≈ 111320 米
double M_LNG = M_LAT * std::cos(39.999 * M_PI / 180.0);                   // 该纬度下 1 经度对应米数

double toRad(double d) { return d * M_PI / 180.0; }
double toDeg(double r) { return r * 180.0 / M_PI; }

double haversine(LL a, LL b) {
  const double f1 = toRad(a.lat);
  const double f2 = toRad(b.lat);
  const double df = toRad(b.lat - a.lat);
  const double dl = toRad(b.lng - a.lng);
  const double sd = std::sin(df / 2);
  const double sl = std::sin(dl / 2);
  const double h = sd * sd + std::cos(f1) * std::cos(f2) * sl * sl;
  return 2 * 6371000.0 * std::asin(std::min(1.0, std::sqrt(h)));
}

double bearing(LL a, LL b) {
  const double f1 = toRad(a.lat);
  const double f2 = toRad(b.lat);
  const double dl = toRad(b.lng - a.lng);
  const double y = std::sin(dl) * std::cos(f2);
  const double x = std::cos(f1) * std::sin(f2) - std::sin(f1) * std::cos(f2) * std::cos(dl);
  return std::fmod(toDeg(std::atan2(y, x)) + 360.0, 360.0);
}

double angleDiff(double a, double b) {
  double d = std::fmod(a - b, 360.0);
  if (d < 0) d += 360.0;
  return d > 180.0 ? 360.0 - d : d;
}

LL lerpLL(LL a, LL b, double t) {
  LL r;
  r.lat = a.lat + (b.lat - a.lat) * t;
  r.lng = a.lng + (b.lng - a.lng) * t;
  return r;
}

LL ll(double east, double north) {
  LL r;
  r.lat = CENTER.lat + north / M_LAT;
  r.lng = CENTER.lng + east / M_LNG;
  return r;
}

long jsRound(double v) { return static_cast<long>(std::floor(v + 0.5)); }

double posMod(double x, double m) {
  if (m == 0) return 0;
  double r = std::fmod(x, m);
  if (r < 0) r += m;
  return r;
}

namespace {

/** 参数文案：整数值按整数输出（与 JS 模板字符串一致），否则用紧凑小数 */
std::string jsNum(double v) {
  if (!std::isfinite(v)) return "null";
  if (std::fabs(v - std::round(v)) < 1e-9 && std::fabs(v) < 1e15) {
    char b[32];
    std::snprintf(b, sizeof(b), "%.0f", v);
    return b;
  }
  char b[64];
  std::snprintf(b, sizeof(b), "%.10g", v);
  return b;
}

std::string numStr(long v) {
  char b[32];
  std::snprintf(b, sizeof(b), "%ld", v);
  return b;
}

std::string numStr(int v) {
  char b[32];
  std::snprintf(b, sizeof(b), "%d", v);
  return b;
}

}  // namespace

/* ======================= 2. 种子数据 ======================= */

const std::vector<StationSeed>& stationSeed() {
  static const std::vector<StationSeed> seed = {
      {"s1",  "东门",        520,   0},
      {"s2",  "主楼广场",    300,   140},
      {"s3",  "图书馆",      120,   240},
      {"s4",  "第一教学楼", -110,   300},
      {"s5",  "第二教学楼", -300,   80},
      {"s6",  "学生公寓A区", -520, -180},
      {"s7",  "学生公寓B区", -260, -400},
      {"s8",  "食堂广场",      60,  -280},
      {"s9",  "体育馆",        360, -240},
      {"s10", "实验楼",        260,  440},
      {"s11", "西校门",       -580,  280},
      {"s12", "南门",           10, -560},
      {"s13", "校医院",       -400,  420},
      {"s14", "北门",          -20,  560},
  };
  return seed;
}

const std::vector<BusSeed>& busSeed() {
  static const std::vector<BusSeed> seed = {
      {"A-01", "loopA", "#2563eb", 10, 3,  0.0,    4.0},
      {"A-02", "loopA", "#2563eb", 8,  2,  700.0,  4.6},
      {"A-03", "loopA", "#2563eb", 12, 5,  1500.0, 3.8},
      {"A-04", "loopA", "#2563eb", 10, 10, 2400.0, 4.2},
      {"B-01", "loopB", "#7c3aed", 14, 4,  150.0,  5.0},
      {"B-02", "loopB", "#7c3aed", 10, 1,  900.0,  4.4},
      {"B-03", "loopB", "#7c3aed", 14, 14, 1600.0, 4.8},
      {"C-01", "loopC", "#0d9488", 8,  2,  250.0,  4.1},
      {"C-02", "loopC", "#0d9488", 12, 6,  1000.0, 4.5},
      {"C-03", "loopC", "#0d9488", 10, 0,  1750.0, 3.9},
  };
  return seed;
}

const std::vector<std::pair<std::string, std::vector<std::string>>>& routes() {
  static const std::vector<std::pair<std::string, std::vector<std::string>>> r = {
      {"loopA", {"s14", "s10", "s3", "s4", "s11", "s13", "s5", "s6", "s7", "s12", "s8", "s9", "s1", "s2"}},
      {"loopB", {"s2", "s3", "s10", "s4", "s5", "s8", "s12", "s9", "s1"}},
      {"loopC", {"s6", "s7", "s12", "s8", "s2", "s3", "s4", "s5"}},
  };
  return r;
}

namespace {

const std::vector<std::string>& routeIdsOf(const std::string& key) {
  for (const auto& kv : routes()) {
    if (kv.first == key) return kv.second;
  }
  static const std::vector<std::string> empty;
  return empty;
}

/* ------------------- 真实校区数据（默认未加载） ------------------- */

CampusDef g_campus;
bool g_hasCampus = false;

/** 切换坐标系原点：东/北米与经纬度换算随中心纬度变化（演示中心 39.999，南昌约 28.657） */
void applyCenter(LL c) {
  CENTER = c;
  M_LNG = M_LAT * std::cos(c.lat * M_PI / 180.0);
}

const std::vector<std::string>& campusStops(const std::string& key) {
  for (const auto& r : g_campus.routes) {
    if (r.key == key) return r.stops;
  }
  static const std::vector<std::string> empty;
  return empty;
}

/** 数据文件未给 buses 时，按线路自动生成演示车辆（第一条线 4 辆，其余各 3 辆） */
void autoGenCampusBuses() {
  static const char* kColors[] = {"#2563eb", "#7c3aed", "#0d9488", "#ea580c", "#0891b2", "#db2777"};
  static const int kCaps[] = {10, 8, 12, 10};
  static const int kPass[] = {3, 2, 5, 10};
  static const double kSpeeds[] = {4.0, 4.6, 3.8, 4.2};
  for (std::size_t ri = 0; ri < g_campus.routes.size(); ++ri) {
    const std::string& key = g_campus.routes[ri].key;
    std::string letter(1, static_cast<char>('A' + static_cast<int>(ri % 26)));
    if (!key.empty() && std::isalpha(static_cast<unsigned char>(key.back())) != 0) {
      letter = std::string(1, static_cast<char>(std::toupper(static_cast<unsigned char>(key.back()))));
    }
    const int count = (ri == 0) ? 4 : 3;
    for (int k = 0; k < count; ++k) {
      BusDef b;
      char id[24];
      std::snprintf(id, sizeof(id), "%s-%02d", letter.c_str(), k + 1);
      b.id = id;
      b.routeKey = key;
      b.color = kColors[ri % 6];
      b.capacity = kCaps[k % 4];
      b.passengers = kPass[k % 4];
      b.speed = kSpeeds[k % 4];
      b.start = 150.0 + k * 700.0;
      g_campus.buses.push_back(std::move(b));
    }
  }
}

}  // namespace

/* ======================= 2.5 校区数据加载 ======================= */

bool hasCampusDef() { return g_hasCampus; }

const std::string& campusName() {
  static const std::string demo = "演示校区";
  return g_hasCampus ? g_campus.name : demo;
}

void clearCampusDef() {
  g_campus = CampusDef{};
  g_hasCampus = false;
  applyCenter(LL{39.999, 116.326});
}

bool loadCampusDef(const std::string& path, std::string& err) {
  std::ifstream in(path, std::ios::binary);
  if (!in) {
    err = "无法打开数据文件: " + path;
    return false;
  }
  const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  in.close();

  JsonValue root;
  JsonParser parser(text);
  if (!parser.parse(root, err)) {
    err = "JSON 解析失败: " + err;
    return false;
  }
  if (!root.isObj()) {
    err = "数据文件顶层必须是 JSON 对象";
    return false;
  }

  CampusDef def;
  const JsonValue* name = root.find("name");
  def.name = name ? name->strOr("未命名校区") : "未命名校区";

  const JsonValue* center = root.find("center");
  if (!center || !center->isObj()) {
    err = "缺少 center {lat,lng}";
    return false;
  }
  const JsonValue* clat = center->find("lat");
  const JsonValue* clng = center->find("lng");
  if (!clat || !clng || !clat->isNum() || !clng->isNum()) {
    err = "center.lat / center.lng 必须是数字";
    return false;
  }
  def.center.lat = clat->num;
  def.center.lng = clng->num;

  const JsonValue* stations = root.find("stations");
  if (!stations || !stations->isArr() || stations->arr.size() < 2) {
    err = "stations 必须是数组且至少包含 2 个站点";
    return false;
  }
  std::unordered_map<std::string, bool> seen;
  for (const auto& sv : stations->arr) {
    if (!sv.isObj()) {
      err = "stations 的每个元素必须是对象";
      return false;
    }
    const JsonValue* id = sv.find("id");
    const JsonValue* stName = sv.find("name");
    const JsonValue* stLat = sv.find("lat");
    const JsonValue* stLng = sv.find("lng");
    if (!id || !stName || !stLat || !stLng || !id->isStr() || !stName->isStr() || !stLat->isNum() ||
        !stLng->isNum()) {
      err = "站点需要 id / name / lat / lng 四个字段";
      return false;
    }
    if (seen[id->str]) {
      err = "站点 id 重复: " + id->str;
      return false;
    }
    seen[id->str] = true;
    Station st;
    st.id = id->str;
    st.name = stName->str;
    st.latlng.lat = stLat->num;
    st.latlng.lng = stLng->num;
    st.custom = false;
    def.stations.push_back(std::move(st));
  }

  const JsonValue* routes = root.find("routes");
  if (!routes || !routes->isArr() || routes->arr.empty()) {
    err = "缺少 routes 数组（至少一条环线）";
    return false;
  }
  std::unordered_map<std::string, bool> routeKeys;
  for (const auto& rv : routes->arr) {
    if (!rv.isObj()) {
      err = "routes 的每个元素必须是对象";
      return false;
    }
    RouteDef r;
    const JsonValue* key = rv.find("key");
    const JsonValue* stops = rv.find("stops");
    r.key = key ? key->strOr("") : "";
    if (r.key.empty()) {
      err = "routes.key 缺失";
      return false;
    }
    if (routeKeys[r.key]) {
      err = "线路 key 重复: " + r.key;
      return false;
    }
    routeKeys[r.key] = true;
    if (!stops || !stops->isArr() || stops->arr.size() < 3) {
      err = "线路 " + r.key + " 的 stops 至少需要 3 个站点";
      return false;
    }
    for (const auto& idv : stops->arr) {
      if (!idv.isStr()) {
        err = "线路 " + r.key + " 的 stops 必须是站点 id 字符串数组";
        return false;
      }
      if (!seen[idv.str]) {
        err = "线路 " + r.key + " 引用了不存在的站点: " + idv.str;
        return false;
      }
      r.stops.push_back(idv.str);
    }
    def.routes.push_back(std::move(r));
  }

  const JsonValue* buses = root.find("buses");
  if (buses && buses->isArr() && !buses->arr.empty()) {
    for (const auto& bv : buses->arr) {
      if (!bv.isObj()) {
        err = "buses 的每个元素必须是对象";
        return false;
      }
      BusDef b;
      const JsonValue* id = bv.find("id");
      const JsonValue* route = bv.find("route");
      const JsonValue* color = bv.find("color");
      const JsonValue* cap = bv.find("capacity");
      const JsonValue* pas = bv.find("passengers");
      const JsonValue* start = bv.find("start");
      const JsonValue* speed = bv.find("speed");
      b.id = id ? id->strOr("") : "";
      b.routeKey = route ? route->strOr("") : "";
      if (b.id.empty() || b.routeKey.empty()) {
        err = "buses 元素需要 id / route";
        return false;
      }
      if (!routeKeys[b.routeKey]) {
        err = "车辆 " + b.id + " 引用了不存在的线路: " + b.routeKey;
        return false;
      }
      b.color = color ? color->strOr("#2563eb") : "#2563eb";
      b.capacity = cap ? static_cast<int>(cap->numOr(10)) : 10;
      b.passengers = pas ? static_cast<int>(pas->numOr(0)) : 0;
      if (b.passengers < 0) b.passengers = 0;
      if (b.passengers > b.capacity) b.passengers = b.capacity;
      b.start = start ? start->numOr(0) : 0;
      b.speed = speed ? speed->numOr(4.5) : 4.5;
      if (!(b.speed > 0)) b.speed = 4.5;
      def.buses.push_back(std::move(b));
    }
  }

  applyCenter(def.center);
  g_campus = std::move(def);
  if (g_campus.buses.empty()) autoGenCampusBuses();
  g_hasCampus = true;
  return true;
}

Params defaultParams() { return Params{}; }

/* ======================= 3. 世界与模拟 ======================= */

Geom buildGeom(const std::vector<std::string>& routeIds, const World& world) {
  Geom g;
  g.pts.reserve(routeIds.size() + 1);
  for (const auto& id : routeIds) {
    auto it = world.stationIndex.find(id);
    if (it == world.stationIndex.end()) return g;  // 站点被删除后线路失效
    g.pts.push_back(world.stations[it->second].latlng);
  }
  if (g.pts.size() < 2) return g;
  g.pts.push_back(g.pts[0]);  // 闭环
  g.cum.reserve(g.pts.size());
  g.cum.push_back(0.0);
  for (std::size_t i = 1; i < g.pts.size(); ++i) {
    g.cum.push_back(g.cum[i - 1] + haversine(g.pts[i - 1], g.pts[i]));
  }
  g.total = g.cum.back();
  g.ok = true;
  return g;
}

void posAt(const Geom& g, double s, LL& outPos, double& outBearing) {
  const std::size_t n = g.pts.size();
  const double x = posMod(s, g.total);
  std::size_t i = 0;
  while (i < n - 2 && g.cum[i + 1] <= x) ++i;
  double segLen = g.cum[i + 1] - g.cum[i];
  if (segLen == 0) segLen = 1;
  double t = (x - g.cum[i]) / segLen;
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  outPos = lerpLL(g.pts[i], g.pts[i + 1], t);
  outBearing = bearing(g.pts[i], g.pts[i + 1]);
}

void rebuildWorld(World& world) {
  world.stationIndex.clear();
  for (std::size_t i = 0; i < world.stations.size(); ++i) {
    world.stationIndex[world.stations[i].id] = i;
  }
  for (auto& bus : world.buses) {
    bus.geom = buildGeom(bus.routeIds, world);
    if (bus.geom.ok) {
      bus.s = posMod(bus.s, bus.geom.total);
      posAt(bus.geom, bus.s, bus.pos, bus.heading);
    }
  }
  buildRoadNet(world.road, world);  // 站点增删改 / 重置后自动重建路网
}

namespace {

std::vector<Station> makeSeedStations() {
  std::vector<Station> out;
  out.reserve(stationSeed().size());
  for (const auto& s : stationSeed()) {
    Station st;
    st.id = s.id;
    st.name = s.name;
    st.latlng = ll(s.east, s.north);
    st.custom = false;
    out.push_back(std::move(st));
  }
  return out;
}

}  // namespace

World createWorld() {
  World world;
  world.customSeq = 1;

  if (g_hasCampus) {
    /* ---- 真实校区模式：站点/环线/车辆全部来自数据文件 ---- */
    world.stations = g_campus.stations;
    for (const auto& def : g_campus.buses) {
      Bus bus;
      bus.id = def.id;
      bus.name = def.id;
      bus.color = def.color;
      bus.routeKey = def.routeKey;
      bus.routeIds = campusStops(def.routeKey);
      bus.capacity = def.capacity;
      bus.passengers = def.passengers;
      bus.speed = def.speed;
      bus.startS = def.start;
      bus.s = def.start;
      bus.pos = CENTER;
      bus.heading = 0;
      world.buses.push_back(std::move(bus));
    }
  } else {
    /* ---- 默认演示种子（回归测试与旧文档数值以这套数据为准） ---- */
    world.stations = makeSeedStations();
    for (const auto& seed : busSeed()) {
      Bus bus;
      bus.id = seed.id;
      bus.name = seed.id;
      bus.color = seed.color;
      bus.routeKey = seed.route;
      bus.routeIds = routeIdsOf(seed.route);
      bus.capacity = seed.capacity;
      bus.passengers = seed.passengers;
      bus.speed = seed.speed;
      bus.startS = seed.start;
      bus.s = seed.start;
      bus.pos = CENTER;
      bus.heading = 0;
      world.buses.push_back(std::move(bus));
    }
  }

  rebuildWorld(world);
  return world;
}

void tick(World& world, double dt) {
  for (auto& bus : world.buses) {
    if (!bus.geom.ok) continue;
    bus.s = std::fmod(bus.s + bus.speed * dt, bus.geom.total);
    if (bus.s < 0) bus.s += bus.geom.total;
    posAt(bus.geom, bus.s, bus.pos, bus.heading);
  }
}

void resetWorld(World& world) {
  if (g_hasCampus) {
    /* 真实校区模式：直接从数据文件重建（开发者临时加的站点也一并复位） */
    world = createWorld();
    return;
  }
  world.stations = makeSeedStations();
  world.customSeq = 1;
  for (auto& bus : world.buses) {
    for (const auto& seed : busSeed()) {
      if (bus.id == seed.id) {
        bus.routeIds = routeIdsOf(seed.route);
        bus.capacity = seed.capacity;
        bus.passengers = seed.passengers;
        bus.speed = seed.speed;
        bus.s = seed.start;
        break;
      }
    }
  }
  rebuildWorld(world);
}

Station addStation(World& world, const std::string& name, LL latlng) {
  const std::string id = "u" + numStr(world.customSeq++);
  Station st;
  st.id = id;
  st.name = name.empty() ? ("自定义站点" + numStr(world.customSeq - 1)) : name;
  st.latlng = latlng;
  st.custom = true;
  world.stations.push_back(st);
  rebuildWorld(world);
  return st;
}

bool updateStation(World& world, const std::string& id, const std::string& name, LL latlng,
                   bool hasName, bool hasLatLng) {
  auto it = world.stationIndex.find(id);
  if (it == world.stationIndex.end()) return false;
  Station& st = world.stations[it->second];
  if (hasName) st.name = name;
  if (hasLatLng) st.latlng = latlng;
  rebuildWorld(world);
  return true;
}

bool removeStation(World& world, const std::string& id) {
  auto it = world.stationIndex.find(id);
  if (it == world.stationIndex.end()) return false;
  world.stations.erase(world.stations.begin() + static_cast<long>(it->second));
  for (auto& bus : world.buses) {
    bus.routeIds.erase(std::remove(bus.routeIds.begin(), bus.routeIds.end(), id), bus.routeIds.end());
  }
  rebuildWorld(world);
  return true;
}

std::vector<LL> pathToStation(const Bus& bus, const std::string& stationId) {
  std::vector<LL> pts;
  if (!bus.geom.ok) return pts;
  auto it = std::find(bus.routeIds.begin(), bus.routeIds.end(), stationId);
  if (it == bus.routeIds.end()) return pts;
  const std::size_t idx = static_cast<std::size_t>(it - bus.routeIds.begin());
  const std::size_t n = bus.routeIds.size();
  const double rel = posMod(bus.geom.cum[idx] - bus.s, bus.geom.total);
  if (rel < 2) {
    pts.push_back(bus.pos);
    return pts;
  }
  pts.push_back(bus.pos);
  std::size_t cur = 0;
  while (cur < n && bus.geom.cum[cur] <= bus.s) ++cur;
  std::size_t k = cur % n;
  for (int guard = 0; guard <= static_cast<int>(n); ++guard) {
    pts.push_back(bus.geom.pts[k]);
    if (k == idx) return pts;
    k = (k + 1) % n;
  }
  return pts;
}

/* ======================= 4. 单辆车 × 单个上车点的评估 ======================= */

namespace {

/** 路网距离；不可达（站点被删空等极端情况）时退回直线距离 */
double distOrStraight(const RoadNet& net, LL a, LL b) {
  if (!net.ok) return haversine(a, b);
  const double d = roadDistance(net, a, b);
  return d < 0 ? haversine(a, b) : d;
}

}  // namespace

Candidate evaluateBus(const World& world, const Bus& bus, const PickupStation& pickupStation, LL dest,
                      const Params& P) {
  Candidate c;
  const LL S = pickupStation.station.latlng;
  const LL pos = bus.pos;
  const Geom& geom = bus.geom;
  const bool road = P.distanceMode == 1 && world.road.ok;

  int idx = -1;
  if (geom.ok) {
    auto it = std::find(bus.routeIds.begin(), bus.routeIds.end(), pickupStation.station.id);
    if (it != bus.routeIds.end()) idx = static_cast<int>(it - bus.routeIds.begin());
  }

  /* --- 1) 接驾距离：站点在剩余线路上沿线路计距，否则按直线 + 脱线代价 --- */
  bool stationOnPath = false;
  double alongDist = HUGE_VAL;
  if (idx >= 0 && geom.ok) {
    stationOnPath = true;
    alongDist = posMod(geom.cum[idx] - bus.s, geom.total);
    if (alongDist < 2) alongDist = 0;
  }
  const double straight = haversine(pos, S);
  // 路网模式：不在剩余线路上的站点，接驾距离按实际道路里程算（否则直线 + 脱线代价）
  const double offPathDist = stationOnPath ? straight : (road ? distOrStraight(world.road, pos, S) : straight);
  const double pickUpDistance = stationOnPath ? alongDist : offPathDist + P.offRouteExtra;
  const bool passedStop = stationOnPath && geom.ok && alongDist > geom.total * 0.5;

  /* --- 2) 剩余路线 & 是否经过目的地附近站点 --- */
  struct Rem {
    std::string name;
    LL latlng;
    double d;
  };
  std::vector<Rem> remaining;
  if (geom.ok) {
    for (std::size_t k = 0; k < bus.routeIds.size(); ++k) {
      const double d = posMod(geom.cum[k] - bus.s, geom.total);
      auto it = world.stationIndex.find(bus.routeIds[k]);
      if (d > 2 && it != world.stationIndex.end()) {
        const Station& st = world.stations[it->second];
        Rem r;
        r.name = st.name;
        r.latlng = st.latlng;
        r.d = d;
        remaining.push_back(std::move(r));
      }
    }
  }
  const double dToPickup = stationOnPath ? alongDist : HUGE_VAL;
  const Rem* nearDest = nullptr;
  double nearDestDist = 0;
  for (const auto& r : remaining) {
    if (r.d < dToPickup) continue;  // 上车点之前的站不算
    const double dDest = haversine(r.latlng, dest);  // 下车后步行距离，保持直线口径
    if (dDest <= P.nearDestRadius) {
      nearDest = &r;
      nearDestDist = dDest;
      break;
    }
  }

  /* --- 3) 顺路判定：方向夹角 或 剩余路线覆盖目的地 --- */
  const double toDest = bearing(S, dest);
  const double angHeading = angleDiff(bus.heading, toDest);
  const double angToPickup = angleDiff(bearing(pos, S), toDest);
  const double dirAngle = std::min(angHeading, angToPickup);
  const bool isOnRoute = (nearDest != nullptr) || dirAngle <= P.angleThreshold;

  /* --- 4) 绕行距离：路网模式按实际道路里程，直线模式按 haversine --- */
  const double base = road ? distOrStraight(world.road, pos, dest) : haversine(pos, dest);
  const double rideDistance = road ? distOrStraight(world.road, S, dest) : haversine(S, dest);
  const double detour = std::max(0.0, pickUpDistance + rideDistance - base);

  /* --- 5) 硬约束 --- */
  const bool full = bus.passengers >= bus.capacity;
  const double walk = pickupStation.walk;
  bool allowed = true;
  std::vector<std::string> reasons;

  if (full) {
    allowed = false;
    reasons.push_back("已满员（" + numStr(bus.passengers) + "/" + numStr(bus.capacity) + "），不可接");
  } else if (pickUpDistance > P.maxPickupDistance) {
    allowed = false;
    reasons.push_back("接驾距离 " + numStr(jsRound(pickUpDistance)) + " 米，超过上限 " +
                      jsNum(P.maxPickupDistance) + " 米");
  } else if (!isOnRoute) {
    if (pickUpDistance <= P.nearPickupDistance && detour <= P.maxDetour) {
      reasons.push_back("不顺路但距离较近，可接（接驾 " + numStr(jsRound(pickUpDistance)) + " 米 ≤ " +
                        jsNum(P.nearPickupDistance) + " 米，绕行 " + numStr(jsRound(detour)) + " 米 ≤ " +
                        jsNum(P.maxDetour) + " 米），优先级降低");
    } else {
      allowed = false;
      if (pickUpDistance > P.nearPickupDistance) {
        reasons.push_back("不顺路，且接驾距离 " + numStr(jsRound(pickUpDistance)) + " 米超过近距阈值 " +
                          jsNum(P.nearPickupDistance) + " 米");
      } else {
        reasons.push_back("不顺路，且预计绕行 " + numStr(jsRound(detour)) + " 米超过上限 " +
                          jsNum(P.maxDetour) + " 米");
      }
    }
  } else {
    if (nearDest != nullptr) {
      reasons.push_back("顺路：剩余路线将经过目的地附近的「" + nearDest->name + "」站（距目的地 " +
                        numStr(jsRound(nearDestDist)) + " 米）");
    } else {
      reasons.push_back("顺路：校车行驶方向与「上车点→目的地」方向夹角仅 " + numStr(jsRound(dirAngle)) +
                        "°（≤ " + jsNum(P.angleThreshold) + "°）");
    }
  }

  /* --- 6) 评分： 接驾×1.0 + 绕行×0.8 + 不顺路惩罚 − 顺路奖励 --- */
  const double score = pickUpDistance * P.pickUpWeight + detour * P.detourWeight + walk * P.walkWeight +
                       (static_cast<double>(bus.passengers) / static_cast<double>(bus.capacity)) * P.loadPenalty +
                       (isOnRoute ? -P.onRouteBonus : P.offRoutePenalty);

  /* --- 7) 时间估算 --- */
  const double etaToPickup = pickUpDistance / P.busSpeed;
  const double ride = rideDistance / P.busSpeed;
  const double walkSec = walk / P.walkSpeed;

  std::string reasonShort;
  if (!allowed) {
    reasonShort = reasons.empty() ? "" : reasons[0];
  } else if (isOnRoute) {
    reasonShort = "顺路，接驾距离 " + numStr(jsRound(pickUpDistance)) + " 米，预计绕行 " +
                  numStr(jsRound(detour)) + " 米";
  } else {
    reasonShort = "不顺路但距离较近，可接，预计绕行 " + numStr(jsRound(detour)) + " 米";
  }

  c.busId = bus.id;
  c.busName = bus.name;
  c.color = bus.color;
  c.passengers = bus.passengers;
  c.capacity = bus.capacity;
  c.status = full ? "满员" : (bus.passengers == 0 ? "空闲" : "载客");
  c.station = pickupStation.station;
  c.stationName = pickupStation.station.name;
  c.walkDistance = walk;
  c.pickUpDistance = pickUpDistance;
  c.detour = detour;
  c.isOnRoute = isOnRoute;
  if (nearDest != nullptr) {
    c.nearDestStation = nearDest->name;
    c.hasNearDestStation = true;
  }
  c.dirAngle = dirAngle;
  c.stationOnPath = stationOnPath;
  c.passedStop = passedStop;
  c.etaToPickupSec = etaToPickup;
  c.rideSec = ride;
  c.walkSec = walkSec;
  c.totalSec = walkSec + etaToPickup + ride;
  c.allowed = allowed;
  c.score = score;
  c.reasons = std::move(reasons);
  c.reasonShort = reasonShort;

  /* ---- C++ 版为前端增补：接驾折线 + 行程折线/里程 ---- */
  c.path = pathToStation(bus, pickupStation.station.id);
  c.rideDistance = rideDistance;
  if (road) c.ridePath = roadPath(world.road, S, dest);
  if (c.ridePath.empty()) c.ridePath = {S, dest};  // 直线模式或路网不可达：两点直连

  return c;
}

/* ======================= 5. 对外匹配入口 ======================= */

MatchResult match(const World& world, LL pickup, LL dest, const Params& params) {
  MatchResult res;
  res.ok = true;

  res.pickupStations.reserve(world.stations.size());
  for (const auto& st : world.stations) {
    const double walk = haversine(pickup, st.latlng);
    if (walk <= params.walkRadius) {
      PickupStation ps;
      ps.station = st;
      ps.walk = walk;
      ps.from = pickup;
      res.pickupStations.push_back(std::move(ps));
    }
  }
  std::stable_sort(res.pickupStations.begin(), res.pickupStations.end(),
                   [](const PickupStation& a, const PickupStation& b) { return a.walk < b.walk; });

  if (res.pickupStations.empty()) {
    res.ok = false;
    res.message = "附近 " + jsNum(params.walkRadius) + " 米内无可用站点，请调整位置或由开发者添加站点";
    return res;
  }

  // 每辆车只保留「最合适的那个上车点」
  std::vector<Candidate> perBus;
  perBus.reserve(world.buses.size());
  for (const auto& bus : world.buses) {
    bool haveBest = false;
    Candidate best;
    for (const auto& ps : res.pickupStations) {
      Candidate ev = evaluateBus(world, bus, ps, dest, params);
      if (!haveBest) {
        best = std::move(ev);
        haveBest = true;
        continue;
      }
      if (ev.allowed && !best.allowed) {
        best = std::move(ev);
        continue;
      }
      if (ev.allowed == best.allowed && ev.score < best.score) {
        best = std::move(ev);
      }
    }
    if (haveBest) perBus.push_back(std::move(best));
  }

  // 排序：可接优先 → 顺路优先 → 评分低者优先
  auto rank = [](const Candidate& c) { return c.allowed ? (c.isOnRoute ? 0 : 1) : 2; };
  std::stable_sort(perBus.begin(), perBus.end(), [&rank](const Candidate& a, const Candidate& b) {
    const int ra = rank(a);
    const int rb = rank(b);
    if (ra != rb) return ra < rb;
    return a.score < b.score;
  });

  res.candidates = std::move(perBus);
  for (std::size_t i = 0; i < res.candidates.size(); ++i) {
    if (res.candidates[i].allowed) {
      res.bestIndex = static_cast<int>(i);
      break;
    }
  }
  if (res.bestIndex < 0) {
    res.ok = false;
    res.message = "当前没有满足硬约束的校车，可稍后再试或放宽参数";
  }
  return res;
}

/* ======================= 6. 参数序列化 ======================= */

std::string paramsJson(const Params& p) {
  std::string s = "{";
  s += "\"walkRadius\":" + jnum(p.walkRadius);
  s += ",\"maxPickupDistance\":" + jnum(p.maxPickupDistance);
  s += ",\"angleThreshold\":" + jnum(p.angleThreshold);
  s += ",\"nearDestRadius\":" + jnum(p.nearDestRadius);
  s += ",\"nearPickupDistance\":" + jnum(p.nearPickupDistance);
  s += ",\"maxDetour\":" + jnum(p.maxDetour);
  s += ",\"pickUpWeight\":" + jnum(p.pickUpWeight);
  s += ",\"detourWeight\":" + jnum(p.detourWeight);
  s += ",\"walkWeight\":" + jnum(p.walkWeight);
  s += ",\"onRouteBonus\":" + jnum(p.onRouteBonus);
  s += ",\"offRoutePenalty\":" + jnum(p.offRoutePenalty);
  s += ",\"loadPenalty\":" + jnum(p.loadPenalty);
  s += ",\"busSpeed\":" + jnum(p.busSpeed);
  s += ",\"walkSpeed\":" + jnum(p.walkSpeed);
  s += ",\"offRouteExtra\":" + jnum(p.offRouteExtra);
  s += ",\"distanceMode\":" + jint(p.distanceMode);
  s += "}";
  return s;
}

}  // namespace cbus
