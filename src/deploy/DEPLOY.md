# 校园校车服务（本机部署）

部署目录：`C:\CampusBusServer`　版本：v1.4（C++ 引擎 + 天地图底图 + 南昌大学前湖校区 25 个真实站点）

## 访问地址
- 本机：http://127.0.0.1:8765/
- 同一 Wi-Fi/局域网的手机或其它电脑：http://192.168.0.100:8765/
  （本机 IP 变化时运行 `status-campus-bus.bat` 会打印当前局域网地址；建议在路由器里给本机绑定固定 IP）

## 启停
- 启动：双击 `start-campus-bus.bat`（已在运行则直接打开浏览器）
- 停止：双击 `stop-campus-bus.bat`
- 查看状态：双击 `status-campus-bus.bat`
- 或命令行：`powershell -File service\start-server.ps1` / `service\stop-server.ps1` / `service\status.ps1`

## 开机自启
计划任务名：`CampusBusServer`（登录当前用户时隐藏运行）。
查看/删除：`schtasks /Query /TN CampusBusServer`、`schtasks /Delete /TN CampusBusServer /F`
重新注册：`schtasks /Create /TN CampusBusServer /TR "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\CampusBusServer\service\start-server.ps1" /SC ONLOGON /RL LIMITED /F`

## 防火墙
已添加入站规则 `CampusBusServer 8765`（TCP 8765），否则其它设备访问不到。
删除：`netsh advfirewall firewall delete rule name="CampusBusServer 8765"`

## 日志
- 服务输出：`logs\server.log`（stderr：`logs\server-error.log`）
- 启停记录：`logs\service.log`

## 配置与数据
- 天地图 tk：`web\app.js` 的 `TIANDITU_TK` 与 `web\coord-picker.html` 的 `TIANDITU_TK`（两处一致）
- 校区数据：`web\data\ncuh-campus.json`（25 个真实校园站点 / 示意环线 / 车辆；坐标取自天地图 POI 并用 OSM 校园边界校验，前湖迎宾馆不设站；用 `http://127.0.0.1:8765/coord-picker.html` 微调后替换本文件，然后重启服务）
- 端口/监听地址：`service\start-server.ps1`（默认 8765、0.0.0.0）

## 重新部署 / 换机器
解压 zip 后在该目录执行（需管理员）：
```powershell
powershell -ExecutionPolicy Bypass -File deploy\install.ps1
```
它会复制到 `C:\CampusBusServer`、注册计划任务与防火墙、启动服务并打印本机/局域网地址。

## 更新版本
1. 停止服务；2. 用新版 zip 覆盖 `bin\`、`web\`、`cpp\`、`docs\`、`deploy\`、`README.md`（保留 `logs\`、`service\`）；3. 启动服务。
或直接删除 `C:\CampusBusServer`（先停止服务）后重新解压新版 zip，执行一次上面的 install.ps1。

## 离线单文件版
`web\campus-bus-offline.html` 可直接复制到任何电脑双击打开（需联网加载天地图瓦片，不依赖本服务）。
## 公网访问（临时隧道，免账号）

外网/手机流量访问用 Cloudflare Quick Tunnel，临时域名，无需注册：

1. 双击 `start-public.bat`（首次会自动下载 cloudflared 约 55MB，保存到 `tools\cloudflared.exe`）
2. 脚本输出形如 `https://xxxx-xxxx.trycloudflare.com` 的公网地址，并写入 `public-url.txt`
3. 把该地址或二维码发给别人即可打开；关闭：`stop-public.bat`

注意：
- 电脑必须开机、本机服务在运行、隧道进程在运行；
- Quick Tunnel 是临时域名，重启隧道会换新地址（海报二维码需重新生成）；
- 无 uptime 保证，正式对外演示建议用命名隧道（Cloudflare 账号 + 域名）或部署到云服务器。
- 更新海报二维码：`python docs\tools\make-qr-public.py` → `node docs\tools\make-poster-simple.cjs` → 重新导出 PDF（见 `campus-bus\docs\tools\`）。
