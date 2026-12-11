# 校园校车 · 就近顺路呼叫（C++ 引擎版）

**A 版已接入真实校区**：默认加载 **南昌大学前湖校区**（`web/data/ncuh-campus.json`，**25 个真实校园站点** / 3 条环线 / 10 辆车），底图接入**天地图**（矢量 / 影像，带中文注记；另有 OSM、Esri 影像备选，地图左上角可切换），并附带一个**站点坐标采集页**用于人工校准。算法、参数、验证体系与上一版完全一致——**只换数据，不改引擎**。

> 本文件是 `src/` 内的完整开发说明；提交材料见仓库根目录的 `README.md` / `PROCESS.md` / `VERIFICATION.md`。

把原 `campus-bus-demo` 的**算法底层整体移植为 C++17**，浏览器界面（Leaflet 地图 + 右侧面板）保留，前端通过**本地 HTTP + JSON** 调用 C++ 引擎。功能、参数、推荐逻辑与 JS 版逐字段一致，并已用六层自动化验证过。

在此基础上新增**路网距离**：接驾、绕行、行程与「剩余线路经过目的地附近」判定都按校园路网（三条环线的并集）的**实际道路里程**计算，不再用两点直线；页面上可一键切回直线口径做对照。步行段仍按直线距离（乘客可穿小路，且避免 100 m 步行圈在路网口径下被撑大而改变场景结论）。

> **站点坐标已换成真实校园地标**：25 个站点取自天地图 POI（WGS84/CGCS2000，实测经纬度），并用 OpenStreetMap 的校园边界多边形逐点校验，全部位于校内（原「前湖迎宾馆」属校外，不设站；正门/三号门/四号门的门点恰在边界外，取最近的校内点）。线路仍为按校园方位排出的**示意环线**、车辆/乘客数为**演示数据**；若发现某个站点需要微调，用 `coord-picker.html` 拖动后导出。底图与坐标统一用 **WGS84 / CGCS2000**（天地图瓦片是 CGCS2000，与 WGS84 厘米级差异，无需转换；OSM / Esri 是 WGS84）；若换高德/腾讯底图需整块 GCJ-02 偏移，不能混用。

**新增「离线单文件网页」**：`web/campus-bus-offline.html` 把界面、校区数据、离线版引擎全部内联进一个 HTML，**双击即开、不需要启动服务、也不需要 Windows/编译器**（发给别人一个文件就能看）。离线引擎在浏览器内存里复刻了同样的匹配/路网算法与 HTTP 接口，因此界面与数字和服务版逐场景一致（有 84 项脚本核对）；正式运行、改站点、接真实路网仍用 `run.bat` 服务版。

## A 版：南昌大学前湖校区（当前默认）

为什么不是 WMS/WMTS：南昌大学前湖校区**没有公开的 Web 地图服务地址**（校内 GIS 一般要校内网或授权）。底图已换成**天地图**（国家地理信息公共服务平台，官方中文底图，校园/道路/地名比 OSM 完整），通过它的公开 WMTS 服务取瓦片：

| 底图 | 来源 | 用途 |
|---|---|---|
| 天地图（默认） | 天地图 WMTS `vec_w` + 注记 `cva_w`（CGCS2000） | 中文路名、校名、建筑与湖区轮廓 |
| 天地图影像 | 天地图 WMTS `img_w` + 影像注记 `cia_w` | 真实卫星影像 + 中文注记，辨认建筑/操场/湖区 |
| OSM | `tile.openstreetmap.de`（WGS84） | 备用瓦片源（网络异常时切换） |
| Esri 影像 | Esri World Imagery（WGS84） | 备用卫星源 |

- **天地图 tk**：写在 `web/app.js` 顶部的 `TIANDITU_TK`（**仓库版已替换成占位符 `YOUR_TIANDITU_TK`，请填自己申请的浏览器端 key**；白名单留空 = 无域名限制，本地服务页和离线页都能取瓦片；不填也能切 OSM / Esri 底图，站点 / 车辆 / 调度功能完全可用）。换 tk 只改这一行。若把白名单收紧成具体域名，离线单文件页（`file://` 没有 Referer）会取不到天地图，用 OSM / Esri 备选即可。
- 天地图是**在线瓦片**：底图需要联网；断网时地图退化为灰底，但站点/车辆/路网/推荐都是本地数据，不影响使用和演示。
- （早期版本曾用 OSM 街道 + Esri 卫星做底图，对应截图 `ncu-street.png` / `ncu-sat.png` 仍保留，方便对照。）

