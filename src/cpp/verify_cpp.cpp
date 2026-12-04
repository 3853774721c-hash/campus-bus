/* =====================================================================
 * C++ 引擎回归验证
 * ---------------------------------------------------------------------
 * 用法：
 *   verify_cpp.exe                     跑 TEST_SCENARIOS 的断言（控制台 PASS/FAIL）
 *   verify_cpp.exe --json out.json     输出完整结果 JSON，供 compare.cjs 与 JS 版逐字段比对
 * ===================================================================== */
#include "engine.h"
#include "json.h"

#include <windows.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

using namespace cbus;

namespace {

int gChecks = 0;
int gFails = 0;

void check(const std::string& name, bool ok, const std::string& detail = "") {
  ++gChecks;
  if (!ok) ++gFails;
  std::printf("%s  %s%s%s\n", ok ? "  PASS" : "  FAIL", name.c_str(),
              detail.empty() ? "" : "   [", detail.empty() ? "" : (detail + "]").c_str());
}

std::string llNum(long v) {
  char b[32];
  std::snprintf(b, sizeof(b), "%ld", v);
  return b;
}

LL llOf(double east, double north) { return ll(east, north); }

struct ScenarioDef {
  std::string title;
  LL pickup;
  LL dest;
  bool hasPatch = false;
  double angleThreshold = 60;
  bool hasWalkPatch = false;
  double walkRadius = 100;
  bool roadMode = false;   // true = 距离按实际路网；默认 false（直线口径，复现 JS 旧版）
};

std::string paramsText(const Params& p) {
  return "夹角阈值=" + std::to_string(static_cast<long>(p.angleThreshold)) + "° 步行=" +
         std::to_string(static_cast<long>(p.walkRadius)) + "m 近距接驾=" +
         std::to_string(static_cast<long>(p.nearPickupDistance)) + "m 最大绕行=" +
         std::to_string(static_cast<long>(p.maxDetour)) + "m 最大接驾=" +
         std::to_string(static_cast<long>(p.maxPickupDistance)) + "m";
}

void printResult(const ScenarioDef& sc, const Params& p, const MatchResult& res) {
  std::printf("\n【%s】\n", sc.title.c_str());
  std::printf("  参数：%s\n", paramsText(p).c_str());
  if (!res.ok) {
    std::printf("  %s\n", res.message.c_str());
  } else {
    int allowedCount = 0;
    for (const auto& c : res.candidates) {
      if (c.allowed) ++allowedCount;
    }
    std::printf("  OK，可行候选 %d 辆\n", allowedCount);
  }
  if (res.candidates.empty()) return;
  std::printf("  车辆   上车点              接驾  绕行  夹角  判定  评分  说明\n");
  const int limit = static_cast<int>(res.candidates.size()) < 6 ? static_cast<int>(res.candidates.size()) : 6;
  for (int i = 0; i < limit; ++i) {
    const Candidate& c = res.candidates[i];
    const std::string verdict = c.allowed ? (c.isOnRoute ? "顺路" : "近距可接") : "不可接";
    char line[512];
    std::snprintf(line, sizeof(line), "  %d. %-6s %-18s %6ld %6ld %6ld  %-6s %7ld  %s\n", i + 1,
                  c.busName.c_str(), (c.stationName + "(" + llNum(jsRound(c.walkDistance)) + "m)").c_str(),
                  jsRound(c.pickUpDistance), jsRound(c.detour), jsRound(c.dirAngle), verdict.c_str(),
                  jsRound(c.score), c.reasonShort.c_str());
    std::printf("%s", line);
  }
}

/* --------------------------- JSON 输出（compare.cjs 用） --------------------------- */

std::string llJson(LL p) {
  return "{\"lat\":" + jnum(p.lat) + ",\"lng\":" + jnum(p.lng) + "}";
}

std::string scenarioResultJson(const ScenarioDef& sc, const Params& p, const MatchResult& res) {
  std::string s = "{";
  s += "\"title\":" + jstr(sc.title);
  s += ",\"pickup\":" + llJson(sc.pickup);
  s += ",\"dest\":" + llJson(sc.dest);
  s += ",\"params\":" + jstr(paramsText(p));
  s += ",\"distanceMode\":" + jint(p.distanceMode);
  s += ",\"ok\":" + jbool(res.ok);
  s += ",\"message\":" + jstr(res.message);
  s += ",\"pickupStations\":[";
  for (std::size_t i = 0; i < res.pickupStations.size(); ++i) {
    if (i) s += ",";
    s += "{\"id\":" + jstr(res.pickupStations[i].station.id) + ",\"walk\":" +
         jnum(res.pickupStations[i].walk) + "}";
  }
  s += "],\"candidates\":[";
  for (std::size_t i = 0; i < res.candidates.size(); ++i) {
    const Candidate& c = res.candidates[i];
    if (i) s += ",";
    s += "{";
    s += "\"busId\":" + jstr(c.busId);
    s += ",\"busName\":" + jstr(c.busName);
    s += ",\"passengers\":" + jint(c.passengers);
    s += ",\"capacity\":" + jint(c.capacity);
    s += ",\"status\":" + jstr(c.status);
    s += ",\"stationId\":" + jstr(c.station.id);
    s += ",\"stationName\":" + jstr(c.stationName);
    s += ",\"walkDistance\":" + jnum(c.walkDistance);
    s += ",\"pickUpDistance\":" + jnum(c.pickUpDistance);
    s += ",\"detour\":" + jnum(c.detour);
    s += ",\"isOnRoute\":" + jbool(c.isOnRoute);
    s += ",\"nearDestStation\":" + (c.hasNearDestStation ? jstr(c.nearDestStation) : std::string("null"));
    s += ",\"dirAngle\":" + jnum(c.dirAngle);
    s += ",\"stationOnPath\":" + jbool(c.stationOnPath);
    s += ",\"passedStop\":" + jbool(c.passedStop);
    s += ",\"etaToPickupSec\":" + jnum(c.etaToPickupSec);
    s += ",\"rideSec\":" + jnum(c.rideSec);
    s += ",\"walkSec\":" + jnum(c.walkSec);
    s += ",\"totalSec\":" + jnum(c.totalSec);
    s += ",\"allowed\":" + jbool(c.allowed);
    s += ",\"score\":" + jnum(c.score);
    s += ",\"reasons\":[";
    for (std::size_t k = 0; k < c.reasons.size(); ++k) {
      if (k) s += ",";
      s += jstr(c.reasons[k]);
    }
    s += "],\"reasonShort\":" + jstr(c.reasonShort);
    s += "}";
  }
  s += "],\"bestBusId\":";
  if (res.hasBest()) {
    s += jstr(res.best()->busId);
  } else {
    s += "null";
  }
  s += "}";
  return s;
}

std::string busSnapshotJson(const World& w) {
  std::string s = "[";
  for (std::size_t i = 0; i < w.buses.size(); ++i) {
    const Bus& b = w.buses[i];
    if (i) s += ",";
    s += "{\"id\":" + jstr(b.id) + ",\"s\":" + jnum(b.s) + ",\"heading\":" + jnum(b.heading) +
         ",\"pos\":" + llJson(b.pos) + ",\"routeIds\":" + jint(static_cast<long>(b.routeIds.size())) +
         ",\"geomOk\":" + jbool(b.geom.ok) + "}";
  }
  s += "]";
  return s;
}

std::string stationsSnapshotJson(const World& w) {
  std::string s = "[";
  for (std::size_t i = 0; i < w.stations.size(); ++i) {
    if (i) s += ",";
    s += "{\"id\":" + jstr(w.stations[i].id) + ",\"name\":" + jstr(w.stations[i].name) + ",\"latlng\":" +
         llJson(w.stations[i].latlng) + ",\"custom\":" + jbool(w.stations[i].custom) + "}";
  }
  s += "]";
  return s;
}

std::string matchCompactJson(const MatchResult& r) {
  std::string s = "{\"ok\":" + jbool(r.ok) + ",\"message\":" + jstr(r.message) + ",\"busIds\":[";
  for (std::size_t i = 0; i < r.candidates.size(); ++i) {
    if (i) s += ",";
    s += jstr(r.candidates[i].busId);
  }
  s += "],\"rounded\":[";
  for (std::size_t i = 0; i < r.candidates.size(); ++i) {
    const Candidate& c = r.candidates[i];
    if (i) s += ",";
    s += "{\"busId\":" + jstr(c.busId) + ",\"pickup\":" + llNum(jsRound(c.pickUpDistance)) +
         ",\"detour\":" + llNum(jsRound(c.detour)) + ",\"angle\":" + llNum(jsRound(c.dirAngle)) +
         ",\"score\":" + llNum(jsRound(c.score)) + ",\"allowed\":" + jbool(c.allowed) +
         ",\"onRoute\":" + jbool(c.isOnRoute) + "}";
  }
  s += "],\"bestBusId\":";
  if (r.hasBest()) {
    s += jstr(r.best()->busId);
  } else {
    s += "null";
  }
  s += "}";
  return s;
}

/* ------------------------- 路网快照（独立校验用） ------------------------- */

std::string roadSnapshotJson(const World& w) {
  std::string s = "{\"ok\":" + jbool(w.road.ok);
  s += ",\"nodes\":[";
  for (std::size_t i = 0; i < w.road.nodes.size(); ++i) {
    if (i) s += ",";
    s += "{\"stationId\":" + jstr(w.road.nodes[i].stationId) + ",\"lat\":" +
         jnum(w.road.nodes[i].latlng.lat) + ",\"lng\":" + jnum(w.road.nodes[i].latlng.lng) + "}";
  }
  s += "],\"edges\":[";
  for (std::size_t i = 0; i < w.road.edges.size(); ++i) {
    if (i) s += ",";
    s += "{\"a\":" + jint(w.road.edges[i].a) + ",\"b\":" + jint(w.road.edges[i].b) +
         ",\"len\":" + jnum(w.road.edges[i].len) + "}";
  }
  s += "],\"matrix\":[";
  for (int i = 0; i < w.road.n; ++i) {
    if (i) s += ",";
    s += "[";
    for (int j = 0; j < w.road.n; ++j) {
      if (j) s += ",";
      s += jnum(w.road.distance(i, j));
    }
    s += "]";
  }
  s += "],\"samples\":[";
  struct Sample {
    LL a;
    LL b;
  };
  const Sample samples[] = {
      {llOf(60, 180), llOf(10, -560)},      // 场景1 乘客位置 → 南门
      {llOf(60, -220), llOf(260, 440)},     // 场景2
      {llOf(100, 260), llOf(-520, -180)},   // 场景3
      {llOf(60, 180), llOf(120, 240)},      // 任意点 → 图书馆（含吸附）
      {llOf(-250, -400), llOf(200, 300)},   // 两个非站点坐标
  };
  bool first = true;
  for (const Sample& q : samples) {
    const double d = roadDistance(w.road, q.a, q.b);
    const std::vector<LL> path = roadPath(w.road, q.a, q.b);
    double plen = 0;
    for (std::size_t i = 1; i < path.size(); ++i) plen += haversine(path[i - 1], path[i]);
    if (!first) s += ",";
    first = false;
    s += "{\"a\":" + llJson(q.a) + ",\"b\":" + llJson(q.b) + ",\"dist\":" + jnum(d) +
         ",\"pathPts\":" + jint(static_cast<long>(path.size())) + ",\"pathLen\":" + jnum(plen) + "}";
  }
  s += "]}";
  return s;
}

/* ---------------------------------- 主流程 ---------------------------------- */

Params makeParams(const ScenarioDef& sc) {
  Params p = defaultParams();
  p.distanceMode = sc.roadMode ? 1 : 0;
  if (sc.hasPatch) p.angleThreshold = sc.angleThreshold;
  if (sc.hasWalkPatch) p.walkRadius = sc.walkRadius;
  return p;
}

/** 直线口径参数（站点增删改等对照快照使用，与 JS 旧版逐字段一致） */
Params legacyParams() {
  Params p = defaultParams();
  p.distanceMode = 0;
  return p;
}

void buildScenarioJson(const std::vector<ScenarioDef>& scenarios, std::string& scenarioJson) {
  scenarioJson = "[";
  for (std::size_t i = 0; i < scenarios.size(); ++i) {
    World w = createWorld();
    const Params p = makeParams(scenarios[i]);
    const MatchResult res = match(w, scenarios[i].pickup, scenarios[i].dest, p);
    if (i) scenarioJson += ",";
    scenarioJson += scenarioResultJson(scenarios[i], p, res);
  }
  scenarioJson += "]";
}

int runJson(const std::string& outPath) {
  std::vector<ScenarioDef> scenarios;

  ScenarioDef s1;
  s1.title = "场景1 顺路优先：图书馆附近 → 南门";
  s1.pickup = llOf(60, 180);
  s1.dest = llOf(10, -560);
  scenarios.push_back(s1);

  ScenarioDef s2;
  s2.title = "场景2 满员不可接：食堂广场附近 → 实验楼";
  s2.pickup = llOf(60, -220);
  s2.dest = llOf(260, 440);
  scenarios.push_back(s2);

  ScenarioDef s3;
  s3.title = "场景3 不顺路但近可接：图书馆 → 学生公寓A区";
  s3.pickup = llOf(100, 260);
  s3.dest = llOf(-520, -180);
  scenarios.push_back(s3);

  ScenarioDef s3b = s3;
  s3b.title = "场景3-调参后（夹角阈值 60°→70°）";
  s3b.hasPatch = true;
  s3b.angleThreshold = 70;
  scenarios.push_back(s3b);

  ScenarioDef s4;
  s4.title = "场景4 无站点：校外空地";
  s4.pickup = llOf(1200, 1200);
  s4.dest = llOf(10, -560);
  scenarios.push_back(s4);

  ScenarioDef s5;
  s5.title = "场景5 放宽步行半径 100→250m 后的站点覆盖";
  s5.pickup = llOf(60, 180);
  s5.dest = llOf(10, -560);
  s5.hasWalkPatch = true;
  s5.walkRadius = 250;
  scenarios.push_back(s5);

  std::string scenarioJson;
  buildScenarioJson(scenarios, scenarioJson);

  // 初始状态快照
  World w0 = createWorld();
  std::string initialStations = stationsSnapshotJson(w0);
  std::string initialBuses = busSnapshotJson(w0);

  // 模拟推进：tick(2) 与 tick(2)*5
  World wTick = createWorld();
  tick(wTick, 2);
  std::string afterTick2 = busSnapshotJson(wTick);
  for (int i = 0; i < 4; ++i) tick(wTick, 2);
  std::string afterTick10 = busSnapshotJson(wTick);

  // 站点增删改 + 匹配快照
  World wOps = createWorld();
  std::string opsAddJson;
  {
    const Station added = addStation(wOps, "测试站", llOf(200, 180));
    std::string s = "{\"id\":" + jstr(added.id) + ",\"name\":" + jstr(added.name) +
                    ",\"custom\":" + jbool(added.custom) + ",\"stationCount\":" +
                    jint(static_cast<long>(wOps.stations.size())) + ",\"customSeq\":" + jint(wOps.customSeq) +
                    ",\"match\":" + matchCompactJson(match(wOps, llOf(190, 170), llOf(10, -560), legacyParams())) +
                    "}";
    opsAddJson = s;
  }
  std::string opsUpdateJson;
  {
    const bool ok = updateStation(wOps, "s14", "北门新", LL{}, true, false);
    std::string s = "{\"ok\":" + jbool(ok) + ",\"stationCount\":" +
                    jint(static_cast<long>(wOps.stations.size())) + ",\"stations\":" +
                    stationsSnapshotJson(wOps) + "}";
    opsUpdateJson = s;
  }
  std::string opsRemoveJson;
  {
    const bool ok = removeStation(wOps, "s3");
    std::string s = "{\"ok\":" + jbool(ok) + ",\"stationCount\":" +
                    jint(static_cast<long>(wOps.stations.size())) + ",\"buses\":" +
                    busSnapshotJson(wOps) + ",\"match\":" +
                    matchCompactJson(match(wOps, llOf(100, 260), llOf(10, -560), legacyParams())) + "}";
    opsRemoveJson = s;
  }

  std::string out = "{";
  out += "\"center\":" + llJson(CENTER);
  out += ",\"defaultParams\":" + paramsJson(defaultParams());
  out += ",\"initial\":{\"stations\":" + initialStations + ",\"buses\":" + initialBuses + "}";
  out += ",\"scenarios\":" + scenarioJson;
  out += ",\"tick\":{\"afterTick2\":" + afterTick2 + ",\"afterTick10\":" + afterTick10 + "}";
  out += ",\"stationOps\":{\"add\":" + opsAddJson + ",\"update\":" + opsUpdateJson +
         ",\"remove\":" + opsRemoveJson + "}";
  out += ",\"road\":" + roadSnapshotJson(createWorld());
  out += "}";

  std::ofstream f(outPath, std::ios::binary);
  if (!f) {
    std::fprintf(stderr, "无法写入 %s\n", outPath.c_str());
    return 2;
  }
  f << out;
  std::printf("JSON 已写入 %s（%zu 字节）\n", outPath.c_str(), out.size());
  return 0;
}

int runChecks() {
  std::printf("校园校车就近顺路匹配 —— C++ 引擎回归（初始状态 t=0）\n");
  std::printf("坐标：中心 %.3f,%.3f\n", CENTER.lat, CENTER.lng);

  auto runScenario = [](const ScenarioDef& sc) {
    World w = createWorld();
    const Params p = makeParams(sc);
    const MatchResult res = match(w, sc.pickup, sc.dest, p);
    printResult(sc, p, res);
    return res;
  };

  /* ---------------- 场景一 ---------------- */
  ScenarioDef s1;
  s1.title = "场景1 顺路优先：图书馆附近 → 南门";
  s1.pickup = llOf(60, 180);
  s1.dest = llOf(10, -560);
  const MatchResult r1 = runScenario(s1);
  {
    const char* expectedOrder[] = {"B-01", "A-01", "C-02"};
    const long expectedPickup[] = {56, 548, 627};
    const long expectedDetour[] = {74, 236, 1090};
    const long expectedScore[] = {-137, 486, 1264};
    const long expectedWalk = 85;
    std::string got;
    bool okOrder = true;
    for (int i = 0; i < 3; ++i) {
      okOrder = okOrder && i < static_cast<int>(r1.candidates.size()) &&
                r1.candidates[i].busId == expectedOrder[i];
    }
    check("场景1 前三名顺序 B-01 → A-01 → C-02", okOrder);
    check("场景1 推荐车辆 B-01", r1.hasBest() && r1.best()->busId == "B-01");
    bool ok = r1.candidates.size() >= 3;
    for (int i = 0; i < 3 && ok; ++i) {
      const Candidate& c = r1.candidates[i];
      ok = ok && jsRound(c.pickUpDistance) == expectedPickup[i] && jsRound(c.detour) == expectedDetour[i] &&
           jsRound(c.score) == expectedScore[i] && jsRound(c.walkDistance) == expectedWalk;
    }
    char detail[256];
    std::snprintf(detail, sizeof(detail), "接驾=%ld/%ld/%ld 绕行=%ld/%ld/%ld 评分=%ld/%ld/%ld", 
                  r1.candidates.size() > 0 ? jsRound(r1.candidates[0].pickUpDistance) : -1,
                  r1.candidates.size() > 1 ? jsRound(r1.candidates[1].pickUpDistance) : -1,
                  r1.candidates.size() > 2 ? jsRound(r1.candidates[2].pickUpDistance) : -1,
                  r1.candidates.size() > 0 ? jsRound(r1.candidates[0].detour) : -1,
                  r1.candidates.size() > 1 ? jsRound(r1.candidates[1].detour) : -1,
                  r1.candidates.size() > 2 ? jsRound(r1.candidates[2].detour) : -1,
                  r1.candidates.size() > 0 ? jsRound(r1.candidates[0].score) : 0,
                  r1.candidates.size() > 1 ? jsRound(r1.candidates[1].score) : 0,
                  r1.candidates.size() > 2 ? jsRound(r1.candidates[2].score) : 0);
    check("场景1 接驾 56/548/627、绕行 74/236/1090、评分 -137/486/1264", ok, detail);
    bool allOn = true;
    for (int i = 0; i < 3; ++i) allOn = allOn && r1.candidates[i].isOnRoute;
    check("场景1 三辆均判「顺路」", allOn);
  }

  /* ---------------- 场景二 ---------------- */
  ScenarioDef s2;
  s2.title = "场景2 满员不可接：食堂广场附近 → 实验楼";
  s2.pickup = llOf(60, -220);
  s2.dest = llOf(260, 440);
  const MatchResult r2 = runScenario(s2);
  {
    int allowedCount = 0;
    for (const auto& c : r2.candidates) {
      if (c.allowed) ++allowedCount;
    }
    check("场景2 可接车辆只有 1 辆且为 B-02", allowedCount == 1 && r2.hasBest() && r2.best()->busId == "B-02");
    const Candidate* b2 = nullptr;
    const Candidate* b3 = nullptr;
    const Candidate* a4 = nullptr;
    for (const auto& c : r2.candidates) {
      if (c.busId == "B-02") b2 = &c;
      if (c.busId == "B-03") b3 = &c;
      if (c.busId == "A-04") a4 = &c;
    }
    check("场景2 B-02 接驾 744 / 绕行 1045 / 评分 1306",
          b2 && jsRound(b2->pickUpDistance) == 744 && jsRound(b2->detour) == 1045 &&
              jsRound(b2->score) == 1306);
    check("场景2 B-03 接驾仅 44m 但满员不可接",
          b3 && jsRound(b3->pickUpDistance) == 44 && !b3->allowed && b3->status == "满员");
    check("场景2 A-04 同样满员被拒（接驾 715m，10/10）",
          a4 && jsRound(a4->pickUpDistance) == 715 && !a4->allowed && a4->passengers == 10 &&
              a4->capacity == 10);
  }

  /* ---------------- 场景三 ---------------- */
  ScenarioDef s3;
  s3.title = "场景3 不顺路但近可接：图书馆 → 学生公寓A区";
  s3.pickup = llOf(100, 260);
  s3.dest = llOf(-520, -180);
  const MatchResult r3 = runScenario(s3);
  {
    bool okOrder = r3.candidates.size() >= 3 && r3.candidates[0].busId == "A-01" &&
                   r3.candidates[1].busId == "C-02" && r3.candidates[2].busId == "B-01";
    check("场景3 前三名顺序 A-01 → C-02 → B-01", okOrder);
    const Candidate* b1 = nullptr;
    for (const auto& c : r3.candidates) {
      if (c.busId == "B-01") b1 = &c;
    }
    check("场景3 B-01 接驾 56 / 绕行 28 / 夹角 62° / 评分 360",
          b1 && jsRound(b1->pickUpDistance) == 56 && jsRound(b1->detour) == 28 &&
              jsRound(b1->dirAngle) == 62 && jsRound(b1->score) == 360);
    check("场景3 B-01 判为「不顺路·近距可接」", b1 && !b1->isOnRoute && r3.hasBest() &&
              r3.best()->busId == "A-01");
  }

  /* ---------------- 场景三调参后 ---------------- */
  ScenarioDef s3b = s3;
  s3b.title = "场景3-调参后（夹角阈值 60°→70°）";
  s3b.hasPatch = true;
  s3b.angleThreshold = 70;
  const MatchResult r3b = runScenario(s3b);
  {
    bool okOrder = r3b.candidates.size() >= 3 && r3b.candidates[0].busId == "B-01" &&
                   r3b.candidates[1].busId == "A-01" && r3b.candidates[2].busId == "C-02";
    check("场景3-调参 B-01 排名从第 3 跳到第 1", okOrder);
    const Candidate* b1 = nullptr;
    for (const auto& c : r3b.candidates) {
      if (c.busId == "B-01") b1 = &c;
    }
    check("场景3-调参 B-01 翻成「顺路推荐」，评分 360→-190",
          b1 && b1->isOnRoute && jsRound(b1->score) == -190);
  }

  /* ---------------- 场景四：无站点 ---------------- */
  ScenarioDef s4;
  s4.title = "场景4 无站点：校外空地";
  s4.pickup = llOf(1200, 1200);
  s4.dest = llOf(10, -560);
  const MatchResult r4 = runScenario(s4);
  check("场景4 提示「100 米内无可用站点」", !r4.ok && r4.message.find("100 米内无可用站点") != std::string::npos);
  check("场景4 无候选车辆", r4.candidates.empty() && r4.pickupStations.empty());

  /* ---------------- 场景五：放宽步行半径 ---------------- */
  ScenarioDef s5;
  s5.title = "场景5 放宽步行半径 100→250m 后的站点覆盖";
  s5.pickup = llOf(60, 180);
  s5.dest = llOf(10, -560);
  s5.hasWalkPatch = true;
  s5.walkRadius = 250;
  const MatchResult r5 = runScenario(s5);
  {
    int allowedCount = 0;
    for (const auto& c : r5.candidates) {
      if (c.allowed) ++allowedCount;
    }
    check("场景5 放宽步行半径后站点/可接车辆增加", r5.pickupStations.size() > 1 && allowedCount > 3,
          "站点=" + std::to_string(static_cast<long>(r5.pickupStations.size())) +
              " 可接=" + std::to_string(allowedCount));
  }

  /* ---------------- 模拟与站点操作 ---------------- */
  {
    World w = createWorld();
    const double s0 = 100.0;
    w.buses[0].s = s0;
    rebuildWorld(w);
    tick(w, 2);
    check("模拟：tick(2) 后 A-01 里程前进 ≈ speed*2",
          std::fabs(w.buses[0].s - (s0 + 4.0 * 2)) < 1e-6,
          "s=" + std::to_string(w.buses[0].s));

    World w2 = createWorld();
    const Station st = addStation(w2, "测试站", llOf(200, 180));
    check("站点：新增站点 id=u1 且标记为 custom",
          st.id == "u1" && st.custom && w2.stations.size() == 15);
    check("站点：新增站点进入匹配候选", !match(w2, llOf(190, 170), llOf(10, -560), legacyParams())
                                                .pickupStations.empty());
    const bool up = updateStation(w2, "s14", "北门新", LL{}, true, false);
    check("站点：改名成功", up && w2.stations[13].name == "北门新");
    const bool rm = removeStation(w2, "s3");
    check("站点：删除「图书馆」后所有线路都移除该站", rm && w2.stations.size() == 14 &&
              w2.buses[0].routeIds.size() == 13 && w2.buses[4].routeIds.size() == 8);
    const MatchResult rmGone = match(w2, llOf(100, 260), llOf(10, -560), legacyParams());
    check("站点：删除后原图书馆附近 100m 内已无站点",
          !rmGone.ok && rmGone.pickupStations.empty() &&
              rmGone.message.find("无可用站点") != std::string::npos);
    const MatchResult rmRes = match(w2, llOf(60, -220), llOf(10, -560), legacyParams());
    check("站点：删除后其它站点仍可正常匹配", rmRes.ok && !rmRes.candidates.empty() &&
              rmRes.hasBest() && rmRes.best()->busId == "B-02",
          rmRes.hasBest() ? rmRes.best()->busId : std::string("-"));
    check("站点：删除后线路重排（B-02 接驾 596 / 绕行 131 / 评分 427）",
          rmRes.hasBest() && jsRound(rmRes.best()->pickUpDistance) == 596 &&
              jsRound(rmRes.best()->detour) == 131 && jsRound(rmRes.best()->score) == 427,
          rmRes.hasBest() ? (std::to_string(jsRound(rmRes.best()->pickUpDistance)) + "/" +
                             std::to_string(jsRound(rmRes.best()->detour)) + "/" +
                             std::to_string(jsRound(rmRes.best()->score)))
                          : std::string("-"));
    check("站点：删除不存在的站点返回 false", !removeStation(w2, "s999"));
  }

  /* ======================= 路网距离（默认口径） ======================= */
  std::printf("\n—— 路网距离模式（接驾/绕行按实际道路）——\n");
  ScenarioDef rs1;
  rs1.title = "路网-场景1 顺路优先：图书馆附近 → 南门";
  rs1.pickup = llOf(60, 180);
  rs1.dest = llOf(10, -560);
  rs1.roadMode = true;

  {
    World w = createWorld();
    check("路网：路网构建成功", w.road.ok);
    check("路网：14 个节点 / 20 条边（三条环线相邻站段取并集）",
          w.road.n == 14 && w.road.edges.size() == 20,
          "节点=" + std::to_string(static_cast<long>(w.road.n)) + " 边=" +
              std::to_string(static_cast<long>(w.road.edges.size())));

    bool sym = true;
    bool diag = true;
    bool triangle = true;
    for (int i = 0; i < w.road.n; ++i) {
      for (int j = 0; j < w.road.n; ++j) {
        const double dij = w.road.distance(i, j);
        if (dij < 0) {
          sym = false;
          continue;
        }
        if (std::fabs(dij - w.road.distance(j, i)) > 1e-6) sym = false;
        if (i == j && std::fabs(dij) > 1e-9) diag = false;
        for (int k = 0; k < w.road.n; ++k) {
          const double via = w.road.distance(i, k) + w.road.distance(k, j);
          if (via >= 0 && dij > via + 1e-6) triangle = false;
        }
      }
    }
    check("路网：全源最短路矩阵对称、对角为 0、满足三角不等式", sym && diag && triangle);

    const int s3i = w.road.indexOf("s3");
    const int s12i = w.road.indexOf("s12");
    const double roadM = w.road.distance(s3i, s12i);
    const double straightM = haversine(llOf(120, 240), llOf(10, -560));
    check("路网：图书馆→南门走道路 973m，明显长于直线 807m",
          s3i >= 0 && s12i >= 0 && jsRound(roadM) == 973 && jsRound(straightM) == 807 &&
              roadM > straightM + 100,
          "道路=" + std::to_string(jsRound(roadM)) + "m 直线=" + std::to_string(jsRound(straightM)) + "m");

    const RoadPoint rp = locateRoadPoint(w.road, llOf(60, 180));
    check("路网：任意点吸附到最近路段（接入距离 73m）",
          rp.ok && !rp.isNode && rp.edge >= 0 && std::fabs(rp.access - 73.12) < 0.5,
          "access=" + std::to_string(jsRound(rp.access)) + "m edge=" + std::to_string(rp.edge));
    const RoadPoint rpNode = locateRoadPoint(w.road, llOf(120, 240));
    check("路网：站点坐标精确吸附到节点自身", rpNode.ok && rpNode.isNode && rpNode.access < 1e-6);

    bool pathOk = true;
    std::string pathDetail;
    const LL ups[] = {rs1.pickup, llOf(60, -220), llOf(100, 260)};
    const LL dps[] = {rs1.dest, llOf(260, 440), llOf(-520, -180)};
    for (int i = 0; i < 3; ++i) {
      const double d = roadDistance(w.road, ups[i], dps[i]);
      const std::vector<LL> pts = roadPath(w.road, ups[i], dps[i]);
      double len = 0;
      for (std::size_t k = 1; k < pts.size(); ++k) len += haversine(pts[k - 1], pts[k]);
      pathOk = pathOk && d > 0 && pts.size() >= 2 && std::fabs(len - d) <= 2.0;
      pathDetail += "场景" + std::to_string(i + 1) + "=" + std::to_string(jsRound(d)) + "m/" +
                    std::to_string(static_cast<long>(pts.size())) + "点 ";
    }
    check("路网：路径折线长度与最短路里程一致（≤2m）", pathOk, pathDetail);
  }

  const MatchResult rr1 = runScenario(rs1);
  {
    const char* expectedOrder[] = {"B-01", "A-01", "C-02"};
    const long expectedPickup[] = {56, 548, 627};
    const long expectedDetour[] = {111, 226, 1253};
    const long expectedScore[] = {-107, 479, 1395};
    bool okOrder = true;
    for (int i = 0; i < 3; ++i) {
      okOrder = okOrder && i < static_cast<int>(rr1.candidates.size()) &&
                rr1.candidates[i].busId == expectedOrder[i];
    }
    check("路网-场景1 前三名顺序 B-01 → A-01 → C-02", okOrder);
    bool ok = rr1.candidates.size() >= 3;
    for (int i = 0; i < 3 && ok; ++i) {
      const Candidate& c = rr1.candidates[i];
      ok = ok && jsRound(c.pickUpDistance) == expectedPickup[i] && jsRound(c.detour) == expectedDetour[i] &&
           jsRound(c.score) == expectedScore[i] && jsRound(c.walkDistance) == 85;
    }
    check("路网-场景1 接驾 56/548/627、绕行 111/226/1253、评分 -107/479/1395", ok);

    World wr = createWorld();
    bool detourOk = true;
    for (const Candidate& c : rr1.candidates) {
      const Bus* bus = nullptr;
      for (const Bus& b : wr.buses) {
        if (b.id == c.busId) bus = &b;
      }
      if (!bus) {
        detourOk = false;
        break;
      }
      const double base = roadDistance(wr.road, bus->pos, rs1.dest);
      const double expect = std::max(0.0, c.pickUpDistance + c.rideDistance - base);
      if (std::fabs(expect - c.detour) > 0.05) detourOk = false;
    }
    check("路网：绕行 = max(0, 接驾 + 行程里程 − 车辆直达里程)，逐车成立", detourOk);

    const Candidate* best = rr1.best();
    double rideLen = 0;
    if (best != nullptr) {
      for (std::size_t i = 1; i < best->ridePath.size(); ++i) {
        rideLen += haversine(best->ridePath[i - 1], best->ridePath[i]);
      }
    }
    check("路网：最佳方案带沿道路的行程折线，且折线长度≈行程里程",
          best != nullptr && best->ridePath.size() >= 3 && std::fabs(rideLen - best->rideDistance) <= 2.0,
          best != nullptr ? ("点数=" + std::to_string(static_cast<long>(best->ridePath.size())) + " 折线=" +
                             std::to_string(jsRound(rideLen)) + "m 里程=" +
                             std::to_string(jsRound(best->rideDistance)) + "m")
                          : std::string("-"));
    check("路网：同一场景绕行比直线口径明显增大（B-01 74m→111m）",
          !r1.candidates.empty() && !rr1.candidates.empty() &&
              jsRound(rr1.candidates[0].detour) > jsRound(r1.candidates[0].detour) + 20,
          rr1.candidates.empty() ? std::string("-")
                                 : "直线=" + std::to_string(jsRound(r1.candidates[0].detour)) + "m 路网=" +
                                       std::to_string(jsRound(rr1.candidates[0].detour)) + "m");
  }

  ScenarioDef rs2;
  rs2.title = "路网-场景2 满员不可接：食堂广场附近 → 实验楼";
  rs2.pickup = llOf(60, -220);
  rs2.dest = llOf(260, 440);
  rs2.roadMode = true;
  const MatchResult rr2 = runScenario(rs2);
  {
    int allowedCount = 0;
    for (const auto& c : rr2.candidates) {
      if (c.allowed) ++allowedCount;
    }
    check("路网-场景2 可接车辆只有 1 辆且为 B-02",
          allowedCount == 1 && rr2.hasBest() && rr2.best()->busId == "B-02");
    const Candidate* b2 = nullptr;
    const Candidate* b3 = nullptr;
    for (const auto& c : rr2.candidates) {
      if (c.busId == "B-02") b2 = &c;
      if (c.busId == "B-03") b3 = &c;
    }
    check("路网-场景2 B-02 接驾 744 / 绕行 1226 / 评分 1450",
          b2 != nullptr && jsRound(b2->pickUpDistance) == 744 && jsRound(b2->detour) == 1226 &&
              jsRound(b2->score) == 1450);
    check("路网-场景2 B-03 接驾仅 44m 但满员不可接",
          b3 != nullptr && jsRound(b3->pickUpDistance) == 44 && !b3->allowed && b3->status == "满员");
  }

  ScenarioDef rs3;
  rs3.title = "路网-场景3 不顺路但近可接：图书馆 → 学生公寓A区";
  rs3.pickup = llOf(100, 260);
  rs3.dest = llOf(-520, -180);
  rs3.roadMode = true;
  const MatchResult rr3 = runScenario(rs3);
  {
    const bool okOrder = rr3.candidates.size() >= 3 && rr3.candidates[0].busId == "A-01" &&
                         rr3.candidates[1].busId == "C-02" && rr3.candidates[2].busId == "B-01";
    check("路网-场景3 前三名顺序 A-01 → C-02 → B-01", okOrder);
    const Candidate* b1 = nullptr;
    for (const auto& c : rr3.candidates) {
      if (c.busId == "B-01") b1 = &c;
    }
    check("路网-场景3 B-01 接驾 56 / 绕行 0 / 夹角 62° / 评分 337",
          b1 != nullptr && jsRound(b1->pickUpDistance) == 56 && jsRound(b1->detour) == 0 &&
              jsRound(b1->dirAngle) == 62 && jsRound(b1->score) == 337);
    check("路网-场景3 B-01 判为「不顺路·近距可接」且推荐 A-01",
          b1 != nullptr && !b1->isOnRoute && rr3.hasBest() && rr3.best()->busId == "A-01");
  }

  ScenarioDef rs3b = rs3;
  rs3b.title = "路网-场景3 调参后（夹角阈值 60°→70°）";
  rs3b.hasPatch = true;
  rs3b.angleThreshold = 70;
  const MatchResult rr3b = runScenario(rs3b);
  {
    const bool okOrder = rr3b.candidates.size() >= 3 && rr3b.candidates[0].busId == "B-01" &&
                         rr3b.candidates[1].busId == "A-01" && rr3b.candidates[2].busId == "C-02";
    check("路网-场景3-调参 B-01 排名从第 3 跳到第 1", okOrder);
    const Candidate* b1 = nullptr;
    for (const auto& c : rr3b.candidates) {
      if (c.busId == "B-01") b1 = &c;
    }
    check("路网-场景3-调参 B-01 翻成「顺路推荐」，评分 337→-213",
          b1 != nullptr && b1->isOnRoute && jsRound(b1->score) == -213);
  }

  std::printf("\n================================================\n");
  if (gFails == 0) {
    std::printf("C++ 引擎回归：%d / %d 项通过\n", gChecks, gChecks);
  } else {
    std::printf("C++ 引擎回归：%d / %d 项通过，%d 项失败\n", gChecks - gFails, gChecks, gFails);
  }
  std::printf("================================================\n");
  return gFails == 0 ? 0 : 1;
}

}  // namespace

int main(int argc, char** argv) {
  SetConsoleOutputCP(CP_UTF8);
  if (argc >= 2 && std::strcmp(argv[1], "--json") == 0) {
    if (argc < 3) {
      std::fprintf(stderr, "用法: verify_cpp.exe --json <out.json>\n");
      return 2;
    }
    return runJson(argv[2]);
  }
  return runChecks();
}
