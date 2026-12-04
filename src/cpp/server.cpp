/* =====================================================================
 * 校园校车 C++ 调度服务
 * ---------------------------------------------------------------------
 * 职责：
 *   1) 托管 web/ 下的前端静态资源（index.html、app.js、vendor/…）
 *   2) 对外提供 JSON API：/api/state /api/tick /api/reset /api/match
 *      /api/nearby /api/station/add|update|remove /api/health
 *   3) 调度算法、车辆模拟、站点数据全部由 C++ 引擎（engine.cpp）计算，
 *      浏览器前端只做渲染与交互。
 *
 * 启动示例：
 *   campus-bus-server.exe --port 8765            # 启动服务并自动打开浏览器
 *   campus-bus-server.exe --port 8766 --no-browser
 *   campus-bus-server.exe --port 8765 --web-root .\web
 * ===================================================================== */
#include <winsock2.h>
#include <windows.h>
#include <shellapi.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

#include "engine.h"
#include "json.h"

using namespace cbus;

namespace {

const char* kVersion = "1.1.0";

World gWorld;
std::string gWebRoot;
std::string gHost = "127.0.0.1";
int gPort = 8765;

using Query = std::unordered_map<std::string, std::string>;

/* ---------------------------- 小工具 ---------------------------- */

std::string exeDir() {
  char buf[MAX_PATH];
  DWORD n = GetModuleFileNameA(nullptr, buf, MAX_PATH);
  if (n == 0) return ".";
  std::string p(buf, n);
  const std::size_t pos = p.find_last_of("\\/");
  return pos == std::string::npos ? "." : p.substr(0, pos);
}

bool fileExists(const std::string& p) {
  std::ifstream f(p, std::ios::binary);
  return f.good();
}

std::string readFileBinary(const std::string& path) {
  std::ifstream f(path, std::ios::binary);
  if (!f) return std::string();
  std::ostringstream ss;
  ss << f.rdbuf();
  return ss.str();
}

int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

std::string urlDecode(const std::string& s) {
  std::string out;
  out.reserve(s.size());
  for (std::size_t i = 0; i < s.size(); ++i) {
    const char c = s[i];
    if (c == '%' && i + 2 < s.size()) {
      const int hi = hexVal(s[i + 1]);
      const int lo = hexVal(s[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out += static_cast<char>(hi * 16 + lo);
        i += 2;
        continue;
      }
    }
    if (c == '+') {
      out += ' ';
      continue;
    }
    out += c;
  }
  return out;
}

Query parseQuery(const std::string& q) {
  Query out;
  std::size_t pos = 0;
  while (pos <= q.size()) {
    const std::size_t amp = q.find('&', pos);
    std::string pair = (amp == std::string::npos) ? q.substr(pos) : q.substr(pos, amp - pos);
    if (!pair.empty()) {
      const std::size_t eq = pair.find('=');
      if (eq == std::string::npos) {
        out[urlDecode(pair)] = "";
      } else {
        out[urlDecode(pair.substr(0, eq))] = urlDecode(pair.substr(eq + 1));
      }
    }
    if (amp == std::string::npos) break;
    pos = amp + 1;
  }
  return out;
}

bool hasKey(const Query& q, const std::string& k) { return q.find(k) != q.end(); }

std::string getStr(const Query& q, const std::string& k, const std::string& def = "") {
  auto it = q.find(k);
  return it == q.end() ? def : it->second;
}

double getNum(const Query& q, const std::string& k, double def) {
  auto it = q.find(k);
  if (it == q.end()) return def;
  char* end = nullptr;
  const double v = std::strtod(it->second.c_str(), &end);
  if (!std::isfinite(v)) return def;
  return v;
}

bool tryGetNum(const Query& q, const std::string& k, double& out) {
  auto it = q.find(k);
  if (it == q.end()) return false;
  char* end = nullptr;
  const double v = std::strtod(it->second.c_str(), &end);
  if (!std::isfinite(v)) return false;
  out = v;
  return true;
}

std::string httpResponse(int status, const std::string& contentType, const std::string& body,
                         const std::string& extraHeaders = "") {
  const char* reason = "OK";
  if (status == 400) reason = "Bad Request";
  else if (status == 404) reason = "Not Found";
  else if (status == 405) reason = "Method Not Allowed";
  else if (status == 500) reason = "Internal Server Error";

  std::string head;
  head.reserve(body.size() + 256);
  head += "HTTP/1.1 ";
  head += std::to_string(status);
  head += " ";
  head += reason;
  head += "\r\nContent-Type: ";
  head += contentType;
  head += "\r\nContent-Length: ";
  head += std::to_string(body.size());
  head += "\r\nConnection: close\r\nCache-Control: no-store\r\n";
  if (!extraHeaders.empty()) head += extraHeaders;
  head += "\r\n";
  return head + body;
}

/* ---------------------------- JSON 输出 ---------------------------- */

std::string stationJson(const Station& st) {
  std::string s = "{\"id\":" + jstr(st.id) + ",\"name\":" + jstr(st.name) + ",\"latlng\":{\"lat\":" +
                  jnum(st.latlng.lat) + ",\"lng\":" + jnum(st.latlng.lng) + "},\"custom\":" +
                  jbool(st.custom) + "}";
  return s;
}

std::string stationsJson(const World& w) {
  std::string s = "[";
  for (std::size_t i = 0; i < w.stations.size(); ++i) {
    if (i) s += ",";
    s += stationJson(w.stations[i]);
  }
  s += "]";
  return s;
}

std::string busJson(const Bus& b) {
  std::string s = "{\"id\":" + jstr(b.id) + ",\"name\":" + jstr(b.name) + ",\"color\":" + jstr(b.color) +
                  ",\"routeKey\":" + jstr(b.routeKey) + ",\"capacity\":" + jint(b.capacity) +
                  ",\"passengers\":" + jint(b.passengers) + ",\"speed\":" + jnum(b.speed) +
                  ",\"startS\":" + jnum(b.startS) + ",\"s\":" + jnum(b.s) + ",\"pos\":{\"lat\":" +
                  jnum(b.pos.lat) + ",\"lng\":" + jnum(b.pos.lng) + "},\"heading\":" + jnum(b.heading) +
                  ",\"routeIds\":[";
  for (std::size_t i = 0; i < b.routeIds.size(); ++i) {
    if (i) s += ",";
    s += jstr(b.routeIds[i]);
  }
  s += "]}";
  return s;
}

std::string busesJson(const World& w) {
  std::string s = "[";
  for (std::size_t i = 0; i < w.buses.size(); ++i) {
    if (i) s += ",";
    s += busJson(w.buses[i]);
  }
  s += "]";
  return s;
}

std::string candidateJson(const Candidate& c) {
  std::string s = "{";
  s += "\"busId\":" + jstr(c.busId);
  s += ",\"busName\":" + jstr(c.busName);
  s += ",\"color\":" + jstr(c.color);
  s += ",\"passengers\":" + jint(c.passengers);
  s += ",\"capacity\":" + jint(c.capacity);
  s += ",\"status\":" + jstr(c.status);
  s += ",\"station\":" + stationJson(c.station);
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
  s += ",\"rideDistance\":" + jnum(c.rideDistance);
  s += ",\"reasons\":[";
  for (std::size_t i = 0; i < c.reasons.size(); ++i) {
    if (i) s += ",";
    s += jstr(c.reasons[i]);
  }
  s += "],\"reasonShort\":" + jstr(c.reasonShort);
  s += ",\"path\":[";
  for (std::size_t i = 0; i < c.path.size(); ++i) {
    if (i) s += ",";
    s += "{\"lat\":" + jnum(c.path[i].lat) + ",\"lng\":" + jnum(c.path[i].lng) + "}";
  }
  s += "],\"ridePath\":[";
  for (std::size_t i = 0; i < c.ridePath.size(); ++i) {
    if (i) s += ",";
    s += "{\"lat\":" + jnum(c.ridePath[i].lat) + ",\"lng\":" + jnum(c.ridePath[i].lng) + "}";
  }
  s += "]}";
  return s;
}

std::string matchJson(const MatchResult& r, const Params& p) {
  std::string s = "{";
  s += "\"ok\":" + jbool(r.ok);
  s += ",\"message\":" + jstr(r.message);
  s += ",\"params\":" + paramsJson(p);
  s += ",\"pickupStations\":[";
  for (std::size_t i = 0; i < r.pickupStations.size(); ++i) {
    if (i) s += ",";
    s += "{\"station\":" + stationJson(r.pickupStations[i].station) +
         ",\"walk\":" + jnum(r.pickupStations[i].walk) + "}";
  }
  s += "],\"candidates\":[";
  for (std::size_t i = 0; i < r.candidates.size(); ++i) {
    if (i) s += ",";
    s += candidateJson(r.candidates[i]);
  }
  s += "],\"best\":";
  if (r.hasBest()) {
    s += candidateJson(*r.best());
  } else {
    s += "null";
  }
  s += "}";
  return s;
}

/* 校园路网（供前端画道路图层 + 与引擎同口径展示） */
std::string roadsJson(const World& w) {
  std::string s = "{\"ok\":" + jbool(w.road.ok);
  s += ",\"nodes\":[";
  for (std::size_t i = 0; i < w.road.nodes.size(); ++i) {
    if (i) s += ",";
    const RoadNode& n = w.road.nodes[i];
    s += "{\"stationId\":" + jstr(n.stationId) + ",\"lat\":" + jnum(n.latlng.lat) +
         ",\"lng\":" + jnum(n.latlng.lng) + "}";
  }
  s += "],\"edges\":[";
  for (std::size_t i = 0; i < w.road.edges.size(); ++i) {
    if (i) s += ",";
    const RoadEdge& e = w.road.edges[i];
    s += "{\"a\":" + jint(e.a) + ",\"b\":" + jint(e.b) + ",\"len\":" + jnum(e.len) + "}";
  }
  s += "]}";
  return s;
}

std::string worldJson(const World& w) {
  std::string s = "{";
  s += "\"name\":" + jstr(campusName());
  s += ",\"center\":{\"lat\":" + jnum(CENTER.lat) + ",\"lng\":" + jnum(CENTER.lng) + "}";
  s += ",\"defaultParams\":" + paramsJson(defaultParams());
  s += ",\"stations\":" + stationsJson(w);
  s += ",\"buses\":" + busesJson(w);
  s += ",\"customSeq\":" + jint(w.customSeq);
  s += ",\"roads\":" + roadsJson(w);
  s += "}";
  return s;
}

/* ---------------------------- API 处理 ---------------------------- */

struct HttpReply {
  int status = 200;
  std::string contentType = "application/json; charset=utf-8";
  std::string body;
};

HttpReply jsonReply(const std::string& body) {
  HttpReply r;
  r.status = 200;
  r.contentType = "application/json; charset=utf-8";
  r.body = body;
  return r;
}

HttpReply badRequest(const std::string& msg) {
  HttpReply r;
  r.status = 400;
  r.body = "{\"ok\":false,\"error\":" + jstr(msg) + "}";
  return r;
}

Params paramsFromQuery(const Query& q) {
  Params p = defaultParams();
  double v = 0;
  if (tryGetNum(q, "walkRadius", v)) p.walkRadius = v;
  if (tryGetNum(q, "maxPickupDistance", v)) p.maxPickupDistance = v;
  if (tryGetNum(q, "angleThreshold", v)) p.angleThreshold = v;
  if (tryGetNum(q, "nearDestRadius", v)) p.nearDestRadius = v;
  if (tryGetNum(q, "nearPickupDistance", v)) p.nearPickupDistance = v;
  if (tryGetNum(q, "maxDetour", v)) p.maxDetour = v;
  if (tryGetNum(q, "pickUpWeight", v)) p.pickUpWeight = v;
  if (tryGetNum(q, "detourWeight", v)) p.detourWeight = v;
  if (tryGetNum(q, "walkWeight", v)) p.walkWeight = v;
  if (tryGetNum(q, "onRouteBonus", v)) p.onRouteBonus = v;
  if (tryGetNum(q, "offRoutePenalty", v)) p.offRoutePenalty = v;
  if (tryGetNum(q, "loadPenalty", v)) p.loadPenalty = v;
  if (tryGetNum(q, "busSpeed", v)) p.busSpeed = v;
  if (tryGetNum(q, "walkSpeed", v)) p.walkSpeed = v;
  if (tryGetNum(q, "offRouteExtra", v)) p.offRouteExtra = v;
  if (tryGetNum(q, "distanceMode", v)) p.distanceMode = (v > 0.5) ? 1 : 0;
  return p;
}

bool readPickupDest(const Query& q, LL& pickup, LL& dest) {
  bool ok = true;
  ok &= tryGetNum(q, "pickupLat", pickup.lat);
  ok &= tryGetNum(q, "pickupLng", pickup.lng);
  ok &= tryGetNum(q, "destLat", dest.lat);
  ok &= tryGetNum(q, "destLng", dest.lng);
  return ok;
}

HttpReply handleApi(const std::string& path, const Query& q) {
  /* ---- 健康检查 ---- */
  if (path == "/api/health") {
    return jsonReply("{\"ok\":true,\"engine\":\"c++\",\"version\":" + jstr(kVersion) + "}");
  }

  /* ---- 初始/完整世界状态 ---- */
  if (path == "/api/state") {
    return jsonReply(worldJson(gWorld));
  }

  /* ---- 车辆模拟推进 ---- */
  if (path == "/api/tick") {
    double dt = getNum(q, "dt", 2.0);
    if (!(dt > 0)) dt = 2.0;
    if (dt > 120) dt = 120;
    tick(gWorld, dt);
    return jsonReply("{\"buses\":" + busesJson(gWorld) + "}");
  }

  /* ---- 重置模拟 ---- */
  if (path == "/api/reset") {
    resetWorld(gWorld);
    return jsonReply(worldJson(gWorld));
  }

  /* ---- 步行圈内站点（露台用：路网模式下按道路里程） ---- */
  if (path == "/api/nearby") {
    double lat = 0, lng = 0, radius = defaultParams().walkRadius;
    if (!tryGetNum(q, "lat", lat) || !tryGetNum(q, "lng", lng)) {
      return badRequest("缺少 lat/lng 参数");
    }
    tryGetNum(q, "radius", radius);
    double modeV = 1;
    tryGetNum(q, "distanceMode", modeV);  // 允许显式传 0 走直线口径，方便与旧版对照
    const bool road = modeV > 0.5 && gWorld.road.ok;
    LL pickup;
    pickup.lat = lat;
    pickup.lng = lng;
    std::string out = "{\"stations\":[";
    bool first = true;
    for (const auto& st : gWorld.stations) {
      double d = haversine(pickup, st.latlng);
      if (road) {
        const double rd = roadDistance(gWorld.road, pickup, st.latlng);
        if (rd >= 0) d = rd;
      }
      if (d > radius) continue;
      if (!first) out += ",";
      first = false;
      out += "{\"id\":" + jstr(st.id) + ",\"name\":" + jstr(st.name) + ",\"latlng\":{\"lat\":" +
             jnum(st.latlng.lat) + ",\"lng\":" + jnum(st.latlng.lng) + "},\"dist\":" + jnum(d) + "}";
    }
    out += "]}";
    return jsonReply(out);
  }

  /* ---- 匹配 ---- */
  if (path == "/api/match") {
    LL pickup, dest;
    if (!readPickupDest(q, pickup, dest)) {
      return badRequest("缺少 pickupLat/pickupLng/destLat/destLng 参数");
    }
    const Params p = paramsFromQuery(q);
    const MatchResult r = match(gWorld, pickup, dest, p);
    return jsonReply(matchJson(r, p));
  }

  /* ---- 开发者：新增站点 ---- */
  if (path == "/api/station/add") {
    double lat = 0, lng = 0;
    if (!tryGetNum(q, "lat", lat) || !tryGetNum(q, "lng", lng)) {
      return badRequest("缺少 lat/lng 参数");
    }
    LL p;
    p.lat = lat;
    p.lng = lng;
    addStation(gWorld, getStr(q, "name"), p);
    return jsonReply(worldJson(gWorld));
  }

  /* ---- 开发者：修改站点（改名 / 移动） ---- */
  if (path == "/api/station/update") {
    const std::string id = getStr(q, "id");
    if (id.empty()) return badRequest("缺少 id 参数");
    const bool hasName = hasKey(q, "name");
    const bool hasLatLng = hasKey(q, "lat") && hasKey(q, "lng");
    LL p;
    if (hasLatLng) {
      if (!tryGetNum(q, "lat", p.lat) || !tryGetNum(q, "lng", p.lng)) {
        return badRequest("lat/lng 参数不合法");
      }
    }
    if (!updateStation(gWorld, id, getStr(q, "name"), p, hasName, hasLatLng)) {
      return badRequest("站点不存在：" + id);
    }
    return jsonReply(worldJson(gWorld));
  }

  /* ---- 开发者：删除站点 ---- */
  if (path == "/api/station/remove") {
    const std::string id = getStr(q, "id");
    if (id.empty()) return badRequest("缺少 id 参数");
    if (!removeStation(gWorld, id)) return badRequest("站点不存在：" + id);
    return jsonReply(worldJson(gWorld));
  }

  return HttpReply{404, "application/json; charset=utf-8",
                   "{\"ok\":false,\"error\":\"未知接口：\"}"};
}

/* ---------------------------- 静态文件 ---------------------------- */

std::string contentTypeOf(const std::string& path) {
  auto endsWith = [&](const char* suf) {
    const std::size_t n = std::strlen(suf);
    return path.size() >= n && path.compare(path.size() - n, n, suf) == 0;
  };
  if (endsWith(".html") || endsWith(".htm")) return "text/html; charset=utf-8";
  if (endsWith(".js") || endsWith(".mjs")) return "application/javascript; charset=utf-8";
  if (endsWith(".css")) return "text/css; charset=utf-8";
  if (endsWith(".json")) return "application/json; charset=utf-8";
  if (endsWith(".png")) return "image/png";
  if (endsWith(".jpg") || endsWith(".jpeg")) return "image/jpeg";
  if (endsWith(".gif")) return "image/gif";
  if (endsWith(".svg")) return "image/svg+xml";
  if (endsWith(".ico")) return "image/x-icon";
  if (endsWith(".woff")) return "font/woff";
  if (endsWith(".woff2")) return "font/woff2";
  if (endsWith(".ttf")) return "font/ttf";
  if (endsWith(".txt") || endsWith(".md")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

HttpReply serveStatic(const std::string& rawPath) {
  std::string rel = rawPath;
  if (rel.empty() || rel == "/") rel = "/index.html";
  if (rel.find("..") != std::string::npos) return HttpReply{400, "text/plain; charset=utf-8", "Bad path"};
  std::string fsPath = gWebRoot + rel;
  std::replace(fsPath.begin(), fsPath.end(), '/', '\\');

  if (!fileExists(fsPath)) return HttpReply{404, "text/plain; charset=utf-8", "404 Not Found: " + rawPath};
  HttpReply r;
  r.status = 200;
  r.contentType = contentTypeOf(rel);
  r.body = readFileBinary(fsPath);
  return r;
}

/* ---------------------------- HTTP 服务 ---------------------------- */

bool sendAll(SOCKET s, const std::string& data) {
  std::size_t sent = 0;
  while (sent < data.size()) {
    const int n = ::send(s, data.data() + sent, static_cast<int>(data.size() - sent), 0);
    if (n <= 0) return false;
    sent += static_cast<std::size_t>(n);
  }
  return true;
}

void handleClient(SOCKET client) {
  std::string request;
  request.reserve(2048);
  char buf[4096];
  while (request.find("\r\n\r\n") == std::string::npos) {
    const int n = ::recv(client, buf, sizeof(buf), 0);
    if (n <= 0) return;
    request.append(buf, static_cast<std::size_t>(n));
    if (request.size() > 64 * 1024) return;
  }

  // 解析请求行
  const std::size_t lineEnd = request.find("\r\n");
  if (lineEnd == std::string::npos) return;
  const std::string line = request.substr(0, lineEnd);
  const std::size_t sp1 = line.find(' ');
  const std::size_t sp2 = line.find(' ', sp1 + 1);
  if (sp1 == std::string::npos || sp2 == std::string::npos) return;
  const std::string method = line.substr(0, sp1);
  const std::string target = line.substr(sp1 + 1, sp2 - sp1 - 1);

  std::string path = target;
  std::string queryStr;
  const std::size_t qpos = target.find('?');
  if (qpos != std::string::npos) {
    path = target.substr(0, qpos);
    queryStr = target.substr(qpos + 1);
  }

  if (method != "GET") {
    sendAll(client, httpResponse(405, "text/plain; charset=utf-8", "Method Not Allowed"));
    return;
  }

  HttpReply reply;
  try {
    if (path.compare(0, 5, "/api/") == 0) {
      reply = handleApi(path, parseQuery(queryStr));
    } else {
      reply = serveStatic(path);
    }
  } catch (const std::exception& e) {
    reply = HttpReply{500, "application/json; charset=utf-8",
                      std::string("{\"ok\":false,\"error\":") + jstr(e.what()) + "}"};
  } catch (...) {
    reply = HttpReply{500, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"internal error\"}"};
  }

  sendAll(client, httpResponse(reply.status, reply.contentType, reply.body,
                               "Access-Control-Allow-Origin: *\r\n"));
}

/* ---------------------------- 入口 ---------------------------- */

void printUsage(const char* exe) {
  std::cout << "Campus Bus C++ scheduler server v" << kVersion << "\n"
            << "用法: " << exe
            << " [--port N] [--host 127.0.0.1] [--web-root DIR] [--data FILE] [--no-browser]\n"
            << "  --port N      监听端口（默认 8765）\n"
            << "  --web-root    前端静态资源目录（默认自动探测 ./web 或 ../web）\n"
            << "  --data FILE   真实校区数据文件（JSON：中心/站点/环线/车辆；不给则用默认演示种子）\n"
            << "  --no-browser  启动后不自动打开浏览器\n";
}

std::string detectWebRoot(const std::string& cliValue) {
  if (!cliValue.empty()) return cliValue;
  const std::string base = exeDir();
  const std::vector<std::string> candidates = {
      base + "\\web",
      base + "\\..\\web",
      base + "\\..\\..\\web",
  };
  for (const auto& c : candidates) {
    if (fileExists(c + "\\index.html")) return c;
  }
  return base + "\\web";
}

void openBrowser(const std::string& url) {
  ShellExecuteA(nullptr, "open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

}  // namespace

int main(int argc, char** argv) {
  SetConsoleOutputCP(CP_UTF8);

  std::string webRootArg;
  std::string dataFileArg;
  bool openBrowserFlag = true;

  for (int i = 1; i < argc; ++i) {
    const std::string a = argv[i];
    if (a == "--port" && i + 1 < argc) {
      gPort = std::atoi(argv[++i]);
    } else if (a == "--host" && i + 1 < argc) {
      gHost = argv[++i];
    } else if (a == "--web-root" && i + 1 < argc) {
      webRootArg = argv[++i];
    } else if (a == "--data" && i + 1 < argc) {
      dataFileArg = argv[++i];
    } else if (a == "--no-browser") {
      openBrowserFlag = false;
    } else if (a == "--help" || a == "-h") {
      printUsage(argv[0]);
      return 0;
    } else if (a == "--version") {
      std::cout << kVersion << "\n";
      return 0;
    } else {
      std::cerr << "未知参数: " << a << "\n";
      printUsage(argv[0]);
      return 1;
    }
  }
  if (gPort <= 0 || gPort > 65535) {
    std::cerr << "端口不合法: " << gPort << "\n";
    return 1;
  }

  gWebRoot = detectWebRoot(webRootArg);
  if (!fileExists(gWebRoot + "\\index.html")) {
    std::cerr << "找不到前端目录（缺少 index.html）: " << gWebRoot << "\n"
              << "请用 --web-root 指定 web 目录。\n";
    return 1;
  }

  /* ---- 加载真实校区数据（可选，--data） ---- */
  if (!dataFileArg.empty()) {
    std::string err;
    if (!loadCampusDef(dataFileArg, err)) {
      std::cerr << "加载校区数据失败: " << err << "\n";
      return 1;
    }
  }

  /* ---- 初始化引擎 ---- */
  gWorld = createWorld();

  /* ---- 初始化 WinSock ---- */
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    std::cerr << "WSAStartup 失败\n";
    return 1;
  }

  SOCKET server = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (server == INVALID_SOCKET) {
    std::cerr << "创建 socket 失败: " << WSAGetLastError() << "\n";
    WSACleanup();
    return 1;
  }
  int yes = 1;
  setsockopt(server, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&yes), sizeof(yes));

  sockaddr_in addr;
  std::memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<u_short>(gPort));
  addr.sin_addr.s_addr = inet_addr(gHost.c_str());
  if (addr.sin_addr.s_addr == INADDR_NONE) {
    std::cerr << "host 不合法: " << gHost << "\n";
    closesocket(server);
    WSACleanup();
    return 1;
  }
  if (bind(server, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
    std::cerr << "端口被占用或无法绑定 " << gHost << ":" << gPort
              << "（错误码 " << WSAGetLastError() << "），请换一个 --port\n";
    closesocket(server);
    WSACleanup();
    return 1;
  }
  if (listen(server, 16) == SOCKET_ERROR) {
    std::cerr << "listen 失败: " << WSAGetLastError() << "\n";
    closesocket(server);
    WSACleanup();
    return 1;
  }

  const std::string url = "http://" + gHost + ":" + std::to_string(gPort) + "/";
  std::cout << "Campus Bus C++ scheduler server v" << kVersion << "\n"
            << "campus  : " << campusName() << " (" << gWorld.stations.size() << " stations)\n"
            << "engine  : C++ (" << gWorld.buses.size() << " buses, " << gWorld.stations.size()
            << " stations)\n"
            << "web root: " << gWebRoot << "\n"
            << "listening: " << url << "\n"
            << "press Ctrl+C to stop\n"
            << std::flush;

  if (openBrowserFlag) {
    if (gHost == "0.0.0.0") {
      openBrowser("http://127.0.0.1:" + std::to_string(gPort) + "/");
    } else {
      openBrowser(url);
    }
  }

  /* ---- 主循环：单线程顺序处理（本地演示足够） ---- */
  while (true) {
    SOCKET client = ::accept(server, nullptr, nullptr);
    if (client == INVALID_SOCKET) {
      const int err = WSAGetLastError();
      if (err == WSAEINTR) continue;
      std::cerr << "accept 失败: " << err << "\n";
      break;
    }
    handleClient(client);
    closesocket(client);
  }

  closesocket(server);
  WSACleanup();
  return 0;
}