- **数据文件**：`web/data/ncuh-campus.json`，结构 = `{name, center, stations[], routes[], buses[]}`；改完重启服务即生效。
- **真实站点（25 个）**：正门（一号门）、图书馆、基础实验大楼、天健园（九食堂）、研究生院、昌海楼、医学院白帆广场、医学院学生公寓、转化医学研究院、一食堂、教学主楼、外经楼、法学楼、艺术楼、正气广场、体育馆、体育场、三号门、游泳馆、校医院、学生公寓、学生第4食堂、商业街、四号门、足球场。坐标均取自天地图 POI 实测值，并用 OSM 校园边界多边形逐点校验（全部在校内；三/四号门、正门门点在边界外 15–170 m，取最近的校内点）。**前湖迎宾馆属校外，不设站**（最近站点「正气广场」距它 309 m）。
- **取证数据**：站点坐标核对用的天地图 POI 原始结果与 OSM 校园边界保存在 `docs/data/`（`tianditu-ncu-pois.json`、`tianditu-campus-pois.txt`、`osm-ncu-boundary.json`），便于复核来源。
- **三条示意环线**（不是官方线路）：A 线 · 西环（正门→图书馆→基础实验大楼→天健园→研究生院→昌海楼→医学院片区，环长 3921 m）、B 线 · 东环（一食堂→教学主楼→外经楼→法学楼→艺术楼→正气广场→体育馆→体育场，环长 2569 m）、C 线 · 北环（三号门→游泳馆→校医院→学生公寓→学生第4食堂→商业街→四号门→足球场，环长 1571 m）；车辆参数沿用演示值（含两辆满员车 A-04/B-03）。
- **默认启动即 A 版**：`run.bat` 发现 `web/data/ncuh-campus.json` 就会自动传 `--data`；删掉该文件或不传 `--data` 则回到内置的 14 站模拟数据（既有的 49 项 UI 验收数据就是后者）。
- **坐标采集页**：`http://127.0.0.1:8765/coord-picker.html`（主界面「开发者模式」卡片里也有入口）。底图同样是天地图（可切天地图影像 / OSM / Esri，天地图的路名与地标最清楚，方便对准校门/楼宇），拖动图钉或「选中 + 点地图」把 25 个站点微调到更精确的位置，点「导出 JSON」下载后替换 `web/data/ncuh-campus.json`，重启服务即可。坐标系为 CGCS2000/WGS84（厘米级差异，可直接共用），面板里有实时经纬度（6 位小数）。截图见 [picker-tdt.png](docs/img/picker-tdt.png)。
- A 版效果截图：[四种底图对比（天地图 / 天地图影像 / OSM / Esri）](docs/img/basemap-compare.jpg)；单张：[天地图](docs/img/basemap-tdt.jpg)、[天地图影像](docs/img/basemap-tdtsat.jpg)、[OSM](docs/img/basemap-osm.jpg)、[Esri 影像](docs/img/basemap-esri.jpg)。
- 站点位置现为真实地标，线路顺序仍按校园方位排的示意环线；接官方校车线路数据时替换 `routes[].stops` 的顺序即可。

## 目录结构

