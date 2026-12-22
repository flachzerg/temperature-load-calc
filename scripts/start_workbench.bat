@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_workbench.ps1" %*
if errorlevel 1 (
    echo.
    echo [workbench] Failed to start. Press any key to close...
    pause >nul
)
endlocal
