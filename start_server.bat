@echo off
cd /d "%~dp0"
title War Piece Server

REM ============================================================
REM  War Piece server launcher (main game + RTS share this server)
REM  Usage: start_server.bat [main|rts|none]
REM    main = start and open main game   (default)
REM    rts  = start and open RTS version
REM    none = server only, no browser
REM  When launched from a .vbs (VBS_RUN=1) no window is shown.
REM  Server runs in background, logs to server.log
REM ============================================================

set MODE=%1
if "%MODE%"=="" set MODE=main
set ERR=0

REM -- 1. Check Node.js --
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install from: https://nodejs.org/
    set ERR=1
    goto :end
)

REM -- 2. Kill leftover process on port 3000 --
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3000 " ^| findstr LISTENING') do (
    taskkill /F /PID %%p >nul 2>&1
)

REM -- 3. First run: install dependencies --
if not exist "node_modules\express" (
    echo [i] First run: installing dependencies via npm install
    call npm install > server_install.log 2>&1
    if errorlevel 1 (
        echo [ERROR] npm install failed. See server_install.log
        set ERR=2
        goto :end
    )
)

REM -- 4. Start server hidden in background --
start "" /b node server.js > server.log 2>&1

REM -- 5. Wait for port 3000 (max 15s) --
set /a N=0
:wait
netstat -ano | findstr ":3000 " | findstr LISTENING >nul 2>&1
if not errorlevel 1 goto :up
set /a N+=1
if %N% geq 15 (
    echo [ERROR] Server start timed out. See server.log
    set ERR=3
    goto :end
)
timeout /t 1 /nobreak >nul
goto :wait

:up
echo [OK] Server ready: http://localhost:3000/
if "%MODE%"=="rts" (
    start "" "http://localhost:3000/rts/index.html"
) else if "%MODE%"=="main" (
    start "" "http://localhost:3000/start.html"
)

:end
if "%VBS_RUN%"=="" (
    echo.
    echo Server keeps running in the background.
    echo Press any key to close this window...
    pause >nul
)
exit /b %ERR%