```
campus-bus-cpp/
├── bin/
│   ├── campus_bus.exe        # 预编译服务端（C++ 引擎 + HTTP，静态链接，免依赖）
│   └── verify_cpp.exe        # 预编译引擎回归测试（开发用）
├── cpp/
│   ├── engine.h / engine.cpp # 调度引擎：世界/车辆/线路/匹配/评分/模拟（核心）
│   ├── roadnet.h / roadnet.cpp # 校园路网：建图、Floyd-Warshall 最短路、路径吸附与折线
│   ├── json.h                # 极简 JSON 序列化
│   ├── jsonparse.h           # 极简 JSON 解析（读 --data 校区数据文件用）
│   ├── server.cpp            # 本地 HTTP 服务：静态文件 + JSON API
│   └── verify_cpp.cpp        # 引擎回归断言（45 项）+ --json 全量导出
├── web/
│   ├── index.html            # 页面结构（服务版）
│   ├── app.js                # 前端逻辑：调 API、画地图（含底图切换/路网图层/行程折线）
│   ├── coord-picker.html     # 站点坐标采集页（拖图钉校准 → 导出 ncuh-campus.json）
│   ├── offline-engine.js     # 离线版引擎（JS 移植，接管 fetch("api/*")，供单文件网页使用）
│   ├── campus-bus-offline.html # 生成物：离线单文件网页（双击即开）
│   ├── data/
│   │   └── ncuh-campus.json  # A 版真实校区数据（南昌大学前湖校区，25 个真实校园站点）
│   └── vendor/               # Leaflet 1.9.4（本地文件，不走 CDN）
├── tools/
│   ├── build-offline.cjs     # 重新生成离线单文件网页：node tools\build-offline.cjs
│   └── make-offline-expected.cjs # 从服务版生成离线页对比快照 tests/_offline-expected.json
├── legacy/
│   └── engine.js             # 原 JS 引擎，仅作一致性对照，不再参与运行
├── tests/
│   ├── compare.cjs           # C++ ↔ JS 引擎逐字段一致性对比（2064 项）
│   ├── verify-roadnet.cjs    # 独立 JS Dijkstra 路网校验（路网矩阵/吸附/折线）
│   ├── verify-ui.cjs         # 无头 Edge 端到端 UI 验收（49 项，内置演示数据）
│   ├── verify-data-mode.cjs  # --data 真实校区数据冒烟（14 项，含真实地标/边界校验）
│   ├── verify-offline.cjs    # 离线单文件网页验收（84 项，file:// 打开并与服务版数字逐场景对比）
│   ├── run-tests.bat         # 一键跑完六层验证
│   ├── _ui-*.png             # 验收截图（49/49 通过时生成）
│   └── _ui-verify.json       # 验收明细
├── deploy/                   # 部署脚本（install.ps1 一键装到 C:\CampusBusServer + 开机自启 + 防火墙）
├── docs/img/                 # 文档截图（A 版底图对比、算法讲解图、部署效果图）
- **取证数据**：站点坐标核对用的天地图 POI 原始结果与 OSM 校园边界保存在 `docs/data/`（`tianditu-ncu-pois.json`、`tianditu-campus-pois.txt`、`osm-ncu-boundary.json`），便于复核来源。
├── build.bat                 # 重新编译（需要 MinGW-w64 g++）
├── run.bat                   # 启动服务并打开浏览器（默认加载 A 版校区数据）
├── stop.bat                  # 停止服务
└── README.md
```

## 快速开始

**已预编译好，直接运行：**

```bat
run.bat                :: 默认 http://127.0.0.1:8765/（A 版：南昌大学前湖校区），自动打开浏览器
run.bat 8800           :: 指定端口
run.bat 8800 -nb       :: 指定端口且不自动开浏览器
stop.bat               :: 停止服务
```

**只想看网页 / 想发给别人看**：直接双击 `web\campus-bus-offline.html`（离线单文件版，双击即开，不需要服务、不需要命令行；数字与服务版一致）。

**公网在线演示（阿里云服务器代理版，tk 不出现在浏览器）**：**http://114.55.27.142/** —— 服务器上跑 `deploy/tile-proxy/server.js`，同时托管「服务器代理版」页面（`node tools\build-offline.cjs --proxy` 生成）和天地图瓦片转发，tk 只在服务器 `tile-proxy.env` 里。部署脚本/步骤见 [`deploy\aliyun\README.md`](deploy/aliyun/README.md)。另有 GitHub Pages 旧地址 **https://3853774721c-hash.github.io/campus-bus/**，现已改为自动跳转到该服务器地址的跳转页（旧静态演示页已下架，页面源码与仓库历史中都不再有 tk）。

**部署成常驻服务（开机自启、局域网可访问）**：管理员运行

```powershell
powershell -ExecutionPolicy Bypass -File deploy\install.ps1
```

它会复制到 `C:\CampusBusServer`、注册计划任务 `CampusBusServer` 与防火墙入站规则、启动服务，并打印本机/局域网地址。启停/日志/换 tk/更新步骤见 [`deploy\DEPLOY.md`](deploy/DEPLOY.md)。

**公网部署（服务器端藏 tk）**：`deploy/aliyun/install.sh` 一键部署到 Ubuntu/Debian 云服务器（装 Node → `/opt/campus-bus` → systemd 开机自启 → 80 端口服务，同时托管代理版页面 + 天地图瓦片转发 + 7 天磁盘缓存），tk 只写在服务器的 `tile-proxy.env`；浏览器源码与网络请求里都没有 tk。详细购买/部署/安全步骤见 [`deploy\aliyun\README.md`](deploy/aliyun/README.md)。早期试过的 Cloudflare 临时隧道 / serveo 隧道已停用（临时地址不稳定，不适合印二维码）。

