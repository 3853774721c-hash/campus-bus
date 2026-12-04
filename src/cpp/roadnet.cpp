/* =====================================================================
 * cpp/roadnet.cpp —— 校园路网：建图 + 全源最短路 + 任意点吸附 + 路径还原
 * ---------------------------------------------------------------------
 * 路网 = 三条校车环线的相邻站段并集（无向图）：
 *   - 节点：出现在线路上的站点（默认 14 个）
 *   - 边  ：相邻站点之间的直线路段，长度 = 两端 haversine 距离
 *   - 三条环线共用站点，因此图天然连通；并集同时保留各环线的"弦"，
 *     绕行差异就是这些弦产生的真实差别（不再是两点直线）。
 * 任意起点/终点先吸附到最近路段，再在图上求最短路（Floyd-Warshall，
 * 节点很少，一次性全源最短路足够；路径用 next 矩阵还原）。
 * ===================================================================== */
#include "engine.h"

#include <algorithm>
#include <cmath>
#include <cstddef>

namespace cbus {
namespace {

constexpr double kInf = 1e18;
/** 认为"点就落在站点上"的距离阈值（米） */
constexpr double kNodeSnapRadius = 1.0;
/** 折线相邻点去重阈值（米） */
constexpr double kSamePoint = 0.3;

void toEastNorth(LL p, double& e, double& n) {
  e = (p.lng - CENTER.lng) * M_LNG;
  n = (p.lat - CENTER.lat) * M_LAT;
}

LL lerpP(LL a, LL b, double t) {
  LL r;
  r.lat = a.lat + (b.lat - a.lat) * t;
  r.lng = a.lng + (b.lng - a.lng) * t;
  return r;
}

bool samePoint(LL a, LL b) { return haversine(a, b) <= kSamePoint; }

void pushPoint(std::vector<LL>& out, LL p) {
  if (out.empty() || !samePoint(out.back(), p)) out.push_back(p);
}

/** 点 p 到路段 e 的最近点（在东/北米平面内做投影，再把比例映射回经纬度插值） */
struct SnapToEdge {
  LL proj;
  double t = 0;
  double access = 0;
};

SnapToEdge snapToEdge(const RoadNet& net, const RoadEdge& e, LL p) {
  double ae = 0, an = 0, be = 0, bn = 0, pe = 0, pn = 0;
  toEastNorth(net.nodes[static_cast<std::size_t>(e.a)].latlng, ae, an);
  toEastNorth(net.nodes[static_cast<std::size_t>(e.b)].latlng, be, bn);
  toEastNorth(p, pe, pn);
  const double abe = be - ae;
  const double abn = bn - an;
  const double ab2 = abe * abe + abn * abn;
  double t = 0;
  if (ab2 > 1e-9) t = ((pe - ae) * abe + (pn - an) * abn) / ab2;
  t = std::min(1.0, std::max(0.0, t));
  SnapToEdge r;
  r.proj = lerpP(net.nodes[static_cast<std::size_t>(e.a)].latlng,
                 net.nodes[static_cast<std::size_t>(e.b)].latlng, t);
  r.t = t;
  r.access = haversine(p, r.proj);
  return r;
}

/** 从吸附点出发、走到某个站点节点的候选：(节点, 沿边距离 + 接入距离) */
struct Attach {
  int node = -1;
  double cost = 0;
};

void collectAttachments(const RoadNet& net, const RoadPoint& rp, std::vector<Attach>& out) {
  out.clear();
  if (!rp.ok) return;
  if (rp.isNode) {
    out.push_back(Attach{rp.node, 0.0});
    return;
  }
  const RoadEdge& e = net.edges[static_cast<std::size_t>(rp.edge)];
  // 路段内部点 → 两个端点各一个候选；t 恰为 0/1 时代价自然为 0
  out.push_back(Attach{e.a, rp.t * e.len});
  out.push_back(Attach{e.b, (1.0 - rp.t) * e.len});
}

/** 两点之间最优「接入 + 最短路 + 接入」组合；返回 kInf 表示不可达 */
double compose(const RoadNet& net, const RoadPoint& a, const RoadPoint& b, int& nodeA, int& nodeB) {
  nodeA = -1;
  nodeB = -1;
  std::vector<Attach> ca;
  std::vector<Attach> cb;
  collectAttachments(net, a, ca);
  collectAttachments(net, b, cb);

  double best = kInf;
  // 1) 两点落在同一条路段内部：直接沿这条边
  if (!a.isNode && !b.isNode && a.edge == b.edge) {
    best = a.access + std::fabs(a.t - b.t) * net.edges[static_cast<std::size_t>(a.edge)].len + b.access;
  }
  // 2) 走站点最短路
  for (const Attach& x : ca) {
    const std::size_t row = static_cast<std::size_t>(x.node) * static_cast<std::size_t>(net.n);
    for (const Attach& y : cb) {
      const double d = net.dist[row + static_cast<std::size_t>(y.node)];
      if (d >= kInf) continue;
      const double total = a.access + x.cost + d + y.cost + b.access;
      if (total < best) {
        best = total;
        nodeA = x.node;
        nodeB = y.node;
      }
    }
  }
  return best;
}

}  // namespace

/* ------------------------- RoadNet 基本方法 ------------------------- */

int RoadNet::indexOf(const std::string& stationId) const {
  const auto it = nodeOf.find(stationId);
  return it == nodeOf.end() ? -1 : it->second;
}

double RoadNet::distance(int i, int j) const {
  if (i < 0 || j < 0 || n <= 0) return -1;
  const double d = dist[static_cast<std::size_t>(i) * static_cast<std::size_t>(n) + static_cast<std::size_t>(j)];
  return d >= kInf ? -1 : d;
}

/* --------------------------- 建图 --------------------------- */

void buildRoadNet(RoadNet& net, const World& world) {
  net = RoadNet{};

  // 1) 节点：出现在任一车辆线路上的站点（保持稳定顺序）
  for (const Bus& bus : world.buses) {
    for (const std::string& id : bus.routeIds) {
      if (net.nodeOf.count(id) != 0) continue;
      const auto it = world.stationIndex.find(id);
      if (it == world.stationIndex.end()) continue;
      const Station& st = world.stations[it->second];
      net.nodeOf[id] = static_cast<int>(net.nodes.size());
      net.nodes.push_back(RoadNode{id, st.latlng});
    }
  }
  net.n = static_cast<int>(net.nodes.size());
  if (net.n < 2) return;

  // 2) 边：三条环线的相邻站段取并集（无向、去重；同一对站点只保留更短的长度）
  auto addEdge = [&](int a, int b) {
    if (a == b) return;
    const double len = haversine(net.nodes[static_cast<std::size_t>(a)].latlng,
                                net.nodes[static_cast<std::size_t>(b)].latlng);
    for (RoadEdge& e : net.edges) {
      if ((e.a == a && e.b == b) || (e.a == b && e.b == a)) {
        e.len = std::min(e.len, len);
        return;
      }
    }
    RoadEdge e;
    e.a = a;
    e.b = b;
    e.len = len;
    net.edges.push_back(e);
  };
  for (const Bus& bus : world.buses) {
    const std::vector<std::string>& ids = bus.routeIds;
    if (ids.size() < 2) continue;
    for (std::size_t k = 0; k < ids.size(); ++k) {
      const int a = net.indexOf(ids[k]);
      const int b = net.indexOf(ids[(k + 1) % ids.size()]);
      if (a >= 0 && b >= 0) addEdge(a, b);
    }
  }
  if (net.edges.empty()) return;

  // 3) 邻接表 + Floyd-Warshall 全源最短路（含 next 矩阵用于还原路径）
  net.adj.assign(static_cast<std::size_t>(net.n), {});
  net.dist.assign(static_cast<std::size_t>(net.n) * static_cast<std::size_t>(net.n), kInf);
  net.next.assign(static_cast<std::size_t>(net.n) * static_cast<std::size_t>(net.n), -1);
  for (int i = 0; i < net.n; ++i) {
    net.dist[static_cast<std::size_t>(i) * static_cast<std::size_t>(net.n) + static_cast<std::size_t>(i)] = 0;
    net.next[static_cast<std::size_t>(i) * static_cast<std::size_t>(net.n) + static_cast<std::size_t>(i)] = i;
  }
  for (const RoadEdge& e : net.edges) {
    const std::size_t ab = static_cast<std::size_t>(e.a) * static_cast<std::size_t>(net.n) + static_cast<std::size_t>(e.b);
    const std::size_t ba = static_cast<std::size_t>(e.b) * static_cast<std::size_t>(net.n) + static_cast<std::size_t>(e.a);
    if (e.len < net.dist[ab]) {
      net.dist[ab] = e.len;
      net.dist[ba] = e.len;
      net.next[ab] = e.b;
      net.next[ba] = e.a;
    }
    net.adj[static_cast<std::size_t>(e.a)].push_back(std::pair<int, double>(e.b, e.len));
    net.adj[static_cast<std::size_t>(e.b)].push_back(std::pair<int, double>(e.a, e.len));
  }
  const double inf = kInf;
  for (int k = 0; k < net.n; ++k) {
    const std::size_t kk = static_cast<std::size_t>(k) * static_cast<std::size_t>(net.n);
    for (int i = 0; i < net.n; ++i) {
      const std::size_t ik = static_cast<std::size_t>(i) * static_cast<std::size_t>(net.n) + static_cast<std::size_t>(k);
      const double dik = net.dist[ik];
      if (dik >= inf) continue;
      const std::size_t ii = static_cast<std::size_t>(i) * static_cast<std::size_t>(net.n);
      for (int j = 0; j < net.n; ++j) {
        const double dkj = net.dist[kk + static_cast<std::size_t>(j)];
        if (dkj >= inf) continue;
        const double via = dik + dkj;
        const std::size_t ij = ii + static_cast<std::size_t>(j);
        if (via < net.dist[ij] - 1e-9) {
          net.dist[ij] = via;
          net.next[ij] = net.next[ik];
        }
      }
    }
  }
  net.ok = true;
}

/* ------------------------ 任意点吸附 ------------------------ */

RoadPoint locateRoadPoint(const RoadNet& net, LL p) {
  RoadPoint rp;
  if (!net.ok || net.edges.empty()) return rp;

  // 1) 先看是不是就在某个站点节点上
  double bestNode = kInf;
  int nodeIdx = -1;
  for (int i = 0; i < net.n; ++i) {
    const double d = haversine(p, net.nodes[static_cast<std::size_t>(i)].latlng);
    if (d < bestNode) {
      bestNode = d;
      nodeIdx = i;
    }
  }
  if (nodeIdx >= 0 && bestNode <= kNodeSnapRadius) {
    rp.ok = true;
    rp.isNode = true;
    rp.node = nodeIdx;
    rp.proj = net.nodes[static_cast<std::size_t>(nodeIdx)].latlng;
    rp.access = bestNode;
    return rp;
  }

  // 2) 投影到最近路段
  double bestAccess = kInf;
  int edgeIdx = -1;
  double bestT = 0;
  LL bestProj{};
  for (int ei = 0; ei < static_cast<int>(net.edges.size()); ++ei) {
    const SnapToEdge s = snapToEdge(net, net.edges[static_cast<std::size_t>(ei)], p);
    if (s.access < bestAccess - 1e-9) {
      bestAccess = s.access;
      edgeIdx = ei;
      bestT = s.t;
      bestProj = s.proj;
    }
  }
  if (edgeIdx < 0) return rp;
  rp.ok = true;
  rp.edge = edgeIdx;
  rp.t = bestT;
  rp.proj = bestProj;
  rp.access = bestAccess;
  return rp;
}

/* --------------------- 路网距离 / 路径 --------------------- */

double roadDistance(const RoadNet& net, LL a, LL b) {
  if (!net.ok) return -1;
  const RoadPoint pa = locateRoadPoint(net, a);
  const RoadPoint pb = locateRoadPoint(net, b);
  if (!pa.ok || !pb.ok) return -1;
  int nodeA = -1;
  int nodeB = -1;
  const double d = compose(net, pa, pb, nodeA, nodeB);
  return d >= kInf ? -1 : d;
}

std::vector<LL> roadPath(const RoadNet& net, LL a, LL b) {
  std::vector<LL> out;
  if (!net.ok) return out;
  const RoadPoint pa = locateRoadPoint(net, a);
  const RoadPoint pb = locateRoadPoint(net, b);
  if (!pa.ok || !pb.ok) return out;

  std::vector<Attach> ca;
  std::vector<Attach> cb;
  collectAttachments(net, pa, ca);
  collectAttachments(net, pb, cb);

  // 重新找最优组合，同时记录是否"同一条路段直接走"
  double best = kInf;
  bool direct = false;
  int nodeA = -1;
  int nodeB = -1;
  if (!pa.isNode && !pb.isNode && pa.edge == pb.edge) {
    const double d = pa.access + std::fabs(pa.t - pb.t) * net.edges[static_cast<std::size_t>(pa.edge)].len + pb.access;
    best = d;
    direct = true;
  }
  for (const Attach& x : ca) {
    const std::size_t row = static_cast<std::size_t>(x.node) * static_cast<std::size_t>(net.n);
    for (const Attach& y : cb) {
      const double d = net.dist[row + static_cast<std::size_t>(y.node)];
      if (d >= kInf) continue;
      const double total = pa.access + x.cost + d + y.cost + pb.access;
      if (total + 1e-9 < best) {
        best = total;
        direct = false;
        nodeA = x.node;
        nodeB = y.node;
      }
    }
  }
  if (best >= kInf) return out;

  pushPoint(out, a);
  if (direct) {
    pushPoint(out, pa.proj);
    pushPoint(out, pb.proj);
    pushPoint(out, b);
    return out;
  }

  pushPoint(out, pa.proj);
  pushPoint(out, net.nodes[static_cast<std::size_t>(nodeA)].latlng);
  int cur = nodeA;
  int guard = 0;
  while (cur != nodeB && guard++ <= net.n) {
    const int nx = net.next[static_cast<std::size_t>(cur) * static_cast<std::size_t>(net.n) + static_cast<std::size_t>(nodeB)];
    if (nx < 0 || nx == cur) break;
    pushPoint(out, net.nodes[static_cast<std::size_t>(nx)].latlng);
    cur = nx;
  }
  pushPoint(out, net.nodes[static_cast<std::size_t>(nodeB)].latlng);
  pushPoint(out, pb.proj);
  pushPoint(out, b);
  return out;
}

}  // namespace cbus
