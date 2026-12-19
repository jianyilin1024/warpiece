@echo off
cd /d "%~dp0"

REM One-click RTS launcher (reuses start_server.bat in rts mode)
REM Windowless usage: double-click 启动列王征阵RTS.vbs
call start_server.bat rts
exit /b %ERRORLEVEL%