也可以手动启动（exe 会自动找上一级的 `web/` 目录）：

```bat
bin\campus_bus.exe --port 8765                                     :: 内置演示数据（14 站/10 车）
bin\campus_bus.exe --port 8765 --data web\data\ncuh-campus.json    :: 指定校区数据（A 版）
```

可用参数：

| 参数 | 说明 |
|---|---|
| `--port N` | 监听端口，默认 8765 |
| `--host H` | 监听地址，默认 127.0.0.1 |
| `--web-root DIR` | 前端目录，默认依次探测 `exe同目录\web`、`..\web`、`..\..\web` |
| `--data FILE` | 加载校区数据 JSON（`name/center/stations/routes/buses`），默认用内置演示数据 |
| `--no-browser` | 不自动打开浏览器 |
| `--version` / `--help` | 版本 / 用法 |

## 重新编译

需要 **MinGW-w64 g++（C++17）**，例如 `C:\mingw64\bin\g++.exe`（本机用 g++ 16.2.0 构建）。双击或运行：

```bat
build.bat
```

脚本会先在 ASCII 临时目录编译（避免 MinGW 在中文路径下写 `.o` 出问题，这是 MinGW 的已知行为），成功后把 `campus_bus.exe`、`verify_cpp.exe` 复制回 `bin\`。**注意：exe 必须和 `web/` 目录保持「同目录或上一级」关系**，否则服务会提示找不到前端目录（可用 `--web-root` 显式指定）。

## 界面与操作

1. 点顶部按钮或直接点地图 → 设置「我的位置」；再点一次按钮 → 设置「目的地」。
2. 地图左上角可切换**底图**：天地图（默认）/ 天地图影像 / OSM / Esri 影像；校名与视野中心来自服务端数据文件。网页加参数 `?basemap=tdt|tdtsat|osm|esri` 可直接以指定底图打开（截图 / 演示用）。
3. 右侧「调度参数」面板：乘客步行距离、最大接驾距离、近距接驾阈值、最大允许绕行、顺路夹角阈值（全部 16 项参数含义见下方参数表），**改完自动重算，不需要重新呼叫**。
4. 点「呼叫校车」→ 推荐结果按评分排序：第 1 名高亮并画接驾折线；行程段沿路网画真实路径；不可接的车辆排后面并给出原因（超距离 / 已满员 / 不顺路 / 已过站等）。
5. 地图上灰色线条就是**校园路网**（三条环线的并集构成 14 个节点 / 20 条边）；A 版里它是「模拟环线」而非真实道路网，接真实 GIS 后步行段也能按路网算。
6. 「调度参数」里可切换**距离口径**：`路网距离（默认）` / `直线距离（旧版对照）`，切换后当前结果自动重算。行程距离与绕行判定在路网口径下明显更贴近实际。
7. 「重置模拟」「暂停车辆」控制 10 辆车沿 A/B/C 三条环线行驶（每 2 秒推进一步）。
8. 勾选「开发者模式」→ 点地图加站点（改名/移此/删除），新站点立即进入步行圈与目的地下拉框（仅当次运行有效，刷新不保留）；同一卡片里的「打开坐标采集页」用于校准 `web/data/ncuh-campus.json` 的站点坐标。

## 架构

```
浏览器 (web/app.js + Leaflet)
   │  fetch 同源 HTTP/JSON
   ▼
C++ 本地服务 (cpp/server.cpp)  —— 单线程 accept 循环、静态文件托管、16 个查询参数
   ▼
C++ 调度引擎 (cpp/engine.h/.cpp) —— 纯计算，无第三方依赖、无外部进程
   ▼
