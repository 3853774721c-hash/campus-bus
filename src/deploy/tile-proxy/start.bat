@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist tile-proxy.env (
  echo [错误] 缺少 tile-proxy.env
  echo        请先复制 tile-proxy.env.example 为 tile-proxy.env，并填入天地图 tk
  pause
  exit /b 1
)
if not exist public\index.html (
  echo [提示] 缺少 public\index.html，正在构建代理版页面...
  pushd ..\..
  node tools\build-offline.cjs --proxy
  popd
  if not exist public\index.html (
    echo [错误] 构建失败，请手动运行: node tools\build-offline.cjs --proxy
    pause
    exit /b 1
  )
)
echo 启动 校园校车 · 天地图瓦片代理 ...
echo   本机访问:  http://127.0.0.1:8787
echo   局域网:     http://本机IP:8787
echo   健康检查:  http://127.0.0.1:8787/health
echo 关闭窗口或 Ctrl+C 停止服务
node server.js
pause
