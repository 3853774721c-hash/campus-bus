# 阿里云 / 腾讯云轻量服务器部署（校园校车 · 天地图瓦片代理）

目标：把「服务器代理版」页面部署到公网服务器，浏览器只看得到 `/tiles/...`，天地图 tk 只在服务器上。

## 一、买服务器（阿里云）

1. 打开 <https://www.aliyun.com/product/swas>（轻量应用服务器，比 ECS 便宜、控制台简单）。
2. 选择：
   - 地域：华东1（杭州）或华东2（上海），离自己越近越好
   - 镜像：**Ubuntu 24.04**（22.04 也行）
   - 套餐：**2核2G、3~5M 带宽、40GB+ SSD** 即可（新用户活动价通常百元/年以内；有学生认证更便宜）
   - 时长：1 年
3. 购买后在控制台「轻量应用服务器 → 服务器」里：
   - 重置/设置 **root 密码**（记住）
   - 防火墙：放行 **TCP 22、80**（以后加域名再放 443）
   - 记下 **公网 IP**
4. 说明：
   - 直接 **用 IP 访问不需要 ICP 备案**（不绑域名就不备案）；以后要绑域名才需要备案。
   - 80 端口被运营商/云厂商默认允许，无需额外申请。

## 二、部署（两种方式选一种）

### 方式 A（推荐，最快）：把 IP 和 root 密码发我

我直接从这台电脑 SSH 上去部署，装好后你改密码即可。需要的东西：

- 公网 IP
- root 密码（或临时密码）
- 系统版本（默认 Ubuntu 24.04）

### 方式 B：自己在阿里云控制台「远程连接」里执行

1. 先在开发机生成部署包（已包含服务端和代理版页面）：

   ```powershell
   node tools\build-offline.cjs --proxy
   cd deploy\aliyun
   # 把 server.js + public/ 一起打包
   tar -a -c -f ..\..\campus-bus-server.zip ..\tile-proxy\server.js ..\tile-proxy\public
   ```

2. 在阿里云控制台打开「远程连接」（Workbench，不需要本地 SSH 客户端），执行：

   ```bash
   # 上传/解压部署包后（或从 GitHub 仓库下载），进入目录执行：
   sudo bash install.sh <你的天地图tk>
   ```

   如果只手动操作，也可以把 `deploy/tile-proxy/` 里的 `server.js`、`public/`、`tile-proxy.env` 传到 `/opt/campus-bus/`，
   然后 `node server.js` 前台试跑，确认 `curl http://127.0.0.1:80/health` 正常。

## 三、验证

- `http://<公网IP>/health` → `{"ok":true,"keyConfigured":true,...}`
- `http://<公网IP>/` → 校园校车页面，地图能加载（瓦片走 `/tiles/...`）
- 页面源码搜索 `b0cd` → 应该搜不到 tk

## 四、部署后收尾（我在开发机做）

1. 把 `C:\CampusBusServer\public-url.txt` 改成 `http://<公网IP>/`
2. 运行 `refresh-poster.ps1` → 二维码/海报/PDF 自动指向新地址
3. 更新 PPT 封面二维码、README 在线演示链接（可选）

## 五、安全建议

- 天地图控制台建议新建一个 **「服务端」类型 key** 给代理用（浏览器端 key 从服务器请求会被校验 UA，服务端 key 没这个限制，也更符合条款）
- 旧 tk 已在 GitHub Pages 源码里公开过，建议在控制台**重置/删除**
- 服务器安全组只开需要的端口（22/80），SSH 密码设强一点
- 若以后绑域名：阿里云备案（约 2~3 周）+ 在 Nginx/Caddy 前加 HTTPS
