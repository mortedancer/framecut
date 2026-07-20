@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "PS_START=%~dp0install\Start-FrameCut.ps1"
set "PS_INSTALL=%~dp0install\Install-FrameCut.ps1"

where powershell >nul 2>&1
if errorlevel 1 (
    echo [FAIL] PowerShell was not found on PATH.
    echo        FrameCut needs Windows PowerShell 5.1 or newer.
    echo        Falling back to a direct node start...
    echo.
    goto :fallback_node
)

if not exist "%PS_START%" goto :try_install

powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_START%"
set "EC=!ERRORLEVEL!"
if not "!EC!"=="0" (
    echo.
    echo [WARN] Start script exited with code !EC!.
    echo        If this is the first run, try:
    echo          powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_INSTALL%"
    echo.
    pause
)
exit /b !EC!

:try_install
if not exist "%PS_INSTALL%" goto :missing_scripts

echo [INFO] Start script missing; running installer first...
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_INSTALL%" -StartAfterInstall
set "EC=!ERRORLEVEL!"
if not "!EC!"=="0" pause
exit /b !EC!

:missing_scripts
echo [FAIL] install\Start-FrameCut.ps1 not found.
echo        Expected: %PS_START%
goto :fallback_node

:fallback_node
where node >nul 2>&1
if errorlevel 1 (
    echo [FAIL] Node.js is not on PATH.
    echo        Install: winget install OpenJS.NodeJS.LTS
    echo        Or download: https://nodejs.org/
    pause
    exit /b 1
)
echo [INFO] Starting via: node server\server.js
echo [INFO] Open http://localhost:5178 in your browser.
echo [INFO] Logs: data\logs
echo.
node server\server.js
set "EC=!ERRORLEVEL!"
echo.
pause
exit /b !EC!
