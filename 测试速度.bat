@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"

echo ===================================================================
echo   Speed Test (200 steps) - Fast Mode
echo ===================================================================
echo.

python -u tests\speed_test.py

echo.
pause