C++ 路网 (cpp/roadnet.h/.cpp)  —— 建图 + Floyd-Warshall 全源最短路 + 任意点吸附/路径还原
```

- 引擎（`engine.cpp`）：`createWorld()` 建站点/车辆/环线几何与路网（默认 14 站 / 10 车 / 3 条环线；传 `--data` 时来自数据文件——A 版是 25 站 / 10 车 / 3 条环线，未提供 `buses` 则按环线数量自动生成 10 辆）→ `match(world, pickup, dest, params)` 计算候选并排序 → `tick(world, dt)` 推进车辆 → `addStation/updateStation/removeStation`。
- 路网（`roadnet.cpp`）：把三条环线的站点按线路顺序连成**无向带权图**（默认 14 节点 / 20 条边；A 版 25 节点 / 25 条边；重合边去重），Floyd-Warshall 预计算全源最短路；任意经纬度先吸附到路网（节点 1 m 内直接取节点，否则投影到最近边并记录接入长度），路径 = 接入段 + 最短路节点序列 + 接入段（去重）。
- 关键几何：`ll(east,north)` 把米制校园偏移换成经纬度（中心由数据文件 `center` 决定；没有 `--data` 时是内置演示中心 39.999,116.326，1° 纬度≈111320m），线路以折线累计长度 `s` 参数化，车辆位置 `s` 沿环线取模推进。
- 数据加载（`jsonparse.h` + `engine.cpp` 的 `loadCampusDef()`）：`--data` 读入 JSON → 校验（校名/中心/≥2 站/≥1 条 ≥3 站的线路）→ 重设 `CENTER/M_LNG` → 替换站点/线路/车辆 → `rebuildWorld()` 自动重建线路折线与模拟路网。坐标、站名、线路顺序全部数据化，引擎代码不含任何校区特判。
- 前端不再包含任何调度算法：参数改动时按当前参数重新请求 `/api/match`，旧结果自动重算；行程折线直接画服务端返回的 `ridePath`。

### 匹配规则（硬约束与 JS 版一致；距离口径由 `distanceMode` 决定）

硬约束（任一不满足即「不可接」）：

1. 乘客端：100 m（`walkRadius`）内必须有站点；
2. 接驾距离 ≤ 800 m（`maxPickupDistance`）；
3. 车辆未满员（`passengers < capacity`）；
4. 车辆尚未驶过上车点（`passedStop=false`）。

距离口径（`distanceMode=1` 路网默认 / `0` 直线旧版）：

- **接驾距离**：车辆已在乘客上车站的线路上时取沿线剩余里程（`alongDist`），否则取「路网里程 + 脱线代价 `offRouteExtra`」；
- **绕行距离**：`max(0, 接驾距离 + 路网(上车点,目的地) − 路网(车辆,目的地))`；
- **步行距离**：两版都是直线距离（乘客可穿小路）；
- **行程段**：`rideDistance`/`rideSec` 用路网里程，「剩余线路经过目的地 150 m 内」判定也用路网距离。

分流：

- **顺路可接**：车辆朝向与「上车点→目的地」方向夹角 ≤ `angleThreshold`（默认 60°），或剩余线路会经过距目的地 150 m（`nearDestRadius`）内的站点；
- **不顺路但近可接**：接驾距离 ≤ 300 m（`nearPickupDistance`）且绕行 ≤ 500 m（`maxDetour`）；
- 其余为不可接，并给出原因。

评分（越小越优先，前端展示取整）：

```
score = pickUpWeight*接驾距离 + detourWeight*绕行距离 + walkWeight*步行距离
        - (顺路 ? onRouteBonus : 0) + (不顺路 ? offRoutePenalty : 0)
        + loadPenalty*(载客/满载) + (不在剩余线路上 ? offRouteExtra : 0)
