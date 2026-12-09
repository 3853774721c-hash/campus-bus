#!/usr/bin/env bash
# 启动 校园校车 · 天地图瓦片代理（Linux / macOS）
set -e
cd "$(dirname "$0")"
if [ ! -f tile-proxy.env ]; then
  echo "缺少 tile-proxy.env：请先 cp tile-proxy.env.example tile-proxy.env 并填入 TDT_TK"
  exit 1
fi
if [ ! -f public/index.html ]; then
  echo "缺少 public/index.html，先在本目录运行："
  echo "  cd ../../ && node tools/build-offline.cjs --proxy"
  exit 1
fi
exec node server.js
