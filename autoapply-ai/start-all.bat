@echo off
echo Starting AutoApply AI...
echo.
start "AutoApply Backend" cmd /k "cd /d "%~dp0backend" && npm run dev"
timeout /t 3 /nobreak >nul
start "AutoApply Frontend" cmd /k "cd /d "%~dp0frontend" && npm run dev"
echo.
echo Backend: http://localhost:5000
echo Frontend: http://localhost:3000
echo.
pause