```

### 参数（16 项，可经 `/api/match` 查询串覆盖）

| 键 | 默认 | 含义 |
|---|---|---|
| `walkRadius` | 100 | 乘客可接受步行距离（米） |
| `maxPickupDistance` | 800 | 最大接驾距离（米） |
| `angleThreshold` | 60 | 顺路方向夹角阈值（度） |
| `nearDestRadius` | 150 | 「剩余路线经过目的地附近」判定半径（米） |
| `nearPickupDistance` | 300 | 近距接驾阈值（米） |
| `maxDetour` | 500 | 最大允许绕行（米） |
| `pickUpWeight` | 1.0 | 接驾距离权重 |
| `detourWeight` | 0.8 | 绕行距离权重 |
| `walkWeight` | 0.3 | 步行距离权重 |
| `onRouteBonus` | 300 | 顺路加分（减 score） |
| `offRoutePenalty` | 250 | 不顺路罚分 |
| `loadPenalty` | 80 | 载客率罚分系数 |
| `busSpeed` | 4.5 | 校车平均速度 m/s（用于 ETA） |
| `walkSpeed` | 1.3 | 步行速度 m/s |
| `offRouteExtra` | 150 | 脱线附加代价（米） |
| `distanceMode` | 1 | 距离口径：1=路网（默认），0=直线（旧版对照） |

## HTTP API

所有接口返回 JSON，`Content-Type: application/json`，并带 `Access-Control-Allow-Origin: *`（便于本地调试）。只支持 GET，其余方法返回 405。

| 接口 | 参数 | 返回 |
|---|---|---|
| `GET /api/health` | — | `{ok,engine:"c++",version}` |
| `GET /api/state` | — | `{name,center,defaultParams,stations,buses,customSeq,roads}` |
| `GET /api/tick` | `dt`（默认 2，限 0<dt≤120） | `{buses:[…]}` |
| `GET /api/reset` | — | 同 `/api/state` |
| `GET /api/nearby` | `lat,lng,radius[,distanceMode]` | `{stations:[{id,name,latlng,dist}]}` |
| `GET /api/match` | `pickupLat,pickupLng,destLat,destLng` + 上表 16 个参数（可选） | `{ok,message,params,pickupStations,candidates,best}` |
| `GET /api/station/add` | `name,lat,lng` | 完整 state |
| `GET /api/station/update` | `id,name` 或 `id,lat,lng` | 完整 state |
| `GET /api/station/remove` | `id` | 完整 state |

`candidates[]` 每项包含：车辆/线路信息（颜色、载客、满载）、接驾/绕行/步行距离、方向夹角、是否顺路、ETA、评分、`allowed` 与不可接原因，以及路网口径下的 `rideDistance` 与行程折线 `ridePath`（经纬度点数组，直线口径为 2 点）；`best` 为排序第一名。`roads` 为路网快照：`{ok,nodes:[{id,east,north,latlng}],edges:[{a,b,distance}]}`（`/api/state` 返回节点与边，供前端叠加路网图层）。缺参数返回 400 `{"ok":false,"error":"缺少 … 参数"}`，未知接口 404。

## 验证（六层，全部通过）

| 层 | 命令 | 结果 | 说明 |
|---|---|---|---|
| 1. C++ 引擎回归 | `bin\verify_cpp.exe` | **45 / 45 项通过** | 场景 1~5（直线里程 + 路网里程双口径）、tick 模拟、站点增删改、路网建图/矩阵/吸附/折线的内建断言 |
| 2. C++ ↔ JS 逐字段对比 | `bin\verify_cpp.exe --json tests\_cpp-engine.json` + `node tests\compare.cjs` | **2064 / 2064 项一致** | 同一批场景分别用 C++ 与 `legacy/engine.js` 计算，逐字段比对（数字 1e-6 相对误差，文本精确相等；JS 侧固定 `distanceMode=0` 做旧版对照） |
| 3. 路网独立校验 | `node tests\verify-roadnet.cjs tests\_cpp-engine.json` | **15 / 15 项通过** | 用独立实现的 JS Dijkstra 重新计算全源最短路/吸附/折线，与 C++ 输出互证（不共享代码，避免同源错误） |
| 4. 端到端 UI | 先起服务，再 `node tests\verify-ui.cjs` | **49 / 49 项通过** | 无头 Edge + CDP 真实鼠标点击/输入，跑完全部场景、参数调优、开发者加站、路网⇄直线口径切换，自动截图（**演示数据**，不带 `--data`） |
| 5. A 版数据冒烟 | `node tests\verify-data-mode.cjs` | **14 / 14 项通过** | 用 `--data web\data\ncuh-campus.json` 起服务，确认校名/中心/25 站点/路网来自数据文件，并校验「站点均为真实校园地标」「无站点落在前湖迎宾馆附近（最近 309 m）」；`/api/match`、`/api/nearby`、`/api/reset` 在真实校区坐标下正常 |
| 6. 离线网页验收 | `node tests\verify-offline.cjs` | **84 / 84 项通过** | 无头 Edge 用 `file://` 打开 `web\campus-bus-offline.html`（等价双击），核对校区数据/真实站点与边界/底图切换（天地图 / 天地图影像 / OSM / Esri）/路网渲染，并把 3 个场景 + 调参 + 距离口径切换的候选排序、接驾/绕行/行程/评分/理由逐项与 C++ 服务版快照对比；自动截图 `tests\_offline-*.png` |

一键全跑：

```bat
tests\run-tests.bat
```

