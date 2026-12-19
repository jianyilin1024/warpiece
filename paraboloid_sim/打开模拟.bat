@echo off
chcp 65001 >nul
cd /d "%~dp0"

title 抛物面弹球 · 钢琴

echo ╔══════════════════════════════════════════╗
echo ║     抛物面弹球 · 32×32 钢琴模拟        ║
echo ╚══════════════════════════════════════════╝
echo.

REM ── 检查端口 8123 是否已被占用 ────────────────
netstat -ano | findstr ":8123 " >nul 2>&1
if not errorlevel 1 (
    echo ✅ 服务器已在运行，直接打开浏览器...
    start http://localhost:8123/
    exit /b 0
)

echo 🚀 正在启动本地服务器 (http://localhost:8123/)...
start "Paraboloid Server" cmd /c "title Paraboloid Server && python -m http.server 8123 --directory \"%~dp0\""

echo ⏳ 等待服务器就绪...
:wait_server
timeout /t 1 /nobreak >nul
netstat -ano | findstr ":8123 " >nul 2>&1
if errorlevel 1 goto wait_server

echo ✅ 服务器已就绪，正在打开浏览器...
start http://localhost:8123/

echo.
echo ========================================
echo  关闭"Paraboloid Server"窗口即可停止
echo ========================================
exit /b 0
