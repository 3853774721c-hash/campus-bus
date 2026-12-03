/* =====================================================================
 * 校园校车「就近 + 顺路」调度引擎 —— C++ 移植版
 * ---------------------------------------------------------------------
 * 与 campus-bus-demo/engine.js 逐函数对齐（相同公式、相同判定顺序、相同文案）。
 * 纯 C++17，无第三方依赖；只负责计算，不涉及网络 / 界面。
 * ===================================================================== */
#pragma once

#include <string>
#include <utility>
#include <vector>
#include <unordered_map>

namespace cbus {

/* ======================= 1. 基础类型 ======================= */

struct LL {
  double lat = 0;
  double lng = 0;
};

/** 可配置调度参数（默认值与 JS 版 DEFAULT_PARAMS 完全一致） */
struct Params {
  // 硬约束
  double walkRadius = 100;          // 乘客可接受步行距离（米）
  double maxPickupDistance = 800;   // 最大接驾距离（米）
  // 顺路判定
  double angleThreshold = 60;       // 顺路方向夹角阈值（度）
  double nearDestRadius = 150;      // 「剩余路线经过目的地附近站点」的判定半径（米）
  // 不顺路但距离近
  double nearPickupDistance = 300;  // 近距接驾阈值（米）
  double maxDetour = 500;           // 最大允许绕行（米）
  // 评分
  double pickUpWeight = 1.0;
  double detourWeight = 0.8;
  double walkWeight = 0.3;
  double onRouteBonus = 300;
  double offRoutePenalty = 250;
  double loadPenalty = 80;
  // 模拟参数
  double busSpeed = 4.5;            // 校车平均速度 m/s
  double walkSpeed = 1.3;           // 步行速度 m/s
  double offRouteExtra = 150;       // 不在剩余线路上的「脱线」附加代价（米）
  // 距离口径：1 = 接驾/绕行/行程按实际道路（路网）计算（默认）；0 = 全部按直线距离
  // （0 用于与 JS 旧版逐字段对照，以及「直线距离」对照开关）
  int distanceMode = 1;
};

Params defaultParams();

struct Station {
  std::string id;
  std::string name;
  LL latlng;
  bool custom = false;
};

struct BusSeed {
  const char* id;
  const char* route;
  const char* color;
  int capacity;
  int passengers;
  double start;
  double speed;
};

/* 线路折线几何（闭环，cum[k] 为到第 k 个点的累计里程） */
struct Geom {
  bool ok = false;
  std::vector<LL> pts;
  std::vector<double> cum;
  double total = 0;
};

/* ---------------------------- 校园路网 ----------------------------
 * 节点 = 出现在校车线路上的站点；边 = 三条环线的相邻站段取并集（无向，去重）。
 * 三条环线共用站点，因此并集天然连通，且大量弦边会产生真实的绕行。
 * 距离度量：边权 = 两端站点间 haversine 距离（米）；任意点先吸附到最近路段。
 */

struct RoadNode {
  std::string stationId;
  LL latlng;
};

struct RoadEdge {
  int a = 0;
  int b = 0;
  double len = 0;
};

struct RoadNet {
  bool ok = false;
  int n = 0;
  std::vector<RoadNode> nodes;
  std::vector<RoadEdge> edges;
  std::vector<std::vector<std::pair<int, double>>> adj;  // (邻居节点, 边长)
  std::vector<double> dist;                              // n*n 全源最短路（不可达 = HUGE_VAL）
  std::vector<int> next;                                 // n*n 下一跳节点（-1 = 不可达）
  std::unordered_map<std::string, int> nodeOf;           // 站点 id -> 节点序号

