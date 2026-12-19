@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"

echo ===================================================================
echo   GreedyAI vs AICombatManager - 100 rounds full match
echo   Map: Simple Preset Map
echo   Replay will be saved to: replays\
echo ===================================================================
echo.

python -u tests\run_continuous.py
set EXITCODE=%ERRORLEVEL%

echo.
if %EXITCODE% equ 0 (
    echo ===================================================================
    echo   SUCCESS - Match completed!
    echo ===================================================================
    echo.
    echo Result: tests\results\full_match_result.json
    echo Log:    tests\results\full_match.log
    echo.
    type tests\results\full_match_result.json
) else if %EXITCODE% equ 2 (
    echo ===================================================================
    echo   INTERRUPTED by user
    echo ===================================================================
) else (
    echo ===================================================================
    echo   FAILED - Exit code %EXITCODE%
    echo ===================================================================
    echo Check log: tests\results\full_match.log
)

echo.
pause
