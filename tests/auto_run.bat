@echo off
cd /d "c:\Users\lenovo\Desktop\warpiece"
:loop
python -u tests\run_continuous.py
if exist "tests\results\full_match_result.json" goto done
timeout /t 2 /nobreak >nul
goto loop
:done
echo MATCH FINISHED
