#!/usr/bin/env bash
# ============================================================================
# 校园校车 · 天地图瓦片代理 —— 阿里云/腾讯云轻量服务器一键部署
# 适用：Ubuntu 22.04 / 24.04、Debian 11/12（root 执行）
#
# 用法（在解压后的目录里）：
#   sudo bash install.sh <天地图tk>
#
# 做的事：
#   1) 安装 Node.js（apt，>= 18，无第三方依赖）
#   2) 复制服务端 + 代理版页面到 /opt/campus-bus
#   3) 写 tile-proxy.env（tk 只存在服务器，端口默认 80）
#   4) 注册 systemd 服务 campus-bus，开机自启、崩溃自动拉起
#   5) 等待启动并做 /health 自检，打印访问地址
# ============================================================================
set -euo pipefail

APP_DIR=/opt/campus-bus
PORT="${PORT:-80}"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
TDT_TK="${1:-}"

if [ "$(id -u)" != "0" ]; then
  echo "[错误] 请用 root 执行：sudo bash install.sh <天地图tk>"
  exit 1
fi
if [ -z "$TDT_TK" ]; then
  echo "[错误] 缺少天地图 tk"
  echo "       用法：sudo bash install.sh <天地图tk>"
  exit 1
fi
if [ ! -f "$SRC_DIR/server.js" ] || [ ! -f "$SRC_DIR/public/index.html" ]; then
  echo "[错误] 当前目录缺少 server.js 或 public/index.html"
  echo "       请先在开发机运行：node tools/build-offline.cjs --proxy"
  exit 1
fi

echo "==> [1/5] 安装 Node.js"
if ! command -v node >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y nodejs ca-certificates curl
fi
NODE_OK=$(node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 16 ? 0 : 1)" && echo yes || echo no)
if [ "$NODE_OK" != "yes" ]; then
  echo "[错误] 系统自带的 node 版本过低（需要 >= 16），请先安装新版 Node.js 后重试"
  exit 1
fi
echo "    node $(node -v)"

echo "==> [2/5] 安装文件到 $APP_DIR"
if [ -e "$APP_DIR" ]; then
  echo "    $APP_DIR 已存在，保留 cache/，更新代码"
fi
mkdir -p "$APP_DIR"
cp -f "$SRC_DIR/server.js" "$APP_DIR/server.js"
rm -rf "$APP_DIR/public"
cp -r "$SRC_DIR/public" "$APP_DIR/public"
mkdir -p "$APP_DIR/cache"
chmod 755 "$APP_DIR"

echo "==> [3/5] 写配置 $APP_DIR/tile-proxy.env"
umask 077
cat > "$APP_DIR/tile-proxy.env" <<EOF
TDT_TK=$TDT_TK
PORT=$PORT
HOST=0.0.0.0
EOF
chmod 600 "$APP_DIR/tile-proxy.env"

echo "==> [4/5] 注册 systemd 服务"
id -u campus-bus >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin campus-bus
chown -R campus-bus:campus-bus "$APP_DIR"
cat > /etc/systemd/system/campus-bus.service <<EOF
[Unit]
Description=Campus Bus - Tianditu tile proxy
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=campus-bus
Group=campus-bus
WorkingDirectory=$APP_DIR
ExecStart=$(command -v node) $APP_DIR/server.js
Restart=always
RestartSec=3
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable campus-bus >/dev/null 2>&1
systemctl restart campus-bus

echo "==> [5/5] 自检"
sleep 2
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsS "http://127.0.0.1:$PORT/health" || { echo "[错误] 服务启动失败，查看日志： journalctl -u campus-bus -n 50 --no-pager"; exit 1; }
echo
echo "=============================================================="
echo " 部署完成 ✅"
IP=$(curl -fsS --max-time 5 https://ipv4.icanhazip.com 2>/dev/null || hostname -I | awk '{print $1}')
echo " 页面：      http://$IP:$PORT/"
echo " 健康检查：  http://$IP:$PORT/health"
echo " 日志：      journalctl -u campus-bus -f"
echo " 重启：      systemctl restart campus-bus"
echo "=============================================================="
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow "$PORT"/tcp || true
  echo " 已放行 ufw 端口 $PORT（阿里云安全组还需在控制台放行 TCP $PORT）"
fi