第 2~6 层需要 **Node.js 22+**（内置 WebSocket/fetch，无第三方 npm 包；不在 PATH 时可设环境变量 `CAMPUS_NODE` 指向 `node.exe`）；第 4、6 层需要本机 Edge（默认路径 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`，可用环境变量 `EDGE` 覆盖；服务地址可用 `CAMPUS_BUS_URL` 覆盖）。第 5 层会临时占用 8802 端口并与第 4 层互斥（run-tests.bat 已处理）；第 6 层需要联网加载地图瓦片。

离线网页验收与服务版逐数字一致（快照在 `tests\_offline-expected.json`，由 `tools\make-offline-expected.cjs` 从服务版生成）：场景一（图书馆西南 40m → 医学院白帆广场）最佳 A-01 接驾 384.29 / 绕行 568.38 / 评分 571.08、行程折线 6 点，候选排序 `A-01,B-02,B-01,C-02,C-01,B-03,…`（直线口径为绕行 551.69 / 评分 557.72、折线退化为 2 点）；场景二（体育场西南 → 一食堂）最佳 C-01 接驾 427.89 / 绕行 583.59，满员的 B-03 接驾仅 225 m 但不可接；场景三（外经楼西南 → 正门）C-02 接驾 598.67 / 绕行 155.00；夹角阈值 60→70 后 B-01 从第 4 名翻到第 1（评分 −79.05）。效果图见 [docs/img/offline-page.png](docs/img/offline-page.png)，重建页面用 `node tools\build-offline.cjs`。

UI 验收的关键结果（以下数值均基于**内置演示数据**、路网口径；A 版换成真实校区数据后数值随坐标/环线变化，属于预期；直线口径在页面上一键可对照）：

- 场景一（图书馆西南 85m → 南门）：B-01 第 1，接驾 56 m / 绕行 111 m / 评分 -107，行程段沿路网 973 m；直线口径下为绕行 74 m / 评分 -137（旧版一致）；
- 场景二（食堂广场 60m → 实验楼）：B-02 唯一可接（接驾 744 / 绕行 1226）；B-03 接驾仅 44 m 但满员（14/14）不可接，同时标「距离最近」；
- 场景三（图书馆 28m → 学生公寓A区）：B-01 不顺路、评分 337 排第 3；夹角阈值 60→70 后立刻变「顺路推荐」、评分 -213、排名第 1，高亮同步；
- 距离口径切换：路网 ⇄ 直线自动重算，直线口径行程折线退化为 2 点、数值复现旧版；
- 开发者模式加站后，新站点进入步行圈与目的地下拉框。

截图见 `tests\_ui-0-initial.png` … `tests\_ui-8-line-scenario1.png`，明细见 `tests\_ui-verify.json`；A 版真实校区效果图见 [ncu-real-stations.png](docs/img/ncu-real-stations.png)（服务版，25 个真实站点 + 天地图）、[offline-page.png](docs/img/offline-page.png)（离线单文件版）。

## 与旧 JS 版的关系

- **界面与交互完全保留**（同一套 HTML/CSS/渲染逻辑），差异只在「算在哪」：旧版算法跑在浏览器 `engine.js`，新版跑在 C++ 服务里。
- 单文件版（`demo-single-file.html`）不再需要，C++ 版改成本地服务 + 浏览器访问；`campus-bus-demo/` 旧目录保留作参照，`legacy/engine.js` 是它的引擎副本。
- **路网距离是 JS 版没有的新能力**：旧版只有直线口径。为了让旧版回归测试继续有效，C++ 侧加了 `distanceMode` 开关——直线口径（0）与旧版逐字段一致，用 `legacy/engine.js` 做 2064 项对比守住这一点；路网口径（1）是默认值。
- 前端行为回归：旧版 38 项 UI 验收全部覆盖，并扩展到 49 项（新增路网图层、口径切换、路网数值、C++ 服务健康检查等）。
- **A 版只加数据层**：真实校区数据走 `--data`，引擎/前端/测试的调度逻辑一行未改；不传 `--data` 时行为与上一版逐字段一致——这也是 2064 / 49 项回归继续有效的原因。新增的只有数据加载器（`jsonparse.h` + `loadCampusDef()`）、底图切换（天地图 / OSM / Esri）、坐标采集页，以及 A 版真实站点数据（天地图 POI + OSM 边界校验）。
- **离线单文件网页**：把服务版的界面、数据、算法打包进 `web\campus-bus-offline.html`（离线引擎是 `engine.cpp`/`roadnet.cpp` 的 JS 移植，接管 `fetch("api/*")`），满足「发一个文件就能看」；页面用 84 项脚本与服务版逐数字核对，正式场景仍建议用服务版。

## 常见问题

- **端口被占用**：换端口 `run.bat 8800`，或先 `stop.bat`。
- **「找不到前端目录」**：确认 `web/` 在 exe 同目录或上一级；否则用 `bin\campus_bus.exe --web-root <路径>`。
- **页面白屏 / 接口 404**：确认打开的是服务地址（如 `http://127.0.0.1:8765/`）而不是直接双击 `index.html`——服务版前端依赖 `/api/*` 接口，必须经服务访问；**只想双击打开就用 `web\campus-bus-offline.html`**（离线单文件版）。
- **离线网页和网页服务版有什么区别**：界面、数据、算法完全相同（离线版是同一套公式的 JS 移植），区别是离线版不需要 Windows/exe/服务、适合分发预览；服务版性能更好、可用 `--data`/坐标采集页改数据、后续接真实路网。
- **地图不出图 / 只有灰色底图**：底图是在线瓦片，需要联网；默认用天地图，请先确认能访问 `tianditu.gov.cn`，再在地图左上角切换到「OSM / Esri 影像」备用源。若天地图返回空白，多半是 tk 失效或白名单限制了域名——改 `web/app.js` 顶部的 `TIANDITU_TK` 即可（申请入口 `https://cloudcenter.tianditu.gov.cn/`，应用类型选浏览器端，域名白名单留空表示不限制）。校园点位/车辆/推荐逻辑都是本地数据与服务，底图加载失败不影响仿真与推荐。
- **A 版站点坐标怎么来的 / 想微调**：25 个站点坐标取自天地图 POI 实测值，并用 OSM 校园边界多边形校验过（全部校内；前湖迎宾馆不设站）。若个别站点要挪几米，打开「坐标采集页」（`/coord-picker.html`）拖动图钉校准 → 导出 → 替换 `web\data\ncuh-campus.json` → 重启 `run.bat`。
- **想回到内置演示数据**：删除或改名 `web\data\ncuh-campus.json` 后重启，或手动 `bin\campus_bus.exe --port 8765`（不传 `--data`）。
- **浏览器提示不安全**：本地 HTTP 服务正常；如需局域网访问用 `--host 0.0.0.0`，但注意仅适合内网演示。
- **构建失败**：需要 MinGW-w64 g++ 16+（C++17）；Dev-C++ 自带的旧 g++ 可能不兼容，请把 `C:\mingw64\bin` 放在 PATH 最前。
- **中文/空格路径**：运行时已支持；构建脚本会自动在 ASCII 临时目录编译再复制回来。
- 坐标系：天地图用 CGCS2000（与 WGS84 是厘米级差异，可直接共用）；若接高德/腾讯底图，它们是 GCJ-02，与 WGS84 差几百米，全量数据须先统一坐标系。