  int indexOf(const std::string& stationId) const;
  /** 节点 i→j 的最短路距离；不可达返回 -1 */
  double distance(int i, int j) const;
};

struct Bus {
  std::string id;
  std::string name;
  std::string color;
  std::string routeKey;
  std::vector<std::string> routeIds;
  int capacity = 0;
  int passengers = 0;
  double speed = 0;
  double startS = 0;
  double s = 0;
  Geom geom;
  LL pos;
  double heading = 0;
};

struct World {
  std::vector<Station> stations;
  std::vector<Bus> buses;
  std::unordered_map<std::string, std::size_t> stationIndex;
  int customSeq = 1;
  RoadNet road;   // 由 rebuildWorld 自动重建
};

/* ---------- 真实校区数据（--data 数据文件；未加载时用默认演示种子） ---------- */

/** 一条环线的站点顺序 */
struct RouteDef {
  std::string key;
  std::vector<std::string> stops;
};

/** 一辆车的初始配置 */
struct BusDef {
  std::string id;
  std::string routeKey;
  std::string color;
  int capacity = 10;
  int passengers = 0;
  double start = 0;
  double speed = 4.5;
};

struct CampusDef {
  bool ok = false;
  std::string name;
  LL center;
  std::vector<Station> stations;
  std::vector<RouteDef> routes;
  std::vector<BusDef> buses;
};

/* ======================= 2. 地理工具 ======================= */

extern LL CENTER;         // 默认为演示校区中心；加载真实校区数据时被替换
extern const double M_LAT;
extern double M_LNG;      // 随 CENTER 纬度变化（加载数据时重算）

double toRad(double d);
double toDeg(double r);
double haversine(LL a, LL b);
double bearing(LL a, LL b);
double angleDiff(double a, double b);
LL lerpLL(LL a, LL b, double t);

/** 以校园中心为原点，用「东向米 / 北向米」生成经纬度 */
LL ll(double east, double north);

/** JS Math.round 语义：floor(x+0.5)，用于与 JS 版文案逐字一致 */
long jsRound(double v);

/** 正取模：((x % m) + m) % m */
double posMod(double x, double m);

/* ======================= 3. 世界与模拟 ======================= */

World createWorld();

/* ---- 真实校区数据加载（默认不调用，保持演示种子与回归测试不变） ---- */

/** 从 JSON 数据文件加载校区（name/center/stations/routes/buses）；失败返回 false 并写 err */
bool loadCampusDef(const std::string& path, std::string& err);

/** 是否已加载真实校区数据 */
bool hasCampusDef();

/** 当前校区名（未加载时返回 "演示校区"） */
const std::string& campusName();

/** 清除已加载的校区数据，恢复默认演示种子（测试用） */
void clearCampusDef();

/** 把站点 id 序列编译成可计算里程的折线几何；站点缺失时返回 ok=false */
Geom buildGeom(const std::vector<std::string>& routeIds, const World& world);

/** 沿线路里程 s 处的位置与行驶方向 */
void posAt(const Geom& g, double s, LL& outPos, double& outBearing);

/** 重建 stationIndex / 各车几何与当前位置 */
void rebuildWorld(World& world);

/** 每 dt 秒推进一次模拟（车辆沿线路匀速前进） */
void tick(World& world, double dt);

/** 回到初始状态（车辆位置、载客、站点全部复位） */
void resetWorld(World& world);

/** 开发者手动添加站点，返回新站点副本 */
Station addStation(World& world, const std::string& name, LL latlng);

/** 更新站点（name / latlng），返回是否成功 */
bool updateStation(World& world, const std::string& id, const std::string& name, LL latlng, bool hasName, bool hasLatLng);

/** 删除站点（同时从所有车辆线路中移除） */
bool removeStation(World& world, const std::string& id);

/** 车辆当前位置沿剩余线路到达指定站点的折线点序列（用于地图画线） */
std::vector<LL> pathToStation(const Bus& bus, const std::string& stationId);

/* ======================= 3.5 路网距离 ======================= */

/** 由当前世界的环线顺序重建路网（rebuildWorld 自动调用） */
void buildRoadNet(RoadNet& net, const World& world);

/** 任意点吸附到路网的结果 */
struct RoadPoint {
  bool ok = false;
  bool isNode = false;  // 点本身就落在站点节点上
  int node = -1;        // isNode 时的节点序号
  int edge = -1;        // 吸附到边内部时的边序号
  double t = 0;         // 在边上的位置 0..1（edge.a → edge.b）
  LL proj;              // 吸附点坐标
  double access = 0;    // 原始点 → 吸附点的距离（米）
};

RoadPoint locateRoadPoint(const RoadNet& net, LL p);

/** 两点之间沿路网的最短距离（米）；不可达返回 -1 */
double roadDistance(const RoadNet& net, LL a, LL b);

/** 两点之间沿路网的最短路径折线（含起终点）；不可达返回空 */
std::vector<LL> roadPath(const RoadNet& net, LL a, LL b);

/* ======================= 4. 匹配 ======================= */

struct PickupStation {
  Station station;
  double walk = 0;
  LL from;        // 乘客原始位置（路网模式下用于生成步行段折线）
};

struct Candidate {
  std::string busId;
  std::string busName;
  std::string color;
  int passengers = 0;
  int capacity = 0;
  std::string status;

  Station station;
  std::string stationName;
  double walkDistance = 0;
  double pickUpDistance = 0;
  double detour = 0;
  bool isOnRoute = false;
  std::string nearDestStation;
  bool hasNearDestStation = false;
  double dirAngle = 0;
  bool stationOnPath = false;
  bool passedStop = false;
  double etaToPickupSec = 0;
  double rideSec = 0;
  double walkSec = 0;
  double totalSec = 0;
  bool allowed = false;
  double score = 0;
  std::vector<std::string> reasons;
  std::string reasonShort;

  // ---- 以下为 C++ 版为前端增补的字段（JS 版由前端自行计算） ----
  std::vector<LL> path;      // 接驾段折线（沿车辆剩余线路）
  std::vector<LL> ridePath;  // 行程段折线（上车点 → 目的地；路网模式沿道路，直线模式两点直连）
  double rideDistance = 0;   // 上车点 → 目的地距离（路网模式为道路距离，直线模式为 haversine）
};

struct MatchResult {
  bool ok = true;
  std::string message;
  std::vector<PickupStation> pickupStations;
  std::vector<Candidate> candidates;  // 已排序
  int bestIndex = -1;

  bool hasBest() const { return bestIndex >= 0 && bestIndex < (int)candidates.size(); }
  const Candidate* best() const { return hasBest() ? &candidates[bestIndex] : nullptr; }
};

/** 单辆车 × 单个上车点的评估（对应 JS evaluateBus） */
Candidate evaluateBus(const World& world, const Bus& bus, const PickupStation& pickupStation,
                      LL dest, const Params& P);

/** 对外匹配入口（对应 JS match） */
MatchResult match(const World& world, LL pickup, LL dest, const Params& params);

/* ======================= 5. 种子数据导出（供调试/测试） ======================= */

struct StationSeed {
  const char* id;
  const char* name;
  double east;
  double north;
};

const std::vector<StationSeed>& stationSeed();
const std::vector<BusSeed>& busSeed();
/** 三条环线：key -> 站点 id 顺序 */
const std::vector<std::pair<std::string, std::vector<std::string>>>& routes();

/* ======================= 6. 参数序列化（server / verify 共用） =============== */

/** Params -> JSON 对象 */
std::string paramsJson(const Params& p);

}  // namespace cbus
