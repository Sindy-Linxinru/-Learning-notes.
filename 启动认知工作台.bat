@echo off
chcp 65001 >nul
title ZPD 每日认知拓展 · 精读与答题工作台
cd /d "%~dp0"

set "PORT=3456"
set "URL=http://127.0.0.1:%PORT%"

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 后重试。
  pause
  exit /b 1
)

:: 检测服务是否已在运行，避免重复启动
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri '%URL%/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if %errorlevel%==0 (
  echo 检测到工作台服务已在运行，正在为你打开浏览器...
  start "" "%URL%"
  exit /b 0
)

echo ==================================================
echo   每日认知拓展 · ZPD 精读与答题工作台
echo   访问地址: %URL%
echo   提示：保持此窗口开启即可使用，关闭窗口将停止本地服务
echo ==================================================
echo.

:: 延迟 1 秒自动打开浏览器，随后在前台运行本地服务
start "" /b powershell -NoProfile -Command "Start-Sleep -Milliseconds 900; Start-Process '%URL%'"
node "app\server.mjs"
pause