## 后续可做

1. **接真实路网数据**：A 版已经换上真实底图和校区坐标，但「路网」仍是三条环线的并集（模拟）；下一步接 OSM/校内 GIS 的真实路网后，步行段也能按路网算、绕行判定会更细；
2. 站点/参数持久化（`localStorage` 或服务端写文件）；
3. 一车多单批量分配（当前仍是单车单乘客贪心）；
4. 车辆速度/载客动态变化，让「满员」在运行中自然发生；
5. WebSocket 推送 tick（当前前端 2 秒轮询 `/api/tick`）；
6. 多线程/线程池（当前单线程足够本地演示）；
7. 若拿到校内 GIS/WMS 授权，把 `--data` 旁的底图换成 `L.tileLayer.wms(...)` 或离线 `imageOverlay`，站点/坐标系已经数据化，改动量很小；
8. **自动驾驶 / 无人驾驶校车（远期方向）**：当前车辆是「沿环线固定速度推进」的模拟，后续可接自动驾驶算法栈升级为校园无人巴士——高精地图 + GNSS/RTK + 视觉/激光 SLAM 定位，V2X 获取路口/行人信息；全局路径规划（A*/RRT*）替代固定环线，局部轨迹规划（MPC/速度规划）支持动态避障与绕行；纯跟踪/Stanley + PID 通过线控底盘执行；调度从单车「就近顺路」扩展为车队级协同（任务分配、回场/充电），保留人工接管与安全冗余。现有 `tick` 模拟、模拟路网与六层验证可直接作为算法回放/回归底座，先跑「虚拟无人巴士」再逐步接实车。
