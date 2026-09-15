@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
set "NODE_PATH=%~1"
if "%NODE_PATH%"=="" set "NODE_PATH=C:\nvm4w\nodejs\node.exe"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%enable-broker-startup.ps1" -NodePath "%NODE_PATH%"
if errorlevel 1 (
    echo Failed to open the elevated broker installer.
    pause
    exit /b 1
)

echo Broker startup installation completed.
